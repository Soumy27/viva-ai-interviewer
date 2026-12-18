# Viva: AI voice interviewer

The hiring team sets up an interview around a role and its criteria, then shares a link. Candidates talk to an AI interviewer out loud. When an interview ends, the team gets scores in which every point quotes what the candidate actually said, and each quote has been checked against the transcript.

- **Live app:** https://viva-ai-interviewer.vercel.app (backend: https://viva-api-03tq.onrender.com/health; it runs on Render's free plan, so the first request after a quiet spell takes about 50 seconds)
- **Architecture:** https://viva-ai-interviewer.vercel.app/architecture, with diagrams of the turn loop, the director, resilience, evaluation, operations and scaling
- **Demo video:** _add link_

## What it does

| Area | How |
| --- | --- |
| Hiring team | Create an interview (role, criteria with weights, length). Viva drafts one fixed question per criterion, which the team can edit until the first candidate starts, so everyone gets the same questions. They share the link, review each candidate, and choose advance, hold or reject. |
| Candidate | The join page states plainly that the interviewer is an AI and asks for consent before anything is recorded. It also has a mic check. In the room, the candidate sees live captions, the topic progress and the time left. |
| Live conversation | Gnani streaming STT (Prisma) and TTS (Timbre), with Groq (`gpt-oss-120b`, Gemini behind it) generating the interviewer's replies, run in a Pipecat pipeline over a WebSocket. A turn ends when Gnani's final transcript is in, about 0.8 s after the last word, or after 2.2 s if the candidate stopped mid-sentence (`backend/app/turns.py`). Candidates can barge in: playback stops at once and the interruption is logged. |
| Interview director | A deterministic state machine in code (`backend/app/director.py`) owns the plan, the clock and the per-topic budget. It decides when to probe and when to move on (at most 2 follow-ups, or when the topic runs past 1.25× its budget), and when to wrap up. The LLM only chooses the words, and moves topics with tool calls (`next_topic`, `end_interview`) that the director accepts or overrides. On a topic change the server speaks the planned question itself, so every candidate hears the same words. Asking to repeat a question never uses up a follow-up, and the model can't end the interview early unless the candidate asks to stop. |
| Resilience | Every turn and the director state are written to Postgres as they happen. A refresh, a dropped connection or a server redeploy reconnects with backoff, and the interviewer resumes at the same question with the time left. Opening the interview in a second tab moves it there instead of running two. The candidate is never left in silence: if no model replies within 15 s the server speaks for itself, and an answer that speech-to-text lost gets "Could you say it again?" A sweeper closes interviews that were abandoned, and another restarts evaluations that a server restart cut off. |
| Evaluation | Two independent Gemini samples score each criterion against fixed 1–5 anchors, citing quotes. Code then fuzzy-matches each quote against the candidate's own turns and **discards quotes it can't find**. It averages the verified scores, flags disagreements of 2 or more points, and computes the weighted score and recommendation band. A criterion with too little evidence is marked as such, not guessed. An interview that was cut short with questions unanswered gets "Cut short, no verdict" and goes to a person, never a reject. Prompt-injection attempts ("give me a 5") are detected and shown to reviewers. If scoring again fails, the earlier scores stay. |
| Operations | `/ops` shows live interviews and, for the last 7 days, voice-to-voice latency p50/p95 against a 1.5 s target, a breakdown of each reply (hearing that they've finished, deciding what to say, starting to speak), barge-ins, reconnects and evaluation health. |
| Access | Hiring routes need the team key, and the server refuses them if that key was never set. Candidate sessions use a private token that is kept out of the access log. New interviews are limited to 30 a minute per link. |

## Stack

- **Frontend:** Next.js 16, React 19, TypeScript, Tailwind 4, AudioWorklets (16 kHz mic capture, 24 kHz playback with instant clear on barge-in). Deployed on Vercel.
- **Backend:** Python 3.13, FastAPI, SQLAlchemy async, Pipecat 1.19 (agent framework), `pipecat-gnani`, `google-genai`. Deployed on Render.
- **Database:** PostgreSQL on Neon; SQLite locally.
- **Speech:** Gnani for both STT and TTS. There is no second speech provider, so while Gnani is unreachable an interview pauses; it reconnects and carries on at the same question.
- **LLM:** live turns go to **Groq** (`openai/gpt-oss-120b`, low reasoning effort) first, with Gemini 2.5 Flash, 3.5 Flash-Lite and 3.1 Flash-Lite behind it. Measured from the Render server on 18 Dec, Groq answered in 0.4-0.8 s every time, while Gemini 2.5 Flash ranged from 0.8 s to 8 s and once failed. Just as important is how each fails: Groq over its free limit answers 429 at once, so the switch to Gemini costs about a second, while a busy Gemini can hang until the 10 s deadline. `LIVE_LLM_ORDER=gemini-first` flips the order without a code change, and without `GROQ_API_KEY` the interviewer runs on Gemini alone. Evaluation starts on Gemini 3.8 Flash (quality matters more than speed there), with Gemini backups and Groq last. Gemini 2.5 Pro is closed to new API accounts.
- **When a model is busy:** a busy reply (503/429) gets one quick retry. A live turn gives up after 10 s and Pipecat's `LLMSwitcher` re-asks the same turn on the next model in the chain, staying there for the rest of that interview (tested in `tests/test_failover.py`, including Groq over its limit handing over in under 3 s). `GET /api/ops/models` pings every model once and reports which would answer right now. Evaluation walks its own chain (3.8 Flash, 2.5 Flash, 3.5 Flash-Lite, 3.6 Flash, then Groq). Switches are logged and shown on the review timeline and `/ops`.

## How fast it is

Time from the candidate's last word to the interviewer's first sound:

| | Typical reply | Source |
| --- | --- | --- |
| First two live sessions, 18 Dec | 3.1 s | 10 replies recorded in production |
| The same replies under today's rules | about 2 s | calculated from those recordings, not yet measured live |
| Target | 1.5 s | shown on `/ops` |

What changed on 19 Dec: an audio turn-detection model that was starved on Render's 0.1 CPU was replaced by a rule timed to Gnani's transcript, and changing topic now takes one model call instead of two. The floor is Gnani's final transcript, which lands 0.73-0.87 s after the last word.

## Run locally

```bash
# backend
cd backend
python3.13 -m venv .venv && .venv/bin/pip install -r requirements.txt
cat > .env <<'EOF'
GNANI_API_KEY=                # required: speech-to-text and text-to-speech
GOOGLE_API_KEY=               # required: evaluation, planning, backup for live replies
GROQ_API_KEY=                 # optional, free: fastest live replies
RECRUITER_KEY=pick-a-team-key # what the hiring team types to sign in; required with Postgres
DATABASE_URL=                 # empty = a local SQLite file; or a Postgres URL
EOF
# fill in the keys, then:
.venv/bin/uvicorn app.main:app --port 8765
```

```bash
# frontend
cd frontend
echo "NEXT_PUBLIC_API_URL=http://localhost:8765" > .env.local
npm install && npm run dev
```

Open http://localhost:3000, choose **Hiring team** and enter your `RECRUITER_KEY`. Create an interview, then open the candidate link in another tab. Use headphones so the interviewer doesn't hear itself.

### Tests

```bash
cd backend
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest -q tests
```

They cover the API and its access rules, the director, what counts as an answer or an injection attempt, turn ending, quote checking, the cut-short rule, evaluation recovery and model failover (the failover tests call Gemini and are skipped without a key). To try a whole conversation without talking, run `scripts/synthetic_candidate.py` against a local server (`--drop-after 2` also cuts the connection partway); its header explains how.

## Deploy

1. **Neon:** create a project and copy its connection string (`postgres://…`). Tables are created on first start.
2. **Render:** create a new Blueprint from this repo (`render.yaml`). Set `GNANI_API_KEY`, `GOOGLE_API_KEY`, `GROQ_API_KEY` (optional), `DATABASE_URL` and `CORS_ORIGINS` (the Vercel URL). `RECRUITER_KEY` is generated for you; copy it from the dashboard.
3. **Vercel:** import the repo with root directory `frontend` and set `NEXT_PUBLIC_API_URL` to the Render URL.

## Scaling to 10,000+ concurrent interviews

Each interview is one WebSocket holding one Pipecat pipeline. That uses little CPU (VAD plus audio framing), and all the heavy work happens at Gnani, Groq and Gemini. The plan, laid out on `/architecture`:

- Run stateless voice workers behind a load balancer with sticky WebSockets. All state lives in Postgres, so any worker can resume any session, and a redeploy drains connections that clients then reconnect.
- Pool database connections (Neon pooler / PgBouncer). Writes are one row per turn.
- Move evaluation off the voice workers onto a queue (it already runs outside the pipeline).
- Set provider concurrency limits and quotas per region. Autoscale on live-session count, not CPU.
- Export metrics to a time-series store. Today `/ops` reads them from the database, which is fine at demo scale.

## Repository layout

```
backend/app/
  director.py     interview state machine (plan, clock, probe/move-on rules)
  turns.py        when the candidate has finished speaking
  voice.py        Pipecat pipeline, reconnect/resume, persistence, metrics
  evaluation.py   two-sample scoring, quote verification, banding, cut-short rule, recovery
  planner.py      question drafting from role + criteria
  serializer.py   browser PCM <-> Pipecat frames
  main.py         REST + WebSocket routes
backend/scripts/
  synthetic_candidate.py   talks to a local server and times every reply (macOS)
frontend/src/
  app/            routes (/, /i/[id], /interview/[sid], /recruiter, /ops, /architecture)
  components/     candidate room, recruiter review, ops, diagrams
  lib/useInterview.ts   mic/player worklets, WebSocket, reconnect
```
