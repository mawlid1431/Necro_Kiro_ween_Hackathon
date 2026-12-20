"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useAction, useMutation, useQuery } from "convex/react";
import { RefreshCw } from "lucide-react";
import { api } from "@backend/convex/_generated/api";
import type { AnalyticsRange } from "@backend/lib/analytics/types";
import type { ConnectionView } from "@backend/convex/social";
import { PlatformIcon } from "@/components/brand/PlatformIcon";
import { LineChart, ChartCard, Sparkline, CHART_COLORS } from "@/components/home/Charts";
import { Button } from "@/components/ui/button";
import { analytics as copy, connectors as names } from "@/lib/copy";
import { errorMessage } from "@/lib/errors";
import { rememberOAuthReturn } from "@/lib/oauthReturn";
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

/** Turn raw platform API errors (JSON blobs, scope names) into one short, readable line. Full text stays in the tooltip. */
function friendlyError(platform: string, err: string): string {
  if (platform === "linkedin" && /r_member_postAnalytics|ACCESS_DENIED|Community Management|partnerApi/i.test(err)) return copy.errLinkedinAccess;
  if (platform === "tiktok" && /video\.list|scope_not_authorized|did not authorize/i.test(err)) return copy.errTiktokAccess;
  const clean = err.replace(/\(?\{[\s\S]*\}\)?/g, "").replace(/\s+/g, " ").trim();
  return clean ? (clean.length > 140 ? `${clean.slice(0, 140)}…` : clean) : copy.errGeneric;
}

type AccountAction = "connect" | "reconnect" | "allow_analytics" | null;

type SyncHint = { status?: string; lastError?: string | null; lastSuccessAt?: number | null };

/** Connected, but this platform's analytics can't be unlocked yet (LinkedIn without an approved analytics app). */
function analyticsUnavailable(c: ConnectionView): boolean {
  return c.connected && c.status !== "expired" && c.analyticsAvailable === false && !c.canReadAnalytics;
}

/** Connect = never linked. Reconnect = expired/disconnected. Allow analytics = API said scopes are missing. */
function accountAction(c: ConnectionView, sync?: SyncHint): AccountAction {
  if (!SYNC_PLATFORMS.has(c.platform)) return null;
  if (!c.connected) return "connect";
  if (c.status === "expired") return "reconnect";
  // No button that can't work: Allow analytics only when this deployment can actually grant it.
  if (analyticsUnavailable(c)) return null;
  if (sync?.status === "needs_reconnect") return "allow_analytics";
  // Scope string missing analytics, and we never got a successful sync — prompt to grant access.
  if (!c.canReadAnalytics && !sync?.lastSuccessAt) return "allow_analytics";
  return null;
}

function accountStatus(c: ConnectionView, sync?: SyncHint): { label: string; tone: "ok" | "warn" | "soon" | "off" } {
  if (!c.connected) return { label: copy.statusOffline, tone: "off" };
  if (c.status === "expired") return { label: copy.statusExpired, tone: "warn" };
  if (c.platform === "x") return { label: copy.statusSoon, tone: "soon" };
  if (analyticsUnavailable(c)) return { label: copy.statusUnavailable, tone: "soon" };
  if (sync?.status === "ok" || sync?.lastSuccessAt) return { label: copy.statusReady, tone: "ok" };
  if (sync?.status === "needs_reconnect" || (!c.canReadAnalytics && !sync?.lastSuccessAt)) {
    return { label: copy.statusNeedAnalytics, tone: "warn" };
  }
  if (SYNC_PLATFORMS.has(c.platform)) return { label: copy.statusReady, tone: "ok" };
  return { label: copy.statusSoon, tone: "soon" };
}

type SortKey = "views" | "likes" | "comments" | "newest";
const SORTS: { id: SortKey; label: string }[] = [
  { id: "views", label: copy.metricViews },
  { id: "likes", label: copy.metricLikes },
  { id: "comments", label: copy.metricComments },
  { id: "newest", label: copy.sortNewest },
];

function sortValue(row: { views?: number; impressions?: number; reach?: number; likes?: number; comments?: number; publishedAt?: number }, key: SortKey): number {
  if (key === "likes") return row.likes ?? 0;
  if (key === "comments") return row.comments ?? 0;
  if (key === "newest") return row.publishedAt ?? 0;
  return row.views ?? row.impressions ?? row.reach ?? 0;
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
/** Quick custom windows: this calendar year, and last year to today. */
function presetWindow(kind: "ytd" | "lastYear"): { from: string; to: string } {
  const now = new Date();
  const to = isoDay(now);
  if (kind === "ytd") return { from: `${now.getUTCFullYear()}-01-01`, to };
  return { from: `${now.getUTCFullYear() - 1}-01-01`, to };
}

export function Analytics({ embedded = false }: { embedded?: boolean }) {
  const [range, setRange] = useState<AnalyticsRange>("30d");
  const [platform, setPlatform] = useState<string | undefined>(undefined);
  // Custom window (YYYY-MM-DD). When set it overrides the preset range.
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null);
  const [sortBy, setSortBy] = useState<SortKey>("views");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const win = custom ?? {};
  const overview = useQuery(api.analytics.overview, { range, ...win });
  const series = useQuery(api.analytics.series, { range, platform, ...win });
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

  async function startOAuth(platformKey: SyncPlatform, forAnalytics = false) {
    setBusy(true);
    setError(null);
    try {
      // LinkedIn analytics signs in to a separate analytics-only LinkedIn app; others just reconnect.
      const purpose = forAnalytics && platformKey === "linkedin" ? ("analytics" as const) : undefined;
      const { url } = await begin({ platform: platformKey, purpose });
      rememberOAuthReturn(platformKey); // come back to this Analytics page after the platform sign-in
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

  const platforms = overview?.platforms ?? [];
  const selected = platform ? platforms.find((p) => p.platform === platform) : undefined;
  // One filter for the whole page: picking a platform narrows numbers, chart and top content to it.
  const t = platform ? (selected?.totals ?? {}) : (overview?.totals ?? {});
  const hasTotals = Object.keys(t).length > 0;
  const pts = series ?? [];
  // Long windows cross years, so "01-01" would repeat: show "Jan 2025" there, "MM-DD" for short ones.
  const longWindow = pts.length > 120;
  const labels = pts.map((p) =>
    longWindow
      ? new Date(`${p.day}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" })
      : p.day.slice(5),
  );
  const allSeries = [
    { key: "views", label: copy.metricViews, color: CHART_COLORS.green, values: pts.map((p) => p.views ?? 0) },
    { key: "reach", label: copy.metricReach, color: CHART_COLORS.blue, values: pts.map((p) => p.reach ?? 0) },
    { key: "likes", label: copy.metricLikes, color: CHART_COLORS.violet, values: pts.map((p) => p.likes ?? 0) },
    { key: "growth", label: copy.metricGrowth, color: CHART_COLORS.amber, values: pts.map((p) => p.followersDelta ?? 0) },
  ];
  // Only chart lines that have real data — empty lines are just noise.
  const chartSeries = allSeries.filter((s) => s.values.some((v) => v !== 0));
  const accountRows = (connections ?? []).filter((c) => c.configured || c.connected);
  const filterPlatforms = accountRows.filter((c) => c.connected && c.status !== "expired" && SYNC_PLATFORMS.has(c.platform));
  const TitleTag = embedded ? "h2" : "h1";
  const hasYoutube = platform ? platform === "youtube" : platforms.some((p) => p.platform === "youtube");
  const selectedName = platform ? names.names[platform as keyof typeof names.names] : undefined;
  const selectedSync = platform ? (sync ?? []).find((s) => s.platform === platform) : undefined;
  // Why a filtered platform has nothing to show (e.g. LinkedIn not approved yet).
  const selectedConn = platform ? accountRows.find((c) => c.platform === platform) : undefined;
  const selectedEmptyReason =
    platform && !hasTotals
      ? selectedConn && analyticsUnavailable(selectedConn)
        ? copy.analyticsUnavailable(selectedName ?? platform)
        : selectedSync?.lastError
        ? friendlyError(platform, selectedSync.lastError)
        : copy.platformNoData(selectedName ?? platform)
      : null;

  // A follower count but no activity in the window: say why (YouTube reports views 2–3 days late) instead of "no snapshots".
  const windowStart = pts[0]?.day;
  const lateRow = (platform ? [selected] : platforms)
    .filter((p): p is NonNullable<typeof p> => !!p?.latestDataDay && (!windowStart || p.latestDataDay < windowStart))
    .sort((a, b) => (b.latestDataDay ?? "").localeCompare(a.latestDataDay ?? ""))[0];
  const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const quietReason =
    !selectedEmptyReason && hasTotals
      ? lateRow
        ? copy.reportsLate(names.names[lateRow.platform as keyof typeof names.names] ?? lateRow.platform, dayLabel(lateRow.latestDataDay!))
        : copy.noActivity(selectedName ?? copy.yourAccounts)
      : null;

  // Four headline numbers, only the ones a platform actually reports.
  const kpis = [
    { key: "views", label: copy.metricViews, value: t.views ?? t.impressions, spark: allSeries[0] },
    { key: "reach", label: copy.metricReach, value: t.reach, spark: allSeries[1] },
    { key: "likes", label: copy.metricLikes, value: t.likes, spark: allSeries[2] },
    { key: "followers", label: platform === "youtube" ? copy.metricSubscribers : !platform && hasYoutube && platforms.length > 1 ? copy.metricAudience : copy.metricFollowers, value: t.followers, spark: allSeries[3] },
  ].filter((k) => k.value !== undefined);

  const byPlatform = platforms
    .map((p) => ({ platform: p.platform, value: p.totals.views ?? p.totals.impressions ?? 0 }))
    .filter((p) => p.value > 0)
    .sort((a, b) => b.value - a.value);
  const byPlatformMax = Math.max(1, ...byPlatform.map((p) => p.value));

  const top = [...(content ?? [])]
    .map((row) => ({ row, v: row.views ?? row.impressions ?? row.reach ?? 0 }))
    .sort((a, b) => sortValue(b.row, sortBy) - sortValue(a.row, sortBy))
    .slice(0, 5);
  const topMax = Math.max(1, ...top.map((x) => x.v));

  return (
    <div id="analytics" className="scroll-mt-24 flex flex-col gap-5">
      {/* Header: title, sync state, range + refresh in one row */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <TitleTag className={cn("font-display font-bold", embedded ? "text-h3" : "text-h2")}>{copy.title}</TitleTag>
          <p className={cn("mt-1 text-meta", liveBusy ? "text-ecto-ink" : "text-subtle")}>
            {liveBusy ? copy.liveUpdating : lastSync ? copy.updated(timeAgo(lastSync)) : copy.neverSynced}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg bg-surface-muted p-0.5" role="group" aria-label="Range">
            {RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setRange(r.id);
                  setCustom(null);
                }}
                aria-pressed={!custom && range === r.id}
                className={cn(
                  "rounded-md px-2.5 py-1 text-meta font-semibold transition-colors",
                  !custom && range === r.id ? "bg-ecto/25 text-ecto-ink" : "text-subtle hover:text-ink",
                )}
              >
                {r.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setCustom((c) => c ?? presetWindow("lastYear"))}
              aria-pressed={!!custom}
              className={cn(
                "rounded-md px-2.5 py-1 text-meta font-semibold transition-colors",
                custom ? "bg-ecto/25 text-ecto-ink" : "text-subtle hover:text-ink",
              )}
            >
              {copy.rangeCustom}
            </button>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void onRefresh()} disabled={liveBusy || !canSync.length}>
            <RefreshCw aria-hidden className={cn("size-4", liveBusy && "animate-spin")} strokeWidth={1.75} />
            {liveBusy ? copy.refreshing : copy.refresh}
          </Button>
        </div>
      </div>

      {custom ? (
        <div className="-mt-2 flex flex-wrap items-center justify-end gap-2 text-meta">
          <label className="flex items-center gap-1.5 text-subtle">
            {copy.rangeFrom}
            <input
              type="date"
              value={custom.from}
              max={custom.to}
              onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })}
              className="rounded-md border border-line bg-surface px-2 py-1 text-ink"
            />
          </label>
          <label className="flex items-center gap-1.5 text-subtle">
            {copy.rangeTo}
            <input
              type="date"
              value={custom.to}
              min={custom.from}
              max={isoDay(new Date())}
              onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })}
              className="rounded-md border border-line bg-surface px-2 py-1 text-ink"
            />
          </label>
          <button type="button" onClick={() => setCustom(presetWindow("ytd"))} className="rounded-md bg-surface-muted px-2.5 py-1 font-semibold text-subtle hover:text-ink">
            {copy.rangeThisYear}
          </button>
          <button type="button" onClick={() => setCustom(presetWindow("lastYear"))} className="rounded-md bg-surface-muted px-2.5 py-1 font-semibold text-subtle hover:text-ink">
            {copy.rangeLastYearToNow}
          </button>
        </div>
      ) : null}

      {error ? <p className="break-words text-meta text-danger [overflow-wrap:anywhere]">{error}</p> : null}

      {/* Accounts: compact, one line of status each */}
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {accountRows.map((c) => {
          const syncRow = (sync ?? []).find((s) => s.platform === c.platform);
          const st = accountStatus(c, syncRow);
          const action = accountAction(c, syncRow);
          const name = names.names[c.platform];
          // Not-connected accounts show that once, in the status badge — no repeated subtitle.
          const who = c.connected ? (c.username ? `@${c.username}` : c.name) || null : null;
          const unavailable = analyticsUnavailable(c);
          const rawErr = unavailable ? undefined : (syncRow?.lastError ?? undefined);
          const message = unavailable
            ? copy.analyticsUnavailable(name)
            : action === "connect"
              ? copy.connectBody(name)
              : action === "reconnect"
                ? copy.reconnectBody(name)
                : rawErr
                  ? friendlyError(c.platform, rawErr)
                  : action === "allow_analytics"
                    ? copy.analyticsBody(name)
                    : null;
          const isError = !!rawErr && action !== "connect" && action !== "reconnect";
          const live = st.tone === "ok" && !isError;
          const totals = totalsByPlatform.get(c.platform);
          // Headline number for the card: views if the platform has them, else reach (Instagram).
          const views = totals?.views ?? totals?.impressions ?? totals?.reach;
          const viewsLabel = totals?.views !== undefined || totals?.impressions !== undefined ? copy.metricViews : copy.metricReach;
          const cta =
            action === "connect" ? copy.connect : action === "reconnect" ? copy.reconnect : action === "allow_analytics" ? copy.allowAnalytics : null;
          return (
            <li
              key={c.platform}
              className={cn(
                "flex min-w-0 flex-col gap-2 rounded-2xl border bg-surface p-4 shadow-[var(--card-shadow)]",
                isError || action ? "border-amber-500/40" : "border-line",
              )}
            >
              <div className="flex items-center gap-2.5">
                <PlatformIcon platform={c.platform} brand className="size-8 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-ink">{name}</p>
                  {who ? <p className="truncate text-meta text-subtle">{who}</p> : null}
                </div>
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1.5 text-[0.75rem] font-semibold",
                    live ? "text-ecto-ink" : action || isError ? "text-amber-600" : "text-subtle",
                  )}
                >
                  <span className={cn("size-2 rounded-full", live ? "bg-ecto" : action || isError ? "bg-amber-500" : "bg-subtle/50")} aria-hidden />
                  {live
                    ? copy.statusReady
                    : unavailable
                      ? copy.statusUnavailable
                      : action === "connect"
                        ? copy.statusOffline
                        : copy.statusNeedsAccess}
                </span>
              </div>
              {message ? (
                <p
                  title={rawErr}
                  className="line-clamp-3 break-words text-[0.8125rem] leading-snug text-subtle [overflow-wrap:anywhere]"
                >
                  {message}
                </p>
              ) : live ? (
                <p className="text-[0.8125rem] text-subtle">
                  {views !== undefined ? (
                    <>
                      <span className="font-semibold text-ink tabular-nums">{fmt(views)}</span> {viewsLabel.toLowerCase()}
                      {totals?.followers !== undefined ? (
                        <>
                          {" · "}
                          <span className="font-semibold text-ink tabular-nums">{fmt(totals.followers)}</span>{" "}
                          {(c.platform === "youtube" ? copy.metricSubscribers : copy.metricFollowers).toLowerCase()}
                        </>
                      ) : null}
                      {c.platform === "tiktok" ? <span title={copy.tiktokLifetimeHint}> · {copy.allTime}</span> : null}
                    </>
                  ) : syncRow?.lastSuccessAt ? (
                    copy.accountSynced(timeAgo(syncRow.lastSuccessAt))
                  ) : null}
                </p>
              ) : null}
              {cta ? (
                <Button size="sm" variant={action === "connect" ? "default" : "secondary"} className="mt-auto w-full" onClick={() => void startOAuth(c.platform as SyncPlatform, action === "allow_analytics")} disabled={busy}>
                  {cta}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>

      {!hasTotals && !platform ? <p className="text-meta text-subtle">{copy.noSnapshotsYet}</p> : null}

      {/* Headline numbers with a sparkline each */}
      {kpis.length ? (
        <div className={cn("grid gap-3 sm:grid-cols-2", kpis.length >= 4 ? "lg:grid-cols-4" : kpis.length === 3 ? "lg:grid-cols-3" : "")}>
          {kpis.map((k) => (
            <div key={k.key} className="rounded-2xl border border-line bg-surface p-4 shadow-[var(--card-shadow)]">
              <p className="flex items-center gap-1.5 text-meta text-subtle">
                <span className="size-2 rounded-full" style={{ background: k.spark.color }} aria-hidden />
                {k.label}
              </p>
              <p className="mt-1 font-display text-h3 font-bold text-ink tabular-nums">{fmt(k.value)}</p>
              {k.spark.values.some((v) => v !== 0) ? <Sparkline values={k.spark.values} color={k.spark.color} className="mt-2" /> : null}
            </div>
          ))}
        </div>
      ) : null}

      {/* Main trend */}
      <ChartCard
        title={selectedName ? `${copy.growthTitle} · ${selectedName}` : copy.growthTitle}
        description={copy.growthDesc}
        action={
          filterPlatforms.length > 1 ? (
            <div className="flex flex-wrap justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setPlatform(undefined)}
                aria-pressed={!platform}
                className={cn("rounded-md px-2.5 py-1 text-[0.75rem] font-semibold", !platform ? "bg-ecto/25 text-ecto-ink" : "bg-surface-muted text-subtle")}
              >
                {copy.allPlatforms}
              </button>
              {filterPlatforms.map((c) => (
                <button
                  key={c.platform}
                  type="button"
                  onClick={() => setPlatform(c.platform)}
                  aria-pressed={platform === c.platform}
                  title={names.names[c.platform]}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[0.75rem] font-semibold",
                    platform === c.platform ? "bg-ecto/25 text-ecto-ink" : "bg-surface-muted text-subtle opacity-80 hover:opacity-100",
                  )}
                >
                  <PlatformIcon platform={c.platform} brand className="size-4" />
                  <span className="hidden sm:inline">{names.names[c.platform]}</span>
                </button>
              ))}
            </div>
          ) : undefined
        }
      >
        {chartSeries.length ? (
          <LineChart labels={labels} series={chartSeries} height={260} scaleToggle ariaLabel={copy.growthTitle} format={(n) => n.toLocaleString()} />
        ) : (
          <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
            <p className="text-meta text-subtle">{selectedEmptyReason ?? quietReason ?? copy.noSnapshotsYet}</p>
            {quietReason && (custom || range !== "7d") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setRange("7d");
                  setCustom(null);
                }}
              >
                {copy.showLatest}
              </Button>
            ) : null}
          </div>
        )}
      </ChartCard>

      {/* Two simple visuals side by side: where views come from, and what performed best */}
      <div className="grid gap-5 lg:grid-cols-2">
        {byPlatform.length && !platform ? (
          <ChartCard title={copy.byPlatformTitle} description={copy.byPlatformDesc}>
            <ul className="flex flex-col gap-3">
              {byPlatform.map((p) => (
                <li key={p.platform}>
                  <button type="button" onClick={() => setPlatform(p.platform)} className="flex w-full items-center gap-3 rounded-md text-left hover:opacity-80">
                  <PlatformIcon platform={p.platform} brand className="size-5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex justify-between gap-2 text-meta">
                      <span className="font-semibold text-ink">{names.names[p.platform]}</span>
                      <span className="tabular-nums text-subtle">{fmt(p.value)}</span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-surface-muted">
                      <div className="necro-grow-x h-full rounded-full bg-ecto" style={{ width: `${(p.value / byPlatformMax) * 100}%` }} />
                    </div>
                  </div>
                  </button>
                </li>
              ))}
            </ul>
          </ChartCard>
        ) : null}

        <ChartCard
          title={selectedName ? `${copy.contentTitle} · ${selectedName}` : copy.contentTitle}
          className={byPlatform.length && !platform ? undefined : "lg:col-span-2"}
          action={
            top.length > 1 ? (
              <label className="flex shrink-0 items-center gap-1.5 text-[0.75rem] text-subtle">
                {copy.sortBy}
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  className="rounded-md border border-line bg-surface px-2 py-1 font-semibold text-ink"
                >
                  {SORTS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : undefined
          }
        >
          {!top.length ? (
            <p className="text-meta text-subtle">{platform ? (selectedEmptyReason ?? copy.contentEmpty) : copy.contentEmpty}</p>
          ) : (
            <ol className="flex flex-col gap-3">
              {top.map(({ row, v }, i) => {
                const title = row.title || row.caption || names.names[row.platform];
                const inner = (
                  <>
                    <div className="mb-1 flex items-center gap-2 text-meta">
                      <span className="w-4 shrink-0 text-subtle tabular-nums">{i + 1}</span>
                      <PlatformIcon platform={row.platform} brand className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate font-semibold text-ink">{title}</span>
                      <span className="shrink-0 tabular-nums text-subtle">
                        {fmt(v)}
                        {row.likes !== undefined ? ` · ♥ ${fmt(row.likes)}` : ""}
                      </span>
                    </div>
                    <div className="ml-6 h-1.5 overflow-hidden rounded-full bg-surface-muted">
                      <div className="h-full rounded-full necro-grow-x bg-[#60A5FA]" style={{ width: `${(v / topMax) * 100}%` }} />
                    </div>
                  </>
                );
                return (
                  <li key={row._id}>
                    {row.url ? (
                      <a href={row.url} target="_blank" rel="noopener noreferrer" className="block rounded-md hover:opacity-80">
                        {inner}
                      </a>
                    ) : (
                      inner
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </ChartCard>
      </div>
    </div>
  );
}
