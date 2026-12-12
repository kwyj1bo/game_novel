"""Build one chapter from the command line (local use).

    python -m studio.v4 BOOK_DIR --chapter 1 --provider fake|claude_code|anthropic \\
        --preset standard --out story.json --report report.json

With --reassemble, a chapter already built is rebuilt from its checkpoint with
the current casting, layout and choreography code, and no model is called.

BOOK_DIR holds chapters.json and book.json (see demos/books/). The book is
copied to a work directory first, so its memory files do not change the
source. The anthropic provider reads ANTHROPIC_API_KEY; claude_code uses the
local Claude Code sign-in (a Claude subscription) and never an API key.
"""

import argparse
import dataclasses
import json
import os
import shutil
import sys
import time
from pathlib import Path

from . import api


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m studio.v4")
    ap.add_argument("book", type=Path)
    ap.add_argument("--chapter", type=int, default=1)
    ap.add_argument("--provider", default="fake", choices=["fake", "claude_code", "anthropic"])
    ap.add_argument("--preset", default="standard", choices=list(api.PRESETS))
    ap.add_argument("--max-seconds", type=int, help="override the preset's time limit")
    ap.add_argument("--work", type=Path, default=Path(".studio-v4"))
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--report", type=Path)
    ap.add_argument("--reassemble", action="store_true", help="rebuild from the checkpoint without model calls")
    a = ap.parse_args(argv)

    key = os.environ.get("ANTHROPIC_API_KEY") if a.provider == "anthropic" else None
    if a.provider == "anthropic" and not key and not a.reassemble:
        ap.error("set ANTHROPIC_API_KEY for the anthropic provider")
    budget = api.PRESETS[a.preset]
    if a.max_seconds:
        budget = dataclasses.replace(budget, max_seconds=a.max_seconds)
    work = a.work / a.book.name
    if not (work / "chapters.json").exists():
        work.mkdir(parents=True, exist_ok=True)
        for f in ("chapters.json", "book.json"):
            shutil.copy(a.book / f, work / f)
    req = api.BuildRequest(book_dir=work, tenant="local", llm=api.LLMConfig(a.provider, api.Secret(key)), budget=budget,
                           checkpoint_dir=a.work / f"{a.book.name}-ch{a.chapter}-{a.preset}-{a.provider}", chapter=a.chapter, preset=a.preset)  # fmt: skip
    t0 = time.time()

    def progress(stage, info):
        u = info.get("usage", {})
        print(f"[{time.time() - t0:6.0f}s] {stage:22} calls={u.get('calls', 0)} tools={u.get('tool_calls', 0)} "
              f"tokens={u.get('input_tokens', 0)}/{u.get('output_tokens', 0)} ~${u.get('cost_usd', 0):.2f}", flush=True)  # fmt: skip

    try:
        result = api.reassemble_chapter(req) if a.reassemble else api.build_chapter(req, progress, lambda: False)
    except api.StudioError as e:
        print(f"failed: {e}", file=sys.stderr)
        if a.report:
            a.report.parent.mkdir(parents=True, exist_ok=True)
            a.report.write_text(json.dumps({"failed": str(e), **e.report}, indent=1))
        return 1
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(result.story, indent=1, ensure_ascii=False) + "\n")
    report = {**result.report, "wall_seconds": round(time.time() - t0, 1)}
    if a.report:
        a.report.parent.mkdir(parents=True, exist_ok=True)
        a.report.write_text(json.dumps(report, indent=1) + "\n")
    print(f"wrote {a.out} ({len(result.story['scenes'])} scenes) in {report['wall_seconds']}s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
