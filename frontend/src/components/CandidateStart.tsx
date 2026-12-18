"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { latestForInterview, saveSession, type StoredSession } from "@/lib/candidateStore";
import { Wordmark } from "./Mark";

type PublicInterview = { id: string; title: string; duration_mins: number; topic_count: number; consent_text: string };
type PublicSession = { status: string };

export function CandidateStart({ interviewId }: { interviewId: string }) {
  const router = useRouter();
  const [iv, setIv] = useState<PublicInterview | null>(null);
  const [loadErr, setLoadErr] = useState<{ missing: boolean; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [resume, setResume] = useState<StoredSession | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    api<PublicInterview>(`/api/public/interviews/${interviewId}`)
      .then(setIv)
      .catch((e) => setLoadErr({ missing: e instanceof ApiError && e.status === 404, message: (e as Error).message }));
    const prev = latestForInterview(interviewId);
    if (prev) {
      api<PublicSession>(`/api/public/sessions/${prev.sessionId}?token=${encodeURIComponent(prev.token)}`)
        .then((s) => (s.status === "in_progress" || s.status === "consented") && setResume(prev))
        .catch(() => {});
    }
  }, [interviewId, attempt]);

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!consent) return;
    setBusy(true);
    setErr("");
    try {
      const res = await api<{ session_id: string; token: string }>(`/api/public/interviews/${interviewId}/sessions`, {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), email: email.trim(), consent: true }),
      });
      saveSession({ sessionId: res.session_id, token: res.token, interviewId, name: name.trim() });
      router.push(`/interview/${res.session_id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="theme-navy min-h-dvh">
    <div className="mx-auto flex min-h-dvh max-w-[1080px] flex-col px-5 py-6 sm:px-8">
      <header className="flex items-center justify-between">
        <Wordmark />
        <span className="text-[13px] text-faint">Screening interview</span>
      </header>

      {loadErr && !loadErr.missing ? (
        <div className="my-auto max-w-[460px] py-16" role="alert">
          <h1 className="text-[28px] font-semibold tracking-[-0.02em]">We can&apos;t reach the server</h1>
          <p className="mt-3 text-muted">Your link is fine. The server may be waking up, which can take a minute.</p>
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
      ) : loadErr ? (
        <div className="my-auto max-w-[460px] py-16">
          <h1 className="text-[28px] font-semibold tracking-[-0.02em]">This link doesn&apos;t work</h1>
          <p className="mt-3 text-muted">{loadErr.message}. Ask the recruiter who sent it for a new link.</p>
        </div>
      ) : !iv ? (
        <div className="my-auto flex flex-col gap-3 py-16" aria-busy="true">
          <div className="skeleton h-9 w-80 max-w-full" />
          <div className="skeleton h-5 w-64 max-w-full" />
        </div>
      ) : (
        <div className="grid flex-1 items-start gap-10 py-10 lg:grid-cols-[1.1fr_1fr] lg:gap-16 lg:py-16">
          <section className="rise">
            <h1 className="text-[40px] leading-[0.98] font-medium tracking-[-0.045em] sm:text-[64px]">{iv.title}</h1>
            <p className="mt-4 max-w-[52ch] text-[16px] text-muted">
              A {iv.duration_mins}-minute spoken interview with an AI interviewer, covering {iv.topic_count}{" "}
              {iv.topic_count === 1 ? "topic" : "topics"}. Everyone applying for this role gets the same questions.
            </p>

            <dl className="mt-10 grid max-w-[520px] gap-x-8 gap-y-6 sm:grid-cols-2">
              <Fact term="You'll talk, it listens">Answer out loud as you would to a person. You can interrupt it.</Fact>
              <Fact term="Ask it to repeat">Say “could you repeat that?” at any time. It doesn&apos;t count against you.</Fact>
              <Fact term="If you drop out">Reopen this page. It picks up at the same question with the time you had left.</Fact>
              <Fact term="Best setup">A quiet room and headphones, so the interviewer doesn&apos;t hear itself.</Fact>
            </dl>
          </section>

          <section className="card p-6 sm:p-7 rise" style={{ animationDelay: "80ms" }}>
            {resume ? (
              <div className="flex flex-col gap-4">
                <h2 className="text-[18px] font-semibold">Welcome back, {resume.name.split(" ")[0]}</h2>
                <p className="text-muted">Your interview is saved. Continue where you stopped.</p>
                <Link href={`/interview/${resume.sessionId}`} className="btn btn-primary btn-lg self-start">
                  Continue interview
                </Link>
                <button className="text-left text-[13px] text-faint hover:text-ink" onClick={() => setResume(null)}>
                  I&apos;m someone else, start a new interview
                </button>
              </div>
            ) : (
              <form onSubmit={start} className="flex flex-col gap-5">
                <h2 className="text-[18px] font-semibold">Before you start</h2>
                <div>
                  <label className="label" htmlFor="name">
                    Your name
                  </label>
                  <input
                    id="name"
                    className="field"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="name"
                    required
                    maxLength={120}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="email">
                    Email <span className="font-normal text-faint">(optional)</span>
                  </label>
                  <input
                    id="email"
                    type="email"
                    className="field"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                    maxLength={200}
                  />
                </div>

                <MicCheck />

                <div className="rounded-md bg-[var(--raised)] p-4">
                  <p className="text-[14px] font-medium">You&apos;ll be speaking with an AI</p>
                  <p className="mt-1.5 text-[13px] leading-[1.55] text-muted">{iv.consent_text}</p>
                  <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-[14px]">
                    <input
                      type="checkbox"
                      className="mt-1 size-4 accent-[var(--accent)]"
                      checked={consent}
                      onChange={(e) => setConsent(e.target.checked)}
                    />
                    <span>I understand and agree to be interviewed and recorded by an AI.</span>
                  </label>
                </div>

                {err && (
                  <p role="alert" className="text-[13px] text-[var(--bad)]">
                    {err}
                  </p>
                )}
                <button className="btn btn-primary btn-lg" disabled={!consent || !name.trim() || busy}>
                  {busy ? "Setting up…" : "Agree and continue"}
                </button>
                <p className="hint -mt-2">Nothing is recorded until you start the interview on the next screen.</p>
              </form>
            )}
          </section>
        </div>
      )}
    </div>
    </div>
  );
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="font-medium">{term}</dt>
      <dd className="mt-1 text-muted">{children}</dd>
    </div>
  );
}

/** Optional microphone check: shows a live level so the candidate knows they're heard. Nothing is sent. */
function MicCheck() {
  const [state, setState] = useState<"off" | "on" | "blocked">("off");
  const bar = useRef<HTMLDivElement>(null);
  const cleanup = useRef<() => void>(() => {});

  useEffect(() => () => cleanup.current(), []);

  async function test() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(an);
      const data = new Float32Array(an.fftSize);
      let raf = 0;
      const loop = () => {
        an.getFloatTimeDomainData(data);
        let s = 0;
        for (const v of data) s += v * v;
        const lvl = Math.min(1, Math.sqrt(s / data.length) * 6);
        if (bar.current) bar.current.style.transform = `scaleX(${lvl})`;
        raf = requestAnimationFrame(loop);
      };
      loop();
      setState("on");
      cleanup.current = () => {
        cancelAnimationFrame(raf);
        stream.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
      };
      setTimeout(() => {
        cleanup.current();
        setState("off");
      }, 12000);
    } catch {
      setState("blocked");
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <span className="label mb-0">Microphone</span>
        {state !== "on" && (
          <button type="button" className="btn btn-secondary h-8 px-3 text-[13px]" onClick={test}>
            Test my microphone
          </button>
        )}
      </div>
      {state === "on" && (
        <div className="mt-2">
          <div className="h-2 overflow-hidden rounded-full bg-[var(--rule)]">
            <div ref={bar} className="h-full origin-left bg-[var(--accent)] transition-transform duration-75" style={{ transform: "scaleX(0)" }} />
          </div>
          <p className="hint mt-1.5">Say a few words. The bar should move while you talk.</p>
        </div>
      )}
      {state === "blocked" && (
        <p className="mt-2 text-[13px] text-[var(--bad)]">
          Microphone access is blocked. Allow it from the icon in your browser&apos;s address bar.
        </p>
      )}
    </div>
  );
}
