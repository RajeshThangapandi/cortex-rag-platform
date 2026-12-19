# Nexus AI — Intelligent Workspace & AI Agent Platform

Nexus AI is a full-stack, multi-service AI productivity and engineering workspace platform built with **Next.js (App Router)**, **Node.js + Express**, **Python + FastAPI**, **OpenAI SDK**, **LangChain**, **LangGraph**, **PostgreSQL + pgvector**, **Pandas**, **Recharts**, and **Langfuse**.

It enables teams to chat with streaming LLMs, ingest and search documents via a real PostgreSQL `pgvector` Retrieval-Augmented Generation (RAG) pipeline, execute stateful multi-tool LangGraph agents with human-in-the-loop approval gates, automate 4-step document intelligence workflows, analyze CSV datasets safely with Pandas and Recharts, and monitor/evaluate AI quality and traces.

---

## 1. System Architecture

Nexus AI separates application gateway/CRUD responsibilities from heavy AI orchestration and data science workloads:

```mermaid
flowchart LR
    subgraph Frontend["Next.js 15 Frontend (Port 3000)"]
        UI["SaaS Dashboard UI\n(React, Tailwind, Recharts,\nTanStack Query, Zustand)"]
    end

    subgraph Gateway["Node.js + Express API Gateway (Port 4000)"]
        Auth["JWT Auth & RBAC\nWorkspace Ownership"]
        Upload["Multer File Validation\n& Storage Service"]
        CRUD["Conversations, Documents,\nTasks & Metadata APIs"]
        SSEProxy["SSE Streaming Proxy"]
    end

    subgraph AIBackend["Python FastAPI AI Service (Port 8000)"]
        ChatSvc["Direct OpenAI SDK\nStreaming Chat Service"]
        RAGSvc["LangChain Ingestion &\npgvector RAG Service"]
        AgentSvc["LangGraph Stateful Agent\n(7 Real Tools + HITL)"]
        WorkflowSvc["LangGraph 4-Step\nDocument Workflow"]
        CSVSvc["Safe Pandas CSV Profiler\n& Natural Language Q&A"]
        EvalSvc["12-Case AI Evaluation\n& Langfuse Scrubber"]
    end

    subgraph DataLayer["Persistence & Observability"]
        PG[("PostgreSQL 16 + pgvector\n(10 Normalized Tables)")]
        Redis[("Redis 7\n(Cache / Coordination)")]
        Langfuse["Langfuse Cloud / Local\nTrace Sink"]
    end

    UI -->|REST + SSE + Multipart| Auth
    Auth --> CRUD
    Auth --> Upload
    Auth --> SSEProxy
    CRUD -->|X-Internal-Key| AIBackend
    SSEProxy -->|SSE Stream| ChatSvc
    CRUD --> PG
    AIBackend --> PG
    AIBackend --> Redis
    EvalSvc --> Langfuse
```

### Why This Split Architecture?
1. **Node.js + Express (`backend/`)** handles JWT authentication, Zod request validation, workspace ownership isolation, multipart file upload sanitization, and fast CRUD APIs.
2. **Python + FastAPI (`ai-service/`)** owns the AI engineering stack: direct `AsyncOpenAI` token streaming, LangChain document loaders & chunkers, `pgvector` similarity search, LangGraph state machines, Pandas data profiling, and Langfuse observability.
3. **Single Primary Database (`PostgreSQL + pgvector`)**: Both relational entities and 1536-dimensional OpenAI vector embeddings reside in a single ACID-compliant PostgreSQL instance with HNSW vector indexing—eliminating external vector DB sync drift.

---

## 2. Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend (`frontend/`)** | Next.js 15 (App Router), React 18, TypeScript, Tailwind CSS, Recharts, TanStack Query v5, Zustand, `react-markdown`, `remark-gfm`, `lucide-react` |
| **Main API (`backend/`)** | Node.js, Express.js, TypeScript, PostgreSQL (`pg`), JWT (`jsonwebtoken`, `bcryptjs`), Zod, Multer, Pino, Vitest + Supertest |
| **AI Service (`ai-service/`)** | Python 3.12+, FastAPI, OpenAI Python SDK (`openai`), LangChain (`langchain-core`, `langchain-community`, `langchain-openai`, `langchain-text-splitters`), LangGraph (`langgraph`), SQLAlchemy 2.0, `pgvector`, Pandas, NumPy, `pypdf`, `python-docx`, Langfuse, Pytest |
| **Database & Infra** | PostgreSQL 16 (`pgvector/pgvector:pg16`), Redis 7, Docker & Docker Compose |

---

## 3. Core Features (8 Modules)

1. **Module 1 — Authentication & Workspaces**: User registration, login, bcrypt password hashing, JWT bearer sessions, user profile updates, and strict multi-workspace tenant isolation.
2. **Module 2 — AI Chat Assistant**: ChatGPT-style interface using the **OpenAI SDK directly** with real-time Server-Sent Events (SSE) token streaming, Markdown & code block rendering, temperature tuning, and persisted message history.
3. **Module 3 — Document Knowledge Base (RAG)**: Upload PDF, DOCX, TXT, and Markdown files. Extracts text via LangChain loaders, splits into overlapping token-aware chunks, generates OpenAI embeddings (`text-embedding-3-small`), stores vectors in PostgreSQL `pgvector`, and answers questions with grounded `[S1]` citations and an insufficient-context refusal guardrail.
4. **Module 4 — AI Agent Platform (LangGraph)**: Stateful `StateGraph` agent with 7 tools (`search_knowledge_base`, `summarize_document`, `analyze_csv`, `create_task`, `list_tasks`, `generate_report`, `get_current_datetime`), conditional routing, error recovery, human-in-the-loop approval before state-mutating tools, and persisted step traces.
5. **Module 5 — Workflow Automation**: Automated 4-stage LangGraph document pipeline (`extract_text` → `summarize_content` → `classify_document` → `generate_structured_output`) with Pydantic schema validation and retry logic.
6. **Module 6 — CSV AI Analyst**: Safe Pandas dataset profiling (row/column counts, missing values, min/max/mean/median, top categories), interactive **Recharts** visualizations (`BarChart`, `LineChart`, `PieChart`), and natural-language Q&A without `eval()` or arbitrary code execution.
7. **Module 7 — AI Evaluation**: 12-question evaluation suite testing retrieval relevance, factual coverage, refusal accuracy, and structured output validation, with optional LLM-as-a-Judge scoring and an explicit engineering scope disclaimer.
8. **Module 8 — Langfuse Observability**: Captures LLM model, latency, token usage, tool traces, and errors across modules while automatically scrubbing API keys (`sk-...`), Bearer tokens, and secrets before trace export.

---

## 4. Project Structure

```text
nexus_ai/
├── docker-compose.yml               # Orchestrates postgres (pgvector), redis, ai-service, backend, frontend
├── .env.example                     # Documented environment variables template
├── infra/
│   └── postgres/
│       └── init.sql                 # Normalized 10-table PostgreSQL + pgvector schema & HNSW index
├── ai-service/                      # Python + FastAPI AI Backend (Port 8000)
│   ├── Dockerfile
│   ├── requirements.txt
│   ├── app/
│   │   ├── main.py                  # FastAPI app entrypoint
│   │   ├── api/routes.py            # Internal AI endpoints (/chat/stream, /rag/*, /agents/*, /workflows/*, /csv/*, /evaluations/*)
│   │   ├── core/                    # Config, SQLAlchemy models, pgvector types, Langfuse observability scrubber
│   │   ├── schemas/                 # Strict Pydantic v2 request/response contracts
│   │   └── services/                # Chat, Ingestion, RAG, LangGraph Agent, LangGraph Workflow, CSV, Evaluation services
│   └── tests/                       # 15 Pytest unit & integration tests (all 5 phases)
├── backend/                         # Node.js + Express Main API Gateway (Port 4000)
│   ├── Dockerfile
│   ├── package.json
│   ├── src/
│   │   ├── app.ts & server.ts
│   │   ├── config/                  # Env validation (Zod), PostgreSQL pool, Pino logger
│   │   ├── middleware/              # JWT auth guard, Multer upload filter, global error handler
│   │   ├── services/                # AI Service HTTP/SSE client & storage abstraction
│   │   └── modules/                 # auth, workspaces, conversations, documents, tasks, agents, workflows, csv, evaluations
│   └── tests/                       # 17 Vitest + Supertest API integration tests
└── frontend/                        # Next.js 15 App Router SaaS Frontend (Port 3000)
    ├── Dockerfile
    ├── package.json
    ├── src/
    │   ├── app/
    │   │   ├── (auth)/              # /login and /register pages
    │   │   └── (dashboard)/         # Protected layout + /overview, /chat, /knowledge, /agents, /workflows, /csv-analyst, /evaluations, /settings
    │   ├── components/              # SidebarNav, MarkdownRenderer, QueryClient Providers
    │   ├── lib/                     # API client + SSE stream reader + formatting utilities
    │   └── store/                   # Zustand persistent auth & active workspace store
    └── tests/                       # Frontend unit tests
```

---

## 5. Environment Variables

Copy `.env.example` to `.env` in the project root before starting:

```bash
cp .env.example .env
```

| Variable | Description | Default / Example |
| :--- | :--- | :--- |
| `OPENAI_API_KEY` | **Required for live OpenAI calls.** Separate OpenAI API key (ChatGPT Plus subscriptions do not include API credits). | `sk-proj-...` |
| `OPENAI_CHAT_MODEL` | Primary chat & agent reasoning model | `gpt-4o-mini` |
| `OPENAI_EMBEDDING_MODEL` | OpenAI embedding model (1536 dims) | `text-embedding-3-small` |
| `DATABASE_URL` | PostgreSQL connection string for Node.js | `postgresql://nexus:nexus_password@localhost:5432/nexus_ai` |
| `SQLALCHEMY_DATABASE_URI` | SQLAlchemy PostgreSQL URI for Python | `postgresql+psycopg://nexus:nexus_password@localhost:5432/nexus_ai` |
| `JWT_SECRET` | Secret key for signing user JWTs (min 16 chars) | `change-me-in-production-super-secret-jwt-key` |
| `AI_SERVICE_INTERNAL_KEY` | Shared secret between Node.js and FastAPI (`X-Internal-Key`) | `nexus-internal-service-secret-key` |
| `LANGFUSE_PUBLIC_KEY` | Optional Langfuse public key | `pk-lf-...` |
| `LANGFUSE_SECRET_KEY` | Optional Langfuse secret key | `sk-lf-...` |
| `LANGFUSE_HOST` | Langfuse host URL | `https://cloud.langfuse.com` |

> **Resilient Offline Fallback:** If `OPENAI_API_KEY` is omitted during local testing or CI runs, the Python AI service automatically falls back to deterministic local embeddings and structured synthesis so every end-to-end flow and test suite remains verifiable offline.

---

## 6. Docker Compose Quickstart (Recommended)

Run the entire stack (PostgreSQL + `pgvector`, Redis, Python `ai-service`, Node.js `backend`, and Next.js `frontend`) with a single command:

```bash
cp .env.example .env
# Edit .env and add your OPENAI_API_KEY
docker compose up --build
```

Once running:
- **Frontend UI**: [http://localhost:3000](http://localhost:3000)
- **Node.js API Gateway**: [http://localhost:4000/api/v1/health](http://localhost:4000/api/v1/health)
- **Python FastAPI AI Docs**: [http://localhost:8000/docs](http://localhost:8000/docs)

---

## 7. Local Development & Running Tests

### 1. Database Setup
Start PostgreSQL 16 with `pgvector` and Redis:
```bash
docker compose up -d postgres redis
```
The schema (`infra/postgres/init.sql`) automatically initializes on first boot.

### 2. Python FastAPI AI Backend (`ai-service/`)
```bash
cd ai-service
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Run Pytest suite (15 tests across Phases 1–5)
pytest -v

# Start FastAPI dev server on port 8000
uvicorn app.main:app --reload --port 8000
```

### 3. Node.js + Express Main Backend (`backend/`)
```bash
cd backend
npm install

# Run Vitest + Supertest integration suite (17 tests)
npm test

# Start Express dev server on port 4000
npm run dev
```

### 4. Next.js Frontend (`frontend/`)
```bash
cd frontend
npm install

# Run frontend unit tests & production build check
npm test
npm run build

# Start Next.js dev server on port 3000
npm run dev
```

---

## 8. API Endpoints Reference

All client requests target the Node.js API Gateway (`http://localhost:4000/api/v1`):

### Auth & Workspaces
- `POST /api/v1/auth/register` — Register user & provision default workspace
- `POST /api/v1/auth/login` — Authenticate & receive JWT + workspaces list
- `GET /api/v1/auth/me` — Current user profile & workspaces
- `PATCH /api/v1/auth/profile` — Update user profile
- `GET /api/v1/workspaces` / `POST /api/v1/workspaces` — List or create workspaces
- `GET /api/v1/workspaces/:workspaceId/overview` — Aggregated dashboard KPIs, recent activity & telemetry

### AI Chat (Direct OpenAI SDK + SSE Streaming)
- `GET /api/v1/conversations?workspaceId=...` — List workspace conversations
- `POST /api/v1/conversations` — Create conversation
- `GET /api/v1/conversations/:id` — Get conversation & message history
- `POST /api/v1/conversations/:id/messages/stream` — Stream AI response via Server-Sent Events (`event: token`, `event: done`)
- `POST /api/v1/conversations/:id/messages` — Non-streaming chat completion

### Document Knowledge Base (RAG)
- `POST /api/v1/documents/upload` — Multipart upload (`.pdf`, `.docx`, `.txt`, `.md`) + chunking + embedding
- `GET /api/v1/documents?workspaceId=...` — List indexed documents
- `GET /api/v1/documents/:id` — Inspect document metadata & chunk previews
- `POST /api/v1/documents/query` — Semantic `pgvector` similarity search + grounded answer with `[S1]` citations

### LangGraph AI Agents & Workspace Tasks
- `GET /api/v1/agents/tools` — List the 7 registered agent tools
- `POST /api/v1/agents/execute` — Execute stateful LangGraph agent goal (supports `requireHumanApproval` & `approved`)
- `GET /api/v1/agents/executions?workspaceId=...` — Persisted agent execution logs & node traces
- `GET /api/v1/tasks`, `POST /api/v1/tasks`, `PATCH /api/v1/tasks/:id`, `DELETE /api/v1/tasks/:id` — Shared task board

### LangGraph Automated Workflows
- `POST /api/v1/workflows/execute` — Run 4-stage Document Intelligence Pipeline
- `GET /api/v1/workflows/executions?workspaceId=...` — List workflow runs & structured JSON outputs

### CSV AI Analyst
- `POST /api/v1/csv/upload` — Upload `.csv` dataset & run Pandas statistical profiler
- `GET /api/v1/csv/datasets?workspaceId=...` — List uploaded CSV datasets
- `GET /api/v1/csv/:documentId/profile` — Retrieve column stats, missing values & Recharts chart specs
- `POST /api/v1/csv/:documentId/query` — Ask natural-language questions over the CSV dataset

### AI Evaluation & Langfuse Observability
- `POST /api/v1/evaluations/run` — Execute 12-case RAG & structured output benchmark suite
- `GET /api/v1/evaluations/runs?workspaceId=...` — Historical evaluation scorecards
- `GET /api/v1/evaluations/telemetry?workspaceId=...` — Scrubbed Langfuse trace metrics

---

## 9. Deep-Dive: RAG, LangGraph Agents, Evaluation & Observability

### RAG Pipeline (`ai-service/app/services/ingestion_service.py` & `rag_service.py`)
1. **Loaders**: Uses LangChain `PyPDFLoader`, `Docx2txtLoader`, and `TextLoader` to extract page-preserving text.
2. **Splitting**: Uses `RecursiveCharacterTextSplitter` (`chunk_size=800`, `chunk_overlap=150`) with `tiktoken` token counting.
3. **Vector Storage**: Embeds chunks with `text-embedding-3-small` (1536 dims) and stores them in `document_chunks.embedding` indexed via `USING hnsw (embedding vector_cosine_ops)`.
4. **Grounded Generation**: Retrieves top-$k$ chunks scoped strictly to `workspace_id` (and optional `document_ids`). If similarity falls below the relevance threshold, the service refuses to fabricate an answer and informs the user that the context is insufficient.

### LangGraph Stateful Agent (`ai-service/app/services/agent_service.py`)
- Built with `langgraph.graph.StateGraph(AgentGraphState)`.
- **Nodes**: `agent_planner` → conditional edge (`route_after_planner`) → `approval_gate` / `tool_executor` → `final_synthesizer`.
- **Real Application Tools**: `create_task` and `list_tasks` read/write directly to the PostgreSQL `tasks` table; `search_knowledge_base` and `summarize_document` query the `pgvector` knowledge store; `analyze_csv` profiles real CSV files on disk.

### AI Evaluation & Langfuse Privacy (`ai-service/app/services/eval_service.py` & `observability.py`)
- Evaluates 12 curated test cases spanning RAG retrieval relevance, factual accuracy, out-of-scope refusal guardrails, and Pydantic schema compliance.
- Before recording any trace to Langfuse or the in-memory telemetry buffer, `scrub_sensitive_text()` redacts OpenAI keys (`sk-...`), Langfuse keys, JWT Bearer tokens, and secrets.

---

## 10. UI Tour / Screenshots Guide

- **`/overview`**: Command center showing KPI cards, Langfuse telemetry bar, and recent conversations, documents, and agent runs.
- **`/chat`**: Split-pane streaming chat with conversation switcher, temperature slider, syntax-highlighted Markdown, and token/latency badges.
- **`/knowledge`**: Drag-and-drop document upload, multi-document filter selection, and RAG Q&A with `[S1]` citation cards and similarity scores.
- **`/agents`**: Displays the 7 agent tools, interactive goal runner with Human-in-the-Loop approval toggle, step-by-step LangGraph node trace viewer, and live Workspace Task Board.
- **`/workflows`**: 4-stage pipeline visualizer, document/text selector, and structured JSON intelligence viewer (category, sentiment, confidence, action items, entities).
- **`/csv-analyst`**: Interactive Recharts Bar, Line, and Pie charts, column statistical schema table, and natural-language dataset Q&A.
- **`/evaluations`**: 12-case benchmark runner, pass/fail scorecard, engineering scope disclaimer, and live scrubbed trace stream.

---

## 11. Known Limitations & Future Production Improvements

1. **Object Storage**: Uses a clean local disk abstraction (`storage/uploads`) for the MVP; in AWS production, swap `storage.service.ts` to Amazon S3 with pre-signed URLs.
2. **Background Queueing**: Large PDF/CSV ingestions run synchronously during the HTTP request for simplicity; production deployments should offload ingestion to Celery/BullMQ backed by Redis.
3. **Hybrid Search & Reranking**: Adding BM25 lexical search (`tsvector`) combined with Reciprocal Rank Fusion (RRF) and a cross-encoder reranker (e.g., Cohere Rerank) will further improve retrieval precision on domain-specific jargon.
