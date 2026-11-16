from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class ChatMessageItem(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(..., min_length=1, max_length=32000)


class ChatCompletionRequest(BaseModel):
    conversation_id: Optional[str] = None
    user_id: str
    workspace_id: str
    messages: List[ChatMessageItem] = Field(..., min_length=1)
    model: Optional[str] = None
    temperature: float = Field(default=0.3, ge=0.0, le=1.5)
    system_prompt: Optional[str] = None


class TokenUsage(BaseModel):
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0


class ChatCompletionResponse(BaseModel):
    content: str
    model: str
    token_usage: TokenUsage
    latency_ms: int
    trace_id: str
