from __future__ import annotations

import asyncio
import logging
import re
import secrets
import statistics
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import get_settings
from .db import (
    CandidateSession,
    Evaluation,
    Interview,
    SessionEvent,
    Turn,
    TurnMetric,
    get_db,
    init_db,
    utcnow,
)
from .evaluation import evaluation_sweep, schedule_evaluation
from .llm_check import check_models
from .planner import generate_plan, slug
from .voice import last_seen_sweep, live_count, run_interview, warm_up

settings = get_settings()

CONSENT_TEXT = (
    "You will be interviewed by an AI voice interviewer, not a person. What you say is "
    "recorded as a written transcript (the audio itself is not stored). The transcript is "
    "evaluated by AI and reviewed by the hiring team to decide next steps. You can stop at "
    "any time."
)


class HideTokens(logging.Filter):
    """Candidate tokens travel in the query string (a browser WebSocket can't send headers),
    so keep them out of the access log: a token is enough to join as that candidate."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(
                re.sub(r"token=[^&\s\"]+", "token=***", a) if isinstance(a, str) else a for a in record.args
            )
        return True


MAX_STARTS_PER_MINUTE = 30  # per interview link


@asynccontextmanager
async def lifespan(app: FastAPI):
    for name in ("uvicorn.access", "uvicorn.error"):
        logging.getLogger(name).addFilter(HideTokens())
    await init_db()
    await asyncio.to_thread(warm_up)
    sweeps = [asyncio.create_task(last_seen_sweep()), asyncio.create_task(evaluation_sweep())]
    yield
    for s in sweeps:
        s.cancel()


app = FastAPI(title="AI Voice Interviewer", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_list,
    # This project's own Vercel preview deployments; CORS_ORIGINS covers everything else.
    allow_origin_regex=r"https://viva-ai-interviewer(-[a-z0-9-]+)?\.vercel\.app",
    allow_methods=["*"],
    allow_headers=["*"],
)


def recruiter(x_recruiter_key: str = Header(default="")) -> None:
    if not settings.recruiter_key_ok:
        raise HTTPException(503, "RECRUITER_KEY is not set on the server")
    if not secrets.compare_digest(x_recruiter_key.encode(), settings.recruiter_key.encode()):
        raise HTTPException(401, "Invalid recruiter key")


# ---------------------------------------------------------------- schemas
class Input(BaseModel):
    """Trims text before checking its length, so a name made of spaces is refused."""

    model_config = ConfigDict(str_strip_whitespace=True)


class CriterionIn(Input):
    name: str = Field(min_length=2, max_length=80)
    description: str = Field(default="", max_length=400)
    weight: float = Field(default=1, ge=0.5, le=3)


class InterviewIn(Input):
    title: str = Field(min_length=2, max_length=120)
    role_description: str = Field(default="", max_length=2000)
    duration_mins: int = Field(default=10, ge=3, le=30)
    criteria: list[CriterionIn] = Field(min_length=1, max_length=6)


class PlanTopicIn(Input):
    criterion_id: str
    question: str = Field(min_length=5, max_length=400)
    probe_hints: list[str] = Field(default_factory=list, max_length=5)


class StartIn(Input):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(default="", max_length=200)
    consent: bool


class DecisionIn(Input):
    decision: str = Field(pattern="^(advance|reject|hold)$")
    note: str = Field(default="", max_length=1000)


# ---------------------------------------------------------------- health
@app.get("/health")
async def health():
    # Model names are not secret; this tells operators which backups are switched on.
    return {
        "ok": True,
        "live_interviews": live_count(),
        "llm_backup_groq": bool(settings.groq_api_key.strip()),
    }


@app.get("/api/ops/models", dependencies=[Depends(recruiter)])
async def ops_models():
    """Ping every model in the live and evaluation chains once (no retries)."""
    return await check_models()


# ---------------------------------------------------------------- recruiter
@app.post("/api/interviews", dependencies=[Depends(recruiter)])
async def create_interview(body: InterviewIn, db: AsyncSession = Depends(get_db)):
    used: set[str] = set()
    criteria = [
        {"id": slug(c.name, used), "name": c.name.strip(), "description": c.description.strip(),
         "weight": c.weight}
        for c in body.criteria
    ]
    plan = await generate_plan(body.title, body.role_description, criteria)
    iv = Interview(
        title=body.title.strip(),
        role_description=body.role_description.strip(),
        duration_mins=body.duration_mins,
        criteria=criteria,
        plan=plan,
    )
    db.add(iv)
    await db.commit()
    return _interview_out(iv)


@app.get("/api/interviews", dependencies=[Depends(recruiter)])
async def list_interviews(db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(Interview).order_by(Interview.created_at.desc()))).scalars()
    counts = dict(
        (
            await db.execute(
                select(CandidateSession.interview_id, func.count()).group_by(
                    CandidateSession.interview_id
                )
            )
        ).all()
    )
    return [{**_interview_out(iv), "session_count": counts.get(iv.id, 0)} for iv in rows]


@app.get("/api/interviews/{interview_id}", dependencies=[Depends(recruiter)])
async def get_interview(interview_id: str, db: AsyncSession = Depends(get_db)):
    iv = await db.get(Interview, interview_id)
    if not iv:
        raise HTTPException(404, "Interview not found")
    sessions = (
        await db.execute(
            select(CandidateSession, Evaluation)
            .outerjoin(Evaluation, Evaluation.session_id == CandidateSession.id)
            .where(CandidateSession.interview_id == interview_id)
            .order_by(CandidateSession.created_at.desc())
        )
    ).all()
    return {
        **_interview_out(iv),
        "sessions": [
            {
                "id": s.id,
                "candidate_name": s.candidate_name,
                "status": s.status,
                "created_at": s.created_at,
                "active_secs": round(s.active_secs),
                "decision": s.decision,
                "evaluation_status": e.status if e else None,
                "overall_score": (e.result or {}).get("overall_score") if e else None,
                "recommendation": (e.result or {}).get("recommendation") if e else None,
                "needs_human_review": (e.result or {}).get("needs_human_review") if e else None,
            }
            for s, e in sessions
        ],
    }


@app.put("/api/interviews/{interview_id}/plan", dependencies=[Depends(recruiter)])
async def update_plan(interview_id: str, plan: list[PlanTopicIn], db: AsyncSession = Depends(get_db)):
    iv = await db.get(Interview, interview_id)
    if not iv:
        raise HTTPException(404, "Interview not found")
    if sorted(p.criterion_id for p in plan) != sorted(c["id"] for c in iv.criteria):
        raise HTTPException(400, "The plan needs exactly one question per criterion")
    started = (await db.execute(
        select(func.count()).select_from(CandidateSession)
        .where(CandidateSession.interview_id == interview_id, CandidateSession.started_at.is_not(None))
    )).scalar_one()
    if started:
        raise HTTPException(409, "A candidate has already started, so the questions are fixed. "
                                 "Create a new interview to ask different ones.")
    iv.plan = [p.model_dump() for p in plan]
    await db.commit()
    return _interview_out(iv)


@app.get("/api/sessions/{session_id}", dependencies=[Depends(recruiter)])
async def get_session(session_id: str, db: AsyncSession = Depends(get_db)):
    s = await db.get(CandidateSession, session_id)
    if not s:
        raise HTTPException(404, "Session not found")
    iv = await db.get(Interview, s.interview_id)
    turns = (
        await db.execute(select(Turn).where(Turn.session_id == session_id).order_by(Turn.idx))
    ).scalars().all()
    events = (
        await db.execute(
            select(SessionEvent).where(SessionEvent.session_id == session_id).order_by(
                SessionEvent.created_at
            )
        )
    ).scalars().all()
    metrics = (
        await db.execute(select(TurnMetric).where(TurnMetric.session_id == session_id))
    ).scalars().all()
    ev = await db.get(Evaluation, session_id)
    lat = [m.total_secs for m in metrics if _is_reply(m)]
    return {
        "id": s.id,
        "interview": _interview_out(iv),
        "candidate_name": s.candidate_name,
        "candidate_email": s.candidate_email,
        "status": s.status,
        "end_reason": s.end_reason,
        "consent_at": s.consent_at,
        "consent_text": s.consent_text,
        "started_at": s.started_at,
        "ended_at": s.ended_at,
        "active_secs": round(s.active_secs),
        "coverage": s.coverage,
        "decision": s.decision,
        "decision_note": s.decision_note,
        "turns": [
            {"idx": t.idx, "role": t.role, "text": t.text, "topic_index": t.topic_index,
             "interrupted": t.interrupted, "at_secs": t.at_secs}
            for t in turns
        ],
        "events": [{"type": e.type, "detail": e.detail, "at": e.created_at} for e in events],
        "latency": _pct(lat),
        "evaluation": (
            {"status": ev.status, "model": ev.model, "result": ev.result, "error": ev.error,
             "updated_at": ev.updated_at,
             # Normal runs take 10-30 s. Past this, offer a restart instead of a spinner.
             "slow": ev.status in ("pending", "running")
             and (utcnow() - _aware(ev.updated_at)).total_seconds() > 120}
            if ev else None
        ),
    }


@app.post("/api/sessions/{session_id}/decision", dependencies=[Depends(recruiter)])
async def decide(session_id: str, body: DecisionIn, db: AsyncSession = Depends(get_db)):
    s = await db.get(CandidateSession, session_id)
    if not s:
        raise HTTPException(404, "Session not found")
    s.decision, s.decision_note, s.decided_at = body.decision, body.note, utcnow()
    await db.commit()
    return {"ok": True}


@app.post("/api/sessions/{session_id}/evaluate", dependencies=[Depends(recruiter)])
async def reevaluate(session_id: str, db: AsyncSession = Depends(get_db)):
    s = await db.get(CandidateSession, session_id)
    if not s:
        raise HTTPException(404, "Session not found")
    if s.status not in ("completed",):
        raise HTTPException(409, "Interview is not finished yet")
    schedule_evaluation(session_id)
    return {"ok": True}


@app.get("/api/ops", dependencies=[Depends(recruiter)])
async def ops(db: AsyncSession = Depends(get_db)):
    since = utcnow() - timedelta(days=7)
    metrics = (
        await db.execute(
            select(TurnMetric).where(TurnMetric.created_at >= since).order_by(TurnMetric.created_at)
        )
    ).scalars().all()
    metrics = [m for m in metrics if _is_reply(m)]
    stages = [_stages(m) for m in metrics]
    status_counts = dict(
        (await db.execute(
            select(CandidateSession.status, func.count())
            .where(CandidateSession.created_at >= since)
            .group_by(CandidateSession.status)
        )).all()
    )
    event_counts = dict(
        (await db.execute(
            select(SessionEvent.type, func.count())
            .where(SessionEvent.created_at >= since)
            .group_by(SessionEvent.type)
        )).all()
    )
    eval_counts = dict(
        (await db.execute(
            select(Evaluation.status, func.count())
            .where(Evaluation.updated_at >= since)
            .group_by(Evaluation.status)
        )).all()
    )
    reviewed = (
        await db.execute(select(Evaluation.result).where(Evaluation.updated_at >= since))
    ).scalars().all()
    dropped = sum((r or {}).get("unverified_quotes_dropped", 0) for r in reviewed)
    human = sum(1 for r in reviewed if (r or {}).get("needs_human_review"))
    turns_total = (await db.execute(
        select(func.count()).select_from(Turn).where(Turn.created_at >= since)
    )).scalar_one()
    return {
        "live_interviews": live_count(),
        "sessions": status_counts,
        "events": event_counts,
        "evaluations": eval_counts,
        "latency": {
            "voice_to_voice": _pct([m.total_secs for m in metrics]),
            "listen": _pct([s["listen"] for s in stages if s]),
            "llm": _pct([s["llm"] for s in stages if s]),
            "speak": _pct([s["speak"] for s in stages if s]),
        },
        "series": [
            {"t": m.created_at, "total": m.total_secs, "session": m.session_id}
            for m in metrics[-200:]
        ],
        "quality": {
            "turns_total": turns_total,
            "barge_ins": event_counts.get("barge_in", 0),
            "reconnects": event_counts.get("reconnect", 0),
            "idle_nudges": event_counts.get("idle_nudge", 0),
            "injection_attempts": event_counts.get("injection_attempt", 0),
            "llm_failovers": event_counts.get("llm_failover", 0),
            "evaluation_retries": event_counts.get("evaluation_retry", 0),
            "unverified_quotes_dropped": dropped,
            "evaluations_needing_review": human,
        },
    }


# ---------------------------------------------------------------- candidate
@app.get("/api/public/interviews/{interview_id}")
async def public_interview(interview_id: str, db: AsyncSession = Depends(get_db)):
    iv = await db.get(Interview, interview_id)
    if not iv:
        raise HTTPException(404, "This interview link is not valid")
    return {
        "id": iv.id,
        "title": iv.title,
        "duration_mins": iv.duration_mins,
        "topic_count": len(iv.plan),
        "consent_text": CONSENT_TEXT,
    }


@app.post("/api/public/interviews/{interview_id}/sessions")
async def start_session(interview_id: str, body: StartIn, db: AsyncSession = Depends(get_db)):
    if not body.consent:
        raise HTTPException(400, "Consent is required before the interview can start")
    iv = await db.get(Interview, interview_id)
    if not iv:
        raise HTTPException(404, "This interview link is not valid")
    # The link is public and every interview spends speech and model quota.
    recent = (await db.execute(
        select(func.count()).select_from(CandidateSession)
        .where(CandidateSession.interview_id == iv.id,
               CandidateSession.created_at >= utcnow() - timedelta(minutes=1))
    )).scalar_one()
    if recent >= MAX_STARTS_PER_MINUTE:
        raise HTTPException(429, "Many people are joining right now. Please try again in a minute.")
    s = CandidateSession(
        interview_id=iv.id,
        candidate_name=body.name.strip(),
        candidate_email=body.email.strip(),
        consent_at=utcnow(),
        consent_text=CONSENT_TEXT,
        status="consented",
    )
    db.add(s)
    await db.commit()
    return {"session_id": s.id, "token": s.token}


@app.get("/api/public/sessions/{session_id}")
async def public_session(session_id: str, token: str = Query(...), db: AsyncSession = Depends(get_db)):
    s = await db.get(CandidateSession, session_id)
    if not s or not secrets.compare_digest(s.token.encode(), token.encode()):
        raise HTTPException(404, "Session not found")
    iv = await db.get(Interview, s.interview_id)
    return {
        "status": s.status,
        "candidate_name": s.candidate_name,
        "title": iv.title,
        "duration_mins": iv.duration_mins,
        "active_secs": round(s.active_secs),
        "topic_index": s.topic_index,
        "topic_count": len(iv.plan),
    }


@app.websocket("/ws/interview/{session_id}")
async def interview_ws(websocket: WebSocket, session_id: str, token: str = Query(...)):
    await run_interview(websocket, session_id, token)


# ---------------------------------------------------------------- helpers
def _interview_out(iv: Interview) -> dict:
    return {
        "id": iv.id,
        "title": iv.title,
        "role_description": iv.role_description,
        "duration_mins": iv.duration_mins,
        "criteria": iv.criteria,
        "plan": iv.plan,
        "created_at": iv.created_at,
    }


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)  # SQLite drops the zone


def _is_reply(m: TurnMetric) -> bool:
    """A greeting is timed from the connection, not from the candidate's last word, so it
    would distort the response times (a resumed call's greeting once took 16 s)."""
    return not any("from client connected" in line for line in (m.breakdown or {}).get("lines", []))


_LINE_RE = re.compile(r"^\s*([\d.]+)s\s+([A-Za-z -]+?)\s*\[")
_STAGE_OF = {
    "endpointing wait": "listen", "transcription": "listen", "turn detection": "listen",
    "LLM inference": "llm", "LLM tool call": "llm", "function handler": "llm",
}


def _stages(m: TurnMetric) -> dict[str, float] | None:
    """Split one reply into three parts that add up to its total: knowing the candidate has
    finished, deciding what to say, and starting to say it."""
    out = {"listen": 0.0, "llm": 0.0, "speak": 0.0}
    found = False
    for line in (m.breakdown or {}).get("lines", []):
        if hit := _LINE_RE.match(line):
            found = True
            out[_STAGE_OF.get(hit[2], "speak")] += float(hit[1])
    return out if found else None


def _pct(values: list[float]) -> dict:
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return {"count": 0, "p50": None, "p95": None, "avg": None}
    def q(p: float) -> float:
        return round(vals[min(len(vals) - 1, int(p * (len(vals) - 1) + 0.5))], 3)
    return {"count": len(vals), "p50": q(0.5), "p95": q(0.95),
            "avg": round(statistics.fmean(vals), 3)}
