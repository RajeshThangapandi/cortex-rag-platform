from typing import Optional
from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from openai import OpenAIError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.observability import observability
from app.schemas.agent import AgentExecuteRequest, AgentExecuteResponse
from app.schemas.chat import ChatCompletionRequest, ChatCompletionResponse
from app.schemas.csv_analyst import (
    CSVProfileRequest,
    CSVProfileResponse,
    CSVQueryRequest,
    CSVQueryResponse,
)
from app.schemas.evaluation import EvaluationRunRequest, EvaluationRunResponse
from app.schemas.rag import (
    DocumentIngestRequest,
    DocumentIngestResponse,
    RAGQueryRequest,
    RAGQueryResponse,
)
from app.schemas.workflow import WorkflowExecuteRequest, WorkflowExecuteResponse
from app.services.agent_service import agent_service
from app.services.chat_service import chat_service
from app.services.csv_service import csv_service
from app.services.eval_service import EVALUATION_DISCLAIMER, eval_service
from app.services.ingestion_service import ingestion_service
from app.services.rag_service import rag_service
from app.services.workflow_service import workflow_service

router = APIRouter(prefix="/api/v1")


def verify_internal_key(
    x_internal_key: Optional[str] = Header(default=None, alias="X-Internal-Key")
) -> None:
    """Ensures requests originate from the Node.js API Gateway."""
    if x_internal_key != settings.AI_SERVICE_INTERNAL_KEY:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-Internal-Key header.",
        )


@router.post(
    "/chat/completions",
    response_model=ChatCompletionResponse,
    dependencies=[Depends(verify_internal_key)],
)
async def create_chat_completion(
    payload: ChatCompletionRequest,
) -> ChatCompletionResponse:
    """Executes a non-streaming OpenAI chat completion."""
    try:
        return await chat_service.generate_chat_completion(payload)
    except OpenAIError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"OpenAI API error: {str(exc)}",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Chat completion failed: {str(exc)}",
        ) from exc


@router.post(
    "/chat/stream",
    dependencies=[Depends(verify_internal_key)],
)
async def stream_chat_completion(
    payload: ChatCompletionRequest,
) -> StreamingResponse:
    """Streams real-time SSE chunks from OpenAI Python SDK."""
    return StreamingResponse(
        chat_service.stream_chat_completion(payload),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post(
    "/rag/ingest",
    response_model=DocumentIngestResponse,
    dependencies=[Depends(verify_internal_key)],
)
async def ingest_document_endpoint(
    payload: DocumentIngestRequest,
    db: Session = Depends(get_db),
) -> DocumentIngestResponse:
    """Extracts text, splits into chunks, generates OpenAI embeddings, and stores vectors in pgvector."""
    try:
        session_arg = db if payload.persist_in_db else None
        return await ingestion_service.ingest_document(payload, db=session_arg)
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except OpenAIError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"OpenAI Embedding error: {str(exc)}",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Document ingestion failed: {str(exc)}",
        ) from exc


@router.post(
    "/rag/query",
    response_model=RAGQueryResponse,
    dependencies=[Depends(verify_internal_key)],
)
async def query_knowledge_base_endpoint(
    payload: RAGQueryRequest,
    db: Session = Depends(get_db),
) -> RAGQueryResponse:
    """Retrieves relevant chunks via pgvector similarity search and generates a grounded answer with citations."""
    try:
        session_arg = None if payload.candidate_chunks is not None else db
        return await rag_service.answer_query(payload, db=session_arg)
    except OpenAIError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"OpenAI RAG error: {str(exc)}",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"RAG query failed: {str(exc)}",
        ) from exc


@router.get(
    "/agents/tools",
    dependencies=[Depends(verify_internal_key)],
)
async def list_agent_tools_endpoint():
    """Returns metadata for the 7 available LangGraph agent tools."""
    return {"tools": agent_service.get_available_tools_metadata()}


@router.post(
    "/agents/execute",
    response_model=AgentExecuteResponse,
    dependencies=[Depends(verify_internal_key)],
)
async def execute_agent_endpoint(
    payload: AgentExecuteRequest,
    db: Session = Depends(get_db),
) -> AgentExecuteResponse:
    """Executes the stateful LangGraph agent with tool calling, conditional routing, and trace persistence."""
    try:
        session_arg = db if payload.persist_in_db else None
        return await agent_service.execute_agent(payload, db=session_arg)
    except OpenAIError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"OpenAI Agent error: {str(exc)}",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Agent execution failed: {str(exc)}",
        ) from exc


@router.post(
    "/workflows/execute",
    response_model=WorkflowExecuteResponse,
    dependencies=[Depends(verify_internal_key)],
)
async def execute_workflow_endpoint(
    payload: WorkflowExecuteRequest,
    db: Session = Depends(get_db),
) -> WorkflowExecuteResponse:
    """Executes the multi-step LangGraph document intelligence workflow."""
    try:
        session_arg = db if payload.persist_in_db else None
        return await workflow_service.execute_workflow(payload, db=session_arg)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Workflow execution failed: {str(exc)}",
        ) from exc


@router.post(
    "/csv/profile",
    response_model=CSVProfileResponse,
    dependencies=[Depends(verify_internal_key)],
)
async def profile_csv_endpoint(
    payload: CSVProfileRequest,
) -> CSVProfileResponse:
    """Profiles a CSV file using safe Pandas operations and returns Recharts specifications."""
    try:
        return await csv_service.profile_csv(payload)
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"CSV profiling failed: {str(exc)}",
        ) from exc


@router.post(
    "/csv/query",
    response_model=CSVQueryResponse,
    dependencies=[Depends(verify_internal_key)],
)
async def query_csv_endpoint(
    payload: CSVQueryRequest,
) -> CSVQueryResponse:
    """Answers a natural-language question about a CSV dataset using safe Pandas statistics."""
    try:
        return await csv_service.query_csv(payload)
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"CSV query failed: {str(exc)}",
        ) from exc


@router.get(
    "/evaluations/dataset",
    dependencies=[Depends(verify_internal_key)],
)
async def get_evaluation_dataset_endpoint():
    """Returns the 12-question AI evaluation dataset and engineering disclaimer."""
    return {
        "disclaimer": EVALUATION_DISCLAIMER,
        "total_cases": 12,
        "dataset": eval_service.get_dataset(),
    }


@router.post(
    "/evaluations/run",
    response_model=EvaluationRunResponse,
    dependencies=[Depends(verify_internal_key)],
)
async def run_evaluation_suite_endpoint(
    payload: EvaluationRunRequest,
    db: Session = Depends(get_db),
) -> EvaluationRunResponse:
    """Executes the 12-case evaluation benchmark suite and persists the scorecard."""
    try:
        session_arg = db if payload.persist_in_db else None
        return await eval_service.run_evaluation_suite(payload, db=session_arg)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Evaluation suite failed: {str(exc)}",
        ) from exc


@router.get(
    "/observability/telemetry",
    dependencies=[Depends(verify_internal_key)],
)
async def get_observability_telemetry(
    workspace_id: Optional[str] = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
):
    """Returns Langfuse observability status and recent sanitized traces."""
    return observability.get_workspace_telemetry(workspace_id=workspace_id, limit=limit)
