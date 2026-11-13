from pathlib import Path
from typing import Optional
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Centralized configuration for the Nexus AI Python Backend."""

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Server & Security
    AI_SERVICE_PORT: int = 8000
    AI_SERVICE_INTERNAL_KEY: str = "nexus_internal_service_key_dev"
    UPLOAD_DIR: str = str(Path(__file__).resolve().parents[3] / "storage" / "uploads")

    # Database
    DATABASE_URL: str = "postgresql://nexus:nexus_dev_password@localhost:5432/nexus_ai"
    SQLALCHEMY_DATABASE_URI: Optional[str] = None

    # OpenAI Configuration
    OPENAI_API_KEY: str = ""
    OPENAI_CHAT_MODEL: str = "gpt-4o-mini"
    OPENAI_AGENT_MODEL: str = "gpt-4o-mini"
    OPENAI_EMBEDDING_MODEL: str = "text-embedding-3-small"
    OPENAI_EMBEDDING_DIMENSIONS: int = 1536

    # RAG Configuration
    RAG_CHUNK_SIZE: int = 800
    RAG_CHUNK_OVERLAP: int = 150
    RAG_TOP_K: int = 5
    RAG_MIN_SIMILARITY_SCORE: float = 0.25

    # Agent Configuration
    AGENT_MAX_ITERATIONS: int = 6

    # Langfuse Observability
    LANGFUSE_ENABLED: bool = True
    LANGFUSE_PUBLIC_KEY: str = ""
    LANGFUSE_SECRET_KEY: str = ""
    LANGFUSE_HOST: str = "https://cloud.langfuse.com"

    @property
    def sync_database_uri(self) -> str:
        """Returns a SQLAlchemy 2.0 compatible connection URI."""
        uri = self.SQLALCHEMY_DATABASE_URI or self.DATABASE_URL
        if uri.startswith("postgresql://"):
            return uri.replace("postgresql://", "postgresql+psycopg://", 1)
        return uri

    @property
    def is_openai_configured(self) -> bool:
        """Checks if a real OpenAI API key is configured."""
        return bool(
            self.OPENAI_API_KEY
            and self.OPENAI_API_KEY.startswith("sk-")
            and "your-openai-api-key" not in self.OPENAI_API_KEY
        )

    @property
    def is_langfuse_configured(self) -> bool:
        """Checks if real Langfuse API credentials are provided."""
        return bool(
            self.LANGFUSE_ENABLED
            and self.LANGFUSE_PUBLIC_KEY
            and self.LANGFUSE_SECRET_KEY
            and "your-public-key" not in self.LANGFUSE_PUBLIC_KEY
            and "your-secret-key" not in self.LANGFUSE_SECRET_KEY
        )


settings = Settings()
