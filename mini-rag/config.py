"""
config.py — All settings in ONE place.

Change numbers here to experiment (chunk size, top-k, etc.).
"""
import os
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI

BASE_DIR = Path(__file__).resolve().parent

# Load the API key from mini-rag/.env first, then fall back to the parent project's .env
load_dotenv(BASE_DIR / ".env")
load_dotenv(BASE_DIR.parent / ".env")

# ---- OpenAI ----
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
CHAT_MODEL = os.getenv("OPENAI_CHAT_MODEL", "gpt-4o-mini")
EMBEDDING_MODEL = "text-embedding-3-small"  # gives 1536 numbers per text

# ---- Chunking (Step 2) ----
CHUNK_SIZE = 500     # max characters per chunk
CHUNK_OVERLAP = 100  # characters repeated between neighbouring chunks

# ---- Retrieval (Step 5) ----
TOP_K = 3            # how many best chunks to send to GPT
MIN_SCORE = 0.30     # chunks below this similarity are thrown away

# ---- Generation (Step 6) ----
TEMPERATURE = 0.1    # low = factual, no creativity

# ---- Storage (Step 4) ----
VECTOR_STORE_PATH = BASE_DIR / "vector_store.json"


def get_client() -> OpenAI:
    """Creates the OpenAI client (only when we actually need it)."""
    if not OPENAI_API_KEY.startswith("sk-"):
        raise RuntimeError(
            "OPENAI_API_KEY is missing. Put it in mini-rag/.env  ->  OPENAI_API_KEY=sk-..."
        )
    return OpenAI(api_key=OPENAI_API_KEY)
