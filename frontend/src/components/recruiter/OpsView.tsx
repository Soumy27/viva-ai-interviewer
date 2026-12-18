"use client";

import { fmtMs, type Ops, type Pct } from "@/lib/api";
import { ErrorNote, LoadingRows, PageTitle } from "./States";
import { useLoad } from "./useLoad";

const TARGET = 1.5; // seconds, voice-to-voice

export function OpsView() {
  const { data, error, reload } = useLoad<Ops>("/api/ops", 5000);
  if (error && !data) return <ErrorNote message={error} onRetry={reload} />;
  if (!data) return <LoadingRows rows={6} />;

  const v = data.latency.voice_to_voice;
  const over = data.series.filter((s) => s.total > TARGET).length;
  const finding = !v.count
    ? "No interview turns measured yet. Numbers appear after the first real interview."
    : v.p95! <= TARGET
      ? `Responsive: 95% of replies started within ${fmtMs(v.p95)}, under the ${TARGET}s target.`
      : `${over} of the last ${data.series.length} replies took longer than ${TARGET}s. ${slowest(data)} is the slowest stage.`;

  return (
    <div className="max-w-[1180px]">
      <PageTitle title="Operations" sub="Last 7 days. Updates every 5 seconds." />
      <p className="mt-4 text-[15px]">{finding}</p>

      <div className="card mt-6 grid grid-cols-2 divide-[var(--rule)] md:grid-cols-4 md:divide-x">
        <Kpi label="Live interviews now" value={String(data.live_interviews)} />
        <Kpi label="Typical response time" value={fmtMs(v.p50)} sub="voice to voice, p50" />
        <Kpi label="Slowest 5%" value={fmtMs(v.p95)} sub={`p95 · target ${TARGET * 1000} ms`} warn={v.p95 != null && v.p95 > TARGET} />
        <Kpi label="Turns measured" value={v.count.toLocaleString()} sub={`${data.quality.turns_total.toLocaleString()} turns spoken`} />
      </div>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1.7fr_1fr]">
        <section className="card p-5">
          <h2 className="text-[16px] font-semibold">Response time per reply</h2>
          <p className="mt-0.5 text-[13px] text-muted">From the candidate going quiet to the interviewer&apos;s first sound. Dashed line: {TARGET}s target.</p>
          <Series data={data} />
        </section>
        <section className="card p-5">
          <h2 className="text-[16px] font-semibold">Where the time goes</h2>
          <p className="mt-0.5 text-[13px] text-muted">The three parts of every reply, p50 and p95. Greetings are not counted.</p>
          <Stages l={data.latency} />
        </section>
      </div>

      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <section className="card p-5">
          <h2 className="text-[16px] font-semibold">Conversation quality</h2>
          <dl className="mt-3 flex flex-col">
            <Row k="Candidate interrupted the interviewer" v={data.quality.barge_ins} />
            <Row k="Reconnected after a drop or refresh" v={data.quality.reconnects} />
            <Row k="Long silences the interviewer checked on" v={data.quality.idle_nudges} />
            <Row k="Tried to instruct the AI" v={data.quality.injection_attempts} warn />
            <Row k="Switched to a backup model (main model busy)" v={data.quality.llm_failovers ?? 0} />
          </dl>
        </section>
        <section className="card p-5">
          <h2 className="text-[16px] font-semibold">Evaluation quality</h2>
          <dl className="mt-3 flex flex-col">
            <Row k="Evaluations done" v={data.evaluations.done || 0} />
            <Row k="Evaluations failed" v={data.evaluations.failed || 0} warn />
            <Row k="Restarted after a server restart" v={data.quality.evaluation_retries ?? 0} />
            <Row k="Flagged for a human check" v={data.quality.evaluations_needing_review} />
            <Row k="Made-up quotes caught and removed" v={data.quality.unverified_quotes_dropped} />
            <Row k="Interviews in progress" v={data.sessions.in_progress || 0} />
            <Row k="Interviews completed" v={data.sessions.completed || 0} />
          </dl>
        </section>
      </div>
    </div>
  );
}

function slowest(d: Ops) {
  const s = [
    ["Hearing they've finished", d.latency.listen.p50],
    ["Deciding what to say", d.latency.llm.p50],
    ["Starting to speak", d.latency.speak.p50],
  ] as const;
  return [...s].sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))[0][0];
}

function Kpi({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className="p-5">
      <p className="text-[13px] text-muted">{label}</p>
      <p className={`num mt-1 text-[30px] leading-tight ${warn ? "text-[var(--warn)]" : ""}`}>{value}</p>
      {sub && <p className="num mt-0.5 text-[12px] text-faint">{sub}</p>}
    </div>
  );
}

function Row({ k, v, warn }: { k: string; v: number; warn?: boolean }) {
  return (
    <div className="rule-t flex justify-between gap-4 py-2.5 first:border-t-0">
      <dt className="text-[14px]">{k}</dt>
      <dd className={`num text-[14px] ${v === 0 ? "text-faint" : warn ? "font-medium text-[var(--warn)]" : "font-medium"}`}>{v}</dd>
    </div>
  );
}

function Stages({ l }: { l: Ops["latency"] }) {
  const rows: [string, string, Pct][] = [
    ["Hearing they've finished", "Short pause, then Gnani's transcript", l.listen],
    ["Deciding what to say", "Groq, with Gemini as backup", l.llm],
    ["Starting to speak", "Gnani's voice", l.speak],
  ];
  const max = Math.max(0.5, ...rows.map(([, , p]) => p.p95 ?? 0));
  return (
    <ul className="mt-5 flex flex-col gap-5">
      {rows.map(([name, how, p]) => (
        <li key={name}>
          <div className="flex flex-wrap justify-between gap-x-3 text-[14px]">
            <span>{name}</span>
            <span className="num shrink-0 whitespace-nowrap text-muted">
              {fmtMs(p.p50)} <span className="text-faint">/ {fmtMs(p.p95)}</span>
            </span>
          </div>
          <p className="mt-0.5 text-[12px] text-faint">{how}</p>
          <div className="relative mt-2 h-2 rounded-sm bg-[var(--rule)]">
            {p.p95 != null && <span className="absolute inset-y-0 left-0 rounded-sm bg-[var(--sand)]" style={{ width: `${(p.p95 / max) * 100}%` }} />}
            {p.p50 != null && <span className="absolute inset-y-0 left-0 rounded-sm bg-[var(--accent)]" style={{ width: `${(p.p50 / max) * 100}%` }} />}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Series({ data }: { data: Ops }) {
  const pts = data.series.slice(-80);
  const W = 640;
  const H = 200;
  const pad = { l: 36, r: 8, t: 10, b: 20 };
  if (!pts.length)
    return (
      <div className="mt-4 flex h-[200px] items-center justify-center rounded-md border border-dashed border-[var(--border)] text-[13px] text-faint">
        No replies measured yet
      </div>
    );
  const max = Math.max(TARGET * 1.4, ...pts.map((p) => p.total));
  const x = (i: number) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const ticks = [0, 1, 2, 3, 4, 5].filter((t) => t <= max);
  const path = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.total).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-4 h-auto w-full" role="img" aria-label={`Response times of the last ${pts.length} replies`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--rule)" />
          <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--faint)">
            {t}s
          </text>
        </g>
      ))}
      <line x1={pad.l} x2={W - pad.r} y1={y(TARGET)} y2={y(TARGET)} stroke="var(--faint)" strokeDasharray="4 4" />
      <path d={path} fill="none" stroke="var(--accent)" strokeWidth="1.75" strokeLinejoin="round" />
      {pts.map((p, i) =>
        p.total > TARGET ? <circle key={i} cx={x(i)} cy={y(p.total)} r="3" fill="var(--warn)" /> : null,
      )}
    </svg>
  );
}
