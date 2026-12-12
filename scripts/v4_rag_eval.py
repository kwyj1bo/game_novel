"""Measure paragraph retrieval against fixed labels with cached, offline MiniLM."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODEL = "sentence-transformers/all-MiniLM-L6-v2"
sys.path.insert(0, str(ROOT))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--queries", type=Path, default=ROOT / "docs/evidence/rag_eval_queries.json")
    parser.add_argument("--output", type=Path, default=ROOT / "docs/evidence/rag_eval.json")
    args = parser.parse_args()
    # No downloads, remote inference, or silent BM25 fallback in this measurement.
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", NOVEL_EMBEDDINGS="1",
                      NOVEL_EMBEDDING_MODEL=MODEL, HF_HUB_DISABLE_TELEMETRY="1")
    from huggingface_hub import snapshot_download
    from studio.v4.indexing import BookStore

    snapshot = Path(snapshot_download(MODEL, local_files_only=True))
    labels = json.loads(args.queries.read_text())
    book_dir = ROOT / labels["book"]
    started = time.perf_counter()
    store = BookStore(book_dir)
    paragraphs = {f"c{c + 1}p{p}": text for c, chapter in enumerate(store.chapters)
                  for p, text in enumerate(chapter.paragraphs)}
    validate_labels(labels["queries"], paragraphs)
    if store.index.encoder is None:
        raise RuntimeError("MiniLM unavailable. Refusing to report BM25 as embeddings or hybrid.")
    results = {}
    for mode in ("bm25", "embeddings", "hybrid"):
        rows = []
        for query in labels["queries"]:
            ranked = [p.ref for p in store.search([query["query"]], chapter=1, earlier=False,
                                                k=len(paragraphs), mode=mode)]
            rows.append({"id": query["id"], "kind": query["kind"], "relevant": query["relevant"],
                         "ranked": ranked, **score(ranked, set(query["relevant"]))})
        results[mode] = {
            "metrics": {key: sum(row[key] for row in rows) / len(rows)
                        for key in ("precision_at_1", "precision_at_5", "recall_at_5", "reciprocal_rank")},
            "queries": rows,
        }
    report = {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "command": " ".join(["python", *sys.argv]),
        "python": platform.python_version(), "platform": platform.platform(),
        "book": labels["book"], "chapters_sha256": digest(book_dir / "chapters.json"),
        "queries_sha256": digest(args.queries), "query_count": len(labels["queries"]),
        "query_kinds": dict(Counter(q["kind"] for q in labels["queries"])),
        "paragraph_count": len(paragraphs), "sentence_count": len(store.index.passages),
        "annotator": labels["annotator"], "annotation_method": labels["annotation_method"],
        "embedding_model": MODEL, "cached_model_revision": snapshot.name,
        "offline": True, "wall_seconds": time.perf_counter() - started,
        "method": {
            "retrieval": "BookStore.search, one query per item, chapter=1, earlier=False, normal paragraph deduplication",
            "candidate_limit": "Unchanged production limit: top 30 sentences per query before paragraph expansion",
            "precision_at_1": "Relevant first paragraph (0 or 1), averaged over queries",
            "precision_at_5": "Relevant paragraphs in the first five / 5, averaged over queries",
            "recall_at_5": "Relevant paragraphs in the first five / all labelled relevant paragraphs, averaged over queries",
            "reciprocal_rank": "MRR: mean 1/rank of first relevant paragraph over the full returned ranking, or 0 if absent",
            "mrr_limit": "Full returned ranking is still bounded by the 30-sentence candidate limit and paragraph deduplication",
            "scope": "One short book, one annotator (Codex), no independent labels or held-out tuning set",
        },
        "results": results,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"output": str(args.output), "results": {k: v["metrics"] for k, v in results.items()}}, indent=2))


def score(ranked: list[str], relevant: set[str]) -> dict[str, float]:
    """Score distinct paragraphs, counting missing results as nonrelevant."""
    return {
        "precision_at_1": float(bool(ranked) and ranked[0] in relevant),
        "precision_at_5": len(set(ranked[:5]) & relevant) / 5,
        "recall_at_5": len(set(ranked[:5]) & relevant) / len(relevant),
        "reciprocal_rank": next((1 / rank for rank, ref in enumerate(ranked, 1) if ref in relevant), 0.0),
    }


def validate_labels(queries: list[dict], paragraphs: dict[str, str]) -> None:
    if not queries or len({q["id"] for q in queries}) != len(queries):
        raise ValueError("Labels must have unique query ids and at least one query")
    for query in queries:
        if not query["query"].strip() or not query["relevant"]:
            raise ValueError(f"Empty query or relevance set: {query['id']}")
        if set(query["relevant"]) != set(query["support"]):
            raise ValueError(f"Each labelled paragraph needs a supporting excerpt: {query['id']}")
        for ref in query["relevant"]:
            if ref not in paragraphs or query["support"][ref] not in paragraphs[ref]:
                raise ValueError(f"Invalid paragraph or supporting excerpt: {query['id']} {ref}")


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


if __name__ == "__main__":
    main()
