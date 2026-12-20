"""M-01 step 1: Groq LLM wrapper with a fake ChatGroq; no network or real key (Algorithm 1 step 6, NFR-04, NFR-11)."""

import logging
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from starlette.requests import Request

from app.core.errors import ServiceNotConfigured
from app.integrations.llm import ChatTurn, GroqLLM, LLMError, clean_output, get_llm, parse_json_object
from tests.conftest import make_settings

SETTINGS = make_settings(groq_api_key="test-groq-key", groq_model="test-model", llm_timeout_seconds=12.5)


class RateLimitError(Exception):
    """Groq SDK ki isi naam wali exception jaisi."""


class APITimeoutError(Exception):
    """Groq SDK ki isi naam wali exception jaisi."""


class AuthenticationError(Exception):
    """Groq SDK ki isi naam wali exception jaisi."""


class FakeChat:
    """ChatGroq ki jagah: banane ke kwargs aur invoke ke messages record karta hai."""

    instances: list["FakeChat"] = []

    def __init__(self, **kwargs) -> None:
        self.kwargs = kwargs
        self.invocations: list[list] = []
        self.reply = "An answer [1]"
        self.error: Exception | None = None
        FakeChat.instances.append(self)

    def invoke(self, messages: list) -> SimpleNamespace:
        if self.error:
            raise self.error
        self.invocations.append(messages)
        return SimpleNamespace(content=self.reply)


@pytest.fixture(autouse=True)
def reset_instances() -> None:
    """Har test se pehle FakeChat ki list khali."""
    FakeChat.instances.clear()


def make_llm(**overrides) -> GroqLLM:
    """FakeChat ke saath GroqLLM."""
    settings = make_settings(**{**SETTINGS.model_dump(), **overrides}) if overrides else SETTINGS
    return GroqLLM(settings, chat_factory=FakeChat)


@pytest.mark.parametrize(("key", "model"), [("", ""), ("k", ""), ("", "m")])
def test_requires_key_and_model(key: str, model: str) -> None:
    """GROQ_API_KEY aur GROQ_MODEL dono na hon to 503 service-not-configured (app crash nahi hoti)."""
    with pytest.raises(ServiceNotConfigured):
        GroqLLM(make_settings(groq_api_key=key, groq_model=model), chat_factory=FakeChat)


def test_configured_services_needs_both() -> None:
    """/health mein groq tabhi True jab key aur model dono hon."""
    assert make_settings(groq_api_key="k").configured_services()["groq"] is False
    assert SETTINGS.configured_services()["groq"] is True


def test_timeout_retry_and_model_are_passed() -> None:
    """Algorithm 1 step 6: har call par timeout aur bounded retry; model .env se."""
    llm = make_llm()
    assert llm.complete("system", [ChatTurn("user", "What is MVC?")]) == "An answer [1]"
    kwargs = FakeChat.instances[0].kwargs
    assert kwargs["model"] == "test-model"
    assert kwargs["timeout"] == 12.5
    assert kwargs["max_retries"] == 1
    assert kwargs["max_tokens"] == SETTINGS.llm_max_output_tokens
    assert "model_kwargs" not in kwargs


def test_messages_keep_roles_and_order() -> None:
    """System prompt pehle, phir history user/assistant ki tarteeb se."""
    llm = make_llm()
    llm.complete("rules", [ChatTurn("user", "q1"), ChatTurn("assistant", "a1"), ChatTurn("user", "q2")])
    messages = FakeChat.instances[0].invocations[0]
    assert [type(m).__name__ for m in messages] == ["SystemMessage", "HumanMessage", "AIMessage", "HumanMessage"]
    assert [m.content for m in messages] == ["rules", "q1", "a1", "q2"]


def test_models_are_reused_per_setting() -> None:
    """Har (max_tokens, json) ke liye ChatGroq ek hi dafa banta hai."""
    llm = make_llm()
    llm.complete("s", [ChatTurn("user", "a")])
    llm.complete("s", [ChatTurn("user", "b")])
    llm.complete("s", [ChatTurn("user", "c")], max_tokens=300)
    assert len(FakeChat.instances) == 2


def test_json_mode_and_parsing() -> None:
    """Quiz ke liye JSON mode on hota hai aur jawab dict ban kar aata hai."""
    llm = make_llm()
    llm.complete("s", [ChatTurn("user", "warm up")])
    llm._model(SETTINGS.llm_max_output_tokens, True).reply = '{"questions": [1, 2]}'
    assert llm.complete_json("s", [ChatTurn("user", "quiz")]) == {"questions": [1, 2]}
    assert FakeChat.instances[-1].kwargs["model_kwargs"] == {"response_format": {"type": "json_object"}}


@pytest.mark.parametrize(
    ("exc", "kind"),
    [
        (RateLimitError("429 details key=abc"), "rate_limited"),
        (APITimeoutError("timed out"), "timeout"),
        (AuthenticationError("bad key test-groq-key"), "unauthorized"),
        (RuntimeError("boom"), "unavailable"),
    ],
)
def test_errors_are_mapped_and_not_leaked(exc: Exception, kind: str, caplog: pytest.LogCaptureFixture) -> None:
    """NFR-11: provider error LLMError(kind) banta hai; log mein sirf class ka naam, message/key nahi."""
    llm = make_llm()
    llm._model(SETTINGS.llm_max_output_tokens, False).error = exc
    with caplog.at_level(logging.WARNING, logger="ednova"), pytest.raises(LLMError) as info:
        llm.complete("s", [ChatTurn("user", "q")])
    assert info.value.kind == kind
    assert type(exc).__name__ in caplog.text
    assert "test-groq-key" not in caplog.text and str(exc) not in caplog.text


def test_empty_answer_is_invalid_output() -> None:
    """Khali ya sirf <think> wala jawab invalid_output hai."""
    llm = make_llm()
    llm._model(SETTINGS.llm_max_output_tokens, False).reply = "<think>planning</think>   "
    with pytest.raises(LLMError) as info:
        llm.complete("s", [ChatTurn("user", "q")])
    assert info.value.kind == "invalid_output"


def test_clean_output_strips_reasoning() -> None:
    """Reasoning models ki <think> soch user ko nahi dikhti."""
    assert clean_output("<think>step 1\nstep 2</think>\nFinal answer") == "Final answer"


@pytest.mark.parametrize(
    "text", ['{"a": 1}', '```json\n{"a": 1}\n```', '<think>x</think>{"a": 1}', '```\n{"a": 1}\n```']
)
def test_parse_json_variants(text: str) -> None:
    """JSON plain, fenced ya <think> ke baad: sab parse hote hain."""
    assert parse_json_object(text) == {"a": 1}


@pytest.mark.parametrize("text", ["not json", "[1, 2]", "", '{"a": '])
def test_parse_json_rejects_non_objects(text: str) -> None:
    """Ghalat JSON ya list: invalid_output."""
    with pytest.raises(LLMError) as info:
        parse_json_object(text)
    assert info.value.kind == "invalid_output"


def _request(settings) -> Request:
    """Diye gaye settings wali app ka fake request."""
    app = FastAPI()
    app.state.settings = settings
    return Request({"type": "http", "app": app})


def test_dependency_without_keys_is_503() -> None:
    """get_llm keys ke baghair ServiceNotConfigured (route 503 deta hai)."""
    with pytest.raises(ServiceNotConfigured):
        get_llm(_request(make_settings()))


def test_dependency_is_cached(monkeypatch: pytest.MonkeyPatch) -> None:
    """get_llm app par ek hi client rakhta hai."""
    monkeypatch.setattr("app.integrations.llm.build_llm", lambda s: GroqLLM(s, chat_factory=FakeChat))
    request = _request(SETTINGS)
    assert get_llm(request) is get_llm(request)


def test_clean_output_normalises_gpt_oss_citations() -> None:
    """gpt-oss ke 【1†Slide 33】 / 【2】 citations [n] ban jate hain taake source 'cited' sahi mark ho (live test)."""
    text = "Re-run old tests【1†Slide 33】【2】 after changes."
    assert clean_output(text) == "Re-run old tests[1][2] after changes."
    assert clean_output("Plain [3] stays") == "Plain [3] stays"
