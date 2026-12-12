"""Book memory and retrieval (the RAG side of the studio).

Indexing is deterministic and free: the book's sentences go into a hybrid
search index (BM25 + sentence embeddings, fused with reciprocal rank fusion;
see pipeline/rag/search.py), and recurring capitalised names are counted.

Retrieval for a chapter is "advanced RAG":
- multi-query: each need (a character's looks, a place, an object) becomes
  several queries; their rankings are fused (RRF);
- scoped: the current chapter first, then earlier chapters for continuity;
- small-to-big: a matched sentence brings its whole paragraph, with its id
  (c3p12 = chapter 3, paragraph 12) so every fact can be cited;
- diverse: near-duplicate paragraphs are dropped (MMR-style by overlap).

Book memory (memory.json in the book directory) keeps each character's look
and each place's design once decided, so later chapters reuse them.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from pipeline.rag.search import SearchIndex, SearchMode, rrf, tokens
from pipeline.text import Chapter

from .api import IndexRequest

NAME = re.compile(r"\b([A-Z][a-z]{2,}(?:\s[A-Z][a-z]{2,})?)\b")
COMMON = frozenset("The A An And But Then When What Where Who Why How It He She They We You His Her Their There This That Mr Mrs Miss Yes No Oh Well Now Here".split())


def load_chapters(book_dir: Path) -> list[Chapter]:
    return [Chapter(**c) for c in json.loads((book_dir / "chapters.json").read_text())]


def index_book(req: IndexRequest, progress, cancelled) -> dict:
    chapters = load_chapters(req.book_dir)
    progress("indexing", {"done": 0, "total": len(chapters)})
    names: Counter = Counter()
    for i, ch in enumerate(chapters):
        if cancelled():
            from .api import Cancelled

            raise Cancelled("cancelled")
        for para in ch.paragraphs:
            names.update(n for n in NAME.findall(para) if n.split()[0] not in COMMON)
        progress("indexing", {"done": i + 1, "total": len(chapters)})
    people = [n for n, c in names.most_common(40) if c >= 3]
    (req.book_dir / "names.json").write_text(json.dumps(people))
    memory = req.book_dir / "memory.json"
    if not memory.exists():
        memory.write_text(json.dumps({"looks": {}, "places": {}}))
    return {"chapters": len(chapters), "paragraphs": sum(len(c.paragraphs) for c in chapters), "names": len(people)}


@dataclass
class Evidence:
    ref: str  # c3p12
    text: str

    def cite(self) -> str:
        return f"[{self.ref}] {self.text}"


class BookStore:
    def __init__(self, book_dir: Path, embeddings: bool = True):
        self.dir = book_dir
        self.chapters = load_chapters(book_dir)
        self._index: SearchIndex | None = None
        self.embeddings = embeddings

    @property
    def index(self) -> SearchIndex:
        if self._index is None:
            self._index = SearchIndex.of_book(self.chapters, encoder="default" if self.embeddings else None)
        return self._index

    def chapter_text(self, n: int, limit: int = 60_000) -> str:
        """Chapter n (1-based), numbered paragraph by paragraph."""
        ch = self.chapters[n - 1]
        out, size = [], 0
        for i, p in enumerate(ch.paragraphs):
            line = f"[{i}] {p}"
            size += len(line)
            if size > limit:
                out.append("[…the chapter continues; the rest is not shown]")
                break
            out.append(line)
        return "\n".join(out)

    def search(self, queries: list[str], chapter: int | None = None, k: int = 6, earlier: bool = True,
               *, mode: SearchMode = "hybrid") -> list[Evidence]:
        """Multi-query paragraph search, hybrid by default. Mode can isolate either ranker."""
        idx = self.index
        scope = None
        if chapter is not None:
            hi = chapter - 1
            scope = [i for i, p in enumerate(idx.passages) if p.chapter == hi or (earlier and p.chapter < hi)]
        rankings = [idx.search(q, 30, within=scope, mode=mode) for q in queries if q.strip()]
        if not rankings:
            return []
        if chapter is not None:  # the current chapter first, then earlier ones
            rankings.append([i for i in rrf(rankings) if idx.passages[i].chapter == chapter - 1])
        seen: set[tuple[int, int]] = set()
        kept: list[Evidence] = []
        kept_tokens: list[set[str]] = []
        for i in rrf(rankings):
            p = idx.passages[i]
            key = (p.chapter, p.para)
            if key in seen:
                continue
            seen.add(key)
            text = self.chapters[p.chapter].paragraphs[p.para]
            words = set(tokens(text))
            if any(len(words & w) / max(1, len(words | w)) > 0.6 for w in kept_tokens):
                continue  # near-duplicate of a paragraph already kept
            kept.append(Evidence(f"c{p.chapter + 1}p{p.para}", text[:700]))
            kept_tokens.append(words)
            if len(kept) >= k:
                break
        return kept

    # ---- memory (continuity across chapters) ---------------------------------------

    def memory(self) -> dict:
        path = self.dir / "memory.json"
        return json.loads(path.read_text()) if path.exists() else {"looks": {}, "places": {}}

    def remember(self, looks: dict, places: dict) -> None:
        m = self.memory()
        m["looks"].update(looks)
        m["places"].update(places)
        try:
            (self.dir / "memory.json").write_text(json.dumps(m, indent=1))
        except OSError:
            pass  # a read-only book copy: the build still works, the memory is not kept
