"""
schemas.py — Pydantic models = the "shape" of data at every step.

Pydantic checks types automatically. If something is wrong
(e.g. score is a string), it raises a clear error immediately.
"""
from typing import List, Optional

from pydantic import BaseModel, Field


# ---------- Step 1: Loading ----------
class DocumentPage(BaseModel):
    """Raw text of one page (PDF) or a whole file (TXT/MD)."""
    text: str
    source: str                 # file name, e.g. "handbook.pdf"
    page: Optional[int] = None  # page number (PDF only)


# ---------- Step 2 + 3: Chunking & Embedding ----------
class Chunk(BaseModel):
    """One small piece of a document, plus its embedding."""
    id: str
    text: str
    source: str
    page: Optional[int] = None
    chunk_index: int
    embedding: List[float] = Field(default_factory=list)  # filled in Step 3


# ---------- Step 5: Retrieval ----------
class SearchResult(BaseModel):
    """A chunk found by similarity search, with its score (0 to 1)."""
    chunk: Chunk
    score: float


# ---------- Step 6: Generation ----------
class LLMAnswer(BaseModel):
    """
    The EXACT format GPT must reply in (OpenAI Structured Outputs).
    GPT cannot return free text — it must fill these 3 fields.
    """
    answer: str = Field(description="The answer, citing sources inline like [S1].")
    used_sources: List[str] = Field(description="Source IDs actually used, e.g. ['S1','S2'].")
    has_sufficient_context: bool = Field(
        description="false if the sources do not contain the answer."
    )


class Citation(BaseModel):
    source_id: str              # "S1"
    source: str                 # file name
    page: Optional[int] = None
    score: float
    excerpt: str                # first part of the chunk text


class RAGResponse(BaseModel):
    """Final result returned to the user."""
    question: str
    answer: str
    has_sufficient_context: bool
    citations: List[Citation]
    total_tokens: int = 0
