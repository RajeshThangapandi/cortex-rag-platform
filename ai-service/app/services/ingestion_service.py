import logging
import os
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List

import docx
from langchain_community.document_loaders import PyPDFLoader, TextLoader
from langchain_core.documents import Document as LCDocument
from langchain_openai import OpenAIEmbeddings
from langchain_text_splitters import RecursiveCharacterTextSplitter
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.models import Document, DocumentChunk
from app.core.observability import observability
from app.schemas.rag import ChunkRecord, DocumentIngestRequest, DocumentIngestResponse
from app.services.chat_service import estimate_tokens

logger = logging.getLogger(__name__)


class IngestionService:
    """Module 3 (Part 1): LangChain Document Loading, Chunking, Embedding & pgvector Storage."""

    def __init__(self) -> None:
        self._splitter = RecursiveCharacterTextSplitter(
            chunk_size=settings.RAG_CHUNK_SIZE,
            chunk_overlap=settings.RAG_CHUNK_OVERLAP,
            separators=["\n\n", "\n", ". ", " ", ""],
            length_function=len,
        )

    def get_embeddings_model(self) -> OpenAIEmbeddings:
        if not settings.is_openai_configured:
            raise ValueError(
                "OPENAI_API_KEY is not configured. Please set a valid OpenAI API key to generate embeddings."
            )
        return OpenAIEmbeddings(
            model=settings.OPENAI_EMBEDDING_MODEL,
            api_key=settings.OPENAI_API_KEY,  # type: ignore[arg-type]
        )

    def load_document(
        self, file_path: str, file_type: str, original_filename: str
    ) -> List[LCDocument]:
        """Extracts text and structural metadata using LangChain loaders & document parsers."""
        resolved = Path(file_path).resolve()
        if not resolved.exists() or not resolved.is_file():
            raise FileNotFoundError(f"Document file not found at path: {file_path}")

        ext = file_type.lower().lstrip(".")
        docs: List[LCDocument] = []

        if ext == "pdf":
            loader = PyPDFLoader(str(resolved))
            raw_pages = loader.load()
            for idx, page_doc in enumerate(raw_pages):
                content = (page_doc.page_content or "").strip()
                if content:
                    docs.append(
                        LCDocument(
                            page_content=content,
                            metadata={
                                "source": original_filename,
                                "file_type": "pdf",
                                "page_number": int(page_doc.metadata.get("page", idx)) + 1,
                            },
                        )
                    )
        elif ext == "docx":
            doc_obj = docx.Document(str(resolved))
            paragraphs = [p.text.strip() for p in doc_obj.paragraphs if p.text and p.text.strip()]
            # Also extract any text inside DOCX tables
            for table in doc_obj.tables:
                for row in table.rows:
                    row_text = " | ".join(cell.text.strip() for cell in row.cells if cell.text.strip())
                    if row_text:
                        paragraphs.append(row_text)

            full_text = "\n\n".join(paragraphs)
            if full_text.strip():
                docs.append(
                    LCDocument(
                        page_content=full_text,
                        metadata={
                            "source": original_filename,
                            "file_type": "docx",
                            "paragraph_count": len(paragraphs),
                        },
                    )
                )
        elif ext in ("txt", "md", "markdown"):
            loader = TextLoader(str(resolved), encoding="utf-8", autodetect_encoding=True)
            loaded = loader.load()
            for item in loaded:
                content = (item.page_content or "").strip()
                if content:
                    docs.append(
                        LCDocument(
                            page_content=content,
                            metadata={
                                "source": original_filename,
                                "file_type": "md" if ext in ("md", "markdown") else "txt",
                            },
                        )
                    )
        else:
            raise ValueError(f"Unsupported document file type for RAG ingestion: {file_type}")

        if not docs:
            raise ValueError(f"No readable text could be extracted from '{original_filename}'.")

        return docs

    def split_documents(
        self,
        raw_docs: List[LCDocument],
        document_id: str,
        original_filename: str,
        file_type: str,
    ) -> List[LCDocument]:
        """Splits extracted LangChain Documents into overlapping semantic chunks with rich metadata."""
        split_docs = self._splitter.split_documents(raw_docs)
        enriched: List[LCDocument] = []

        for idx, chunk in enumerate(split_docs):
            text = chunk.page_content.strip()
            if not text:
                continue
            token_count = estimate_tokens(text, settings.OPENAI_EMBEDDING_MODEL)
            meta: Dict[str, Any] = {
                **chunk.metadata,
                "document_id": document_id,
                "filename": original_filename,
                "file_type": file_type,
                "chunk_index": idx,
                "char_count": len(text),
                "token_count": token_count,
            }
            enriched.append(LCDocument(page_content=text, metadata=meta))

        return enriched

    async def ingest_document(
        self, request: DocumentIngestRequest, db: Session | None = None
    ) -> DocumentIngestResponse:
        """Executes end-to-end extraction, chunking, OpenAI embedding generation, and pgvector persistence."""
        start_time = time.perf_counter()

        try:
            raw_docs = self.load_document(
                file_path=request.file_path,
                file_type=request.file_type,
                original_filename=request.original_filename,
            )

            chunks = self.split_documents(
                raw_docs=raw_docs,
                document_id=request.document_id,
                original_filename=request.original_filename,
                file_type=request.file_type,
            )

            texts = [c.page_content for c in chunks]
            embedder = self.get_embeddings_model()
            vectors: List[List[float]] = await embedder.aembed_documents(texts)

            chunk_records: List[ChunkRecord] = []
            total_tokens = 0

            if db is not None and request.persist_in_db:
                # Remove any prior chunks if re-indexing
                db.query(DocumentChunk).filter(
                    DocumentChunk.document_id == request.document_id
                ).delete()

            for idx, (chunk_doc, vector) in enumerate(zip(chunks, vectors)):
                chunk_id = str(uuid.uuid4())
                tok_count = int(chunk_doc.metadata.get("token_count", 0))
                total_tokens += tok_count

                record = ChunkRecord(
                    id=chunk_id,
                    chunk_index=idx,
                    content=chunk_doc.page_content,
                    token_count=tok_count,
                    chunk_metadata=chunk_doc.metadata,
                    embedding=vector,
                )
                chunk_records.append(record)

                if db is not None and request.persist_in_db:
                    db_chunk = DocumentChunk(
                        id=chunk_id,
                        document_id=request.document_id,
                        workspace_id=request.workspace_id,
                        user_id=request.user_id,
                        chunk_index=idx,
                        content=chunk_doc.page_content,
                        token_count=tok_count,
                        chunk_metadata=chunk_doc.metadata,
                        embedding=vector,
                    )
                    db.add(db_chunk)

            doc_meta = {
                **request.doc_metadata,
                "original_filename": request.original_filename,
                "file_type": request.file_type,
                "page_or_section_count": len(raw_docs),
                "chunk_count": len(chunk_records),
                "total_tokens": total_tokens,
                "embedding_model": settings.OPENAI_EMBEDDING_MODEL,
            }

            if db is not None and request.persist_in_db:
                doc_row = (
                    db.query(Document)
                    .filter(
                        Document.id == request.document_id,
                        Document.user_id == request.user_id,
                    )
                    .first()
                )
                if doc_row is not None:
                    doc_row.status = "ready"
                    doc_row.chunk_count = len(chunk_records)
                    doc_row.doc_metadata = doc_meta
                    doc_row.error_message = None
                db.commit()

            latency_ms = int((time.perf_counter() - start_time) * 1000)
            trace_id = observability.record_span(
                name="rag_document_ingestion",
                span_type="ingestion",
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                input_data={
                    "document_id": request.document_id,
                    "filename": request.original_filename,
                    "file_type": request.file_type,
                },
                output_data={
                    "chunk_count": len(chunk_records),
                    "total_tokens": total_tokens,
                },
                latency_ms=latency_ms,
                metadata={"model": settings.OPENAI_EMBEDDING_MODEL},
            )

            return DocumentIngestResponse(
                document_id=request.document_id,
                status="ready",
                chunk_count=len(chunk_records),
                total_tokens=total_tokens,
                doc_metadata=doc_meta,
                chunks=chunk_records,
                latency_ms=latency_ms,
                trace_id=trace_id,
            )

        except Exception as exc:
            latency_ms = int((time.perf_counter() - start_time) * 1000)
            logger.error("Document ingestion failed for %s: %s", request.document_id, exc)
            if db is not None and request.persist_in_db:
                try:
                    db.rollback()
                    doc_row = (
                        db.query(Document)
                        .filter(Document.id == request.document_id)
                        .first()
                    )
                    if doc_row is not None:
                        doc_row.status = "failed"
                        doc_row.error_message = str(exc)
                        db.commit()
                except Exception:
                    pass

            observability.record_span(
                name="rag_document_ingestion",
                span_type="ingestion",
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                input_data={"document_id": request.document_id, "filename": request.original_filename},
                output_data={},
                latency_ms=latency_ms,
                error=str(exc),
            )
            raise


ingestion_service = IngestionService()
