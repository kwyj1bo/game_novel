"""Exercise the service without a provider or the cinematic studio."""

import json
import time

from .runners import (
    BUILD_STAGES, EXPERIMENTAL_STAGES, BuildRequest, BuildResult, Cancelled, IndexRequest, IndexResult, read_chapters,
)


class FakeRunner:
    def __init__(self, delay: float = 0.01):
        self.delay = delay

    def index_book(self, req: IndexRequest, progress, cancelled) -> IndexResult:
        self._stage(req, "indexing", len(read_chapters(req.book_dir)), progress, cancelled)
        return IndexResult(self._report())

    def build_chapter(self, req: BuildRequest, progress, cancelled) -> BuildResult:
        stages = EXPERIMENTAL_STAGES if req.mode == "experimental" else BUILD_STAGES
        for stage in stages:
            if stage != "publishing":
                self._stage(req, stage, 2, progress, cancelled)
        title = read_chapters(req.book_dir)[req.chapter - 1].title
        story = {
            "$schema": "/story.schema.json", "version": 4, "id": "preview",
            "title": title, "start": "opening",
            # Offline test story: labelled as made by rules, never as AI output.
            "meta": {"generator": "v4-fake-runner", "mode": req.mode if req.mode in ("deterministic", "cinematic", "experimental") else "deterministic",
                     "provenance": "rules", "note": "offline test story from the fake pipeline"},
            "actors": {"reader": {"name": "Reader"}},
            "places": {"room": {"title": "A quiet room", "kind": "interior", "size": [6, 5], "lighting": "warm_interior", "pieces": []}},
            "scenes": {
                "opening": {
                    "location": "room", "cast": {"reader": "center"},
                    "beats": [{"narrate": "The reader turns the page."}],
                    "ending": {"kind": "victory", "title": "The End", "text": "The chapter ends."},
                }
            },
        }
        return BuildResult(story, self._report())

    def _stage(self, req, stage, total, progress, cancelled):
        marker = req.checkpoint_dir / f"{stage}.json"
        if marker.exists():
            progress(stage, {"done": total, "total": total})
            return
        progress(stage, {"done": 0, "total": total})
        for step in range(1, total + 1):
            time.sleep(self.delay)
            if cancelled():
                raise Cancelled()
            progress(stage, {"done": step, "total": total})
        temp = marker.with_suffix(".tmp")
        temp.write_text(json.dumps({"done": total}))
        temp.replace(marker)

    @staticmethod
    def _report():
        return {
            "usage": {"calls": 1, "input_tokens": 22, "output_tokens": 11, "estimated_usd": 0},
            "cache": {"hits": 0, "misses": 1}, "validation": {"passed": True, "errors": 0}, "repairs": 0,
            "trace": [{"task": "fake", "model": "fake", "seconds": 0.0, "input_tokens": 22, "output_tokens": 11,
                       "cost_usd": 0.0, "cached": False, "repairs": 0, "tool_calls": 0, "ok": True}],
        }
