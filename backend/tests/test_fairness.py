"""An interview that was cut short must never read as a bad interview."""

from types import SimpleNamespace as NS

from app.director import DirectorState, InterviewDirector, is_not_an_answer
from app.evaluation import CriterionScore, EvalOutput, Evidence, apply_completeness, band, merge_and_verify

CRIT = [{"id": "a", "name": "APIs", "weight": 1}, {"id": "b", "name": "SQL", "weight": 1}]
IV = NS(criteria=CRIT, plan=[{"criterion_id": "a", "question": "Q1?"}, {"criterion_id": "b", "question": "Q2?"}])


def turn(idx, text, topic=0):
    return NS(idx=idx, role="candidate", text=text, topic_index=topic, at_secs=idx)


def sample(score, quote, idx=1):
    return EvalOutput(summary="", strengths=[], risks=[], criteria=[CriterionScore(
        criterion_id="a", score=score, rationale="", evidence=[Evidence(turn=idx, quote=quote, supports="")])])


def score(turns, s, end_reason):
    return apply_completeness(merge_and_verify(IV, turns, [s, s]), IV, turns, end_reason)


def test_the_dropped_call_that_was_scored_as_a_reject():
    """From a real session: hello, a request to repeat, then the line dropped."""
    turns = [turn(1, "can you repeat that again"), turn(2, "hello can you hear me")]
    r = score(turns, sample(1, "can you repeat that again"), "connection_lost")
    assert r["criteria"][0]["score"] is None, "asking to repeat is not evidence"
    assert r["recommendation"] == "incomplete" and r["needs_human_review"]
    assert "connection was lost" in r["review_reasons"][0]


def test_a_dropped_call_keeps_its_scores_but_gets_no_verdict():
    turns = [turn(1, "i mostly copied the code from a tutorial")]
    r = score(turns, sample(1, "copied the code from a tutorial"), "connection_lost")
    assert r["criteria"][0]["score"] == 1
    assert r["recommendation"] == "incomplete"


def test_dropping_after_the_last_answer_changes_nothing():
    turns = [turn(1, "i designed idempotent payment endpoints"), turn(2, "i tune indexes with explain", 1)]
    s = sample(4, "designed idempotent payment endpoints")
    s.criteria.append(CriterionScore(criterion_id="b", score=4, rationale="", evidence=[
        Evidence(turn=2, quote="tune indexes with explain", supports="")]))
    r = score(turns, s, "connection_lost")
    assert r["recommendation"] == "strong_advance" and not r["needs_human_review"]


def test_half_the_criteria_is_not_enough_for_a_verdict():
    assert band(1.0, 0.5) == "insufficient_evidence"
    assert band(1.0, 0.75) == "reject"


def test_what_counts_as_an_answer():
    for t in ["can you repeat that again", "Sorry, I didn't catch that", "hello can you hear me", ""]:
        assert is_not_an_answer(t), t
    for t in ["I don't know", "we retry the request and repeat it with the same idempotency key until the "
              "payment provider confirms it"]:
        assert not is_not_an_answer(t), t


def test_asking_to_repeat_does_not_use_up_a_follow_up():
    d = InterviewDirector(role_title="", role_description="", candidate_name="A", state=DirectorState(
        duration_secs=600, plan=IV.plan, criteria=CRIT, opening_done=True))
    d.s.asked_to_repeat = True
    d.note_interviewer_turn(False)
    assert d.s.probes_on_topic == 0
    d.note_interviewer_turn(False)
    assert d.s.probes_on_topic == 1
