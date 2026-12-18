export default function Loading() {
  return (
    <div className="mx-auto flex min-h-dvh max-w-[1080px] flex-col gap-3 px-5 py-24 sm:px-8" aria-busy="true" aria-label="Loading">
      <div className="skeleton h-9 w-72 max-w-full" />
      <div className="skeleton h-5 w-56 max-w-full" />
    </div>
  );
}
