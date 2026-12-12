"""Deterministic production: plan + screenplay + designs -> a V4 story.

No model is called here. The same inputs always give the same story.

- casting:      a Look becomes a rigged actor (kit body, outfit parts, hair,
                palette, height, build, manner, age proportions)
- layout:       a PlaceDesign becomes a PlaceSpec: pieces go along walls,
                in corners or on the table without overlapping; named pieces
                give the marks the screenplay uses (at_table, seat_bench)
- choreography: semantic beats become engine beats: walk to an object before
                taking it, approach before giving, stand up before walking,
                open a container with the open_container animation, a
                listener turns to the speaker
- direction:    a shot grammar picks the camera: establishing at a new place,
                two-shot when two people first talk, over-the-shoulder for
                exchanges, close-up for strong emotion, detail for objects,
                reaction when someone's feelings change
- structure:    scenes chain in order; the scene with a decision point ends
                in a choice; wrong options play their branch and end in
                failure; the last scene ends in victory
"""

from __future__ import annotations

import hashlib
import math

from .agents import kit_assets
from .schemas import Beat, CastDesign, Look, Plan, PlaceDesign, Screenplay, SetDesign

SUBTITLE = ["#f2d7a0", "#e6c3d8", "#c9d2d6", "#b8e0c2", "#f0b8a0", "#c8c0f0", "#e8e0a8", "#a8d8e8"]
STYLE = {
    "plaster": ("village.Floor_WoodDark", "village.Wall_Plaster_Straight", "village.Wall_Plaster_Window_Wide_Flat", "village.Wall_Plaster_Door_Flat"),
    "wood": ("village.Floor_WoodLight", "village.Wall_Plaster_Straight", "village.Wall_Plaster_Window_Wide_Flat", "village.Wall_Plaster_Door_Flat"),
    "brick": ("village.Floor_Brick", "village.Wall_UnevenBrick_Straight", "village.Wall_UnevenBrick_Window_Wide_Flat", "village.Wall_UnevenBrick_Door_Flat"),
}
SIZE = {("interior", "small"): (6, 5), ("interior", "medium"): (8, 6), ("interior", "large"): (10, 8),
        ("exterior", "small"): (12, 9), ("exterior", "medium"): (14, 10), ("exterior", "large"): (18, 12)}  # fmt: skip
MOOD = {"angry": "angry", "afraid": "scared", "tense": "urgent"}
STRONG = {"angry", "afraid", "sad", "surprised"}
SEATS = ("Chair", "Stool", "Bench")
CONTAINERS = ("Chest", "Cabinet")


def sid(text: str) -> str:
    return hashlib.sha1(text.encode()).hexdigest()


# ---- casting ------------------------------------------------------------------------


def actor(look: Look, name: str, age: str, i: int) -> dict:
    sex = look.body
    parts = ["body", "legs", "arms", "feet_boots" if (look.outfit == "ranger" and sex == "male") else "feet"]
    outfit = [f"outfit.{sex}.{look.outfit}.{p}" for p in parts]
    if look.outfit == "ranger" and look.hood:
        outfit.append(f"outfit.{sex}.ranger.head_hood")
    rigged: dict = {"body": sex, "outfit": outfit, "outfitStyle": look.outfit_style,
                    "palette": {"skin": look.skin, "hair": look.hair_color}, "build": round(look.build, 2)}  # fmt: skip
    if look.hair and not (look.outfit == "ranger" and look.hood):
        rigged["hair"] = look.hair
    if look.beard and sex == "male":
        rigged["beard"] = "hair.beard"
    if look.manner == "reserved":
        rigged["manner"] = "reserved"
    # The plan's age shapes the body (a child's proportions, an older person's stoop).
    # "young" means a young adult: adult proportions.
    body_age = {"child": "child", "old": "older"}.get(age)
    if body_age:
        rigged["age"] = body_age
    voice = {"child": 1.25, "young": 1.1, "adult": 1.0, "old": 0.85}[age] * (1.05 if sex == "female" else 1.0)
    return {"name": name, "height": round(look.height, 2), "gender": "m" if sex == "male" else "f",
            "voice": round(voice, 2), "subtitleColor": SUBTITLE[i % len(SUBTITLE)], "rigged": rigged}  # fmt: skip


# ---- layout -------------------------------------------------------------------------


def footprint(asset: str) -> tuple[float, float, float]:
    s = kit_assets().get(asset, {}).get("size_m") or [0.8, 0.8, 0.8]
    return float(s[0]), float(s[1]), float(s[2])


# Pieces longer than this (large tables, beds, benches) never stand across a corner.
LONG = 1.6


def layout(pd: PlaceDesign, title: str, kind: str, time: str) -> dict:
    w, d = SIZE[(kind, pd.size)]
    spec: dict = {"title": title[:60], "kind": kind, "size": [w, d], "lighting": pd.lighting, "entrance": "right", "pieces": [], "anchors": {}}
    if kind == "interior":
        floor, wall, window, door = STYLE[pd.style]
        spec.update(floor=floor, wall=wall, wallWindow=window, wallDoor=door, door="village.Door_1_Flat", windows=1 if time == "night" else 2)
    else:
        spec.update(backdrop=pd.backdrop, ground=pd.ground or "#4f5a3a")
    # Cursors along each wall; the right wall keeps its middle free for the door.
    hw, hd = w / 2, d / 2
    cursor = {"back_wall": -hw + 0.6, "left_wall": -hd + 0.9, "right_wall": -hd + 0.9}
    corners = {"back_left": (-hw + 0.8, -hd + 0.8, math.pi / 4), "back_right": (hw - 0.8, -hd + 0.8, -math.pi / 4),
               "front_left": (-hw + 0.8, hd - 1.6, 3 * math.pi / 4), "front_right": (hw - 0.8, hd - 1.6, -3 * math.pi / 4)}  # fmt: skip
    taken: list[tuple[float, float, float, float]] = []  # x, z, half width, half depth (axis-aligned)
    if kind == "interior":
        # Keep the way in clear: nothing stands inside the door (the right wall's middle).
        taken.append((hw - 0.6, 0.0, 0.6, 0.9))
    table: dict | None = None
    on_table = 0

    def half(sx: float, sz: float, yaw: float) -> tuple[float, float]:
        if abs(abs(yaw) - math.pi / 2) < 0.1:
            return sz / 2, sx / 2
        if abs(yaw) > 0.1 and abs(yaw) < 3:  # corners, turned 45 degrees
            m = (sx + sz) / (2 * math.sqrt(2))
            return m, m
        return sx / 2, sz / 2

    def free(x: float, z: float, hx: float, hz: float) -> bool:
        return all(abs(x - a) > hx + ax + 0.12 or abs(z - b) > hz + az + 0.12 for a, b, ax, az in taken)

    for pc in pd.pieces:
        sx, sy, sz = footprint(pc.asset)
        y, yaw = 0.0, 0.0
        on = pc.where  # where the piece ended up (a wall, a corner or the centre)
        if pc.where == "on_table" and table is not None:
            tx, tz = table["at"]
            x, z, y = tx - 0.35 + 0.35 * (on_table % 3), tz + (0.12 if on_table % 2 else -0.12), footprint(table["asset"])[1]
            on_table += 1
            spec["pieces"].append(_piece(pc, [round(x, 2), round(z, 2)], 0.0, round(y, 2)))
            continue
        if kind == "exterior":
            x, z, yaw = _exterior_spot(len(spec["pieces"]), w, d, max(sx, sz) / 2, lambda x, z, r: free(x, z, r, r))
        elif pc.where in cursor:
            spot = _wall_spot(pc.where, cursor, sx, sz, hw, hd)
            x, z, yaw = spot[:3] if spot else (0.0, -0.6, 0.0)
            on = spot[3] if spot else "center"
        elif pc.where in corners and max(sx, sz) > LONG:
            # A long piece turned across a corner blocks the room: put it along the nearer wall.
            wall = {"back_left": "back_wall", "back_right": "back_wall", "front_left": "left_wall", "front_right": "right_wall"}[pc.where]
            spot = _wall_spot(wall, cursor, sx, sz, hw, hd)
            x, z, yaw = spot[:3] if spot else (0.0, -0.6, 0.0)
            on = spot[3] if spot else "center"
        elif pc.where in corners:
            x, z, yaw = corners[pc.where]
            m = (sx + sz) / (2 * math.sqrt(2))
            x -= math.copysign(max(0, m - 0.7), x)
            z -= math.copysign(max(0, m - 0.7), z)
        else:  # center
            x, z = 0.0, -0.6
        hx, hz = half(sx, sz, yaw)
        # Slide along the wall (or outward from the centre) until nothing overlaps.
        step = (0.3, 0.0) if on == "back_wall" else (0.0, 0.3) if on in ("left_wall", "right_wall") else (0.3, 0.2)
        x0, z0 = x, z
        for k in range(1, 30):
            if free(x, z, hx, hz):
                break
            sign = 1 if k % 2 else -1
            x, z = x0 + sign * step[0] * ((k + 1) // 2), z0 + sign * step[1] * ((k + 1) // 2) if step[0] == 0 else z0 + step[1] * ((k + 1) // 2)
        x = max(-hw + hx + 0.15, min(hw - hx - 0.15, x))
        z = max(-hd + hz + 0.15, min(hd - hz - 0.5, z))
        taken.append((x, z, hx, hz))
        p = _piece(pc, [round(x, 2), round(z, 2)], round(yaw, 3), y)
        if pc.seat or any(s in pc.asset for s in SEATS):
            p["seat"] = True
        spec["pieces"].append(p)
        if "Table" in pc.asset and table is None:
            table = p
    # Standing spots for the cast: an arc in front of the room's centre, pushed
    # forward until no piece of furniture is in the way.
    spots: list[tuple[float, float]] = []
    for i in range(4):
        a = -0.75 + 0.5 * i
        for push in (0.0, 0.4, 0.8, 1.2, 1.6, 2.0):
            x, z = math.sin(a) * 1.6, 0.9 + (1 - math.cos(a)) * 0.6 + push
            if all(abs(x - px) > ax + 0.4 or abs(z - pz) > az + 0.4 for px, pz, ax, az in taken) or push == 2.0:
                break
        z = min(z, hd - 0.6)
        spots.append((x, z))
        spec["anchors"][f"spot_{i + 1}"] = {"at": [round(x, 2), round(z, 2)]}
    if kind == "interior":
        # In front of the back wall, where the windows are, clear of furniture.
        # With the back wall full (a long table there), stand in front of the furniture.
        def clear_at(x: float, z: float) -> bool:
            return all(abs(x - px) > ax + 0.4 or abs(z - pz) > az + 0.4 for px, pz, ax, az in taken)

        x, z = next(((x, z) for z in (-hd + 0.9 + 0.3 * k for k in range(8)) for x in (0.0, 1.2, -1.2, 2.4, -2.4) if clear_at(x, z)), (0.0, -hd + 0.9))
        spec["anchors"]["window"] = {"at": [round(x, 2), round(z, 2)]}
    return spec


def _piece(pc, at, yaw, y) -> dict:
    out: dict = {"asset": pc.asset, "at": at}
    if yaw:
        out["yaw"] = yaw
    if y:
        out["y"] = y
    if pc.name:
        out["name"] = pc.name
    return out


def _along(where, cursor, width, depth, hw, hd):
    """The next place along a wall; the piece's back is to the wall."""
    c = cursor[where]
    cursor[where] = c + width + 0.35
    if where == "back_wall":
        return c + width / 2, -hd + depth / 2 + 0.2, 0.0
    if where == "left_wall":
        return -hw + depth / 2 + 0.2, c + width / 2, math.pi / 2
    return hw - depth / 2 - 0.2, c + width / 2, -math.pi / 2


def _wall_spot(where, cursor, width, depth, hw, hd):
    """A place along a wall that fits: the right wall skips the door, and a piece
    too long for the space left moves to the left wall, then the back wall.
    None when no wall has room."""
    for wall in dict.fromkeys([where, "left_wall", "back_wall"]):
        end = hw - 0.2 if wall == "back_wall" else hd - 0.2
        c = cursor[wall]
        if wall == "right_wall" and -0.9 < c + width and c < 0.9:  # leave the door free
            c = 0.9
        if c + width <= end:
            cursor[wall] = c
            return (*_along(wall, cursor, width, depth, hw, hd), wall)
    return None  # no wall has room: the caller puts it in the middle of the room


def _exterior_spot(i, w, d, r, free):
    for k in range(40):
        a = (i * 2.399 + k * 0.7) % (2 * math.pi)
        rad = 2.2 + (k % 5) * 0.8
        x, z = math.cos(a) * rad * w / 14, math.sin(a) * rad * d / 14 - 0.8
        if free(x, z, r) and not (abs(x) < 1.8 and 0 < z < 2.4):  # keep the acting area free
            return x, z, -a + math.pi / 2
    return (i - 3) * 1.4, -d / 2 + 1.5, 0.0


# ---- choreography and direction -------------------------------------------------------


class Choreographer:
    def __init__(self, plan: Plan, places: dict[str, dict], objects: dict[str, dict]):
        self.plan = plan
        self.places = places
        self.objects = objects
        self.cast = {c.id for c in plan.cast}
        self.owner = {k: v.get("owner") for k, v in objects.items()}
        self.seated: dict[str, str] = {}  # who -> seat mark
        self.pos: dict[str, str] = {}  # who -> last mark
        self.location: str | None = None
        self.stats = {"beats_in": 0, "beats_out": 0, "inserted": 0, "shots": 0, "dropped": []}

    # Marks the place offers, by the name the screenplay used.
    def marks(self, place: str) -> set[str]:
        spec = self.places[place]
        out = {"entrance", "door", "center", "offstage", *spec.get("anchors", {})}
        for p in spec["pieces"]:
            if p.get("name"):
                out.update({p["name"], f"seat_{p['name']}" if p.get("seat") else f"at_{p['name']}", f"at_{p['name']}"})
        return out

    def piece(self, place: str, name: str | None) -> dict | None:
        return next((p for p in self.places[place]["pieces"] if name and p.get("name") == name), None)

    def stand_mark(self, place: str, target: str | None) -> str:
        """Where to walk for a target: a person, an object, a piece or a mark."""
        if not target:
            return "center"
        if target in self.cast or target in self.objects:
            return target
        marks = self.marks(place)
        if f"at_{target}" in marks:
            return f"at_{target}"
        return target if target in marks else "center"

    def scene(self, sc, cast_marks: dict[str, str]) -> list[dict]:
        new_place = sc.place != self.location
        if new_place:
            self.seated = {}
        self.location = sc.place
        self.pos.update(cast_marks)
        out: list[dict] = []
        if new_place:
            dark = self.places[sc.place]["lighting"] in ("candlelit", "moonlit")
            out += [{"music": "dread" if dark else "mystery"}, {"shot": "establishing"}]
        else:
            out.append({"shot": "wide"})
        last_speaker, talked, emotion = None, False, {}
        for b in sc.beats:
            self.stats["beats_in"] += 1
            add = self.beat(sc.place, b, last_speaker, talked, emotion)
            if b.type == "say" and b.who:
                talked = talked or (last_speaker is not None and last_speaker != b.who)
                last_speaker = b.who
            out += add
        self.stats["beats_out"] += len(out)
        self.stats["shots"] += sum("shot" in x for x in out)
        return out

    def beat(self, place: str, b: Beat, last_speaker, talked, emotion) -> list[dict]:
        who = b.who
        out: list[dict] = []

        def up():  # someone seated must stand before walking
            if who in self.seated:
                out.append({"stand": who})
                self.seated.pop(who)
                self.stats["inserted"] += 1

        if b.type == "narrate":
            return [{"narrate": b.text}]
        if b.type == "say":
            if who != last_speaker:
                listener = last_speaker if last_speaker and last_speaker != who else None
                feel = b.emotion or emotion.get(who)
                if feel in STRONG:
                    out.append({"shot": "close", "on": who})
                elif listener and not talked:
                    out.append({"shot": "two", "on": who, "with": listener})
                elif listener:
                    out.append({"shot": "ots", "on": who, "with": listener})
                else:
                    out.append({"shot": "medium", "on": who})
                if listener:
                    out.append({"look": listener, "at": who})
                    self.stats["inserted"] += 1
            line: dict = {"say": who, "text": b.text}
            mood = MOOD.get(b.emotion or emotion.get(who, ""))
            if mood:
                line["mood"] = mood
            out.append(line)
            return out
        if b.type == "emote":
            emotion[who] = b.emotion
            return [{"emote": who, "emotion": b.emotion}, {"shot": "reaction", "on": who}]
        if b.type == "move":
            up()
            to = self.stand_mark(place, b.to)
            if to == who:
                return out
            out += [{"shot": "wide"}, {"move": who, "to": to}]
            self.pos[who] = to
            return out
        if b.type == "act":
            if b.use in ("sit_down", "sit_idle", "sit_talk"):
                return self.beat(place, Beat(type="sit", who=who, target=b.target), last_speaker, talked, emotion)
            if b.use in ("stand_up", "get_up"):
                return self.beat(place, Beat(type="stand", who=who), last_speaker, talked, emotion)
            perf: dict = {"perform": who, "use": b.use}
            target = b.target if b.target in self.cast or b.target in self.objects or (b.target and b.target in self.marks(place)) else None
            if target and target != who:
                perf["target"] = target
            if b.use in ("open_container", "open_door") and b.target and self.openable(place, b.target):
                return [{"together": [perf, {"open": b.target}]}]
            return [perf]
        if b.type == "take":
            obj = b.object
            holder = self.owner.get(obj)
            if holder and holder != who:
                return self.beat(place, Beat(type="give", who=holder, object=obj, to=who), last_speaker, talked, emotion)
            if holder == who:
                self.stats["dropped"].append(f"{who} already holds {obj}")
                return []
            up()
            spec = self.objects.get(obj, {})
            if spec.get("hidden") and not spec.get("_revealed"):  # it must be seen before it is taken
                spec["_revealed"] = True
                out.append({"reveal": obj})
                self.stats["inserted"] += 1
            out += [{"move": who, "to": obj}, {"perform": who, "use": "pick_up", "target": obj}, {"take": obj, "actor": who}, {"shot": "detail", "on": obj}]
            self.stats["inserted"] += 3
            self.owner[obj] = who
            return out
        if b.type == "give":
            obj, to = b.object, b.to
            if self.owner.get(obj) != who or not to or to == who:
                self.stats["dropped"].append(f"give {obj}: {who} does not hold it")
                return []
            up()
            out += [{"move": who, "to": to}, {"shot": "two", "on": who, "with": to},
                    {"together": [{"perform": who, "use": "give", "target": to}, {"perform": to, "use": "receive", "target": who}]},
                    {"give": obj, "from": who, "to": to}]  # fmt: skip
            self.stats["inserted"] += 3
            self.owner[obj] = to
            return out
        if b.type == "put":
            obj = b.object
            if self.owner.get(obj) != who:
                self.stats["dropped"].append(f"put {obj}: {who} does not hold it")
                return []
            up()
            at = self.stand_mark(place, b.target or b.to)
            if at in self.cast or at in self.objects:
                at = "center"
            out += [{"move": who, "to": at}, {"perform": who, "use": "put_down"}, {"put": obj, "at": at}]
            self.stats["inserted"] += 2
            self.owner[obj] = None
            return out
        if b.type == "reveal":
            if not self.objects.get(b.object, {}).get("hidden"):
                return []
            self.objects[b.object]["_revealed"] = True
            return [{"reveal": b.object}, {"shot": "detail", "on": b.object}]
        if b.type in ("open", "close"):
            name = b.target or b.object
            if not name or not self.openable(place, name):
                self.stats["dropped"].append(f"{b.type} {name}: nothing openable")
                return []
            beat = {b.type: name}
            if who and b.type == "open":
                up()
                return [*out, {"move": who, "to": self.stand_mark(place, name)},
                        {"together": [{"perform": who, "use": "open_container" if name != "door" else "open_door", "target": name}, beat]}]  # fmt: skip
            return [beat]
        if b.type == "restyle":
            return [{"restyle": who, "hair": None if b.hair == "none" else b.hair}, {"shot": "medium", "on": who}]
        if b.type == "sit":
            if who in self.seated:
                return []
            p = self.piece(place, b.target)
            mark = f"seat_{b.target}" if p and p.get("seat") else None
            self.seated[who] = mark or "here"
            return [{"sit": who, "at": mark}] if mark else [{"sit": who}]
        if b.type == "stand":
            if who not in self.seated:
                return []
            self.seated.pop(who)
            return [{"stand": who}]
        return []

    def openable(self, place: str, name: str) -> bool:
        if name == "door":
            return self.places[place]["kind"] == "interior"
        p = self.piece(place, name)
        return bool(p and any(c in p["asset"] for c in CONTAINERS))

    def cast_marks(self, sc_cast: list[str], place: str) -> dict[str, str]:
        """Where each person stands when the scene starts."""
        marks = self.marks(place)
        out: dict[str, str] = {}
        spots = [f"spot_{i}" for i in range(1, 5)]
        same = place == self.location
        for who in sc_cast:
            m = self.seated.get(who) if same else None
            if m and m != "here":
                out[who] = m
                continue
            p = self.pos.get(who) if same else None
            if p and p in marks and p not in out.values() and p not in self.cast and p not in self.objects:
                out[who] = p
                continue
            out[who] = next((s for s in spots if s not in out.values()), "center")
        return out


def first_beats(beats: list[dict]) -> dict[str, dict]:
    """Each person's first beat in a scene (beats inside `together` count in order)."""
    out: dict[str, dict] = {}
    for b in beats:
        for one in b.get("together", [b]):
            for key in ("perform", "move", "say", "emote", "sit", "stand", "look", "take", "give", "restyle"):
                who = one.get(key)
                if isinstance(who, str) and key == "give":
                    who = one.get("from")
                if isinstance(who, str):
                    out.setdefault(who, one)
    return out


def enter_from_offstage(marks: dict[str, str], beats: list[dict]) -> dict[str, str]:
    """Someone whose first act in a scene is opening the door comes in from
    outside: they wait offstage, not in the room they are about to enter."""
    first = first_beats(beats)
    return {who: "offstage" if first.get(who, {}).get("use") == "open_door" else m for who, m in marks.items()}


# ---- the whole story --------------------------------------------------------------------


# Longest side, in metres, of things people carry: real sizes, so a coin is a
# coin and a key fits in the hand. Matched in order against the kit asset id.
HAND_SIZES = [
    ("Coin_Pile", 0.09), ("Coin", 0.045), ("Key", 0.09), ("Pouch_Large", 0.16), ("Pouch", 0.11), ("Bag", 0.3),
    ("Scroll", 0.2), ("Book_Stack", 0.25), ("Book", 0.22), ("Candle_1", 0.13), ("CandleStick", 0.2), ("Mug", 0.11),
    ("Bottle", 0.24), ("Potion", 0.13), ("Table_Knife", 0.2), ("Table_Plate", 0.24), ("Lantern", 0.3),
]  # fmt: skip


def object_size(asset: str) -> float:
    return next((size for key, size in HAND_SIZES if key in asset), 0.18)


def assemble(plan: Plan, sp: Screenplay, cast: CastDesign, sets: SetDesign, meta: dict) -> tuple[dict, dict]:
    looks = {l.id: l for l in cast.looks}
    actors = {c.id: actor(looks[c.id], c.name, c.age, i) for i, c in enumerate(plan.cast) if c.id in looks}
    places: dict[str, dict] = {}
    designs = {pd.id: pd for pd in sets.places}
    for pl in plan.places:
        pd = designs.get(pl.id) or PlaceDesign(id=pl.id, size="medium", lighting="daylight" if pl.kind == "exterior" else "warm_interior")
        places[pl.id] = layout(pd, pl.name, pl.kind, pl.time)
    assets = {o.id: o.asset for o in sets.objects}
    revealed = {b.object for sc in sp.scenes for b in sc.beats if b.type == "reveal"}
    objects: dict[str, dict] = {}
    for o in plan.objects:
        if o.id not in assets:
            continue
        spec: dict = {"asset": assets[o.id], "name": o.name, "size": object_size(assets[o.id])}
        if o.starts_with and o.starts_with in actors:
            spec["owner"] = o.starts_with
        else:
            place = o.starts_at or next((sc.place for sc in sp.scenes if any(b.object == o.id for b in sc.beats)), plan.places[0].id)
            table = next((p for p in places[place]["pieces"] if p.get("name") and "Table" in p["asset"]), None)
            spec.update(place=place, at=f"at_{table['name']}" if table else "center")
            if table:
                spec["y"] = round(footprint(table["asset"])[1], 2)
        if o.id in revealed and "owner" not in spec:
            spec["hidden"] = True
        objects[o.id] = spec

    ch = Choreographer(plan, places, objects)
    scenes: dict[str, dict] = {}
    order = [sc.id for sc in sp.scenes]
    choice_after = {c.after_event: (i, c) for i, c in enumerate(plan.choices)}
    branch_states: list[tuple] = []
    used_choices: set[int] = set()
    for k, sc in enumerate(sp.scenes):
        marks = ch.cast_marks(sc.cast, sc.place)
        beats = ch.scene(sc, marks)
        scene = {"title": sc.title or None, "location": sc.place, "cast": enter_from_offstage(marks, beats), "beats": beats}
        if not scene["title"]:
            scene.pop("title")
        hit = next((choice_after[e] for e in sc.events if e in choice_after and choice_after[e][0] not in used_choices), None)
        nxt = order[k + 1] if k + 1 < len(order) else None
        if hit:
            ci, c = hit
            used_choices.add(ci)
            revealed = {oid for oid, o in objects.items() if o.get("_revealed")}
            branch_states.append((ci, sc.place, sc.cast, dict(ch.owner), dict(ch.seated), dict(ch.pos), revealed))
            options = [{"label": c.canonical, "correct": True, "goto": nxt or "victory"}]
            options += [{"label": w.label, "correct": False, "goto": f"wrong_{ci}_{oi}"} for oi, w in enumerate(c.wrong)]
            rot = int(sid(c.prompt)[:2], 16) % len(options)  # the right answer is not always first
            options = options[rot:] + options[:rot]
            scene["choice"] = {"prompt": c.prompt, "seconds": 14, "options": options}
        elif nxt:
            scene["goto"] = nxt
        else:
            scene["ending"] = {"kind": "victory", "title": sp.victory_title, "text": sp.victory_text}
        scenes[sc.id] = scene
    if "victory" in {o["goto"] for s in scenes.values() for o in s.get("choice", {}).get("options", [])}:
        last = sp.scenes[-1]
        scenes["victory"] = {"location": last.place, "cast": ch.cast_marks(last.cast, last.place),
                             "beats": [{"shot": "wide"}], "ending": {"kind": "victory", "title": sp.victory_title, "text": sp.victory_text}}  # fmt: skip
    # Wrong branches play from the state at their choice point.
    final_owner, final_seated, final_pos, final_loc = dict(ch.owner), dict(ch.seated), dict(ch.pos), ch.location
    for ci, place, cast_ids, owner, seated, pos, revealed in branch_states:
        c = plan.choices[ci]
        for oi in range(len(c.wrong)):
            wb = next((w for w in sp.wrong_branches if w.choice == ci and w.option == oi), None)
            ch.owner, ch.seated, ch.pos, ch.location = dict(owner), dict(seated), dict(pos), place
            # What was revealed by the choice point, not what the right path revealed later.
            for oid, o in objects.items():
                o["_revealed"] = oid in revealed
            marks = ch.cast_marks(cast_ids, place)
            fake_scene = type("S", (), {"place": place, "beats": wb.beats if wb else []})
            beats = ch.scene(fake_scene, marks)[1:]  # same place: no re-establishing shot
            scenes[f"wrong_{ci}_{oi}"] = {"location": place, "cast": marks, "beats": beats or [{"narrate": c.wrong[oi].consequence}],
                                          "ending": {"kind": "failure", "title": wb.ending_title if wb else "It Went Wrong",
                                                     "text": wb.ending_text if wb else c.wrong[oi].consequence}}  # fmt: skip
    ch.owner, ch.seated, ch.pos, ch.location = final_owner, final_seated, final_pos, final_loc
    for o in objects.values():
        o.pop("_revealed", None)
    story = {
        "id": meta["id"], "title": plan.title, "subtitle": meta.get("subtitle", ""), "version": 4, "meta": meta["meta"],
        "start": order[0], "actors": actors, "objects": objects, "places": places, "scenes": scenes,
    }  # fmt: skip
    stats = dict(ch.stats)
    stats["scenes"] = len(scenes)
    stats["dropped"] = stats["dropped"][:20]
    return story, stats
