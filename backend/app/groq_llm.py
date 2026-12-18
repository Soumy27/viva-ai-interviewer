"""Groq: the first model for live replies, and the last backup for scoring and planning.

Groq serves open models through an OpenAI-compatible API, so the live interviewer
uses Pipecat's GroqLLMService and the evaluator uses the plain OpenAI client.
Everything here is off unless GROQ_API_KEY is set.
"""

from __future__ import annotations

from openai import AsyncOpenAI, DefaultAsyncHttpxClient
from pipecat.services.groq.llm import GroqLLMService

from .config import get_settings

GROQ_BASE_URL = "https://api.groq.com/openai/v1"


class LiveGroqLLMService(GroqLLMService):
    """Groq with the same short deadline as the live Gemini calls.

    The OpenAI client waits up to 10 minutes by default; in a live interview a
    hanging call means silence, so give up after 10 s and let the switcher move on.
    """

    def create_client(self, api_key=None, base_url=None, **kwargs):
        return AsyncOpenAI(
            api_key=api_key,
            base_url=base_url,
            timeout=10.0,
            max_retries=1,
            http_client=DefaultAsyncHttpxClient(),
        )


def live_groq() -> GroqLLMService | None:
    s = get_settings()
    if not s.groq_api_key:
        return None
    settings = LiveGroqLLMService.Settings(model=s.groq_model, temperature=0.5, max_tokens=400)
    if s.groq_reasoning_effort:
        settings.reasoning_effort = s.groq_reasoning_effort  # type: ignore[assignment]
    return LiveGroqLLMService(api_key=s.groq_api_key, base_url=GROQ_BASE_URL, settings=settings)


def background_groq() -> AsyncOpenAI | None:
    s = get_settings()
    if not s.groq_api_key:
        return None
    return AsyncOpenAI(api_key=s.groq_api_key, base_url=GROQ_BASE_URL, timeout=90.0, max_retries=2)
