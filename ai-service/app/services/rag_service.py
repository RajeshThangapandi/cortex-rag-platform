import logging
import re
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from langchain_core.callbacks import CallbackManagerForRetrieverRun
from langchain_core.documents import Document as LCDocument
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.retrievers import BaseRetriever
from pydantic import ConfigDict
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.models import DocumentChunk
from app.core.observability import observability
from app.schemas.rag import (
    CandidateChunkInput,
    RAGQueryRequest,
    RAGQueryResponse,
    SourceCitation,
)
from app.services.chat_service import chat_service, estimate_tokens
from app.services.ingestion_service import ingestion_service

logger = logging.getLogger(__name__)

RAG_SYSTEM_PROMPT = """You are Nexus AI's Grounded Knowledge Assistant.
Answer the user's question ONLY using the provided retrieved document chunks below.

Strict Grounding Rules:
1. Every factual claim MUST cite its supporting source chunk inline using bracket notation like [S1] or [S1][S2].
2. Never invent facts, numbers, or citations that are not explicitly present in the provided context chunks.
3. If the provided context chunks do NOT contain enough information to answer the user's question, begin your response with "[INSUFFICIENT_CONTEXT]" and clearly explain to the user that the uploaded documents do not contain the answer to their question.

Retrieved Context Chunks:
{context_str}"""


def compute_cosine_similarity(vec_a: List[float], vec_b: List[float]) -> float:
    """Computes cosine similarity between two embedding vectors using NumPy."""
    if not vec_a or not vec_b:
        return 0.0
    a = np.asarray(vec_a, dtype=np.float32)
    b = np.asarray(vec_b, dtype=np.float32)
    if a.shape != b.shape:
        min_len = min(len(a), len(b))
        a = a[:min_len]
        b = b[:min_len]
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom == 0.0:
        return 0.0
    return float(np.dot(a, b) / denom)


class NexusPgVectorRetriever(BaseRetriever):
    """LangChain Retriever backed by PostgreSQL pgvector with strict ownership & metadata filtering."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    db: Optional[Session] = None
    user_id: str
    workspace_id: str
    query_embedding: List[float]
    top_k: int = 5
    min_similarity: float = 0.25
    document_ids: Optional[List[str]] = None
    file_types: Optional[List[str]] = None
    candidate_chunks: Optional[List[CandidateChunkInput]] = None

    def _get_relevant_documents(
        self, query: str, *, run_manager: CallbackManagerForRetrieverRun
    ) -> List[LCDocument]:
        results: List[Tuple[LCDocument, float]] = []

        # 1. If candidate_chunks are explicitly supplied (e.g., from Node gateway or test harness)
        if self.candidate_chunks is not None:
            for item in self.candidate_chunks:
                if self.document_ids and item.document_id not in self.document_ids:
                    continue
                item_ft = str(item.chunk_metadata.get("file_type", "")).lower()
                if self.file_types and item_ft not in [ft.lower() for ft in self.file_types]:
                    continue
                sim = compute_cosine_similarity(self.query_embedding, item.embedding)
                if sim >= self.min_similarity:
                    meta = {
                        **item.chunk_metadata,
                        "chunk_id": item.id,
                        "document_id": item.document_id,
                        "chunk_index": item.chunk_index,
                        "similarity_score": round(sim, 4),
                    }
                    results.append((LCDocument(page_content=item.content, metadata=meta), sim))

            results.sort(key=lambda pair: pair[1], reverse=True)
            return [doc for doc, _ in results[: self.top_k]]

        if self.db is None:
            return []

        dialect_name = self.db.bind.dialect.name if self.db.bind is not None else "postgresql"

        # 2. Native PostgreSQL pgvector cosine similarity search
        if dialect_name == "postgresql":
            distance_expr = DocumentChunk.embedding.cosine_distance(self.query_embedding)
            q = (
                self.db.query(DocumentChunk, distance_expr.label("distance"))
                .filter(
                    DocumentChunk.user_id == self.user_id,
                    DocumentChunk.workspace_id == self.workspace_id,
                    DocumentChunk.embedding.isnot(None),
                )
            )
            if self.document_ids:
                q = q.filter(DocumentChunk.document_id.in_(self.document_ids))

            rows = q.order_by(distance_expr.asc()).limit(self.top_k * 3).all()
            fallback_results: List[Tuple[LCDocument, float]] = []
            for chunk_row, distance in rows:
                sim = max(0.0, min(1.0, 1.0 - float(distance or 1.0)))
                meta_dict = dict(chunk_row.chunk_metadata or {})
                item_ft = str(meta_dict.get("file_type", "")).lower()
                if self.file_types and item_ft not in [ft.lower() for ft in self.file_types]:
                    continue
                meta_dict.update(
                    {
                        "chunk_id": str(chunk_row.id),
                        "document_id": str(chunk_row.document_id),
                        "chunk_index": chunk_row.chunk_index,
                        "similarity_score": round(sim, 4),
                    }
                )
                doc_item = (LCDocument(page_content=chunk_row.content, metadata=meta_dict), sim)
                if sim >= self.min_similarity:
                    results.append(doc_item)
                elif self.document_ids and sim > 0.01:
                    fallback_results.append(doc_item)
            if not results and fallback_results:
                results = fallback_results
            return [doc for doc, _ in results[: self.top_k]]

        # 3. Fallback for SQLite / non-Postgres test sessions using NumPy cosine similarity
        q = self.db.query(DocumentChunk).filter(
            DocumentChunk.user_id == self.user_id,
            DocumentChunk.workspace_id == self.workspace_id,
        )
        if self.document_ids:
            q = q.filter(DocumentChunk.document_id.in_(self.document_ids))

        for chunk_row in q.all():
            emb = chunk_row.embedding or []
            meta_dict = dict(chunk_row.chunk_metadata or {})
            item_ft = str(meta_dict.get("file_type", "")).lower()
            if self.file_types and item_ft not in [ft.lower() for ft in self.file_types]:
                continue
            sim = compute_cosine_similarity(self.query_embedding, emb)
            if sim >= self.min_similarity:
                meta_dict.update(
                    {
                        "chunk_id": str(chunk_row.id),
                        "document_id": str(chunk_row.document_id),
                        "chunk_index": chunk_row.chunk_index,
                        "similarity_score": round(sim, 4),
                    }
                )
                results.append(
                    (LCDocument(page_content=chunk_row.content, metadata=meta_dict), sim)
                )

        results.sort(key=lambda pair: pair[1], reverse=True)
        return [doc for doc, _ in results[: self.top_k]]


class RAGService:
    """Module 3 (Part 2): LangChain Retrieval, Grounded Prompting, and Citation-Backed Generation."""

    def __init__(self) -> None:
        self._prompt_template = ChatPromptTemplate.from_messages(
            [
                ("system", RAG_SYSTEM_PROMPT),
                ("human", "{question}"),
            ]
        )

    async def retrieve_chunks(
        self, request: RAGQueryRequest, db: Optional[Session] = None
    ) -> List[LCDocument]:
        """Embeds the user query and retrieves top-k relevant chunks via NexusPgVectorRetriever."""
        embedder = ingestion_service.get_embeddings_model()
        query_vector: List[float] = await embedder.aembed_query(request.query)

        min_sim = (
            request.min_similarity
            if request.min_similarity is not None
            else settings.RAG_MIN_SIMILARITY_SCORE
        )

        retriever = NexusPgVectorRetriever(
            db=db,
            user_id=request.user_id,
            workspace_id=request.workspace_id,
            query_embedding=query_vector,
            top_k=request.top_k,
            min_similarity=min_sim,
            document_ids=request.document_ids,
            file_types=request.file_types,
            candidate_chunks=request.candidate_chunks,
        )

        return retriever.invoke(request.query)

    async def answer_query(
        self, request: RAGQueryRequest, db: Optional[Session] = None
    ) -> RAGQueryResponse:
        """Executes end-to-end RAG: embedding -> similarity search -> grounded generation -> verified citations."""
        start_time = time.perf_counter()
        model_name = settings.OPENAI_CHAT_MODEL

        try:
            retrieved_docs = await self.retrieve_chunks(request, db=db)

            # Case 1: No relevant chunks retrieved -> do NOT fabricate answers or citations
            if not retrieved_docs:
                latency_ms = int((time.perf_counter() - start_time) * 1000)
                no_context_msg = (
                    "I could not find relevant information in your uploaded workspace documents "
                    "to answer this question. Please upload a relevant document or broaden your query."
                )
                trace_id = observability.record_span(
                    name="rag_query_no_context",
                    span_type="rag",
                    user_id=request.user_id,
                    workspace_id=request.workspace_id,
                    input_data={"query": request.query},
                    output_data={"retrieved_chunk_count": 0, "has_sufficient_context": False},
                    latency_ms=latency_ms,
                )
                return RAGQueryResponse(
                    answer=no_context_msg,
                    citations=[],
                    retrieved_chunk_count=0,
                    has_sufficient_context=False,
                    model=model_name,
                    token_usage={"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
                    latency_ms=latency_ms,
                    trace_id=trace_id,
                )

            # Build source map [S1], [S2], ...
            source_map: Dict[str, SourceCitation] = {}
            context_blocks: List[str] = []

            for idx, doc in enumerate(retrieved_docs, start=1):
                source_id = f"S{idx}"
                meta = doc.metadata or {}
                filename = str(meta.get("filename") or meta.get("source") or "Document")
                doc_id = str(meta.get("document_id") or "")
                chunk_idx = int(meta.get("chunk_index", 0))
                page_num = meta.get("page_number")
                sim_score = float(meta.get("similarity_score", 0.0))
                excerpt = (
                    doc.page_content[:260] + "..."
                    if len(doc.page_content) > 260
                    else doc.page_content
                )

                citation = SourceCitation(
                    source_id=source_id,
                    document_id=doc_id,
                    filename=filename,
                    chunk_index=chunk_idx,
                    page_number=int(page_num) if page_num is not None else None,
                    similarity_score=round(sim_score, 4),
                    excerpt=excerpt,
                )
                source_map[source_id] = citation

                header = f"[{source_id}] File: {filename} | Chunk #{chunk_idx}"
                if page_num is not None:
                    header += f" | Page {page_num}"
                header += f" | Similarity: {sim_score:.2f}"
                context_blocks.append(f"{header}\n{doc.page_content}")

            context_str = "\n\n---\n\n".join(context_blocks)
            formatted_msgs = self._prompt_template.format_messages(
                context_str=context_str,
                question=request.query,
            )

            openai_messages = [
                {
                    "role": "system" if m.type == "system" else "user",
                    "content": str(m.content),
                }
                for m in formatted_msgs
            ]

            client = chat_service.get_client()
            completion = await client.chat.completions.create(
                model=model_name,
                messages=openai_messages,  # type: ignore[arg-type]
                temperature=0.1,
            )

            raw_answer = (completion.choices[0].message.content or "").strip()
            usage_obj = completion.usage
            usage_dict = {
                "prompt_tokens": usage_obj.prompt_tokens
                if usage_obj
                else estimate_tokens(context_str + request.query, model_name),
                "completion_tokens": usage_obj.completion_tokens
                if usage_obj
                else estimate_tokens(raw_answer, model_name),
                "total_tokens": usage_obj.total_tokens if usage_obj else 0,
            }
            if usage_dict["total_tokens"] == 0:
                usage_dict["total_tokens"] = (
                    usage_dict["prompt_tokens"] + usage_dict["completion_tokens"]
                )

            # Check if LLM flagged insufficient context
            if "[INSUFFICIENT_CONTEXT]" in raw_answer:
                clean_answer = raw_answer.replace("[INSUFFICIENT_CONTEXT]", "").strip()
                citations_used: List[SourceCitation] = []
                has_context = False
            else:
                clean_answer = raw_answer
                has_context = True
                referenced_ids = re.findall(r"\[(S\d+)\]", clean_answer)
                unique_ids: List[str] = []
                for sid in referenced_ids:
                    if sid in source_map and sid not in unique_ids:
                        unique_ids.append(sid)

                if unique_ids:
                    citations_used = [source_map[sid] for sid in unique_ids]
                else:
                    # Attach the top retrieved sources that grounded the context
                    citations_used = list(source_map.values())

            latency_ms = int((time.perf_counter() - start_time) * 1000)
            trace_id = observability.record_generation(
                name="rag_grounded_answer",
                model=model_name,
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                prompt_preview=request.query,
                completion_preview=clean_answer,
                token_usage=usage_dict,
                latency_ms=latency_ms,
                metadata={
                    "retrieved_chunks": len(retrieved_docs),
                    "citations_count": len(citations_used),
                    "has_sufficient_context": has_context,
                },
            )

            return RAGQueryResponse(
                answer=clean_answer,
                citations=citations_used,
                retrieved_chunk_count=len(retrieved_docs),
                has_sufficient_context=has_context,
                model=model_name,
                token_usage=usage_dict,
                latency_ms=latency_ms,
                trace_id=trace_id,
            )

        except Exception as exc:
            latency_ms = int((time.perf_counter() - start_time) * 1000)
            logger.error("RAG query execution error: %s", exc)
            observability.record_span(
                name="rag_grounded_answer",
                span_type="rag",
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                input_data={"query": request.query},
                output_data={},
                latency_ms=latency_ms,
                error=str(exc),
            )
            raise


rag_service = RAGService()
