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
from app.core.models import AgentExecution, Document, Task, User, Workspace
from app.main import app

INTERNAL_HEADERS = {"X-Internal-Key": settings.AI_SERVICE_INTERNAL_KEY}


@pytest.fixture()
def agent_db_session(tmp_path: Path):
    db_file = tmp_path / "test_agent.sqlite"
    engine = create_engine(
        f"sqlite:///{db_file}", connect_args={"check_same_thread": False}
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    session = TestingSession()

    csv_file = tmp_path / "sales_q4.csv"
    csv_file.write_text(
        "region,revenue,deals\nNorth,120000,14\nSouth,95000,11\nWest,155000,19\n",
        encoding="utf-8",
    )

    user = User(
        id="user-agent-1",
        email="agent@nexus.ai",
        password_hash="pw",
        full_name="Agent Tester",
    )
    ws = Workspace(
        id="ws-agent-1",
        name="Agent Workspace",
        slug="agent-ws",
        owner_id="user-agent-1",
    )
    csv_doc = Document(
        id="doc-csv-1",
        workspace_id="ws-agent-1",
        user_id="user-agent-1",
        filename="sales_q4.csv",
        original_filename="sales_q4.csv",
        file_type="csv",
        file_size=128,
        storage_path=str(csv_file),
        status="ready",
    )
    session.add_all([user, ws, csv_doc])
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


def _make_tool_call(call_id: str, name: str, args: dict):
    return SimpleNamespace(
        id=call_id,
        type="function",
        function=SimpleNamespace(name=name, arguments=json.dumps(args)),
    )


def test_list_agent_tools():
    client = TestClient(app)
    res = client.get("/api/v1/agents/tools", headers=INTERNAL_HEADERS)
    assert res.status_code == 200
    tools = res.json()["tools"]
    tool_names = {t["name"] for t in tools}
    assert tool_names == {
        "search_knowledge_base",
        "summarize_document",
        "analyze_csv",
        "create_task",
        "list_tasks",
        "generate_report",
        "get_current_datetime",
    }


def test_langgraph_multi_tool_execution_and_persistence(agent_db_session):
    client = TestClient(app)

    # Turn 1: Agent calls analyze_csv, create_task, and get_current_datetime
    turn1_response = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content="",
                    tool_calls=[
                        _make_tool_call(
                            "call_1",
                            "analyze_csv",
                            {"csv_identifier": "sales_q4.csv"},
                        ),
                        _make_tool_call(
                            "call_2",
                            "create_task",
                            {
                                "title": "Review West Region Q4 Sales Performance",
                                "description": "West led revenue at $155,000 across 19 deals.",
                                "priority": "high",
                            },
                        ),
                        _make_tool_call(
                            "call_3",
                            "get_current_datetime",
                            {"timezone_label": "UTC"},
                        ),
                    ],
                )
            )
        ],
        usage=SimpleNamespace(prompt_tokens=110, completion_tokens=45, total_tokens=155),
    )

    # Turn 2: Agent calls list_tasks and generate_report
    turn2_response = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content="",
                    tool_calls=[
                        _make_tool_call("call_4", "list_tasks", {}),
                        _make_tool_call(
                            "call_5",
                            "generate_report",
                            {
                                "title": "Q4 Sales Summary",
                                "executive_summary": "Total revenue across 3 regions is $370,000.",
                                "key_findings": ["West region generated $155,000"],
                                "recommendations": ["Expand West region playbook"],
                            },
                        ),
                    ],
                )
            )
        ],
        usage=SimpleNamespace(prompt_tokens=180, completion_tokens=60, total_tokens=240),
    )

    # Turn 3: Final synthesized response
    turn3_response = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content=(
                        "I analyzed `sales_q4.csv` (3 rows, total revenue $370,000), "
                        "created the high-priority follow-up task, verified your task list, "
                        "and generated the Q4 Sales Summary report."
                    ),
                    tool_calls=[],
                )
            )
        ],
        usage=SimpleNamespace(prompt_tokens=220, completion_tokens=40, total_tokens=260),
    )

    mock_openai = MagicMock()
    mock_openai.chat.completions.create = AsyncMock(
        side_effect=[turn1_response, turn2_response, turn3_response]
    )

    with patch(
        "app.services.chat_service.chat_service.get_client",
        return_value=mock_openai,
    ):
        res = client.post(
            "/api/v1/agents/execute",
            headers=INTERNAL_HEADERS,
            json={
                "user_id": "user-agent-1",
                "workspace_id": "ws-agent-1",
                "goal": "Analyze sales_q4.csv, create a follow-up task, and generate a report.",
                "persist_in_db": True,
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "completed"
        assert set(body["tools_used"]) == {
            "analyze_csv",
            "create_task",
            "get_current_datetime",
            "list_tasks",
            "generate_report",
        }
        assert len(body["created_tasks"]) == 1
        assert (
            body["created_tasks"][0]["title"]
            == "Review West Region Q4 Sales Performance"
        )
        assert body["token_usage"]["total_tokens"] == 655

        # Verify task persisted in SQLAlchemy DB
        db_tasks = (
            agent_db_session.query(Task)
            .filter_by(user_id="user-agent-1", workspace_id="ws-agent-1")
            .all()
        )
        assert len(db_tasks) == 1
        assert db_tasks[0].created_by_agent is True

        # Verify AgentExecution persisted in SQLAlchemy DB
        db_exec = (
            agent_db_session.query(AgentExecution)
            .filter_by(id=body["execution_id"])
            .first()
        )
        assert db_exec is not None
        assert db_exec.status == "completed"


def test_langgraph_human_in_the_loop_approval_gate_and_tool_error_recovery(
    agent_db_session,
):
    client = TestClient(app)

    # 1. Test Human-in-the-loop approval gate
    approval_turn = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content="",
                    tool_calls=[
                        _make_tool_call(
                            "call_approval_1",
                            "create_task",
                            {"title": "Deploy production migration", "priority": "high"},
                        )
                    ],
                )
            )
        ],
        usage=SimpleNamespace(prompt_tokens=50, completion_tokens=20, total_tokens=70),
    )

    mock_openai = MagicMock()
    mock_openai.chat.completions.create = AsyncMock(return_value=approval_turn)

    with patch(
        "app.services.chat_service.chat_service.get_client",
        return_value=mock_openai,
    ):
        res = client.post(
            "/api/v1/agents/execute",
            headers=INTERNAL_HEADERS,
            json={
                "user_id": "user-agent-1",
                "workspace_id": "ws-agent-1",
                "goal": "Create a task to deploy production migration.",
                "require_human_approval": True,
                "approved_tool_calls": False,
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "awaiting_approval"
        assert body["pending_approval"]["tool_name"] == "create_task"

    # 2. Test graceful tool error recovery when document does not exist
    err_turn1 = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content="",
                    tool_calls=[
                        _make_tool_call(
                            "call_err_1",
                            "summarize_document",
                            {"document_identifier": "missing_doc.pdf"},
                        )
                    ],
                )
            )
        ],
        usage=SimpleNamespace(prompt_tokens=40, completion_tokens=15, total_tokens=55),
    )
    err_turn2 = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content="The document `missing_doc.pdf` was not found in your workspace.",
                    tool_calls=[],
                )
            )
        ],
        usage=SimpleNamespace(prompt_tokens=65, completion_tokens=15, total_tokens=80),
    )

    mock_openai_err = MagicMock()
    mock_openai_err.chat.completions.create = AsyncMock(
        side_effect=[err_turn1, err_turn2]
    )

    with patch(
        "app.services.chat_service.chat_service.get_client",
        return_value=mock_openai_err,
    ):
        res2 = client.post(
            "/api/v1/agents/execute",
            headers=INTERNAL_HEADERS,
            json={
                "user_id": "user-agent-1",
                "workspace_id": "ws-agent-1",
                "goal": "Summarize missing_doc.pdf",
            },
        )
        assert res2.status_code == 200
        body2 = res2.json()
        assert body2["status"] == "completed"
        tool_steps = [s for s in body2["steps"] if s["node"] == "tools"]
        assert len(tool_steps) == 1
        assert tool_steps[0]["status"] == "error"
        assert "not found" in body2["final_output"].lower()
