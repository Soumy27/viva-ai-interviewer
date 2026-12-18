import type { ReactNode } from "react";

/** Tiny SVG diagram kit that uses the app's tokens, so diagrams follow light and dark mode. */
export function Diagram({ w, h, label, children }: { w: number; h: number; label: string; children: ReactNode }) {
  return (
    <figure className="card overflow-x-auto p-4 sm:p-6">
      <svg viewBox={`0 0 ${w} ${h}`} className="h-auto w-full min-w-[620px]" role="img" aria-label={label} fontFamily="var(--font-geist-sans), system-ui, sans-serif">
        <defs>
          <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--muted)" />
          </marker>
          <marker id="arr-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--accent)" />
          </marker>
        </defs>
        {children}
      </svg>
      <figcaption className="sr-only">{label}</figcaption>
    </figure>
  );
}

export function Node({
  x,
  y,
  w,
  h = 56,
  title,
  sub,
  tone = "plain",
}: {
  x: number;
  y: number;
  w: number;
  h?: number;
  title: string;
  sub?: string;
  tone?: "plain" | "accent" | "ink" | "ghost";
}) {
  const fill = tone === "ink" ? "var(--ink)" : tone === "accent" ? "var(--accent-tint)" : tone === "ghost" ? "var(--raised)" : "var(--surface)";
  const stroke = tone === "accent" ? "var(--accent)" : tone === "ink" ? "var(--ink)" : "var(--control)";
  const text = tone === "ink" ? "var(--ground)" : "var(--ink)";
  const subText = tone === "ink" ? "var(--surface)" : "var(--muted)";
  const lines = sub ? sub.split("\n") : [];
  const top = y + h / 2 - (lines.length * 16) / 2 - 3;
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx="8" fill={fill} stroke={stroke} strokeDasharray={tone === "ghost" ? "4 4" : undefined} />
      <text x={x + w / 2} y={top + 4} textAnchor="middle" fontSize="15.5" fontWeight="600" fill={text} dominantBaseline="middle">
        {title}
      </text>
      {lines.map((l, i) => (
        <text key={i} x={x + w / 2} y={top + 23 + i * 16} textAnchor="middle" fontSize="13" fill={subText} fillOpacity={tone === "ink" ? 0.8 : 1} dominantBaseline="middle">
          {l}
        </text>
      ))}
    </g>
  );
}

export function Arrow({
  d,
  label,
  lx,
  ly,
  accent,
  dashed,
  both,
}: {
  d: string;
  label?: string;
  lx?: number;
  ly?: number;
  accent?: boolean;
  dashed?: boolean;
  both?: boolean;
}) {
  const m = accent ? "url(#arr-accent)" : "url(#arr)";
  return (
    <g>
      <path
        d={d}
        fill="none"
        stroke={accent ? "var(--accent)" : "var(--muted)"}
        strokeWidth={accent ? 2 : 1.4}
        strokeDasharray={dashed ? "5 4" : undefined}
        markerEnd={m}
        markerStart={both ? m : undefined}
      />
      {label && (
        <text x={lx} y={ly} textAnchor="middle" fontSize="12.5" fill={accent ? "var(--accent-text)" : "var(--muted)"}>
          {label}
        </text>
      )}
    </g>
  );
}

export function Zone({ x, y, w, h, label }: { x: number; y: number; w: number; h: number; label: string }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx="12" fill="none" stroke="var(--border)" strokeDasharray="6 5" />
      <text x={x + 14} y={y + 20} fontSize="12.5" fill="var(--faint)">
        {label}
      </text>
    </g>
  );
}
