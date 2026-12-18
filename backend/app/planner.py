"""Turns the recruiter's criteria into a fixed question plan.

The plan is generated once per interview and then frozen, so every candidate
gets the same opening questions (a structured interview), and the recruiter can
edit it before sharing the link.
"""

from __future__ import annotations

import json
import re

from google import genai
from google.genai import types

from .gemini import background_client
from .groq_llm import background_groq
from loguru import logger
from pydantic import BaseModel

from .config import get_settings

settings = get_settings()


class PlannedTopic(BaseModel):
    criterion_id: str
    question: str
    probe_hints: list[str]


class Plan(BaseModel):
    topics: list[PlannedTopic]


def slug(text: str, used: set[str]) -> str:
    base = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")[:24] or "criterion"
    out, n = base, 2
    while out in used:
        out, n = f"{base}_{n}", n + 1
    used.add(out)
    return out


def fallback_plan(criteria: list[dict]) -> list[dict]:
    return [
        {
            "criterion_id": c["id"],
            "question": f"Tell me about a time your work relied on {c['name'].lower()}. "
            "What was the situation and what did you do?",
            "probe_hints": [
                "ask for a concrete example",
                "ask what trade-offs they considered",
                "ask what the measurable result was",
            ],
        }
        for c in criteria
    ]


async def generate_plan(title: str, description: str, criteria: list[dict]) -> list[dict]:
    if not settings.google_api_key:
        return fallback_plan(criteria)
    crit = "\n".join(f"- id={c['id']}: {c['name']} — {c.get('description', '')}" for c in criteria)
    prompt = (
        f"Role: {title}\n{description}\n\nCriteria:\n{crit}\n\n"
        "Write exactly one opening interview question per criterion for a spoken first-round "
        "screen. Each question must be answerable aloud in 1-2 minutes, open-ended, ask for a "
        "real example or a concrete approach, be under 35 words, and contain no lists or code. "
        "For each, give 3 short follow-up angles that dig for evidence (specifics, trade-offs, "
        "results). Keep the criteria order and ids."
    )
    try:
        client = background_client()
        resp = await client.aio.models.generate_content(
            model=settings.llm_model,
            contents=prompt,
            config=types.GenerateContentConfig(
                temperature=0.4,
                response_mime_type="application/json",
                response_schema=Plan,
            ),
        )
        plan: Plan = resp.parsed or Plan.model_validate_json(resp.text)
        return _merge(plan, criteria)
    except Exception as e:
        logger.warning(f"plan generation failed on Gemini: {e}")
    plan = await _plan_with_groq(prompt)
    if plan is None:
        logger.warning("plan generation failed, using template")
        return fallback_plan(criteria)
    return _merge(plan, criteria)


def _merge(plan: Plan, criteria: list[dict]) -> list[dict]:
    by_id = {t.criterion_id: t for t in plan.topics}
    return [
        (by_id[c["id"]].model_dump() if c["id"] in by_id else fb)
        for c, fb in zip(criteria, fallback_plan(criteria))
    ]


async def _plan_with_groq(prompt: str) -> Plan | None:
    client = background_groq()
    if client is None:
        return None
    try:
        schema = json.dumps(Plan.model_json_schema())
        resp = await client.chat.completions.create(
            model=settings.groq_model,
            messages=[
                {"role": "system", "content": "Reply with one JSON object matching this JSON "
                 f"Schema, and nothing else:\n{schema}"},
                {"role": "user", "content": prompt},
            ],
            temperature=0.4,
            response_format={"type": "json_object"},
        )
        return Plan.model_validate_json(resp.choices[0].message.content or "")
    except Exception as e:
        logger.warning(f"plan generation failed on Groq: {e}")
        return None
    finally:
        await client.close()
