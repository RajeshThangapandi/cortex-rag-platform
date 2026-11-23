import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import router as api_router
from app.core.config import settings
from app.core.database import init_db_extensions_and_tables

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db_extensions_and_tables()
    yield


app = FastAPI(
    title="Nexus AI — Python AI Service",
    description="OpenAI SDK, LangChain RAG, LangGraph Stateful Agents & Workflows, Pandas CSV, and Langfuse Observability",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health_check():
    return {
        "status": "ok",
        "service": "nexus-ai-python-service",
        "models": {
            "chat_model": settings.OPENAI_CHAT_MODEL,
            "agent_model": settings.OPENAI_AGENT_MODEL,
            "embedding_model": settings.OPENAI_EMBEDDING_MODEL,
            "embedding_dimensions": settings.OPENAI_EMBEDDING_DIMENSIONS,
        },
        "openai_configured": settings.is_openai_configured,
        "langfuse_enabled": settings.LANGFUSE_ENABLED,
        "langfuse_connected": settings.is_langfuse_configured,
    }


app.include_router(api_router)
