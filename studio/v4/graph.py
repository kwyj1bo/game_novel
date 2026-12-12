"""The build graph (LangGraph).

    plan -> retrieve -> write -> review --(issues, budget left)--> rewrite -> review
                                  \\-> design_cast -> design_sets -> choreograph
                                       -> validate --(errors, repairs left)--> fix -> choreograph
                                                   \\-> publish

State is plain JSON (pydantic answers are stored as dicts), so a SqliteSaver
checkpoint in the job's checkpoint directory lets a crashed or restarted job
resume from the last finished node. The gateway (models, budget, cache,
ledger) lives outside the state, in the node closures.

Each node reports its stage through `progress`, so the UI shows where the
build is. Cancellation and budget are checked before every model call.
"""

from __future__ import annotations

import json
import logging
import shutil
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, TypedDict

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph

from . import agents
from .api import BuildFailed, BuildRequest, Cancelled
from .assemble import assemble
from .gateway import Gateway
from .indexing import BookStore
from .schemas import CastDesign, Plan, Screenplay, SetDesign, NarrativeReview

log = logging.getLogger(__name__)
ROOT = Path(__file__).resolve().parents[2]
MAX_REWRITES = {"preview": 1, "standard": 1, "cinematic": 2}
MAX_FIXES = 2


class State(TypedDict, total=False):
    plan: dict
    evidence: dict
    screenplay: dict
    reviews: list
    rewrites: int
    cast: dict
    sets: dict
    story: dict
    stats: dict
    issues: list
    fixes: int
    notes: list


def run_build(req: BuildRequest, progress, cancelled) -> tuple[dict, dict]:
    book = BookStore(req.book_dir)
    if not 1 <= req.chapter <= len(book.chapters):
        raise BuildFailed(f"chapter {req.chapter} does not exist (the book has {len(book.chapters)})")
    req.checkpoint_dir.mkdir(parents=True, exist_ok=True)
    gw = Gateway(req.llm, req.budget, cache_dir=req.checkpoint_dir / "llm_cache", cancelled=cancelled)
    memory = book.memory()
    timings: dict[str, float] = {}
    visits: dict[str, int] = {}

    def stage(name: str, **info):
        if cancelled():
            raise Cancelled("cancelled", gw.report())
        progress(name, {**info, "usage": gw.ledger.totals()})

    def timed(name):
        def wrap(fn):
            def node(state: State) -> State:
                t0 = time.time()
                out = fn(state)
                timings[name] = round(timings.get(name, 0) + time.time() - t0, 2)
                visits[name] = visits.get(name, 0) + 1
                return out

            return node

        return wrap

    @timed("plan")
    def plan_node(state: State) -> State:
        stage("planning", chapter=req.chapter)
        return {"plan": agents.plan(gw, book, req.chapter, memory).model_dump()}

    @timed("retrieve")
    def retrieve_node(state: State) -> State:
        stage("retrieving")
        ev = agents.gather(book, req.chapter, Plan(**state["plan"]))
        return {"evidence": {k: [[e.ref, e.text] for e in v] for k, v in ev.items()}}

    @timed("write")
    def write_node(state: State) -> State:
        stage("writing")
        return {"screenplay": agents.screenplay(gw, book, req.chapter, Plan(**state["plan"])).model_dump(), "rewrites": 0}

    @timed("review")
    def review_node(state: State) -> State:
        stage("writing", step="review")
        r = agents.review(gw, book, req.chapter, Plan(**state["plan"]), Screenplay(**state["screenplay"]))
        return {"reviews": [*state.get("reviews", []), r.model_dump()]}

    def after_review(state: State) -> str:
        r = NarrativeReview(**state["reviews"][-1])
        if agents.needs_rewrite(r) and state.get("rewrites", 0) < MAX_REWRITES.get(req.preset, 1):
            return "rewrite"
        return "design_cast"

    @timed("rewrite")
    def rewrite_node(state: State) -> State:
        stage("repairing", step="narrative")
        r = NarrativeReview(**state["reviews"][-1])
        notes = [f"scene {i.scene}: {i.problem} Fix: {i.fix}" for i in r.issues]
        s = agents.screenplay(gw, book, req.chapter, Plan(**state["plan"]), notes=notes, keep=Screenplay(**state["screenplay"]))
        return {"screenplay": s.model_dump(), "rewrites": state.get("rewrites", 0) + 1}

    def evidence(state: State):
        from .indexing import Evidence

        return {k: [Evidence(r, t) for r, t in v] for k, v in state["evidence"].items()}

    @timed("design_cast")
    def cast_node(state: State) -> State:
        stage("designing_characters")
        d = agents.design_cast(gw, book, req.chapter, Plan(**state["plan"]), evidence(state), memory)
        return {"cast": d.model_dump()}

    @timed("design_sets")
    def sets_node(state: State) -> State:
        stage("building_environments")
        d, notes = agents.design_sets(gw, book, req.chapter, Plan(**state["plan"]), Screenplay(**state["screenplay"]), evidence(state), memory)
        return {"sets": d.model_dump(), "notes": notes}

    @timed("choreograph")
    def choreograph_node(state: State) -> State:
        stage("choreographing")
        plan = Plan(**state["plan"])
        title = json.loads((req.book_dir / "book.json").read_text()).get("title", "Untitled") if (req.book_dir / "book.json").exists() else "Untitled"
        meta = {
            "id": f"{agents.safe_id(title)}-ch{req.chapter}",
            "subtitle": f"After {title}, chapter {req.chapter}",
            "meta": {"generator": "studio-v4" if req.llm.provider != "fake" else "fake", "mode": "cinematic", "preset": req.preset,
                     "provenance": "ai" if req.llm.provider != "fake" else "rules", "source": {"title": title, "chapter": str(req.chapter)},
                     "created": time.strftime("%Y-%m-%d")},
        }  # fmt: skip
        stage("directing")
        story, stats = assemble(plan, Screenplay(**state["screenplay"]), CastDesign(**state["cast"]), SetDesign(**state["sets"]), meta)
        return {"story": story, "stats": stats}

    @timed("validate")
    def validate_node(state: State) -> State:
        stage("validating")
        return {"issues": validate(state["story"])}

    def after_validate(state: State) -> str:
        if state["issues"] and state.get("fixes", 0) < MAX_FIXES:
            return "fix"
        return "publish"

    @timed("fix")
    def fix_node(state: State) -> State:
        """Validation errors go back to the screenwriter as targeted notes."""
        stage("repairing", step="validation", issues=len(state["issues"]))
        notes = [f"the engine's validator says: {i}" for i in state["issues"][:15]]
        s = agents.screenplay(gw, book, req.chapter, Plan(**state["plan"]), notes=notes, keep=Screenplay(**state["screenplay"]))
        return {"screenplay": s.model_dump(), "fixes": state.get("fixes", 0) + 1}

    def publish_node(state: State) -> State:
        stage("publishing")
        return {}

    g = StateGraph(State)
    for name, fn in [("plan", plan_node), ("retrieve", retrieve_node), ("write", write_node), ("review", review_node),
                     ("rewrite", rewrite_node), ("design_cast", cast_node), ("design_sets", sets_node),
                     ("choreograph", choreograph_node), ("validate", validate_node), ("fix", fix_node), ("publish", publish_node)]:  # fmt: skip
        g.add_node(name, fn)
    g.add_edge(START, "plan")
    g.add_edge("plan", "retrieve")
    g.add_edge("retrieve", "write")
    g.add_edge("write", "review")
    g.add_conditional_edges("review", after_review, {"rewrite": "rewrite", "design_cast": "design_cast"})
    g.add_edge("rewrite", "review")
    g.add_edge("design_cast", "design_sets")
    g.add_edge("design_sets", "choreograph")
    g.add_edge("choreograph", "validate")
    g.add_conditional_edges("validate", after_validate, {"fix": "fix", "publish": "publish"})
    g.add_edge("fix", "choreograph")
    g.add_edge("publish", END)

    conn = sqlite3.connect(req.checkpoint_dir / "graph.sqlite", check_same_thread=False)
    try:
        app = g.compile(checkpointer=SqliteSaver(conn))
        config: Any = {"configurable": {"thread_id": f"{req.tenant}-ch{req.chapter}-{req.preset}"}, "recursion_limit": 40}
        snapshot = app.get_state(config)
        resumed = bool(snapshot.next)
        if not resumed and snapshot.values.get("story") is not None:
            final = snapshot.values  # this chapter was already built with this preset: reuse it
        else:
            final = app.invoke(None if resumed else {}, config)
    finally:
        conn.close()

    story = final["story"]
    plan = Plan(**final["plan"])
    if final.get("issues"):
        raise BuildFailed(f"the story still has {len(final['issues'])} validation issue(s)", {**gw.report(), "issues": final["issues"][:20]})
    looks = {l["id"]: l for l in final["cast"]["looks"]}
    book.remember(looks, {p["id"]: p for p in final["sets"]["places"]})
    report = {
        **gw.report(),
        "chapter": req.chapter, "preset": req.preset, "resumed": resumed,
        "stage_seconds": timings,
        "node_visits": visits,
        "plan": {"events": len(plan.events), "core_events": sum(e.importance == "core" for e in plan.events), "choices": len(plan.choices),
                 "cast": len(plan.cast), "places": len(plan.places), "objects": len(plan.objects)},
        "reviews": final.get("reviews", []),
        "rewrites": final.get("rewrites", 0), "validation_fixes": final.get("fixes", 0),
        "unresolved_checks": gw.unresolved,
        "set_completion": final.get("notes", []),
        "choreography": final.get("stats", {}),
        "grounding": grounding(plan, Screenplay(**final["screenplay"]), final["cast"]),
        "validation": {"issues": 0, "validator": "engine (vite-node scripts/validate-story.ts)"},
    }  # fmt: skip
    return story, report


def reassemble(req: BuildRequest) -> tuple[dict, dict]:
    """Rebuild a finished chapter from its checkpoint with the current
    deterministic code (casting, layout, choreography), without any model call.
    For engine and layout fixes after a build: the plan, screenplay, cast and
    set designs stay exactly as the models wrote them."""
    path = req.checkpoint_dir / "graph.sqlite"
    if not path.exists():
        raise BuildFailed("no checkpoint for this chapter: build it first", {})
    conn = sqlite3.connect(path, check_same_thread=False)
    try:
        config: Any = {"configurable": {"thread_id": f"{req.tenant}-ch{req.chapter}-{req.preset}", "checkpoint_ns": ""}}
        saved = SqliteSaver(conn).get_tuple(config)
    finally:
        conn.close()
    values = saved.checkpoint["channel_values"] if saved else {}
    if not all(values.get(k) for k in ("plan", "screenplay", "cast", "sets", "story")):
        raise BuildFailed("the checkpoint has no finished chapter to reassemble", {})
    old = values["story"]
    meta = {k: old[k] for k in ("id", "subtitle", "meta") if k in old}
    plan = Plan(**values["plan"])
    sp = Screenplay(**values["screenplay"])
    story, stats = assemble(plan, sp, CastDesign(**values["cast"]), SetDesign(**values["sets"]), meta)
    issues = validate(story)
    if issues:
        raise BuildFailed(f"the reassembled story has {len(issues)} validation issue(s)", {"issues": issues[:20]})
    return story, {"reassembled": True, "model_calls": 0, "choreography": stats, "grounding": grounding(plan, sp, values["cast"]),
                   "validation": {"issues": 0, "validator": "engine (vite-node scripts/validate-story.ts)"}}  # fmt: skip


def grounding(plan: Plan, sp: Screenplay, cast: dict) -> dict:
    """How much of the output points back at the source text."""
    beats = [b for sc in sp.scenes for b in sc.beats]
    shown = {e for sc in sp.scenes for e in sc.events}
    core = [e for e in plan.events if e.importance == "core"]
    return {
        "events_with_evidence": round(sum(bool(e.paras) for e in plan.events) / max(1, len(plan.events)), 2),
        "core_events_shown": round(sum(e.id in shown for e in core) / max(1, len(core)), 2),
        "beats_citing_source": round(sum(b.para is not None for b in beats) / max(1, len(beats)), 2),
        "narration_share": round(sum(b.type == "narrate" for b in beats) / max(1, len(beats)), 2),
        "looks_with_evidence": round(sum(bool(l.get("evidence")) for l in cast["looks"]) / max(1, len(cast["looks"])), 2),
    }


def validate(story: dict) -> list[str]:
    """The engine's own validator (TypeScript), so Python and the player agree."""
    npx = shutil.which("npx")
    if not npx:
        raise BuildFailed("the story validator needs Node.js (npx) on this machine")
    with tempfile.NamedTemporaryFile("w", suffix=".story.json", delete=False) as f:
        json.dump(story, f)
    try:
        r = subprocess.run([npx, "vite-node", "scripts/validate-story.ts", f.name], cwd=ROOT / "web", capture_output=True, text=True, timeout=180)
    finally:
        Path(f.name).unlink(missing_ok=True)
    if r.returncode == 0:
        return []
    lines = [l.split(": ", 1)[-1] if l.startswith(f.name) else l for l in r.stdout.splitlines() if "issue(s)" not in l]
    lines = [l.replace(f.name, "story") for l in lines if l.strip()]
    if not lines:
        lines = [(r.stderr.strip().splitlines() or ["the validator failed"])[-1][:300]]
    return lines[:30]
