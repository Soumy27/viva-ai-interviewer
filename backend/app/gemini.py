"""Gemini client settings shared by the live interviewer, the evaluator and the planner.

The free tier answers 503 ("high demand") or 429 now and then. Each call retries
quickly on those, and callers keep a second model to switch to when retries don't help.
"""

from google import genai
from google.genai import types

from .config import get_settings

# 503/429 come back fast and are worth a quick retry. A 504 means Google already made us
# wait ~40 s, so it goes straight to the next model instead.
RETRY_STATUSES = [429, 500, 502, 503]


def http_options(live: bool) -> types.HttpOptions:
    """Short retries for live turns (the candidate is waiting); longer ones for background work."""
    if live:
        # A busy reply (503/429) comes back fast and gets one quick retry. A model that is
        # overloaded can also just hang, so give up after 10 s, the shortest deadline Google accepts (a normal reply takes 1-3 s)
        # and let the switcher hand the turn to the backup.
        retry = types.HttpRetryOptions(attempts=2, initial_delay=0.3, max_delay=1.0, http_status_codes=RETRY_STATUSES)
        return types.HttpOptions(retry_options=retry, timeout=10_000)
    retry = types.HttpRetryOptions(attempts=2, initial_delay=1.0, max_delay=4.0, http_status_codes=RETRY_STATUSES)
    return types.HttpOptions(retry_options=retry, timeout=60_000)


def background_client() -> genai.Client:
    return genai.Client(api_key=get_settings().google_api_key, http_options=http_options(live=False))
