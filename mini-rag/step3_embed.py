"""
STEP 3 — EMBED: turn text into a list of numbers (a vector).

  "How many sick leaves?"  ->  [0.012, -0.044, 0.981, ... 1536 numbers]

Texts with SIMILAR MEANING get SIMILAR numbers.
That is how we can later search by meaning, not by exact words.
"""
from typing import List

import config


def embed_texts(texts: List[str], batch_size: int = 100) -> List[List[float]]:
    """Sends texts to OpenAI in batches (one API call per batch, not per text)."""
    client = config.get_client()
    vectors: List[List[float]] = []

    for i in range(0, len(texts), batch_size):
        batch = texts[i : i + batch_size]
        response = client.embeddings.create(model=config.EMBEDDING_MODEL, input=batch)
        vectors.extend(item.embedding for item in response.data)

    return vectors


def embed_query(question: str) -> List[float]:
    """Embeds the user's question with the SAME model used for the chunks."""
    return embed_texts([question])[0]
