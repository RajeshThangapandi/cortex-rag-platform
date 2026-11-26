from pathlib import Path
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.config import settings
from app.core.database import Base, get_db
from app.core.models import EvaluationRun, User, Workspace
from app.main import app

INTERNAL_HEADERS = {"X-Internal-Key": settings.AI_SERVICE_INTERNAL_KEY}


@pytest.fixture()
def eval_db_session(tmp_path: Path):
    db_file = tmp_path / "test_eval.sqlite"
    engine = create_engine(
        f"sqlite:///{db_file}", connect_args={"check_same_thread": False}
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    session = TestingSession()

    user = User(
        id="user-eval-1",
        email="eval@nexus.ai",
        password_hash="pw",
        full_name="Eval Tester",
    )
    ws = Workspace(
        id="ws-eval-1",
        name="Eval Workspace",
        slug="eval-ws",
        owner_id="user-eval-1",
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


def test_get_evaluation_dataset():
    client = TestClient(app)
    res = client.get("/api/v1/evaluations/dataset", headers=INTERNAL_HEADERS)
    assert res.status_code == 200
    body = res.json()
    assert body["total_cases"] == 12
    assert len(body["dataset"]) == 12
    assert "does not establish production-grade" in body["disclaimer"]


def test_run_evaluation_suite_and_observability_telemetry(eval_db_session):
    client = TestClient(app)

    res = client.post(
        "/api/v1/evaluations/run",
        headers=INTERNAL_HEADERS,
        json={
            "user_id": "user-eval-1",
            "workspace_id": "ws-eval-1",
            "suite_name": "Regression Suite v1",
            "use_llm_judge": False,
            "persist_in_db": True,
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["total_cases"] == 12
    assert body["passed_cases"] == 12
    assert body["pass_rate"] == 100.0
    assert body["average_score"] >= 0.85
    assert body["metrics_summary"]["schema_validity_rate"] == 1.0
    assert body["metrics_summary"]["refusal_accuracy"] == 1.0
    assert len(body["results"]) == 12

    # Verify persisted in SQLAlchemy DB
    row = (
        eval_db_session.query(EvaluationRun)
        .filter_by(id=body["run_id"])
        .first()
    )
    assert row is not None
    assert row.passed_cases == 12

    # Verify observability telemetry endpoint
    tel_res = client.get(
        "/api/v1/observability/telemetry?workspace_id=ws-eval-1",
        headers=INTERNAL_HEADERS,
    )
    assert tel_res.status_code == 200
    tel = tel_res.json()
    assert tel["total_traces"] >= 1
    assert isinstance(tel["recent_traces"], list)
