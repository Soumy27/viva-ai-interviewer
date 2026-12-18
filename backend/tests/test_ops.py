from types import SimpleNamespace as NS

from app.main import _is_reply, _stages

# Real breakdowns recorded by the first two live interviews.
REPLY = NS(breakdown={"lines": [
    " 0.600s  endpointing wait     [config: VAD stop_secs]", " 0.679s  transcription        [GnaniSTTService#0]",
    " 1.200s  turn detection       [config: user turn strategies]", " 0.469s  LLM inference        [LiveGroqLLMService#0]",
    " 0.168s  LLM tool call        [LiveGroqLLMService#0]", " 0.068s  function handler     [next_topic]",
    " 0.456s  LLM inference        [LiveGroqLLMService#0]", " 0.036s  sentence aggregation [config: text_aggregation_mode]",
    " 0.300s  speech synthesis     [GnaniTTSService#0]", " 0.007s  pipeline             [pipecat]", " 3.982s  TOTAL"]})
GREETING = NS(breakdown={"lines": [" 9.205s  first request        [bot]", "16.296s  TOTAL (from client connected)"]})


def test_stages_add_up_to_the_total():
    s = _stages(REPLY)
    assert round(s["listen"], 3) == 2.479 and round(s["llm"], 3) == 1.161
    assert abs(sum(s.values()) - 3.982) < 0.01


def test_greetings_are_not_replies():
    assert _is_reply(REPLY) and not _is_reply(GREETING)
