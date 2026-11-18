from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class ActionItemSchema(BaseModel):
    title: str = Field(..., description="Actionable task title extracted from the document")
    owner_role: str = Field(default="Team", description="Suggested owner or role")
    priority: Literal["low", "medium", "high"] = "medium"


class StructuredDocumentIntelligence(BaseModel):
    """Pydantic Structured Output schema for automated document workflow extraction."""

    title: str
    category: Literal[
        "technical_specification",
        "financial_report",
        "policy_compliance",
        "product_strategy",
        "research_notes",
        "operations",
        "general",
    ]
    urgency: Literal["low", "medium", "high"]
    sentiment: Literal["positive", "neutral", "cautious", "critical"] = "neutral"
    confidence_score: float = Field(default=0.9, ge=0.0, le=1.0)
    executive_summary: str
    key_highlights: List[str] = Field(default_factory=list)
    key_entities: List[str] = Field(default_factory=list)
    action_items: List[ActionItemSchema] = Field(default_factory=list)
    risks_or_gaps: List[str] = Field(default_factory=list)
    metadata_tags: List[str] = Field(default_factory=list)


class WorkflowStepRecord(BaseModel):
    step_name: str
    status: Literal["completed", "failed", "skipped"]
    attempts: int = 1
    latency_ms: int = 0
    output: Dict[str, Any] = Field(default_factory=dict)
    error: Optional[str] = None


class WorkflowExecuteRequest(BaseModel):
    execution_id: Optional[str] = None
    user_id: str
    workspace_id: str
    workflow_name: str = Field(default="Document Intelligence & Action Pipeline")
    document_id: Optional[str] = None
    file_path: Optional[str] = None
    original_filename: Optional[str] = None
    file_type: Optional[str] = None
    raw_text: Optional[str] = None
    auto_create_tasks: bool = True
    persist_in_db: bool = True


class WorkflowExecuteResponse(BaseModel):
    execution_id: str
    workflow_name: str
    document_id: Optional[str] = None
    status: Literal["completed", "failed"]
    current_step: str
    step_results: Dict[str, WorkflowStepRecord]
    structured_output: StructuredDocumentIntelligence
    created_tasks: List[Dict[str, Any]] = Field(default_factory=list)
    retry_count: int = 0
    latency_ms: int
    trace_id: str
    error_message: Optional[str] = None
