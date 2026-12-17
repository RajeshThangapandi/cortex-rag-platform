"""
STEP 1 — LOAD: read a file and get plain text out of it.

  PDF      -> read page by page (keep page numbers for citations)
  TXT / MD -> read the whole file
"""
from pathlib import Path
from typing import List

from pypdf import PdfReader

from schemas import DocumentPage


def load_document(file_path: str) -> List[DocumentPage]:
    path = Path(file_path)
    if not path.is_file():
        raise FileNotFoundError(f"File not found: {file_path}")

    ext = path.suffix.lower()
    pages: List[DocumentPage] = []

    if ext == ".pdf":
        reader = PdfReader(str(path))
        for page_number, page in enumerate(reader.pages, start=1):
            text = (page.extract_text() or "").strip()
            if text:  # skip empty pages
                pages.append(DocumentPage(text=text, source=path.name, page=page_number))

    elif ext in (".txt", ".md"):
        text = path.read_text(encoding="utf-8").strip()
        if text:
            pages.append(DocumentPage(text=text, source=path.name))

    else:
        raise ValueError(f"Unsupported file type '{ext}'. Use .pdf, .txt or .md")

    if not pages:
        # e.g. a scanned PDF (images only, no real text)
        raise ValueError(f"No readable text found in {path.name}")

    return pages
