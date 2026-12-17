"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useAction, useMutation, useQuery } from "convex/react";
import { RefreshCw } from "lucide-react";
import { api } from "@backend/convex/_generated/api";
import type { AnalyticsRange } from "@backend/lib/analytics/types";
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

export function Analytics() {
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

  const loading = overview === undefined || series === undefined;

  const lastSync = useMemo(() => {
    const times = (sync ?? []).map((s) => s.lastSuccessAt).filter((t): t is number => typeof t === "number");
    if (!times.length) return null;
    return Math.max(...times);
  }, [sync]);

  const needReconnect = (connections ?? []).filter(
    (c) => c.connected && c.status === "active" && !c.canReadAnalytics && (c.platform === "youtube" || c.platform === "tiktok" || c.platform === "linkedin"),
  );

  async function onRefresh() {
    setBusy(true);
    setError(null);
    try {
      await refresh({});
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function reconnect(platformKey: "youtube" | "tiktok" | "linkedin") {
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
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-busy>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 animate-pulse rounded-2xl bg-surface-muted" />
        ))}
      </div>
    );
  }

  if (overview.empty) {
    return (
      <section className="rounded-2xl border border-line bg-surface p-6 shadow-[var(--card-shadow)]">
        <h2 className="font-display text-h3 font-bold">{copy.emptyTitle}</h2>
        <p className="mt-2 text-meta text-subtle">{copy.emptyBody}</p>
        <Button asChild className="mt-4" size="sm">
          <Link href="/settings#connections">{copy.openConnections}</Link>
        </Button>
      </section>
    );
  }

  const t = overview.totals;
  const chartSeries = [
    { key: "views", label: copy.metricViews, color: CHART_COLORS.green, values: (series ?? []).map((p) => p.views ?? 0) },
    { key: "growth", label: copy.metricGrowth, color: CHART_COLORS.blue, values: (series ?? []).map((p) => p.followersDelta ?? 0) },
  ];
  const labels = (series ?? []).map((p) => p.day.slice(5));

  const comparePlatforms = overview.platforms.filter((p) => Object.keys(p.totals).length > 0);
  const compareKeys = (["views", "impressions", "likes", "comments", "shares"] as const).filter((k) =>
    comparePlatforms.filter((p) => p.totals[k] !== undefined).length >= 2,
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-h2 font-bold">{copy.title}</h1>
          <p className="text-meta text-subtle">{copy.subtitle}</p>
          <p className="mt-1 text-meta text-subtle">{lastSync ? copy.updated(timeAgo(lastSync)) : copy.neverSynced}</p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void onRefresh()} disabled={busy}>
          <RefreshCw aria-hidden className={cn("size-4", busy && "animate-spin")} strokeWidth={1.75} />
          {busy ? copy.refreshing : copy.refresh}
        </Button>
      </div>

      {error ? <p className="text-meta text-danger">{error}</p> : null}

      {needReconnect.length ? (
        <ul className="flex flex-col gap-2">
          {needReconnect.map((c) => (
            <li key={c.platform} className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface p-4 shadow-[var(--card-shadow)]">
              <PlatformIcon platform={c.platform} brand className="size-8" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-ink">{copy.reconnectTitle}</p>
                <p className="text-meta text-subtle">{copy.reconnectBody(names.names[c.platform])}</p>
              </div>
              <Button size="sm" onClick={() => void reconnect(c.platform as "youtube" | "tiktok" | "linkedin")} disabled={busy}>
                {copy.reconnect}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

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

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard label={copy.metricViews} value={t.views} />
        <MetricCard label={copy.metricImpressions} value={t.impressions} />
        <MetricCard label={copy.metricReach} value={t.reach} />
        <MetricCard label={copy.metricLikes} value={t.likes} />
        <MetricCard label={copy.metricComments} value={t.comments} />
        <MetricCard label={copy.metricShares} value={t.shares} />
        <MetricCard label={copy.metricClicks} value={t.clicks} />
        <MetricCard label={copy.metricGrowth} value={t.followersDelta} />
      </div>

      <ChartCard title={copy.growthTitle} description={copy.growthDesc}>
        <LineChart labels={labels} series={chartSeries} height={220} ariaLabel={copy.growthTitle} />
      </ChartCard>

      <section className="rounded-2xl border border-line bg-surface p-5 shadow-[var(--card-shadow)]">
        <h2 className="font-display text-h3 font-bold">{copy.platformsTitle}</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setPlatform(undefined)}
            className={cn("rounded-md px-3 py-1.5 text-meta font-semibold", !platform ? "bg-ecto/25 text-ecto-ink" : "bg-surface-muted text-subtle")}
          >
            {copy.allPlatforms}
          </button>
          {overview.platforms.map((p) => (
            <button
              key={p.platform}
              type="button"
              onClick={() => setPlatform(p.platform)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-meta font-semibold",
                platform === p.platform ? "bg-ecto/25 text-ecto-ink" : "bg-surface-muted text-subtle",
              )}
            >
              <PlatformIcon platform={p.platform} brand className="size-3.5" />
              {names.names[p.platform]}
            </button>
          ))}
        </div>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2">
          {overview.platforms.map((p) => (
            <li key={p.platform} className="rounded-lg border border-line bg-surface-muted/40 p-3">
              <div className="flex items-center gap-2 font-semibold">
                <PlatformIcon platform={p.platform} brand className="size-4" />
                {names.names[p.platform]}
                {!p.canReadAnalytics ? <span className="text-meta font-normal text-subtle">· {copy.reconnectTitle}</span> : null}
              </div>
              <p className="mt-2 text-meta text-subtle">
                {copy.metricViews}: {fmt(p.totals.views)} · {copy.metricLikes}: {fmt(p.totals.likes)} · {copy.metricComments}: {fmt(p.totals.comments)}
              </p>
            </li>
          ))}
        </ul>
      </section>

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
                    {copy.metricViews}: {fmt(row.views ?? row.impressions)} · {copy.metricLikes}: {fmt(row.likes)} · {copy.metricComments}: {fmt(row.comments)}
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

      <section className="rounded-2xl border border-line bg-surface p-5 shadow-[var(--card-shadow)]">
        <h2 className="font-display text-h3 font-bold">{copy.compareTitle}</h2>
        {compareKeys.length < 1 || comparePlatforms.length < 2 ? (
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

      {(sync ?? []).some((s) => s.status === "error" || s.status === "needs_reconnect") ? (
        <ul className="text-meta text-subtle">
          {(sync ?? [])
            .filter((s) => s.lastError)
            .map((s) => (
              <li key={s.connectionId}>
                {names.names[s.platform]}: {s.lastError}
              </li>
            ))}
        </ul>
      ) : null}
    </div>
  );
}
