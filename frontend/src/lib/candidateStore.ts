"use client";

export type StoredSession = { sessionId: string; token: string; interviewId: string; name: string };

export function saveSession(s: StoredSession) {
  localStorage.setItem(`viva-session-${s.sessionId}`, JSON.stringify(s));
  localStorage.setItem(`viva-latest-${s.interviewId}`, s.sessionId);
}

export function loadSession(sessionId: string): StoredSession | null {
  try {
    return JSON.parse(localStorage.getItem(`viva-session-${sessionId}`) || "null");
  } catch {
    return null;
  }
}

export function latestForInterview(interviewId: string): StoredSession | null {
  const sid = localStorage.getItem(`viva-latest-${interviewId}`);
  return sid ? loadSession(sid) : null;
}
