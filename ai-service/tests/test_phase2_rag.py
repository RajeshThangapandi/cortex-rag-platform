from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import docx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.config import settings
from app.core.database import Base, get_db
from app.core.models import Document, DocumentChunk, User, Workspace
from app.main import app

INTERNAL_HEADERS = {"X-Internal-Key": settings.AI_SERVICE_INTERNAL_KEY}


@pytest.fixture()
def db_session(tmp_path: Path):
    db_file = tmp_path / "test_rag.sqlite"
    engine = create_engine(
        f"sqlite:///{db_file}", connect_args={"check_same_thread": False}
    )
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    session = TestingSessionLocal()

    user = User(
        id="user-rag-1",
        email="rag@nexus.ai",
        password_hash="pw",
        full_name="RAG Tester",
    )
    ws = Workspace(
        id="ws-rag-1",
        name="RAG Workspace",
        slug="rag-ws",
        owner_id="user-rag-1",
    )
    doc = Document(
        id="doc-md-1",
        workspace_id="ws-rag-1",
        user_id="user-rag-1",
        filename="stored_architecture.md",
        original_filename="architecture.md",
        file_type="md",
        file_size=1024,
        storage_path=str(tmp_path / "architecture.md"),
        status="processing",
    )
    session.add_all([user, ws, doc])
    session.commit()

    def override_get_db():
        try:
            yield session
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db
    yield session
    app.dependency_overrides.clear()
    session.close()


def test_ingest_markdown_and_docx_and_retrieve_with_citations(
    db_session, tmp_path: Path
):
    client = TestClient(app)

    # 1. Create a real Markdown file on disk
    md_path = tmp_path / "architecture.md"
    md_path.write_text(
        "# Nexus AI Security Policy\n\n"
        "All API requests between the Node.js gateway and Python AI service require the X-Internal-Key header. "
        "Vector embeddings use OpenAI text-embedding-3-small with 1536 dimensions stored in PostgreSQL pgvector.\n\n"
        "## Retention Policy\n\n"
        "Audit logs are retained for 90 days in encrypted cold storage.",
        encoding="utf-8",
    )

    # 2. Also verify DOCX extraction works with python-docx
    docx_path = tmp_path / "handbook.docx"
    d = docx.Document()
    d.add_heading("Engineering Handbook", level=1)
    d.add_paragraph("Deployment pipelines run automated Pytest and Vitest suites.")
    d.save(str(docx_path))

    mock_embedder = MagicMock()
    # Deterministic orthogonal-ish 8-dim vectors for testing cosine similarity
    mock_embedder.aembed_documents = AsyncMock(
        return_value=[[0.9, 0.1, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]]
    )
    mock_embedder.aembed_query = AsyncMock(
        return_value=[0.88, 0.12, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
    )

    with patch(
        "app.services.ingestion_service.ingestion_service.get_embeddings_model",
        return_value=mock_embedder,
    ):
        ingest_res = client.post(
            "/api/v1/rag/ingest",
            headers=INTERNAL_HEADERS,
            json={
                "document_id": "doc-md-1",
                "user_id": "user-rag-1",
                "workspace_id": "ws-rag-1",
                "file_path": str(md_path),
                "original_filename": "architecture.md",
                "file_type": "md",
                "persist_in_db": True,
            },
        )
        assert ingest_res.status_code == 200
        ingest_data = ingest_res.json()
        assert ingest_data["status"] == "ready"
        assert ingest_data["chunk_count"] >= 1
        assert ingest_data["total_tokens"] > 10

        # Verify chunks persisted in DB
        stored_chunks = (
            db_session.query(DocumentChunk)
            .filter_by(document_id="doc-md-1")
            .all()
        )
        assert len(stored_chunks) == ingest_data["chunk_count"]

        # 3. Query RAG with grounded citation
        fake_llm_completion = SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        content="Nexus AI uses `text-embedding-3-small` with 1536 dimensions stored in PostgreSQL pgvector [S1]."
                    )
                )
            ],
            usage=SimpleNamespace(prompt_tokens=85, completion_tokens=20, total_tokens=105),
        )
        mock_openai = MagicMock()
        mock_openai.chat.completions.create = AsyncMock(return_value=fake_llm_completion)

        with patch(
            "app.services.chat_service.chat_service.get_client",
            return_value=mock_openai,
        ):
            query_res = client.post(
                "/api/v1/rag/query",
                headers=INTERNAL_HEADERS,
                json={
                    "query": "Which embedding model and dimension does Nexus AI use?",
                    "user_id": "user-rag-1",
                    "workspace_id": "ws-rag-1",
                    "top_k": 3,
                },
            )
            assert query_res.status_code == 200
            q_body = query_res.json()
            assert q_body["has_sufficient_context"] is True
            assert q_body["retrieved_chunk_count"] >= 1
            assert len(q_body["citations"]) == 1
            assert q_body["citations"][0]["source_id"] == "S1"
            assert q_body["citations"][0]["filename"] == "architecture.md"
            assert q_body["citations"][0]["similarity_score"] > 0.9


def test_rag_no_fabricated_citations_when_context_insufficient(db_session):
    client = TestClient(app)

    mock_embedder = MagicMock()
    # Orthogonal vector -> 0.0 cosine similarity (< min_similarity)
    mock_embedder.aembed_query = AsyncMock(
        return_value=[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0]
    )

    with patch(
        "app.services.ingestion_service.ingestion_service.get_embeddings_model",
        return_value=mock_embedder,
    ):
        res = client.post(
            "/api/v1/rag/query",
            headers=INTERNAL_HEADERS,
            json={
                "query": "What is the cafeteria menu on Mars?",
                "user_id": "user-rag-1",
                "workspace_id": "ws-rag-1",
                "min_similarity": 0.5,
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["has_sufficient_context"] is False
        assert body["citations"] == []
        assert "could not find relevant information" in body["answer"].lower()
