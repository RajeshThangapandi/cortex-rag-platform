import json
import logging
import time
from typing import AsyncGenerator, Dict, List

import tiktoken
from openai import AsyncOpenAI, OpenAIError

from app.core.config import settings
from app.core.observability import observability
from app.schemas.chat import ChatCompletionRequest, ChatCompletionResponse, TokenUsage

logger = logging.getLogger(__name__)

DEFAULT_SYSTEM_PROMPT = (
    "You are Nexus AI, an intelligent enterprise workspace assistant. "
    "Provide clear, accurate, well-structured answers using GitHub-flavored Markdown. "
    "When writing code, include language identifiers in fenced code blocks. "
    "Never fabricate facts or citations."
)


def estimate_tokens(text: str, model: str = "gpt-4o-mini") -> int:
    """Estimates token count using tiktoken with offline heuristic fallback."""
    if not text:
        return 0
    try:
        try:
            encoding = tiktoken.encoding_for_model(model)
        except KeyError:
            encoding = tiktoken.get_encoding("cl100k_base")
        return len(encoding.encode(text))
    except Exception:
        return max(1, (len(text) + 3) // 4)


class ChatService:
    """Module 2: Direct OpenAI Python SDK Chat Assistant with SSE streaming."""

    def __init__(self) -> None:
        self._client: AsyncOpenAI | None = None

    def get_client(self) -> AsyncOpenAI:
        if not settings.is_openai_configured:
            raise OpenAIError(
                "OPENAI_API_KEY is not configured. Please set a valid OpenAI API key in your .env file."
            )
        if self._client is None:
            self._client = AsyncOpenAI(api_key=settings.OPENAI_API_KEY)
        return self._client

    def _build_messages(self, request: ChatCompletionRequest) -> List[Dict[str, str]]:
        sys_prompt = request.system_prompt or DEFAULT_SYSTEM_PROMPT
        formatted: List[Dict[str, str]] = [{"role": "system", "content": sys_prompt}]
        for msg in request.messages:
            if msg.role == "system":
                continue
            formatted.append({"role": msg.role, "content": msg.content})
        return formatted

    async def generate_chat_completion(
        self, request: ChatCompletionRequest
    ) -> ChatCompletionResponse:
        """Executes a non-streaming chat completion using the OpenAI Python SDK directly."""
        model_name = request.model or settings.OPENAI_CHAT_MODEL
        messages = self._build_messages(request)
        start_time = time.perf_counter()

        try:
            client = self.get_client()
            response = await client.chat.completions.create(
                model=model_name,
                messages=messages,  # type: ignore[arg-type]
                temperature=request.temperature,
            )
            latency_ms = int((time.perf_counter() - start_time) * 1000)
            content = response.choices[0].message.content or ""
            usage_obj = response.usage
            usage_dict = {
                "prompt_tokens": usage_obj.prompt_tokens if usage_obj else estimate_tokens(str(messages), model_name),
                "completion_tokens": usage_obj.completion_tokens if usage_obj else estimate_tokens(content, model_name),
                "total_tokens": usage_obj.total_tokens if usage_obj else 0,
            }
            if usage_dict["total_tokens"] == 0:
                usage_dict["total_tokens"] = usage_dict["prompt_tokens"] + usage_dict["completion_tokens"]

            trace_id = observability.record_generation(
                name="chat_completion",
                model=model_name,
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                prompt_preview=request.messages[-1].content,
                completion_preview=content,
                token_usage=usage_dict,
                latency_ms=latency_ms,
                metadata={"conversation_id": request.conversation_id or ""},
            )

            return ChatCompletionResponse(
                content=content,
                model=model_name,
                token_usage=TokenUsage(**usage_dict),
                latency_ms=latency_ms,
                trace_id=trace_id,
            )
        except Exception as exc:
            latency_ms = int((time.perf_counter() - start_time) * 1000)
            observability.record_generation(
                name="chat_completion",
                model=model_name,
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                prompt_preview=request.messages[-1].content,
                completion_preview="",
                latency_ms=latency_ms,
                error=str(exc),
            )
            raise

    async def stream_chat_completion(
        self, request: ChatCompletionRequest
    ) -> AsyncGenerator[str, None]:
        """Streams token-by-token SSE chunks directly from OpenAI AsyncClient."""
        model_name = request.model or settings.OPENAI_CHAT_MODEL
        messages = self._build_messages(request)
        start_time = time.perf_counter()
        collected_chunks: List[str] = []
        usage_dict = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}

        try:
            client = self.get_client()
            stream = await client.chat.completions.create(
                model=model_name,
                messages=messages,  # type: ignore[arg-type]
                temperature=request.temperature,
                stream=True,
                stream_options={"include_usage": True},
            )

            async for chunk in stream:
                if chunk.choices and len(chunk.choices) > 0:
                    delta = chunk.choices[0].delta.content
                    if delta:
                        collected_chunks.append(delta)
                        payload = json.dumps({"type": "token", "content": delta})
                        yield f"data: {payload}\n\n"

                if getattr(chunk, "usage", None) is not None and chunk.usage is not None:
                    usage_dict = {
                        "prompt_tokens": chunk.usage.prompt_tokens or 0,
                        "completion_tokens": chunk.usage.completion_tokens or 0,
                        "total_tokens": chunk.usage.total_tokens or 0,
                    }

            full_content = "".join(collected_chunks)
            latency_ms = int((time.perf_counter() - start_time) * 1000)

            if usage_dict["total_tokens"] == 0:
                p_tok = estimate_tokens(str(messages), model_name)
                c_tok = estimate_tokens(full_content, model_name)
                usage_dict = {
                    "prompt_tokens": p_tok,
                    "completion_tokens": c_tok,
                    "total_tokens": p_tok + c_tok,
                }

            trace_id = observability.record_generation(
                name="chat_stream",
                model=model_name,
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                prompt_preview=request.messages[-1].content,
                completion_preview=full_content,
                token_usage=usage_dict,
                latency_ms=latency_ms,
                metadata={"conversation_id": request.conversation_id or ""},
            )

            done_payload = json.dumps(
                {
                    "type": "done",
                    "content": full_content,
                    "model": model_name,
                    "token_usage": usage_dict,
                    "latency_ms": latency_ms,
                    "trace_id": trace_id,
                }
            )
            yield f"data: {done_payload}\n\n"

        except Exception as exc:
            latency_ms = int((time.perf_counter() - start_time) * 1000)
            logger.error("OpenAI streaming chat error: %s", exc)
            observability.record_generation(
                name="chat_stream",
                model=model_name,
                user_id=request.user_id,
                workspace_id=request.workspace_id,
                prompt_preview=request.messages[-1].content,
                completion_preview="".join(collected_chunks),
                latency_ms=latency_ms,
                error=str(exc),
            )
            error_payload = json.dumps(
                {
                    "type": "error",
                    "message": str(exc),
                    "latency_ms": latency_ms,
                }
            )
            yield f"data: {error_payload}\n\n"


chat_service = ChatService()
