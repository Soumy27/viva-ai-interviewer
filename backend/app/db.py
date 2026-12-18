"""Database models and session factory.

Postgres (Neon) in production, SQLite for local development. Everything the
live interview needs to resume after a refresh or a server redeploy lives in
`candidate_sessions` and `turns`, so any server instance can pick a session up.
"""

import secrets
import uuid
from collections.abc import AsyncIterator
from datetime import datetime, timezone

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

from .config import get_settings


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def new_id() -> str:
    return uuid.uuid4().hex[:12]


class Base(DeclarativeBase):
    pass


class Interview(Base):
    """A role the recruiter is screening for, with its rubric and question plan."""

    __tablename__ = "interviews"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    title: Mapped[str] = mapped_column(String(200))
    role_description: Mapped[str] = mapped_column(Text, default="")
    duration_mins: Mapped[int] = mapped_column(Integer, default=10)
    # [{id, name, description, weight}]
    criteria: Mapped[list] = mapped_column(JSON, default=list)
    # [{criterion_id, question, probe_hints: [..]}] — identical for every candidate
    plan: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    sessions: Mapped[list["CandidateSession"]] = relationship(back_populates="interview")


class CandidateSession(Base):
    """One candidate's attempt at an interview. Holds the resumable interview state."""

    __tablename__ = "candidate_sessions"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    interview_id: Mapped[str] = mapped_column(ForeignKey("interviews.id"), index=True)
    candidate_name: Mapped[str] = mapped_column(String(200))
    candidate_email: Mapped[str] = mapped_column(String(200), default="")
    # Secret the candidate's browser keeps to reconnect; never shown to recruiters.
    token: Mapped[str] = mapped_column(String(64), default=lambda: secrets.token_urlsafe(24))
    # consented -> in_progress -> completed | abandoned
    status: Mapped[str] = mapped_column(String(20), default="consented")
    consent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    consent_text: Mapped[str] = mapped_column(Text, default="")
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Interview state machine (persisted after every turn)
    active_secs: Mapped[float] = mapped_column(Float, default=0.0)
    topic_index: Mapped[int] = mapped_column(Integer, default=0)
    probes_on_topic: Mapped[int] = mapped_column(Integer, default=0)
    topic_started_secs: Mapped[float] = mapped_column(Float, default=0.0)
    # topic_index -> {"status": covered|skipped, "note": str}
    coverage: Mapped[dict] = mapped_column(JSON, default=dict)
    wrapping_up: Mapped[bool] = mapped_column(Boolean, default=False)
    end_reason: Mapped[str] = mapped_column(String(40), default="")

    connections: Mapped[int] = mapped_column(Integer, default=0)

    # Recruiter decision
    decision: Mapped[str | None] = mapped_column(String(20), nullable=True)
    decision_note: Mapped[str] = mapped_column(Text, default="")
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    interview: Mapped[Interview] = relationship(back_populates="sessions")


class Turn(Base):
    """One utterance. Candidate turns are the only evidence the evaluator may cite."""

    __tablename__ = "turns"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("candidate_sessions.id"), index=True)
    idx: Mapped[int] = mapped_column(Integer)
    role: Mapped[str] = mapped_column(String(20))  # interviewer | candidate
    text: Mapped[str] = mapped_column(Text)
    topic_index: Mapped[int] = mapped_column(Integer, default=0)
    interrupted: Mapped[bool] = mapped_column(Boolean, default=False)
    at_secs: Mapped[float] = mapped_column(Float, default=0.0)  # interview clock
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class TurnMetric(Base):
    """Voice-to-voice latency for one exchange, split by pipeline stage."""

    __tablename__ = "turn_metrics"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("candidate_sessions.id"), index=True)
    total_secs: Mapped[float] = mapped_column(Float)
    stt_secs: Mapped[float | None] = mapped_column(Float, nullable=True)
    llm_secs: Mapped[float | None] = mapped_column(Float, nullable=True)
    tts_secs: Mapped[float | None] = mapped_column(Float, nullable=True)
    breakdown: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class SessionEvent(Base):
    """Operational events: connects, reconnects, interruptions, nudges, errors."""

    __tablename__ = "session_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("candidate_sessions.id"), index=True)
    type: Mapped[str] = mapped_column(String(40), index=True)
    detail: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Evaluation(Base):
    __tablename__ = "evaluations"

    session_id: Mapped[str] = mapped_column(
        ForeignKey("candidate_sessions.id"), primary_key=True
    )
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending|running|done|failed
    model: Mapped[str] = mapped_column(String(80), default="")
    result: Mapped[dict] = mapped_column(JSON, default=dict)
    error: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


_settings = get_settings()
engine = create_async_engine(
    _settings.db_url,
    pool_pre_ping=True,  # Neon suspends idle computes; reconnect instead of failing
    pool_recycle=240,
    # Neon's pooled endpoint (PgBouncer) cannot keep asyncpg's prepared-statement cache.
    connect_args={"ssl": "require", "statement_cache_size": 0} if _settings.db_needs_ssl else {},
)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


async def init_db() -> None:
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


async def get_db() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        yield session
