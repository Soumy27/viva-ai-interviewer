export function LoadingRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="skeleton h-10" />
      ))}
    </div>
  );
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md bg-[var(--bad-tint)] px-4 py-3 text-[14px] text-[var(--bad)]">
      <span>{message}</span>
      {onRetry && (
        <button className="btn btn-secondary h-8 px-3" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function PageTitle({ title, sub, actions }: { title: string; sub?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[28px] font-medium leading-[1.05] tracking-[-0.03em] sm:text-[34px]">{title}</h1>
        {sub && <div className="mt-1.5 text-muted">{sub}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
