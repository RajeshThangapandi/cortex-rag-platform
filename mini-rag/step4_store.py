"""
STEP 4 — STORE: save chunks + their vectors, and search them.

This is a tiny "vector database" built with a JSON file + NumPy.
(In the big Nexus AI project, PostgreSQL + pgvector does this job.)

Search uses COSINE SIMILARITY:
  1.0  -> same meaning
  0.0  -> unrelated
"""
import json
from pathlib import Path
from typing import List

import numpy as np

from schemas import Chunk, SearchResult


def cosine_similarity(matrix: np.ndarray, query: np.ndarray) -> np.ndarray:
    """Similarity of the query vector against EVERY row of the matrix at once."""
    matrix_norms = np.linalg.norm(matrix, axis=1)
    query_norm = np.linalg.norm(query)
    denom = matrix_norms * query_norm
    denom[denom == 0] = 1e-10  # avoid division by zero
    return (matrix @ query) / denom


class VectorStore:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.chunks: List[Chunk] = []
        if self.path.exists():
            self.load()

    # ---------- save / load ----------
    def load(self) -> None:
        data = json.loads(self.path.read_text(encoding="utf-8"))
        self.chunks = [Chunk.model_validate(item) for item in data]  # Pydantic validates

    def save(self) -> None:
        data = [chunk.model_dump() for chunk in self.chunks]
        self.path.write_text(json.dumps(data), encoding="utf-8")

    # ---------- write ----------
    def add(self, chunks: List[Chunk]) -> None:
        """Adds chunks. Re-uploading the same file replaces its old chunks."""
        sources = {c.source for c in chunks}
        self.chunks = [c for c in self.chunks if c.source not in sources]
        self.chunks.extend(chunks)
        self.save()

    def list_sources(self) -> List[str]:
        return sorted({c.source for c in self.chunks})

    # ---------- read ----------
    def search(self, query_vector: List[float], top_k: int, min_score: float) -> List[SearchResult]:
        if not self.chunks:
            return []

        matrix = np.array([c.embedding for c in self.chunks], dtype=np.float32)
        query = np.array(query_vector, dtype=np.float32)
        scores = cosine_similarity(matrix, query)

        best_first = np.argsort(scores)[::-1]  # highest score first
        results: List[SearchResult] = []
        for idx in best_first[:top_k]:
            score = float(scores[idx])
            if score < min_score:  # too unrelated -> ignore
                break
            results.append(SearchResult(chunk=self.chunks[idx], score=round(score, 4)))
        return results
