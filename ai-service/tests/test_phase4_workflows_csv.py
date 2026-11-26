import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.config import settings
from app.core.database import Base, get_db
from app.core.models import Task, User, WorkflowExecution, Workspace
from app.main import app

INTERNAL_HEADERS = {"X-Internal-Key": settings.AI_SERVICE_INTERNAL_KEY}


@pytest.fixture()
def wf_db_session(tmp_path: Path):
    db_file = tmp_path / "test_wf.sqlite"
    engine = create_engine(
        f"sqlite:///{db_file}", connect_args={"check_same_thread": False}
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    session = TestingSession()

    user = User(
        id="user-wf-1",
        email="wf@nexus.ai",
        password_hash="pw",
        full_name="Workflow Tester",
    )
    ws = Workspace(
        id="ws-wf-1",
        name="Workflow Workspace",
        slug="wf-ws",
        owner_id="user-wf-1",
    )
    session.add_all([user, ws])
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


def _json_llm_resp(payload: dict):
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(payload)))],
        usage=SimpleNamespace(prompt_tokens=60, completion_tokens=35, total_tokens=95),
    )


def test_langgraph_document_workflow_with_retry_and_structured_output(wf_db_session):
    client = TestClient(app)

    summary_payload = {
        "executive_summary": "Q4 infrastructure audit covering database high availability and pgvector indexing.",
        "key_highlights": [
            "pgvector HNSW index reduced query latency to 12ms",
            "Automated backups require cross-region replication",
        ],
    }
    classify_payload = {
        "category": "technical_specification",
        "urgency": "high",
        "sentiment": "cautious",
        "confidence_score": 0.94,
        "metadata_tags": ["postgres", "pgvector", "ha-audit"],
    }
    structured_payload = {
        "title": "Q4 Database HA & Vector Index Specification",
        "key_entities": ["PostgreSQL 16", "pgvector", "AWS RDS"],
        "action_items": [
            {
                "title": "Enable cross-region WAL archiving",
                "owner_role": "Platform SRE",
                "priority": "high",
            }
        ],
        "risks_or_gaps": ["Single-region backup bucket"],
    }

    mock_openai = MagicMock()
    # Simulate transient failure on first summarize call to verify retry mechanism!
    mock_openai.chat.completions.create = AsyncMock(
        side_effect=[
            RuntimeError("Transient network timeout"),
            _json_llm_resp(summary_payload),
            _json_llm_resp(classify_payload),
            _json_llm_resp(structured_payload),
        ]
    )

    with patch(
        "app.services.chat_service.chat_service.get_client",
        return_value=mock_openai,
    ):
        res = client.post(
            "/api/v1/workflows/execute",
            headers=INTERNAL_HEADERS,
            json={
                "user_id": "user-wf-1",
                "workspace_id": "ws-wf-1",
                "workflow_name": "Infra Audit Pipeline",
                "original_filename": "infra_audit.md",
                "raw_text": (
                    "# Q4 Database HA Audit\n"
                    "Our pgvector HNSW index reduced retrieval latency to 12ms. "
                    "However, cross-region WAL archiving must be enabled by Platform SRE."
                ),
                "auto_create_tasks": True,
                "persist_in_db": True,
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "completed"
        assert body["retry_count"] == 1
        assert set(body["step_results"].keys()) == {
            "extract_text",
            "summarize_content",
            "classify_document",
            "generate_structured_output",
        }
        assert body["step_results"]["summarize_content"]["attempts"] == 2
        assert body["structured_output"]["category"] == "technical_specification"
        assert body["structured_output"]["urgency"] == "high"
        assert len(body["created_tasks"]) == 1
        assert (
            body["created_tasks"][0]["title"]
            == "Enable cross-region WAL archiving"
        )

        # Verify persisted in SQLAlchemy DB
        wf_row = (
            wf_db_session.query(WorkflowExecution)
            .filter_by(id=body["execution_id"])
            .first()
        )
        assert wf_row is not None
        assert wf_row.status == "completed"
        assert wf_row.retry_count == 1

        tasks_in_db = (
            wf_db_session.query(Task).filter_by(user_id="user-wf-1").all()
        )
        assert len(tasks_in_db) == 1


def test_csv_analyst_profile_and_natural_language_qa(tmp_path: Path):
    client = TestClient(app)

    csv_path = tmp_path / "saas_metrics.csv"
    csv_path.write_text(
        "plan,mrr,churn_rate,customers\n"
        "Starter,12500,4.2,250\n"
        "Growth,48000,2.1,160\n"
        "Enterprise,115000,0.8,46\n"
        "Starter,14000,,280\n"
        "Enterprise,130000,0.6,52\n",
        encoding="utf-8",
    )

    # 1. Test /api/v1/csv/profile
    prof_res = client.post(
        "/api/v1/csv/profile",
        headers=INTERNAL_HEADERS,
        json={
            "document_id": "csv-doc-1",
            "user_id": "user-wf-1",
            "workspace_id": "ws-wf-1",
            "file_path": str(csv_path),
            "original_filename": "saas_metrics.csv",
        },
    )
    assert prof_res.status_code == 200
    profile = prof_res.json()
    assert profile["row_count"] == 5
    assert profile["column_count"] == 4
    assert profile["total_missing_cells"] == 1
    assert len(profile["charts"]) >= 2

    mrr_col = next(c for c in profile["columns"] if c["name"] == "mrr")
    assert mrr_col["inferred_kind"] == "numeric"
    assert mrr_col["numeric_stats"]["sum"] == 319500.0
    assert mrr_col["numeric_stats"]["max"] == 130000.0

    # 2. Test /api/v1/csv/query
    fake_qa_resp = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content="The Enterprise plan generated $245,000 in total MRR across 2 cohorts, representing the highest revenue tier."
                )
            )
        ],
        usage=SimpleNamespace(prompt_tokens=140, completion_tokens=28, total_tokens=168),
    )
    mock_openai = MagicMock()
    mock_openai.chat.completions.create = AsyncMock(return_value=fake_qa_resp)

    with patch(
        "app.services.chat_service.chat_service.get_client",
        return_value=mock_openai,
    ):
        qa_res = client.post(
            "/api/v1/csv/query",
            headers=INTERNAL_HEADERS,
            json={
                "document_id": "csv-doc-1",
                "user_id": "user-wf-1",
                "workspace_id": "ws-wf-1",
                "file_path": str(csv_path),
                "original_filename": "saas_metrics.csv",
                "question": "Which plan generated the highest total MRR?",
            },
        )
        assert qa_res.status_code == 200
        qa_body = qa_res.json()
        assert "Enterprise" in qa_body["answer"]
        assert qa_body["supporting_statistics"]["row_count"] == 5
        assert qa_body["chart"] is not None
