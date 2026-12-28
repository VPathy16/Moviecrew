"""The direct-to-Anthropic story provider, driven through a fake SDK client."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from moviecrew.llm import DEFAULT_MODEL, AnthropicLLMClient, LLMError


def _message(text, stop="end_turn", explanation=None):
    return SimpleNamespace(
        content=[SimpleNamespace(type="thinking", thinking=""), SimpleNamespace(type="text", text=text)],
        stop_reason=stop,
        stop_details=SimpleNamespace(explanation=explanation) if explanation else None,
    )


class _Stream:
    def __init__(self, message):
        self.message = message

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def get_final_message(self):
        return self.message


class _FakeClient:
    def __init__(self, *messages):
        self.messages_left = list(messages)
        self.calls = []
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self._stream))

    def _stream(self, **kwargs):
        self.calls.append(kwargs)
        return _Stream(self.messages_left.pop(0))


def _complete(client):
    return AnthropicLLMClient(client=client).complete_json(task="writer", system="sys", user="go")


def test_streams_on_opus_with_fallbacks_and_returns_json(monkeypatch):
    monkeypatch.delenv("MOVIECREW_ANTHROPIC_MODEL", raising=False)
    fake = _FakeClient(_message('{"scene": 1}'))
    assert _complete(fake) == {"scene": 1}
    call = fake.calls[0]
    assert call["model"] == DEFAULT_MODEL == "claude-opus-5-5"
    assert call["max_tokens"] == 32000
    assert call["fallbacks"] == "default"
    assert call["system"] == "sys"
    assert call["messages"] == [{"role": "user", "content": "go"}]


def test_model_can_be_swapped_for_the_whole_crew(monkeypatch):
    monkeypatch.setenv("MOVIECREW_ANTHROPIC_MODEL", "claude-sonnet-5-5")
    fake = _FakeClient(_message("{}"))
    _complete(fake)
    assert fake.calls[0]["model"] == "claude-sonnet-5-5"


def test_malformed_answer_gets_one_correction_retry():
    fake = _FakeClient(_message("not json"), _message('```json\n{"ok": true}\n```'))
    assert _complete(fake) == {"ok": True}
    assert "could not be parsed" in fake.calls[1]["messages"][0]["content"]


def test_truncated_answer_is_reported_not_retried():
    fake = _FakeClient(_message('{"scene": "cut of', stop="max_tokens"))
    with pytest.raises(LLMError, match="max_tokens"):
        _complete(fake)
    assert len(fake.calls) == 1


def test_refusal_is_reported():
    fake = _FakeClient(_message("", stop="refusal", explanation="policy"))
    with pytest.raises(LLMError, match="declined.*policy"):
        _complete(fake)


def test_missing_key_is_a_clear_error(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    with pytest.raises(LLMError, match="ANTHROPIC_API_KEY"):
        AnthropicLLMClient()
