"""The HTTP API, against a throwaway database."""

import logging
from datetime import timedelta
from types import SimpleNamespace as NS

import httpx
import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import evaluation, main, voice
from app.config import Settings
from app.db import Base, CandidateSession, Evaluation, Interview, Turn, get_db, utcnow

CRIT = [{"id": "a", "name": "APIs", "weight": 1}, {"id": "b", "name": "SQL", "weight": 1}]
PLAN = [{"criterion_id": c["id"], "question": f"Question {c['id']}?", "probe_hints": []} for c in CRIT]


@pytest.fixture
async def env(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/t.db")
    async with engine.begin() as c:
        await c.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def db():
        async with maker() as s:
            yield s

    monkeypatch.setitem(main.app.dependency_overrides, get_db, db)
    monkeypatch.setattr(main, "settings", NS(recruiter_key="team", recruiter_key_ok=True))
    monkeypatch.setattr(voice, "SessionLocal", maker)
    monkeypatch.setattr(evaluation, "SessionLocal", maker)
    async with maker() as s:
        s.add(Interview(id="iv", title="Engineer", criteria=CRIT, plan=PLAN))
        await s.commit()
    transport = httpx.ASGITransport(app=main.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://t", headers={"X-Recruiter-Key": "team"}) as http:
        yield http, maker
    await engine.dispose()


START = "/api/public/interviews/iv/sessions"


@pytest.mark.asyncio
async def test_hiring_routes_need_the_key(env):
    http, _ = env
    for path in ("/api/interviews", "/api/interviews/iv", "/api/sessions/x", "/api/ops", "/api/ops/models"):
        assert (await http.get(path, headers={"X-Recruiter-Key": "wrong"})).status_code == 401, path
    assert (await http.get("/api/interviews")).status_code == 200


def test_a_server_without_its_own_key_is_closed_not_open():
    pg = "postgresql://u:p@host/db"
    assert not Settings(_env_file=None, recruiter_key="change-me", database_url=pg).recruiter_key_ok
    assert not Settings(_env_file=None, recruiter_key=" ", database_url="").recruiter_key_ok
    assert Settings(_env_file=None, recruiter_key="real", database_url=pg).recruiter_key_ok


@pytest.mark.asyncio
async def test_starting_needs_consent_and_a_real_name(env):
    http, _ = env
    assert (await http.post(START, json={"name": "Asha", "consent": False})).status_code == 400
    assert (await http.post(START, json={"name": "   ", "consent": True})).status_code == 422
    s = (await http.post(START, json={"name": " Asha ", "consent": True})).json()
    ok = await http.get(f"/api/public/sessions/{s['session_id']}", params={"token": s["token"]})
    assert ok.json()["candidate_name"] == "Asha"
    for bad in ("nope", "\u00e9"):
        assert (await http.get(f"/api/public/sessions/{s['session_id']}", params={"token": bad})).status_code == 404


@pytest.mark.asyncio
async def test_one_link_cannot_start_endless_interviews(env, monkeypatch):
    http, _ = env
    monkeypatch.setattr(main, "MAX_STARTS_PER_MINUTE", 2)
    codes = [(await http.post(START, json={"name": "A", "consent": True})).status_code for _ in range(3)]
    assert codes == [200, 200, 429]


@pytest.mark.asyncio
async def test_questions_are_fixed_once_a_candidate_starts(env):
    http, maker = env
    url = "/api/interviews/iv/plan"
    assert (await http.put(url, json=[])).status_code == 400
    assert (await http.put(url, json=[PLAN[0], PLAN[0]])).status_code == 400
    edited = [{**PLAN[0], "question": "A better question?"}, PLAN[1]]
    assert (await http.put(url, json=edited)).json()["plan"][0]["question"] == "A better question?"
    async with maker() as s:
        s.add(CandidateSession(id="s", interview_id="iv", candidate_name="A", status="in_progress", started_at=utcnow()))
        await s.commit()
    assert (await http.put(url, json=PLAN)).status_code == 409


@pytest.mark.asyncio
async def test_operations_counts_only_the_last_week(env):
    http, maker = env
    async with maker() as s:
        for sid, age in (("new", 0), ("old", 30)):
            when = utcnow() - timedelta(days=age)
            s.add(CandidateSession(id=sid, interview_id="iv", candidate_name=sid, status="completed", created_at=when))
            s.add(Turn(session_id=sid, idx=0, role="candidate", text="x", created_at=when))
            s.add(Evaluation(session_id=sid, status="done", updated_at=when, result={"needs_human_review": True}))
        await s.commit()
    d = (await http.get("/api/ops")).json()
    assert d["sessions"] == {"completed": 1} and d["evaluations"] == {"done": 1}
    assert d["quality"]["turns_total"] == 1 and d["quality"]["evaluations_needing_review"] == 1


@pytest.mark.asyncio
async def test_a_lost_call_is_saved_as_lost_before_it_is_scored(env):
    _, maker = env
    gone = utcnow() - timedelta(hours=1)
    async with maker() as s:
        for sid in ("answered", "silent"):
            s.add(CandidateSession(id=sid, interview_id="iv", candidate_name=sid, status="in_progress", last_seen_at=gone))
            for i in range(3):
                s.add(Turn(session_id=sid, idx=i, role="interviewer", text="Are you there?"))
        s.add(CandidateSession(id="back", interview_id="iv", candidate_name="b", status="in_progress", last_seen_at=utcnow()))
        s.add(Turn(session_id="answered", idx=3, role="candidate", text="I built an API"))
        await s.commit()
    assert await voice.close_abandoned() == ["answered"]
    async with maker() as s:
        a = await s.get(CandidateSession, "answered")
        assert (a.status, a.end_reason) == ("completed", "connection_lost")
        assert (await s.get(CandidateSession, "silent")).status == "abandoned"
        assert (await s.get(CandidateSession, "back")).status == "in_progress"


@pytest.mark.asyncio
async def test_scoring_again_while_models_are_down_keeps_the_old_scores(env, monkeypatch):
    _, maker = env

    async def down(*a, **k):
        raise RuntimeError("503 busy")

    monkeypatch.setattr(evaluation, "_sample", down)
    monkeypatch.setattr(evaluation, "background_client", lambda: None)
    monkeypatch.setattr(evaluation, "background_groq", lambda: None)
    async with maker() as s:
        for sid in ("scored", "new"):
            s.add(CandidateSession(id=sid, interview_id="iv", candidate_name=sid, status="completed"))
            s.add(Turn(session_id=sid, idx=0, role="candidate", text="I built an API with idempotency keys"))
        s.add(Evaluation(session_id="scored", status="done", model="m", result={"overall_score": 4}))
        await s.commit()
    await evaluation.evaluate_session("scored")
    await evaluation.evaluate_session("new")
    async with maker() as s:
        kept, new = await s.get(Evaluation, "scored"), await s.get(Evaluation, "new")
    assert kept.status == "done" and kept.result == {"overall_score": 4} and "earlier scores" in kept.error
    assert new.status == "failed" and "503" in new.error


def test_tokens_stay_out_of_the_access_log():
    r = logging.LogRecord("uvicorn.access", 20, "", 0, '%s - "%s %s HTTP/%s" %d',
                          ("1.2.3.4", "GET", "/api/public/sessions/x?token=SECRET&a=1", "1.1", 200), None)
    main.HideTokens().filter(r)
    assert "SECRET" not in r.getMessage() and "token=***&a=1" in r.getMessage()


@pytest.mark.asyncio
async def test_the_whole_call_pipeline_can_be_built(env, monkeypatch):
    """No network: stops at the point where the finished pipeline would start running."""
    _, maker = env

    class Built(Exception):
        pass

    def stop(pipeline, *a, **k):
        raise Built

    class Socket:
        async def accept(self):
            pass

    monkeypatch.setattr(voice, "PipelineWorker", stop)
    monkeypatch.setattr(voice, "settings", voice.settings.model_copy(
        update={"gnani_api_key": "k", "google_api_key": "k", "groq_api_key": "k"}))
    async with maker() as s:
        s.add(CandidateSession(id="call", interview_id="iv", candidate_name="A", status="consented", token="t"))
        await s.commit()
    with pytest.raises(Built):
        await voice.run_interview(Socket(), "call", "t")
