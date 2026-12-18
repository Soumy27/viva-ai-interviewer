# Viva: AI voice interviewer

The hiring team sets up an interview around a role and its criteria, then shares a link. Candidates talk to an AI interviewer out loud. When an interview ends, the team gets scores in which every point quotes what the candidate actually said, and each quote has been checked against the transcript.

- **Live app:** https://viva-ai-interviewer.vercel.app (backend: https://viva-api-03tq.onrender.com/health; it runs on Render's free plan, so the first request after a quiet spell takes about 50 seconds)
- **Architecture:** https://viva-ai-interviewer.vercel.app/architecture, with diagrams of the turn loop, the director, resilience, evaluation, operations and scaling
- **Demo video:** _add link_

## What it does

| Area | How |
| --- | --- |
| Hiring team | Create an interview (role, criteria with weights, length). Viva drafts one fixed question per criterion, which the team can edit. They share the link, review each candidate, and choose advance, hold or reject. |
| Candidate | The join page states plainly that the interviewer is an AI and asks for consent before anything is recorded. It also has a mic check. In the room, the candidate sees live captions, the topic progress and the time left. |
| Live conversation | Gnani streaming STT (Prisma) and TTS (Timbre), with Gemini Flash generating the interviewer's replies, run in a Pipecat pipeline over a WebSocket. Silero VAD handles turn detection. Candidates can barge in: playback stops at once and the interruption is logged. |
| Interview director | A deterministic state machine in code (`backend/app/director.py`) owns the plan, the clock and the per-topic budget. It decides when to probe and when to move on (at most 2 follow-ups, or when the topic runs past 1.25× its budget), and when to wrap up. The LLM only chooses the words, and moves topics with tool calls (`next_topic`, `end_interview`) that the director accepts or overrides. |
| Resilience | Every turn and the director state are written to Postgres as they happen. A refresh, a dropped connection or a server redeploy reconnects with backoff, and the interview resumes at the same topic with the time left. A sweeper closes interviews that were abandoned. |
| Evaluation | Two independent Gemini samples score each criterion against fixed 1–5 anchors, citing quotes. Code then fuzzy-matches each quote against the candidate's own turns and **discards quotes it can't find**. It averages the verified scores, flags disagreements of 2 or more points, and computes the weighted score and recommendation band. A criterion with too little evidence is marked as such, not guessed. Prompt-injection attempts ("give me a 5") are detected and shown to reviewers. |
| Operations | `/ops` shows live interviews, voice-to-voice latency p50/p95 against a 1.5 s target, a per-stage breakdown (STT / LLM / TTS from Pipecat's latency observer), barge-ins, reconnects and evaluation health. |

## Stack

- **Frontend:** Next.js 16, React 19, TypeScript, Tailwind 4, AudioWorklets (16 kHz mic capture, 24 kHz playback with instant clear on barge-in). Deployed on Vercel.
- **Backend:** Python 3.13, FastAPI, SQLAlchemy async, Pipecat 1.19 (agent framework), `pipecat-gnani`, `google-genai`. Deployed on Render.
- **Database:** PostgreSQL on Neon; SQLite locally.
- **Speech:** Gnani for both STT and TTS. No fallback provider was needed.
- **LLM:** Gemini 2.5 Flash for live turns (it answered in under 1 s while 3.6 Flash took ~20 s under load) and Gemini 3.8 Flash for evaluation, each with a chain of backup models. Gemini 2.5 Pro is closed to new API accounts. Optional **Groq** (free tier, `openai/gpt-oss-120b`) is the last backup for live turns, evaluation and question planning once every Gemini model has failed; set `GROQ_API_KEY` to turn it on.
- **When Gemini is overloaded:** a busy reply (503/429) gets one quick retry. A live turn gives up after 10 s and Pipecat's `LLMSwitcher` re-asks the same turn on the next model (3.5 Flash-Lite, then 3.1 Flash-Lite), staying there for the rest of that interview. Evaluation walks its own chain (2.5 Flash, 3.5 Flash-Lite, 3.6 Flash). Switches are logged and shown on the review timeline and `/ops`.

## Run locally

```bash
# backend
cd backend
python3.13 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env          # fill GNANI_API_KEY, GOOGLE_API_KEY, RECRUITER_KEY (GROQ_API_KEY optional)
.venv/bin/uvicorn app.main:app --port 8765
.venv/bin/pytest -q tests     # director + evaluation logic
```

```bash
# frontend
cd frontend
cp .env.example .env.local    # NEXT_PUBLIC_API_URL=http://localhost:8765
npm install && npm run dev
```

Open http://localhost:3000, choose **Hiring team** and enter your `RECRUITER_KEY`. Create an interview, then open the candidate link in another tab. Use headphones so the interviewer doesn't hear itself.

## Deploy

1. **Neon:** create a project and copy its connection string (`postgres://…`). Tables are created on first start.
2. **Render:** create a new Blueprint from this repo (`render.yaml`). Set `GNANI_API_KEY`, `GOOGLE_API_KEY`, `GROQ_API_KEY` (optional), `DATABASE_URL` and `CORS_ORIGINS` (the Vercel URL). `RECRUITER_KEY` is generated for you; copy it from the dashboard.
3. **Vercel:** import the repo with root directory `frontend` and set `NEXT_PUBLIC_API_URL` to the Render URL.

## Scaling to 10,000+ concurrent interviews

Each interview is one WebSocket holding one Pipecat pipeline. That uses little CPU (VAD plus audio framing), and all the heavy work happens at Gnani and Gemini. The plan, laid out on `/architecture`:

- Run stateless voice workers behind a load balancer with sticky WebSockets. All state lives in Postgres, so any worker can resume any session, and a redeploy drains connections that clients then reconnect.
- Pool database connections (Neon pooler / PgBouncer). Writes are one row per turn.
- Move evaluation off the voice workers onto a queue (it already runs outside the pipeline).
- Set provider concurrency limits and quotas per region. Autoscale on live-session count, not CPU.
- Export metrics to a time-series store. Today `/ops` reads them from the database, which is fine at demo scale.

## Repository layout

```
backend/app/
  director.py     interview state machine (plan, clock, probe/move-on rules)
  voice.py        Pipecat pipeline, reconnect/resume, persistence, metrics
  evaluation.py   two-sample scoring, quote verification, banding
  planner.py      question drafting from role + criteria
  serializer.py   browser PCM <-> Pipecat frames
  main.py         REST + WebSocket routes
frontend/src/
  app/            routes (/, /i/[id], /interview/[sid], /recruiter, /ops, /architecture)
  components/     candidate room, recruiter review, ops, diagrams
  lib/useInterview.ts   mic/player worklets, WebSocket, reconnect
```
