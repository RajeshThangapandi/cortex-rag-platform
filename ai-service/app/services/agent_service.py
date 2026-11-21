import json
import logging
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, TypedDict

import pandas as pd
from langgraph.graph import END, START, StateGraph
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.models import AgentExecution, Document, DocumentChunk, Task
from app.core.observability import observability
from app.schemas.agent import (
    AgentExecuteRequest,
    AgentExecuteResponse,
    AgentStepTrace,
)
from app.schemas.rag import RAGQueryRequest
from app.services.chat_service import chat_service, estimate_tokens
from app.services.ingestion_service import ingestion_service
from app.services.rag_service import rag_service

logger = logging.getLogger(__name__)

AGENT_SYSTEM_PROMPT = """You are the Nexus AI Autonomous Workspace Agent.
You have access to 7 specialized workspace tools to help the user research documents, analyze CSV datasets, manage tasks, and generate reports.

Guidelines:
1. Always inspect the user's request and call the appropriate tool(s) when real workspace data, calculations, or task actions are needed.
2. You may call multiple tools in sequence across steps (for example, searching the knowledge base or listing tasks before creating a new task or generating a report).
3. If a tool returns an error or empty result, handle it gracefully and explain clearly to the user.
4. Ground your final response in the actual tool outputs. Never fabricate tool results."""

OPENAI_TOOLS_SPEC: List[Dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "search_knowledge_base",
            "description": "Searches the user's uploaded workspace documents using vector similarity (RAG) and returns relevant excerpts with source metadata.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Natural language search query to run against the knowledge base.",
                    },
                    "top_k": {
                        "type": "integer",
                        "description": "Maximum number of relevant chunks to retrieve (default 4).",
                        "default": 4,
                    },
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "summarize_document",
            "description": "Loads a specific uploaded document by ID or filename and generates a structured summary of its contents.",
            "parameters": {
                "type": "object",
                "properties": {
                    "document_identifier": {
                        "type": "string",
                        "description": "Document UUID or filename (e.g. 'architecture.md' or UUID).",
                    },
                    "focus": {
                        "type": "string",
                        "description": "Optional specific aspect or topic to focus the summary on.",
                    },
                },
                "required": ["document_identifier"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "analyze_csv",
            "description": "Analyzes an uploaded CSV dataset using Pandas to compute row/column counts, missing values, column types, and summary statistics.",
            "parameters": {
                "type": "object",
                "properties": {
                    "csv_identifier": {
                        "type": "string",
                        "description": "CSV document UUID, filename, or 'latest' to analyze the most recent CSV file.",
                    },
                    "question": {
                        "type": "string",
                        "description": "Optional analytical question about the CSV dataset.",
                    },
                },
                "required": ["csv_identifier"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_task",
            "description": "Creates and persists a new actionable task in the user's workspace task board.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "Clear, concise task title.",
                    },
                    "description": {
                        "type": "string",
                        "description": "Detailed task description or acceptance criteria.",
                    },
                    "priority": {
                        "type": "string",
                        "enum": ["low", "medium", "high"],
                        "description": "Task priority level.",
                        "default": "medium",
                    },
                },
                "required": ["title"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_tasks",
            "description": "Lists existing tasks in the user's workspace, optionally filtered by status.",
            "parameters": {
                "type": "object",
                "properties": {
                    "status": {
                        "type": "string",
                        "enum": ["todo", "in_progress", "completed", "cancelled"],
                        "description": "Optional status filter.",
                    }
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "generate_report",
            "description": "Compiles a structured executive report in Markdown and JSON format with findings and recommendations.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "Report title."},
                    "executive_summary": {
                        "type": "string",
                        "description": "High-level executive overview.",
                    },
                    "key_findings": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "List of key factual findings.",
                    },
                    "recommendations": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "List of actionable recommendations.",
                    },
                },
                "required": ["title", "executive_summary", "key_findings", "recommendations"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_current_datetime",
            "description": "Returns the current UTC timestamp, ISO-8601 date, and day of week.",
            "parameters": {
                "type": "object",
                "properties": {
                    "timezone_label": {
                        "type": "string",
                        "description": "Optional label for timezone context (defaults to UTC).",
                        "default": "UTC",
                    }
                },
                "required": [],
            },
        },
    },
]


class AgentGraphState(TypedDict):
    """Stateful execution schema managed by LangGraph StateGraph."""

    messages: List[Dict[str, Any]]
    user_id: str
    workspace_id: str
    goal: str
    model: str
    iteration_count: int
    max_iterations: int
    steps: List[Dict[str, Any]]
    tools_used: List[str]
    created_tasks: List[Dict[str, Any]]
    pending_tool_calls: List[Dict[str, Any]]
    require_human_approval: bool
    approved_tool_calls: bool
    pending_approval: Optional[Dict[str, Any]]
    status: Literal["running", "completed", "failed", "awaiting_approval"]
    final_output: str
    token_usage: Dict[str, int]


class AgentService:
    """Module 4: Stateful Tool-Using AI Agent orchestrated with LangGraph."""

    def get_available_tools_metadata(self) -> List[Dict[str, Any]]:
        return [
            {
                "name": item["function"]["name"],
                "description": item["function"]["description"],
                "parameters": item["function"]["parameters"],
            }
            for item in OPENAI_TOOLS_SPEC
        ]

    # ------------------------------------------------------------------
    # Tool Implementations (All 7 tools execute real functionality)
    # ------------------------------------------------------------------
    async def _tool_get_current_datetime(
        self, args: Dict[str, Any]
    ) -> Dict[str, Any]:
        now_utc = datetime.now(timezone.utc)
        return {
            "utc_iso": now_utc.isoformat(),
            "date": now_utc.strftime("%Y-%m-%d"),
            "time_utc": now_utc.strftime("%H:%M:%S UTC"),
            "day_of_week": now_utc.strftime("%A"),
            "unix_epoch": int(now_utc.timestamp()),
            "timezone_label": args.get("timezone_label", "UTC"),
        }

    async def _tool_search_knowledge_base(
        self,
        args: Dict[str, Any],
        request: AgentExecuteRequest,
        db: Optional[Session],
    ) -> Dict[str, Any]:
        query_text = str(args.get("query", "")).strip()
        top_k = int(args.get("top_k", 4))
        if not query_text:
            raise ValueError("search_knowledge_base requires a non-empty 'query'.")

        rag_req = RAGQueryRequest(
            query=query_text,
            user_id=request.user_id,
            workspace_id=request.workspace_id,
            top_k=max(1, min(top_k, 10)),
        )
        docs = await rag_service.retrieve_chunks(rag_req, db=db)
        matches = []
        for idx, doc in enumerate(docs, start=1):
            meta = doc.metadata or {}
            matches.append(
                {
                    "rank": idx,
                    "document_id": meta.get("document_id"),
                    "filename": meta.get("filename") or meta.get("source"),
                    "chunk_index": meta.get("chunk_index", 0),
                    "similarity_score": meta.get("similarity_score", 0.0),
                    "excerpt": doc.page_content[:500],
                }
            )
        return {
            "query": query_text,
            "match_count": len(matches),
            "matches": matches,
        }

    async def _tool_summarize_document(
        self,
        args: Dict[str, Any],
        request: AgentExecuteRequest,
        db: Optional[Session],
    ) -> Dict[str, Any]:
        identifier = str(args.get("document_identifier", "")).strip()
        focus = str(args.get("focus", "")).strip()
        if not identifier:
            raise ValueError("summarize_document requires 'document_identifier'.")

        doc_title = identifier
        full_text = ""

        # 1. Check SQLAlchemy database if available
        if db is not None:
            doc_row = (
                db.query(Document)
                .filter(
                    Document.user_id == request.user_id,
                    Document.workspace_id == request.workspace_id,
                    (Document.id == identifier)
                    | (Document.original_filename.ilike(f"%{identifier}%")),
                )
                .first()
            )
            if doc_row is not None:
                doc_title = doc_row.original_filename
                chunks = (
                    db.query(DocumentChunk)
                    .filter(DocumentChunk.document_id == doc_row.id)
                    .order_by(DocumentChunk.chunk_index.asc())
                    .all()
                )
                if chunks:
                    full_text = "\n\n".join(c.content for c in chunks)
                elif doc_row.storage_path and Path(doc_row.storage_path).exists():
                    loaded = ingestion_service.load_document(
                        doc_row.storage_path,
                        doc_row.file_type,
                        doc_row.original_filename,
                    )
                    full_text = "\n\n".join(d.page_content for d in loaded)

        # 2. Check preloaded_documents passed from Node gateway
        if not full_text and request.preloaded_documents:
            for pdoc in request.preloaded_documents:
                if (
                    pdoc.id == identifier
                    or identifier.lower() in pdoc.original_filename.lower()
                    or identifier.lower() == "latest"
                ):
                    doc_title = pdoc.original_filename
                    if Path(pdoc.storage_path).exists():
                        loaded = ingestion_service.load_document(
                            pdoc.storage_path,
                            pdoc.file_type,
                            pdoc.original_filename,
                        )
                        full_text = "\n\n".join(d.page_content for d in loaded)
                    break

        if not full_text:
            raise FileNotFoundError(
                f"Document '{identifier}' was not found or has no readable content in this workspace."
            )

        excerpt_for_llm = full_text[:8000]
        prompt = f"Summarize the following document '{doc_title}' concisely with bullet points."
        if focus:
            prompt += f" Focus specifically on: {focus}."

        try:
            client = chat_service.get_client()
            resp = await client.chat.completions.create(
                model=settings.OPENAI_CHAT_MODEL,
                messages=[
                    {
                        "role": "system",
                        "content": "You produce accurate, grounded document summaries.",
                    },
                    {
                        "role": "user",
                        "content": f"{prompt}\n\nDocument Content:\n{excerpt_for_llm}",
                    },
                ],
                temperature=0.2,
            )
            summary_text = (resp.choices[0].message.content or "").strip()
        except Exception:
            # Deterministic extractive summary fallback if offline
            lines = [ln.strip() for ln in excerpt_for_llm.splitlines() if ln.strip()]
            summary_text = " ".join(lines[:5])[:600]

        return {
            "document": doc_title,
            "character_length": len(full_text),
            "focus": focus or "general",
            "summary": summary_text,
        }

    async def _tool_analyze_csv(
        self,
        args: Dict[str, Any],
        request: AgentExecuteRequest,
        db: Optional[Session],
    ) -> Dict[str, Any]:
        identifier = str(args.get("csv_identifier", "latest")).strip()
        question = str(args.get("question", "")).strip()

        csv_path: Optional[str] = None
        csv_name = identifier

        if db is not None:
            q = db.query(Document).filter(
                Document.user_id == request.user_id,
                Document.workspace_id == request.workspace_id,
                Document.file_type == "csv",
            )
            if identifier.lower() != "latest":
                q = q.filter(
                    (Document.id == identifier)
                    | (Document.original_filename.ilike(f"%{identifier}%"))
                )
            doc_row = q.order_by(Document.created_at.desc()).first()
            if doc_row is not None:
                csv_path = doc_row.storage_path
                csv_name = doc_row.original_filename

        if not csv_path and request.preloaded_documents:
            csv_docs = [
                d for d in request.preloaded_documents if d.file_type.lower() == "csv"
            ]
            for d in csv_docs:
                if (
                    identifier.lower() == "latest"
                    or d.id == identifier
                    or identifier.lower() in d.original_filename.lower()
                ):
                    csv_path = d.storage_path
                    csv_name = d.original_filename
                    break

        if not csv_path and Path(identifier).exists() and identifier.endswith(".csv"):
            csv_path = identifier
            csv_name = Path(identifier).name

        if not csv_path or not Path(csv_path).exists():
            raise FileNotFoundError(
                f"CSV dataset '{identifier}' not found in workspace."
            )

        df = pd.read_csv(csv_path)
        row_count, col_count = df.shape
        missing_by_col = {col: int(df[col].isna().sum()) for col in df.columns}
        dtypes_by_col = {col: str(df[col].dtype) for col in df.columns}

        numeric_cols = df.select_dtypes(include=["number"]).columns.tolist()
        numeric_summary: Dict[str, Dict[str, float]] = {}
        for col in numeric_cols[:10]:
            series = df[col].dropna()
            if len(series) > 0:
                numeric_summary[col] = {
                    "mean": round(float(series.mean()), 4),
                    "min": round(float(series.min()), 4),
                    "max": round(float(series.max()), 4),
                    "sum": round(float(series.sum()), 4),
                }

        sample_rows = df.head(3).fillna("").to_dict(orient="records")
        return {
            "filename": csv_name,
            "row_count": int(row_count),
            "column_count": int(col_count),
            "columns": list(df.columns),
            "dtypes": dtypes_by_col,
            "missing_values": missing_by_col,
            "numeric_summary": numeric_summary,
            "sample_rows": sample_rows,
            "question_context": question or None,
        }

    async def _tool_create_task(
        self,
        args: Dict[str, Any],
        state: AgentGraphState,
        db: Optional[Session],
    ) -> Dict[str, Any]:
        title = str(args.get("title", "")).strip()
        if not title:
            raise ValueError("create_task requires a non-empty 'title'.")
        description = str(args.get("description", "")).strip()
        priority = str(args.get("priority", "medium")).lower()
        if priority not in ("low", "medium", "high"):
            priority = "medium"

        task_id = str(uuid.uuid4())
        now_iso = datetime.now(timezone.utc).isoformat()

        if db is not None:
            new_task = Task(
                id=task_id,
                workspace_id=state["workspace_id"],
                user_id=state["user_id"],
                title=title,
                description=description,
                status="todo",
                priority=priority,
                created_by_agent=True,
            )
            db.add(new_task)
            db.commit()

        task_record = {
            "id": task_id,
            "workspace_id": state["workspace_id"],
            "user_id": state["user_id"],
            "title": title,
            "description": description,
            "status": "todo",
            "priority": priority,
            "created_by_agent": True,
            "created_at": now_iso,
        }
        state["created_tasks"].append(task_record)
        return {"created": True, "task": task_record}

    async def _tool_list_tasks(
        self,
        args: Dict[str, Any],
        request: AgentExecuteRequest,
        state: AgentGraphState,
        db: Optional[Session],
    ) -> Dict[str, Any]:
        status_filter = args.get("status")
        tasks_list: List[Dict[str, Any]] = []
        seen_ids = set()

        if db is not None:
            q = db.query(Task).filter(
                Task.user_id == request.user_id,
                Task.workspace_id == request.workspace_id,
            )
            if status_filter:
                q = q.filter(Task.status == status_filter)
            for row in q.order_by(Task.created_at.desc()).limit(50).all():
                tid = str(row.id)
                seen_ids.add(tid)
                tasks_list.append(
                    {
                        "id": tid,
                        "title": row.title,
                        "description": row.description or "",
                        "status": row.status,
                        "priority": row.priority,
                        "created_by_agent": bool(row.created_by_agent),
                    }
                )

        if request.preloaded_tasks:
            for pt in request.preloaded_tasks:
                if pt.id in seen_ids:
                    continue
                if status_filter and pt.status != status_filter:
                    continue
                seen_ids.add(pt.id)
                tasks_list.append(pt.model_dump())

        for ct in state["created_tasks"]:
            if ct["id"] in seen_ids:
                continue
            if status_filter and ct["status"] != status_filter:
                continue
            seen_ids.add(ct["id"])
            tasks_list.append(ct)

        return {
            "count": len(tasks_list),
            "status_filter": status_filter or "all",
            "tasks": tasks_list,
        }

    async def _tool_generate_report(
        self, args: Dict[str, Any]
    ) -> Dict[str, Any]:
        title = str(args.get("title", "Workspace Intelligence Report")).strip()
        summary = str(args.get("executive_summary", "")).strip()
        findings = [str(f) for f in (args.get("key_findings") or [])]
        recommendations = [str(r) for r in (args.get("recommendations") or [])]
        generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

        findings_md = "\n".join(f"- {item}" for item in findings) or "- None recorded"
        recs_md = (
            "\n".join(f"{idx}. {item}" for idx, item in enumerate(recommendations, 1))
            or "1. None recorded"
        )

        markdown_report = (
            f"# {title}\n"
            f"_Generated by Nexus AI Agent on {generated_at}_\n\n"
            f"## Executive Summary\n{summary}\n\n"
            f"## Key Findings\n{findings_md}\n\n"
            f"## Actionable Recommendations\n{recs_md}\n"
        )

        return {
            "title": title,
            "generated_at": generated_at,
            "findings_count": len(findings),
            "recommendations_count": len(recommendations),
            "markdown": markdown_report,
        }

    async def _dispatch_tool(
        self,
        tool_name: str,
        tool_args: Dict[str, Any],
        request: AgentExecuteRequest,
        state: AgentGraphState,
        db: Optional[Session],
    ) -> Any:
        """Executes a tool with retry support for transient errors."""
        last_exc: Optional[Exception] = None
        for attempt in range(2):
            try:
                if tool_name == "get_current_datetime":
                    return await self._tool_get_current_datetime(tool_args)
                if tool_name == "search_knowledge_base":
                    return await self._tool_search_knowledge_base(tool_args, request, db)
                if tool_name == "summarize_document":
                    return await self._tool_summarize_document(tool_args, request, db)
                if tool_name == "analyze_csv":
                    return await self._tool_analyze_csv(tool_args, request, db)
                if tool_name == "create_task":
                    return await self._tool_create_task(tool_args, state, db)
                if tool_name == "list_tasks":
                    return await self._tool_list_tasks(tool_args, request, state, db)
                if tool_name == "generate_report":
                    return await self._tool_generate_report(tool_args)
                raise ValueError(f"Unknown agent tool requested: '{tool_name}'")
            except (FileNotFoundError, ValueError) as non_retryable:
                raise non_retryable
            except Exception as exc:
                last_exc = exc
                if attempt == 0:
                    continue
                raise last_exc

    # ------------------------------------------------------------------
    # LangGraph StateGraph Construction & Execution
    # ------------------------------------------------------------------
    def _build_compiled_graph(
        self, request: AgentExecuteRequest, db: Optional[Session]
    ):
        """Constructs and compiles the stateful LangGraph agent workflow."""

        async def agent_node(state: AgentGraphState) -> Dict[str, Any]:
            step_start = time.perf_counter()
            iteration = state["iteration_count"] + 1
            model_name = state["model"]

            client = chat_service.get_client()
            response = await client.chat.completions.create(
                model=model_name,
                messages=state["messages"],  # type: ignore[arg-type]
                tools=OPENAI_TOOLS_SPEC,  # type: ignore[arg-type]
                tool_choice="auto" if iteration <= state["max_iterations"] else "none",
                temperature=0.1,
            )

            latency_ms = int((time.perf_counter() - step_start) * 1000)
            choice_msg = response.choices[0].message
            content = (choice_msg.content or "").strip()
            raw_tool_calls = getattr(choice_msg, "tool_calls", None) or []

            usage_obj = response.usage
            p_tok = (
                usage_obj.prompt_tokens
                if usage_obj
                else estimate_tokens(str(state["messages"]), model_name)
            )
            c_tok = (
                usage_obj.completion_tokens
                if usage_obj
                else estimate_tokens(content, model_name)
            )
            t_tok = usage_obj.total_tokens if usage_obj else (p_tok + c_tok)

            updated_usage = {
                "prompt_tokens": state["token_usage"]["prompt_tokens"] + p_tok,
                "completion_tokens": state["token_usage"]["completion_tokens"] + c_tok,
                "total_tokens": state["token_usage"]["total_tokens"] + t_tok,
            }

            serialized_tool_calls: List[Dict[str, Any]] = []
            for tc in raw_tool_calls:
                serialized_tool_calls.append(
                    {
                        "id": tc.id,
                        "type": "function",
                        "function": {
                            "name": tc.function.name,
                            "arguments": tc.function.arguments,
                        },
                    }
                )

            assistant_msg: Dict[str, Any] = {
                "role": "assistant",
                "content": content or "",
            }
            if serialized_tool_calls:
                assistant_msg["tool_calls"] = serialized_tool_calls

            new_messages = list(state["messages"]) + [assistant_msg]
            new_steps = list(state["steps"])

            if serialized_tool_calls:
                requested_names = [
                    tc["function"]["name"] for tc in serialized_tool_calls
                ]
                new_steps.append(
                    {
                        "step_number": len(new_steps) + 1,
                        "node": "agent",
                        "action": f"Selected tool(s): {', '.join(requested_names)}",
                        "tool_name": requested_names[0],
                        "tool_input": None,
                        "tool_output": None,
                        "status": "success",
                        "latency_ms": latency_ms,
                    }
                )
            else:
                new_steps.append(
                    {
                        "step_number": len(new_steps) + 1,
                        "node": "agent",
                        "action": "Synthesized final response",
                        "tool_name": None,
                        "tool_input": None,
                        "tool_output": content[:300],
                        "status": "success",
                        "latency_ms": latency_ms,
                    }
                )

            return {
                "messages": new_messages,
                "iteration_count": iteration,
                "pending_tool_calls": serialized_tool_calls,
                "steps": new_steps,
                "token_usage": updated_usage,
                "final_output": content if not serialized_tool_calls else state["final_output"],
                "status": "completed" if not serialized_tool_calls else state["status"],
            }

        async def approval_gate_node(state: AgentGraphState) -> Dict[str, Any]:
            pending = state["pending_tool_calls"]
            first_call = pending[0] if pending else {}
            fn_name = first_call.get("function", {}).get("name", "unknown")
            try:
                fn_args = json.loads(first_call.get("function", {}).get("arguments", "{}"))
            except Exception:
                fn_args = {}

            approval_info = {
                "tool_name": fn_name,
                "tool_input": fn_args,
                "reason": f"Tool '{fn_name}' modifies workspace state and requires human approval.",
            }
            new_steps = list(state["steps"]) + [
                {
                    "step_number": len(state["steps"]) + 1,
                    "node": "approval_gate",
                    "action": f"Paused for human-in-the-loop approval before executing '{fn_name}'",
                    "tool_name": fn_name,
                    "tool_input": fn_args,
                    "tool_output": None,
                    "status": "awaiting_approval",
                    "latency_ms": 0,
                }
            ]
            return {
                "status": "awaiting_approval",
                "pending_approval": approval_info,
                "final_output": (
                    f"Action paused for approval: The agent requested to run `{fn_name}` "
                    f"with arguments `{json.dumps(fn_args)}`. Approve to continue."
                ),
                "steps": new_steps,
            }

        async def tool_node(state: AgentGraphState) -> Dict[str, Any]:
            new_messages = list(state["messages"])
            new_steps = list(state["steps"])
            new_tools_used = list(state["tools_used"])

            for tc in state["pending_tool_calls"]:
                tc_id = tc["id"]
                fn_name = tc["function"]["name"]
                raw_args = tc["function"].get("arguments") or "{}"
                step_start = time.perf_counter()

                try:
                    parsed_args = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
                except Exception:
                    parsed_args = {}

                try:
                    tool_result = await self._dispatch_tool(
                        fn_name, parsed_args, request, state, db
                    )
                    status_val: Literal["success", "error"] = "success"
                    serialized_output = json.dumps(tool_result, default=str)
                except Exception as tool_exc:
                    logger.warning("Agent tool '%s' handled error: %s", fn_name, tool_exc)
                    status_val = "error"
                    tool_result = {
                        "error": str(tool_exc),
                        "tool": fn_name,
                        "recoverable": True,
                    }
                    serialized_output = json.dumps(tool_result)

                latency_ms = int((time.perf_counter() - step_start) * 1000)

                if fn_name not in new_tools_used:
                    new_tools_used.append(fn_name)

                new_steps.append(
                    {
                        "step_number": len(new_steps) + 1,
                        "node": "tools",
                        "action": f"Executed tool '{fn_name}'",
                        "tool_name": fn_name,
                        "tool_input": parsed_args,
                        "tool_output": tool_result,
                        "status": status_val,
                        "latency_ms": latency_ms,
                    }
                )

                observability.record_span(
                    name=f"agent_tool_{fn_name}",
                    span_type="tool",
                    user_id=state["user_id"],
                    workspace_id=state["workspace_id"],
                    input_data=parsed_args,
                    output_data=tool_result,
                    latency_ms=latency_ms,
                    error=tool_result.get("error") if status_val == "error" else None,
                )

                new_messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": tc_id,
                        "name": fn_name,
                        "content": serialized_output,
                    }
                )

            return {
                "messages": new_messages,
                "steps": new_steps,
                "tools_used": new_tools_used,
                "pending_tool_calls": [],
            }

        def route_after_agent(
            state: AgentGraphState,
        ) -> Literal["approval_gate", "tools", "__end__"]:
            pending = state.get("pending_tool_calls") or []
            if not pending:
                return "__end__"
            if state["iteration_count"] > state["max_iterations"]:
                return "__end__"

            # Check human-in-the-loop approval requirement for mutating tools
            if state["require_human_approval"] and not state["approved_tool_calls"]:
                for tc in pending:
                    if tc.get("function", {}).get("name") in ("create_task",):
                        return "approval_gate"

            return "tools"

        workflow = StateGraph(AgentGraphState)
        workflow.add_node("agent", agent_node)
        workflow.add_node("approval_gate", approval_gate_node)
        workflow.add_node("tools", tool_node)

        workflow.add_edge(START, "agent")
        workflow.add_conditional_edges(
            "agent",
            route_after_agent,
            {
                "approval_gate": "approval_gate",
                "tools": "tools",
                "__end__": END,
            },
        )
        workflow.add_edge("tools", "agent")
        workflow.add_edge("approval_gate", END)

        return workflow.compile()

    async def execute_agent(
        self, request: AgentExecuteRequest, db: Optional[Session] = None
    ) -> AgentExecuteResponse:
        """Runs the compiled LangGraph agent, persists execution history, and logs Langfuse telemetry."""
        start_time = time.perf_counter()
        execution_id = request.execution_id or str(uuid.uuid4())
        model_name = settings.OPENAI_AGENT_MODEL
        max_iters = request.max_iterations or settings.AGENT_MAX_ITERATIONS

        initial_messages: List[Dict[str, Any]] = [
            {"role": "system", "content": AGENT_SYSTEM_PROMPT}
        ]
        for msg in request.conversation_history[-10:]:
            initial_messages.append({"role": msg.role, "content": msg.content})
        initial_messages.append({"role": "user", "content": request.goal})

        initial_state: AgentGraphState = {
            "messages": initial_messages,
            "user_id": request.user_id,
            "workspace_id": request.workspace_id,
            "goal": request.goal,
            "model": model_name,
            "iteration_count": 0,
            "max_iterations": max_iters,
            "steps": [],
            "tools_used": [],
            "created_tasks": [],
            "pending_tool_calls": [],
            "require_human_approval": request.require_human_approval,
            "approved_tool_calls": request.approved_tool_calls,
            "pending_approval": None,
            "status": "running",
            "final_output": "",
            "token_usage": {
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
            },
        }

        try:
            compiled_graph = self._build_compiled_graph(request, db)
            final_state: AgentGraphState = await compiled_graph.ainvoke(initial_state)

            total_latency_ms = int((time.perf_counter() - start_time) * 1000)
            final_status = final_state["status"]
            if final_status == "running":
                final_status = "completed"

            final_output = final_state["final_output"]
            if not final_output:
                final_output = "Agent completed execution within the configured iteration limit."

            trace_id = observability.record_generation(
                name="langgraph_agent_execution",
                model=model_name,
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                prompt_preview=request.goal,
                completion_preview=final_output,
                token_usage=final_state["token_usage"],
                latency_ms=total_latency_ms,
                metadata={
                    "execution_id": execution_id,
                    "tools_used": final_state["tools_used"],
                    "steps_count": len(final_state["steps"]),
                    "status": final_status,
                },
            )

            if db is not None and request.persist_in_db:
                exec_record = AgentExecution(
                    id=execution_id,
                    workspace_id=request.workspace_id,
                    user_id=request.user_id,
                    conversation_id=request.conversation_id,
                    goal=request.goal,
                    status=final_status,
                    steps=final_state["steps"],
                    tools_used=final_state["tools_used"],
                    final_output=final_output,
                    token_usage=final_state["token_usage"],
                    total_latency_ms=total_latency_ms,
                    trace_id=trace_id,
                    completed_at=datetime.now(timezone.utc),
                )
                db.merge(exec_record)
                db.commit()

            step_models = [AgentStepTrace(**s) for s in final_state["steps"]]

            return AgentExecuteResponse(
                execution_id=execution_id,
                goal=request.goal,
                status=final_status,  # type: ignore[arg-type]
                final_output=final_output,
                steps=step_models,
                tools_used=final_state["tools_used"],
                created_tasks=final_state["created_tasks"],
                pending_approval=final_state["pending_approval"],
                model=model_name,
                token_usage=final_state["token_usage"],
                total_latency_ms=total_latency_ms,
                trace_id=trace_id,
            )

        except Exception as exc:
            total_latency_ms = int((time.perf_counter() - start_time) * 1000)
            logger.error("LangGraph agent execution failed: %s", exc)
            observability.record_span(
                name="langgraph_agent_execution",
                span_type="agent",
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                input_data={"goal": request.goal},
                output_data={},
                latency_ms=total_latency_ms,
                error=str(exc),
            )
            raise


agent_service = AgentService()
