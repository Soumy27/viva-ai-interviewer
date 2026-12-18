"use client";

import Link from "next/link";
import { useState } from "react";
import { useBrowserValue } from "@/lib/useBrowser";
import {
  api,
  fmtClock,
  fmtDate,
  REC_LABEL,
  REC_PILL,
  STATUS_LABEL,
  type InterviewDetail,
  type PlanTopic,
} from "@/lib/api";
import { ErrorNote, LoadingRows, PageTitle } from "./States";
import { useLoad } from "./useLoad";

export function InterviewDetailView({ id }: { id: string }) {
  const { data, error, reload, setData } = useLoad<InterviewDetail>(`/api/interviews/${id}`, 10000);
  const [tab, setTab] = useState<"candidates" | "questions">("candidates");

  if (error && !data) return <ErrorNote message={error} onRetry={reload} />;
  if (!data) return <LoadingRows rows={6} />;

  const done = data.sessions.filter((s) => s.status === "completed");
  const toReview = done.filter((s) => !s.decision);

  return (
    <div className="max-w-[1100px]">
      <p className="text-[13px]">
        <Link href="/recruiter" className="text-faint hover:text-ink">
          Interviews
        </Link>
      </p>
      <PageTitle
        title={data.title}
        sub={
          <span className="num">
            {data.duration_mins} min · {data.criteria.length} criteria ·{" "}
            {toReview.length > 0 ? (
              <span className="text-ink">{toReview.length} waiting for your decision</span>
            ) : (
              `${done.length} completed`
            )}
          </span>
        }
      />

      <ShareLink id={data.id} />

      <div role="tablist" className="mt-8 flex gap-6 border-b border-[var(--rule)]">
        {(["candidates", "questions"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className="tab" onClick={() => setTab(t)}>
            {t === "candidates" ? `Candidates ${data.sessions.length ? data.sessions.length : ""}` : "Questions and rubric"}
          </button>
        ))}
      </div>

      <div className="mt-6">
        {tab === "candidates" ? (
          <Candidates data={data} />
        ) : (
          <Questions
            data={data}
            onSaved={(plan) => setData({ ...data, plan })}
          />
        )}
      </div>
    </div>
  );
}

function ShareLink({ id }: { id: string }) {
  const origin = useBrowserValue(() => window.location.origin);
  const url = origin ? `${origin}/i/${id}` : "";
  const [copied, setCopied] = useState<"" | "Copied" | "Select and copy it">("");
  return (
    <div className="card mt-6 flex flex-wrap items-center gap-3 p-4">
      <div className="min-w-0 flex-1">
        <p className="text-[12px] text-faint">Candidate link</p>
        <p className="truncate font-mono text-[13px]">{url || "…"}</p>
      </div>
      <button
        className="btn btn-primary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied("Copied");
          } catch {
            setCopied("Select and copy it"); // the browser refused clipboard access
          }
          setTimeout(() => setCopied(""), 1800);
        }}
      >
        {copied || "Copy link"}
      </button>
      <a href={url} target="_blank" rel="noreferrer" className="btn btn-secondary">
        Open as candidate
      </a>
    </div>
  );
}

function Candidates({ data }: { data: InterviewDetail }) {
  if (data.sessions.length === 0)
    return (
      <div className="card px-6 py-10">
        <h2 className="text-[16px] font-semibold">No candidates yet</h2>
        <p className="mt-1.5 text-muted">Send the candidate link above. Each interview appears here as it starts, and its evaluation when it finishes.</p>
      </div>
    );
  return (
    <table className="w-full text-left">
      <thead>
        <tr className="text-[13px] text-faint">
          <th className="pb-2 font-normal">Candidate</th>
          <th className="pb-2 font-normal">Recommendation</th>
          <th className="pb-2 text-right font-normal">Score</th>
          <th className="hidden pb-2 text-right font-normal sm:table-cell">Talked</th>
          <th className="hidden pb-2 pl-8 font-normal md:table-cell">Decision</th>
          <th className="hidden pb-2 text-right font-normal md:table-cell">Started</th>
        </tr>
      </thead>
      <tbody>
        {data.sessions.map((s) => (
          <tr key={s.id} className="rule-t group">
            <td className="py-3.5 pr-4">
              <Link href={`/recruiter/sessions/${s.id}`} className="font-medium underline-offset-4 group-hover:underline">
                {s.candidate_name}
              </Link>
              <span className="block text-[12px] text-faint">{STATUS_LABEL[s.status] || s.status}</span>
            </td>
            <td className="py-3.5 pr-4">
              {s.recommendation ? (
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className={`pill ${REC_PILL[s.recommendation]}`}>{REC_LABEL[s.recommendation]}</span>
                  {s.needs_human_review && <span className="pill pill-warn">Check</span>}
                </span>
              ) : s.evaluation_status === "running" || s.evaluation_status === "pending" ? (
                <span className="text-[13px] text-faint">Evaluating…</span>
              ) : s.evaluation_status === "failed" ? (
                <span className="text-[13px] text-[var(--bad)]">Evaluation failed</span>
              ) : (
                <span className="text-faint">—</span>
              )}
            </td>
            <td className="num py-3.5 text-right font-medium">{s.overall_score != null ? s.overall_score.toFixed(1) : <span className="font-normal text-faint">—</span>}</td>
            <td className="num hidden py-3.5 text-right text-muted sm:table-cell">{s.active_secs ? fmtClock(s.active_secs) : "—"}</td>
            <td className="hidden py-3.5 pl-8 md:table-cell">
              {s.decision ? <span className="capitalize">{s.decision}</span> : <span className="text-faint">—</span>}
            </td>
            <td className="num hidden py-3.5 text-right text-muted md:table-cell">{fmtDate(s.created_at)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Questions({ data, onSaved }: { data: InterviewDetail; onSaved: (p: PlanTopic[]) => void }) {
  const [plan, setPlan] = useState<PlanTopic[]>(data.plan);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [err, setErr] = useState("");
  const locked = data.sessions.some((s) => s.status !== "consented"); // the server enforces this too
  const dirty = JSON.stringify(plan) !== JSON.stringify(data.plan);
  const crit = Object.fromEntries(data.criteria.map((c) => [c.id, c]));

  async function save() {
    setState("saving");
    try {
      const iv = await api<InterviewDetail>(`/api/interviews/${data.id}/plan`, {
        method: "PUT",
        recruiter: true,
        body: JSON.stringify(plan),
      });
      onSaved(iv.plan);
      setState("saved");
      setTimeout(() => setState("idle"), 1600);
    } catch (e) {
      setErr((e as Error).message);
      setState("error");
    }
  }

  return (
    <div>
      <p className="max-w-[70ch] text-muted">
        Every candidate is asked these questions in this order. The interviewer may ask up to two follow-ups per topic, only
        about what the candidate already said.{" "}
        {locked
          ? "A candidate has already started, so the questions are fixed. Create a new interview to ask different ones."
          : "You can edit them until the first candidate starts."}
      </p>
      <ol className="mt-6 flex flex-col gap-4">
        {plan.map((t, i) => {
          const c = crit[t.criterion_id];
          return (
            <li key={t.criterion_id} className="card p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-semibold">
                  {i + 1}. {c?.name}
                </h3>
                <span className="num text-[12px] text-faint">Weight ×{c?.weight}</span>
              </div>
              {c?.description && <p className="mt-1 text-[13px] text-muted">{c.description}</p>}
              <label className="label mt-4" htmlFor={`q-${i}`}>
                Question
              </label>
              <textarea
                id={`q-${i}`}
                className="field"
                rows={2}
                value={t.question}
                readOnly={locked}
                maxLength={400}
                onChange={(e) => setPlan((p) => p.map((x, j) => (j === i ? { ...x, question: e.target.value } : x)))}
              />
              {t.probe_hints.length > 0 && (
                <p className="mt-3 text-[13px] text-muted">
                  <span className="text-faint">Follow-up angles: </span>
                  {t.probe_hints.join(" · ")}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      <div className={`mt-5 items-center gap-3 ${locked ? "hidden" : "flex"}`}>
        <button className="btn btn-primary" disabled={!dirty || state === "saving"} onClick={save}>
          {state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "Save questions"}
        </button>
        {dirty && (
          <button className="btn btn-ghost" onClick={() => setPlan(data.plan)}>
            Discard changes
          </button>
        )}
        {state === "error" && <span className="text-[13px] text-[var(--bad)]">{err}</span>}
      </div>
    </div>
  );
}
