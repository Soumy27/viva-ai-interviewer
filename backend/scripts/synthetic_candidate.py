"""A synthetic candidate: talks to a running server and times every reply.

It creates a short interview, joins over the same WebSocket as the browser, streams
spoken answers at real-time speed, and reports how long the candidate waits between
their last word and the interviewer's first sound. It can also drop the connection
part-way (--drop-after 2) to check that the interview resumes; kill and restart the
server at that moment to rehearse a redeploy.

Run it against a LOCAL server only: it creates an interview and uses your API quota.
macOS only (it uses `say` for the voice).

    DATABASE_URL=sqlite+aiosqlite:////tmp/bench.db RECRUITER_KEY=bench \\
        .venv/bin/uvicorn app.main:app --port 8799
    .venv/bin/python scripts/synthetic_candidate.py --url http://127.0.0.1:8799 --key bench
"""

from __future__ import annotations

import argparse
import asyncio
import json
import subprocess
import tempfile
import time
import wave
from pathlib import Path

import httpx
import numpy as np
from websockets.asyncio.client import connect

RATE, CHUNK = 16000, 512  # 32 ms, the same as the browser sends

ROLE = {
    "title": "Backend Engineer",
    "role_description": "Builds and runs Python services on Postgres.",
    "duration_mins": 5,
    "criteria": [
        {"name": "API design", "description": "Designs clear, safe APIs.", "weight": 1},
        {"name": "Debugging", "description": "Finds root causes methodically.", "weight": 1},
        {"name": "Databases", "description": "Understands indexes and queries.", "weight": 1},
    ],
}

# [[slnc N]] is a pause of N ms: two answers stop mid-sentence, as people do.
ANSWERS = [
    "I designed a payments A P I in Fast A P I. Every request carried an idempotency key, so a retry could never charge a customer twice.",
    "Could you repeat that please?",
    "We chose to store the keys in Postgres and [[slnc 1200]] not in Redis, because losing a key would mean a double charge. It cut duplicate charges to zero.",
    "Last year checkout slowed down every evening. I compared traces, found a query doing a full table scan, reproduced it on a copy, and added an index.",
    "The slow query went from four seconds to thirty milliseconds, and I added an alert on query time so we would notice it earlier.",
    "I use composite indexes that match the filter and the sort order, and I check the plan with explain analyze before and after.",
    "The trade off is slower writes, so I removed two unused indexes when I added that one.",
    "That is everything from my side, thank you.",
]


def speak(text: str, voice: str) -> np.ndarray:
    with tempfile.TemporaryDirectory() as d:
        aiff, wav = Path(d, "a.aiff"), Path(d, "a.wav")
        subprocess.run(["say", "-v", voice, "-o", str(aiff), text], check=True)
        subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", str(aiff), str(wav)],
                       check=True)
        with wave.open(str(wav)) as w:
            pcm = np.frombuffer(w.readframes(w.getnframes()), np.int16)
    loud = np.where(np.abs(pcm) > 300)[0]
    return pcm[loud[0]: loud[-1] + 1]  # trim, so "last word" is exact


class Candidate:
    def __init__(self, url: str):
        self.url = url
        self.ws = None
        self.queue = np.zeros(0, np.int16)  # speech still to be sent; silence otherwise
        self.last_audio = 0.0
        self.first_audio_after: float | None = None
        self.spoke_until = 0.0
        self.playing_until = 0.0
        self.ended = asyncio.Event()
        self.log: list[tuple[str, str]] = []

    async def join(self):
        for _ in range(60):  # like the browser, keep trying while the server restarts
            try:
                self.ws = await connect(self.url, max_size=None)
                break
            except OSError:
                await asyncio.sleep(0.5)
        self.tasks = [asyncio.create_task(self._mic()), asyncio.create_task(self._hear())]

    async def drop(self):
        for t in self.tasks:
            t.cancel()
        await self.ws.close()

    async def _mic(self):
        t0, n = time.perf_counter(), 0
        while True:
            part, self.queue = self.queue[:CHUNK], self.queue[CHUNK:]
            talking = len(part) > 0
            part = np.pad(part, (0, CHUNK - len(part)))
            await self.ws.send(part.astype(np.int16).tobytes())
            if talking:
                self.spoke_until = time.perf_counter()
                self.first_audio_after = None
            n += 1
            await asyncio.sleep(max(0, t0 + n * CHUNK / RATE - time.perf_counter()))

    async def _hear(self):
        async for m in self.ws:
            now = time.perf_counter()
            if isinstance(m, bytes):
                if not len(self.queue) and self.first_audio_after is None:
                    self.first_audio_after = now
                self.playing_until = max(now, self.playing_until) + len(m) / 2 / 24000
                continue
            d = json.loads(m)
            if d["type"] == "transcript":
                self.log.append((d["role"], d["text"]))
                print(f"   {d['role'][:4]}: {d['text'][:150]}", flush=True)
            elif d["type"] == "clear":
                self.playing_until = now
            elif d["type"] == "ended":
                self.ended.set()

    async def say(self, pcm: np.ndarray) -> float | None:
        """Speak, then return the seconds until the interviewer's first sound."""
        self.first_audio_after, self.queue = None, pcm
        while len(self.queue):
            await asyncio.sleep(0.02)
        for _ in range(750):
            if self.first_audio_after is not None or self.ended.is_set():
                break
            await asyncio.sleep(0.02)
        return self.first_audio_after - self.spoke_until if self.first_audio_after else None

    async def listen(self):
        """Wait until the interviewer has finished speaking."""
        give_up = time.perf_counter() + 60
        while not self.ended.is_set():
            if time.perf_counter() > max(give_up, self.playing_until + 1):
                raise SystemExit("The interviewer said nothing for 60 s")
            if self.playing_until and time.perf_counter() > self.playing_until + 0.5:
                return
            await asyncio.sleep(0.05)


async def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--url", default="http://127.0.0.1:8799")
    p.add_argument("--key", default="bench")
    p.add_argument("--voice", default="Aman")
    p.add_argument("--drop-after", type=int, default=0, help="drop the connection after this answer")
    a = p.parse_args()
    if not a.url.startswith(("http://127.0.0.1", "http://localhost")):
        p.error("local servers only")
    clips = [speak(t, a.voice) for t in ANSWERS]
    head = {"X-Recruiter-Key": a.key}
    async with httpx.AsyncClient(base_url=a.url, timeout=90) as http:
        iv = (await http.post("/api/interviews", json=ROLE, headers=head)).raise_for_status().json()
        s = (await http.post(f"/api/public/interviews/{iv['id']}/sessions",
                             json={"name": "Test Candidate", "consent": True})).raise_for_status().json()
        ws = a.url.replace("http", "ws", 1) + f"/ws/interview/{s['session_id']}?token={s['token']}"
        c = Candidate(ws)
        await c.join()
        await asyncio.sleep(1)
        waits = []
        for i, clip in enumerate(clips, 1):
            await c.listen()
            if c.ended.is_set():
                break
            w = await c.say(clip)
            print(f"{i}. waited {w:.2f} s" if w else f"{i}. no reply", flush=True)
            if w:
                waits.append(w)
            if i == a.drop_after:
                print("-- dropping the connection --", flush=True)
                await c.drop()
                await asyncio.sleep(2)
                c = Candidate(ws)
                await c.join()
                await asyncio.sleep(1)
        try:
            await asyncio.wait_for(c.ended.wait(), 25)
        except TimeoutError:
            print("(interview did not close by itself)")
        await c.drop()
        waits.sort()
        print(f"\nreplies {len(waits)} | median {waits[len(waits) // 2]:.2f} s | slowest {waits[-1]:.2f} s")
        for _ in range(45):
            d = (await http.get(f"/api/sessions/{s['session_id']}", headers=head)).json()
            if (d["evaluation"] or {}).get("status") in ("done", "failed"):
                break
            await asyncio.sleep(2)
        r = (d["evaluation"] or {}).get("result") or {}
        print(json.dumps({"session": s["session_id"], "end_reason": d["end_reason"],
                          "topics": d["coverage"], "server_latency": d["latency"],
                          "score": r.get("overall_score"), "recommendation": r.get("recommendation"),
                          "review": r.get("review_reasons")}, indent=1))


if __name__ == "__main__":
    asyncio.run(main())
