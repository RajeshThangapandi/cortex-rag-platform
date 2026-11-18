from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class NumericColumnStats(BaseModel):
    mean: float
    median: float
    std: float
    min: float
    max: float
    q25: float
    q75: float
    sum: float


class ColumnProfile(BaseModel):
    name: str
    dtype: str
    inferred_kind: Literal["numeric", "categorical", "datetime", "boolean"]
    non_null_count: int
    missing_count: int
    missing_pct: float
    unique_count: int
    sample_values: List[Any] = Field(default_factory=list)
    numeric_stats: Optional[NumericColumnStats] = None
    top_values: Optional[List[Dict[str, Any]]] = None


class RechartsChartSpec(BaseModel):
    chart_id: str
    title: str
    description: str
    chart_type: Literal["bar", "line", "pie", "area"]
    x_key: str
    y_keys: List[str]
    data: List[Dict[str, Any]]


class CSVProfileRequest(BaseModel):
    document_id: str
    user_id: str
    workspace_id: str
    file_path: str
    original_filename: str


class CSVProfileResponse(BaseModel):
    document_id: str
    filename: str
    row_count: int
    column_count: int
    duplicate_rows: int
    total_missing_cells: int
    missing_percentage: float
    memory_kb: float
    columns: List[ColumnProfile]
    correlations: List[Dict[str, Any]] = Field(default_factory=list)
    sample_rows: List[Dict[str, Any]]
    charts: List[RechartsChartSpec]
    key_insights: List[str]
    latency_ms: int
    trace_id: str


class CSVQueryRequest(BaseModel):
    document_id: str
    user_id: str
    workspace_id: str
    file_path: str
    original_filename: str
    question: str = Field(..., min_length=2, max_length=4000)


class CSVQueryResponse(BaseModel):
    document_id: str
    filename: str
    question: str
    answer: str
    supporting_statistics: Dict[str, Any]
    chart: Optional[RechartsChartSpec] = None
    model: str
    token_usage: Dict[str, int]
    latency_ms: int
    trace_id: str
