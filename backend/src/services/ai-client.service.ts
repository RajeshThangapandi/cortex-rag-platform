import { env } from "../config/env";
import { AppError } from "../middleware/error.middleware";

export interface AIChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AIChatRequestPayload {
  conversation_id: string;
  user_id: string;
  workspace_id: string;
  messages: AIChatMessage[];
  model?: string;
  temperature?: number;
}

export interface AIChatCompletionResponse {
  content: string;
  model: string;
  token_usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  latency_ms: number;
  trace_id: string;
}

export interface AIDocumentIngestRequest {
  document_id: string;
  user_id: string;
  workspace_id: string;
  file_path: string;
  original_filename: string;
  file_type: "pdf" | "docx" | "txt" | "md";
  doc_metadata?: Record<string, unknown>;
  persist_in_db?: boolean;
}

export interface AIChunkRecord {
  id: string;
  chunk_index: number;
  content: string;
  token_count: number;
  chunk_metadata: Record<string, unknown>;
  embedding: number[];
}

export interface AIDocumentIngestResponse {
  document_id: string;
  status: string;
  chunk_count: number;
  total_tokens: number;
  doc_metadata: Record<string, unknown>;
  chunks: AIChunkRecord[];
  latency_ms: number;
  trace_id: string;
}

export interface AIRAGQueryRequest {
  query: string;
  user_id: string;
  workspace_id: string;
  document_ids?: string[];
  file_types?: string[];
  top_k?: number;
  min_similarity?: number;
  candidate_chunks?: Array<{
    id: string;
    document_id: string;
    chunk_index: number;
    content: string;
    token_count: number;
    chunk_metadata: Record<string, unknown>;
    embedding: number[];
  }>;
}

export interface AISourceCitation {
  source_id: string;
  document_id: string;
  filename: string;
  chunk_index: number;
  page_number?: number | null;
  similarity_score: number;
  excerpt: string;
}

export interface AIRAGQueryResponse {
  answer: string;
  citations: AISourceCitation[];
  retrieved_chunk_count: number;
  has_sufficient_context: boolean;
  model: string;
  token_usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  latency_ms: number;
  trace_id: string;
}

export interface AIAgentExecuteRequest {
  execution_id?: string;
  user_id: string;
  workspace_id: string;
  goal: string;
  conversation_id?: string;
  conversation_history?: AIChatMessage[];
  max_iterations?: number;
  require_human_approval?: boolean;
  approved_tool_calls?: boolean;
  preloaded_tasks?: Array<{
    id: string;
    title: string;
    description?: string;
    status: string;
    priority: string;
    created_by_agent: boolean;
  }>;
  preloaded_documents?: Array<{
    id: string;
    original_filename: string;
    file_type: string;
    storage_path: string;
    status: string;
    chunk_count: number;
  }>;
  persist_in_db?: boolean;
}

export interface AIAgentStepTrace {
  step_number: number;
  node: "agent" | "tools" | "approval_gate";
  action: string;
  tool_name?: string | null;
  tool_input?: Record<string, unknown> | null;
  tool_output?: unknown;
  status: "success" | "error" | "awaiting_approval";
  latency_ms: number;
}

export interface AIAgentExecuteResponse {
  execution_id: string;
  goal: string;
  status: "completed" | "failed" | "awaiting_approval";
  final_output: string;
  steps: AIAgentStepTrace[];
  tools_used: string[];
  created_tasks: Array<{
    id: string;
    workspace_id: string;
    user_id: string;
    title: string;
    description: string;
    status: string;
    priority: string;
    created_by_agent: boolean;
    created_at: string;
  }>;
  pending_approval?: Record<string, unknown> | null;
  model: string;
  token_usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  total_latency_ms: number;
  trace_id: string;
}

export interface AIWorkflowExecuteRequest {
  execution_id?: string;
  user_id: string;
  workspace_id: string;
  workflow_name?: string;
  document_id?: string;
  file_path?: string;
  original_filename?: string;
  file_type?: string;
  raw_text?: string;
  auto_create_tasks?: boolean;
  persist_in_db?: boolean;
}

export interface AIWorkflowExecuteResponse {
  execution_id: string;
  workflow_name: string;
  document_id?: string | null;
  status: "completed" | "failed";
  current_step: string;
  step_results: Record<string, unknown>;
  structured_output: Record<string, unknown>;
  created_tasks: Array<{
    id: string;
    workspace_id: string;
    user_id: string;
    title: string;
    description: string;
    status: string;
    priority: string;
    created_by_agent: boolean;
    created_at: string;
  }>;
  retry_count: number;
  latency_ms: number;
  trace_id: string;
  error_message?: string | null;
}

export interface AICSVProfileRequest {
  document_id: string;
  user_id: string;
  workspace_id: string;
  file_path: string;
  original_filename: string;
}

export interface AICSVProfileResponse {
  document_id: string;
  filename: string;
  row_count: number;
  column_count: number;
  duplicate_rows: number;
  total_missing_cells: number;
  missing_percentage: number;
  memory_kb: number;
  columns: Array<Record<string, unknown>>;
  correlations: Array<Record<string, unknown>>;
  sample_rows: Array<Record<string, unknown>>;
  charts: Array<Record<string, unknown>>;
  key_insights: string[];
  latency_ms: number;
  trace_id: string;
}

export interface AICSVQueryRequest {
  document_id: string;
  user_id: string;
  workspace_id: string;
  file_path: string;
  original_filename: string;
  question: string;
}

export interface AICSVQueryResponse {
  document_id: string;
  filename: string;
  question: string;
  answer: string;
  supporting_statistics: Record<string, unknown>;
  chart?: Record<string, unknown> | null;
  model: string;
  token_usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  latency_ms: number;
  trace_id: string;
}

export interface AIEvaluationRunRequest {
  run_id?: string;
  user_id: string;
  workspace_id: string;
  suite_name?: string;
  use_llm_judge?: boolean;
  persist_in_db?: boolean;
}

export interface AIEvaluationRunResponse {
  run_id: string;
  suite_name: string;
  disclaimer: string;
  total_cases: number;
  passed_cases: number;
  failed_cases: number;
  pass_rate: number;
  average_score: number;
  metrics_summary: Record<string, number>;
  results: Array<Record<string, unknown>>;
  status: "completed" | "failed";
  latency_ms: number;
  trace_id: string;
  created_at: string;
}

class AIClientService {
  private readonly baseUrl: string;
  private readonly internalKey: string;

  constructor() {
    this.baseUrl = env.AI_SERVICE_URL.replace(/\/$/, "");
    this.internalKey = env.AI_SERVICE_INTERNAL_KEY;
  }

  private getHeaders(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "X-Internal-Key": this.internalKey,
    };
  }

  async checkHealth(): Promise<Record<string, unknown>> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, {
        method: "GET",
      });
      if (!response.ok) {
        return { status: "degraded", statusCode: response.status };
      }
      return (await response.json()) as Record<string, unknown>;
    } catch (err) {
      return {
        status: "unreachable",
        error: err instanceof Error ? err.message : "Unknown error",
      };
    }
  }

  async createChatCompletion(
    payload: AIChatRequestPayload
  ): Promise<AIChatCompletionResponse> {
    const response = await fetch(`${this.baseUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new AppError(
        (errBody as any).detail || "AI Service chat completion failed",
        response.status === 502 ? 502 : 500,
        "AI_SERVICE_ERROR"
      );
    }

    return (await response.json()) as AIChatCompletionResponse;
  }

  async openChatStream(payload: AIChatRequestPayload): Promise<Response> {
    const response = await fetch(`${this.baseUrl}/api/v1/chat/stream`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!response.ok || !response.body) {
      const errBody = await response.json().catch(() => ({}));
      throw new AppError(
        (errBody as any).detail || "Failed to initialize AI chat stream",
        response.status || 502,
        "AI_STREAM_ERROR"
      );
    }

    return response;
  }

  async ingestDocument(
    payload: AIDocumentIngestRequest
  ): Promise<AIDocumentIngestResponse> {
    const response = await fetch(`${this.baseUrl}/api/v1/rag/ingest`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new AppError(
        (errBody as any).detail || "AI Service document ingestion failed",
        response.status === 400 ? 400 : 502,
        "AI_INGEST_ERROR"
      );
    }

    return (await response.json()) as AIDocumentIngestResponse;
  }

  async queryKnowledgeBase(
    payload: AIRAGQueryRequest
  ): Promise<AIRAGQueryResponse> {
    const response = await fetch(`${this.baseUrl}/api/v1/rag/query`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new AppError(
        (errBody as any).detail || "AI Service RAG query failed",
        response.status === 400 ? 400 : 502,
        "AI_RAG_ERROR"
      );
    }

    return (await response.json()) as AIRAGQueryResponse;
  }

  async listAgentTools(): Promise<Array<Record<string, unknown>>> {
    const response = await fetch(`${this.baseUrl}/api/v1/agents/tools`, {
      method: "GET",
      headers: this.getHeaders(),
    });
    if (!response.ok) {
      return [];
    }
    const data = (await response.json()) as {
      tools?: Array<Record<string, unknown>>;
    };
    return data.tools || [];
  }

  async executeAgent(
    payload: AIAgentExecuteRequest
  ): Promise<AIAgentExecuteResponse> {
    const response = await fetch(`${this.baseUrl}/api/v1/agents/execute`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new AppError(
        (errBody as any).detail || "AI Service agent execution failed",
        response.status === 400 ? 400 : 502,
        "AI_AGENT_ERROR"
      );
    }

    return (await response.json()) as AIAgentExecuteResponse;
  }

  async executeWorkflow(
    payload: AIWorkflowExecuteRequest
  ): Promise<AIWorkflowExecuteResponse> {
    const response = await fetch(`${this.baseUrl}/api/v1/workflows/execute`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new AppError(
        (errBody as any).detail || "AI Service workflow execution failed",
        response.status === 400 ? 400 : 502,
        "AI_WORKFLOW_ERROR"
      );
    }

    return (await response.json()) as AIWorkflowExecuteResponse;
  }

  async profileCSV(payload: AICSVProfileRequest): Promise<AICSVProfileResponse> {
    const response = await fetch(`${this.baseUrl}/api/v1/csv/profile`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new AppError(
        (errBody as any).detail || "AI Service CSV profiling failed",
        response.status === 400 ? 400 : 502,
        "AI_CSV_PROFILE_ERROR"
      );
    }

    return (await response.json()) as AICSVProfileResponse;
  }

  async queryCSV(payload: AICSVQueryRequest): Promise<AICSVQueryResponse> {
    const response = await fetch(`${this.baseUrl}/api/v1/csv/query`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new AppError(
        (errBody as any).detail || "AI Service CSV query failed",
        response.status === 400 ? 400 : 502,
        "AI_CSV_QUERY_ERROR"
      );
    }

    return (await response.json()) as AICSVQueryResponse;
  }

  async getEvaluationDataset(): Promise<Record<string, unknown>> {
    const response = await fetch(`${this.baseUrl}/api/v1/evaluations/dataset`, {
      method: "GET",
      headers: this.getHeaders(),
    });
    if (!response.ok) {
      return { total_cases: 0, dataset: [] };
    }
    return (await response.json()) as Record<string, unknown>;
  }

  async runEvaluationSuite(
    payload: AIEvaluationRunRequest
  ): Promise<AIEvaluationRunResponse> {
    const response = await fetch(`${this.baseUrl}/api/v1/evaluations/run`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new AppError(
        (errBody as any).detail || "AI Service evaluation suite failed",
        response.status === 400 ? 400 : 502,
        "AI_EVALUATION_ERROR"
      );
    }

    return (await response.json()) as AIEvaluationRunResponse;
  }

  async getObservabilityTelemetry(
    workspaceId: string
  ): Promise<Record<string, unknown>> {
    try {
      const response = await fetch(
        `${this.baseUrl}/api/v1/observability/telemetry?workspace_id=${encodeURIComponent(
          workspaceId
        )}`,
        {
          method: "GET",
          headers: this.getHeaders(),
        }
      );
      if (!response.ok) {
        return { total_traces: 0, recent_traces: [] };
      }
      return (await response.json()) as Record<string, unknown>;
    } catch (_err) {
      return { total_traces: 0, recent_traces: [] };
    }
  }
}

export const aiClient = new AIClientService();
