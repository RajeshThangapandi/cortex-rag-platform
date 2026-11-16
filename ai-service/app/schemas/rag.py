from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class DocumentIngestRequest(BaseModel):
    document_id: str
    user_id: str
    workspace_id: str
    file_path: str
    original_filename: str
    file_type: Literal["pdf", "docx", "txt", "md"]
    doc_metadata: Dict[str, Any] = Field(default_factory=dict)
    persist_in_db: bool = True


class ChunkRecord(BaseModel):
    id: str
    chunk_index: int
    content: str
    token_count: int
    chunk_metadata: Dict[str, Any]
    embedding: List[float]


class DocumentIngestResponse(BaseModel):
    document_id: str
    status: str
    chunk_count: int
    total_tokens: int
    doc_metadata: Dict[str, Any]
    chunks: List[ChunkRecord] = Field(default_factory=list)
    latency_ms: int
    trace_id: str


class CandidateChunkInput(BaseModel):
    id: str
    document_id: str
    chunk_index: int
    content: str
    token_count: int = 0
    chunk_metadata: Dict[str, Any] = Field(default_factory=dict)
    embedding: List[float]


class RAGQueryRequest(BaseModel):
    query: str = Field(..., min_length=2, max_length=4000)
    user_id: str
    workspace_id: str
    document_ids: Optional[List[str]] = None
    file_types: Optional[List[str]] = None
    top_k: int = Field(default=5, ge=1, le=20)
    min_similarity: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    candidate_chunks: Optional[List[CandidateChunkInput]] = None


class SourceCitation(BaseModel):
    source_id: str
    document_id: str
    filename: str
    chunk_index: int
    page_number: Optional[int] = None
    similarity_score: float
    excerpt: str


class RAGQueryResponse(BaseModel):
    answer: str
    citations: List[SourceCitation]
    retrieved_chunk_count: int
    has_sufficient_context: bool
    model: str
    token_usage: Dict[str, int]
    latency_ms: int
    trace_id: str
