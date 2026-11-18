from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class EvaluationDatasetItem(BaseModel):
    case_id: str
    category: Literal[
        "rag_factual",
        "hallucination_refusal",
        "structured_output",
        "agent_tool_selection",
    ]
    question: str
    reference_context: str
    expected_facts: List[str]
    expected_tool: Optional[str] = None
    should_refuse: bool = False


class EvaluationCaseResult(BaseModel):
    case_id: str
    category: str
    question: str
    expected_facts: List[str]
    actual_output: str
    retrieval_relevance_score: float = Field(ge=0.0, le=1.0)
    fact_correctness_score: float = Field(ge=0.0, le=1.0)
    schema_valid: bool = True
    overall_score: float = Field(ge=0.0, le=1.0)
    passed: bool
    judge_rationale: str
    latency_ms: int = 0


class EvaluationRunRequest(BaseModel):
    run_id: Optional[str] = None
    user_id: str
    workspace_id: str
    suite_name: str = Field(default="Nexus AI Core Benchmark (12 Cases)")
    use_llm_judge: bool = False
    persist_in_db: bool = True


class EvaluationRunResponse(BaseModel):
    run_id: str
    suite_name: str
    disclaimer: str
    total_cases: int
    passed_cases: int
    failed_cases: int
    pass_rate: float
    average_score: float
    metrics_summary: Dict[str, float]
    results: List[EvaluationCaseResult]
    status: Literal["completed", "failed"]
    latency_ms: int
    trace_id: str
    created_at: str
