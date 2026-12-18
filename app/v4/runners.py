"""Bridge service requests to the studio and the rule pipeline."""

import json
from dataclasses import dataclass
from importlib import import_module
from inspect import signature
from pathlib import Path
from typing import Callable, Protocol

from .credentials import ModelAccess

BUILD_STAGES = (
    "planning", "retrieving", "writing", "designing_characters", "building_environments",
    "choreographing", "directing", "validating", "repairing", "publishing",
)
INDEX_STAGES = ("indexing",)
RULE_STAGES = ("planning", "writing", "publishing")
EXPERIMENTAL_STAGES = ("indexing", "directing", "publishing")
TERMINAL = ("ready", "failed", "cancelled")
STAGES = ("queued", "indexing", *BUILD_STAGES, *TERMINAL)

PRESET_LIMITS = {
    "preview": (60, 12, 180_000, 30_000, 1, 300, 0.75),
    "standard": (120, 35, 500_000, 90_000, 2, 900, 3),
    "cinematic": (200, 70, 1_000_000, 180_000, 4, 1800, 8),
}


def stages_for(job):
    if job.type == "index_book":
        return INDEX_STAGES
    if job.mode == "deterministic":
        return RULE_STAGES
    if job.mode == "experimental":
        return EXPERIMENTAL_STAGES
    return BUILD_STAGES


class Cancelled(Exception):
    pass


class BudgetExceeded(Exception):
    pass


class PipelineUnavailable(Exception):
    pass


class TransientError(Exception):
    pass


Progress = Callable[[str, dict], None]
Cancellation = Callable[[], bool]


@dataclass(frozen=True)
class Budget:
    max_calls: int
    max_tool_calls: int
    max_input_tokens: int
    max_output_tokens: int
    max_repairs: int
    max_seconds: int
    max_usd: float


def budget_for(preset: str, max_usd: float) -> Budget:
    *limits, ceiling = PRESET_LIMITS[preset]
    return Budget(*limits, min(ceiling, max_usd))


@dataclass(frozen=True)
class IndexRequest:
    book_dir: Path
    tenant: str
    llm: ModelAccess
    budget: Budget
    checkpoint_dir: Path


@dataclass(frozen=True)
class BuildRequest(IndexRequest):
    chapter: int
    preset: str
    mode: str = "cinematic"


@dataclass(frozen=True)
class IndexResult:
    report: dict


@dataclass(frozen=True)
class BuildResult:
    story: dict
    report: dict


class PipelineRunner(Protocol):
    def index_book(self, req: IndexRequest, progress: Progress, cancelled: Cancellation) -> IndexResult: ...
    def build_chapter(self, req: BuildRequest, progress: Progress, cancelled: Cancellation) -> BuildResult: ...


class StudioRunner:
    def index_book(self, req: IndexRequest, progress: Progress, cancelled: Cancellation) -> IndexResult:
        result = self._run("index_book", "IndexRequest", req, progress, cancelled)
        return IndexResult(getattr(result, "report", {}))

    def build_chapter(self, req: BuildRequest, progress: Progress, cancelled: Cancellation) -> BuildResult:
        result = self._run("build_chapter", "BuildRequest", req, progress, cancelled)
        return BuildResult(result.story, result.report)

    def _run(self, method, request_class, req, progress, cancelled):
        try:
            api = import_module("studio.v4.api")
        except ImportError:
            raise PipelineUnavailable() from None
        llm = api.LLMConfig(provider=req.llm.provider, api_key=req.llm.api_key, models=req.llm.models)
        values = {
            "book_dir": req.book_dir, "tenant": req.tenant, "llm": llm,
            "budget": api.Budget(**vars(req.budget)), "checkpoint_dir": req.checkpoint_dir,
        }
        if isinstance(req, BuildRequest):
            values.update(chapter=req.chapter, preset=req.preset)
        else:
            params = signature(api.IndexRequest).parameters
            if "source_path" in params:
                values["source_path"] = next(req.book_dir.glob("source.*"))
        try:
            return getattr(api, method)(getattr(api, request_class)(**values), progress, cancelled)
        except api.Cancelled as error:
            stopped = Cancelled()
            stopped.report = getattr(error, "report", {})
            raise stopped from None
        except api.BudgetExceeded as error:
            # Some runners attach usage when a budget stops the build.
            failure = BudgetExceeded()
            failure.report = getattr(error, "report", {})
            raise failure from None


class RuleRunner:
    def build_chapter(self, req: BuildRequest, progress: Progress, cancelled: Cancellation) -> BuildResult:
        from pipeline.__main__ import book_hero, build_chapter, load_catalog
        from pipeline.analyze import analyze

        chapters = read_chapters(req.book_dir)
        catalog = load_catalog()
        progress("planning", {"done": 0, "total": len(chapters)})
        analyses = []
        for number, chapter in enumerate(chapters, 1):
            if cancelled():
                raise Cancelled()
            analyses.append(analyze(chapter.paragraphs, catalog))
            progress("planning", {"done": number, "total": len(chapters)})
        chapter = chapters[req.chapter - 1]
        source = json.loads((req.book_dir / "book.json").read_text())["title"]
        progress("writing", {"done": 0, "total": 1})
        story, *_ = build_chapter(chapter, catalog, source, book_hero(analyses), analyses[req.chapter - 1])
        progress("writing", {"done": 1, "total": 1})
        return BuildResult(story, {})


def read_chapters(book_dir: Path):
    from pipeline.text import Chapter

    return [Chapter(**chapter) for chapter in json.loads((book_dir / "chapters.json").read_text())]
