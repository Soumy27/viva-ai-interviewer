"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useStoredString } from "@/lib/useBrowser";
import { api, ApiError, fmtClock } from "@/lib/api";
import type { StoredSession } from "@/lib/candidateStore";
import { useInterview, type Caption, type Speaker } from "@/lib/useInterview";
import { Wordmark } from "./Mark";

type PublicSession = {
  status: string;
  candidate_name: string;
  title: string;
  duration_mins: number;
  active_secs: number;
  topic_index: number;
  topic_count: number;
};

export function InterviewRoom({ sessionId }: { sessionId: string }) {
  const raw = useStoredString(`viva-session-${sessionId}`);
  const stored = useMemo<StoredSession | null | undefined>(() => {
    if (raw === undefined) return undefined;
    try {
      return raw ? (JSON.parse(raw) as StoredSession) : null;
    } catch {
      return null;
    }
  }, [raw]);
  const [info, setInfo] = useState<PublicSession | null>(null);
  const [loadErr, setLoadErr] = useState<{ missing: boolean; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const token = stored?.token;

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    api<PublicSession>(`/api/public/sessions/${sessionId}?token=${encodeURIComponent(token)}`)
      .then((d) => !cancelled && setInfo(d))
      .catch(
        (e) => !cancelled && setLoadErr({ missing: e instanceof ApiError && e.status === 404, message: (e as Error).message }),
      );
    return () => {
      cancelled = true;
    };
  }, [sessionId, token, attempt]);

  if (stored === undefined || (stored && !info && !loadErr)) {
    return (
      <Frame>
        <div className="my-auto flex flex-col gap-3" aria-busy="true">
          <div className="skeleton h-9 w-72" />
          <div className="skeleton h-5 w-56" />
        </div>
      </Frame>
    );
  }
  if (stored && loadErr && !loadErr.missing) {
    // The server is asleep or unreachable: the interview is fine, so never say it's gone.
    return (
      <Frame>
        <div className="my-auto max-w-[480px]" role="alert">
          <h1 className="text-[28px] font-semibold tracking-[-0.02em]">We can&apos;t reach the server</h1>
          <p className="mt-3 text-muted">Your interview is saved. The server may be waking up, which can take a minute.</p>
          <button
            className="btn btn-primary mt-6"
            onClick={() => {
              setLoadErr(null);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </div>
      </Frame>
    );
  }
  if (!stored || loadErr) {
    return (
      <Frame>
        <Notice title="We can't find this interview on this device">
          Open the interview link the recruiter sent you, on the same browser you started with.
        </Notice>
      </Frame>
    );
  }
  if (info!.status === "completed" || info!.status === "abandoned") {
    return (
      <Frame>
        <Finished name={info!.candidate_name} />
      </Frame>
    );
  }
  return <Room sessionId={sessionId} token={stored.token} info={info!} />;
}

function Room({ sessionId, token, info }: { sessionId: string; token: string; info: PublicSession }) {
  const iv = useInterview(sessionId, token);
  const resuming = info.status === "in_progress" && info.active_secs > 0;
  const duration = iv.live?.duration ?? info.duration_mins * 60;
  const timeLeft = iv.live?.time_left ?? Math.max(0, duration - info.active_secs);
  const topicIdx = iv.live?.topic_index ?? info.topic_index;
  const topicCount = iv.live?.topic_count ?? info.topic_count;

  if (iv.phase === "ended") {
    return (
      <Frame>
        <Finished name={info.candidate_name} />
      </Frame>
    );
  }

  if (iv.phase === "idle" || (iv.phase === "error" && !iv.captions.length)) {
    return (
      <Frame>
        <div className="my-auto max-w-[560px] rise">
          <h1 className="text-[32px] leading-[1.1] font-semibold tracking-[-0.02em] sm:text-[40px]">
            {resuming ? `Ready to continue, ${info.candidate_name.split(" ")[0]}?` : info.title}
          </h1>
          <p className="mt-4 text-[16px] text-muted">
            {resuming
              ? `You have about ${timeLeft < 90 ? "a minute" : `${Math.round(timeLeft / 60)} minutes`} left. The interviewer will pick up at the question you were on.`
              : `When you press start, the AI interviewer will greet you and ask the first question. Speak naturally; it waits for you to finish.`}
          </p>
          {iv.error && (
            <p role="alert" className="mt-5 rounded-md bg-[var(--bad-tint)] p-3 text-[14px] text-[var(--bad)]">
              {iv.error}
            </p>
          )}
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <button className="btn btn-primary btn-lg" onClick={iv.start}>
              {resuming ? "Continue interview" : "Start interview"}
            </button>
            <span className="text-[13px] text-faint">Your browser will ask to use the microphone.</span>
          </div>
        </div>
      </Frame>
    );
  }

  const connecting = iv.phase === "starting" || iv.phase === "connecting";

  return (
    <div className="theme-navy min-h-dvh">
    <div className="mx-auto flex min-h-dvh max-w-[1180px] flex-col px-4 pb-6 pt-5 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-4">
          <Wordmark />
          <span className="truncate text-[14px] text-muted">{info.title}</span>
        </div>
        <div className="flex items-center gap-5">
          <div className="text-right">
            <p className="text-[12px] text-faint">Time left</p>
            <p className={`num text-[20px] font-medium leading-tight ${timeLeft < 60 ? "text-[var(--warn)]" : ""}`}>
              {fmtClock(timeLeft)}
            </p>
          </div>
        </div>
      </header>

      {iv.phase === "reconnecting" && (
        <div role="status" className="mt-4 rounded-md bg-[var(--warn-tint)] px-4 py-2.5 text-[14px] text-[var(--warn)]">
          Connection lost. Reconnecting… your answers so far are saved.
        </div>
      )}
      {iv.phase === "error" && iv.error && (
        <div role="alert" className="mt-4 rounded-md bg-[var(--bad-tint)] px-4 py-2.5 text-[14px] text-[var(--bad)]">
          {iv.error}
        </div>
      )}

      <div className="mt-6 grid flex-1 gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <section className="card flex min-h-[340px] min-w-0 flex-col p-5 sm:p-7" aria-label="Interviewer">
          <div className="flex items-baseline justify-between gap-4">
            {iv.phase === "error" ? (
              <p className="text-[16px] font-medium">Not connected</p>
            ) : (
              <SpeakerState speaker={connecting ? "thinking" : iv.speaker} connecting={connecting} muted={iv.muted} />
            )}
            <Progress index={topicIdx} count={topicCount} name={iv.live?.topic_name ?? null} wrapping={iv.live?.wrapping_up} />
          </div>

          <VoiceLine micLevel={iv.micLevelRef} botLevel={iv.botLevelRef} muted={iv.muted} />

          <LastLine captions={iv.captions} />

          <div className="mt-auto flex flex-wrap items-center gap-3 pt-6">
            {iv.phase === "error" ? (
              <button className="btn btn-primary" onClick={() => window.location.reload()}>
                Reload and continue here
              </button>
            ) : (
              <>
                <button className="btn btn-secondary" onClick={iv.toggleMute} aria-pressed={iv.muted}>
                  {iv.muted ? "Unmute microphone" : "Mute microphone"}
                </button>
                <LeaveButton onLeave={iv.leave} />
              </>
            )}
            {iv.lastLatency != null && (
              <span className="num ml-auto text-[12px] text-faint" title="Time from when you stopped talking to the interviewer's first word">
                Response time {Math.round(iv.lastLatency * 1000)} ms
              </span>
            )}
          </div>
        </section>

        <Transcript captions={iv.captions} />
      </div>
      <p className="mt-4 text-[12px] text-faint">
        You&apos;re speaking with an AI interviewer. What you say is transcribed for the hiring team; the audio isn&apos;t stored.
      </p>
    </div>
    </div>
  );
}

function SpeakerState({ speaker, connecting, muted }: { speaker: Speaker; connecting: boolean; muted: boolean }) {
  const label = connecting
    ? "Connecting…"
    : speaker === "speaking"
      ? "Interviewer is speaking"
      : speaker === "thinking"
        ? "Interviewer is thinking"
        : muted
          ? "Your microphone is muted"
          : "Listening to you";
  return (
    <p className="flex items-center gap-2.5 text-[16px] font-medium" aria-live="polite">
      <span
        className={`inline-block size-2.5 rounded-full ${
          speaker === "speaking" && !connecting ? "bg-[var(--accent)]" : muted ? "bg-[var(--bad)]" : "bg-[var(--ink)]"
        } ${speaker === "thinking" || connecting ? "animate-pulse" : ""}`}
        aria-hidden="true"
      />
      {label}
    </p>
  );
}

function Progress({ index, count, name, wrapping }: { index: number; count: number; name: string | null; wrapping?: boolean }) {
  if (!count) return null;
  const shown = Math.min(index + 1, count);
  return (
    <div className="hidden min-w-0 text-right sm:block">
      <p className="text-[12px] text-faint">{wrapping ? "Wrapping up" : `Topic ${shown} of ${count}`}</p>
      {!wrapping && name && <p className="truncate text-[14px] text-muted">{name}</p>}
      <div className="mt-1.5 flex justify-end gap-1" aria-hidden="true">
        {Array.from({ length: count }).map((_, i) => (
          <span key={i} className={`h-1 w-6 rounded-full ${i < index || wrapping ? "bg-[var(--ink)]" : i === index ? "bg-[var(--accent)]" : "bg-[var(--rule)]"}`} />
        ))}
      </div>
    </div>
  );
}

/**
 * The voice line: a scrolling record of the conversation's sound. The interviewer's voice
 * draws above the centre line in blue, the candidate's below in ink, from real audio levels.
 */
function VoiceLine({
  micLevel,
  botLevel,
  muted,
}: {
  micLevel: RefObject<number>;
  botLevel: RefObject<number>;
  muted: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const mutedRef = useRef(muted);
  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const bars: { up: number; down: number }[] = [];
    let raf = 0;
    let last = 0;
    const styles = getComputedStyle(el);
    const accent = styles.getPropertyValue("--accent").trim() || "#2f6bff";
    const ink = styles.getPropertyValue("--ink").trim() || "#1e1e1c";
    const rule = styles.getPropertyValue("--rule").trim() || "#ede7dc";

    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      if (t - last < (reduce ? 250 : 50)) return;
      last = t;
      const dpr = window.devicePixelRatio || 1;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (el.width !== Math.round(w * dpr)) {
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const pitch = 5;
      const max = Math.ceil(w / pitch);
      bars.push({
        up: Math.min(1, (botLevel.current || 0) * 5),
        down: mutedRef.current ? 0 : Math.min(1, (micLevel.current || 0) * 7),
      });
      while (bars.length > max) bars.shift();
      ctx.clearRect(0, 0, w, h);
      const mid = h / 2;
      ctx.fillStyle = rule;
      ctx.fillRect(0, mid - 0.5, w, 1);
      const amp = mid - 6;
      for (let i = 0; i < bars.length; i++) {
        const x = w - (bars.length - i) * pitch;
        const b = bars[i];
        if (b.up > 0.02) {
          ctx.fillStyle = accent;
          const bh = Math.max(2, b.up * amp);
          ctx.fillRect(x, mid - 2 - bh, 3, bh);
        }
        if (b.down > 0.02) {
          ctx.fillStyle = ink;
          const bh = Math.max(2, b.down * amp);
          ctx.fillRect(x, mid + 2, 3, bh);
        }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [micLevel, botLevel]);

  return (
    <div className="mt-6">
      <canvas ref={canvas} className="block h-[140px] w-full sm:h-[180px]" role="img" aria-label="Live audio levels: interviewer above the line, you below" />
      <div className="mt-2 flex justify-between text-[12px] text-faint">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-1 rounded-sm bg-[var(--accent)]" aria-hidden="true" /> Interviewer
        </span>
        <span className="flex items-center gap-1.5">
          You <span className="inline-block h-2.5 w-1 rounded-sm bg-[var(--ink)]" aria-hidden="true" />
        </span>
      </div>
    </div>
  );
}

function LastLine({ captions }: { captions: Caption[] }) {
  const last = [...captions].reverse().find((c) => c.role === "interviewer");
  return (
    <p className="mt-6 min-h-[3.2em] max-w-[60ch] text-[18px] leading-[1.45] [overflow-wrap:anywhere] sm:text-[20px]" aria-live="polite">
      {last ? last.text : <span className="text-faint">The interviewer will speak first.</span>}
    </p>
  );
}

function Transcript({ captions }: { captions: Caption[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Scroll only the transcript box. scrollIntoView would also move the page itself,
    // sideways too when a line is wide.
    const el = box.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [captions]);
  return (
    <section className="card flex max-h-[70dvh] min-h-[260px] min-w-0 flex-col" aria-label="Live transcript">
      <h2 className="rule-b px-5 py-3.5 text-[14px] font-medium">Live transcript</h2>
      <div ref={box} className="flex-1 overflow-y-auto overflow-x-hidden px-5 py-4">
        {captions.length === 0 ? (
          <p className="text-[14px] text-faint">What you and the interviewer say will appear here.</p>
        ) : (
          <ol className="flex flex-col gap-4">
            {captions.map((c) => (
              <li key={c.id} className="rise">
                <p className="text-[12px] text-faint">
                  {c.role === "interviewer" ? "Interviewer" : "You"}
                  {c.interrupted ? " · interrupted" : ""}
                </p>
                <p className={`mt-0.5 text-[14px] leading-[1.55] [overflow-wrap:anywhere] ${c.role === "interviewer" ? "text-muted" : ""}`}>{c.text}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

function LeaveButton({ onLeave }: { onLeave: () => void }) {
  const [confirm, setConfirm] = useState(false);
  if (!confirm)
    return (
      <button className="btn btn-ghost" onClick={() => setConfirm(true)}>
        Leave
      </button>
    );
  return (
    <span className="flex items-center gap-2 text-[13px]">
      End the interview now? Your answers so far go to the hiring team.
      <button className="btn btn-secondary h-8 px-3" onClick={() => setConfirm(false)}>
        Keep going
      </button>
      <button
        className="btn btn-primary h-8 px-3"
        onClick={onLeave}
      >
        End interview
      </button>
    </span>
  );
}

function Finished({ name }: { name: string }) {
  return (
    <div className="my-auto max-w-[520px] rise">
      <h1 className="text-[32px] leading-[1.1] font-semibold tracking-[-0.02em] sm:text-[40px]">
        Thanks, {name.split(" ")[0]}. That&apos;s the interview done.
      </h1>
      <p className="mt-4 text-[16px] text-muted">
        The hiring team will review your conversation and get back to you. You can close this tab.
      </p>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="my-auto max-w-[480px]">
      <h1 className="text-[28px] font-semibold tracking-[-0.02em]">{title}</h1>
      <p className="mt-3 text-muted">{children}</p>
      <Link href="/" className="link mt-6 inline-block">
        Go to Viva
      </Link>
    </div>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="theme-navy min-h-dvh">
      <div className="mx-auto flex min-h-dvh max-w-[1080px] flex-col px-5 py-6 sm:px-8">
        <header>
          <Wordmark />
        </header>
        {children}
      </div>
    </div>
  );
}
