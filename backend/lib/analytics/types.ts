import type { Id } from "../../convex/_generated/dataModel";
import type { ConnectPlatform } from "../social/post";

export type AnalyticsRange = "today" | "7d" | "30d" | "90d" | "12m";

export type MetricTotals = {
  views?: number;
  impressions?: number;
  reach?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  clicks?: number;
  followers?: number;
  followersDelta?: number;
  profileViews?: number;
  watchTimeSec?: number;
};

export type PlatformAnalytics = {
  platform: ConnectPlatform;
  connectionId: Id<"connections">;
  name?: string;
  canReadAnalytics: boolean;
  totals: MetricTotals;
};

export type AnalyticsOverview = {
  empty: boolean;
  range: AnalyticsRange;
  totals: MetricTotals;
  platforms: PlatformAnalytics[];
};

export type SeriesPoint = { day: string } & MetricTotals;

export type ContentRow = {
  _id: Id<"analyticsContent">;
  platform: ConnectPlatform;
  title?: string;
  caption?: string;
  url?: string;
  thumbnailUrl?: string;
  publishedAt?: number;
  mediaProductType?: string;
  views?: number;
  impressions?: number;
  reach?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  clicks?: number;
  engagementRate?: number;
};

export type SyncRow = {
  connectionId: Id<"connections">;
  platform: ConnectPlatform;
  status: "idle" | "syncing" | "ok" | "error" | "needs_reconnect";
  lastSuccessAt?: number;
  lastAttemptAt?: number;
  lastError?: string;
  /** UTC YYYY-MM-DD bounds of the last successful pull (platform reporting window). */
  reportingStartDay?: string;
  reportingEndDay?: string;
};

/** Engagement / impressions-or-views when both sides exist. */
export function engagementRate(row: {
  views?: number;
  impressions?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  clicks?: number;
}): number | undefined {
  const base = row.views ?? row.impressions;
  if (typeof base !== "number" || !Number.isFinite(base) || base <= 0) return undefined;
  const eng =
    (row.likes ?? 0) + (row.comments ?? 0) + (row.shares ?? 0) + (row.saves ?? 0) + (row.clicks ?? 0);
  return Math.round((eng / base) * 10000) / 10000;
}

/** Inclusive UTC day bounds for a range ending at `now`. */
export function rangeDays(range: AnalyticsRange, now = Date.now()): { startDay: string; endDay: string; days: string[] } {
  const end = new Date(now);
  const endDay = utcDay(end);
  let n = 1;
  if (range === "7d") n = 7;
  else if (range === "30d") n = 30;
  else if (range === "90d") n = 90;
  else if (range === "12m") n = 365;
  const days: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - i));
    days.push(utcDay(d));
  }
  return { startDay: days[0]!, endDay, days };
}

export function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

const KEYS: (keyof MetricTotals)[] = [
  "views",
  "impressions",
  "reach",
  "likes",
  "comments",
  "shares",
  "saves",
  "clicks",
  "followers",
  "followersDelta",
  "profileViews",
  "watchTimeSec",
];

/** Sum optional metrics; omit keys that never appeared. */
export function sumMetrics(rows: MetricTotals[]): MetricTotals {
  const out: MetricTotals = {};
  for (const key of KEYS) {
    let any = false;
    let total = 0;
    for (const r of rows) {
      const v = r[key];
      if (typeof v === "number" && Number.isFinite(v)) {
        any = true;
        total += v;
      }
    }
    if (any) out[key] = total;
  }
  return out;
}
