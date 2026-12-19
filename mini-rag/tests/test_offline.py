"""
Offline tests — no OpenAI key or internet needed.
OpenAI calls are replaced with fakes so we can test OUR logic.

Run:  pytest -v
"""
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import config  # noqa: E402
from schemas import Chunk, LLMAnswer, SearchResult  # noqa: E402
from step1_load import load_document  # noqa: E402
from step2_chunk import chunk_pages, split_text  # noqa: E402
from step4_store import VectorStore  # noqa: E402
from step6_generate import NO_CONTEXT_ANSWER, generate_answer  # noqa: E402

DATA = Path(__file__).resolve().parents[1] / "data" / "company_handbook.txt"


# ---------- Step 1 ----------
def test_load_txt():
    pages = load_document(str(DATA))
    assert len(pages) == 1
    assert "Leave Policy" in pages[0].text


def test_load_rejects_unknown_type(tmp_path):
    bad = tmp_path / "file.exe"
    bad.write_text("x")
    with pytest.raises(ValueError):
        load_document(str(bad))


# ---------- Step 2 ----------
def test_chunks_respect_size_and_overlap():
    text = " ".join(f"word{i}" for i in range(400))
    chunks = split_text(text, chunk_size=200, overlap=50)
    assert len(chunks) > 1
    assert all(len(c) <= 200 for c in chunks)
    # overlap: the start of chunk 2 must appear at the end of chunk 1
    assert chunks[1].split()[0] in chunks[0]


def test_chunk_pages_keeps_metadata():
    pages = load_document(str(DATA))
    chunks = chunk_pages(pages, config.CHUNK_SIZE, config.CHUNK_OVERLAP)
    assert chunks[0].source == "company_handbook.txt"
    assert [c.chunk_index for c in chunks] == list(range(len(chunks)))


# ---------- Step 4 ----------
def make_chunk(i, vec, source="a.txt"):
    return Chunk(id=f"{source}-{i}", text=f"text {i}", source=source, chunk_index=i, embedding=vec)


def test_store_search_orders_by_similarity(tmp_path):
    store = VectorStore(tmp_path / "store.json")
    store.add([make_chunk(0, [1, 0, 0]), make_chunk(1, [0, 1, 0]), make_chunk(2, [0.9, 0.1, 0])])
    results = store.search([1, 0, 0], top_k=2, min_score=0.3)
    assert [r.chunk.chunk_index for r in results] == [0, 2]


def test_store_min_score_filters_unrelated(tmp_path):
    store = VectorStore(tmp_path / "store.json")
    store.add([make_chunk(0, [0, 1, 0])])
    assert store.search([1, 0, 0], top_k=3, min_score=0.3) == []


def test_store_persists_and_reingest_replaces(tmp_path):
    path = tmp_path / "store.json"
    VectorStore(path).add([make_chunk(0, [1, 0]), make_chunk(1, [0, 1])])
    store = VectorStore(path)            # reload from disk
    assert len(store.chunks) == 2
    store.add([make_chunk(0, [1, 1])])   # same file again
    assert len(store.chunks) == 1


# ---------- Step 6 ----------
def test_no_results_refuses_without_calling_gpt(monkeypatch):
    def fail():
        raise AssertionError("GPT should not be called")
    monkeypatch.setattr(config, "get_client", fail)
    res = generate_answer("anything?", [])
    assert res.answer == NO_CONTEXT_ANSWER and res.has_sufficient_context is False


def fake_client(parsed: LLMAnswer):
    completion = SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(parsed=parsed))],
        usage=SimpleNamespace(total_tokens=123),
    )
    parse = lambda **kwargs: completion  # noqa: E731
    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))


def test_fake_citations_are_dropped(monkeypatch):
    llm = LLMAnswer(answer="12 sick leaves [S1][S9]", used_sources=["S1", "S9", "S1"],
                    has_sufficient_context=True)
    monkeypatch.setattr(config, "get_client", lambda: fake_client(llm))
    results = [SearchResult(chunk=make_chunk(0, [1.0]), score=0.8)]
    res = generate_answer("sick leaves?", results)
    assert [c.source_id for c in res.citations] == ["S1"]   # S9 doesn't exist, S1 deduped
    assert res.total_tokens == 123


def test_insufficient_context_clears_citations(monkeypatch):
    llm = LLMAnswer(answer="Not in the documents.", used_sources=["S1"],
                    has_sufficient_context=False)
    monkeypatch.setattr(config, "get_client", lambda: fake_client(llm))
    results = [SearchResult(chunk=make_chunk(0, [1.0]), score=0.4)]
    res = generate_answer("CEO's salary?", results)
    assert res.has_sufficient_context is False and res.citations == []
