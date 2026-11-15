import logging
import re
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any, Deque, Dict, List, Optional

from app.core.config import settings

logger = logging.getLogger(__name__)

SENSITIVE_PATTERNS = [
    (re.compile(r"sk-[a-zA-Z0-9_\-]{16,}"), "[REDACTED_OPENAI_KEY]"),
    (re.compile(r"pk-lf-[a-zA-Z0-9_\-]{10,}"), "[REDACTED_LANGFUSE_PK]"),
    (re.compile(r"sk-lf-[a-zA-Z0-9_\-]{10,}"), "[REDACTED_LANGFUSE_SK]"),
    (re.compile(r"(?i)(password|secret|authorization)\s*[:=]\s*\S+"), r"\1: [REDACTED]"),
    (re.compile(r"(?i)\b(bearer)\s+\S+"), r"\1 [REDACTED_TOKEN]"),
]


def sanitize_trace_text(value: Any, max_len: int = 600) -> str:
    """Scrubs secrets/API keys and truncates overly verbose document bodies from trace payloads."""
    if value is None:
        return ""
    text = str(value)
    for pattern, replacement in SENSITIVE_PATTERNS:
        text = pattern.sub(replacement, text)
    if len(text) > max_len:
        return f"{text[:max_len]}... [truncated {len(text) - max_len} chars for privacy]"
    return text


class ObservabilityManager:
    """Manages Langfuse LLM tracing and application-level telemetry."""

    def __init__(self) -> None:
        self._langfuse = None
        self._recent_traces: Deque[Dict[str, Any]] = deque(maxlen=200)
        self._init_client()

    def _init_client(self) -> None:
        if not settings.is_langfuse_configured:
            logger.info("Langfuse cloud keys not configured; using structured local trace recorder.")
            return
        try:
            from langfuse import Langfuse

            self._langfuse = Langfuse(
                public_key=settings.LANGFUSE_PUBLIC_KEY,
                secret_key=settings.LANGFUSE_SECRET_KEY,
                host=settings.LANGFUSE_HOST,
            )
            logger.info("Langfuse observability client initialized for host %s", settings.LANGFUSE_HOST)
        except Exception as exc:
            logger.warning("Failed to initialize Langfuse client: %s", exc)
            self._langfuse = None

    def record_generation(
        self,
        *,
        name: str,
        model: str,
        user_id: Optional[str],
        workspace_id: Optional[str],
        prompt_preview: Any,
        completion_preview: Any,
        token_usage: Optional[Dict[str, int]] = None,
        latency_ms: int = 0,
        metadata: Optional[Dict[str, Any]] = None,
        error: Optional[str] = None,
    ) -> str:
        """Records an LLM generation trace in Langfuse and local telemetry buffer."""
        trace_id = str(uuid.uuid4())
        usage = token_usage or {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
        sanitized_input = sanitize_trace_text(prompt_preview)
        sanitized_output = sanitize_trace_text(completion_preview)
        safe_meta = {k: sanitize_trace_text(v, 300) for k, v in (metadata or {}).items()}

        record = {
            "trace_id": trace_id,
            "name": name,
            "type": "generation",
            "model": model,
            "user_id": user_id,
            "workspace_id": workspace_id,
            "input_preview": sanitized_input,
            "output_preview": sanitized_output,
            "token_usage": usage,
            "latency_ms": latency_ms,
            "status": "error" if error else "success",
            "error": sanitize_trace_text(error, 300) if error else None,
            "metadata": safe_meta,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        self._recent_traces.appendleft(record)

        if self._langfuse is not None:
            try:
                # Support Langfuse v5+
                if hasattr(self._langfuse, "start_observation"):
                    meta = {**safe_meta}
                    if user_id:
                        meta["user_id"] = user_id
                    if workspace_id:
                        meta["session_id"] = workspace_id
                    obs = self._langfuse.start_observation(
                        name=name,
                        as_type="generation",
                        model=model,
                        input=sanitized_input,
                        output=sanitized_output,
                        level="ERROR" if error else "DEFAULT",
                        status_message=error,
                        usage_details={
                            "input": usage.get("prompt_tokens", 0),
                            "output": usage.get("completion_tokens", 0),
                            "total": usage.get("total_tokens", 0),
                        },
                        metadata=meta,
                    )
                    obs.end()
                elif hasattr(self._langfuse, "trace"):
                    trace = self._langfuse.trace(
                        id=trace_id,
                        name=name,
                        user_id=user_id,
                        session_id=workspace_id,
                        metadata=safe_meta,
                    )
                    trace.generation(
                        name=f"{name}_llm",
                        model=model,
                        input=sanitized_input,
                        output=sanitized_output,
                        usage={
                            "input": usage.get("prompt_tokens", 0),
                            "output": usage.get("completion_tokens", 0),
                            "total": usage.get("total_tokens", 0),
                        },
                        level="ERROR" if error else "DEFAULT",
                        status_message=error,
                    )
            except Exception as exc:
                logger.debug("Langfuse trace dispatch warning: %s", exc)

        return trace_id

    def record_span(
        self,
        *,
        name: str,
        span_type: str,
        user_id: Optional[str],
        workspace_id: Optional[str],
        input_data: Any,
        output_data: Any,
        latency_ms: int = 0,
        metadata: Optional[Dict[str, Any]] = None,
        error: Optional[str] = None,
    ) -> str:
        """Records a tool call, RAG retrieval, or LangGraph workflow span."""
        trace_id = str(uuid.uuid4())
        sanitized_input = sanitize_trace_text(input_data)
        sanitized_output = sanitize_trace_text(output_data)
        safe_meta = {k: sanitize_trace_text(v, 300) for k, v in (metadata or {}).items()}

        record = {
            "trace_id": trace_id,
            "name": name,
            "type": span_type,
            "model": safe_meta.get("model", "system"),
            "user_id": user_id,
            "workspace_id": workspace_id,
            "input_preview": sanitized_input,
            "output_preview": sanitized_output,
            "token_usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
            "latency_ms": latency_ms,
            "status": "error" if error else "success",
            "error": sanitize_trace_text(error, 300) if error else None,
            "metadata": safe_meta,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        self._recent_traces.appendleft(record)

        if self._langfuse is not None:
            try:
                # Support Langfuse v5+
                if hasattr(self._langfuse, "start_observation"):
                    meta = {**safe_meta}
                    if user_id:
                        meta["user_id"] = user_id
                    if workspace_id:
                        meta["session_id"] = workspace_id
                    obs = self._langfuse.start_observation(
                        name=name,
                        as_type="span",
                        input=sanitized_input,
                        output=sanitized_output,
                        level="ERROR" if error else "DEFAULT",
                        status_message=error,
                        metadata=meta,
                    )
                    obs.end()
                elif hasattr(self._langfuse, "trace"):
                    trace = self._langfuse.trace(
                        id=trace_id,
                        name=name,
                        user_id=user_id,
                        session_id=workspace_id,
                        metadata=safe_meta,
                    )
                    trace.span(
                        name=name,
                        input=sanitized_input,
                        output=sanitized_output,
                        level="ERROR" if error else "DEFAULT",
                        status_message=error,
                    )
            except Exception as exc:
                logger.debug("Langfuse span dispatch warning: %s", exc)

        return trace_id

    def get_workspace_telemetry(self, workspace_id: Optional[str] = None, limit: int = 30) -> Dict[str, Any]:
        """Returns aggregated observability metrics and sanitized recent traces."""
        traces = [
            t
            for t in self._recent_traces
            if workspace_id is None or t.get("workspace_id") == workspace_id
        ]
        total_traces = len(traces)
        total_tokens = sum(t.get("token_usage", {}).get("total_tokens", 0) for t in traces)
        avg_latency = (
            round(sum(t.get("latency_ms", 0) for t in traces) / total_traces, 1)
            if total_traces > 0
            else 0.0
        )
        error_count = sum(1 for t in traces if t.get("status") == "error")

        return {
            "langfuse_enabled": settings.LANGFUSE_ENABLED,
            "langfuse_connected": self._langfuse is not None,
            "langfuse_host": settings.LANGFUSE_HOST,
            "total_traces": total_traces,
            "total_tokens": total_tokens,
            "average_latency_ms": avg_latency,
            "error_count": error_count,
            "recent_traces": traces[:limit],
        }


observability = ObservabilityManager()
