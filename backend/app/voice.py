"""Live interview: one Pipecat pipeline per candidate WebSocket.

mic PCM -> Gnani STT -> user turn aggregator (Silero VAD, turns.py, barge-in)
        -> StateSync (director rewrites the system prompt) -> LLM (Groq, Gemini behind it)
        -> Gnani TTS -> speaker PCM -> assistant turn aggregator

Every finished turn and the director state are written to the database at once,
so a refresh, dropped network or server redeploy resumes where it stopped.
"""

from __future__ import annotations

import asyncio
import re
import secrets
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

from fastapi import WebSocket
from loguru import logger
from pipecat.adapters.llm.schemas.function_schema import FunctionSchema
from pipecat.adapters.llm.schemas.tools_schema import ToolsSchema
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    EndFrame,
    Frame,
    FunctionCallResultProperties,
    LLMContextFrame,
    LLMRunFrame,
    LLMTextFrame,
    OutputTransportMessageUrgentFrame,
    TTSSpeakFrame,
    UserStartedSpeakingFrame,
)
from pipecat.observers.user_bot_latency_observer import UserBotLatencyObserver
from pipecat.pipeline.llm_switcher import LLMSwitcher
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.service_switcher import ServiceSwitcherStrategyFailover
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.turns.user_turn_strategies import UserTurnStrategies
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.services.google.llm import GoogleLLMService
from pipecat.services.llm_service import FunctionCallParams
from pipecat.transcriptions.language import Language
from pipecat.utils.errors import ErrorCategory
from pipecat.transports.websocket.fastapi import (
    FastAPIWebsocketParams,
    FastAPIWebsocketTransport,
)
from pipecat_gnani import GnaniSTTService, GnaniTTSService
from sqlalchemy import func, select

from .config import get_settings, model_chain
from .db import (
    CandidateSession,
    Interview,
    SessionEvent,
    SessionLocal,
    Turn,
    TurnMetric,
    utcnow,
)
from .director import DirectorState, InterviewDirector, detect_injection, is_not_an_answer
from .evaluation import schedule_evaluation
from .gemini import http_options
from .groq_llm import live_groq
from .serializer import MIC_RATE, SPEAKER_RATE, BrowserPCMSerializer
from .turns import TranscriptTurnStop

settings = get_settings()


class SwitchWhenBusy(ServiceSwitcherStrategyFailover):
    """Fail over on overload, rate limits, timeouts and outages, not only on permanent errors.

    Pipecat's failover keeps a service whose errors look temporary. In a live
    conversation a temporary error that outlasted the retry still means silence,
    so move to the next model and stay there for the rest of this interview: an
    overloaded model tends to stay overloaded, and every return to it would cost
    the candidate another wait. The next interview starts on the primary again.
    """

    _SWITCH_ON = {ErrorCategory.SERVER, ErrorCategory.RATE_LIMIT, ErrorCategory.QUOTA, ErrorCategory.CONNECTIVITY}

    async def handle_error(self, error):
        failed = error.processor or self._active_service
        busy = error.category in self._SWITCH_ON or "timeout" in str(error.error).lower()
        if failed is not self._active_service or not (busy or not failed.is_usable):
            return None
        logger.warning(f"LLM {failed.name} failed ({error.category}): {str(error.error)[:160]}")
        # Being unusable is also what tells the LLMSwitcher to re-ask the unanswered turn.
        await failed.set_usable(False)
        i = self._services.index(failed)
        order = [self._services[(i + k) % len(self._services)] for k in range(1, len(self._services))]
        for candidate in order:
            if candidate.is_usable:
                return await self._set_active_if_available(candidate)
        # Every model has failed: don't bounce between them on this turn. Let them back
        # in shortly; the silence check re-prompts the candidate and tries again then.
        logger.error("All live LLMs failed; retrying them in 15 s")
        loop = asyncio.get_running_loop()
        for s in self._services:
            loop.call_later(15.0, lambda s=s: asyncio.ensure_future(s.set_usable(True)))
        return None


@dataclass
class LiveCall:
    worker: PipelineWorker
    websocket: WebSocket
    finished: asyncio.Event = field(default_factory=asyncio.Event)


# session_id -> call, so a second tab or a refresh replaces the old connection
# instead of two interviewers talking at once. (Multi-instance: a Redis lease.)
_live: dict[str, LiveCall] = {}
_live_lock = asyncio.Lock()

REPLACED = 4409  # close code: this interview was opened somewhere else; don't reconnect


async def replace_live_call(session_id: str) -> None:
    """End any older connection for this session and wait until its state is saved.

    The old page is told why. With an ordinary close code it would reconnect, replace the
    new page, which would reconnect in turn, and so on.
    """
    async with _live_lock:
        old = _live.pop(session_id, None)
    if old is None:
        return
    try:
        # A dead network can keep a socket from ever finishing its close.
        await asyncio.wait_for(old.websocket.close(code=REPLACED, reason="opened in another tab"), 2)
    except Exception:  # already closed: an ordinary refresh
        pass
    await old.worker.cancel(reason="replaced by a new connection")
    try:
        await asyncio.wait_for(old.finished.wait(), 5)
    except TimeoutError:
        logger.warning(f"[{session_id}] the replaced connection is slow to finish")


def live_count() -> int:
    return len(_live)


async def log_event(session_id: str, type_: str, **detail) -> None:
    try:
        async with SessionLocal() as db:
            db.add(SessionEvent(session_id=session_id, type=type_, detail=detail))
            await db.commit()
    except Exception as e:  # metrics must never break the interview
        logger.warning(f"event log failed: {e}")


# The candidate has waited this long for a reply: every model failed, or one answered with
# nothing. Longer than one model timing out (10 s) and the next one answering.
NO_REPLY_SECS = 15.0

# Speech shorter than this with no transcript is taken as a cough or background noise.
LOST_ANSWER_SECS = 1.0


class StateSync(FrameProcessor):
    """Rewrites the system message from the director right before each model call, and
    keeps track of whose turn it is to speak."""

    def __init__(self, refresh, state: dict):
        super().__init__()
        self._refresh = refresh
        self._state = state

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMContextFrame):
            self._refresh()
            self._state["candidates_turn"] = False
        elif isinstance(frame, BotStartedSpeakingFrame):
            self._state.update(waiting_since=None, candidates_turn=False)
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._state["candidates_turn"] = True
        elif isinstance(frame, UserStartedSpeakingFrame):
            # Someone who speaks over the interviewer is not answering yet.
            self._state.update(waiting_since=None, was_answering=self._state["candidates_turn"])
        await self.push_frame(frame, direction)


# A pause marker ("..." or "…"). One on its own is harmless; models occasionally emit a
# long run of them (seen once with gpt-oss on Groq after a tool call), which the voice
# would read out as noise and the transcript would show as junk.
_PAUSE = r"(?:\.{2,}|…)"
_PAUSE_ONLY = re.compile(rf"^(?:\s*{_PAUSE})+\s*$")
_PAUSE_RUN = re.compile(rf"(?:\s*{_PAUSE}){{2,}}\s*")


class SpeechCleaner(FrameProcessor):
    """Drops runs of ellipses from the model's streamed text before it is spoken."""

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMTextFrame):
            if _PAUSE_ONLY.match(frame.text):
                return  # never speak a bare pause token; a real sentence carries its own punctuation
            cleaned = _PAUSE_RUN.sub(" ", frame.text)
            if cleaned != frame.text:
                if not cleaned.strip():
                    return
                frame.text = cleaned
        await self.push_frame(frame, direction)


TOOLS = ToolsSchema(
    standard_tools=[
        FunctionSchema(
            name="next_topic",
            description=(
                "Close the current topic and get the next planned question. Call when the "
                "candidate has answered well enough to assess, or the directive says move on."
            ),
            properties={
                "assessment": {
                    "type": "string",
                    "enum": ["answered", "partial", "no_answer"],
                    "description": "How well the topic was covered by the candidate.",
                },
                "note": {"type": "string", "description": "One short reason."},
            },
            required=["assessment"],
        ),
        FunctionSchema(
            name="end_interview",
            description=(
                "End the interview. Use when the directive says time is up, all topics are "
                "done, or the candidate clearly asks to stop."
            ),
            properties={
                "reason": {
                    "type": "string",
                    "enum": ["completed", "time_budget", "candidate_request"],
                }
            },
            required=["reason"],
        ),
    ]
)


async def run_interview(websocket: WebSocket, session_id: str, token: str) -> None:
    await websocket.accept()

    if not settings.gnani_api_key or not settings.google_api_key:
        await websocket.send_json(
            {"type": "error", "message": "The interviewer is not configured yet (missing "
             "GNANI_API_KEY or GOOGLE_API_KEY on the server)."}
        )
        await websocket.close(code=1011, reason="server not configured")
        return

    async with SessionLocal() as db:
        sess = await db.get(CandidateSession, session_id)
        if not sess or not secrets.compare_digest(sess.token.encode(), token.encode()):
            await websocket.close(code=4401, reason="invalid session")
            return

    # Before reading the state below, so the old connection's last save is included.
    await replace_live_call(session_id)

    async with SessionLocal() as db:
        sess = await db.get(CandidateSession, session_id)
        if sess.status in ("completed", "abandoned"):
            await websocket.send_json({"type": "ended", "reason": sess.end_reason or "completed"})
            await websocket.close(code=4410, reason="interview finished")
            return
        interview = await db.get(Interview, sess.interview_id)
        prior = (
            await db.execute(select(Turn).where(Turn.session_id == session_id).order_by(Turn.idx))
        ).scalars().all()
        resumed = len(prior) > 0
        sess.connections += 1
        sess.last_seen_at = utcnow()
        if sess.status == "consented":
            sess.status = "in_progress"
            sess.started_at = utcnow()
        await db.commit()
        candidate_name = sess.candidate_name

    director = InterviewDirector(
        role_title=interview.title,
        role_description=interview.role_description,
        candidate_name=candidate_name.split(" ")[0] if candidate_name else "there",
        state=DirectorState(
            duration_secs=interview.duration_mins * 60,
            plan=interview.plan,
            criteria=interview.criteria,
            active_secs=sess.active_secs,
            topic_index=sess.topic_index,
            probes_on_topic=sess.probes_on_topic,
            topic_started_secs=sess.topic_started_secs,
            coverage=dict(sess.coverage or {}),
            wrapping_up=sess.wrapping_up,
            max_probes=settings.max_probes_per_topic,
            resumed=resumed,
            opening_done=resumed,
        ),
    )
    turn_idx = prior[-1].idx + 1 if prior else 0

    # ---- context ---------------------------------------------------------
    messages = [{"role": "system", "content": director.system_prompt()}]
    for t in prior[-40:]:
        role = "assistant" if t.role == "interviewer" else "user"
        messages.append({"role": role, "content": t.text})
    context = LLMContext(messages=messages, tools=TOOLS)

    def refresh_system_prompt() -> None:
        msgs = context.messages
        if msgs and msgs[0].get("role") == "system":
            msgs[0]["content"] = director.system_prompt()

    # ---- services --------------------------------------------------------
    stt = GnaniSTTService(
        api_key=settings.gnani_api_key,
        sample_rate=MIC_RATE,
        settings=GnaniSTTService.Settings(model=settings.stt_model, language=Language.EN_IN),
    )
    def gemini(model: str) -> GoogleLLMService:
        return GoogleLLMService(
            api_key=settings.google_api_key,
            http_options=http_options(live=True),
            settings=GoogleLLMService.Settings(model=model, temperature=0.5, max_tokens=400),
        )

    # Primary + backup models. Each call retries once on 429/503 and gives up after 10 s;
    # if it still fails, the switcher moves to the next model and re-asks the same turn.
    # Groq goes first by default: it answers in ~0.5 s and, when busy or over its free
    # limit, says so at once (429), so switching to Gemini costs about a second. A busy
    # Gemini can instead hang for ~10 s. LIVE_LLM_ORDER=gemini-first puts Groq last.
    llms = [gemini(m) for m in model_chain(settings.llm_model, settings.llm_fallback_models)]
    if groq := live_groq():
        if settings.live_llm_order.strip().lower() == "groq-first":
            llms.insert(0, groq)
        else:
            llms.append(groq)
    llm = LLMSwitcher(
        llms=llms,
        strategy_type=SwitchWhenBusy,
        retry_on_failover=True,
    )
    tts = GnaniTTSService(
        api_key=settings.gnani_api_key,
        sample_rate=SPEAKER_RATE,
        settings=GnaniTTSService.Settings(
            model=settings.tts_model, voice=settings.tts_voice, language=Language.EN_IN
        ),
    )

    serializer = BrowserPCMSerializer()
    transport = FastAPIWebsocketTransport(
        websocket=websocket,
        params=FastAPIWebsocketParams(
            audio_in_enabled=True,
            audio_out_enabled=True,
            audio_in_sample_rate=MIC_RATE,
            audio_out_sample_rate=SPEAKER_RATE,
            serializer=serializer,
        ),
    )

    turn_stop = TranscriptTurnStop(
        silence_secs=settings.turn_silence_secs,
        unfinished_secs=settings.turn_unfinished_secs,
    )
    aggregators = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(
            vad_analyzer=SileroVADAnalyzer(),
            user_turn_strategies=UserTurnStrategies(stop=[turn_stop]),
            # Speech with no transcript ends here (Pipecat's default is 5 s). Must stay
            # longer than the wait for the rest of an unfinished sentence.
            user_turn_stop_timeout=settings.turn_unfinished_secs + 1.3,
            user_idle_timeout=14.0,
        ),
    )

    state = {
        "topic_changed": False,
        "ending": False,
        "finalized": False,
        "idle_nudges": 0,
        "waiting_since": None,  # when the candidate started waiting for a reply
        "candidates_turn": False,  # the interviewer has finished speaking
        "was_answering": False,  # the candidate's latest speech began on their own turn
        "connected_at": time.monotonic(),
        "clock_base": director.s.active_secs,
    }

    pipeline = Pipeline(
        [
            transport.input(),
            stt,
            aggregators.user(),
            StateSync(refresh_system_prompt, state),
            llm,
            SpeechCleaner(),
            tts,
            transport.output(),
            aggregators.assistant(),
        ]
    )

    latency = UserBotLatencyObserver()
    worker = PipelineWorker(
        pipeline,
        params=PipelineParams(
            audio_in_sample_rate=MIC_RATE,
            audio_out_sample_rate=SPEAKER_RATE,
            enable_metrics=True,
            enable_usage_metrics=True,
        ),
        observers=[latency],
        idle_timeout_secs=180,
        cancel_runner_on_idle_timeout=False,
    )

    def tick_clock() -> None:
        director.s.active_secs = state["clock_base"] + (time.monotonic() - state["connected_at"])

    async def send(msg: dict) -> None:
        await worker.queue_frame(OutputTransportMessageUrgentFrame(message=msg))

    def state_msg() -> dict:
        topic = director.current_topic
        crit = director.criterion(topic["criterion_id"])["name"] if topic else None
        return {
            "type": "state",
            "topic_index": director.s.topic_index,
            "topic_count": director.n_topics,
            "topic_name": crit,
            "time_left": max(0, int(director.time_left)),
            "duration": int(director.s.duration_secs),
            "wrapping_up": director.s.wrapping_up,
        }

    async def persist(**extra) -> None:
        tick_clock()
        async with SessionLocal() as db:
            s = await db.get(CandidateSession, session_id)
            if not s:
                return
            s.active_secs = director.s.active_secs
            s.topic_index = director.s.topic_index
            s.probes_on_topic = director.s.probes_on_topic
            s.topic_started_secs = director.s.topic_started_secs
            s.coverage = dict(director.s.coverage)
            s.wrapping_up = director.s.wrapping_up
            s.last_seen_at = utcnow()
            for k, v in extra.items():
                setattr(s, k, v)
            await db.commit()

    async def save_turn(role: str, text: str, interrupted: bool = False) -> None:
        nonlocal turn_idx
        tick_clock()
        # Taken before the first await: both speakers' turns can be saved at the same time,
        # and evidence is cited by this number, so two turns must never share one.
        idx, turn_idx = turn_idx, turn_idx + 1
        async with SessionLocal() as db:
            db.add(
                Turn(
                    session_id=session_id,
                    idx=idx,
                    role=role,
                    text=text,
                    topic_index=min(director.s.topic_index, max(0, director.n_topics - 1)),
                    interrupted=interrupted,
                    at_secs=round(director.s.active_secs, 2),
                )
            )
            await db.commit()

    async def finalize(reason: str) -> None:
        if state["finalized"]:
            return
        state["finalized"] = True
        await persist(status="completed", ended_at=utcnow(), end_reason=reason)
        await log_event(session_id, "completed", reason=reason)
        await send({"type": "ended", "reason": reason})
        await worker.queue_frame(EndFrame())
        schedule_evaluation(session_id)

    # ---- tools -------------------------------------------------------------
    async def ask_planned_question(params: FunctionCallParams, topic: dict, opener: str) -> None:
        """Speak the planned question itself instead of asking the model to read it out.

        That saves a second model call on every topic change, and every candidate hears
        the question in exactly the words the hiring team approved.
        """
        await params.result_callback(
            {"status": "ok", "topic_number": director.s.topic_index + 1, "of": director.n_topics,
             "asked_for_you": topic["question"]},
            properties=FunctionCallResultProperties(run_llm=False),
        )
        await params.llm.push_frame(TTSSpeakFrame(f"{opener} {topic['question']}".strip()))

    async def next_topic(params: FunctionCallParams):
        if director.s.wrapping_up:  # no new questions once the interview is closing
            await params.result_callback(
                {"status": "closing", "instruction": "Thank the candidate and say goodbye now."}
            )
            return
        if state["topic_changed"] and director.current_topic is not None:
            # The candidate kept talking before the last question was spoken. They never
            # heard it, so it can't be finished: ask it now instead of skipping a topic.
            await ask_planned_question(params, director.current_topic, "Thanks.")
            return
        if director.s.resumed and director.current_topic is not None:
            # Reconnected and the candidate has not answered yet: never skip their question.
            await params.result_callback(
                {"status": "not_now", "instruction": "The candidate just reconnected and has not "
                 "answered yet. Welcome them back in a few words and restate this question: "
                 + director.current_topic["question"]}
            )
            return
        tick_clock()
        args = params.arguments or {}
        new_topic = director.advance(args.get("assessment", "partial"), args.get("note", ""))
        state["topic_changed"] = True
        refresh_system_prompt()
        if new_topic is None or director.time_left < 50:
            director.begin_wrap_up()
            refresh_system_prompt()
            await persist()
            await params.result_callback(
                {"status": "all_topics_done", "instruction": "Close the interview now: thank "
                 "the candidate, explain the team will review and follow up, say goodbye."}
            )
            return
        openers = ("Got it, thank you.", "Thanks for that.", "Okay, thank you.")
        await ask_planned_question(params, new_topic, openers[director.s.topic_index % len(openers)])
        # Saved after the question is on its way: a database write must not delay it.
        await persist()
        await send(state_msg())

    async def end_interview(params: FunctionCallParams):
        reason = (params.arguments or {}).get("reason", "completed")
        if not director.may_end(reason):
            logger.info(f"[{session_id}] model tried to end early ({reason}); moving to the next topic")
            await next_topic(params)  # closes by itself after the last topic
            return
        director.begin_wrap_up()
        state["end_reason"] = reason
        refresh_system_prompt()
        await persist()
        await params.result_callback(
            {"status": "closing", "instruction": "Say a short thank-you and goodbye now. "
             "Mention the hiring team will review and follow up."}
        )

    llm.register_function("next_topic", next_topic)
    llm.register_function("end_interview", end_interview)

    # ---- events ------------------------------------------------------------
    @llm.strategy.event_handler("on_service_switched")
    async def on_llm_switched(strategy, service):
        model = getattr(getattr(service, "_settings", None), "model", None) or service.name
        logger.warning(f"[{session_id}] live LLM switched to {model}")
        await log_event(session_id, "llm_failover", to=str(model), at=round(director.s.active_secs, 1))

    @aggregators.user().event_handler("on_user_turn_stopped")
    async def on_user_turn_stopped(aggregator, strategy, message):
        text = (getattr(message, "content", "") or "").strip()
        spoken = turn_stop.take_spoken_secs()
        if not text:
            # Speech that cut the interviewer off is picked up by Pipecat, through the model.
            # An answer that speech-to-text lost is ours: say so instead of leaving a silence.
            state["waiting_since"] = None if state["was_answering"] else time.monotonic()
            if state["was_answering"] and spoken >= LOST_ANSWER_SECS and not state["finalized"]:
                director.s.asked_to_repeat = True
                await log_event(session_id, "lost_answer", spoken_secs=round(spoken, 1))
                await worker.queue_frame(TTSSpeakFrame("Sorry, I didn't catch that. Could you say it again?"))
            return
        director.s.resumed = False
        director.s.asked_to_repeat = is_not_an_answer(text)
        state["idle_nudges"] = 0
        state["waiting_since"] = time.monotonic()
        await save_turn("candidate", text)
        await send({"type": "transcript", "role": "candidate", "text": text})
        hit = detect_injection(text)
        if hit:
            await log_event(session_id, "injection_attempt", phrase=hit, text=text[:300])

    @aggregators.assistant().event_handler("on_assistant_turn_stopped")
    async def on_assistant_turn_stopped(aggregator, message):
        text = (getattr(message, "content", "") or "").strip()
        interrupted = bool(getattr(message, "interrupted", False))
        if not text:
            return
        await save_turn("interviewer", text, interrupted=interrupted)
        await send({"type": "transcript", "role": "interviewer", "text": text,
                    "interrupted": interrupted})
        if interrupted:
            await log_event(session_id, "barge_in", at=round(director.s.active_secs, 1))
        director.note_interviewer_turn(state["topic_changed"])
        state["topic_changed"] = False
        director.s.resumed = False
        await persist()
        await send(state_msg())
        if director.s.wrapping_up and not interrupted:
            await finalize(state.get("end_reason", "completed"))

    @aggregators.user().event_handler("on_user_turn_idle")
    async def on_user_turn_idle(aggregator):
        if state["finalized"] or state["idle_nudges"] >= 2:
            return
        state["idle_nudges"] += 1
        director.s.asked_to_repeat = True  # "are you still there?" is not a follow-up either
        await log_event(session_id, "idle_nudge", n=state["idle_nudges"])
        context.add_message(
            {
                "role": "user",
                "content": "[system note: the candidate has been silent for a while. Gently "
                "check if they are still there or need the question repeated. One sentence.]",
            }
        )
        state["waiting_since"] = time.monotonic()
        await worker.queue_frame(LLMRunFrame())

    @latency.event_handler("on_latency_breakdown")
    async def on_latency_breakdown(observer, breakdown):
        try:
            total = sum(c.duration_secs for c in (breakdown.contributions or []))
            by = {"stt": None, "llm": None, "tts": None}
            for m in breakdown.ttfb or []:
                name = (getattr(m, "processor", "") or "").lower()
                val = getattr(m, "duration_secs", None) or getattr(m, "value", None)
                if "stt" in name:
                    by["stt"] = val
                elif "llm" in name:
                    by["llm"] = val
                elif "tts" in name:
                    by["tts"] = val
            async with SessionLocal() as db:
                db.add(
                    TurnMetric(
                        session_id=session_id,
                        total_secs=round(total, 3),
                        stt_secs=by["stt"],
                        llm_secs=by["llm"],
                        tts_secs=by["tts"],
                        breakdown={"lines": breakdown.turn_contribution_lines()},
                    )
                )
                await db.commit()
            await send({"type": "latency", "total": round(total, 3)})
        except Exception as e:
            logger.warning(f"latency metric failed: {e}")

    @transport.event_handler("on_client_connected")
    async def on_client_connected(transport, ws):
        await log_event(session_id, "reconnect" if resumed else "connect",
                        at=round(director.s.active_secs, 1))
        await send(state_msg())
        state["waiting_since"] = time.monotonic()
        if resumed:
            said = [t.text for t in prior if t.role == "interviewer" and not t.interrupted
                    and t.topic_index == director.s.topic_index]
            await worker.queue_frame(TTSSpeakFrame(director.welcome_back(said)))
            return
        refresh_system_prompt()
        await worker.queue_frame(LLMRunFrame())

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, ws):
        if serializer.left and not state["finalized"]:
            # The candidate pressed Leave: close the session now rather than waiting out
            # the reconnect window, and evaluate it if there is anything to evaluate.
            state["finalized"] = True
            tick_clock()
            async with SessionLocal() as db:
                answered = (await db.execute(
                    select(func.count()).select_from(Turn)
                    .where(Turn.session_id == session_id, Turn.role == "candidate")
                )).scalar_one()
            await persist(status="completed" if answered else "abandoned",
                          ended_at=utcnow(), end_reason="candidate_left")
            await log_event(session_id, "left", at=round(director.s.active_secs, 1))
            if answered:
                schedule_evaluation(session_id)
        if not state["finalized"]:
            await persist()
            await log_event(session_id, "disconnect", at=round(director.s.active_secs, 1))
        await worker.cancel(reason="client disconnected")

    async def clock_loop():
        """Persist the interview clock and enforce the hard time limit."""
        forced = False
        while True:
            await asyncio.sleep(5)
            if state["finalized"]:
                return
            tick_clock()
            await persist()
            await send(state_msg())
            waiting = state["waiting_since"]
            if waiting is not None and time.monotonic() - waiting > NO_REPLY_SECS:
                state["waiting_since"] = None
                director.s.asked_to_repeat = director.s.opening_done  # not a follow-up
                logger.error(f"[{session_id}] no reply for {NO_REPLY_SECS:.0f} s; the server speaks instead")
                await log_event(session_id, "no_reply", at=round(director.s.active_secs, 1))
                await worker.queue_frame(TTSSpeakFrame(director.unanswered_line()))
            over = -director.time_left
            if over > 0 and not director.s.wrapping_up and not forced:
                forced = True
                director.begin_wrap_up()
                state["end_reason"] = "time_budget"
                refresh_system_prompt()
                await log_event(session_id, "time_up_wrap")
            if over > settings.wrap_up_grace_secs:
                await finalize("time_budget_hard_stop")
                return

    call = LiveCall(worker, websocket)
    async with _live_lock:
        _live[session_id] = call
    clock = asyncio.create_task(clock_loop())
    try:
        runner = PipelineRunner(handle_sigint=False)
        await runner.run(worker)
    except Exception as e:
        logger.exception(f"interview pipeline crashed: {e}")
        await log_event(session_id, "error", message=str(e)[:500])
    finally:
        clock.cancel()
        async with _live_lock:
            if _live.get(session_id) is call:
                _live.pop(session_id, None)
        if not state["finalized"]:
            try:
                await persist()
            except Exception as e:
                logger.warning(f"[{session_id}] last save failed: {e}")
        call.finished.set()


def warm_up() -> None:
    """Load the voice-activity model once at startup.

    On a small cloud instance the first load is slow; doing it before anyone connects
    keeps that delay out of the first candidate's greeting.
    """
    SileroVADAnalyzer()


async def close_abandoned() -> list[str]:
    """Close sessions nobody came back to. Returns the ones with answers to evaluate."""
    cutoff = datetime.now(timezone.utc).timestamp() - settings.reconnect_window_secs
    to_score: list[str] = []
    async with SessionLocal() as db:
        rows = (
            await db.execute(select(CandidateSession).where(CandidateSession.status == "in_progress"))
        ).scalars().all()
        for s in rows:
            if s.id in _live or not s.last_seen_at:
                continue
            seen = s.last_seen_at
            if seen.tzinfo is None:
                seen = seen.replace(tzinfo=timezone.utc)
            if seen.timestamp() >= cutoff:
                continue
            answered = (await db.execute(
                select(func.count()).select_from(Turn)
                .where(Turn.session_id == s.id, Turn.role == "candidate")
            )).scalar_one()
            s.status = "completed" if answered else "abandoned"
            s.end_reason = "connection_lost"
            s.ended_at = utcnow()
            if answered:
                to_score.append(s.id)
        await db.commit()
    return to_score


async def last_seen_sweep() -> None:
    """Close sessions when nobody came back within the reconnect window."""
    while True:
        await asyncio.sleep(60)
        try:
            # Scored only once the reason is saved: without "connection_lost" the evaluator
            # could read a dropped call as a finished, weak interview.
            for session_id in await close_abandoned():
                schedule_evaluation(session_id)
        except Exception as e:
            logger.warning(f"sweep failed: {e}")
