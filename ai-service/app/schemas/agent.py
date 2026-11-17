from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class AgentHistoryMessage(BaseModel):
    role: Literal["user", "assistant", "system"]
    content: str


class PreloadedTaskItem(BaseModel):
    id: str
    title: str
    description: Optional[str] = None
    status: str = "todo"
    priority: str = "medium"
    created_by_agent: bool = False


class PreloadedDocumentItem(BaseModel):
    id: str
    original_filename: str
    file_type: str
    storage_path: str
    status: str = "ready"
    chunk_count: int = 0


class AgentExecuteRequest(BaseModel):
    execution_id: Optional[str] = None
    user_id: str
    workspace_id: str
    goal: str = Field(..., min_length=2, max_length=8000)
    conversation_id: Optional[str] = None
    conversation_history: List[AgentHistoryMessage] = Field(default_factory=list)
    max_iterations: Optional[int] = Field(default=None, ge=1, le=10)
    require_human_approval: bool = False
    approved_tool_calls: bool = False
    preloaded_tasks: Optional[List[PreloadedTaskItem]] = None
    preloaded_documents: Optional[List[PreloadedDocumentItem]] = None
    persist_in_db: bool = True


class AgentStepTrace(BaseModel):
    step_number: int
    node: Literal["agent", "tools", "approval_gate"]
    action: str
    tool_name: Optional[str] = None
    tool_input: Optional[Dict[str, Any]] = None
    tool_output: Optional[Any] = None
    status: Literal["success", "error", "awaiting_approval"] = "success"
    latency_ms: int = 0


class AgentExecuteResponse(BaseModel):
    execution_id: str
    goal: str
    status: Literal["completed", "failed", "awaiting_approval"]
    final_output: str
    steps: List[AgentStepTrace]
    tools_used: List[str]
    created_tasks: List[Dict[str, Any]] = Field(default_factory=list)
    pending_approval: Optional[Dict[str, Any]] = None
    model: str
    token_usage: Dict[str, int]
    total_latency_ms: int
    trace_id: str
