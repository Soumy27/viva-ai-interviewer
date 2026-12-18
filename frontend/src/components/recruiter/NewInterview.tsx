"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, type Interview } from "@/lib/api";
import { PageTitle } from "./States";

type Row = { name: string; description: string; weight: number };

const EXAMPLE: { title: string; description: string; criteria: Row[] } = {
  title: "Full-stack engineer",
  description:
    "Builds product features end to end in TypeScript/React and Python/FastAPI on Postgres. Owns features from design to production, works closely with product.",
  criteria: [
    { name: "API and system design", description: "Designs clear APIs, reasons about data models, scale and failure modes.", weight: 2 },
    { name: "Frontend craft", description: "Builds accessible, fast React UIs; state management and performance trade-offs.", weight: 1 },
    { name: "Debugging production issues", description: "Methodical root-cause analysis, observability, calm under pressure.", weight: 1.5 },
    { name: "Ownership and communication", description: "Takes things to done, explains trade-offs to non-engineers.", weight: 1 },
  ],
};

export function NewInterview() {
  const router = useRouter();
  // The landing page's closing sentence can pass the role in (?title=...). This form only renders
  // after the key gate has mounted, so reading the URL here is client-only.
  const [title, setTitle] = useState(() =>
    typeof window === "undefined" ? "" : (new URLSearchParams(window.location.search).get("title") ?? "").slice(0, 120),
  );
  const [description, setDescription] = useState("");
  const [duration, setDuration] = useState(10);
  const [rows, setRows] = useState<Row[]>([{ name: "", description: "", weight: 1 }]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const update = (i: number, patch: Partial<Row>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const valid = title.trim().length > 1 && rows.length > 0 && rows.every((r) => r.name.trim().length > 1);
  const perTopic = Math.round((duration * 60 * 0.9) / Math.max(1, rows.length));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const iv = await api<Interview>("/api/interviews", {
        method: "POST",
        recruiter: true,
        body: JSON.stringify({
          title: title.trim(),
          role_description: description.trim(),
          duration_mins: duration,
          criteria: rows.map((r) => ({ ...r, name: r.name.trim(), description: r.description.trim() })),
        }),
      });
      router.push(`/recruiter/interviews/${iv.id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="max-w-[760px]">
      <PageTitle
        title="New interview"
        sub="Describe the role and what to assess. Viva writes one fixed question per criterion, which you can edit before sharing."
        actions={
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setTitle(EXAMPLE.title);
              setDescription(EXAMPLE.description);
              setRows(EXAMPLE.criteria);
            }}
          >
            Fill with an example
          </button>
        }
      />

      <form onSubmit={submit} className="mt-8 flex flex-col gap-6">
        <div className="card flex flex-col gap-5 p-5 sm:p-6">
          <div>
            <label className="label" htmlFor="title">
              Role title
            </label>
            <input id="title" className="field" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />
          </div>
          <div>
            <label className="label" htmlFor="desc">
              About the role <span className="font-normal text-faint">(the interviewer uses this for context)</span>
            </label>
            <textarea id="desc" className="field" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
          </div>
          <div className="max-w-[280px]">
            <label className="label" htmlFor="dur">
              Length
            </label>
            <select id="dur" className="field" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
              {[3, 5, 8, 10, 12, 15, 20].map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
            <p className="hint mt-1.5 num">About {Math.floor(perTopic / 60)}:{String(perTopic % 60).padStart(2, "0")} per criterion</p>
          </div>
        </div>

        <div className="card p-5 sm:p-6">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="text-[16px] font-semibold">What to assess</h2>
            <span className="text-[12px] text-faint num">{rows.length} of 6</span>
          </div>
          <p className="mt-1 text-[13px] text-muted">
            Each criterion becomes a topic, scored 1–5 against the same anchors for every candidate. Weight how much it counts.
          </p>
          <ol className="mt-5 flex flex-col">
            {rows.map((r, i) => (
              <li key={i} className={`grid gap-3 py-4 sm:grid-cols-[1fr_120px] ${i ? "rule-t" : ""}`}>
                <div className="flex flex-col gap-2">
                  <input
                    aria-label={`Criterion ${i + 1} name`}
                    placeholder="e.g. API and system design"
                    className="field font-medium"
                    value={r.name}
                    onChange={(e) => update(i, { name: e.target.value })}
                    maxLength={80}
                    required
                  />
                  <input
                    aria-label={`Criterion ${i + 1} description`}
                    placeholder="What does good look like? (optional)"
                    className="field"
                    value={r.description}
                    onChange={(e) => update(i, { description: e.target.value })}
                    maxLength={400}
                  />
                </div>
                <div className="flex items-start gap-2 sm:flex-col sm:items-stretch">
                  <select
                    aria-label={`Criterion ${i + 1} weight`}
                    className="field"
                    value={r.weight}
                    onChange={(e) => update(i, { weight: Number(e.target.value) })}
                  >
                    <option value={0.5}>Weight ×0.5</option>
                    <option value={1}>Weight ×1</option>
                    <option value={1.5}>Weight ×1.5</option>
                    <option value={2}>Weight ×2</option>
                    <option value={3}>Weight ×3</option>
                  </select>
                  {rows.length > 1 && (
                    <button type="button" className="btn btn-ghost h-8 px-2 text-[13px]" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ol>
          {rows.length < 6 && (
            <button type="button" className="btn btn-secondary mt-2" onClick={() => setRows((x) => [...x, { name: "", description: "", weight: 1 }])}>
              Add criterion
            </button>
          )}
        </div>

        {err && (
          <p role="alert" className="text-[14px] text-[var(--bad)]">
            {err}
          </p>
        )}
        <div className="flex items-center gap-3">
          <button className="btn btn-primary btn-lg" disabled={!valid || busy}>
            {busy ? "Writing the questions…" : "Create interview"}
          </button>
          {busy && <span className="text-[13px] text-faint">This takes a few seconds.</span>}
        </div>
      </form>
    </div>
  );
}
