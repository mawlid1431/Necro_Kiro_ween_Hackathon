// Dashboard organic analytics: owned snapshots only. Never returns tokens.

import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getCurrentUser, requireUser } from "./lib/auth";
import { internal } from "./_generated/api";
import { canReadAnalytics } from "../lib/analytics/scopes";
import {
  customDays,
  rangeDays,
  sumMetrics,
  windowTotals,
  snapshotsToDaily,
  fillFromCounters,
  type Counters,
  LIFETIME_PLATFORMS,
  utcDay,
  type AnalyticsOverview,
  type AnalyticsRange,
  type ContentRow,
  type MetricTotals,
  type SeriesPoint,
  type SyncRow,
} from "../lib/analytics/types";
import type { ConnectPlatform } from "../lib/social/post";
import { connectPlatform } from "./schema";

const ANALYTICS_PLATFORMS: ConnectPlatform[] = ["youtube", "tiktok", "linkedin", "instagram"];

const rangeValidator = v.union(
  v.literal("today"),
  v.literal("7d"),
  v.literal("30d"),
  v.literal("90d"),
  v.literal("12m"),
);

/** Custom from/to wins when both are valid; otherwise the preset range. */
function windowFor(range: string, from?: string, to?: string) {
  return (from && to ? customDays(from, to) : null) ?? rangeDays(range as AnalyticsRange);
}

function dayInRange(day: string, startDay: string, endDay: string): boolean {
  return day >= startDay && day <= endDay;
}

function pickMetrics(row: Doc<"analyticsDaily">): MetricTotals {
  return {
    ...(row.views !== undefined ? { views: row.views } : {}),
    ...(row.impressions !== undefined ? { impressions: row.impressions } : {}),
    ...(row.reach !== undefined ? { reach: row.reach } : {}),
    ...(row.likes !== undefined ? { likes: row.likes } : {}),
    ...(row.comments !== undefined ? { comments: row.comments } : {}),
    ...(row.shares !== undefined ? { shares: row.shares } : {}),
    ...(row.saves !== undefined ? { saves: row.saves } : {}),
    ...(row.clicks !== undefined ? { clicks: row.clicks } : {}),
    ...(row.followers !== undefined ? { followers: row.followers } : {}),
    ...(row.followersDelta !== undefined ? { followersDelta: row.followersDelta } : {}),
    ...(row.profileViews !== undefined ? { profileViews: row.profileViews } : {}),
    ...(row.watchTimeSec !== undefined ? { watchTimeSec: row.watchTimeSec } : {}),
  };
}

const counters = (r: Doc<"analyticsDaily">): Counters => ({
  ...(r.lifetimeViews !== undefined ? { lifetimeViews: r.lifetimeViews } : {}),
  ...(r.lifetimeLikes !== undefined ? { lifetimeLikes: r.lifetimeLikes } : {}),
  ...(r.firstLifetimeViews !== undefined ? { firstLifetimeViews: r.firstLifetimeViews } : {}),
  ...(r.firstLifetimeLikes !== undefined ? { firstLifetimeLikes: r.firstLifetimeLikes } : {}),
});

/** The newest running counters saved before `startDay`, to compare the window's first day with. */
async function countersBefore(ctx: QueryCtx, connectionId: Id<"connections">, startDay: string): Promise<Counters | undefined> {
  const earlier = await ctx.db
    .query("analyticsDaily")
    .withIndex("by_connection_day", (q) => q.eq("connectionId", connectionId).lt("day", startDay))
    .order("desc")
    .take(40);
  const hit = earlier.find((r) => r.lifetimeViews !== undefined || r.lifetimeLikes !== undefined);
  return hit ? counters(hit) : undefined;
}

/** YouTube rows with the days Analytics hasn't reported yet filled from the live counters. */
async function youtubeRows(ctx: QueryCtx, connectionId: Id<"connections">, own: Doc<"analyticsDaily">[], startDay: string) {
  const before = await countersBefore(ctx, connectionId, startDay);
  return fillFromCounters(own.map((r) => ({ day: r.day, ...pickMetrics(r), ...counters(r) })), before);
}

export const overview = query({
  args: { range: rangeValidator, from: v.optional(v.string()), to: v.optional(v.string()) },
  handler: async (ctx, { range, from, to }): Promise<AnalyticsOverview> => {
    const user = await getCurrentUser(ctx);
    if (!user) return { empty: true, range, totals: {}, platforms: [] };

    const connections = (
      await ctx.db.query("connections").withIndex("by_user_platform", (q) => q.eq("userId", user._id)).collect()
    ).filter((c) => ANALYTICS_PLATFORMS.includes(c.platform) && c.status === "active");

    if (!connections.length) return { empty: true, range, totals: {}, platforms: [] };

    // Only this user's connection ids — never mix another account's snapshots.
    const ownIds = new Set(connections.map((c) => c._id));
    const { startDay, endDay } = windowFor(range, from, to);
    const daily = await ctx.db
      .query("analyticsDaily")
      .withIndex("by_user_day", (q) => q.eq("userId", user._id).gte("day", startDay))
      .collect();
    const inRange = daily.filter((r) => dayInRange(r.day, startDay, endDay) && ownIds.has(r.connectionId));
    // Newest day each account reported activity (not just a follower count), looking back over recent rows.
    const recent = await ctx.db.query("analyticsDaily").withIndex("by_user_day", (q) => q.eq("userId", user._id)).order("desc").take(400);
    const latestDataDay = new Map<string, string>();
    for (const r of recent) {
      const m = pickMetrics(r);
      if (!latestDataDay.has(r.connectionId) && ((m.views ?? 0) > 0 || (m.likes ?? 0) > 0 || (m.reach ?? 0) > 0)) latestDataDay.set(r.connectionId, r.day);
    }

    const platforms = await Promise.all(connections.map(async (c) => {
      const own = inRange.filter((r) => r.connectionId === c._id);
      const yt = c.platform === "youtube" ? await youtubeRows(ctx, c._id, own, startDay) : null;
      const rows = yt ? yt.rows : own.map((r) => ({ day: r.day, ...pickMetrics(r) }));
      const lifetime = LIFETIME_PLATFORMS.has(c.platform);
      return {
        platform: c.platform,
        connectionId: c._id,
        name: c.name,
        canReadAnalytics: canReadAnalytics(c.platform, [c.scope, c.analyticsScope].filter(Boolean).join(" ")),
        // Views and likes add up over the days; followers are today's count; TikTok's are its lifetime totals.
        totals: windowTotals(rows, lifetime),
        ...(lifetime ? { lifetime: true } : {}),
        ...(latestDataDay.has(c._id) ? { latestDataDay: latestDataDay.get(c._id) } : {}),
        ...(yt?.liveDays.length ? { liveDays: yt.liveDays } : {}),
      };
    }));

    return {
      empty: false,
      range: range as AnalyticsRange,
      totals: sumMetrics(platforms.map((p) => p.totals)),
      platforms,
    };
  },
});

export const series = query({
  args: { range: rangeValidator, platform: v.optional(v.string()), from: v.optional(v.string()), to: v.optional(v.string()) },
  handler: async (ctx, { range, platform, from, to }): Promise<SeriesPoint[]> => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const connections = (
      await ctx.db.query("connections").withIndex("by_user_platform", (q) => q.eq("userId", user._id)).collect()
    ).filter((c) => ANALYTICS_PLATFORMS.includes(c.platform) && c.status === "active");
    const ownIds = new Set(connections.map((c) => c._id));
    const { startDay, endDay, days } = windowFor(range, from, to);
    const daily = await ctx.db
      .query("analyticsDaily")
      .withIndex("by_user_day", (q) => q.eq("userId", user._id).gte("day", startDay))
      .collect();
    const filtered = daily.filter(
      (r) => dayInRange(r.day, startDay, endDay) && ownIds.has(r.connectionId) && (!platform || r.platform === platform),
    );
    // TikTok rows hold running totals: chart what each day added, compared with the snapshot before it.
    const perDay: (MetricTotals & { day: string })[] = [];
    for (const c of connections) {
      if (platform && c.platform !== platform) continue;
      const ownDocs = filtered.filter((r) => r.connectionId === c._id);
      if (c.platform === "youtube") {
        perDay.push(...(await youtubeRows(ctx, c._id, ownDocs, startDay)).rows);
        continue;
      }
      const own = ownDocs.map((r) => ({ day: r.day, ...pickMetrics(r) }));
      if (!LIFETIME_PLATFORMS.has(c.platform)) {
        perDay.push(...own);
        continue;
      }
      const earlier = await ctx.db
        .query("analyticsDaily")
        .withIndex("by_user_day", (q) => q.eq("userId", user._id).lt("day", startDay))
        .order("desc")
        .take(60);
      const before = earlier.find((r) => r.connectionId === c._id);
      perDay.push(...snapshotsToDaily(own, before ? pickMetrics(before) : undefined));
    }
    return days.map((day) => {
      const rows = perDay.filter((r) => r.day === day).map(({ day: _d, ...m }) => m);
      return { day, ...sumMetrics(rows) };
    });
  },
});

export const content = query({
  args: {
    platform: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { platform, limit }): Promise<ContentRow[]> => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const connections = (
      await ctx.db.query("connections").withIndex("by_user_platform", (q) => q.eq("userId", user._id)).collect()
    ).filter((c) => ANALYTICS_PLATFORMS.includes(c.platform) && c.status === "active");
    const ownIds = new Set(connections.map((c) => c._id));
    const cap = Math.min(Math.max(limit ?? 50, 1), 100);
    let rows: Doc<"analyticsContent">[];
    if (platform && ANALYTICS_PLATFORMS.includes(platform as ConnectPlatform)) {
      rows = await ctx.db
        .query("analyticsContent")
        .withIndex("by_user_platform", (q) => q.eq("userId", user._id).eq("platform", platform as ConnectPlatform))
        .take(200);
    } else {
      const all = await Promise.all(
        ANALYTICS_PLATFORMS.map((p) =>
          ctx.db.query("analyticsContent").withIndex("by_user_platform", (q) => q.eq("userId", user._id).eq("platform", p)).take(100),
        ),
      );
      rows = all.flat();
    }
    return rows
      .filter((r) => ownIds.has(r.connectionId))
      .sort((a, b) => (b.views ?? b.impressions ?? 0) - (a.views ?? a.impressions ?? 0))
      .slice(0, cap)
      .map((r) => ({
        _id: r._id,
        platform: r.platform,
        title: r.title,
        caption: r.caption,
        url: r.url,
        thumbnailUrl: r.thumbnailUrl,
        publishedAt: r.publishedAt,
        mediaProductType: r.mediaProductType,
        views: r.views,
        impressions: r.impressions,
        reach: r.reach,
        likes: r.likes,
        comments: r.comments,
        shares: r.shares,
        saves: r.saves,
        clicks: r.clicks,
        engagementRate: r.engagementRate,
      }));
  },
});

export const syncStatus = query({
  args: {},
  handler: async (ctx): Promise<SyncRow[]> => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const rows = await ctx.db.query("analyticsSync").withIndex("by_user", (q) => q.eq("userId", user._id)).collect();
    return rows.map((r) => ({
      connectionId: r.connectionId,
      platform: r.platform,
      status: r.status,
      lastSuccessAt: r.lastSuccessAt,
      lastAttemptAt: r.lastAttemptAt,
      lastError: r.lastError,
      reportingStartDay: r.reportingStartDay,
      reportingEndDay: r.reportingEndDay,
    }));
  },
});

/** How fresh "live" means: skip re-fetch if a successful sync is newer than this (unless force). */
const LIVE_MAX_AGE_MS = 2 * 60 * 1000;
const SYNC_THROTTLE_MS = 30 * 1000;

/** Live pull from connected platforms. Queues platform API fetches; UI updates as snapshots land. */
export const refresh = mutation({
  args: { platform: v.optional(connectPlatform), force: v.optional(v.boolean()) },
  handler: async (ctx, { platform, force }) => {
    const user = await requireUser(ctx);
    const now = Date.now();
    const rows = await ctx.db.query("connections").withIndex("by_user_platform", (q) => q.eq("userId", user._id)).collect();
    const targets = rows.filter(
      (c) => c.status === "active" && ANALYTICS_PLATFORMS.includes(c.platform) && (!platform || c.platform === platform),
    );
    let queued = 0;
    for (const c of targets) {
      const syncRow = await ctx.db.query("analyticsSync").withIndex("by_connection", (q) => q.eq("connectionId", c._id)).unique();
      if (!force) {
        if (syncRow?.status === "syncing" && syncRow.lastAttemptAt && now - syncRow.lastAttemptAt < SYNC_THROTTLE_MS) continue;
        if (syncRow?.lastSuccessAt && now - syncRow.lastSuccessAt < LIVE_MAX_AGE_MS) continue;
      }
      await ctx.scheduler.runAfter(0, internal.analyticsNode.syncConnection, { connectionId: c._id });
      queued += 1;
    }
    return { queued };
  },
});

export const connectionsDue = internalQuery({
  args: {},
  handler: async (ctx) => {
    const out: Id<"connections">[] = [];
    for (const platform of ANALYTICS_PLATFORMS) {
      const rows = await ctx.db.query("connections").withIndex("by_platform", (q) => q.eq("platform", platform)).collect();
      for (const c of rows) {
        if (c.status === "active") out.push(c._id);
      }
    }
    return out;
  },
});

/** Recent LinkedIn post URLs Necro published — used to pull per-post analytics (LinkedIn has no member post list without r_member_social). */
export const linkedInPostUrls = internalQuery({
  args: { userId: v.id("users"), limit: v.optional(v.number()) },
  handler: async (ctx, { userId, limit }) => {
    const cap = Math.min(Math.max(limit ?? 15, 1), 25);
    const rows = await ctx.db
      .query("publishes")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(80);
    const urls: string[] = [];
    for (const r of rows) {
      if (r.platform !== "linkedin" || r.status !== "posted" || !r.url) continue;
      urls.push(r.url);
      if (urls.length >= cap) break;
    }
    return urls;
  },
});

export const beginSync = internalMutation({
  args: { connectionId: v.id("connections") },
  handler: async (ctx, { connectionId }) => {
    const c = await ctx.db.get(connectionId);
    if (!c || c.status !== "active") return null;
    const existing = await ctx.db.query("analyticsSync").withIndex("by_connection", (q) => q.eq("connectionId", connectionId)).unique();
    const now = Date.now();
    // Always attempt the platform API. Stored OAuth scope strings are often incomplete
    // (Instagram null, LinkedIn drops unapproved products) — real 401/403 decide needs_reconnect.
    if (existing) await ctx.db.patch(existing._id, { status: "syncing", lastAttemptAt: now, lastError: undefined });
    else await ctx.db.insert("analyticsSync", { userId: c.userId, connectionId, platform: c.platform, status: "syncing", lastAttemptAt: now });
    return c;
  },
});

export const finishSync = internalMutation({
  args: {
    connectionId: v.id("connections"),
    status: v.union(v.literal("ok"), v.literal("error"), v.literal("needs_reconnect")),
    error: v.optional(v.string()),
    reportingStartDay: v.optional(v.string()),
    reportingEndDay: v.optional(v.string()),
  },
  handler: async (ctx, { connectionId, status, error, reportingStartDay, reportingEndDay }) => {
    const row = await ctx.db.query("analyticsSync").withIndex("by_connection", (q) => q.eq("connectionId", connectionId)).unique();
    if (!row) return;
    // Failed syncs must not wipe lastSuccessAt / reporting window (keep last good snapshot metadata).
    await ctx.db.patch(row._id, {
      status,
      lastError: status === "ok" ? undefined : error,
      ...(status === "ok"
        ? {
            lastSuccessAt: Date.now(),
            ...(reportingStartDay ? { reportingStartDay } : {}),
            ...(reportingEndDay ? { reportingEndDay } : {}),
          }
        : {}),
    });
  },
});

const dailyMetrics = {
  views: v.optional(v.number()),
  impressions: v.optional(v.number()),
  reach: v.optional(v.number()),
  likes: v.optional(v.number()),
  comments: v.optional(v.number()),
  shares: v.optional(v.number()),
  saves: v.optional(v.number()),
  clicks: v.optional(v.number()),
  followers: v.optional(v.number()),
  followersDelta: v.optional(v.number()),
  profileViews: v.optional(v.number()),
  watchTimeSec: v.optional(v.number()),
  lifetimeViews: v.optional(v.number()),
  lifetimeLikes: v.optional(v.number()),
};

export const upsertDaily = internalMutation({
  args: {
    userId: v.id("users"),
    connectionId: v.id("connections"),
    platform: connectPlatform,
    day: v.string(),
    ...dailyMetrics,
  },
  handler: async (ctx, a) => {
    const existing = await ctx.db
      .query("analyticsDaily")
      .withIndex("by_connection_day", (q) => q.eq("connectionId", a.connectionId).eq("day", a.day))
      .unique();
    const { userId, connectionId, platform, day, ...metrics } = a;
    // Keep the day's first running counters, so the day's own activity shows before tomorrow.
    const first = {
      ...(a.lifetimeViews !== undefined ? { firstLifetimeViews: existing?.firstLifetimeViews ?? a.lifetimeViews } : {}),
      ...(a.lifetimeLikes !== undefined ? { firstLifetimeLikes: existing?.firstLifetimeLikes ?? a.lifetimeLikes } : {}),
    };
    const body = { userId, connectionId, platform, day, ...metrics, ...first, updatedAt: Date.now() };
    if (existing) await ctx.db.patch(existing._id, body);
    else await ctx.db.insert("analyticsDaily", body);
  },
});

/** Clears saved YouTube running counters for one account (used once to drop counters from an older formula). */
export const clearCounters = internalMutation({
  args: { connectionId: v.id("connections") },
  handler: async (ctx, { connectionId }) => {
    const rows = await ctx.db.query("analyticsDaily").withIndex("by_connection_day", (q) => q.eq("connectionId", connectionId)).collect();
    let n = 0;
    for (const r of rows) {
      if (r.lifetimeViews === undefined && r.lifetimeLikes === undefined) continue;
      await ctx.db.patch(r._id, { lifetimeViews: undefined, lifetimeLikes: undefined, firstLifetimeViews: undefined, firstLifetimeLikes: undefined });
      n++;
    }
    return n;
  },
});

export const upsertContent = internalMutation({
  args: {
    userId: v.id("users"),
    connectionId: v.id("connections"),
    platform: connectPlatform,
    platformContentId: v.string(),
    url: v.optional(v.string()),
    title: v.optional(v.string()),
    caption: v.optional(v.string()),
    thumbnailUrl: v.optional(v.string()),
    publishedAt: v.optional(v.number()),
    mediaProductType: v.optional(v.string()),
    views: v.optional(v.number()),
    impressions: v.optional(v.number()),
    reach: v.optional(v.number()),
    likes: v.optional(v.number()),
    comments: v.optional(v.number()),
    shares: v.optional(v.number()),
    saves: v.optional(v.number()),
    clicks: v.optional(v.number()),
    engagementRate: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const existing = await ctx.db
      .query("analyticsContent")
      .withIndex("by_user_platform_content", (q) =>
        q.eq("userId", a.userId).eq("platform", a.platform).eq("platformContentId", a.platformContentId),
      )
      .unique();
    const body = { ...a, updatedAt: Date.now() };
    if (existing) await ctx.db.patch(existing._id, body);
    else await ctx.db.insert("analyticsContent", body);
  },
});

/** Default lookback window for a sync pull (UTC days). */
export function syncWindowDays(now = Date.now()): { startDay: string; endDay: string } {
  const end = new Date(now);
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - 29));
  return { startDay: utcDay(start), endDay: utcDay(end) };
}

const PURGE_BATCH = 200;

/**
 * Delete every analytics row for one disconnected account, in batches (a year of daily rows plus content
 * can exceed one mutation's limits). Reschedules itself until nothing is left.
 */
export const purgeConnection = internalMutation({
  args: { connectionId: v.id("connections") },
  handler: async (ctx, { connectionId }) => {
    const rows = [
      ...(await ctx.db.query("analyticsDaily").withIndex("by_connection_day", (q) => q.eq("connectionId", connectionId)).take(PURGE_BATCH)),
      ...(await ctx.db.query("analyticsContent").withIndex("by_connection", (q) => q.eq("connectionId", connectionId)).take(PURGE_BATCH)),
      ...(await ctx.db.query("analyticsSync").withIndex("by_connection", (q) => q.eq("connectionId", connectionId)).take(PURGE_BATCH)),
    ];
    for (const r of rows) await ctx.db.delete(r._id);
    if (rows.length) await ctx.scheduler.runAfter(0, internal.analytics.purgeConnection, { connectionId });
  },
});
