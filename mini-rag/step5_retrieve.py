"""
STEP 5 — RETRIEVE: find the chunks most related to the question.

  question -> embed -> compare with all stored vectors -> top-K best chunks
"""
from typing import List

import config
from schemas import SearchResult
from step3_embed import embed_query
from step4_store import VectorStore


def retrieve(question: str, store: VectorStore,
             top_k: int = config.TOP_K,
             min_score: float = config.MIN_SCORE) -> List[SearchResult]:
    query_vector = embed_query(question)
    return store.search(query_vector, top_k=top_k, min_score=min_score)
