"""On-demand check of every model the interviewer and the evaluator can fall back to.

Each model gets one tiny request with no retries, so the result shows exactly which
backups would answer right now (busy, out of quota, or fine) and how fast. It costs
one request per model, so it runs only when someone asks for it.
"""

from __future__ import annotations

import asyncio
import time

from google import genai
from google.genai import types

from .config import get_settings, model_chain
from .groq_llm import background_groq

PROMPT = "Reply with the single word: ready"


def _short_error(e: Exception) -> str:
    code = getattr(e, "code", None) or getattr(e, "status_code", None)
    text = str(e).split("\n", 1)[0]
    if code and not text.startswith(str(code)):
        text = f"{code} {text}"
    return text[:160]


async def _check_gemini(client: genai.Client, model: str) -> dict:
    start = time.perf_counter()
    try:
        r = await client.aio.models.generate_content(
            model=model,
            contents=PROMPT,
            config=types.GenerateContentConfig(
                max_output_tokens=20,
                temperature=0,
                # Match the live interviewer, which turns thinking off on 2.5 models.
                thinking_config=types.ThinkingConfig(thinking_budget=0) if model.startswith("gemini-2.5") else None,
            ),
        )
        ok = bool((r.text or "").strip())
        return {"ok": ok, "secs": round(time.perf_counter() - start, 2), "error": None if ok else "empty reply"}
    except Exception as e:  # noqa: BLE001 - the point is to report any failure
        return {"ok": False, "secs": round(time.perf_counter() - start, 2), "error": _short_error(e)}


async def _check_groq(model: str, reasoning_effort: str) -> dict:
    client = background_groq()
    start = time.perf_counter()
    try:
        extra = {"reasoning_effort": reasoning_effort} if reasoning_effort else {}
        r = await client.with_options(timeout=15.0, max_retries=0).chat.completions.create(
            model=model,
            messages=[{"role": "user", "content": PROMPT}],
            max_tokens=200,
            **extra,
        )
        ok = bool((r.choices[0].message.content or "").strip())
        return {"ok": ok, "secs": round(time.perf_counter() - start, 2), "error": None if ok else "empty reply"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "secs": round(time.perf_counter() - start, 2), "error": _short_error(e)}


async def check_models() -> dict:
    s = get_settings()
    live = model_chain(s.llm_model, s.llm_fallback_models)
    evaluation = model_chain(s.eval_model, s.eval_fallback_model)
    gemini_models = list(dict.fromkeys(live + evaluation))

    # No retries and a short deadline: we want the honest state of each model right now.
    client = genai.Client(
        api_key=s.google_api_key,
        http_options=types.HttpOptions(timeout=15_000, retry_options=types.HttpRetryOptions(attempts=1)),
    )
    jobs = {m: _check_gemini(client, m) for m in gemini_models}
    groq_on = bool(s.groq_api_key.strip())
    if groq_on:
        jobs[f"groq:{s.groq_model}"] = _check_groq(s.groq_model, s.groq_reasoning_effort)
    results = dict(zip(jobs, await asyncio.gather(*jobs.values())))

    groq_name = [f"groq:{s.groq_model}"] if groq_on else []
    groq_first = groq_on and s.live_llm_order.strip().lower() == "groq-first"
    return {
        "live_chain": groq_name + live if groq_first else live + groq_name,
        "evaluation_chain": evaluation + groq_name,
        "groq_enabled": groq_on,
        "models": results,
    }
