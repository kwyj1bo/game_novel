"""The studio's model-driven agents.

planner        chapter -> narrative plan (events with causes and evidence, cast,
               places, objects, the character's real decision points)
screenwriter   plan -> scenes of semantic beats (actions from the uses
               catalogue, object hand-overs, dialogue from the text)
reviewer       LLM-as-judge rubric over the screenplay; its issues drive a
               targeted rewrite of only the scenes it names (evaluator-optimizer)
cast designer  ReAct agent: searches the book for how each person looks, picks
               kit parts and colours, checks its own design with a tool
set designer   ReAct agent: searches the asset catalogue and the book, picks
               pieces for each place and an asset for each story object

Everything a model returns is checked in code (`check_*`) and repaired with
the errors; nothing a model writes is executed.
"""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

from pipeline.rag.search import BM25, tokens

from .gateway import Gateway, source
from .indexing import BookStore, Evidence
from .schemas import CastDesign, NarrativeReview, ObjectChoice, PieceChoice, PlaceDesign, Plan, SceneDraft, Screenplay, SetDesign

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = ROOT / "web" / "public" / "assets" / "v4" / "registry.json"
FANTASY_ONLY = {"cast_spell", "sword_attack", "sword_block"}


@lru_cache(maxsize=1)
def registry() -> dict:
    return json.loads(REGISTRY.read_text())


def uses_for(genre: str) -> dict[str, str]:
    """Catalogue actions allowed in this genre, with a short meaning each."""
    out = {}
    for name, d in registry()["animations"]["uses"].items():
        genres = d.get("genres") or ["any"]
        if "any" not in genres and genre not in genres:
            continue
        if name in FANTASY_ONLY and genre != "fantasy":
            continue
        out[name] = d.get("description") or name.replace("_", " ")
    return out


# Furniture the kit can build, by the name a screenplay uses, with its default asset.
FURNITURE = {
    "table": "props.Table_Large", "chair": "props.Chair_1", "bench": "props.Bench", "stool": "props.Stool",
    "bed": "props.Bed_Twin1", "chest": "props.Chest_Wood", "cabinet": "props.Cabinet", "bookcase": "props.Bookcase_2",
    "shelf": "props.Shelf_Simple", "nightstand": "props.Nightstand_Shelf", "workbench": "props.Workbench",
    "counter": "props.Workbench_Drawers", "barrel": "props.Barrel", "crate": "props.Crate_Wooden",
    "stall": "props.Stall_Empty", "cart": "props.Stall_Cart_Empty", "wagon": "village.Prop_Wagon", "bucket": "props.Bucket_Wooden_1",
}  # fmt: skip
# Places every room has without furniture.
BUILTIN = {"entrance", "door", "window", "center"}
# Words a model may use for kit furniture and props (stand-ins where the kit has no exact match).
SYNONYMS = {
    "couch": "bench", "sofa": "bench", "settee": "bench", "pew": "bench", "armchair": "chair", "seat": "chair",
    "dresser": "cabinet", "wardrobe": "cabinet", "cupboard": "cabinet", "sideboard": "cabinet", "mirror": "cabinet",
    "pier_glass": "cabinet", "stove": "cabinet", "fireplace": "cabinet", "desk": "workbench", "case": "counter",
    "showcase": "counter", "jeweler_case": "counter", "display": "counter", "trunk": "chest", "box": "crate",
    "bookshelf": "bookcase", "shelves": "shelf", "cot": "bed", "bunk": "bed",
    "money": "coin", "dollar": "coin", "dollars": "coin", "cash": "coin", "purse": "pouch", "wallet": "pouch",
    "gift": "pouch", "present": "pouch", "parcel": "pouch", "package": "pouch", "watch": "key", "chain": "key",
    "comb": "key", "combs": "key", "jewel": "key", "ring": "key", "letter": "scroll", "note": "scroll", "paper": "scroll",
    "lamp": "candlestick", "light": "candle", "cup": "mug", "glass": "mug",
}  # fmt: skip
STRUCTURAL = ("village.Floor", "village.Wall", "village.Corner", "village.Door", "village.Window", "village.Roof",
              "village.Stair", "village.Balcony")  # fmt: skip


def furniture_name(name: str) -> str | None:
    """The kit furniture a screenplay name stands for, or None."""
    n = name.lower()
    if n in FURNITURE:
        return n
    for word in [n, *n.split("_")[::-1]]:
        if word in FURNITURE:
            return word
        if SYNONYMS.get(word) in FURNITURE:
            return SYNONYMS[word]
    return None


def genre_ok(asset: dict, genre: str) -> bool:
    """Fantasy-only assets (potions, swords, banners) never enter a non-fantasy story."""
    g = asset.get("genres") or ["any"]
    return genre == "fantasy" or g != ["fantasy"]


def kit_assets() -> dict[str, dict]:
    return {a["id"]: a for a in registry()["assets"]}


# ---- planner -------------------------------------------------------------------------

PLAN_SYSTEM = """You adapt one chapter of a novel into a short interactive 3D film.
Write a narrative plan: the chapter's events in order, each with the paragraphs that show it ([n] numbers) and the earlier events that cause it; the cast (ids are short snake_case, e.g. jim, mother); the places; the physical objects that change hands or matter; and one or two decision points.
A decision point is a moment where a character in the book makes a real choice. The canonical option is what they do in the book. Wrong options are plausible alternatives that would end the story badly; give each a consequence that follows from the text.
Use only what the chapter says. Prefer core events that can be shown physically (someone goes, takes, gives, opens, finds, hides, sits, argues)."""


def plan(gw: Gateway, book: BookStore, n: int, memory: dict) -> Plan:
    known = ", ".join(sorted(memory.get("looks", {}))) or "none yet"
    prompt = (f"Book chapter {n}: {book.chapters[n - 1].title or book.chapters[n - 1].heading}\n"
              f"Characters already designed in earlier chapters (reuse their ids when they appear): {known}\n\n"
              f"{source(book.chapter_text(n))}")  # fmt: skip
    return gw.ask("plan", PLAN_SYSTEM, prompt, Plan, check=check_plan)


def check_plan(p: Plan) -> list[str]:
    errs = []
    cast = {c.id for c in p.cast}
    places = {pl.id for pl in p.places}
    seen: set[str] = set()
    for e in p.events:
        if e.id in seen:
            errs.append(f"event id {e.id} is used twice")
        errs += [f"event {e.id}: cause {c} is not an earlier event" for c in e.causes if c not in seen]
        errs += [f"event {e.id}: {w} is not in the cast" for w in e.who if w not in cast]
        seen.add(e.id)
    for c in p.choices:
        if c.after_event not in seen:
            errs.append(f"choice '{c.prompt}': after_event {c.after_event} is not an event")
        if c.who not in cast:
            errs.append(f"choice '{c.prompt}': {c.who} is not in the cast")
    for o in p.objects:
        if o.starts_with and o.starts_with not in cast:
            errs.append(f"object {o.id}: starts_with {o.starts_with} is not in the cast")
        if o.starts_at and o.starts_at not in places:
            errs.append(f"object {o.id}: starts_at {o.starts_at} is not a place")
    if len({c.id for c in p.cast}) != len(p.cast):
        errs.append("cast ids must be unique")
    return errs


# ---- screenwriter ----------------------------------------------------------------------

SCREEN_SYSTEM = """You are the screenwriter of a short interactive 3D film made from a novel chapter.
Turn the plan into scenes of beats. Rules:
- Show, do not tell: when a character does something physical, use an `act` beat with a use from the catalogue, or move/take/give/put/open/close/sit/stand/reveal. Use `narrate` only for what cannot be shown (time passing, thoughts, sounds offstage). At most a third of the beats may be narration.
- `say` lines come from the book's dialogue where it exists (shortened if needed). Keep lines under 200 characters.
- Objects: `take` (who picks it up), `give` (who -> to), `put` (who puts it down, target = a place piece name or "center"), `reveal` (it becomes visible). Only the holder can give or put an object. An object starts where the plan says.
- `move` to = a cast id, an object id, "entrance", "door", "window", "center", or a piece of furniture. `sit` target = a seat (chair, bench, stool, bed) or empty.
- Furniture names must come from this list, because the film is built from a fixed kit: {furniture}. Pick the nearest: a couch or sofa is a bench, a dresser or a stove is a cabinet, a shop's showcase is a counter. Use the same name for the same piece in every scene.
- `act` target may name a cast id, an object id, or a piece; uses that point or reach need a target.
- `emote` sets how someone feels (it changes their posture until changed again).
- `restyle` changes someone's hairstyle on screen (a haircut, a wig, a hood pulled back): hair = one of the hair assets below, or "none". Use it only when the book changes how someone's hair looks.
- Every core event of the plan must be shown in a scene (list its id in the scene's events). Scenes follow the plan's order. A scene happens in one place.
- After the scene that shows a decision point's after_event, the story stops for the player's choice. The canonical option continues the story; write each wrong option's short branch (beats, ending title and text) in wrong_branches, with choice = the decision's index and option = the wrong option's index.
- Each beat may cite the source paragraph it comes from (para).
Uses catalogue (name: meaning):
"""


def hair_assets() -> dict[str, str]:
    return {a["id"]: a.get("description", "") for a in registry()["assets"] if a.get("subcategory") == "hair"}


def screenplay(gw: Gateway, book: BookStore, n: int, p: Plan, notes: list[str] | None = None, keep: Screenplay | None = None) -> Screenplay:
    uses = uses_for(p.genre)
    system = (SCREEN_SYSTEM.replace("{furniture}", ", ".join(FURNITURE)) + "\n".join(f"- {k}: {v}" for k, v in uses.items())
              + "\nHair assets (for restyle):\n" + "\n".join(f"- {k}: {v}" for k, v in hair_assets().items()))  # fmt: skip
    prompt = f"Plan:\n{p.model_dump_json(indent=1)}\n\nChapter text:\n{source(book.chapter_text(n))}"
    task = "screenplay"
    if notes and keep is not None:
        task = "repair"
        prompt += ("\n\nThe current screenplay:\n" + keep.model_dump_json() +
                   "\n\nA reviewer found these problems. Rewrite the screenplay so they are fixed; keep every scene they do not mention the same:\n- "
                   + "\n- ".join(notes))  # fmt: skip
    return gw.ask(task, system, prompt, Screenplay, check=lambda s: check_screenplay(s, p, uses))


def check_screenplay(s: Screenplay, p: Plan, uses: dict[str, str]) -> list[str]:
    errs: list[str] = []
    cast = {c.id for c in p.cast}
    places = {pl.id for pl in p.places}
    objects = {o.id: o for o in p.objects}
    owner = {o.id: o.starts_with for o in p.objects}
    shown: set[str] = set()
    for sc in s.scenes:
        if sc.place not in places:
            errs.append(f"scene {sc.id}: place {sc.place} is not in the plan")
        errs += [f"scene {sc.id}: {c} is not in the cast" for c in sc.cast if c not in cast]
        shown.update(sc.events)
        errs += beat_errors(sc.id, sc.beats, set(sc.cast), objects, owner, uses)
        for i, b in enumerate(sc.beats):
            for name in (b.to, b.target):
                if name and name not in cast and name not in objects and name not in BUILTIN and name not in FURNITURE:
                    hint = furniture_name(name)
                    errs.append(f"scene {sc.id} beat {i}: {name!r} is not furniture the kit can build; use "
                                + (f"{hint!r}" if hint else f"one of {', '.join(FURNITURE)}") + ", a person, an object, entrance, door, window or center")
    missing = [e.id for e in p.events if e.importance == "core" and e.id not in shown]
    if missing:
        errs.append(f"core events not shown in any scene: {', '.join(missing)}")
    for ci, c in enumerate(p.choices):
        if not any(sc.events and c.after_event in sc.events for sc in s.scenes):
            errs.append(f"decision {ci}: no scene lists its after_event {c.after_event}")
        for oi in range(len(c.wrong)):
            if not any(w.choice == ci and w.option == oi for w in s.wrong_branches):
                errs.append(f"decision {ci} wrong option {oi}: no wrong_branch")
    narr = sum(b.type == "narrate" for sc in s.scenes for b in sc.beats)
    total = sum(len(sc.beats) for sc in s.scenes)
    if total and narr / total > 0.4:
        errs.append(f"{narr} of {total} beats are narration: show more of it with actions")
    return errs


def beat_errors(scene: str, beats, present: set[str], objects: dict, owner: dict, uses: dict) -> list[str]:
    errs = []
    for i, b in enumerate(beats):
        where = f"scene {scene} beat {i} ({b.type})"
        if b.type not in ("narrate",) and b.who and b.who not in present:
            errs.append(f"{where}: {b.who} is not in the scene's cast")
        if b.type in ("say", "act", "move", "take", "give", "put", "sit", "stand", "emote", "restyle") and not b.who:
            errs.append(f"{where}: needs who")
        if b.type in ("say", "narrate") and not b.text:
            errs.append(f"{where}: needs text")
        if b.type == "act":
            if not b.use or b.use not in uses:
                errs.append(f"{where}: use {b.use!r} is not in the catalogue")
        if b.type == "emote" and not b.emotion:
            errs.append(f"{where}: needs emotion")
        if b.type == "restyle" and b.hair != "none" and b.hair not in hair_assets():
            errs.append(f"{where}: hair {b.hair!r} is not a hair asset")
        if b.type in ("take", "give", "put", "reveal"):
            if not b.object or b.object not in objects:
                errs.append(f"{where}: object {b.object!r} is not a plan object")
                continue
            holder = owner.get(b.object)
            if b.type == "take":
                if holder and holder != b.who:
                    errs.append(f"{where}: {b.who} takes {b.object} but {holder} holds it (use give)")
                owner[b.object] = b.who
            elif b.type == "give":
                if holder != b.who:
                    errs.append(f"{where}: {b.who} gives {b.object} but does not hold it")
                if not b.to or b.to not in present:
                    errs.append(f"{where}: give needs `to` = someone in the scene")
                owner[b.object] = b.to
            elif b.type == "put":
                if holder != b.who:
                    errs.append(f"{where}: {b.who} puts down {b.object} but does not hold it")
                owner[b.object] = None
    return errs


REVIEW_SYSTEM = """You review a screenplay adapted from a novel chapter, against the chapter and the plan.
Score 1-5: coverage (every core event shown), causality (each event follows from what came before; nothing happens without its cause), fidelity (true to the text, nothing invented that matters), staging (actions are physical and specific, not narrated), choices (the decision points are the character's real decision, wrong options plausible).
List at most 6 concrete issues, each naming the scene id and a specific fix. If the screenplay is good, list none."""


def review(gw: Gateway, book: BookStore, n: int, p: Plan, s: Screenplay) -> NarrativeReview:
    prompt = f"Plan:\n{p.model_dump_json()}\n\nScreenplay:\n{s.model_dump_json()}\n\nChapter:\n{source(book.chapter_text(n, 40_000))}"
    return gw.ask("review", REVIEW_SYSTEM, prompt, NarrativeReview)


def needs_rewrite(r: NarrativeReview) -> bool:
    return min(r.coverage, r.causality, r.fidelity, r.staging, r.choices) < 4 and bool(r.issues)


# ---- cast designer (ReAct) ----------------------------------------------------------------

CAST_SYSTEM = """You design how each character of a 3D film looks, from a kit of stylised parts.
Ground every choice in the book: search for how each person is described (hair, age, build, clothes) and cite the paragraphs you used (evidence: paragraph numbers of this chapter where they apply). Where the book says nothing, choose plainly and consistently with their age, role and the period.
Outfits: peasant (plain shirt, waistcoat, trousers or skirt; everyday working clothes) or ranger (rugged travel clothes; hood=true for a cloaked or hooded figure). outfit_style 1-3 picks a colourway. Children are 1.2-1.5 m tall, adults 1.55-1.95 m. Skin and hair colours are hex. Use manner=reserved for quiet, grave or frightened people."""


def design_cast(gw: Gateway, book: BookStore, n: int, p: Plan, evidence: dict[str, list[Evidence]], memory: dict) -> CastDesign:
    hair = {a["id"]: a["description"] for a in registry()["assets"] if a.get("subcategory") == "hair" and a["id"] != "hair.beard"}
    reuse = {c.id: memory["looks"][c.id] for c in p.cast if c.id in memory.get("looks", {})}
    todo = [c for c in p.cast if c.id not in reuse]
    if not todo:
        from .schemas import Look

        return CastDesign(looks=[Look(**reuse[c.id]) for c in p.cast])
    goal = (f"Design these characters (id, name, role, sex, age):\n" +
            "\n".join(f"- {c.id}: {c.name}, {c.role}, {c.sex}, {c.age}" for c in todo) +
            f"\n\nWhat the retriever found about them:\n" +
            "\n".join(f"{cid}:\n" + source("\n".join(e.cite() for e in ev)) for cid, ev in evidence.items() if cid in {c.id for c in todo}) +
            f"\n\nHair assets: {json.dumps(hair)}")  # fmt: skip
    tools = {
        "search_book": ("search the book; args {\"query\": str}; returns paragraphs with ids", lambda a: source("\n".join(e.cite() for e in book.search([a.get("query", "")], chapter=n, k=4)))),
        "check_design": ("check a draft CastDesign; args = the draft; returns problems", lambda a: check_cast(CastDesign.model_validate(a), todo)),
    }
    out = gw.react("cast", CAST_SYSTEM, goal, tools, CastDesign, check=lambda d: check_cast(d, todo))
    from .schemas import Look

    return CastDesign(looks=[*out.looks, *[Look(**v) for v in reuse.values()]])


def check_cast(d: CastDesign, cast) -> list[str]:
    errs = []
    ids = {l.id for l in d.looks}
    errs += [f"no look for {c.id}" for c in cast if c.id not in ids]
    hair = {a["id"] for a in registry()["assets"] if a.get("subcategory") == "hair"}
    for l in d.looks:
        if l.hair and l.hair not in hair:
            errs.append(f"{l.id}: hair {l.hair} is not a hair asset")
        if l.beard and l.body == "female":
            errs.append(f"{l.id}: beard on the female body")
    for c in cast:
        l = next((x for x in d.looks if x.id == c.id), None)
        if l and l.body != c.sex:
            errs.append(f"{c.id}: body {l.body} but the plan says {c.sex}")
    return errs


# ---- set designer (ReAct) ------------------------------------------------------------------

SET_SYSTEM = """You dress the places of a 3D film with pieces from an asset kit, and choose an asset for each story object.
Search the catalogue for what each place needs (furniture, props, structures) and the book for how it is described. Pick 4-12 pieces per interior: what the scenes use (name those pieces exactly as the screenplay calls them: chest, table, bench...) plus a few that make the place read (a bed in a bedroom, barrels in a cellar). Never pick an asset that does not fit the period or genre. Each story object needs a small holdable asset; when the kit has nothing like it, use a stand-in (a letter -> a scroll, money -> coins, a wrapped gift -> a pouch, jewellery -> a gold key or a coin). Never leave an object out. The room already has its floor, walls, door and windows: do not add them as pieces.
where: center, back_wall, left_wall, right_wall, back_left, back_right, front_left, front_right, on_table (small things on the table). seat=true for chairs, stools and benches people sit on.
lighting: warm_interior, candlelit, daylight, overcast, dusk, moonlit, modern_indoor. Exteriors may have a backdrop (village, forest, fields)."""


def named_pieces(p: Plan, s: Screenplay) -> dict[str, list[str]]:
    """Furniture each place needs, by the names its scenes use."""
    people, things = {c.id for c in p.cast}, {o.id for o in p.objects}
    out: dict[str, set[str]] = {pl.id: set() for pl in p.places}
    for sc in s.scenes:
        for b in sc.beats:
            for name in (b.to if b.type == "move" else None, b.target if b.type in ("sit", "put", "act", "open", "close") else None):
                if name and name not in people and name not in things and name not in BUILTIN:
                    out.setdefault(sc.place, set()).add(name)
    return {k: sorted(v) for k, v in out.items()}


def design_sets(gw: Gateway, book: BookStore, n: int, p: Plan, s: Screenplay, evidence: dict[str, list[Evidence]], memory: dict) -> tuple[SetDesign, list[str]]:
    per_place = named_pieces(p, s)
    named = sorted({x for v in per_place.values() for x in v})
    goal = (f"Genre: {p.genre}.\nPlaces:\n" +
            "\n".join(f"- {pl.id}: {pl.name} ({pl.kind}, {pl.time}): {pl.description}" for pl in p.places) +
            f"\nPieces the screenplay refers to by name: {', '.join(named) or 'none'}\n" +
            "".join(f"  in {pid}: {', '.join(v)}\n" for pid, v in per_place.items() if v) +
            f"Story objects:\n" + "\n".join(f"- {o.id}: {o.name}: {o.description}" for o in p.objects) +
            "\n\nWhat the retriever found about the places:\n" +
            "\n".join(f"{pid}:\n" + source("\n".join(e.cite() for e in ev)) for pid, ev in evidence.items() if pid in {pl.id for pl in p.places}))  # fmt: skip
    tools = {
        "search_assets": ("search the asset kit; args {\"query\": str}; returns ids, sizes (m) and tags", lambda a: search_assets(a.get("query", ""), p.genre)),
        "search_book": ("search the book; args {\"query\": str}", lambda a: source("\n".join(e.cite() for e in book.search([a.get("query", "")], chapter=n, k=3)))),
        "check_sets": ("check a draft SetDesign; args = the draft", lambda a: check_sets(SetDesign.model_validate(a), p, named)),
    }
    design = gw.react("sets", SET_SYSTEM, goal, tools, SetDesign, check=lambda d: check_sets(d, p, named), max_steps=10)
    return complete_sets(design, p, per_place)


def complete_sets(d: SetDesign, p: Plan, per_place: dict[str, list[str]]) -> tuple[SetDesign, list[str]]:
    """Deterministic completion: every place, every named piece and every object
    gets something the engine can build. Each addition is noted in the report."""
    kit = kit_assets()
    notes: list[str] = []
    places = {pd.id: pd for pd in d.places}
    out_places = []
    for pl in p.places:
        pd = places.get(pl.id) or PlaceDesign(id=pl.id, size="medium", lighting="daylight" if pl.kind == "exterior" else "warm_interior")
        if pl.id not in places:
            notes.append(f"place {pl.id}: no design, used a plain room")
        pieces = [pc for pc in pd.pieces if pc.asset in kit and kit[pc.asset].get("kit") and not pc.asset.startswith(STRUCTURAL) and genre_ok(kit[pc.asset], p.genre)]
        if len(pieces) < len(pd.pieces):
            notes.append(f"place {pl.id}: dropped {len(pd.pieces) - len(pieces)} piece(s) the kit cannot build")
        have = {pc.name for pc in pieces if pc.name}
        for name in per_place.get(pl.id, []):
            if name in have:
                continue
            kind = furniture_name(name) or "cabinet"
            where = "center" if kind == "table" else "back_wall"
            pieces.append(PieceChoice(asset=FURNITURE[kind], name=name[:24], where=where, seat=kind in ("bench", "chair", "stool", "bed")))
            notes.append(f"place {pl.id}: added {FURNITURE[kind]} as {name!r}")
        out_places.append(pd.model_copy(update={"pieces": pieces}))
    objects = {o.id: o for o in d.objects if o.asset in kit and kit[o.asset].get("kit")}
    for o in p.objects:
        if o.id in objects:
            continue
        words = tokens(f"{o.id.replace('_', ' ')} {o.name} {o.description}")
        stand = next((SYNONYMS[w] for w in words if w in SYNONYMS and SYNONYMS[w] not in FURNITURE), "pouch")
        asset = {"coin": "props.Coin_Pile", "pouch": "props.Pouch_Large", "key": "props.Key_Gold", "scroll": "props.Scroll_2",
                 "candlestick": "props.CandleStick", "candle": "props.Candle_1", "mug": "props.Mug"}.get(stand, "props.Pouch_Large")  # fmt: skip
        objects[o.id] = ObjectChoice(id=o.id, asset=asset)
        notes.append(f"object {o.id}: used {asset} as a stand-in")
    return SetDesign(places=out_places, objects=list(objects.values())), notes


def search_assets(query: str, genre: str, k: int = 8) -> list[dict]:
    items = [a for a in registry()["assets"] if a.get("kit") and genre_ok(a, genre) and not a["id"].startswith(STRUCTURAL)]
    docs = [" ".join([a["id"].split(".")[-1].replace("_", " "), *a.get("tags", []), a.get("description", "")]) for a in items]
    words = tokens(query.replace("_", " "))
    query = " ".join([*words, *(SYNONYMS[w] for w in words if w in SYNONYMS)])
    ranked = BM25(docs).rank(query, list(range(len(items))))
    q = set(tokens(query))
    hits = [items[i] for i in ranked if q & set(tokens(docs[i]))][:k]
    return [{"id": a["id"], "size_m": a.get("size_m"), "tags": a.get("tags", [])[:5]} for a in hits]


def check_sets(d: SetDesign, p: Plan, named: list[str]) -> list[str]:
    errs = []
    kit = kit_assets()
    have = {pd.id for pd in d.places}
    errs += [f"no design for place {pl.id}" for pl in p.places if pl.id not in have]
    names = set()
    for pd in d.places:
        for pc in pd.pieces:
            a = kit.get(pc.asset)
            if not a or not a.get("kit"):
                errs.append(f"{pd.id}: {pc.asset} is not a kit asset (use search_assets)")
            elif pc.asset.startswith(STRUCTURAL):
                errs.append(f"{pd.id}: {pc.asset} is part of the building; the room makes its own floor, walls, door and windows")
            elif not genre_ok(a, p.genre):
                errs.append(f"{pd.id}: {pc.asset} is a fantasy asset")
            if pc.name:
                names.add(pc.name)
    errs += [f"no piece is named {n!r} (the screenplay uses it; pick the nearest kit piece)" for n in named if n not in names and n not in BUILTIN]
    objs = {o.id for o in d.objects}
    errs += [f"no asset for object {o.id}" for o in p.objects if o.id not in objs]
    for o in d.objects:
        a = kit.get(o.asset)
        if not a or not a.get("kit"):
            errs.append(f"object {o.id}: {o.asset} is not a kit asset")
        elif max(a.get("size_m") or [9]) > 1.4:
            errs.append(f"object {o.id}: {o.asset} is too big to hold")
    return errs


# ---- retrieval plan ------------------------------------------------------------------------


def gather(book: BookStore, n: int, p: Plan) -> dict[str, list[Evidence]]:
    """RAG for the designers: multi-query searches per person and per place."""
    out: dict[str, list[Evidence]] = {}
    for c in p.cast:
        first = c.name.split()[0]
        out[c.id] = book.search([c.name, f"{first} hair face eyes", f"{first} wore dressed coat", f"{first} tall old young"], chapter=n, k=4)
    for pl in p.places:
        out[pl.id] = book.search([pl.name, pl.description], chapter=n, k=3)
    return out


def safe_id(text: str) -> str:
    s = re.sub(r"[^a-z0-9_]+", "_", text.lower()).strip("_")
    return (s if s and s[0].isalpha() else f"x_{s}")[:32]


_ = SceneDraft  # re-exported for callers
