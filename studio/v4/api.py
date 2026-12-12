"""The studio's public interface: what the service (app/v4) calls.

build_chapter turns one chapter of an uploaded book into a playable V4 story.
index_book prepares the book once (search index and cast memory).
Both report progress by stage and stop when `cancelled()` returns True.
See docs/V4_CONTRACTS.md for the contract and docs/ARCHITECTURE.md for the design.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

STAGES = (
    "queued", "indexing", "planning", "retrieving", "writing", "designing_characters",
    "building_environments", "choreographing", "directing", "validating", "repairing",
    "publishing", "ready", "failed", "cancelled",
)

Progress = Callable[[str, dict], None]
Cancellation = Callable[[], bool]


class Secret:
    """Holds a key without ever printing it (repr, str and logs show a mask)."""

    def __init__(self, value: str | None):
        self._value = value or ""

    def get_secret_value(self) -> str:
        return self._value

    def __repr__(self) -> str:
        return "Secret('••••')" if self._value else "Secret('')"

    __str__ = __repr__


@dataclass(frozen=True)
class LLMConfig:
    """Which provider and key to use. provider: anthropic (the user's own key),
    claude_code (the operator's local Claude subscription; local CLI only) or
    fake (offline, deterministic; tests and demos)."""

    provider: str = "fake"
    api_key: object = field(default=None, repr=False)  # SecretStr-like: has get_secret_value(); never logged
    models: dict = field(default_factory=dict)  # task or tier -> model id overrides

    def __post_init__(self):
        if isinstance(self.api_key, str):  # a plain string is wrapped so no repr or log can show it
            object.__setattr__(self, "api_key", Secret(self.api_key))

    def key(self) -> str:
        if self.api_key is None:
            return ""
        get = getattr(self.api_key, "get_secret_value", None)
        return get() if get else str(self.api_key)


@dataclass(frozen=True)
class Budget:
    max_calls: int = 60
    max_tool_calls: int = 12
    max_input_tokens: int = 180_000
    max_output_tokens: int = 30_000
    max_repairs: int = 1
    max_seconds: int = 300
    max_usd: float = 0.75


PRESETS = {
    "preview": Budget(60, 12, 180_000, 30_000, 1, 300, 0.75),
    "standard": Budget(120, 35, 500_000, 90_000, 2, 900, 3),
    "cinematic": Budget(200, 70, 1_000_000, 180_000, 4, 1800, 8),
}


@dataclass(frozen=True)
class IndexRequest:
    book_dir: Path
    tenant: str
    llm: LLMConfig
    budget: Budget
    checkpoint_dir: Path


@dataclass(frozen=True)
class BuildRequest(IndexRequest):
    chapter: int = 1  # 1-based
    preset: str = "preview"


@dataclass(frozen=True)
class IndexResult:
    report: dict


@dataclass(frozen=True)
class BuildResult:
    story: dict
    report: dict


class StudioError(Exception):
    def __init__(self, message: str = "", report: dict | None = None):
        super().__init__(message)
        self.report = report or {}


class BudgetExceeded(StudioError):
    pass


class Cancelled(StudioError):
    pass


class BuildFailed(StudioError):
    pass


def index_book(req: IndexRequest, progress: Progress, cancelled: Cancellation) -> IndexResult:
    from .indexing import index_book as run

    return IndexResult(run(req, progress, cancelled))


def build_chapter(req: BuildRequest, progress: Progress, cancelled: Cancellation) -> BuildResult:
    from .graph import run_build

    story, report = run_build(req, progress, cancelled)
    return BuildResult(story, report)


def reassemble_chapter(req: BuildRequest) -> BuildResult:
    """Rebuild a built chapter from its checkpoint with no model call (after an engine or layout fix)."""
    from .graph import reassemble

    story, report = reassemble(req)
    return BuildResult(story, report)
