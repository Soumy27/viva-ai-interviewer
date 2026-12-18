"""When has the candidate finished speaking?

Two numbers measured against Gnani's streaming STT shape this file: its final
transcript lands 0.7-0.9 s after the last word, and there are no partial results
before it. So nothing useful can start sooner than that, and anything slower is wasted.

The rule: answer as soon as the transcript of the latest speech is in, unless the
words stop mid-sentence ("...in Postgres and"), in which case wait for the rest.

This replaced Pipecat's Smart Turn audio model. One check costs ~50 ms of CPU on a
laptop, which Render's free 0.1-CPU instance stretches to roughly a second, and it
still called that example a finished answer.
"""

from __future__ import annotations

import asyncio
import re
import time

from pipecat.frames.frames import (
    Frame,
    TranscriptionFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.turns.user_stop.base_user_turn_stop_strategy import BaseUserTurnStopStrategy

# Words people rarely end an answer on. Gnani's transcripts have no punctuation, so the
# last word is the best hint that more is coming.
_UNFINISHED = re.compile(
    r"\b(and|but|or|because|if|the|a|an|to|of|with|for|from|into|which|when|while|where|"
    r"um+|uh+|er+m?|hmm+|like|my|our|their|is|was|were|are|then|also|by|as|than|we|i)\W*$",
    re.IGNORECASE,
)


def sounds_unfinished(text: str) -> bool:
    return bool(_UNFINISHED.search(text or ""))


class TranscriptTurnStop(BaseUserTurnStopStrategy):
    """Ends the turn on silence plus a transcript that covers the latest speech."""

    # A final that arrives sooner than this after the last word belongs to an earlier
    # segment (Gnani splits at short pauses); the one that matters is still on its way.
    FRESH_AFTER_SECS = 0.5
    # If that transcript never comes, go ahead with what we have.
    LOST_TRANSCRIPT_SECS = 1.8

    def __init__(self, *, silence_secs: float = 0.8, unfinished_secs: float = 2.2, **kwargs):
        super().__init__(**kwargs)
        self._silence_secs = silence_secs
        self._unfinished_secs = unfinished_secs
        self._speaking = False
        self._speech_end: float | None = None
        self._text = ""
        self._fresh = False
        self._timer: asyncio.Task | None = None
        self._speech_start: float | None = None
        self._spoken_secs = 0.0

    def take_spoken_secs(self) -> float:
        """Seconds of speech heard since the last call. An answer with plenty of speech and
        no transcript was lost on the way; a cough is not worth mentioning."""
        spoken, self._spoken_secs = self._spoken_secs, 0.0
        return spoken

    @property
    def requires_vad(self) -> bool:
        return True

    async def handle_user_turn_started(self):
        # `_speaking` describes the person, not the turn, so it is never reset here.
        await self._reset()

    async def handle_user_turn_stopped(self):
        await self._reset()

    async def cleanup(self):
        await super().cleanup()
        await self._cancel_timer()

    async def process_frame(self, frame: Frame):
        if isinstance(frame, VADUserStartedSpeakingFrame):
            self._speaking, self._fresh = True, False
            self._speech_start = frame.timestamp - frame.start_secs
            await self._cancel_timer()
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            self._speaking, self._fresh = False, False
            self._speech_end = frame.timestamp - frame.stop_secs
            if self._speech_start is not None:
                self._spoken_secs += max(0.0, self._speech_end - self._speech_start)
                self._speech_start = None
            await self._arm()
        elif isinstance(frame, TranscriptionFrame):
            self._text = f"{self._text} {frame.text}".strip()
            if self._speaking:
                return
            if self._speech_end is None:  # speech too quiet for the VAD: only the text tells us
                self._speech_end, self._fresh = time.time() - self.FRESH_AFTER_SECS, True
            elif time.time() - self._speech_end >= self.FRESH_AFTER_SECS:
                self._fresh = True
            await self._arm()

    async def _arm(self):
        """(Re)start the countdown to the end of the turn, measured from the last word."""
        await self._cancel_timer()
        if not self._text or self._speech_end is None:
            return
        if sounds_unfinished(self._text):
            wait = self._unfinished_secs
        else:
            wait = self._silence_secs if self._fresh else self.LOST_TRANSCRIPT_SECS
        delay = self._speech_end + wait - time.time()
        if delay <= 0:
            await self.report_user_turn_stopped()
            return
        self._timer = self.task_manager.create_task(self._finish_after(delay), f"{self}::finish")

    async def _finish_after(self, delay: float):
        await asyncio.sleep(delay)
        self._timer = None
        await self.report_user_turn_stopped()

    async def _cancel_timer(self):
        if self._timer:
            timer, self._timer = self._timer, None
            await self.task_manager.cancel_task(timer)

    async def _reset(self):
        self._text, self._fresh, self._speech_end = "", False, None
        await self._cancel_timer()
