"""The fake provider: deterministic, offline, schema-valid answers.

Used by the tests and by anyone running the pipeline without a model. It reads
the same prompts a real model would (names from the chapter, the plan in the
screenwriter's prompt, the cast list in the designer's goal), so the whole
graph runs end to end. Its stories are simple and are labelled
`generator: fake` in the story's meta. They are not AI output.

Its first screenplay tells the discovery instead of showing it; its review
asks for that fix, so the evaluator -> repair loop runs too.
"""

from __future__ import annotations

import json
import re
from collections import Counter

from .gateway import Reply

NAME = re.compile(r"\b([A-Z][a-z]{2,})\b")
SKIP = set("The And But Then When What Where Who Why How His Her Their There This That Chapter Book Yes Now Here She They Our Your Not For With From Into After Before".split())
FEMALE = re.compile(r"\b(she|her|hers|mrs|miss|mother|wife|girl|woman|lady)\b", re.I)


def fake_transport(task: str, system: str, prompt: str, schema: dict, effort: str) -> Reply:
    out = ANSWERS[task](prompt) if task in ANSWERS else {}
    text = json.dumps(out)
    return Reply(text, input_tokens=len(prompt) // 4, output_tokens=len(text) // 4)


def _names(prompt: str) -> list[str]:
    src = prompt.split("<source>", 1)[-1]
    counts = Counter(n for n in NAME.findall(src) if n not in SKIP)
    names = [n for n, c in counts.most_common(6) if c >= 2][:2]
    return names or ["Ann", "Tom"]


def _sex(prompt: str, name: str) -> str:
    near = " ".join(m.group(0) for m in re.finditer(rf"{name}[^.]{{0,80}}", prompt))
    return "female" if FEMALE.search(near) else "male"


def plan(prompt: str) -> dict:
    a, b = _names(prompt)
    ia, ib = a.lower(), b.lower()
    return {
        "title": f"{a} and {b}", "genre": "historical",
        "summary": f"{a} finds a letter and must decide whether to show it to {b}.",
        "cast": [{"id": ia, "name": a, "role": "the hero", "sex": _sex(prompt, a), "age": "adult"},
                 {"id": ib, "name": b, "role": "a friend", "sex": _sex(prompt, b), "age": "adult"}],
        "places": [{"id": "room", "name": "A small room", "kind": "interior", "time": "day", "description": "A plain room with a table and a chest.", "paras": [0]}],
        "objects": [{"id": "letter", "name": "the letter", "description": "a folded letter", "starts_at": "room"}],
        "events": [
            {"id": "arrive", "what": f"{a} comes into the room", "who": [ia], "paras": [0], "causes": [], "importance": "core"},
            {"id": "find", "what": f"{a} finds the letter", "who": [ia], "paras": [1], "causes": ["arrive"], "importance": "core"},
            {"id": "decide", "what": f"{a} shows the letter to {b}", "who": [ia, ib], "paras": [2], "causes": ["find"], "importance": "core"},
        ],
        "choices": [{"after_event": "find", "who": ia, "prompt": f"What does {a} do with the letter?", "canonical": f"Give it to {b}",
                     "wrong": [{"label": "Burn it", "consequence": "The truth is lost for ever."}]}],
    }  # fmt: skip


def screenplay(prompt: str, repaired: bool = False) -> dict:
    p = json.loads(prompt.split("Plan:\n", 1)[1].split("\n\nChapter text:", 1)[0])
    a, b = p["cast"][0]["id"], p["cast"][1]["id"]
    place = p["places"][0]["id"]
    obj = p["objects"][0]["id"] if p["objects"] else None
    s1 = [{"type": "narrate", "text": "Morning light falls across the room."},
          {"type": "move", "who": a, "to": "table"}, *([{"type": "act", "who": a, "use": "look_around"}] if repaired else []),
          {"type": "say", "who": a, "text": "Something is lying on the table.", "para": 1}]
    if obj:
        s1 += [{"type": "take", "who": a, "object": obj}, {"type": "emote", "who": a, "emotion": "surprised"}]
    s2 = [{"type": "say", "who": b, "text": "What have you found?"}, {"type": "move", "who": a, "to": b}]
    if obj:
        s2 += [{"type": "give", "who": a, "object": obj, "to": b}]
    s2 += [{"type": "act", "who": b, "use": "read"}, {"type": "say", "who": b, "text": "Then it is true.", "emotion": "sad"},
           {"type": "sit", "who": b, "target": "bench"}]
    return {
        "scenes": [{"id": "found", "title": "The Letter", "place": place, "cast": [a, b], "events": ["arrive", "find"], "beats": s1},
                   {"id": "shown", "place": place, "cast": [a, b], "events": ["decide"], "beats": s2}],
        "wrong_branches": [{"choice": 0, "option": 0, "beats": [{"type": "act", "who": a, "use": "throw"},
                            {"type": "narrate", "text": "The letter curls and blackens in the grate."}],
                            "ending_title": "Ashes", "ending_text": "Nobody ever learns what the letter said."}],
        "victory_title": "The Truth", "victory_text": "The letter is read, and nothing is the same again.",
    }  # fmt: skip


def review(prompt: str) -> dict:
    if '"look_around"' not in prompt.split("Screenplay:", 1)[-1].split("Chapter:", 1)[0]:
        return {"coverage": 5, "causality": 4, "fidelity": 4, "staging": 3, "choices": 4,
                "issues": [{"scene": "found", "problem": "The discovery is told, not shown.", "fix": "Let the hero look around before speaking."}]}  # fmt: skip
    return {"coverage": 5, "causality": 4, "fidelity": 4, "staging": 4, "choices": 4, "issues": []}


def repair(prompt: str) -> dict:
    return screenplay(prompt.split("\n\nThe current screenplay:", 1)[0], repaired=True)


def _step(prompt: str, tool: str, args: dict, finish) -> dict:
    if "Steps so far:" not in prompt:
        return {"thought": f"First I look up what I need with {tool}.", "action": tool, "args": json.dumps(args)}
    return {"thought": "I have enough to finish.", "action": "finish", "args": json.dumps(finish(prompt))}


def cast(prompt: str) -> dict:
    people = re.findall(r"^- ([a-z][a-z0-9_]*): ([^,]+), [^,]+, (male|female), (\w+)$", prompt, re.M)
    hair = {"male": "hair.simple_parted", "female": "hair.buns"}

    def finish(_):
        return {"looks": [{"id": i, "body": sex, "outfit": "peasant", "outfit_style": 1 + k % 3, "hair": hair[sex], "beard": False,
                           "skin": "#e2b48f", "hair_color": "#5a3a22", "height": 1.62 if sex == "female" else 1.76, "build": 1.0,
                           "manner": "expressive", "evidence": []} for k, (i, _, sex, _) in enumerate(people)]}  # fmt: skip

    return _step(prompt, "search_book", {"query": people[0][1] if people else "hair"}, finish)


def sets(prompt: str) -> dict:
    places = re.findall(r"^- ([a-z][a-z0-9_]*): .+ \((interior|exterior), \w+\)", prompt, re.M)
    objects = re.findall(r"^- ([a-z][a-z0-9_]*): ", prompt.split("Story objects:", 1)[-1].split("\n\n", 1)[0], re.M)
    named = prompt.split("by name: ", 1)[-1].split("\n", 1)[0]
    named = [] if named.strip() == "none" else [n.strip() for n in named.split(",")]
    kit = {"table": "props.Table_Large", "bench": "props.Bench", "chest": "props.Chest_Wood", "chair": "props.Chair_1", "bed": "props.Bed_Twin1", "stool": "props.Stool"}

    def finish(_):
        pieces = [{"asset": kit.get(n, "props.Crate_Wooden"), "name": n, "where": "center" if n == "table" else "back_wall", "seat": n in ("bench", "chair", "stool")} for n in named]
        pieces += [{"asset": "props.Bookcase_2", "where": "left_wall"}, {"asset": "props.Barrel", "where": "back_right"}]
        return {"places": [{"id": i, "size": "medium", "lighting": "warm_interior" if k == "interior" else "daylight", "style": "plaster",
                            "backdrop": "none" if k == "interior" else "village", "pieces": pieces} for i, k in places],
                "objects": [{"id": o, "asset": "props.Scroll_2"} for o in objects]}  # fmt: skip

    return _step(prompt, "search_assets", {"query": "table"}, finish)


ANSWERS = {"plan": plan, "screenplay": screenplay, "review": review, "repair": repair, "cast": cast, "sets": sets}
