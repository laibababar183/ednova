"""LLM access through LangChain + Groq (SRS 2.3, FR-006..FR-009, Algorithm 1 step 6).

Algorithm 1 step 6: "Call the LLM with timeout and bounded retry policy". The Groq SDK retries 429/5xx and
network errors `LLM_MAX_RETRIES` times with backoff; every call has `LLM_TIMEOUT_SECONDS`.
All provider errors become `LLMError(kind)`; only the exception class name is logged, never the
message, prompt or key (NFR-04, NFR-11). Tests replace this with `FakeLLM` (tests/fakes.py).
"""

import json
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal, Protocol

from fastapi import Request

from app.core.config import Settings
from app.core.errors import ServiceNotConfigured

logger = logging.getLogger("ednova")

Role = Literal["user", "assistant"]

# Reasoning models kabhi kabhi apni "soch" <think>...</think> mein bhejte hain; user ko sirf jawab dikhana hai
_THINK_BLOCK = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_JSON_FENCE = re.compile(r"^```(?:json)?\s*(.*?)\s*```$", re.DOTALL)


class LLMError(Exception):
    """LLM ka masla. `kind`: timeout, rate_limited, unauthorized, unavailable, invalid_output."""

    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


@dataclass
class ChatTurn:
    """Conversation ka ek message (pichli history ya naya sawal)."""

    role: Role
    content: str


class LLMClient(Protocol):
    """RAG chat aur study tools ko yahi chahiye; asli (Groq) aur fake dono yahi methods dete hain."""

    def complete(self, system: str, turns: list[ChatTurn], max_tokens: int | None = None) -> str:
        """System instructions + conversation se text jawab."""

    def complete_json(self, system: str, turns: list[ChatTurn], max_tokens: int | None = None) -> dict:
        """Wahi, lekin jawab JSON object hona chahiye (quiz jaisa structured output)."""


def _error_kind(exc: Exception) -> str:
    """Groq/LangChain exception ki class se error kind (message nahi parhte, us mein details ho sakti hain)."""
    name = type(exc).__name__
    if name == "RateLimitError":
        return "rate_limited"
    if name in ("APITimeoutError", "TimeoutError", "ReadTimeout"):
        return "timeout"
    if name in ("AuthenticationError", "PermissionDeniedError"):
        return "unauthorized"
    return "unavailable"


# gpt-oss kabhi kabhi citations apne format mein likhta hai: 【1†Slide 33】 ya 【1】 -> [1]
_ALT_CITATION = re.compile(r"\u3010(\d{1,2})(?:\u2020[^\u3011]*)?\u3011")


def clean_output(text: str) -> str:
    """Model ke jawab se <think> blocks hata kar, aur 【n†...】 citations ko [n] bana kar saaf text deta hai."""
    body = _THINK_BLOCK.sub("", text or "")
    return _ALT_CITATION.sub(r"[\1]", body).strip()


def parse_json_object(text: str) -> dict:
    """Model ka JSON jawab parse karta hai (```json fences bhi chalte hain); ghalat ho to LLMError(invalid_output)."""
    body = clean_output(text)
    fenced = _JSON_FENCE.match(body)
    if fenced:
        body = fenced.group(1)
    try:
        value = json.loads(body)
    except (json.JSONDecodeError, TypeError) as exc:
        raise LLMError("invalid_output") from exc
    if not isinstance(value, dict):
        raise LLMError("invalid_output")
    return value


class GroqLLM:
    """Asli LLM: LangChain ka ChatGroq. GROQ_API_KEY aur GROQ_MODEL dono zaroori hain."""

    def __init__(self, settings: Settings, chat_factory: Callable[..., Any] | None = None) -> None:
        """Keys na hon to 503 (service not configured). `chat_factory` tests ke liye ChatGroq ki jagah."""
        if not (settings.groq_api_key and settings.groq_model):
            raise ServiceNotConfigured("groq")
        if chat_factory is None:
            from langchain_groq import ChatGroq  # import yahan, takay tests mein SDK load na ho

            chat_factory = ChatGroq
        self._settings = settings
        self._factory = chat_factory
        self._models: dict[tuple[int, bool], Any] = {}

    def _model(self, max_tokens: int, json_mode: bool) -> Any:
        """ChatGroq instance (timeout + bounded retry ke saath); har (max_tokens, json) ke liye ek dafa banta hai."""
        key = (max_tokens, json_mode)
        if key not in self._models:
            s = self._settings
            kwargs: dict[str, Any] = {
                "model": s.groq_model,
                "api_key": s.groq_api_key,
                "temperature": s.llm_temperature,
                "max_tokens": max_tokens,
                "timeout": s.llm_timeout_seconds,
                "max_retries": s.llm_max_retries,
            }
            if json_mode:
                kwargs["model_kwargs"] = {"response_format": {"type": "json_object"}}
            self._models[key] = self._factory(**kwargs)
        return self._models[key]

    def _invoke(self, system: str, turns: list[ChatTurn], max_tokens: int | None, json_mode: bool) -> str:
        """LangChain messages bana kar model chalata hai; har error LLMError ban jata hai."""
        from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

        messages: list[Any] = [SystemMessage(content=system)]
        for turn in turns:
            messages.append(
                HumanMessage(content=turn.content) if turn.role == "user" else AIMessage(content=turn.content)
            )
        model = self._model(max_tokens or self._settings.llm_max_output_tokens, json_mode)
        try:
            result = model.invoke(messages)
        except Exception as exc:  # noqa: BLE001 - SDK/network errors vary; all become LLMError
            kind = _error_kind(exc)
            logger.warning("LLM call failed: %s (%s)", type(exc).__name__, kind)
            raise LLMError(kind) from exc
        content = result.content if isinstance(result.content, str) else str(result.content)
        return content

    def complete(self, system: str, turns: list[ChatTurn], max_tokens: int | None = None) -> str:
        """Algorithm 1 step 6-7: jawab text; khali jawab invalid_output hai."""
        text = clean_output(self._invoke(system, turns, max_tokens, json_mode=False))
        if not text:
            raise LLMError("invalid_output")
        return text

    def complete_json(self, system: str, turns: list[ChatTurn], max_tokens: int | None = None) -> dict:
        """JSON mode mein jawab aur uska parse (quiz ke liye)."""
        return parse_json_object(self._invoke(system, turns, max_tokens, json_mode=True))


def build_llm(settings: Settings) -> LLMClient:
    """Settings se asli LLM client banata hai."""
    return GroqLLM(settings)


def get_llm(request: Request) -> LLMClient:
    """FastAPI dependency: app ka ek hi (cached) Groq client. Keys na hon to 503. Tests override karte hain."""
    llm = getattr(request.app.state, "llm", None)
    if llm is None:
        llm = build_llm(request.app.state.settings)
        request.app.state.llm = llm
    return llm


def get_optional_llm(request: Request) -> LLMClient | None:
    """Groq keys na hon to None: route pehle 403/400 check kare, aur LLM ki zaroorat par hi 503 de."""
    try:
        return get_llm(request)
    except ServiceNotConfigured:
        return None
