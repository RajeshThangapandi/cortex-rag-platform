"""
STEP 2 — CHUNK: cut long text into small overlapping pieces.

Why?
  - Embeddings work best on small, focused text.
  - We only want to send the RELEVANT pieces to GPT (saves tokens).

Why overlap?
  If an important sentence sits on the border between two chunks,
  the overlap makes sure it is fully present in at least one chunk.

  |------ chunk 1 ------|
                  |------ chunk 2 ------|
                  ^^^^^^ overlap
"""
from typing import List

from schemas import Chunk, DocumentPage


def split_text(text: str, chunk_size: int, overlap: int) -> List[str]:
    if overlap >= chunk_size:
        raise ValueError("overlap must be smaller than chunk_size")

    text = " ".join(text.split())  # clean extra spaces / newlines
    chunks: List[str] = []
    start = 0

    while start < len(text):
        end = min(start + chunk_size, len(text))

        # Don't cut a word in half: move back to the last space
        if end < len(text):
            last_space = text.rfind(" ", start, end)
            if last_space > start:
                end = last_space

        piece = text[start:end].strip()
        if piece:
            chunks.append(piece)

        if end >= len(text):
            break

        # Next chunk starts 'overlap' characters before this one ended
        next_start = end - overlap
        next_space = text.find(" ", next_start, end)  # start at a word boundary
        if next_space != -1:
            next_start = next_space + 1
        start = max(next_start, start + 1)  # always move forward

    return chunks


def chunk_pages(pages: List[DocumentPage], chunk_size: int, overlap: int) -> List[Chunk]:
    """Splits every page and keeps metadata (file name, page) on each chunk."""
    chunks: List[Chunk] = []
    for page in pages:
        for piece in split_text(page.text, chunk_size, overlap):
            index = len(chunks)
            chunks.append(
                Chunk(
                    id=f"{page.source}-{index}",
                    text=piece,
                    source=page.source,
                    page=page.page,
                    chunk_index=index,
                )
            )
    return chunks
