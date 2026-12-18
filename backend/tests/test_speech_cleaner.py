"""The interviewer must never read out a run of ellipses (seen once from gpt-oss on Groq)."""

import pytest
from pipecat.frames.frames import LLMTextFrame
from pipecat.tests.utils import run_test

from app.voice import SpeechCleaner


async def spoken(tokens: list[str]) -> str:
    down, _ = await run_test(SpeechCleaner(), frames_to_send=[LLMTextFrame(t) for t in tokens])
    return "".join(f.text for f in down if isinstance(f, LLMTextFrame))


@pytest.mark.asyncio
async def test_streamed_runs_of_dots_are_dropped():
    tokens = ["What was your methodical", " ...", "  ...", " …", " …", " ...", " …", "\n\n", "Sure", ", Soumy."]
    assert await spoken(tokens) == "What was your methodical\n\nSure, Soumy."


@pytest.mark.asyncio
async def test_a_run_inside_one_token_is_collapsed():
    assert await spoken(["Okay ... … ... next question?"]) == "Okay next question?"


@pytest.mark.asyncio
async def test_normal_punctuation_is_kept():
    text = "Got it. Can you give an example? Yes, e.g. a timeout."
    assert await spoken([text]) == text
