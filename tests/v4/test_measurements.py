"""Offline checks for retrieval ablations and measurement arithmetic."""

import json

import pytest

from pipeline.rag.search import Passage, SearchIndex
from studio.v4.indexing import BookStore


class SilverEncoder:
    """Give the query a semantic match that disagrees with its lexical match."""

    def encode(self, texts):
        return [[0.0, 1.0] if text in ("Gold", "Silver shines.") else [1.0, 0.0] for text in texts]


def test_bookstore_separates_rankers_and_preserves_default(tmp_path):
    (tmp_path / "chapters.json").write_text(json.dumps([
        {"heading": "", "title": "One", "paragraphs": ["Gold glitters.", "Silver shines."]},
        {"heading": "", "title": "Two", "paragraphs": ["Gold elsewhere."]},
    ]))
    store = BookStore(tmp_path, embeddings=False)
    store._index = SearchIndex.of_book(store.chapters, encoder=SilverEncoder())
    options = {"chapter": 1, "earlier": False, "k": 2}
    assert [p.ref for p in store.search(["Gold"], mode="bm25", **options)] == ["c1p0", "c1p1"]
    assert [p.ref for p in store.search(["Gold"], mode="embeddings", **options)] == ["c1p1", "c1p0"]
    assert store.search(["Gold"], **options) == store.search(["Gold"], mode="hybrid", **options)


def test_search_modes_do_not_fall_back_or_run_other_ranker(monkeypatch):
    index = SearchIndex([Passage(0, 0, "Gold glitters.")])
    with pytest.raises(ValueError, match="encoder"):
        index.search("Gold", 1, mode="embeddings")
    with pytest.raises(ValueError, match="mode"):
        index.search("Gold", 1, mode="wrong")

    def forbidden(*args):
        raise AssertionError("The disabled ranker ran")

    index.encoder = SilverEncoder()
    monkeypatch.setattr(index._bm25, "rank", forbidden)
    assert index.search("Gold", 1, mode="embeddings") == [0]
    index = SearchIndex([Passage(0, 0, "Gold glitters.")], encoder=SilverEncoder())
    monkeypatch.setattr(index, "_dense_rank", forbidden)
    assert index.search("Gold", 1, mode="bm25") == [0]


def test_retrieval_metrics_use_paragraph_sets_and_full_ranking():
    from scripts.v4_rag_eval import score

    ranked = ["c1p0", "c1p1", "c1p2", "c1p3", "c1p4", "c1p5"]
    assert score(ranked, {"c1p0", "c1p5"}) == {
        "precision_at_1": 1.0, "precision_at_5": 0.2, "recall_at_5": 0.5, "reciprocal_rank": 1.0,
    }
    assert score(ranked, {"c1p5"})["reciprocal_rank"] == pytest.approx(1 / 6)
    assert score([], {"c1p0"}) == dict.fromkeys(
        ("precision_at_1", "precision_at_5", "recall_at_5", "reciprocal_rank"), 0.0,
    )


def test_nearest_rank_latency_percentiles():
    from scripts.v4_load_test import percentile

    assert percentile(list(range(20, 0, -1)), 0.5) == 10
    assert percentile(list(range(20, 0, -1)), 0.95) == 19
    assert percentile([7.5], 0.95) == 7.5
    assert percentile([], 0.95) is None


def test_load_server_uses_temporary_paths_and_excludes_inherited_settings(tmp_path, monkeypatch):
    from scripts.v4_load_test import server_environment

    for key in ("ANTHROPIC_API_KEY", "REDIS_URL", "DATABASE_URL", "STORAGE_URL", "V4_WORK_DIR", "V4_PIPELINE"):
        monkeypatch.setenv(key, "must-not-be-used")
    env = server_environment(tmp_path)
    assert env["V4_PIPELINE"] == "fake" and env["V4_MODE"] == "local"
    assert env["DATABASE_URL"] == f"sqlite:///{tmp_path / 'v4.db'}"
    assert env["STORAGE_URL"] == str(tmp_path / "storage")
    assert env["V4_WORK_DIR"] == str(tmp_path / "work")
    assert "REDIS_URL" not in env and "ANTHROPIC_API_KEY" not in env
