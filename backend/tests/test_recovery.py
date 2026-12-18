"""Evaluations cut off by a server restart are picked up again, and not forever."""

from datetime import timedelta

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import evaluation
from app.db import Base, CandidateSession, Evaluation, Interview, SessionEvent, utcnow

OLD = timedelta(minutes=30)


@pytest.fixture
async def db(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/t.db")
    async with engine.begin() as c:
        await c.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(evaluation, "SessionLocal", maker)
    started = []
    monkeypatch.setattr(evaluation, "schedule_evaluation", started.append)
    async with maker() as s:
        s.add(Interview(id="iv", title="t"))
        for sid in ("stuck", "fresh", "done", "norow", "hopeless"):
            s.add(CandidateSession(id=sid, interview_id="iv", candidate_name=sid, status="completed",
                                   ended_at=utcnow() - OLD))
        s.add(Evaluation(session_id="stuck", status="running", updated_at=utcnow() - OLD))
        s.add(Evaluation(session_id="fresh", status="running"))
        s.add(Evaluation(session_id="done", status="done", updated_at=utcnow() - OLD))
        s.add(Evaluation(session_id="hopeless", status="running", updated_at=utcnow() - OLD))
        for n in range(evaluation.MAX_RETRIES):
            s.add(SessionEvent(session_id="hopeless", type="evaluation_retry", detail={"n": n}))
        await s.commit()
    yield maker, started
    await engine.dispose()


@pytest.mark.asyncio
async def test_recovers_only_what_was_lost(db):
    maker, started = db
    assert await evaluation.recover_evaluations() == 2
    assert sorted(started) == ["norow", "stuck"]
    async with maker() as s:
        assert (await s.get(Evaluation, "hopeless")).status == "failed"  # shows "Try again" to the team
        assert (await s.get(Evaluation, "done")).status == "done"
