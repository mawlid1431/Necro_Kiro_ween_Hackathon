"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useAction, useMutation, useQuery } from "convex/react";
import { RefreshCw } from "lucide-react";
import { api } from "@backend/convex/_generated/api";
import type { AnalyticsRange } from "@backend/lib/analytics/types";
import type { ConnectionView } from "@backend/convex/social";
import { PlatformIcon } from "@/components/brand/PlatformIcon";
import { LineChart, ChartCard, CHART_COLORS } from "@/components/home/Charts";
import { Button } from "@/components/ui/button";
import { analytics as copy, connectors as names } from "@/lib/copy";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { timeAgo } from "@/components/crypt/ItemList";

const RANGES: { id: AnalyticsRange; label: string }[] = [
  { id: "today", label: copy.rangeToday },
  { id: "7d", label: copy.range7d },
  { id: "30d", label: copy.range30d },
  { id: "90d", label: copy.range90d },
  { id: "12m", label: copy.range12m },
];

const SYNC_PLATFORMS = new Set(["youtube", "tiktok", "linkedin", "instagram"]);
type SyncPlatform = "youtube" | "tiktok" | "linkedin" | "instagram";
/** Keep pulling in the background while Analytics stays open (server skips if still fresh). */
const LIVE_POLL_MS = 3 * 60 * 1000;

function fmt(n: number | undefined): string {
  if (n === undefined) return copy.unavailable;
  return n.toLocaleString();
}

function MetricCard({ label, value }: { label: string; value: number | undefined }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-[var(--card-shadow)]">
      <p className="text-meta text-subtle">{label}</p>
      <p className={cn("mt-1 font-display text-h3 font-bold", value === undefined ? "text-subtle" : "text-ink")}>{fmt(value)}</p>
    </div>
  );
}

type AccountAction = "connect" | "reconnect" | "allow_analytics" | null;

type SyncHint = { status?: string; lastError?: string | null; lastSuccessAt?: number | null };

/** Connect = never linked. Reconnect = expired/disconnected. Allow analytics = API said scopes are missing. */
function accountAction(c: ConnectionView, sync?: SyncHint): AccountAction {
  if (!SYNC_PLATFORMS.has(c.platform)) return null;
  if (!c.connected) return "connect";
  if (c.status === "expired") return "reconnect";
  if (sync?.status === "needs_reconnect") return "allow_analytics";
  // Scope string missing analytics, and we never got a successful sync — prompt to grant access.
  if (!c.canReadAnalytics && !sync?.lastSuccessAt) return "allow_analytics";
  return null;
}

function accountStatus(c: ConnectionView, sync?: SyncHint): { label: string; tone: "ok" | "warn" | "soon" | "off" } {
  if (!c.connected) return { label: copy.statusOffline, tone: "off" };
  if (c.status === "expired") return { label: copy.statusExpired, tone: "warn" };
  if (c.platform === "x") return { label: copy.statusSoon, tone: "soon" };
  if (sync?.status === "ok" || sync?.lastSuccessAt) return { label: copy.statusReady, tone: "ok" };
  if (sync?.status === "needs_reconnect" || (!c.canReadAnalytics && !sync?.lastSuccessAt)) {
    return { label: copy.statusNeedAnalytics, tone: "warn" };
  }
  if (SYNC_PLATFORMS.has(c.platform)) return { label: copy.statusReady, tone: "ok" };
  return { label: copy.statusSoon, tone: "soon" };
}

export function Analytics({ embedded = false }: { embedded?: boolean }) {
  const [range, setRange] = useState<AnalyticsRange>("30d");
  const [platform, setPlatform] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const overview = useQuery(api.analytics.overview, { range });
  const series = useQuery(api.analytics.series, { range, platform });
  const content = useQuery(api.analytics.content, { platform, limit: 25 });
  const sync = useQuery(api.analytics.syncStatus, {});
  const connections = useQuery(api.social.list, {});
  const refresh = useMutation(api.analytics.refresh);
  const begin = useAction(api.socialNode.begin);
  const lastPullAt = useRef(0);

  const loading = overview === undefined || series === undefined || connections === undefined;

  const lastSync = useMemo(() => {
    const times = (sync ?? []).map((s) => s.lastSuccessAt).filter((t): t is number => typeof t === "number");
    if (!times.length) return null;
    return Math.max(...times);
  }, [sync]);

  const totalsByPlatform = useMemo(() => {
    const platforms = overview?.platforms ?? [];
    return new Map(platforms.map((p) => [p.platform, p.totals]));
  }, [overview?.platforms]);

  const syncing = (sync ?? []).some((s) => s.status === "syncing");
  const liveBusy = busy || syncing;

  const connected = (connections ?? []).filter((c) => c.connected && c.status !== "expired");
  // Pull for every connected analytics platform — backend reports real API errors if scopes are missing.
  const canSync = connected.filter((c) => SYNC_PLATFORMS.has(c.platform));
  const noSocial = !loading && connected.length === 0;

  async function pullLive(force = false) {
    if (!canSync.length) return;
    const now = Date.now();
    if (!force && now - lastPullAt.current < 15_000) return;
    lastPullAt.current = now;
    setBusy(true);
    setError(null);
    try {
      await refresh({ force: force || undefined });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // Live pull when Analytics opens and whenever the browser tab becomes visible again.
  useEffect(() => {
    if (loading || !canSync.length) return;
    void pullLive(false);
    const onVisible = () => {
      if (document.visibilityState === "visible") void pullLive(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: re-run when ready / account set changes
  }, [loading, canSync.length]);

  // Keep metrics warm while the Analytics tab stays open.
  useEffect(() => {
    if (loading || !canSync.length) return;
    const id = window.setInterval(() => void pullLive(false), LIVE_POLL_MS);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, canSync.length]);

  async function onRefresh() {
    await pullLive(true);
  }

  async function startOAuth(platformKey: SyncPlatform) {
    setBusy(true);
    setError(null);
    try {
      const { url } = await begin({ platform: platformKey });
      window.location.assign(url);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div id="analytics" className="scroll-mt-24 flex min-h-[60vh] flex-col gap-6" aria-busy>
        <div className="h-10 w-64 max-w-full animate-pulse rounded-xl bg-surface-muted" />
        <div className="h-40 animate-pulse rounded-2xl bg-surface-muted" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-2xl bg-surface-muted" />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-2xl bg-surface-muted" />
      </div>
    );
  }

  if (noSocial) {
    return (
      <section id="analytics" className="scroll-mt-24 min-h-[40vh] rounded-2xl border border-line bg-surface p-6 shadow-[var(--card-shadow)]">
        <h2 className="font-display text-h3 font-bold">{copy.emptyTitle}</h2>
        <p className="mt-2 text-meta text-subtle">{copy.emptyBody}</p>
        <Button asChild className="mt-4" size="sm">
          <Link href="/settings#connections">{copy.openConnections}</Link>
        </Button>
      </section>
    );
  }

  const t = overview?.totals ?? {};
  const hasTotals = Object.keys(t).length > 0;
  const chartSeries = [
    { key: "reach", label: copy.metricReach, color: CHART_COLORS.blue, values: (series ?? []).map((p) => p.reach ?? 0) },
    { key: "views", label: copy.metricViews, color: CHART_COLORS.green, values: (series ?? []).map((p) => p.views ?? 0) },
    { key: "likes", label: copy.metricLikes, color: CHART_COLORS.violet, values: (series ?? []).map((p) => p.likes ?? 0) },
    { key: "growth", label: copy.metricGrowth, color: CHART_COLORS.amber, values: (series ?? []).map((p) => p.followersDelta ?? 0) },
  ];
  const labels = (series ?? []).map((p) => p.day.slice(5));
  const platforms = overview?.platforms ?? [];
  const accountRows = (connections ?? []).filter((c) => c.configured || c.connected);
  const filterPlatforms = accountRows.filter((c) => c.connected && c.status !== "expired" && SYNC_PLATFORMS.has(c.platform));
  const comparePlatforms = platforms.filter((p) => Object.keys(p.totals).length > 0);
  const compareKeys = (["reach", "views", "impressions", "likes", "comments", "shares", "followers"] as const).filter(
    (k) => comparePlatforms.filter((p) => p.totals[k] !== undefined).length >= 2,
  );
  const TitleTag = embedded ? "h2" : "h1";
  const hasYoutube = platforms.some((p) => p.platform === "youtube");

  return (
    <div id="analytics" className="scroll-mt-24 flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <TitleTag className={cn("font-display font-bold", embedded ? "text-h3" : "text-h2")}>{copy.title}</TitleTag>
          <p className="text-meta text-subtle">{copy.subtitle}</p>
          <p className={cn("mt-1 text-meta", liveBusy ? "text-ecto-ink" : "text-subtle")}>
            {liveBusy ? copy.liveUpdating : lastSync ? copy.updated(timeAgo(lastSync)) : copy.neverSynced}
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void onRefresh()} disabled={liveBusy || !canSync.length}>
          <RefreshCw aria-hidden className={cn("size-4", liveBusy && "animate-spin")} strokeWidth={1.75} />
          {liveBusy ? copy.refreshing : copy.refresh}
        </Button>
      </div>

      {error ? <p className="text-meta text-danger">{error}</p> : null}

      {/* One accounts block: status, metrics, reconnect — not repeated below */}
      <section className="rounded-2xl border border-line bg-surface p-5 shadow-[var(--card-shadow)]">
        <h2 className="font-display text-h3 font-bold">{copy.accountsTitle}</h2>
        <p className="mt-1 text-meta text-subtle">{copy.accountsHint}</p>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {accountRows.map((c) => {
            const syncRow = (sync ?? []).find((s) => s.platform === c.platform);
            const st = accountStatus(c, syncRow);
            const who = c.username ? `@${c.username}` : c.name;
            const action = accountAction(c, syncRow);
            const needsAction = action !== null;
            const totals = totalsByPlatform.get(c.platform);
            const err = syncRow?.lastError;
            const lastOk = syncRow?.lastSuccessAt;
            const body =
              action === "connect"
                ? copy.connectBody(names.names[c.platform])
                : action === "reconnect"
                  ? copy.reconnectBody(names.names[c.platform])
                  : action === "allow_analytics"
                    ? err || copy.analyticsBody(names.names[c.platform])
                    : st.label;
            const cta =
              action === "connect" ? copy.connect : action === "reconnect" ? copy.reconnect : action === "allow_analytics" ? copy.allowAnalytics : null;
            return (
              <li
                key={c.platform}
                className={cn(
                  "flex min-h-[10rem] flex-col gap-2 rounded-xl border bg-surface-muted/40 p-3",
                  needsAction ? "border-amber-500/40" : "border-line",
                )}
              >
                <div className="flex items-start gap-2.5">
                  <PlatformIcon platform={c.platform} brand className="size-8 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-ink">{names.names[c.platform]}</p>
                    <p className="truncate text-meta text-subtle">{c.connected && c.status !== "expired" ? who || names.names[c.platform] : copy.statusOffline}</p>
                  </div>
                </div>
                <p
                  className={cn(
                    "text-[0.75rem] font-semibold leading-snug",
                    st.tone === "ok" ? "text-ecto-ink" : st.tone === "warn" ? "text-amber-700" : "text-subtle",
                  )}
                >
                  {body}
                </p>
                {totals && Object.keys(totals).length > 0 ? (
                  <p className="text-meta text-subtle">
                    {copy.metricReach}: {fmt(totals.reach)} · {copy.metricViews}: {fmt(totals.views)} · {copy.metricLikes}: {fmt(totals.likes)}
                    {totals.followers !== undefined ? ` · ${c.platform === "youtube" ? copy.metricSubscribers : copy.metricFollowers}: ${fmt(totals.followers)}` : ""}
                  </p>
                ) : null}
                {lastOk && !needsAction ? (
                  <p className="text-[0.7rem] text-subtle">{copy.accountSynced(timeAgo(lastOk))}</p>
                ) : null}
                {syncRow?.reportingStartDay && syncRow.reportingEndDay && !needsAction ? (
                  <p className="text-[0.7rem] text-subtle">
                    {copy.reportingWindow(syncRow.reportingStartDay, syncRow.reportingEndDay)}
                  </p>
                ) : null}
                {err && action !== "allow_analytics" && action !== "reconnect" ? (
                  <p className="text-[0.75rem] text-danger">{err}</p>
                ) : null}
                <div className="mt-auto">
                  {cta ? (
                    <Button size="sm" className="w-full" onClick={() => void startOAuth(c.platform as SyncPlatform)} disabled={busy}>
                      {cta}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <div className="flex flex-wrap gap-2">
        {RANGES.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => setRange(r.id)}
            className={cn(
              "rounded-md px-3 py-1.5 text-meta font-semibold",
              range === r.id ? "bg-ecto/25 text-ecto-ink" : "bg-surface-muted text-subtle hover:text-ink",
            )}
          >
            {r.label}
          </button>
        ))}
      </div>

      {!hasTotals ? <p className="text-meta text-subtle">{copy.noSnapshotsYet}</p> : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        <MetricCard label={copy.metricReach} value={t.reach} />
        <MetricCard label={copy.metricViews} value={t.views} />
        <MetricCard label={copy.metricImpressions} value={t.impressions} />
        <MetricCard label={copy.metricLikes} value={t.likes} />
        <MetricCard label={copy.metricComments} value={t.comments} />
        <MetricCard label={copy.metricShares} value={t.shares} />
        <MetricCard label={copy.metricClicks} value={t.clicks} />
        <MetricCard label={hasYoutube ? copy.metricSubscribers : copy.metricFollowers} value={t.followers} />
        <MetricCard label={copy.metricGrowth} value={t.followersDelta} />
        <MetricCard label={copy.metricProfile} value={t.profileViews} />
        <MetricCard label={copy.metricWatch} value={t.watchTimeSec !== undefined ? Math.round(t.watchTimeSec / 60) : undefined} />
      </div>

      <ChartCard
        title={copy.growthTitle}
        description={copy.growthDesc}
        action={
          filterPlatforms.length > 1 ? (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setPlatform(undefined)}
                className={cn("rounded-md px-2.5 py-1 text-[0.75rem] font-semibold", !platform ? "bg-ecto/25 text-ecto-ink" : "bg-surface-muted text-subtle")}
              >
                {copy.allPlatforms}
              </button>
              {filterPlatforms.map((c) => (
                <button
                  key={c.platform}
                  type="button"
                  onClick={() => setPlatform(c.platform)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[0.75rem] font-semibold",
                    platform === c.platform ? "bg-ecto/25 text-ecto-ink" : "bg-surface-muted text-subtle",
                  )}
                >
                  <PlatformIcon platform={c.platform} brand className="size-3" />
                  {names.names[c.platform]}
                </button>
              ))}
            </div>
          ) : undefined
        }
      >
        <LineChart labels={labels} series={chartSeries} height={240} ariaLabel={copy.growthTitle} />
      </ChartCard>

      <section className="rounded-2xl border border-line bg-surface p-5 shadow-[var(--card-shadow)]">
        <h2 className="font-display text-h3 font-bold">{copy.contentTitle}</h2>
        {!content?.length ? (
          <p className="mt-2 text-meta text-subtle">{copy.contentEmpty}</p>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {content.map((row) => (
              <li key={row._id} className="flex flex-wrap items-center gap-3 py-3">
                <PlatformIcon platform={row.platform} brand className="size-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-ink">{row.title || row.caption || names.names[row.platform]}</p>
                  <p className="text-meta text-subtle">
                    {copy.metricReach}: {fmt(row.reach)} · {copy.metricViews}: {fmt(row.views ?? row.impressions)} · {copy.metricLikes}: {fmt(row.likes)}
                  </p>
                </div>
                {row.url ? (
                  <a href={row.url} target="_blank" rel="noopener noreferrer" className="text-meta font-semibold text-ecto-ink hover:underline">
                    View
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {comparePlatforms.length >= 2 ? (
        <section className="rounded-2xl border border-line bg-surface p-5 shadow-[var(--card-shadow)]">
          <h2 className="font-display text-h3 font-bold">{copy.compareTitle}</h2>
          {compareKeys.length < 1 ? (
            <p className="mt-2 text-meta text-subtle">{copy.compareEmpty}</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[20rem] text-left text-meta">
                <thead>
                  <tr className="border-b border-line text-subtle">
                    <th className="py-2 pr-3 font-semibold">Platform</th>
                    {compareKeys.map((k) => (
                      <th key={k} className="py-2 pr-3 font-semibold">
                        {k}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {comparePlatforms.map((p) => (
                    <tr key={p.platform} className="border-b border-line/60">
                      <td className="py-2 pr-3 font-semibold">{names.names[p.platform]}</td>
                      {compareKeys.map((k) => (
                        <td key={k} className="py-2 pr-3">
                          {fmt(p.totals[k])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
