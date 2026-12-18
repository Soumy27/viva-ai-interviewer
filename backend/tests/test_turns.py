"""Turn taking, against the timings measured from Gnani's STT (final text 0.7-0.9 s after speech)."""

import asyncio
import time

import pytest
from pipecat.frames.frames import TranscriptionFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame

from app.turns import TranscriptTurnStop, sounds_unfinished


class Tasks:
    def create_task(self, coro, name=None):
        return asyncio.create_task(coro)

    async def cancel_task(self, task, timeout=None):
        task.cancel()


class Probe(TranscriptTurnStop):
    """Records when the turn ends instead of telling a pipeline."""

    def __init__(self):
        super().__init__(silence_secs=0.8, unfinished_secs=2.2)
        self.ended_at = None

    @property
    def task_manager(self):
        return Tasks()

    async def report_user_turn_stopped(self, **kw):
        self.ended_at = self.ended_at or time.time()


async def stop(p):
    """The VAD reports silence 0.2 s after the last word. Returns the time of that word."""
    now = time.time()
    await p.process_frame(VADUserStoppedSpeakingFrame(stop_secs=0.2, timestamp=now))
    return now - 0.2


def text(t):
    return TranscriptionFrame(text=t, user_id="", timestamp="")


async def wait_end(p, limit=3):
    t = time.time()
    while p.ended_at is None and time.time() - t < limit:
        await asyncio.sleep(0.01)
    return p.ended_at


def test_sounds_unfinished():
    assert sounds_unfinished("we chose to store the keys in postgres and")
    assert sounds_unfinished("the main trade off was um")
    assert not sounds_unfinished("that cut the database load by half")
    assert not sounds_unfinished("yes i can hear you")


@pytest.mark.asyncio
async def test_finished_answer_is_answered_as_soon_as_its_transcript_lands():
    p = Probe()
    await p.process_frame(VADUserStartedSpeakingFrame())
    end = await stop(p)
    await asyncio.sleep(0.6)
    await p.process_frame(text("i added an index and it went to thirty milliseconds"))
    assert 0.75 <= await wait_end(p) - end <= 0.95


@pytest.mark.asyncio
async def test_mid_sentence_pause_waits_and_resuming_keeps_one_turn():
    p = Probe()
    await p.process_frame(VADUserStartedSpeakingFrame())
    await stop(p)
    await asyncio.sleep(0.6)
    await p.process_frame(text("we store the keys in postgres and"))
    await asyncio.sleep(0.7)
    assert p.ended_at is None, "must not answer a half-finished sentence"
    await p.process_frame(VADUserStartedSpeakingFrame())
    await asyncio.sleep(1.2)
    assert p.ended_at is None, "must not answer while they are speaking"
    end = await stop(p)
    await asyncio.sleep(0.6)
    await p.process_frame(text("not in redis"))
    assert await wait_end(p) - end <= 0.95


@pytest.mark.asyncio
async def test_transcript_of_an_earlier_segment_does_not_end_the_turn():
    p = Probe()
    await p.process_frame(VADUserStartedSpeakingFrame())
    end = await stop(p)
    await asyncio.sleep(0.1)  # too soon to be about the words just spoken
    await p.process_frame(text("first half"))
    await asyncio.sleep(0.8)
    assert p.ended_at is None
    await p.process_frame(text("second half"))
    assert 1.0 <= await wait_end(p) - end <= 1.3
