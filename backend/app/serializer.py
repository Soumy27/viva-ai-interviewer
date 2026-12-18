"""Minimal browser wire protocol for the interview WebSocket.

client -> server
  binary : 16-bit little-endian mono PCM at 16 kHz (microphone)
  text   : JSON control messages: {"type": "ping"} (heartbeat), {"type": "leave"} (the
           candidate pressed Leave, so the session closes instead of waiting to resume)

server -> client
  binary : 16-bit little-endian mono PCM at 24 kHz (interviewer voice)
  text   : JSON events: {"type": "clear"} on barge-in (drop queued audio),
           {"type": "bot_text"}, {"type": "transcript"}, {"type": "state"},
           {"type": "latency"}, {"type": "error"}, {"type": "ended"}
"""

import json

from pipecat.frames.frames import (
    Frame,
    InputAudioRawFrame,
    InterruptionFrame,
    OutputAudioRawFrame,
    OutputTransportMessageFrame,
    OutputTransportMessageUrgentFrame,
    TTSTextFrame,
)
from pipecat.serializers.base_serializer import FrameSerializer

MIC_RATE = 16000
SPEAKER_RATE = 24000


class BrowserPCMSerializer(FrameSerializer):
    def __init__(self):
        super().__init__(
            FrameSerializer.InputParams(
                audio_in_sample_rate=MIC_RATE, audio_out_sample_rate=SPEAKER_RATE
            )
        )
        self.left = False

    async def serialize(self, frame: Frame) -> list[str | bytes]:
        if isinstance(frame, InterruptionFrame):
            await self._reset_audio_out()
            return [json.dumps({"type": "clear"})]
        if isinstance(frame, OutputAudioRawFrame):
            data = await self._resample_audio_out(frame)
            return [data] if data else []
        if isinstance(frame, TTSTextFrame):
            return [json.dumps({"type": "bot_text", "text": frame.text})]
        if isinstance(frame, (OutputTransportMessageFrame, OutputTransportMessageUrgentFrame)):
            if self.should_ignore_frame(frame):
                return []
            return [json.dumps(frame.message)]
        return []

    async def deserialize(self, data: str | bytes) -> list[Frame]:
        if isinstance(data, (bytes, bytearray)):
            if len(data) < 2:
                return []
            audio = await self._resample_audio_in(bytes(data))
            if not audio:
                return []
            return [InputAudioRawFrame(audio=audio, num_channels=1, sample_rate=self._sample_rate)]
        # Text messages are control messages; none of them go down the pipeline.
        try:
            if json.loads(data).get("type") == "leave":
                self.left = True
        except (ValueError, AttributeError):
            pass
        return []
