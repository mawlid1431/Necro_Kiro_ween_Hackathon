"use node";

// Organic analytics sync: sealed tokens stay here; snapshots land in analytics* tables.

import { v } from "convex/values";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { seal, unseal } from "../lib/social/crypto";
import { analyticsAvailable, credsFor, linkedInAnalyticsCreds, refreshTokens, type Tokens } from "../lib/social/providers";
import { engagementRate } from "../lib/analytics/types";
import { fetchYouTubeAnalytics } from "../lib/analytics/youtube";
import { fetchLinkedInAnalytics } from "../lib/analytics/linkedin";
import { fetchTikTokAnalytics } from "../lib/analytics/tiktok";
import { fetchInstagramAnalytics } from "../lib/analytics/instagram";
import { syncWindowDays } from "./analytics";

function sealTokens(t: Tokens) {
  return {
    accessToken: seal(t.accessToken),
    refreshToken: t.refreshToken ? seal(t.refreshToken) : undefined,
    expiresAt: t.expiresAt,
    refreshExpiresAt: t.refreshExpiresAt,
    scope: t.scope,
  };
}

async function freshToken(ctx: ActionCtx, c: Doc<"connections">): Promise<string> {
  const soon = Date.now() + 5 * 60 * 1000;
  if (!c.expiresAt || c.expiresAt > soon) return unseal(c.accessToken);
  const tokens: Tokens = {
    accessToken: unseal(c.accessToken),
    refreshToken: c.refreshToken ? unseal(c.refreshToken) : undefined,
  };
  const creds = credsFor(c.platform);
  if (!creds) throw new Error(`${c.platform} is not configured on the server.`);
  const next =
    c.expiresAt > Date.now() || tokens.refreshToken
      ? await refreshTokens(c.platform, creds, tokens).catch(() => null)
      : null;
  if (!next) {
    await ctx.runMutation(internal.social.markExpired, { connectionId: c._id });
    throw new Error(`Your ${c.platform} connection has expired. Reconnect it in Settings.`);
  }
  await ctx.runMutation(internal.social.updateTokens, { connectionId: c._id, ...sealTokens(next) });
  return next.accessToken;
}

/**
 * LinkedIn with a separate analytics grant: use that token (refreshed with the analytics app). Returns null when
 * there is no such grant, so the caller falls back to the posting token.
 */
async function linkedInAnalyticsToken(ctx: ActionCtx, c: Doc<"connections">): Promise<string | null> {
  if (c.platform !== "linkedin" || !c.analyticsAccessToken) return null;
  const soon = Date.now() + 5 * 60 * 1000;
  if (!c.analyticsExpiresAt || c.analyticsExpiresAt > soon) return unseal(c.analyticsAccessToken);
  const creds = linkedInAnalyticsCreds();
  const refresh = c.analyticsRefreshToken ? unseal(c.analyticsRefreshToken) : undefined;
  const next =
    creds && refresh
      ? await refreshTokens("linkedin", creds, { accessToken: unseal(c.analyticsAccessToken), refreshToken: refresh, scope: c.analyticsScope }).catch(() => null)
      : null;
  if (!next) throw new Error("LinkedIn analytics access expired. Allow analytics again to reconnect.");
  await ctx.runMutation(internal.social.updateAnalyticsTokens, { connectionId: c._id, ...sealTokens(next) });
  return next.accessToken;
}

export const syncConnection = internalAction({
  args: { connectionId: v.id("connections") },
  handler: async (ctx, { connectionId }) => {
    const started = await ctx.runMutation(internal.analytics.beginSync, { connectionId });
    if (!started) return;
    const c = started;
    // LinkedIn analytics isn't approved on this deployment: don't call LinkedIn just to get a 403 every hour.
    if (c.platform === "linkedin" && !c.analyticsAccessToken && !analyticsAvailable("linkedin")) {
      await ctx.runMutation(internal.analytics.finishSync, {
        connectionId,
        status: "error",
        error: "LinkedIn analytics isn't available yet.",
      });
      return;
    }
    try {
      const token = (await linkedInAnalyticsToken(ctx, c)) ?? (await freshToken(ctx, c));
      const window = syncWindowDays();
      const linkedInUrls =
        c.platform === "linkedin"
          ? await ctx.runQuery(internal.analytics.linkedInPostUrls, { userId: c.userId, limit: 15 })
          : [];
      const result =
        c.platform === "youtube"
          ? await fetchYouTubeAnalytics(token, window)
          : c.platform === "linkedin"
            ? await fetchLinkedInAnalytics(token, { ...window, postUrls: linkedInUrls })
            : c.platform === "tiktok"
              ? await fetchTikTokAnalytics(token, { openId: c.accountId, ...window })
              : c.platform === "instagram"
                ? await fetchInstagramAnalytics(token, { igUserId: c.accountId, ...window })
                : null;
      if (!result) {
        await ctx.runMutation(internal.analytics.finishSync, {
          connectionId,
          status: "error",
          error: "Analytics sync for this platform is not enabled yet.",
        });
        return;
      }
      for (const day of result.daily) {
        const { day: dayKey, ...metrics } = day;
        await ctx.runMutation(internal.analytics.upsertDaily, {
          userId: c.userId,
          connectionId: c._id,
          platform: c.platform,
          day: dayKey,
          ...metrics,
        });
      }
      if ("seed" in result && result.seed) {
        const { day: seedDay, ...seedCounters } = result.seed;
        await ctx.runMutation(internal.analytics.seedCounters, { connectionId: c._id, day: seedDay, ...seedCounters });
      }
      for (const item of result.content) {
        const row = item as {
          platformContentId: string;
          url?: string;
          title?: string;
          caption?: string;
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
        };
        const rate = engagementRate(row);
        await ctx.runMutation(internal.analytics.upsertContent, {
          userId: c.userId,
          connectionId: c._id,
          platform: c.platform,
          platformContentId: row.platformContentId,
          url: row.url,
          title: row.title,
          caption: row.caption,
          thumbnailUrl: row.thumbnailUrl,
          publishedAt: row.publishedAt,
          mediaProductType: row.mediaProductType,
          views: row.views,
          impressions: row.impressions,
          reach: row.reach,
          likes: row.likes,
          comments: row.comments,
          shares: row.shares,
          saves: row.saves,
          clicks: row.clicks,
          engagementRate: rate,
        });
      }
      await ctx.runMutation(internal.analytics.finishSync, {
        connectionId,
        status: "ok",
        reportingStartDay: window.startDay,
        reportingEndDay: window.endDay,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Analytics sync failed.";
      const needsReconnect = /expired|reconnect|401|insufficient|scope/i.test(message);
      await ctx.runMutation(internal.analytics.finishSync, {
        connectionId,
        status: needsReconnect ? "needs_reconnect" : "error",
        error: message.slice(0, 400),
      });
    }
  },
});

export const syncDue = internalAction({
  args: {},
  handler: async (ctx) => {
    const ids = await ctx.runQuery(internal.analytics.connectionsDue, {});
    for (const connectionId of ids) {
      await ctx.scheduler.runAfter(0, internal.analyticsNode.syncConnection, { connectionId });
    }
  },
});
