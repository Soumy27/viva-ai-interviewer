"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  api,
  fmtClock,
  fmtDate,
  fmtMs,
  REC_LABEL,
  REC_PILL,
  STATUS_LABEL,
  type CriterionResult,
  type EvalResult,
  type SessionDetail,
  type TurnRow,
} from "@/lib/api";
import { ErrorNote, LoadingRows } from "./States";
import { useLoad } from "./useLoad";

export function SessionReview({ id }: { id: string }) {
  const { data, error, reload } = useLoad<SessionDetail>(`/api/sessions/${id}`, 6000);
  const [focusTurn, setFocusTurn] = useState<number | null>(null);

  if (error && !data) return <ErrorNote message={error} onRetry={reload} />;
  if (!data) return <LoadingRows rows={8} />;

  const ev = data.evaluation;
  const result = ev?.status === "done" ? ev.result : null;

  const jump = (turn: number) => {
    setFocusTurn(turn);
    document.getElementById(`turn-${turn}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <div className="max-w-[1180px]">
      <p className="text-[13px]">
        <Link href={`/recruiter/interviews/${data.interview.id}`} className="text-faint hover:text-ink">
          {data.interview.title}
        </Link>
      </p>
      <div className="mt-1 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[24px] font-semibold leading-tight tracking-[-0.01em]">{data.candidate_name}</h1>
          <p className="num mt-1.5 text-muted">
            {STATUS_LABEL[data.status] || data.status}
            {data.active_secs ? ` · ${fmtClock(data.active_secs)} of ${data.interview.duration_mins}:00` : ""}
            {data.started_at ? ` · ${fmtDate(data.started_at)}` : ""}
            {data.end_reason && data.end_reason !== "completed" ? ` · ended: ${data.end_reason.replaceAll("_", " ")}` : ""}
          </p>
        </div>
        <Decision session={data} onDone={reload} disabled={data.status !== "completed"} />
      </div>

      <Finding data={data} result={result} onRetry={reload} />

      <div className="mt-8 grid gap-8 lg:grid-cols-[1.6fr_1fr]">
        <section aria-labelledby="scores-h">
          <h2 id="scores-h" className="text-[16px] font-semibold">
            Scores and evidence
          </h2>
          <p className="mt-1 text-[13px] text-muted">
            Each quote below was checked against the transcript. Click one to read it in context.
          </p>
          <div className="mt-4 flex flex-col gap-3">
            {result
              ? result.criteria.map((c) => <CriterionCard key={c.criterion_id} c={c} onJump={jump} />)
              : data.interview.criteria.map((c) => (
                  <div key={c.id} className="card p-5">
                    <p className="font-medium">{c.name}</p>
                    <p className="mt-1 text-[13px] text-faint">
                      {data.status === "completed"
                        ? "Waiting for the evaluation."
                        : data.status === "abandoned"
                          ? "Not scored."
                          : "Scored when the interview ends."}
                    </p>
                  </div>
                ))}
          </div>
        </section>

        <aside className="flex flex-col gap-6">
          {result && <Summary r={result} />}
          <Timeline data={data} onJump={jump} />
          <Record data={data} onRescored={reload} />
        </aside>
      </div>

      <TranscriptView turns={data.turns} interview={data.interview} focus={focusTurn} evidenceTurns={evidenceTurns(result)} />
    </div>
  );
}

function evidenceTurns(r: EvalResult | null): Set<number> {
  return new Set(r?.criteria.flatMap((c) => c.evidence.map((e) => e.turn)) ?? []);
}

function Finding({ data, result, onRetry }: { data: SessionDetail; result: EvalResult | null; onRetry: () => void }) {
  const ev = data.evaluation;
  if (data.status !== "completed")
    return (
      <p className="mt-6 text-[15px] text-muted">
        {data.status === "in_progress"
          ? "This interview is still running. Scores appear when it ends."
          : data.status === "abandoned"
            ? "The candidate left without answering anything, so there is nothing to score. Consider inviting them back."
            : "The candidate hasn't started yet."}
      </p>
    );
  if (!ev || ev.status === "pending" || ev.status === "running")
    return ev?.slow ? (
      <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3" aria-live="polite">
        <p className="max-w-[60ch] text-[15px] text-muted">
          This evaluation is taking longer than usual. If it was interrupted, it restarts by itself within a few minutes.
        </p>
        <ScoreAgain id={data.id} onDone={onRetry} label="Restart it now" />
      </div>
    ) : (
      <p className="mt-6 text-[15px] text-muted" aria-live="polite">Evaluating the transcript… this takes about 20 seconds.</p>
    );
  if (ev.status === "failed")
    return (
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <ErrorNote message={`The evaluation failed: ${ev.error || "unknown error"}`} />
        <ScoreAgain id={data.id} onDone={onRetry} label="Try again" />
      </div>
    );
  const r = result!;
  const scored = r.criteria.filter((c) => c.score != null).length;
  const reasons = r.review_reasons ?? [];
  return (
    <div className="mt-6 flex flex-wrap items-end gap-x-10 gap-y-4">
      <div>
        <p className="text-[12px] text-faint">Weighted score</p>
        <p className="num text-[30px] font-bold leading-none">
          {r.overall_score != null ? r.overall_score.toFixed(1) : "—"}
          <span className="text-[16px] font-normal text-faint"> / 5</span>
        </p>
      </div>
      <div>
        <p className="text-[12px] text-faint">Recommendation</p>
        <span className={`pill mt-1 h-7 px-3 text-[13px] ${REC_PILL[r.recommendation]}`}>{REC_LABEL[r.recommendation]}</span>
      </div>
      <p className="max-w-[60ch] text-[14px] text-muted">
        {r.criteria.length ? `${scored} of ${r.criteria.length} criteria had enough evidence to score.` : "There were no answers to score."}
        {r.unverified_quotes_dropped > 0 && ` ${r.unverified_quotes_dropped} quotes the AI cited weren't in the transcript and were thrown out.`}
      </p>
      {reasons.length > 0 && (
        <div className="w-full max-w-[80ch] rounded-md bg-[var(--warn-tint)] px-4 py-3 text-[14px] text-[var(--warn)]">
          <p className="font-medium">
            {r.recommendation === "incomplete" ? "Cut short, so there is no recommendation. Consider inviting them back." : "Read the transcript before you decide."}
          </p>
          <ul className="mt-1 list-disc pl-5">
            {reasons.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ScoreAgain({ id, onDone, label }: { id: string; onDone: () => void; label: string }) {
  const [state, setState] = useState<"idle" | "busy" | "started">("idle");
  const [err, setErr] = useState("");
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        className="btn btn-secondary"
        disabled={state !== "idle"}
        onClick={async () => {
          setState("busy");
          setErr("");
          try {
            await api(`/api/sessions/${id}/evaluate`, { method: "POST", recruiter: true });
            setState("started");
            onDone();
          } catch (e) {
            setErr((e as Error).message);
            setState("idle");
          }
        }}
      >
        {state === "idle" ? label : "Scoring…"}
      </button>
      {err && <span role="alert" className="text-[13px] text-[var(--bad)]">{err}</span>}
    </span>
  );
}

function ScoreBar({ score }: { score: number | null }) {
  return (
    <span className="flex gap-1" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((n) => {
        const fill = score == null ? 0 : Math.max(0, Math.min(1, score - (n - 1)));
        return (
          <span key={n} className="relative h-2 w-5 overflow-hidden rounded-sm bg-[var(--rule)]">
            <span className="absolute inset-y-0 left-0 bg-[var(--accent)]" style={{ width: `${fill * 100}%` }} />
          </span>
        );
      })}
    </span>
  );
}

function CriterionCard({ c, onJump }: { c: CriterionResult; onJump: (t: number) => void }) {
  return (
    <article className="card p-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">
          {c.name} <span className="num text-[12px] font-normal text-faint">×{c.weight}</span>
        </h3>
        <div className="flex items-center gap-3">
          {c.agreement === "low" && <span className="pill pill-warn">Scorers disagreed</span>}
          {c.score != null ? (
            <>
              <ScoreBar score={c.score} />
              <span className="num w-8 text-right font-bold" aria-label={`Score ${c.score} out of 5`}>
                {c.score.toFixed(1)}
              </span>
            </>
          ) : (
            <span className="pill">Not enough evidence</span>
          )}
        </div>
      </header>
      {c.rationale && <p className="mt-2.5 text-[14px] leading-[1.55]">{c.rationale}</p>}
      {c.evidence.length > 0 && (
        <ul className="mt-3.5 flex flex-col gap-2">
          {c.evidence.map((e, i) => (
            <li key={i}>
              <button
                onClick={() => onJump(e.turn)}
                className="group w-full rounded-md bg-[var(--raised)] px-3 py-2 text-left transition-colors hover:bg-[var(--secondary)]"
              >
                <span className="block text-[14px] leading-[1.5]">“{e.quote}”</span>
                <span className="num mt-0.5 block text-[12px] text-faint">
                  {fmtClock(e.at_secs)} · {e.supports}
                  {e.match < 1 && " · near-exact match"}
                  <span className="ml-1 text-accent-text opacity-0 transition-opacity group-hover:opacity-100">Read in transcript</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {c.concerns.length > 0 && (
        <p className="mt-3 text-[13px] text-muted">
          <span className="text-faint">Concerns: </span>
          {c.concerns.join("; ")}
        </p>
      )}
    </article>
  );
}

function Summary({ r }: { r: EvalResult }) {
  return (
    <section className="card p-5" aria-labelledby="sum-h">
      <h2 id="sum-h" className="text-[16px] font-semibold">
        Summary
      </h2>
      <p className="mt-2 text-[14px] leading-[1.55]">{r.summary}</p>
      {r.strengths.length > 0 && <List title="Strengths" items={r.strengths} />}
      {r.risks.length > 0 && <List title="Risks" items={r.risks} />}
      {r.integrity_notes.length > 0 && (
        <div className="mt-4 rounded-md bg-[var(--warn-tint)] p-3 text-[13px] text-[var(--warn)]">
          <p className="font-medium">Integrity</p>
          <ul className="mt-1 list-disc pl-4">
            {r.integrity_notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="mt-4">
      <p className="text-[12px] text-faint">{title}</p>
      <ul className="mt-1 flex list-disc flex-col gap-1 pl-4 text-[14px]">
        {items.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ul>
    </div>
  );
}

const EVENT_LABEL: Record<string, string> = {
  connect: "Joined",
  reconnect: "Reconnected",
  disconnect: "Connection dropped",
  left: "Candidate left",
  barge_in: "Candidate interrupted",
  idle_nudge: "Long silence, interviewer checked in",
  injection_attempt: "Tried to instruct the AI",
  lost_answer: "Speech wasn't transcribed, asked to repeat",
  no_reply: "No model answered, the server kept the interview going",
  llm_failover: "Model busy, switched to backup model",
  evaluation_retry: "Evaluation restarted after a server restart",
  time_up_wrap: "Time budget reached",
  completed: "Interview ended",
  error: "Server error",
};

/** The interview on its own clock: topic spans with the events that happened inside them. */
function Timeline({ data, onJump }: { data: SessionDetail; onJump: (t: number) => void }) {
  const total = Math.max(data.active_secs, data.interview.duration_mins * 60, 1);
  const spans = useMemo(() => {
    const out: { topic: number; start: number; end: number }[] = [];
    for (const t of data.turns) {
      const last = out[out.length - 1];
      if (!last || last.topic !== t.topic_index) out.push({ topic: t.topic_index, start: t.at_secs, end: t.at_secs });
      else last.end = t.at_secs;
    }
    out.forEach((s, i) => (s.end = out[i + 1]?.start ?? Math.max(s.end, data.active_secs)));
    return out;
  }, [data]);
  const notable = data.events.filter((e) => e.type !== "connect" && e.type !== "completed");
  const names = data.interview.criteria;
  const plan = data.interview.plan;

  return (
    <section className="card p-5" aria-labelledby="tl-h">
      <h2 id="tl-h" className="text-[16px] font-semibold">
        How the interview went
      </h2>
      <div className="relative mt-4 h-6 overflow-hidden rounded-sm bg-[var(--rule)]" role="img" aria-label="Time spent per topic">
        {spans.map((s, i) => {
          const name = names.find((c) => c.id === plan[s.topic]?.criterion_id)?.name ?? `Topic ${s.topic + 1}`;
          return (
            <span
              key={i}
              title={`${name}: ${fmtClock(s.end - s.start)}`}
              className={`absolute inset-y-0 border-r-2 border-[var(--surface)] ${i % 2 ? "bg-[var(--sand)]" : "bg-[var(--secondary-hover)]"}`}
              style={{ left: `${(s.start / total) * 100}%`, width: `${((s.end - s.start) / total) * 100}%` }}
            />
          );
        })}
      </div>
      <div className="num mt-1 flex justify-between text-[11px] text-faint">
        <span>0:00</span>
        <span>{fmtClock(total)}</span>
      </div>
      <ul className="mt-4 flex flex-col gap-2 text-[13px]">
        {plan.map((p, i) => {
          const s = spans.filter((x) => x.topic === i).reduce((a, x) => a + (x.end - x.start), 0);
          const cov = data.coverage[String(i)];
          return (
            <li key={p.criterion_id} className="flex justify-between gap-3">
              <span className="truncate">{names.find((c) => c.id === p.criterion_id)?.name}</span>
              <span className="num shrink-0 text-muted">
                {s ? fmtClock(s) : "—"}
                {cov && <span className="text-faint"> · {cov.status.replace("_", " ")}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {notable.length > 0 && (
        <>
          <p className="mt-5 text-[12px] text-faint">Events</p>
          <ul className="mt-1.5 flex flex-col gap-1.5 text-[13px]">
            {notable.slice(0, 12).map((e, i) => {
              const at = typeof e.detail?.at === "number" ? (e.detail.at as number) : null;
              const turn = at != null ? nearestTurn(data.turns, at) : null;
              return (
                <li key={i} className="flex justify-between gap-3">
                  <span className={e.type === "injection_attempt" ? "text-[var(--warn)]" : ""}>{EVENT_LABEL[e.type] || e.type}</span>
                  {at != null && turn != null ? (
                    <button className="num text-muted hover:text-ink" onClick={() => onJump(turn)}>
                      {fmtClock(at)}
                    </button>
                  ) : (
                    <span className="num text-faint">{fmtDate(e.at)}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function nearestTurn(turns: TurnRow[], at: number) {
  let best: TurnRow | null = null;
  for (const t of turns) if (t.at_secs <= at + 1) best = t;
  return best?.idx ?? turns[0]?.idx ?? null;
}

function Record({ data, onRescored }: { data: SessionDetail; onRescored: () => void }) {
  return (
    <section className="card p-5 text-[13px]" aria-labelledby="rec-h">
      <h2 id="rec-h" className="text-[16px] font-semibold">
        Record
      </h2>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
        <dt className="text-faint">Consent</dt>
        <dd className="num">{data.consent_at ? `Given ${fmtDate(data.consent_at)}` : "—"}</dd>
        <dt className="text-faint">Email</dt>
        <dd className="truncate">{data.candidate_email || "—"}</dd>
        <dt className="text-faint">Response time</dt>
        <dd className="num">
          {data.latency.count ? `${fmtMs(data.latency.p50)} typical · ${fmtMs(data.latency.p95)} slowest 5%` : "—"}
        </dd>
        <dt className="text-faint">Evaluator</dt>
        <dd>{data.evaluation?.model || "—"}</dd>
      </dl>
      {data.evaluation?.status === "done" && (
        <div className="mt-4">
          {/* keyed by time, so the button is ready again once the new scores are in */}
          {data.evaluation.error && <p className="mb-2 text-[var(--warn)] [overflow-wrap:anywhere]">{data.evaluation.error}</p>}
          <ScoreAgain key={data.evaluation.updated_at} id={data.id} onDone={onRescored} label="Score again" />
        </div>
      )}
    </section>
  );
}

function TranscriptView({
  turns,
  interview,
  focus,
  evidenceTurns,
}: {
  turns: TurnRow[];
  interview: SessionDetail["interview"];
  focus: number | null;
  evidenceTurns: Set<number>;
}) {
  const names = Object.fromEntries(interview.criteria.map((c) => [c.id, c.name]));
  return (
    <section className="mt-10" aria-labelledby="tr-h">
      <h2 id="tr-h" className="text-[16px] font-semibold">
        Transcript
      </h2>
      {turns.length === 0 ? (
        <p className="mt-2 text-muted">Nothing has been said yet.</p>
      ) : (
        <ol className="mt-4 flex flex-col">
          {turns.map((t, i) => {
            const newTopic = i === 0 || turns[i - 1].topic_index !== t.topic_index;
            return (
              <li key={t.idx}>
                {newTopic && (
                  <p className="mb-2 mt-6 text-[13px] font-medium text-muted first:mt-0">
                    {names[interview.plan[t.topic_index]?.criterion_id] ?? "Opening"}
                  </p>
                )}
                <div
                  id={`turn-${t.idx}`}
                  className={`grid grid-cols-[52px_1fr] gap-3 rounded-md px-2 py-2 transition-colors sm:grid-cols-[52px_110px_1fr] ${
                    focus === t.idx ? "bg-[var(--accent-tint)]" : ""
                  }`}
                >
                  <span className="num pt-0.5 text-[12px] text-faint">{fmtClock(t.at_secs)}</span>
                  <span className="hidden pt-0.5 text-[12px] text-faint sm:block">
                    {t.role === "candidate" ? "Candidate" : "Interviewer"}
                    {t.interrupted && " · cut off"}
                  </span>
                  <p className={`min-w-0 text-[14px] leading-[1.6] [overflow-wrap:anywhere] ${t.role === "interviewer" ? "text-muted" : ""}`}>
                    <span className="text-[12px] text-faint sm:hidden">{t.role === "candidate" ? "Candidate: " : "Interviewer: "}</span>
                    {t.text}
                    {evidenceTurns.has(t.idx) && <span className="ml-2 inline-block h-2 w-2 rounded-full bg-[var(--accent)] align-middle" title="Cited as evidence" />}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function Decision({ session, onDone, disabled }: { session: SessionDetail; onDone: () => void; disabled: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState(session.decision_note || "");
  const [err, setErr] = useState("");
  async function decide(decision: string) {
    setBusy(decision);
    setErr("");
    try {
      await api(`/api/sessions/${session.id}/decision`, {
        method: "POST",
        recruiter: true,
        body: JSON.stringify({ decision, note }),
      });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="flex w-full flex-col gap-2 sm:w-auto sm:items-end">
      <div className="flex flex-wrap gap-2">
        {session.decision && (
          <span className="self-center text-[13px] text-muted">
            Decided: <span className="font-medium capitalize text-ink">{session.decision}</span>
          </span>
        )}
        <button className="btn btn-secondary" disabled={disabled || !!busy} onClick={() => decide("reject")}>
          {busy === "reject" ? "Saving…" : "Reject"}
        </button>
        <button className="btn btn-secondary" disabled={disabled || !!busy} onClick={() => decide("hold")}>
          Hold
        </button>
        <button className="btn btn-primary" disabled={disabled || !!busy} onClick={() => decide("advance")}>
          {busy === "advance" ? "Saving…" : "Advance"}
        </button>
      </div>
      {!disabled && (
        <input
          aria-label="Decision note"
          placeholder="Note for the team (optional)"
          className="field h-8 min-h-0 py-1 text-[13px] sm:w-[320px]"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={1000}
        />
      )}
      {err && <p className="text-[13px] text-[var(--bad)]">{err}</p>}
    </div>
  );
}
