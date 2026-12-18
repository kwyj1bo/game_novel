"""Structured outputs of the studio's model calls (pydantic).

Every model answer is parsed into one of these. The JSON schema sent to the
model comes from the same class, so what the model is asked for and what the
code accepts cannot drift apart. Free text is short and bounded.
"""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

Id = Field(pattern=r"^[a-z][a-z0-9_]{0,31}$")


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ---- narrative plan ------------------------------------------------------------


class Event(Strict):
    id: str = Id
    what: str = Field(max_length=200)
    who: list[str] = Field(default_factory=list, max_length=8)  # cast ids
    paras: list[int] = Field(default_factory=list, max_length=12)  # chapter paragraph numbers (evidence)
    causes: list[str] = Field(default_factory=list, max_length=6)  # ids of earlier events that lead to this one
    importance: Literal["core", "supporting"] = "core"


class CastMember(Strict):
    id: str = Id
    name: str = Field(max_length=40)
    role: str = Field(max_length=80)
    sex: Literal["male", "female"]
    age: Literal["child", "young", "adult", "old"] = "adult"


class PlaceNeed(Strict):
    id: str = Id
    name: str = Field(max_length=60)
    kind: Literal["interior", "exterior"]
    time: Literal["day", "dusk", "night"] = "day"
    description: str = Field(max_length=240)
    paras: list[int] = Field(default_factory=list, max_length=8)


class ObjectNeed(Strict):
    id: str = Id
    name: str = Field(max_length=40)
    description: str = Field(max_length=120)
    starts_with: Optional[str] = None  # cast id holding it at the start, or None
    starts_at: Optional[str] = None  # place id where it lies at the start


class WrongOption(Strict):
    label: str = Field(max_length=90)
    consequence: str = Field(max_length=200)


class ChoicePoint(Strict):
    after_event: str = Id
    who: str = Id  # whose decision it is
    prompt: str = Field(max_length=110)
    canonical: str = Field(max_length=90)  # what the character does in the book
    wrong: list[WrongOption] = Field(min_length=1, max_length=2)


class Plan(Strict):
    title: str = Field(max_length=70)
    genre: Literal["contemporary", "historical", "adventure", "fantasy"]
    summary: str = Field(max_length=500)
    cast: list[CastMember] = Field(min_length=1, max_length=8)
    places: list[PlaceNeed] = Field(min_length=1, max_length=4)
    objects: list[ObjectNeed] = Field(default_factory=list, max_length=6)
    events: list[Event] = Field(min_length=2, max_length=16)
    choices: list[ChoicePoint] = Field(min_length=1, max_length=2)


# ---- screenplay ------------------------------------------------------------------

ACTIONS = ("say", "narrate", "act", "move", "take", "give", "put", "reveal", "open", "close", "sit", "stand", "emote")


class Beat(Strict):
    """One thing that happens. `act` uses an action from the uses catalogue."""

    type: Literal["say", "narrate", "act", "move", "take", "give", "put", "reveal", "open", "close", "sit", "stand", "emote", "restyle"]
    who: Optional[str] = None  # cast id doing it
    text: Optional[str] = Field(default=None, max_length=300)  # line (say) or narration
    use: Optional[str] = None  # act: a use from the catalogue (pick_up, sad, point...)
    target: Optional[str] = None  # cast id, object id or a named piece of the place
    object: Optional[str] = None  # take/give/put/reveal: object id
    to: Optional[str] = None  # give: cast id; move: cast id, piece name or "entrance"/"center"
    emotion: Optional[Literal["calm", "happy", "sad", "angry", "afraid", "surprised", "tense"]] = None
    hair: Optional[str] = None  # restyle: the new hair asset id ("none" for no hair)
    para: Optional[int] = None  # source paragraph this beat comes from


class SceneDraft(Strict):
    id: str = Id
    title: Optional[str] = Field(default=None, max_length=60)
    place: str = Id
    cast: list[str] = Field(min_length=1, max_length=6)
    events: list[str] = Field(default_factory=list, max_length=8)  # plan event ids this scene shows
    beats: list[Beat] = Field(min_length=2, max_length=40)


class WrongBranch(Strict):
    """What plays after a wrong option, before its ending."""

    choice: int  # index into plan.choices
    option: int  # index into that choice's wrong options
    beats: list[Beat] = Field(min_length=1, max_length=12)
    ending_title: str = Field(max_length=40)
    ending_text: str = Field(max_length=240)


class Screenplay(Strict):
    scenes: list[SceneDraft] = Field(min_length=1, max_length=8)
    wrong_branches: list[WrongBranch] = Field(min_length=1, max_length=4)
    victory_title: str = Field(max_length=40)
    victory_text: str = Field(max_length=240)


# ---- evaluation --------------------------------------------------------------------


class Issue(Strict):
    scene: str
    problem: str = Field(max_length=200)
    fix: str = Field(max_length=200)


class NarrativeReview(Strict):
    """LLM-as-judge rubric scores (1-5) and the scenes that need work."""

    coverage: int = Field(ge=1, le=5)  # do the scenes show every core event?
    causality: int = Field(ge=1, le=5)  # does each event follow from what came before?
    fidelity: int = Field(ge=1, le=5)  # true to the source, no invented facts?
    staging: int = Field(ge=1, le=5)  # are actions physical and specific, not narrated?
    choices: int = Field(ge=1, le=5)  # are the choices the character's real decision?
    issues: list[Issue] = Field(default_factory=list, max_length=6)


# ---- design ------------------------------------------------------------------------


class Look(Strict):
    id: str = Id
    body: Literal["male", "female"]
    outfit: Literal["peasant", "ranger"]
    outfit_style: int = Field(ge=1, le=3)
    hood: bool = False
    hair: Optional[str] = None  # hair asset id
    beard: bool = False
    skin: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    hair_color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    height: float = Field(ge=1.0, le=2.1)
    build: float = Field(ge=0.85, le=1.15)
    manner: Literal["expressive", "reserved"] = "expressive"
    evidence: list[int] = Field(default_factory=list, max_length=6)  # paragraphs that describe them


class CastDesign(Strict):
    looks: list[Look]


class PieceChoice(Strict):
    asset: str  # kit asset id from search_assets
    name: Optional[str] = Field(default=None, pattern=r"^[a-z][a-z0-9_]{0,23}$")  # for pieces the story uses
    where: Literal["center", "back_wall", "left_wall", "right_wall", "back_left", "back_right", "front_left", "front_right", "on_table"]
    seat: bool = False


class PlaceDesign(Strict):
    id: str = Id
    size: Literal["small", "medium", "large"]
    lighting: Literal["warm_interior", "candlelit", "daylight", "overcast", "dusk", "moonlit", "modern_indoor"]
    style: Literal["plaster", "brick", "wood"] = "plaster"
    backdrop: Literal["none", "village", "forest", "fields"] = "none"
    ground: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    pieces: list[PieceChoice] = Field(default_factory=list, max_length=14)


class ObjectChoice(Strict):
    id: str = Id
    asset: str


class SetDesign(Strict):
    places: list[PlaceDesign]
    objects: list[ObjectChoice] = Field(default_factory=list)


# ---- ReAct step ---------------------------------------------------------------------


class Step(Strict):
    """One ReAct step: think, then call a tool or finish."""

    thought: str = Field(max_length=400)
    action: str  # a tool name, or "finish"
    args: str = "{}"  # the tool's arguments as a JSON object
