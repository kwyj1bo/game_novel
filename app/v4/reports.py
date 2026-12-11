"""Keep numeric metrics and discard free text from pipeline reports."""

MAX_METRIC = 10**15
MAX_INTEGER = 2**31 - 1

CACHE_FIELDS = ("hits", "misses", "reads", "writes", "reused", "total")
VALIDATION_FIELDS = ("passed", "errors", "warnings", "issues", "checks", "repairs", "attempts", "valid")
REPAIR_FIELDS = ("attempts", "fixed", "remaining", "total", "applied")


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
