from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    gnani_api_key: str = ""
    google_api_key: str = ""
    database_url: str = ""
    recruiter_key: str = "change-me"
    cors_origins: str = "http://localhost:3000"

    llm_model: str = "gemini-2.5-flash"  # fastest under load (<1 s); 3.6 Flash took ~20 s on 18 Dec
    # Backups, in order, for when Gemini is overloaded (comma-separated). The Lite models
    # stay up when the bigger Flash models time out under load.
    llm_fallback_models: str = "gemini-3.5-flash-lite,gemini-3.1-flash-lite"
    eval_model: str = "gemini-3.8-flash"
    eval_fallback_model: str = "gemini-2.5-flash,gemini-3.5-flash-lite,gemini-3.6-flash"
    # Groq (free tier): first for live replies (see live_llm_order), last backup for
    # evaluation and planning. Off when the key is empty.
    groq_api_key: str = ""
    groq_model: str = "openai/gpt-oss-120b"
    groq_reasoning_effort: str = "low"  # keep thinking short: the candidate is waiting
    # Live replies: "groq-first" (fastest and fails fast: a 429 comes back at once, so the
    # switch to Gemini costs ~1 s) or "gemini-first" (Gemini can hang ~10 s when busy).
    # Only applies when GROQ_API_KEY is set. Evaluation always starts on Gemini.
    live_llm_order: str = "groq-first"
    stt_model: str = "prisma-v2.5"
    tts_model: str = "timbre-v2.5"
    tts_voice: str = "Kaveri"  # timbre-v2.5 English (India) voice

    # Turn taking, in seconds since the candidate's last word (see turns.py)
    turn_silence_secs: float = 0.8  # the answer sounds finished
    turn_unfinished_secs: float = 2.2  # it stopped mid-sentence ("...and"), so wait for more

    # Interview behaviour
    max_probes_per_topic: int = 2
    wrap_up_grace_secs: int = 45  # hard stop this long after the time budget
    reconnect_window_secs: int = 15 * 60  # a session can resume within this window

    @property
    def db_url(self) -> str:
        url = self.database_url.strip()
        if not url:
            return "sqlite+aiosqlite:///./interviewer.db"
        # Neon hands out postgres:// or postgresql:// URLs; asyncpg needs its scheme
        # and does not understand libpq's sslmode/channel_binding params.
        if url.startswith("postgres://"):
            url = "postgresql://" + url[len("postgres://"):]
        if url.startswith("postgresql://"):
            url = "postgresql+asyncpg://" + url[len("postgresql://"):]
        if "?" in url:
            url = url.split("?", 1)[0]
        return url

    @property
    def recruiter_key_ok(self) -> bool:
        """False when the team key was never set. Local SQLite may use the default;
        a server on a real database must not be open to anyone who reads this file."""
        key = self.recruiter_key.strip()
        return bool(key) and (key != "change-me" or self.db_url.startswith("sqlite"))

    @property
    def db_needs_ssl(self) -> bool:
        return self.db_url.startswith("postgresql+asyncpg://") and "localhost" not in self.db_url

    @property
    def cors_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def model_chain(first: str, rest: str) -> list[str]:
    """First model, then the comma-separated backups, without duplicates."""
    out: list[str] = []
    for m in [first, *rest.split(",")]:
        m = m.strip()
        if m and m not in out:
            out.append(m)
    return out


def get_settings() -> Settings:
    return Settings()
