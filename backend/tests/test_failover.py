"""Live-interviewer failover: an overloaded primary model must not leave the candidate in silence.

The primary is pointed at a local server that always answers 503 (what Gemini sends
under high demand). The switcher should move to the backup model and still answer
the same turn. Needs GOOGLE_API_KEY for the backup; skipped without it.
"""

import pytest
from aiohttp import web
from google.genai import types
from pipecat.frames.frames import LLMContextFrame, LLMTextFrame
from pipecat.pipeline.llm_switcher import LLMSwitcher
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.services.google.llm import GoogleLLMService
from pipecat.tests.utils import SleepFrame, run_test

from app.config import get_settings
from app.gemini import http_options
from app.voice import SwitchWhenBusy

settings = get_settings()
pytestmark = pytest.mark.skipif(not settings.google_api_key, reason="needs GOOGLE_API_KEY")


HITS = []


async def busy(request):
    HITS.append(request.path)
    return web.json_response(
        {"error": {"code": 503, "message": "This model is currently experiencing high demand.", "status": "UNAVAILABLE"}},
        status=503,
    )


@pytest.mark.asyncio
async def test_overloaded_primary_fails_over_and_answers_the_turn():
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", busy)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    HITS.clear()
    try:
        opts = http_options(live=True)
        opts.base_url = f"http://127.0.0.1:{port}/"
        primary = GoogleLLMService(
            api_key="test", http_options=opts,
            settings=GoogleLLMService.Settings(model=settings.llm_model, max_tokens=50),
        )
        backup = GoogleLLMService(
            api_key=settings.google_api_key, http_options=http_options(live=True),
            settings=GoogleLLMService.Settings(model=settings.llm_fallback_models.split(",")[-1], max_tokens=50),
        )
        switcher = LLMSwitcher(llms=[primary, backup], strategy_type=SwitchWhenBusy, retry_on_failover=True)
        switched = []

        @switcher.strategy.event_handler("on_service_switched")
        async def on_switched(strategy, service):
            switched.append(service)

        ctx = LLMContext([{"role": "user", "content": "Reply with exactly: ready"}])
        down, _ = await run_test(switcher, frames_to_send=[LLMContextFrame(ctx), SleepFrame(sleep=15)])
    finally:
        await runner.cleanup()

    text = "".join(f.text for f in down if isinstance(f, LLMTextFrame))
    assert switched == [backup], "should switch to the backup model"
    assert len(HITS) >= 2, "the primary should be retried once before switching"
    assert "ready" in text.lower(), f"backup should answer the same turn, got {text!r}"
