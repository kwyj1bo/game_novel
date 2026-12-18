"""Keep numeric metrics and discard free text from pipeline reports."""

import re

MAX_METRIC = 10**15
MAX_INTEGER = 2**31 - 1

CACHE_FIELDS = ("hits", "misses", "reads", "writes", "reused", "total")
VALIDATION_FIELDS = ("passed", "errors", "warnings", "issues", "checks", "repairs", "attempts", "valid")
REPAIR_FIELDS = ("attempts", "fixed", "remaining", "total", "applied")
TRACE_FIELDS = ("seconds", "input_tokens", "output_tokens", "cache_read_tokens", "cost_usd", "repairs", "tool_calls", "cached", "ok")
MAX_TRACE = 200
# Names in a trace come from fixed lists: the studio's tasks and graph nodes,
# and model ids. Anything else (free text, a key) is shown as "other".
TASKS = frozenset({"plan", "screenplay", "repair", "review", "cast", "sets", "queries", "fake"})
NODES = frozenset({"plan", "retrieve", "write", "review", "rewrite", "design_cast", "design_sets",
                   "choreograph", "validate", "fix", "publish"})
MODEL = re.compile(r"(claude-(opus|sonnet|haiku|fable|mythos)-\d(-\d)?|fake)")


def count(value) -> int:
    return int(value) if type(value) in (float, int) and 0 <= value <= MAX_METRIC else 0


def cost(value) -> float | None:
    if type(value) in (int, float) and 0 <= value <= MAX_METRIC:
        return float(value)
    return None


def work_units(value) -> int:
    return min(count(value), MAX_INTEGER)


def metrics(raw, fields):
    if not isinstance(raw, dict):
        return {}
    return {
        key: value for key in fields if (value := raw.get(key)) is not None
        and (type(value) is bool or (type(value) in (float, int) and 0 <= value <= MAX_METRIC))
    }


def name(value, allowed) -> str:
    return value if isinstance(value, str) and value in allowed else "other"


def model_name(value) -> str:
    return value if isinstance(value, str) and MODEL.fullmatch(value) else "other"


def trace(raw) -> list[dict]:
    """Per-call records: identifier names and numbers, nothing else."""
    if not isinstance(raw, list):
        return []
    return [{"task": name(item.get("task"), TASKS), "model": model_name(item.get("model")), **metrics(item, TRACE_FIELDS)}
            for item in raw[-MAX_TRACE:] if isinstance(item, dict)]


def node_times(raw) -> dict:
    """Seconds and visits per workflow node (graph node names)."""
    if not isinstance(raw, dict):
        return {}
    seconds, visits = raw.get("stage_seconds"), raw.get("node_visits")
    seconds = seconds if isinstance(seconds, dict) else {}
    visits = visits if isinstance(visits, dict) else {}
    out = {}
    for node in list(seconds)[:40] + [k for k in list(visits)[:40] if k not in seconds]:
        if node in NODES:
            out[node] = {k: v for k, v in (("seconds", seconds.get(node)), ("visits", visits.get(node)))
                         if type(v) in (int, float) and 0 <= v <= MAX_METRIC}
    return out


def sanitized_report(raw, stage_ids) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    repairs = raw.get("repairs")
    stages = raw.get("stages", {})
    if isinstance(stages, list):
        stages = {item.get("stage", item.get("id")): item for item in stages
                  if isinstance(item, dict) and isinstance(item.get("stage", item.get("id")), str)}
    if not isinstance(stages, dict):
        stages = {}
    return {
        "cache": metrics(raw.get("cache", raw.get("cache_stats")), CACHE_FIELDS),
        "validation": metrics(raw.get("validation"), VALIDATION_FIELDS),
        "repairs": metrics(repairs, REPAIR_FIELDS) if isinstance(repairs, dict) else count(repairs),
        "trace": trace(raw.get("trace")),
        "nodes": node_times(raw),
        "stages": {
            stage: metrics(stages[stage], ("duration_seconds", "seconds", "done", "total"))
            for stage in stage_ids if stage in stages
        },
    }


def usage_metrics(raw, access) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    totals = raw.get("usage", {})
    totals = totals if isinstance(totals, dict) else {}
    charges = raw.get("cost", {})
    charges = charges if isinstance(charges, dict) else {}
    provider = access.provider if access else None
    model = None
    if access:
        reported = totals.get("model")
        model = reported if reported in access.models.values() else access.models.get("default")
    return {
        "provider": provider, "model": model, "calls": work_units(totals.get("calls")),
        "input_tokens": count(totals.get("input_tokens", totals.get("tokens_in"))),
        "output_tokens": count(totals.get("output_tokens", totals.get("tokens_out"))),
        "estimated_usd": cost(totals.get("estimated_usd", charges.get("estimated_usd", totals.get("cost_usd")))) or 0,
        "actual_usd": cost(totals.get("actual_usd", charges.get("actual_usd"))),
    }
