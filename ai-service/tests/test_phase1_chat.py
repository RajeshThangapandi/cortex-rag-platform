import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.config import settings
from app.core.database import Base
from app.core.models import Conversation, Message, User, Workspace
from app.core.observability import observability, sanitize_trace_text
from app.main import app

client = TestClient(app)
INTERNAL_HEADERS = {"X-Internal-Key": settings.AI_SERVICE_INTERNAL_KEY}


def test_health_endpoint():
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["service"] == "nexus-ai-python-service"
    assert "chat_model" in data["models"]


def test_internal_key_guard():
    response = client.post(
        "/api/v1/chat/completions",
        json={
            "user_id": "u-1",
            "workspace_id": "w-1",
            "messages": [{"role": "user", "content": "Hello"}],
        },
    )
    assert response.status_code == 401


def test_secret_redaction_in_observability():
    raw_text = "My key is sk-proj1234567890abcdefghijkl and Bearer secret_jwt_token_value"
    sanitized = sanitize_trace_text(raw_text)
    assert "sk-proj1234567890abcdefghijkl" not in sanitized
    assert "[REDACTED_OPENAI_KEY]" in sanitized
    assert "secret_jwt_token_value" not in sanitized


def test_chat_completions_with_openai_sdk():
    fake_response = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(content="Hello from Nexus AI! Here is a markdown **response**.")
            )
        ],
        usage=SimpleNamespace(prompt_tokens=24, completion_tokens=12, total_tokens=36),
    )

    mock_client = MagicMock()
    mock_client.chat.completions.create = AsyncMock(return_value=fake_response)

    with patch("app.services.chat_service.chat_service.get_client", return_value=mock_client):
        response = client.post(
            "/api/v1/chat/completions",
            headers=INTERNAL_HEADERS,
            json={
                "conversation_id": "conv-123",
                "user_id": "user-123",
                "workspace_id": "ws-123",
                "messages": [{"role": "user", "content": "Explain RAG briefly."}],
            },
        )
        assert response.status_code == 200
        body = response.json()
        assert "Hello from Nexus AI!" in body["content"]
        assert body["token_usage"]["total_tokens"] == 36
        assert body["trace_id"]

    telemetry = observability.get_workspace_telemetry(workspace_id="ws-123")
    assert telemetry["total_traces"] >= 1
    assert telemetry["total_tokens"] >= 36


def test_chat_stream_sse_events():
    async def fake_stream():
        yield SimpleNamespace(
            choices=[SimpleNamespace(delta=SimpleNamespace(content="Streaming "))],
            usage=None,
        )
        yield SimpleNamespace(
            choices=[SimpleNamespace(delta=SimpleNamespace(content="works!"))],
            usage=SimpleNamespace(prompt_tokens=15, completion_tokens=5, total_tokens=20),
        )

    mock_client = MagicMock()
    mock_client.chat.completions.create = AsyncMock(return_value=fake_stream())

    with patch("app.services.chat_service.chat_service.get_client", return_value=mock_client):
        with client.stream(
            "POST",
            "/api/v1/chat/stream",
            headers=INTERNAL_HEADERS,
            json={
                "conversation_id": "conv-stream-1",
                "user_id": "user-123",
                "workspace_id": "ws-stream-1",
                "messages": [{"role": "user", "content": "Stream test"}],
            },
        ) as response:
            assert response.status_code == 200
            events = []
            for line in response.iter_lines():
                if line.startswith("data: "):
                    events.append(json.loads(line[len("data: ") :]))

            token_events = [e for e in events if e["type"] == "token"]
            done_events = [e for e in events if e["type"] == "done"]
            assert len(token_events) == 2
            assert "".join(e["content"] for e in token_events) == "Streaming works!"
            assert len(done_events) == 1
            assert done_events[0]["token_usage"]["total_tokens"] == 20


def test_sqlalchemy_models_persistence():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine)
    session = Session()

    user = User(email="alice@nexus.ai", password_hash="hashed_pw", full_name="Alice Vance")
    session.add(user)
    session.commit()

    ws = Workspace(name="Alice Workspace", slug="alice-workspace", owner_id=user.id)
    session.add(ws)
    session.commit()

    conv = Conversation(workspace_id=ws.id, user_id=user.id, title="Architecture Chat")
    session.add(conv)
    session.commit()

    msg = Message(
        conversation_id=conv.id,
        role="assistant",
        content="Welcome to Nexus AI!",
        token_usage={"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
    )
    session.add(msg)
    session.commit()

    fetched = session.query(Message).filter_by(conversation_id=conv.id).first()
    assert fetched is not None
    assert fetched.content == "Welcome to Nexus AI!"
    assert fetched.token_usage["total_tokens"] == 15
    session.close()
