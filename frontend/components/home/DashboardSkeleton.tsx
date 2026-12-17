/** Stable placeholder so refresh / Suspense do not shrink the dashboard then jump. */
export function DashboardSkeleton() {
  return (
    <div className="flex min-h-[70vh] flex-col gap-6" aria-busy aria-label="Loading dashboard">
      <div className="h-11 w-56 animate-pulse rounded-xl bg-surface-muted" />
      <div className="h-10 w-72 max-w-full animate-pulse rounded-xl bg-surface-muted" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-28 animate-pulse rounded-2xl bg-surface-muted" />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="h-72 animate-pulse rounded-2xl bg-surface-muted" />
        <div className="h-72 animate-pulse rounded-2xl bg-surface-muted" />
      </div>
    </div>
  );
}
