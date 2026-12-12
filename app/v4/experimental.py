"""Run the legacy AI studio with explicit, budgeted Anthropic access."""

import json
import time

import httpx

from .credentials import provider_headers
from .runners import (
    BudgetExceeded, BuildRequest, BuildResult, Cancelled, PipelineUnavailable,
    TransientError, read_chapters,
)

# Dollars per million tokens. Only models with a known pricing ceiling can run here.
PRICES = {
    "claude-sonnet-4-6": (3, 15),
    "claude-haiku-4-5": (1, 5),
    "claude-opus-4-6": (5, 25),
}
MESSAGES = "https://api.anthropic.com/v1/messages"


class ExperimentalRunner:
    def build_chapter(self, req: BuildRequest, progress, cancelled) -> BuildResult:
        from studio.build import build_chapter
        from studio.index import Indexer
        from studio.llm import Model

        class BudgetedModel(Model):
            def ask(self, system, task, items, schema, effort="medium", check=None, repairs=2):
                used = sum(call.repairs for call in self.ledger.calls)
                ledger.check_cancelled()
                return super().ask(system, task, items, schema, effort, check,
                                   min(repairs, max(0, req.budget.max_repairs - used)))

        if req.llm.provider != "anthropic" or req.llm.models["default"] not in PRICES:
            raise PipelineUnavailable()
        chapters = read_chapters(req.book_dir)
        ledger = MeteredTransport(req, cancelled)
        try:
            with httpx.Client(headers=provider_headers("anthropic", req.llm.api_key),
                              timeout=30, trust_env=False) as client:
                model = BudgetedModel(lambda *args: ledger.send(client, *args), cache=req.checkpoint_dir / "model.json")
                index_path = req.book_dir / "studio" / "index.json"
                progress("indexing", {"done": 0, "total": len(chapters) + 1})
                if not index_path.exists():
                    indexer = Indexer(model)
                    indexed = []
                    for n, chapter in enumerate(chapters):
                        indexed.append(indexer.chapter(n, chapter))
                        progress("indexing", {"done": n + 1, "total": len(chapters) + 1})
                    from studio.index import BookIndex, Person

                    result = indexer.cast(indexed)
                    BookIndex(result["synopsis"], indexed, [Person(**p) for p in result["cast"]]).save(index_path)
                progress("indexing", {"done": len(chapters) + 1, "total": len(chapters) + 1})
                progress("directing", {"done": 0, "total": 1})
                build_chapter(model, req.book_dir, chapters, req.chapter)
                story = json.loads((req.book_dir / f"studio-c{req.chapter}.story.json").read_text())
                progress("directing", {"done": 1, "total": 1})
        except Exception as error:
            error.report = ledger.report
            raise
        return BuildResult(story, ledger.report)


class MeteredTransport:
    def __init__(self, req, cancelled):
        self.budget = req.budget
        self.cancelled = cancelled
        self.deadline = time.monotonic() + req.budget.max_seconds
        self.model = req.llm.models["default"]
        self.rates = PRICES[self.model]
        self.counts = {"calls": 0, "input_tokens": 0, "output_tokens": 0, "estimated_usd": 0, "model": self.model}
        self.count_calls = 0

    @property
    def report(self):
        return {"usage": self.counts}

    def send(self, client, system, prompt, schema, _effort):
        self.check_cancelled()
        budget = self.budget
        counts = self.counts
        if counts["calls"] >= budget.max_calls or self.count_calls >= budget.max_tool_calls:
            raise BudgetExceeded()
        request = {
            "model": self.model, "system": system, "messages": [{"role": "user", "content": prompt}],
            "output_config": {"format": {"type": "json_schema", "schema": schema}},
        }
        self.count_calls += 1
        estimate = post(client, f"{MESSAGES}/count_tokens", request)["input_tokens"]
        rate_in, rate_out = self.rates
        dollars_left = budget.max_usd - counts["estimated_usd"]
        tokens_affordable = int((dollars_left * 1_000_000 - estimate * rate_in) / rate_out)
        max_output = min(8192, budget.max_output_tokens - counts["output_tokens"], tokens_affordable)
        if counts["input_tokens"] + estimate > budget.max_input_tokens or max_output <= 0:
            raise BudgetExceeded()
        self.check_cancelled()
        counts["calls"] += 1
        result = post(client, MESSAGES, {**request, "max_tokens": max_output})
        used = result["usage"]
        input_tokens = used["input_tokens"] + used.get("cache_read_input_tokens", 0) + used.get("cache_creation_input_tokens", 0)
        output_tokens = used["output_tokens"]
        charge = (input_tokens * rate_in + output_tokens * rate_out) / 1_000_000
        counts["input_tokens"] += input_tokens
        counts["output_tokens"] += output_tokens
        counts["estimated_usd"] += charge
        answer = next((part["text"] for part in result["content"] if part["type"] == "text"), "null")
        return json.loads(answer), {"input_tokens": input_tokens, "output_tokens": output_tokens, "cost_usd": charge}

    def check_cancelled(self):
        if self.cancelled():
            raise Cancelled()
        if time.monotonic() >= self.deadline:
            raise BudgetExceeded()


def post(client, url, payload):
    try:
        result = client.post(url, json=payload)
        if result.status_code in (408, 429, 500, 502, 503, 504):
            raise TransientError()
        result.raise_for_status()
        return result.json()
    except httpx.TransportError:
        raise TransientError() from None
    except (httpx.HTTPStatusError, ValueError):
        raise PipelineUnavailable() from None
