"""
main.py — Connects all 6 steps.

Usage:
  python main.py ingest data/company_handbook.txt     # Phase 1: prepare
  python main.py ask "How many sick leaves do I get?"  # Phase 2: answer
  python main.py chat                                  # ask many questions
  python main.py sources                               # list indexed files
"""
import argparse

import config
from schemas import RAGResponse
from step1_load import load_document
from step2_chunk import chunk_pages
from step3_embed import embed_texts
from step4_store import VectorStore
from step5_retrieve import retrieve
from step6_generate import generate_answer


# ================= PHASE 1: INGEST (Load -> Chunk -> Embed -> Store) =================
def ingest(file_path: str, store: VectorStore) -> None:
    pages = load_document(file_path)                                          # Step 1
    print(f"[1] Loaded   : {len(pages)} page(s)")

    chunks = chunk_pages(pages, config.CHUNK_SIZE, config.CHUNK_OVERLAP)      # Step 2
    print(f"[2] Chunked  : {len(chunks)} chunk(s)")

    vectors = embed_texts([c.text for c in chunks])                           # Step 3
    for chunk, vector in zip(chunks, vectors):
        chunk.embedding = vector
    print(f"[3] Embedded : {len(vectors)} vector(s) of size {len(vectors[0])}")

    store.add(chunks)                                                         # Step 4
    print(f"[4] Stored   : {config.VECTOR_STORE_PATH.name}  (files: {store.list_sources()})")


# ================= PHASE 2: ASK (Retrieve -> Generate) =================
def ask(question: str, store: VectorStore) -> RAGResponse:
    results = retrieve(question, store)                                       # Step 5
    return generate_answer(question, results)                                 # Step 6


def print_response(res: RAGResponse) -> None:
    status = "GROUNDED" if res.has_sufficient_context else "NOT FOUND IN DOCUMENTS"
    print(f"\nAnswer [{status}]:\n{res.answer}\n")
    for c in res.citations:
        page = f", page {c.page}" if c.page else ""
        print(f"  [{c.source_id}] {c.source}{page}  (score {c.score:.2f})")
        print(f"       \"{c.excerpt}\"")
    print(f"\nTokens used: {res.total_tokens}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Mini RAG with OpenAI + Pydantic")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("ingest").add_argument("file")
    sub.add_parser("ask").add_argument("question")
    sub.add_parser("chat")
    sub.add_parser("sources")
    args = parser.parse_args()

    store = VectorStore(config.VECTOR_STORE_PATH)

    if args.command == "ingest":
        ingest(args.file, store)
    elif args.command == "ask":
        print_response(ask(args.question, store))
    elif args.command == "sources":
        print(store.list_sources() or "No documents ingested yet.")
    elif args.command == "chat":
        print("Ask questions (type 'exit' to quit)")
        while (q := input("\nYou: ").strip()).lower() not in ("exit", "quit"):
            if q:
                print_response(ask(q, store))


if __name__ == "__main__":
    main()
