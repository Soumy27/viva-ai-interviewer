/** Viva's mark: a speech wave inside an open ring (a voice being listened to). */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M20.5 12a8.5 8.5 0 1 1-3.1-6.57" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M8 10.5v3M11 8.5v7M14 10v4M17 11.25v1.5" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="inline-flex items-center gap-2 font-semibold text-[17px] tracking-[-0.02em] text-ink">
      <Mark />
      Viva
    </span>
  );
}
