"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useState, type ReactNode } from "react";
import { api, ApiError, RECRUITER_KEY_STORAGE, setRecruiterKey } from "@/lib/api";
import { useStoredString } from "@/lib/useBrowser";
import { Wordmark } from "./Mark";

const NAV = [
  { href: "/recruiter", label: "Interviews", icon: IconList },
  { href: "/ops", label: "Operations", icon: IconPulse },
  { href: "/architecture", label: "Architecture", icon: IconStack },
];

export function AppShell({ children, requireKey = true }: { children: ReactNode; requireKey?: boolean }) {
  const [open, setOpen] = useState(false);
  const nav = (
    <Suspense fallback={<NavLinks onNavigate={() => setOpen(false)} path="" />}>
      <ActiveNav onNavigate={() => setOpen(false)} />
    </Suspense>
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[240px_1fr]">
      {/* desktop sidebar */}
      <aside className="chrome hidden lg:flex sticky top-0 h-dvh flex-col gap-7 px-3 py-6">
        <Link href="/" className="px-2.5">
          <Wordmark />
        </Link>
        <div>
          <p className="chrome-k px-2.5 pb-2 text-[13px]">Hiring team</p>
          {nav}
        </div>
        <div className="mt-auto px-2.5">
          <KeyStatus />
        </div>
      </aside>

      {/* phone top bar */}
      <header className="chrome lg:hidden sticky top-0 z-20 flex h-14 items-center justify-between px-4">
        <Link href="/">
          <Wordmark />
        </Link>
        <button
          className="chrome-btn h-10 px-3"
          aria-expanded={open}
          aria-controls="mobile-nav"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Close" : "Menu"}
        </button>
      </header>
      {open && (
        <div id="mobile-nav" className="chrome lg:hidden fixed inset-x-0 top-14 bottom-0 z-20 px-4 py-4">
          {nav}
          <div className="mt-6">
            <KeyStatus />
          </div>
        </div>
      )}

      <main className="min-w-0 px-4 py-6 sm:px-8 lg:px-12 lg:py-10">
        {requireKey ? <KeyGate>{children}</KeyGate> : children}
      </main>
    </div>
  );
}

function ActiveNav({ onNavigate }: { onNavigate: () => void }) {
  const path = usePathname();
  return <NavLinks onNavigate={onNavigate} path={path} />;
}

function NavLinks({ onNavigate, path }: { onNavigate: () => void; path: string }) {
  const active = (href: string) => path === href || path.startsWith(href + "/");
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      {NAV.map(({ href, label, icon: Icon }) => (
        <Link
          key={href}
          href={href}
          onClick={onNavigate}
          aria-current={active(href) ? "page" : undefined}
          className="chrome-link flex h-10 items-center gap-3 rounded-md px-2.5 text-[15px] lg:h-9"
        >
          <Icon />
          {label}
        </Link>
      ))}
    </nav>
  );
}

function KeyStatus() {
  const key = useStoredString(RECRUITER_KEY_STORAGE);
  if (!key) return null;
  return (
    <button
      className="chrome-k text-[13px] hover:text-white"
      onClick={() => {
        setRecruiterKey("");
      }}
    >
      Sign out of this browser
    </button>
  );
}

export function KeyGate({ children }: { children: ReactNode }) {
  const stored = useStoredString(RECRUITER_KEY_STORAGE);
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  if (stored === undefined) return <div className="skeleton h-8 w-48" />;
  if (stored) return <>{children}</>;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    setRecruiterKey(key.trim());
    try {
      await api("/api/interviews", { recruiter: true });
    } catch (e) {
      setRecruiterKey("");
      setErr(e instanceof ApiError && e.status === 401 ? "That key is not right." : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-[420px] pt-10 rise">
      <h1 className="text-[32px] font-medium leading-[1.05] tracking-[-0.03em]">Hiring team sign-in</h1>
      <p className="mt-2 text-muted">
        Enter the team key set as <code className="font-mono text-[13px]">RECRUITER_KEY</code> on the server. It is kept in
        this browser only.
      </p>
      <form onSubmit={submit} className="mt-6 flex flex-col gap-3">
        <label className="label" htmlFor="key">
          Team key
        </label>
        <input
          id="key"
          type="password"
          className="field"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          autoComplete="current-password"
          required
        />
        {err && (
          <p role="alert" className="text-[13px] text-[var(--bad)]">
            {err}
          </p>
        )}
        <button className="btn btn-primary self-start" disabled={busy || !key.trim()}>
          {busy ? "Checking…" : "Continue"}
        </button>
      </form>
    </div>
  );
}

function IconList() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M5.5 4h8M5.5 8h8M5.5 12h8" strokeLinecap="round" />
      <circle cx="2.5" cy="4" r=".75" fill="currentColor" />
      <circle cx="2.5" cy="8" r=".75" fill="currentColor" />
      <circle cx="2.5" cy="12" r=".75" fill="currentColor" />
    </svg>
  );
}
function IconPulse() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M1.5 8.5h3l2-5 3 9 2-4h3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
function IconStack() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M8 2 14 5 8 8 2 5 8 2Z" strokeLinejoin="round" />
      <path d="m2 8 6 3 6-3M2 11l6 3 6-3" strokeLinejoin="round" />
    </svg>
  );
}
