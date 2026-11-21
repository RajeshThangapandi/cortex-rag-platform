import json
import logging
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Coroutine, Dict, List, Literal, Optional, Tuple, TypedDict

from langgraph.graph import END, START, StateGraph
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.models import Document, DocumentChunk, Task, WorkflowExecution
from app.core.observability import observability
from app.schemas.workflow import (
    ActionItemSchema,
    StructuredDocumentIntelligence,
    WorkflowExecuteRequest,
    WorkflowExecuteResponse,
    WorkflowStepRecord,
)
from app.services.chat_service import chat_service
from app.services.ingestion_service import ingestion_service

logger = logging.getLogger(__name__)


class WorkflowGraphState(TypedDict):
    """State dictionary orchestrated by the LangGraph multi-step document workflow."""

    execution_id: str
    workflow_name: str
    user_id: str
    workspace_id: str
    document_id: Optional[str]
    filename: str
    extracted_text: str
    summary_data: Dict[str, Any]
    classification_data: Dict[str, Any]
    structured_output: Dict[str, Any]
    step_results: Dict[str, Dict[str, Any]]
    created_tasks: List[Dict[str, Any]]
    current_step: str
    status: Literal["running", "completed", "failed"]
    retry_count: int
    error_message: Optional[str]


async def run_with_retry(
    fn: Callable[[], Coroutine[Any, Any, Dict[str, Any]]],
    max_attempts: int = 2,
) -> Tuple[Dict[str, Any], int]:
    """Executes an async workflow step with automatic retry on transient failures."""
    attempts = 0
    last_err: Optional[Exception] = None
    while attempts < max_attempts:
        attempts += 1
        try:
            res = await fn()
            return res, attempts
        except (FileNotFoundError, ValueError) as fatal_err:
            raise fatal_err
        except Exception as exc:
            last_err = exc
            if attempts >= max_attempts:
                raise last_err
    raise RuntimeError("Workflow step retry exhausted")


class WorkflowService:
    """Module 5: Multi-Step Document Workflow Automation using LangGraph & Pydantic Structured Outputs."""

    def _build_workflow_graph(
        self, request: WorkflowExecuteRequest, db: Optional[Session]
    ):
        async def extract_text_node(state: WorkflowGraphState) -> Dict[str, Any]:
            step_start = time.perf_counter()
            step_name = "extract_text"

            try:
                text = (request.raw_text or "").strip()
                filename = request.original_filename or "document.txt"

                if not text and db is not None and request.document_id:
                    doc_row = (
                        db.query(Document)
                        .filter(
                            Document.id == request.document_id,
                            Document.user_id == request.user_id,
                            Document.workspace_id == request.workspace_id,
                        )
                        .first()
                    )
                    if doc_row is not None:
                        filename = doc_row.original_filename
                        chunks = (
                            db.query(DocumentChunk)
                            .filter(DocumentChunk.document_id == doc_row.id)
                            .order_by(DocumentChunk.chunk_index.asc())
                            .all()
                        )
                        if chunks:
                            text = "\n\n".join(c.content for c in chunks)
                        elif doc_row.storage_path and Path(doc_row.storage_path).exists():
                            loaded = ingestion_service.load_document(
                                doc_row.storage_path,
                                doc_row.file_type,
                                doc_row.original_filename,
                            )
                            text = "\n\n".join(d.page_content for d in loaded)

                if not text and request.file_path:
                    p = Path(request.file_path)
                    if not p.exists():
                        raise FileNotFoundError(
                            f"Workflow input file not found at '{request.file_path}'."
                        )
                    ftype = (
                        request.file_type
                        or p.suffix.lstrip(".").lower()
                        or "txt"
                    )
                    loaded = ingestion_service.load_document(
                        str(p), ftype, filename
                    )
                    text = "\n\n".join(d.page_content for d in loaded)

                if not text:
                    raise ValueError(
                        "No readable document text provided for workflow execution."
                    )

                word_count = len(text.split())
                line_count = len([ln for ln in text.splitlines() if ln.strip()])
                latency_ms = int((time.perf_counter() - step_start) * 1000)

                step_rec = {
                    "step_name": step_name,
                    "status": "completed",
                    "attempts": 1,
                    "latency_ms": latency_ms,
                    "output": {
                        "filename": filename,
                        "character_count": len(text),
                        "word_count": word_count,
                        "line_count": line_count,
                    },
                    "error": None,
                }
                step_results = dict(state["step_results"])
                step_results[step_name] = step_rec

                return {
                    "filename": filename,
                    "extracted_text": text,
                    "current_step": step_name,
                    "step_results": step_results,
                }
            except Exception as exc:
                latency_ms = int((time.perf_counter() - step_start) * 1000)
                step_results = dict(state["step_results"])
                step_results[step_name] = {
                    "step_name": step_name,
                    "status": "failed",
                    "attempts": 1,
                    "latency_ms": latency_ms,
                    "output": {},
                    "error": str(exc),
                }
                return {
                    "current_step": step_name,
                    "status": "failed",
                    "error_message": str(exc),
                    "step_results": step_results,
                }

        async def summarize_node(state: WorkflowGraphState) -> Dict[str, Any]:
            step_start = time.perf_counter()
            step_name = "summarize_content"
            excerpt = state["extracted_text"][:10000]

            async def _call_llm_summary() -> Dict[str, Any]:
                client = chat_service.get_client()
                resp = await client.chat.completions.create(
                    model=settings.OPENAI_CHAT_MODEL,
                    response_format={"type": "json_object"},
                    messages=[
                        {
                            "role": "system",
                            "content": (
                                "You are a document summarization engine. Return valid JSON with keys: "
                                "'executive_summary' (string) and 'key_highlights' (array of 3-5 strings)."
                            ),
                        },
                        {
                            "role": "user",
                            "content": f"Document ({state['filename']}):\n{excerpt}",
                        },
                    ],
                    temperature=0.1,
                )
                raw = resp.choices[0].message.content or "{}"
                parsed = json.loads(raw)
                return {
                    "executive_summary": str(
                        parsed.get("executive_summary") or excerpt[:300]
                    ),
                    "key_highlights": [
                        str(h) for h in (parsed.get("key_highlights") or [])
                    ][:6],
                }

            try:
                summary_data, attempts = await run_with_retry(_call_llm_summary, max_attempts=2)
                latency_ms = int((time.perf_counter() - step_start) * 1000)
                retries_used = max(0, attempts - 1)

                step_results = dict(state["step_results"])
                step_results[step_name] = {
                    "step_name": step_name,
                    "status": "completed",
                    "attempts": attempts,
                    "latency_ms": latency_ms,
                    "output": summary_data,
                    "error": None,
                }
                return {
                    "summary_data": summary_data,
                    "current_step": step_name,
                    "retry_count": state["retry_count"] + retries_used,
                    "step_results": step_results,
                }
            except Exception as exc:
                latency_ms = int((time.perf_counter() - step_start) * 1000)
                step_results = dict(state["step_results"])
                step_results[step_name] = {
                    "step_name": step_name,
                    "status": "failed",
                    "attempts": 2,
                    "latency_ms": latency_ms,
                    "output": {},
                    "error": str(exc),
                }
                return {
                    "current_step": step_name,
                    "status": "failed",
                    "error_message": f"Summarization step failed: {exc}",
                    "retry_count": state["retry_count"] + 1,
                    "step_results": step_results,
                }

        async def classify_node(state: WorkflowGraphState) -> Dict[str, Any]:
            step_start = time.perf_counter()
            step_name = "classify_document"
            excerpt = state["extracted_text"][:6000]

            async def _call_llm_classification() -> Dict[str, Any]:
                client = chat_service.get_client()
                resp = await client.chat.completions.create(
                    model=settings.OPENAI_CHAT_MODEL,
                    response_format={"type": "json_object"},
                    messages=[
                        {
                            "role": "system",
                            "content": (
                                "Classify the document and return JSON with keys: "
                                "'category' (one of: technical_specification, financial_report, policy_compliance, "
                                "product_strategy, research_notes, operations, general), "
                                "'urgency' (low, medium, high), "
                                "'sentiment' (positive, neutral, cautious, critical), "
                                "'confidence_score' (float 0.0 to 1.0), and "
                                "'metadata_tags' (array of strings)."
                            ),
                        },
                        {
                            "role": "user",
                            "content": f"Summary: {state['summary_data'].get('executive_summary', '')}\n\nExcerpt:\n{excerpt}",
                        },
                    ],
                    temperature=0.1,
                )
                raw = resp.choices[0].message.content or "{}"
                parsed = json.loads(raw)
                valid_categories = {
                    "technical_specification",
                    "financial_report",
                    "policy_compliance",
                    "product_strategy",
                    "research_notes",
                    "operations",
                    "general",
                }
                cat = str(parsed.get("category", "general")).lower()
                if cat not in valid_categories:
                    cat = "general"

                urg = str(parsed.get("urgency", "medium")).lower()
                if urg not in ("low", "medium", "high"):
                    urg = "medium"

                sent = str(parsed.get("sentiment", "neutral")).lower()
                if sent not in ("positive", "neutral", "cautious", "critical"):
                    sent = "neutral"

                conf = float(parsed.get("confidence_score", 0.9))
                conf = max(0.0, min(1.0, conf))

                return {
                    "category": cat,
                    "urgency": urg,
                    "sentiment": sent,
                    "confidence_score": round(conf, 3),
                    "metadata_tags": [
                        str(t) for t in (parsed.get("metadata_tags") or ["workspace-doc"])
                    ][:8],
                }

            try:
                cls_data, attempts = await run_with_retry(_call_llm_classification, max_attempts=2)
                latency_ms = int((time.perf_counter() - step_start) * 1000)
                retries_used = max(0, attempts - 1)

                step_results = dict(state["step_results"])
                step_results[step_name] = {
                    "step_name": step_name,
                    "status": "completed",
                    "attempts": attempts,
                    "latency_ms": latency_ms,
                    "output": cls_data,
                    "error": None,
                }
                return {
                    "classification_data": cls_data,
                    "current_step": step_name,
                    "retry_count": state["retry_count"] + retries_used,
                    "step_results": step_results,
                }
            except Exception as exc:
                latency_ms = int((time.perf_counter() - step_start) * 1000)
                step_results = dict(state["step_results"])
                step_results[step_name] = {
                    "step_name": step_name,
                    "status": "failed",
                    "attempts": 2,
                    "latency_ms": latency_ms,
                    "output": {},
                    "error": str(exc),
                }
                return {
                    "current_step": step_name,
                    "status": "failed",
                    "error_message": f"Classification step failed: {exc}",
                    "retry_count": state["retry_count"] + 1,
                    "step_results": step_results,
                }

        async def structured_json_node(state: WorkflowGraphState) -> Dict[str, Any]:
            step_start = time.perf_counter()
            step_name = "generate_structured_output"
            excerpt = state["extracted_text"][:8000]

            async def _call_llm_structured() -> Dict[str, Any]:
                client = chat_service.get_client()
                resp = await client.chat.completions.create(
                    model=settings.OPENAI_CHAT_MODEL,
                    response_format={"type": "json_object"},
                    messages=[
                        {
                            "role": "system",
                            "content": (
                                "Extract structured intelligence from the document as JSON with keys: "
                                "'title' (string), 'key_entities' (array of strings), "
                                "'action_items' (array of objects with 'title', 'owner_role', 'priority' in [low,medium,high]), "
                                "and 'risks_or_gaps' (array of strings)."
                            ),
                        },
                        {
                            "role": "user",
                            "content": f"Filename: {state['filename']}\nContent:\n{excerpt}",
                        },
                    ],
                    temperature=0.1,
                )
                raw = resp.choices[0].message.content or "{}"
                return json.loads(raw)

            try:
                extracted_json, attempts = await run_with_retry(_call_llm_structured, max_attempts=2)
                retries_used = max(0, attempts - 1)

                raw_actions = extracted_json.get("action_items") or []
                validated_actions: List[ActionItemSchema] = []
                for item in raw_actions[:6]:
                    if isinstance(item, dict) and item.get("title"):
                        prio = str(item.get("priority", "medium")).lower()
                        if prio not in ("low", "medium", "high"):
                            prio = "medium"
                        validated_actions.append(
                            ActionItemSchema(
                                title=str(item["title"]),
                                owner_role=str(item.get("owner_role", "Team")),
                                priority=prio,  # type: ignore[arg-type]
                            )
                        )

                # Validate final payload through Pydantic StructuredDocumentIntelligence
                structured_model = StructuredDocumentIntelligence(
                    title=str(extracted_json.get("title") or state["filename"]),
                    category=state["classification_data"].get("category", "general"),
                    urgency=state["classification_data"].get("urgency", "medium"),
                    sentiment=state["classification_data"].get("sentiment", "neutral"),
                    confidence_score=float(
                        state["classification_data"].get("confidence_score", 0.9)
                    ),
                    executive_summary=state["summary_data"].get(
                        "executive_summary", ""
                    ),
                    key_highlights=state["summary_data"].get("key_highlights", []),
                    key_entities=[
                        str(e) for e in (extracted_json.get("key_entities") or [])
                    ][:10],
                    action_items=validated_actions,
                    risks_or_gaps=[
                        str(r) for r in (extracted_json.get("risks_or_gaps") or [])
                    ][:8],
                    metadata_tags=state["classification_data"].get(
                        "metadata_tags", []
                    ),
                )

                created_tasks: List[Dict[str, Any]] = []
                if request.auto_create_tasks and validated_actions:
                    for act in validated_actions[:3]:
                        tid = str(uuid.uuid4())
                        task_dict = {
                            "id": tid,
                            "workspace_id": state["workspace_id"],
                            "user_id": state["user_id"],
                            "title": act.title,
                            "description": f"Auto-extracted by workflow '{state['workflow_name']}' from {state['filename']} (Owner: {act.owner_role})",
                            "status": "todo",
                            "priority": act.priority,
                            "created_by_agent": True,
                            "created_at": datetime.now(timezone.utc).isoformat(),
                        }
                        created_tasks.append(task_dict)
                        if db is not None and request.persist_in_db:
                            db.add(
                                Task(
                                    id=tid,
                                    workspace_id=state["workspace_id"],
                                    user_id=state["user_id"],
                                    title=act.title,
                                    description=task_dict["description"],
                                    status="todo",
                                    priority=act.priority,
                                    created_by_agent=True,
                                )
                            )
                    if db is not None and request.persist_in_db:
                        db.commit()

                latency_ms = int((time.perf_counter() - step_start) * 1000)
                structured_dict = structured_model.model_dump()

                step_results = dict(state["step_results"])
                step_results[step_name] = {
                    "step_name": step_name,
                    "status": "completed",
                    "attempts": attempts,
                    "latency_ms": latency_ms,
                    "output": {
                        "schema_validated": True,
                        "action_items_count": len(validated_actions),
                        "tasks_created_count": len(created_tasks),
                    },
                    "error": None,
                }

                return {
                    "structured_output": structured_dict,
                    "created_tasks": created_tasks,
                    "current_step": step_name,
                    "status": "completed",
                    "retry_count": state["retry_count"] + retries_used,
                    "step_results": step_results,
                }
            except Exception as exc:
                latency_ms = int((time.perf_counter() - step_start) * 1000)
                step_results = dict(state["step_results"])
                step_results[step_name] = {
                    "step_name": step_name,
                    "status": "failed",
                    "attempts": 2,
                    "latency_ms": latency_ms,
                    "output": {},
                    "error": str(exc),
                }
                return {
                    "current_step": step_name,
                    "status": "failed",
                    "error_message": f"Structured output validation failed: {exc}",
                    "retry_count": state["retry_count"] + 1,
                    "step_results": step_results,
                }

        def route_if_ok(next_node: str):
            def _router(state: WorkflowGraphState) -> str:
                if state["status"] == "failed":
                    return "__end__"
                return next_node

            return _router

        graph = StateGraph(WorkflowGraphState)
        graph.add_node("extract_text", extract_text_node)
        graph.add_node("summarize_content", summarize_node)
        graph.add_node("classify_document", classify_node)
        graph.add_node("generate_structured_output", structured_json_node)

        graph.add_edge(START, "extract_text")
        graph.add_conditional_edges(
            "extract_text",
            route_if_ok("summarize_content"),
            {"summarize_content": "summarize_content", "__end__": END},
        )
        graph.add_conditional_edges(
            "summarize_content",
            route_if_ok("classify_document"),
            {"classify_document": "classify_document", "__end__": END},
        )
        graph.add_conditional_edges(
            "classify_document",
            route_if_ok("generate_structured_output"),
            {
                "generate_structured_output": "generate_structured_output",
                "__end__": END,
            },
        )
        graph.add_edge("generate_structured_output", END)

        return graph.compile()

    async def execute_workflow(
        self, request: WorkflowExecuteRequest, db: Optional[Session] = None
    ) -> WorkflowExecuteResponse:
        """Executes the stateful LangGraph document pipeline and persists results in workflow_executions."""
        start_time = time.perf_counter()
        execution_id = request.execution_id or str(uuid.uuid4())

        initial_state: WorkflowGraphState = {
            "execution_id": execution_id,
            "workflow_name": request.workflow_name,
            "user_id": request.user_id,
            "workspace_id": request.workspace_id,
            "document_id": request.document_id,
            "filename": request.original_filename or "document.txt",
            "extracted_text": "",
            "summary_data": {},
            "classification_data": {},
            "structured_output": {},
            "step_results": {},
            "created_tasks": [],
            "current_step": "extract_text",
            "status": "running",
            "retry_count": 0,
            "error_message": None,
        }

        compiled = self._build_workflow_graph(request, db)
        final_state: WorkflowGraphState = await compiled.ainvoke(initial_state)

        latency_ms = int((time.perf_counter() - start_time) * 1000)
        final_status: Literal["completed", "failed"] = (
            "failed" if final_state["status"] == "failed" else "completed"
        )

        # Ensure structured_output always conforms to StructuredDocumentIntelligence
        if final_state["structured_output"]:
            structured_obj = StructuredDocumentIntelligence(
                **final_state["structured_output"]
            )
        else:
            structured_obj = StructuredDocumentIntelligence(
                title=final_state["filename"],
                category="general",
                urgency="medium",
                sentiment="neutral",
                confidence_score=0.0,
                executive_summary=final_state.get("error_message")
                or "Workflow failed before completion.",
            )

        trace_id = observability.record_span(
            name="langgraph_document_workflow",
            span_type="workflow",
            user_id=request.user_id,
            workspace_id=request.workspace_id,
            input_data={
                "workflow_name": request.workflow_name,
                "document_id": request.document_id,
                "filename": final_state["filename"],
            },
            output_data={
                "status": final_status,
                "category": structured_obj.category,
                "action_items_count": len(structured_obj.action_items),
            },
            latency_ms=latency_ms,
            error=final_state.get("error_message"),
        )

        if db is not None and request.persist_in_db:
            wf_row = WorkflowExecution(
                id=execution_id,
                workspace_id=request.workspace_id,
                user_id=request.user_id,
                document_id=request.document_id,
                workflow_name=request.workflow_name,
                status=final_status,
                current_step=final_state["current_step"],
                step_results=final_state["step_results"],
                structured_output=structured_obj.model_dump(),
                retry_count=final_state["retry_count"],
                latency_ms=latency_ms,
                trace_id=trace_id,
                error_message=final_state.get("error_message"),
                completed_at=datetime.now(timezone.utc),
            )
            db.merge(wf_row)
            db.commit()

        typed_steps = {
            k: WorkflowStepRecord(**v)
            for k, v in final_state["step_results"].items()
        }

        return WorkflowExecuteResponse(
            execution_id=execution_id,
            workflow_name=request.workflow_name,
            document_id=request.document_id,
            status=final_status,
            current_step=final_state["current_step"],
            step_results=typed_steps,
            structured_output=structured_obj,
            created_tasks=final_state["created_tasks"],
            retry_count=final_state["retry_count"],
            latency_ms=latency_ms,
            trace_id=trace_id,
            error_message=final_state.get("error_message"),
        )


workflow_service = WorkflowService()
