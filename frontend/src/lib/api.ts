export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8765").replace(/\/$/, "");

export function wsUrl(path: string): string {
  return API_URL.replace(/^http/, "ws") + path;
}

const KEY_STORAGE = "recruiter-key";

export function getRecruiterKey(): string {
  if (typeof window === "undefined") return "";
  return window.localStorage.getItem(KEY_STORAGE) || "";
}

export const RECRUITER_KEY_STORAGE = KEY_STORAGE;

export function setRecruiterKey(key: string) {
  if (key) window.localStorage.setItem(KEY_STORAGE, key);
  else window.localStorage.removeItem(KEY_STORAGE);
  window.dispatchEvent(new Event("storage"));
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, init: RequestInit & { recruiter?: boolean } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (init.recruiter) headers.set("X-Recruiter-Key", getRecruiterKey());
  let res: Response;
  try {
    res = await fetch(API_URL + path, { ...init, headers, cache: "no-store" });
  } catch {
    throw new ApiError(0, "Can't reach the server. It may be waking up; try again in a few seconds.");
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = await res.json();
      msg = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {}
    throw new ApiError(res.status, msg || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

// ---------- types ----------
export type Criterion = { id: string; name: string; description: string; weight: number };
export type PlanTopic = { criterion_id: string; question: string; probe_hints: string[] };

export type Interview = {
  id: string;
  title: string;
  role_description: string;
  duration_mins: number;
  criteria: Criterion[];
  plan: PlanTopic[];
  created_at: string;
  session_count?: number;
};

export type Recommendation =
  | "strong_advance"
  | "advance"
  | "borderline"
  | "reject"
  | "incomplete"
  | "insufficient_evidence";

export type SessionRow = {
  id: string;
  candidate_name: string;
  status: string;
  created_at: string;
  active_secs: number;
  decision: string | null;
  evaluation_status: string | null;
  overall_score: number | null;
  recommendation: Recommendation | null;
  needs_human_review: boolean | null;
};

export type InterviewDetail = Interview & { sessions: SessionRow[] };

export type EvidenceItem = { turn: number; quote: string; supports: string; match: number; at_secs: number };
export type CriterionResult = {
  criterion_id: string;
  name: string;
  weight: number;
  score: number | null;
  sample_scores: number[];
  agreement: "high" | "low" | null;
  rationale: string;
  evidence: EvidenceItem[];
  concerns: string[];
  status: "scored" | "insufficient_evidence";
};
export type EvalResult = {
  overall_score: number | null;
  recommendation: Recommendation;
  coverage: number;
  criteria: CriterionResult[];
  summary: string;
  strengths: string[];
  risks: string[];
  integrity_notes: string[];
  unverified_quotes_dropped: number;
  needs_human_review: boolean;
  review_reasons?: string[]; // missing on evaluations made before 19 Dec 2026
};

export type TurnRow = {
  idx: number;
  role: "interviewer" | "candidate";
  text: string;
  topic_index: number;
  interrupted: boolean;
  at_secs: number;
};

export type Pct = { count: number; p50: number | null; p95: number | null; avg: number | null };

export type SessionDetail = {
  id: string;
  interview: Interview;
  candidate_name: string;
  candidate_email: string;
  status: string;
  end_reason: string;
  consent_at: string | null;
  consent_text: string;
  started_at: string | null;
  ended_at: string | null;
  active_secs: number;
  coverage: Record<string, { status: string; note: string }>;
  decision: string | null;
  decision_note: string;
  turns: TurnRow[];
  events: { type: string; detail: Record<string, unknown>; at: string }[];
  latency: Pct;
  evaluation: { status: string; model: string; result: EvalResult; error: string; updated_at: string; slow?: boolean } | null;
};

export type Ops = {
  live_interviews: number;
  sessions: Record<string, number>;
  events: Record<string, number>;
  evaluations: Record<string, number>;
  latency: { voice_to_voice: Pct; listen: Pct; llm: Pct; speak: Pct };
  series: { t: string; total: number; session: string }[];
  quality: {
    turns_total: number;
    barge_ins: number;
    reconnects: number;
    idle_nudges: number;
    injection_attempts: number;
    llm_failovers?: number;
    evaluation_retries?: number;
    unverified_quotes_dropped: number;
    evaluations_needing_review: number;
  };
};

// ---------- formatting ----------
export function fmtClock(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso.endsWith("Z") || iso.includes("+") ? iso : iso + "Z");
  return d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function fmtMs(secs: number | null | undefined): string {
  if (secs == null) return "—";
  return `${Math.round(secs * 1000).toLocaleString()} ms`;
}

export const REC_LABEL: Record<Recommendation, string> = {
  strong_advance: "Strong advance",
  advance: "Advance",
  borderline: "Borderline",
  reject: "Reject",
  incomplete: "Cut short, no verdict",
  insufficient_evidence: "Not enough evidence",
};

export const REC_PILL: Record<Recommendation, string> = {
  strong_advance: "pill-good",
  advance: "pill-good",
  borderline: "pill-warn",
  reject: "pill-bad",
  incomplete: "pill-warn",
  insufficient_evidence: "",
};

export const STATUS_LABEL: Record<string, string> = {
  consented: "Not started",
  in_progress: "In progress",
  completed: "Completed",
  abandoned: "Abandoned",
};
