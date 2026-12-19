# Mini RAG — OpenAI SDK + Pydantic

A small Retrieval-Augmented Generation (RAG) pipeline written from scratch.
No LangChain and no vector database. Only the **OpenAI SDK**, **Pydantic** and **NumPy**, so every step is visible.

## The flow

```
PHASE 1: INGEST (run once per file)
  file ─► [1 Load] ─► [2 Chunk] ─► [3 Embed] ─► [4 Store]

PHASE 2: ASK (run for every question)
  question ─► [5 Retrieve] ─► [6 Generate] ─► answer + citations
```

| Step | File | What it does |
|------|------|--------------|
| — | `config.py` | All settings (chunk size, top-k, model, temperature) |
| — | `schemas.py` | Pydantic models: the data shape at every step |
| 1 | `step1_load.py` | Reads text out of PDF / TXT / MD |
| 2 | `step2_chunk.py` | Cuts the text into overlapping chunks (500 chars, 100 overlap) |
| 3 | `step3_embed.py` | Turns text into 1536-number vectors (`text-embedding-3-small`) |
| 4 | `step4_store.py` | Saves vectors to JSON and searches them with cosine similarity |
| 5 | `step5_retrieve.py` | Embeds the question and returns the top-K most similar chunks |
| 6 | `step6_generate.py` | Calls GPT with the chunks and returns a structured, cited answer |
| — | `main.py` | Command-line tool that connects all 6 steps |

## Run it

```bash
cd mini-rag
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env          # add your OPENAI_API_KEY

python main.py ingest data/company_handbook.txt
python main.py ask "How many sick leaves do I get?"
python main.py ask "What is the CEO's salary?"     # should say: not found
python main.py chat

pytest -v                     # offline tests, no API key needed
```

## Anti-hallucination guardrails
1. **No relevant chunk** (score below `MIN_SCORE`) → refuses **without calling GPT**.
2. **Strict prompt + temperature 0.1** → GPT answers only from the sources.
3. **Structured Outputs** (`response_format=LLMAnswer`) → GPT must return valid JSON with `has_sufficient_context`.
4. **Citation check** → source IDs GPT invents (e.g. `[S9]`) are dropped.
