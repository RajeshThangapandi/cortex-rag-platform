"""
STEP 6 — GENERATE: give the retrieved chunks to GPT and get a grounded answer.

Anti-hallucination guardrails:
  1. No relevant chunks found  -> refuse WITHOUT calling GPT.
  2. Strict prompt + temperature 0.1 -> answer ONLY from the chunks.
  3. Structured Output (Pydantic) -> GPT must say if context was sufficient.
  4. Only keep citations whose IDs really exist (no fake [S9]).
"""
from typing import List

import config
from schemas import Citation, LLMAnswer, RAGResponse, SearchResult

SYSTEM_PROMPT = """You are a helpful assistant that answers ONLY from the provided sources.

Rules:
1. Use ONLY the information in the sources below. Never use outside knowledge.
2. Cite every fact inline with its source ID, like [S1] or [S1][S2].
3. If the sources do not contain the answer, set has_sufficient_context to false
   and say you could not find it in the documents.

Sources:
{context}"""

NO_CONTEXT_ANSWER = "I could not find this in the uploaded documents."


def build_context(results: List[SearchResult]) -> str:
    """Formats chunks as labelled blocks: [S1] ..., [S2] ..."""
    blocks = []
    for i, result in enumerate(results, start=1):
        c = result.chunk
        page = f", page {c.page}" if c.page else ""
        blocks.append(f"[S{i}] (file: {c.source}{page})\n{c.text}")
    return "\n\n---\n\n".join(blocks)


def generate_answer(question: str, results: List[SearchResult]) -> RAGResponse:
    # Guardrail 1: nothing relevant -> don't even call GPT
    if not results:
        return RAGResponse(question=question, answer=NO_CONTEXT_ANSWER,
                           has_sufficient_context=False, citations=[])

    # Map "S1" -> SearchResult so we can build citations later
    source_map = {f"S{i}": r for i, r in enumerate(results, start=1)}

    client = config.get_client()
    completion = client.chat.completions.parse(
        model=config.CHAT_MODEL,
        temperature=config.TEMPERATURE,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT.format(context=build_context(results))},
            {"role": "user", "content": question},
        ],
        response_format=LLMAnswer,  # Guardrail 3: force this exact JSON shape
    )

    parsed: LLMAnswer = completion.choices[0].message.parsed
    tokens = completion.usage.total_tokens if completion.usage else 0

    if not parsed.has_sufficient_context:
        return RAGResponse(question=question, answer=parsed.answer,
                           has_sufficient_context=False, citations=[], total_tokens=tokens)

    # Guardrail 4: keep only real source IDs, no duplicates
    citations: List[Citation] = []
    for sid in dict.fromkeys(parsed.used_sources):
        if sid in source_map:
            r = source_map[sid]
            citations.append(Citation(
                source_id=sid, source=r.chunk.source, page=r.chunk.page,
                score=r.score, excerpt=r.chunk.text[:150] + "...",
            ))

    return RAGResponse(question=question, answer=parsed.answer,
                       has_sufficient_context=True, citations=citations, total_tokens=tokens)
