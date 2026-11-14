import logging
from typing import Generator
from sqlalchemy import create_engine, text
from sqlalchemy.orm import declarative_base, sessionmaker, Session

from app.core.config import settings

logger = logging.getLogger(__name__)

engine = create_engine(
    settings.sync_database_uri,
    pool_pre_ping=True,
    pool_size=10,
    max_overflow=20,
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency providing a scoped SQLAlchemy database session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db_extensions_and_tables() -> None:
    """Ensures pgvector extension and SQLAlchemy tables exist when connected to PostgreSQL."""
    try:
        with engine.begin() as conn:
            if engine.dialect.name == "postgresql":
                conn.execute(text('CREATE EXTENSION IF NOT EXISTS "pgcrypto";'))
                conn.execute(text('CREATE EXTENSION IF NOT EXISTS "vector";'))
        Base.metadata.create_all(bind=engine)
        logger.info("Database extensions and tables verified successfully.")
    except Exception as exc:
        logger.warning("Database initialization deferred or unavailable: %s", exc)
