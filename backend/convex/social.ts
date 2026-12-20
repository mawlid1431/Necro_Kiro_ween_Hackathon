// Connectors: the user's own LinkedIn, X, Instagram, TikTok and YouTube accounts.
// Queries and mutations only (default runtime). OAuth and posting live in socialNode.ts.
// Nothing here returns a token: the browser sees account names and status, never credentials.

import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { connectPlatform, mediaId, socialPlatform, tiktokVideoOptions, youtubeOptions } from "./schema";
import { fail, getCurrentUser, requireOwned, requireUser } from "./lib/auth";
import { canReadAnalytics as scopeAllowsAnalytics } from "../lib/analytics/scopes";
import { analyticsAvailable, credsFor, mergeScopes, tiktokAudienceError, youtubeAudited, youtubeCanUpload, YOUTUBE_PRIVATE_UNTIL_AUDIT } from "../lib/social/providers";
import {
  ARTICLE_PLATFORMS,
  cleanYouTubeTags,
  CONNECT_PLATFORMS,
  draftFor,
  finalPost,
  IMAGE_TYPES,
  instagramCanAuto,
  isArticlePlatform,
  AUTO_RETRY_MAX,
  isAutoRetryable,
  isVideoType,
  retryDelay,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  POST_LIMITS,
  postLength,
  VIDEO_TYPES,
  youtubeOptionsError,
  tiktokOptionsError,
  videoPlatformError,
  type TikTokVideoOptions,
  type ConnectPlatform,
  type SocialPlatform,
  type YouTubeOptions,
} from "../lib/social/post";
import { internal } from "./_generated/api";
import { articleKey, duplicateMessage, isBlocking, manualKey, sameVideoMessage, videoKeyPrefix } from "../lib/social/dedupe";
import { recordShared } from "./circle";
import { editableError } from "../lib/social/postStatus";
import { clip } from "../lib/text";
import { afterUpload, factsOf, mediaRow, mediaUrl, ownedMedia, releaseLater, reuseInsteadOf, underDailyUploads, type MediaId } from "./media";
import { checkPost } from "../lib/quality/check";
import { cloudinaryExpected } from "../lib/media/cloudinary";
import { anyStore } from "../lib/media/store";

const STATE_TTL_MS = 15 * 60 * 1000;
export const PUBLISHES_PER_HOUR_PER_USER = 30;
/** Posts and reminders a user can create per hour, across Post now, Schedule and the composer. */
export const PUBLISH_ROWS_PER_HOUR_PER_USER = 60;
/** A post still "posting" after this long lost its job (server restart): it is marked failed, never retried. */
export const STUCK_POSTING_MS = 15 * 60 * 1000;

const PLATFORM_NAMES: Record<SocialPlatform, string> = { linkedin: "LinkedIn", x: "X", instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube" };
const fmtWhen = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/** A row with the same content that is going out, waiting or posted (cancelled and failed rows do not count). */
async function blockingDuplicate(ctx: { db: import("./_generated/server").QueryCtx["db"] }, userId: Id<"users">, key: string, except?: Id<"publishes">) {
  const rows = await ctx.db.query("publishes").withIndex("by_user_key", (q) => q.eq("userId", userId).eq("contentKey", key)).take(50);
  return rows.find((r) => r._id !== except && isBlocking(r.status)) ?? null;
}

/** A post of the same video on the same platform (any caption) that is waiting, going out or posted. */
async function blockingSameVideo(ctx: { db: import("./_generated/server").QueryCtx["db"] }, userId: Id<"users">, platform: SocialPlatform, video: string, except?: Id<"publishes">) {
  const prefix = videoKeyPrefix(platform, video);
  const rows = await ctx.db
    .query("publishes")
    .withIndex("by_user_key", (q) => q.eq("userId", userId).gte("contentKey", prefix).lt("contentKey", prefix + "\uffff"))
    .take(50);
  return rows.find((r) => r._id !== except && isBlocking(r.status)) ?? null;
}

/** Refuses a post whose content already went out, is going out, or is waiting (atomic: Convex mutations are serialised). */
async function refuseDuplicate(ctx: { db: import("./_generated/server").QueryCtx["db"] }, userId: Id<"users">, key: string, platform: SocialPlatform) {
  const dup = await blockingDuplicate(ctx, userId, key);
  if (dup) fail("DUPLICATE", duplicateMessage(PLATFORM_NAMES[platform], dup, fmtWhen));
}

/** Fair use across every way of creating a post, so one account cannot flood the platforms or the scheduler. */
async function checkHourlyCap(ctx: { db: import("./_generated/server").QueryCtx["db"] }, userId: Id<"users">, adding: number) {
  const recent = await ctx.db
    .query("publishes")
    .withIndex("by_user", (q) => q.eq("userId", userId).gt("createdAt", Date.now() - 3_600_000))
    .take(PUBLISH_ROWS_PER_HOUR_PER_USER + 1);
  if (recent.length + adding > PUBLISH_ROWS_PER_HOUR_PER_USER) {
    fail("LIMIT", `You can create up to ${PUBLISH_ROWS_PER_HOUR_PER_USER} posts or reminders an hour. Try again a little later.`);
  }
}

export type ConnectionView = {
  platform: ConnectPlatform;
  configured: boolean; // the app's keys for this platform are set on the server
  connected: boolean;
  name?: string;
  username?: string;
  avatarUrl?: string;
  status?: "active" | "expired";
  expiresAt?: number;
  canRefresh: boolean;
  connectedAt?: number;
  needsReconnect?: boolean; // connected, but with too little access to post (a YouTube channel linked read-only)
  canReadAnalytics: boolean; // connected and the stored scope includes organic analytics access
  analyticsAvailable: boolean; // this deployment has what the platform needs for analytics (LinkedIn: an approved analytics app)
};

export const byUserPlatform = (ctx: { db: import("./_generated/server").QueryCtx["db"] }, userId: Id<"users">, platform: ConnectPlatform) =>
  ctx.db.query("connections").withIndex("by_user_platform", (q) => q.eq("userId", userId).eq("platform", platform)).unique();

/** One row per platform, live: the Connectors page and the Resurrect dialog both read this. */
export const list = query({
  args: {},
  handler: async (ctx): Promise<ConnectionView[]> => {
    const user = await getCurrentUser(ctx);
    const rows = user ? await ctx.db.query("connections").withIndex("by_user_platform", (q) => q.eq("userId", user._id)).collect() : [];
    const now = Date.now();
    return CONNECT_PLATFORMS.map((platform) => {
      const c = rows.find((r) => r.platform === platform);
      const canRefresh = !!c && (platform === "instagram" || !!c.refreshToken);
      const lapsed = !!c && !canRefresh && !!c.expiresAt && c.expiresAt < now;
      return {
        platform,
        configured: credsFor(platform) !== null,
        connected: !!c,
        name: c?.name,
        username: c?.username,
        avatarUrl: c?.avatarUrl,
        status: c ? (lapsed ? "expired" : c.status) : undefined,
        expiresAt: c?.expiresAt,
        canRefresh,
        connectedAt: c?.connectedAt,
        needsReconnect: !!c && platform === "youtube" && !youtubeCanUpload(c.scope),
        canReadAnalytics: !!c && scopeAllowsAnalytics(platform, mergeScopes(c.scope, c.analyticsScope)),
        analyticsAvailable: analyticsAvailable(platform),
      };
    });
  },
});

export const disconnect = mutation({
  args: { platform: connectPlatform },
  handler: async (ctx, { platform }) => {
    const user = await requireUser(ctx);
    const c = await byUserPlatform(ctx, user._id, platform);
    if (!c) return;
    await ctx.db.delete(c._id);
    // Disconnecting also removes that account's analytics (privacy policy promise).
    await ctx.scheduler.runAfter(0, internal.analytics.purgeConnection, { connectionId: c._id });
  },
});

/**
 * Resurrect → YouTube: post (now) or schedule (`at`) an article's YouTube draft. Built on the server from the saved
 * draft (title, description, tags, the video the user attached), through composeFor, so it passes the same checks as
 * any YouTube post. An article is not a video: without an attached video this refuses with a clear message.
 */
export const queueYouTubeDraft = mutation({
  args: { draftId: v.id("drafts"), at: v.optional(v.number()) },
  handler: async (ctx, { draftId, at }) => {
    const user = await requireUser(ctx);
    return await queueYouTubeDraftFor(ctx, user, draftId, at);
  },
});

export async function queueYouTubeDraftFor(ctx: MutationCtx, user: Doc<"users">, draftId: Id<"drafts">, at: number | undefined, via?: string) {
  const d = await requireOwned(ctx, user._id, draftId);
  if (d.platform !== "youtube" || !d.youtube) fail("INVALID_INPUT", "That draft is not a YouTube draft.");
  if (!d.youtube.videoId) fail("INVALID_INPUT", "YouTube needs a video. An article is not a video: attach your video file to this draft first.");
  const item = await ctx.db.get(d.itemId);
  if (!item || item.userId !== user._id) fail("NOT_FOUND", "That could not be found.");
  const grave = await ctx.db.get(item.graveId);
  const caption = finalPost("youtube", d.text, d.hashtags, item.link ?? grave?.siteUrl);
  const youtube: YouTubeOptions = {
    title: d.youtube.title,
    privacy: d.youtube.privacy ?? "public",
    madeForKids: d.youtube.madeForKids ?? false,
    ...(d.youtube.short ? { short: true } : {}),
    ...(d.youtube.tags.length ? { tags: d.youtube.tags } : {}),
  };
  const res = await composeFor(ctx, user, { caption, platforms: ["youtube"], storageId: d.youtube.videoId, at, youtube }, via, { itemId: item._id, draftId });
  return res[0];
}

/** Latest "Post now" per platform for an article, live while it posts. */
export const publishesForItem = query({
  args: { itemId: v.id("items") },
  handler: async (ctx, { itemId }) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const item = await ctx.db.get(itemId);
    if (!item || item.userId !== user._id) return [];
    const out: (Pick<Doc<"publishes">, "_id" | "platform" | "url" | "note" | "error" | "createdAt"> & { status: "posting" | "posted" | "failed" })[] = [];
    for (const platform of ARTICLE_PLATFORMS) {
      // Post now results only: scheduled posts and reminders live in Witching Hour.
      const recent = await ctx.db
        .query("publishes")
        .withIndex("by_item", (q) => q.eq("itemId", itemId).eq("platform", platform))
        .order("desc")
        .take(20);
      const p = recent.find((r) => r.status === "posting" || r.status === "posted" || r.status === "failed");
      if (p) out.push({ _id: p._id, platform: p.platform, status: p.status as "posting" | "posted" | "failed", url: p.url, note: p.note, error: p.error, createdAt: p.createdAt });
    }
    return out;
  },
});

// ---------- internal: OAuth state ----------

export const saveState = internalMutation({
  args: {
    userId: v.id("users"),
    platform: connectPlatform,
    state: v.string(),
    verifier: v.optional(v.string()),
    purpose: v.optional(v.literal("analytics")),
  },
  handler: async (ctx, a) => {
    // Old unfinished attempts by this user are dropped.
    const old = await ctx.db.query("oauthStates").withIndex("by_user", (q) => q.eq("userId", a.userId)).collect();
    for (const o of old) if (o.createdAt < Date.now() - STATE_TTL_MS || o.platform === a.platform) await ctx.db.delete(o._id);
    await ctx.db.insert("oauthStates", { ...a, createdAt: Date.now() });
  },
});

/** Returns the state once (then it is gone), only for the same user and platform, within 15 minutes. */
export const takeState = internalMutation({
  args: { userId: v.id("users"), platform: connectPlatform, state: v.string() },
  handler: async (ctx, { userId, platform, state }) => {
    const row = await ctx.db.query("oauthStates").withIndex("by_state", (q) => q.eq("state", state)).unique();
    if (!row) return null;
    await ctx.db.delete(row._id);
    if (row.userId !== userId || row.platform !== platform || row.createdAt < Date.now() - STATE_TTL_MS) return null;
    return { verifier: row.verifier, purpose: row.purpose };
  },
});

// ---------- internal: connections ----------

const sealedFields = {
  accessToken: v.string(),
  refreshToken: v.optional(v.string()),
  expiresAt: v.optional(v.number()),
  refreshExpiresAt: v.optional(v.number()),
  scope: v.optional(v.string()),
};

export const saveConnection = internalMutation({
  args: {
    userId: v.id("users"),
    platform: connectPlatform,
    accountId: v.string(),
    username: v.optional(v.string()),
    name: v.optional(v.string()),
    avatarUrl: v.optional(v.string()),
    ...sealedFields,
  },
  handler: async (ctx, a): Promise<Id<"connections">> => {
    const existing = await byUserPlatform(ctx, a.userId, a.platform);
    const now = Date.now();
    if (existing) {
      // Reconnecting for posting must not drop a separate LinkedIn analytics grant.
      const keep = {
        analyticsAccessToken: existing.analyticsAccessToken,
        analyticsRefreshToken: existing.analyticsRefreshToken,
        analyticsExpiresAt: existing.analyticsExpiresAt,
        analyticsScope: existing.analyticsScope,
      };
      await ctx.db.replace(existing._id, { ...a, ...keep, status: "active", connectedAt: now, refreshedAt: now });
      return existing._id;
    }
    return await ctx.db.insert("connections", { ...a, status: "active", connectedAt: now, refreshedAt: now });
  },
});

export const getConnection = internalQuery({
  args: { userId: v.id("users"), platform: connectPlatform },
  handler: (ctx, { userId, platform }) => byUserPlatform(ctx, userId, platform),
});

/** What TikTok said about the account: a private account isn't offered "everyone" as an audience. */
export const noteTikTokAccount = internalMutation({
  args: { connectionId: v.id("connections"), accountPublic: v.boolean() },
  handler: async (ctx, { connectionId, accountPublic }) => {
    if (await ctx.db.get(connectionId)) await ctx.db.patch(connectionId, { tiktokAccountPublic: accountPublic, tiktokCheckedAt: Date.now() });
  },
});

export const updateTokens = internalMutation({
  args: { connectionId: v.id("connections"), ...sealedFields },
  handler: async (ctx, { connectionId, ...t }) => {
    const c = await ctx.db.get(connectionId);
    if (!c) return;
    await ctx.db.patch(connectionId, {
      accessToken: t.accessToken,
      refreshToken: t.refreshToken ?? c.refreshToken,
      expiresAt: t.expiresAt,
      refreshExpiresAt: t.refreshExpiresAt ?? c.refreshExpiresAt,
      scope: mergeScopes(c.scope, t.scope) ?? t.scope ?? c.scope,
      status: "active",
      refreshedAt: Date.now(),
    });
  },
});

/** Stores the separate LinkedIn analytics token on the user's existing LinkedIn connection. */
export const saveAnalyticsTokens = internalMutation({
  args: { userId: v.id("users"), platform: connectPlatform, ...sealedFields },
  handler: async (ctx, { userId, platform, accessToken, refreshToken, expiresAt, scope }): Promise<Id<"connections"> | null> => {
    const c = await byUserPlatform(ctx, userId, platform);
    if (!c) return null;
    await ctx.db.patch(c._id, {
      analyticsAccessToken: accessToken,
      analyticsRefreshToken: refreshToken,
      analyticsExpiresAt: expiresAt,
      analyticsScope: scope,
    });
    return c._id;
  },
});

/** Refreshed LinkedIn analytics token (separate app). */
export const updateAnalyticsTokens = internalMutation({
  args: { connectionId: v.id("connections"), ...sealedFields },
  handler: async (ctx, { connectionId, accessToken, refreshToken, expiresAt, scope }) => {
    const c = await ctx.db.get(connectionId);
    if (!c) return;
    await ctx.db.patch(connectionId, {
      analyticsAccessToken: accessToken,
      analyticsRefreshToken: refreshToken ?? c.analyticsRefreshToken,
      analyticsExpiresAt: expiresAt,
      analyticsScope: mergeScopes(c.analyticsScope, scope),
    });
  },
});

export const markExpired = internalMutation({
  args: { connectionId: v.id("connections") },
  handler: async (ctx, { connectionId }) => {
    if (await ctx.db.get(connectionId)) await ctx.db.patch(connectionId, { status: "expired" });
  },
});

/** Instagram long-lived tokens are refreshed while still valid; the daily cron picks the ones due. */
export const instagramDue = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db.query("connections").withIndex("by_platform", (q) => q.eq("platform", "instagram")).collect();
    return rows
      .filter((c) => c.status === "active" && c.expiresAt && c.expiresAt > now && c.expiresAt < now + 20 * 86_400_000 && (c.refreshedAt ?? c.connectedAt) < now - 86_400_000)
      .map((c) => c._id);
  },
});

export const connectionById = internalQuery({
  args: { connectionId: v.id("connections") },
  handler: (ctx, { connectionId }) => ctx.db.get(connectionId),
});

// ---------- internal: publishing ----------

/** The draft, its article and the source name, only if the draft is the caller's. */
export const draftForPublish = internalQuery({
  args: { userId: v.id("users"), draftId: v.id("drafts") },
  handler: async (ctx, { userId, draftId }) => {
    const d = await requireOwned(ctx, userId, draftId);
    const item = await ctx.db.get(d.itemId);
    if (!item || item.userId !== userId) fail("NOT_FOUND", "That could not be found.");
    const grave = await ctx.db.get(item.graveId);
    return { draft: d, item: { _id: item._id, title: item.title, link: item.link ?? grave?.siteUrl }, source: grave?.title ?? "" };
  },
});

export const startPublish = internalMutation({
  args: { userId: v.id("users"), itemId: v.id("items"), draftId: v.id("drafts"), platform: socialPlatform },
  handler: async (ctx, a) => {
    const now = Date.now();
    const recent = await ctx.db
      .query("publishes")
      .withIndex("by_user", (q) => q.eq("userId", a.userId).gt("createdAt", now - 3_600_000))
      .collect();
    if (recent.filter((r) => r.mode === "auto" && r.status !== "scheduled").length >= PUBLISHES_PER_HOUR_PER_USER) {
      fail("LIMIT", `You can post up to ${PUBLISHES_PER_HOUR_PER_USER} times an hour from Necro.`);
    }
    await checkHourlyCap(ctx, a.userId, 1);
    // One post, once: not again after it went out, and not while it is going out or scheduled (double clicks too).
    const contentKey = articleKey(a.itemId, a.platform);
    await refuseDuplicate(ctx, a.userId, contentKey, a.platform);
    return await ctx.db.insert("publishes", { ...a, kind: "article", status: "posting", createdAt: now, at: now, mode: "auto", contentKey, postingSince: now });
  },
});

export const finishPublish = internalMutation({
  args: {
    publishId: v.id("publishes"),
    status: v.union(v.literal("posted"), v.literal("failed")),
    url: v.optional(v.string()),
    note: v.optional(v.string()),
    error: v.optional(v.string()),
    retryable: v.optional(v.boolean()),
  },
  handler: async (ctx, { publishId, retryable, ...rest }) => {
    const p = await ctx.db.get(publishId);
    if (!p) return;
    const attempt = rest.status === "failed" ? (p.attempts ?? 0) + 1 : p.attempts;
    const delay = rest.status === "failed" && retryable && p.mode !== "reminder" && rest.error && isAutoRetryable(rest.error) ? retryDelay(attempt ?? 1) : null;
    await ctx.db.patch(publishId, {
      ...rest,
      ...(attempt !== undefined ? { attempts: attempt } : {}),
      finishedAt: Date.now(),
      confirm: undefined,
      ...(delay ? { note: `Trying again automatically (attempt ${attempt} of ${AUTO_RETRY_MAX}).` } : {}),
    });
    if (delay) await ctx.scheduler.runAfter(delay, internal.social.requeue, { publishId });
    if (rest.status === "posted" && p.draftId) await ctx.db.patch(p.draftId, { status: "shared" });
    if (rest.status === "posted") await recordShared(ctx, publishId); // the Circle: exactly once, in this same transaction
    if (rest.status === "posted") await releaseLater(ctx, p.imageId);
  },
});

/** Puts a failed automatic post back on the queue. Does nothing if another copy is already going out or posted. */
export const requeue = internalMutation({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }) => {
    const p = await ctx.db.get(publishId);
    if (!p || p.status !== "failed" || p.mode === "reminder") return;
    if ((p.attempts ?? 0) >= AUTO_RETRY_MAX) return;
    const dup = p.contentKey ? await blockingDuplicate(ctx, p.userId, p.contentKey, publishId) : null;
    if (dup) {
      await ctx.db.patch(publishId, { note: "Not retried: the same post is already in progress or posted." });
      return;
    }
    const jobId = await ctx.scheduler.runAfter(0, internal.socialNode.runScheduled, { publishId });
    await ctx.db.patch(publishId, { status: "scheduled", at: Date.now(), jobId, error: undefined, finishedAt: undefined, note: "Trying again now." });
  },
});

// ---------- the platform has the post but has not confirmed it yet (TikTok processing) ----------

/** How often a post the platform is still processing is checked, and for how long before it counts as failed. */
export const CONFIRM_EVERY_MS = 60_000;
export const CONFIRM_MAX_MS = 30 * 60_000;

/** The platform accepted the post and is processing it: it stays "posting" (its media is kept) until confirmed. */
export const awaitConfirm = internalMutation({
  args: { publishId: v.id("publishes"), platformId: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, { publishId, platformId, note }) => {
    const p = await ctx.db.get(publishId);
    if (!p || p.status !== "posting") return;
    const now = Date.now();
    await ctx.db.patch(publishId, { confirm: { platformId, since: now, checks: 0 }, note, postingSince: now });
    await ctx.scheduler.runAfter(CONFIRM_EVERY_MS, internal.socialNode.confirmPublish, { publishId });
  },
});

/** Still processing: check again later. postingSince moves too, so the stuck-post sweep only acts if checks stop. */
export const confirmLater = internalMutation({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }) => {
    const p = await ctx.db.get(publishId);
    if (!p || p.status !== "posting" || !p.confirm) return;
    await ctx.db.patch(publishId, { confirm: { ...p.confirm, checks: p.confirm.checks + 1 }, postingSince: Date.now() });
    await ctx.scheduler.runAfter(CONFIRM_EVERY_MS, internal.socialNode.confirmPublish, { publishId });
  },
});

export const confirmRow = internalQuery({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }) => {
    const p = await ctx.db.get(publishId);
    return p && p.status === "posting" && p.confirm ? p : null;
  },
});

// ---------- Witching Hour: scheduled posts, reminders and the live timeline ----------

export const SCHEDULE_MIN_LEAD_MS = 60 * 1000;
export const SCHEDULE_MAX_AHEAD_MS = 90 * 86_400_000;
export const MAX_PENDING_SCHEDULED = 100;
export const NAMES: Record<SocialPlatform, string> = { linkedin: "LinkedIn", x: "X", instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube" };

/**
 * Auto-post needs a working direct connection. TikTok posts on its own only for a VIDEO whose creator choices
 * (audience, interactions, disclosure, consent) were made for this post (`tiktokReady`); a TikTok image, or a video
 * without those choices, is a reminder the creator shares from their phone.
 */
export function modeFor(platform: SocialPlatform, conn: Doc<"connections"> | null, tiktokReady = false): "auto" | "reminder" {
  if (platform === "tiktok" && !tiktokReady) return "reminder";
  if (platform === "youtube" && conn && !youtubeCanUpload(conn.scope)) return "reminder"; // linked read-only: reconnect to auto-post
  return conn && conn.status === "active" && credsFor(platform) !== null ? "auto" : "reminder";
}

function checkTime(at: number, now: number) {
  if (!Number.isFinite(at) || at < now + SCHEDULE_MIN_LEAD_MS) fail("INVALID_INPUT", "Pick a time at least a minute from now.");
  if (at > now + SCHEDULE_MAX_AHEAD_MS) fail("INVALID_INPUT", "You can schedule up to 90 days ahead.");
}

/** Schedule a post (auto) or a reminder to share it, at `at` (ms epoch). */
export const schedule = mutation({
  args: { draftId: v.id("drafts"), platform: socialPlatform, text: v.string(), at: v.number() },
  handler: async (ctx, { draftId, platform, text, at }) => {
    const user = await requireUser(ctx);
    const draft = await requireOwned(ctx, user._id, draftId);
    if (!isArticlePlatform(platform)) fail("INVALID_INPUT", "YouTube posts need a video: use New post in Witching Hour.");
    if (draft.platform !== draftFor(platform)) fail("INVALID_INPUT", "That draft is for another platform.");
    const item = await ctx.db.get(draft.itemId);
    if (!item || item.userId !== user._id) fail("NOT_FOUND", "That could not be found.");
    const now = Date.now();
    checkTime(at, now);
    const grave = await ctx.db.get(item.graveId);
    const post = finalPost(platform, text, draft.hashtags, item.link ?? grave?.siteUrl);
    if (!post.trim()) fail("INVALID_INPUT", "The post is empty.");
    if (postLength(platform, post) > POST_LIMITS[platform]) fail("INVALID_INPUT", `Too long for ${NAMES[platform]}. Trim it to schedule.`);
    const pending = await ctx.db
      .query("publishes")
      .withIndex("by_user_status", (q) => q.eq("userId", user._id).eq("status", "scheduled"))
      .take(MAX_PENDING_SCHEDULED);
    if (pending.length >= MAX_PENDING_SCHEDULED) fail("LIMIT", `You can have up to ${MAX_PENDING_SCHEDULED} scheduled posts.`);
    await checkHourlyCap(ctx, user._id, 1);
    const contentKey = articleKey(item._id, platform);
    await refuseDuplicate(ctx, user._id, contentKey, platform);

    const mode = modeFor(platform, await byUserPlatform(ctx, user._id, platform));
    const publishId = await ctx.db.insert("publishes", {
      userId: user._id,
      itemId: item._id,
      draftId,
      platform,
      kind: "article",
      status: "scheduled",
      createdAt: now,
      at,
      mode,
      text: text.trim(),
      contentKey,
    });
    const jobId = await ctx.scheduler.runAt(at, internal.socialNode.runScheduled, { publishId });
    await ctx.db.patch(publishId, { jobId });
    return { publishId, mode };
  },
});

async function ownedPublish(ctx: MutationCtx, userId: Id<"users">, publishId: Id<"publishes">): Promise<Doc<"publishes">> {
  const p = await ctx.db.get(publishId);
  if (!p || p.userId !== userId) fail("NOT_FOUND", "That could not be found.");
  return p;
}

export const cancelScheduled = mutation({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }) => {
    const user = await requireUser(ctx);
    await cancelFor(ctx, user._id, publishId);
  },
});

/** Cancels a scheduled post or a reminder that has not gone out yet. Shared with the MCP write tools. */
export async function cancelFor(ctx: MutationCtx, userId: Id<"users">, publishId: Id<"publishes">) {
  {
    const p = await ownedPublish(ctx, userId, publishId);
    if (p.status !== "scheduled" && p.status !== "due") fail("INVALID_INPUT", "Only scheduled posts or reminders can be cancelled.");
    if (p.jobId) await ctx.scheduler.cancel(p.jobId);
    await ctx.db.patch(publishId, { status: "canceled", finishedAt: Date.now(), jobId: undefined });
    await releaseLater(ctx, p.imageId);
  }
}

/**
 * Deletes posts from Necro: scheduled ones are cancelled first, failed, cancelled and posted ones are removed from the
 * calendar. A posted one stays on the social network (Necro can't delete it there) and leaves the Circle. A post that is
 * going out right now is skipped. Up to 100 at once; returns what was removed and what was skipped.
 */
export const removePosts = mutation({
  args: { publishIds: v.array(v.id("publishes")) },
  handler: async (ctx, { publishIds }) => {
    const user = await requireUser(ctx);
    if (publishIds.length > 100) fail("LIMIT", "Delete up to 100 posts at a time.");
    let removed = 0;
    let unshared = 0;
    const skipped: string[] = [];
    for (const id of new Set(publishIds)) {
      const p = await ctx.db.get(id);
      if (!p || p.userId !== user._id) continue; // already gone, or not yours
      if (p.status === "posting") {
        skipped.push(id);
        continue;
      }
      if (p.jobId) await ctx.scheduler.cancel(p.jobId);
      for (const sp of await ctx.db.query("sharedPosts").withIndex("by_publish", (q) => q.eq("publishId", id)).collect()) {
        await ctx.db.delete(sp._id);
        unshared++;
      }
      await ctx.db.delete(id);
      await releaseLater(ctx, p.imageId);
      removed++;
    }
    if (unshared) await ctx.db.patch(user._id, { sharedCount: Math.max(0, (user.sharedCount ?? 0) - unshared) });
    return { removed, skipped: skipped.length };
  },
});

export const reschedule = mutation({
  args: { publishId: v.id("publishes"), at: v.number() },
  handler: async (ctx, { publishId, at }) => {
    const user = await requireUser(ctx);
    const p = await ownedPublish(ctx, user._id, publishId);
    if (p.status !== "scheduled" && p.status !== "due") fail("INVALID_INPUT", "Only scheduled posts or reminders can be moved.");
    checkTime(at, Date.now());
    if (p.jobId) await ctx.scheduler.cancel(p.jobId);
    const jobId = await ctx.scheduler.runAt(at, internal.socialNode.runScheduled, { publishId });
    await ctx.db.patch(publishId, { at, status: "scheduled", jobId, error: undefined });
  },
});

/**
 * Edit a scheduled post from Witching Hour: caption, media, accounts, time and YouTube details. The whole post (every
 * account it goes to) is rebuilt through editScheduledFor, the same path MCP's update_post uses, so it passes the
 * same checks as a new post and keeps its id.
 */
export const editScheduled = mutation({
  args: {
    publishId: v.id("publishes"),
    text: v.optional(v.string()),
    storageId: v.optional(mediaId),
    platforms: v.optional(v.array(socialPlatform)),
    at: v.optional(v.number()),
    youtube: v.optional(youtubeOptions),
    tiktok: v.optional(tiktokVideoOptions),
  },
  handler: async (ctx, { publishId, ...changes }) => {
    const user = await requireUser(ctx);
    const p = await ownedPublish(ctx, user._id, publishId);
    const rows = await groupRows(ctx, user._id, p.groupId ?? p._id);
    await editScheduledFor(ctx, user, rows, changes);
  },
});

/** A reminder was shared by hand: record it as posted. */
export const markShared = mutation({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }) => {
    const user = await requireUser(ctx);
    const p = await ownedPublish(ctx, user._id, publishId);
    if (p.status !== "due" && p.status !== "scheduled") fail("INVALID_INPUT", "This one is already done.");
    if (p.jobId) await ctx.scheduler.cancel(p.jobId);
    await ctx.db.patch(publishId, { status: "posted", finishedAt: Date.now(), jobId: undefined, note: "shared" });
    if (p.draftId) await ctx.db.patch(p.draftId, { status: "shared" });
    await recordShared(ctx, publishId);
    await releaseLater(ctx, p.imageId);
  },
});

export type TimelineEntry = {
  _id: Id<"publishes">;
  kind: "article" | "manual";
  imageUrl?: string; // manual post media URL (an image, or a video for YouTube)
  mediaId?: MediaId; // manual post media (kept when the post is edited)
  mediaRemoved?: boolean; // the post is finished and its media was deleted (Necro keeps media only while needed)
  mediaType?: "image" | "video";
  text?: string; // the caption as written, before link and hashtags are added (what Edit starts from)
  youtube?: YouTubeOptions;
  tiktok?: TikTokVideoOptions;
  platform: SocialPlatform;
  status: Doc<"publishes">["status"];
  mode: "auto" | "reminder";
  at: number;
  url?: string;
  error?: string;
  note?: string;
  post: string; // the exact text that is (or was) shared
  itemId?: Id<"items">;
  itemTitle: string; // the article title, or the first line of a manual post
  link?: string;
  source: string;
};

const firstLine = (t: string) => {
  const line = t.trim().split("\n")[0] ?? "";
  return line.length > 90 ? `${clip(line, 88)}…` : line;
};

/** Everything between `from` and `to`: scheduled, due, posted, failed and cancelled. Live as jobs run. */
export const timeline = query({
  args: { from: v.number(), to: v.number() },
  handler: async (ctx, { from, to }): Promise<TimelineEntry[]> => {
    const user = await getCurrentUser(ctx);
    if (!user || !(to > from) || to - from > 400 * 86_400_000) return [];
    const rows = await ctx.db
      .query("publishes")
      .withIndex("by_user_at", (q) => q.eq("userId", user._id).gte("at", from).lte("at", to))
      .take(1000);
    const out: TimelineEntry[] = [];
    for (const r of rows) {
      const base = { _id: r._id, platform: r.platform, status: r.status, mode: r.mode ?? "auto", at: r.at ?? r.createdAt, url: r.url, error: r.error, note: r.note };
      if (r.kind === "manual" || !r.itemId || !r.draftId) {
        const text = r.text ?? "";
        const media = r.imageId ? await mediaRow(ctx, r.imageId) : null;
        const mediaType = r.imageId ? (isVideoType(media?.contentType) ? "video" : "image") : undefined;
        // A YouTube post resurrected from an article keeps its article as the source.
        const fromItem = r.itemId ? await ctx.db.get(r.itemId) : null;
        const fromGrave = fromItem ? await ctx.db.get(fromItem.graveId) : null;
        out.push({
          ...base,
          kind: "manual",
          imageUrl: r.imageId ? ((await mediaUrl(ctx, r.imageId)) ?? undefined) : undefined,
          mediaId: r.imageId,
          mediaRemoved: !!r.mediaRemovedAt,
          mediaType,
          text,
          youtube: r.youtube,
          tiktok: r.tiktok,
          post: text,
          itemTitle: r.youtube?.title || firstLine(text) || (mediaType === "video" ? "Video post" : "Image post"),
          itemId: fromItem && fromItem.userId === user._id ? fromItem._id : undefined,
          link: fromItem && fromItem.userId === user._id ? (fromItem.link ?? fromGrave?.siteUrl) : undefined,
          source: fromItem && fromItem.userId === user._id ? (fromGrave?.customTitle ?? fromGrave?.title ?? "") : "",
        });
        continue;
      }
      const [item, draft] = await Promise.all([ctx.db.get(r.itemId), ctx.db.get(r.draftId)]);
      if (!item || !draft) continue;
      const grave = await ctx.db.get(item.graveId);
      const link = item.link ?? grave?.siteUrl;
      out.push({
        ...base,
        kind: "article",
        text: r.text ?? draft.text,
        post: finalPost(r.platform, r.text ?? draft.text, draft.hashtags, link),
        itemId: item._id,
        itemTitle: item.title,
        link,
        source: grave?.customTitle ?? grave?.title ?? "",
      });
    }
    return out;
  },
});

/** Reminders whose time has come (nav badge and browser notification). */
export const dueReminders = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const rows = await ctx.db
      .query("publishes")
      .withIndex("by_user_status", (q) => q.eq("userId", user._id).eq("status", "due"))
      .take(50);
    const out: { _id: Id<"publishes">; platform: SocialPlatform; at: number; itemTitle: string }[] = [];
    for (const r of rows) {
      const item = r.itemId ? await ctx.db.get(r.itemId) : null;
      out.push({ _id: r._id, platform: r.platform, at: r.at ?? r.createdAt, itemTitle: item?.title ?? (firstLine(r.text ?? "") || "Image post") });
    }
    return out;
  },
});

// ---------- internal: the scheduled job ----------

/** Claims a scheduled row for its job, once: reminders become due, auto posts become posting. */
export const claimScheduled = internalMutation({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }) => {
    const p = await ctx.db.get(publishId);
    if (!p || p.status !== "scheduled") return null;
    // Last line of defence: if the same post went out meanwhile (by any path), do not send it again.
    const dup = p.contentKey ? await blockingDuplicate(ctx, p.userId, p.contentKey, publishId) : null;
    if (dup && (dup.status === "posted" || dup.status === "posting")) {
      await ctx.db.patch(publishId, { status: "canceled", jobId: undefined, finishedAt: Date.now(), note: "duplicate", error: "Not sent: the same post already went out." });
      await releaseLater(ctx, p.imageId);
      return null;
    }
    if (p.mode === "reminder") {
      await ctx.db.patch(publishId, { status: "due", jobId: undefined });
      return null;
    }
    await ctx.db.patch(publishId, { status: "posting", jobId: undefined, postingSince: Date.now() });
    return p;
  },
});

// ---------- Witching Hour composer: your own image + caption, to the accounts you pick ----------

export { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, VIDEO_TYPES };
export const MAX_UPLOADS_PER_DAY = 50;

/** Step 1 of an upload without Cloudinary keys (local dev): a short-lived URL the browser posts the file to. With keys the browser uploads to Cloudinary (mediaNode.uploadTicket). */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    // Production APP_URL without Cloudinary would park binaries in Convex forever — refuse that path.
    if (cloudinaryExpected() && !anyStore()) {
      fail("NOT_CONFIGURED", "No media store (Cloudinary or ImageKit) is configured. Post media cannot be uploaded via Convex storage on this deployment.");
    }
    await underDailyUploads(ctx, user._id);
    return await ctx.storage.generateUploadUrl();
  },
});

/** Step 2: check the file really is a JPEG or PNG under 8 MB (or, for YouTube, an MP4/MOV/WebM video under 100 MB), and record who owns it. */
export const registerUpload = mutation({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    const user = await requireUser(ctx);
    const meta = await ctx.db.system.get(storageId);
    if (!meta) fail("NOT_FOUND", "The upload did not arrive. Try again.");
    const type = (meta.contentType ?? "").toLowerCase();
    const okImage = (IMAGE_TYPES as readonly string[]).includes(type) && meta.size <= MAX_IMAGE_BYTES;
    const okVideo = isVideoType(type) && meta.size <= MAX_VIDEO_BYTES;
    if (!okImage && !okVideo) {
      await ctx.storage.delete(storageId);
      fail("INVALID_INPUT", isVideoType(type) ? "Videos can be up to 100 MB (MP4, MOV or WebM)." : "Use a JPG or PNG image up to 8 MB, or an MP4, MOV or WebM video up to 100 MB.");
    }
    if (await ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique()) fail("DUPLICATE", "Already uploaded.");
    const same = await reuseInsteadOf(ctx, user._id, storageId, meta.sha256);
    if (same) return { mediaId: same._id, url: await mediaUrl(ctx, same._id), contentType: same.contentType };
    const id = await ctx.db.insert("uploads", { userId: user._id, storageId, contentType: type, size: meta.size, createdAt: Date.now(), contentHash: meta.sha256 });
    await afterUpload(ctx, id, type);
    return { mediaId: id, url: await ctx.storage.getUrl(storageId), contentType: type };
  },
});

export const ownedUpload = internalQuery({
  args: { userId: v.id("users"), id: v.string() },
  handler: async (ctx, { userId, id }) => await ownedMedia(ctx, userId, id),
});

/**
 * Post now (`at` omitted) or schedule one post per chosen account. Connected accounts post on their own;
 * the others become reminders. Instagram needs a JPEG or a video (WebM is converted to MP4). TikTok needs a video (or an image, shared from a reminder).
 */
export const composePost = mutation({
  args: {
    caption: v.string(),
    platforms: v.array(socialPlatform),
    storageId: v.optional(mediaId), // the media id from the upload (named storageId for older callers)
    at: v.optional(v.number()),
    youtube: v.optional(youtubeOptions),
    tiktok: v.optional(tiktokVideoOptions),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    return await composeFor(ctx, user, args);
  },
});

/**
 * One post (caption and/or image) to one or more accounts, now or at `at`. Shared by the app's composer and the MCP
 * write tools, so an AI assistant's post goes through exactly the same checks: length, image rules, the scheduled cap,
 * the hourly cap and "one post, once". `via` records who created it ("mcp:<key prefix>").
 */
export async function composeFor(
  ctx: MutationCtx,
  user: Doc<"users">,
  {
    caption,
    platforms,
    storageId,
    at,
    youtube,
    tiktok,
  }: { caption: string; platforms: SocialPlatform[]; storageId?: MediaId; at?: number; youtube?: YouTubeOptions; tiktok?: TikTokVideoOptions },
  via?: string,
  // MCP posting: join an existing post (update_post adding a platform), carry the idempotency key, and say which
  // Necro article the post is about. The app's composer passes none of these.
  extra: { groupId?: string; idemKey?: string; itemId?: Id<"items">; draftId?: Id<"drafts"> } = {},
) {
  {
    const text = caption.trim();
    const chosen = [...new Set(platforms)];
    if (!chosen.length) fail("INVALID_INPUT", "Pick at least one account.");
    if (!text && !storageId) fail("INVALID_INPUT", "Add an image or a caption.");
    let upload: Doc<"uploads"> | null = null;
    if (storageId) {
      upload = await ownedMedia(ctx, user._id, storageId);
      if (!upload) fail("NOT_FOUND", "That image or video could not be found. Upload it again.");
    }
    const video = isVideoType(upload?.contentType);
    const now = Date.now();
    if (at !== undefined) checkTime(at, now);
    for (const p of chosen) {
      if (postLength(p, text) > POST_LIMITS[p]) fail("INVALID_INPUT", `The caption is too long for ${NAMES[p]} (${POST_LIMITS[p]} characters).`);
      if (p === "youtube") {
        if (!video) fail("INVALID_INPUT", "YouTube needs a video. Upload an MP4, MOV or WebM file.");
        if (/[<>]/.test(text)) fail("INVALID_INPUT", "YouTube descriptions cannot contain < or >.");
        const bad = youtubeOptionsError(youtube);
        if (bad) fail("INVALID_INPUT", bad);
      } else if (p === "tiktok" && video) {
        // Without the creator's choices a TikTok video is a reminder; choices that are given must be complete.
        const bad = tiktok ? tiktokOptionsError(tiktok) : null;
        if (bad) fail("INVALID_INPUT", bad);
      } else if (video) {
        const bad = videoPlatformError(p, upload?.contentType, NAMES[p]);
        if (bad) fail("INVALID_INPUT", bad);
      }
      if (p === "instagram" && !upload) fail("INVALID_INPUT", "Instagram needs a JPEG image or an MP4, MOV or WebM video.");
      if (p === "tiktok" && !upload) fail("INVALID_INPUT", "TikTok needs a video (or an image, shared from a reminder).");
    }
    // TikTok choices are kept only for a TikTok video, exactly as the creator made them.
    const tk = chosen.includes("tiktok") && video && tiktok ? { ...tiktok } : undefined;
    const ytTags = youtube?.tags ? cleanYouTubeTags(youtube.tags) : [];
    const yt = chosen.includes("youtube") && youtube
      ? { title: youtube.title.trim(), privacy: youtube.privacy, madeForKids: youtube.madeForKids, ...(youtube.short ? { short: true } : {}), ...(ytTags.length ? { tags: ytTags } : {}) }
      : undefined;
    const pending = await ctx.db
      .query("publishes")
      .withIndex("by_user_status", (q) => q.eq("userId", user._id).eq("status", "scheduled"))
      .take(MAX_PENDING_SCHEDULED);
    if (pending.length + chosen.length > MAX_PENDING_SCHEDULED) fail("LIMIT", `You can have up to ${MAX_PENDING_SCHEDULED} scheduled posts.`);
    await checkHourlyCap(ctx, user._id, chosen.length);
    // One post, once per account: the same caption and image cannot go to the same platform twice
    // (checked for every platform first, so nothing is created when one of them is a duplicate).
    // The image is identified by its content (SHA-256) when known, so a re-upload of the same picture still matches.
    const keys = new Map(chosen.map((p) => [p, manualKey(p, text, upload?.contentHash ?? upload?._id)] as const));
    for (const p of chosen) await refuseDuplicate(ctx, user._id, keys.get(p)!, p);
    // Warnings, not blocks: the user sees why and decides.
    // The same video already on that account with another caption (an AI may write a new caption each time).
    const warnings = new Map<SocialPlatform, string>();
    for (const p of chosen) {
      const w: string[] = [];
      if (video && upload) {
        const same = await blockingSameVideo(ctx, user._id, p, upload.contentHash ?? upload._id);
        if (same) w.push(sameVideoMessage(PLATFORM_NAMES[p], same, fmtWhen));
      }
      if (p === "tiktok" && tk) {
        const audience = tiktokAudienceError(tk.privacyLevel);
        if (audience) w.push(audience);
      }
      if (p === "youtube" && yt && yt.privacy !== "private" && !youtubeAudited()) w.push(YOUTUBE_PRIVATE_UNTIL_AUDIT);
      if (w.length) warnings.set(p, w.join(" "));
    }

    const modes = new Map<SocialPlatform, "auto" | "reminder">();
    for (const platform of chosen) {
      let mode = modeFor(platform, await byUserPlatform(ctx, user._id, platform), platform === "tiktok" && !!tk);
      // Instagram publishes a JPEG on its own, or a video as a Reel. WebM is converted to MP4 at send time. A PNG is a reminder you share from your phone.
      if (platform === "instagram" && mode === "auto" && !instagramCanAuto(upload?.contentType)) mode = "reminder";
      modes.set(platform, mode);
      // A post that goes out on its own must pass the quality checks; a reminder is reviewed by the person sharing it.
      if (mode === "auto") {
        const critical = checkPost({
          platform,
          text,
          hashtags: [],
          youtube: platform === "youtube" ? yt : undefined,
          media: upload ? { kind: video ? "video" : "image", contentType: upload.contentType, size: upload.size, facts: factsOf(upload) } : undefined,
        }).issues.find((i) => i.severity === "critical");
        if (critical) fail("INVALID_INPUT", `Quality check for ${NAMES[platform]}: ${critical.message} ${critical.fix}`);
      }
    }

    const results: { platform: SocialPlatform; mode: "auto" | "reminder"; publishId: Id<"publishes">; warning?: string }[] = [];
    let groupId = extra.groupId;
    for (const platform of chosen) {
      const mode = modes.get(platform)!;
      const when = at ?? now;
      const publishId = await ctx.db.insert("publishes", {
        userId: user._id,
        kind: "manual",
        platform,
        status: "scheduled",
        createdAt: now,
        at: when,
        mode,
        text,
        imageId: upload?._id,
        ...(platform === "youtube" && yt ? { youtube: yt } : {}),
        ...(platform === "tiktok" && tk ? { tiktok: tk } : {}),
        contentKey: keys.get(platform),
        ...(via ? { via } : {}),
        ...(extra.idemKey ? { idemKey: extra.idemKey } : {}),
        ...(extra.itemId ? { itemId: extra.itemId } : {}),
        ...(extra.draftId ? { draftId: extra.draftId } : {}),
        ...(warnings.get(platform) ? { note: `Warning: ${warnings.get(platform)}` } : {}),
      });
      groupId ??= publishId; // the rows of one call share the first row's id: the post's id in the MCP tools
      const jobId = at === undefined
        ? await ctx.scheduler.runAfter(0, internal.socialNode.runScheduled, { publishId })
        : await ctx.scheduler.runAt(at, internal.socialNode.runScheduled, { publishId });
      await ctx.db.patch(publishId, { jobId, groupId });
      results.push({ platform, mode, publishId, ...(warnings.get(platform) ? { warning: warnings.get(platform) } : {}) });
    }
    return results;
  }
}

// ---------- posts as a whole (MCP posting): the rows of one compose call, addressed by their shared groupId ----------

/**
 * All rows of one post. `postId` is the group id (the first row's id); a per-platform row id also works, and so does
 * the id of a row created before groups existed (it is its own post).
 */
export async function groupRows(ctx: { db: import("./_generated/server").QueryCtx["db"] }, userId: Id<"users">, postId: string): Promise<Doc<"publishes">[]> {
  const rows = await ctx.db.query("publishes").withIndex("by_user_group", (q) => q.eq("userId", userId).eq("groupId", postId)).take(20);
  if (rows.length) return rows;
  const id = ctx.db.normalizeId("publishes", postId);
  const one = id ? await ctx.db.get(id) : null;
  if (!one || one.userId !== userId) fail("NOT_FOUND", "No post with that id. Get ids from list_posts or create_post.");
  if (one.groupId && one.groupId !== postId) return await groupRows(ctx, userId, one.groupId);
  return [one];
}

const statusesOf = (rows: Doc<"publishes">[]) => rows.map((r) => r.status);

/**
 * Edit a post that has not gone out. Own-image posts (composer, MCP) are rebuilt through composeFor, so the new text,
 * image, accounts and time pass exactly the same checks as a new post; the old rows never went out and are removed,
 * and the post keeps its id. Posts scheduled from an article draft can only be moved in time here.
 */
export async function editScheduledFor(
  ctx: MutationCtx,
  user: Doc<"users">,
  rows: Doc<"publishes">[],
  changes: { text?: string; storageId?: MediaId; platforms?: SocialPlatform[]; at?: number; youtube?: YouTubeOptions; tiktok?: TikTokVideoOptions },
  via?: string,
) {
  const blocked = editableError(statusesOf(rows), "edit");
  if (blocked) fail("INVALID_INPUT", blocked);
  const live = rows.filter((r) => r.status !== "canceled");
  const first = live[0];
  const groupId = first.groupId ?? first._id;

  if (live.some((r) => r.kind !== "manual")) {
    // Article posts (Resurrect → Schedule): the caption and the time can change; the article, link card and account stay.
    if (changes.storageId !== undefined || changes.platforms !== undefined || changes.youtube !== undefined || changes.tiktok !== undefined) {
      fail("INVALID_INPUT", "This post was scheduled from an article. Only its caption and time can be changed.");
    }
    if (changes.at === undefined && changes.text === undefined) fail("INVALID_INPUT", "Nothing to change.");
    if (changes.at !== undefined) checkTime(changes.at, Date.now());
    const text = changes.text?.trim();
    for (const r of live) {
      if (text !== undefined) {
        const draft = r.draftId ? await ctx.db.get(r.draftId) : null;
        const item = r.itemId ? await ctx.db.get(r.itemId) : null;
        const grave = item ? await ctx.db.get(item.graveId) : null;
        const post = finalPost(r.platform, text, draft?.hashtags ?? [], item?.link ?? grave?.siteUrl);
        if (!post.trim()) fail("INVALID_INPUT", "The post is empty.");
        if (postLength(r.platform, post) > POST_LIMITS[r.platform]) fail("INVALID_INPUT", `Too long for ${NAMES[r.platform]}. Trim it to save.`);
      }
      const patch: Partial<Doc<"publishes">> = { error: undefined };
      if (text !== undefined) patch.text = text;
      if (changes.at !== undefined) {
        if (r.jobId) await ctx.scheduler.cancel(r.jobId);
        patch.jobId = await ctx.scheduler.runAt(changes.at, internal.socialNode.runScheduled, { publishId: r._id });
        patch.at = changes.at;
      }
      await ctx.db.patch(r._id, patch);
    }
    return;
  }

  const next = {
    caption: changes.text ?? first.text ?? "",
    storageId: changes.storageId ?? first.imageId,
    platforms: changes.platforms ?? live.map((r) => r.platform),
    at: changes.at ?? first.at ?? Date.now(),
    youtube: changes.youtube ?? live.find((r) => r.youtube)?.youtube,
    tiktok: changes.tiktok ?? live.find((r) => r.tiktok)?.tiktok,
  };
  // TikTok consent covers the exact video and caption: changing either needs the creator's choices and yes again.
  if (live.some((r) => r.platform === "tiktok" && r.tiktok) && (changes.text !== undefined || changes.storageId !== undefined) && !changes.tiktok) {
    fail("INVALID_INPUT", "Changing a TikTok post's caption or video needs TikTok's choices and the creator's consent again.");
  }
  for (const r of live) {
    if (r.jobId) await ctx.scheduler.cancel(r.jobId);
    await ctx.db.delete(r._id); // never went out (all scheduled); if composeFor refuses, this whole edit rolls back
  }
  await composeFor(ctx, user, next, via ?? first.via, { groupId, idemKey: first.idemKey, itemId: first.itemId, draftId: first.draftId });
}

/** Witching Hour → "Publish now" on a scheduled post: every account of it goes out right away. */
export const publishNow = mutation({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }) => {
    const user = await requireUser(ctx);
    const p = await ownedPublish(ctx, user._id, publishId);
    await publishNowFor(ctx, await groupRows(ctx, user._id, p.groupId ?? p._id));
  },
});

/**
 * Witching Hour → "Retry" on a failed post: a new row for the same content, sent now. The failed row stays in the
 * history. Same caps and "one post, once" as a new post, so a retry can never send something that already went out.
 */
export const retryFailed = mutation({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }) => {
    const user = await requireUser(ctx);
    const p = await ownedPublish(ctx, user._id, publishId);
    return await retryFor(ctx, user, p);
  },
});

export async function retryFor(ctx: MutationCtx, user: Doc<"users">, p: Doc<"publishes">, via?: string): Promise<Id<"publishes">> {
  if (p.status !== "failed") fail("INVALID_INPUT", "Only failed posts can be retried.");
  // A hand retry creates a new row. Stop the automatic one so the two cannot both send.
  const disarm = () => ctx.db.patch(p._id, { attempts: AUTO_RETRY_MAX, note: "Retried by hand." });
  if (p.kind === "manual" || !p.draftId) {
    const res = await composeFor(ctx, user, { caption: p.text ?? "", platforms: [p.platform], storageId: p.imageId, youtube: p.youtube, tiktok: p.tiktok }, via ?? p.via, { itemId: p.itemId, draftId: p.draftId });
    await disarm();
    return res[0].publishId;
  }
  await checkHourlyCap(ctx, user._id, 1);
  if (p.contentKey) await refuseDuplicate(ctx, user._id, p.contentKey, p.platform);
  const now = Date.now();
  const mode = modeFor(p.platform, await byUserPlatform(ctx, user._id, p.platform));
  const id = await ctx.db.insert("publishes", {
    userId: user._id, itemId: p.itemId, draftId: p.draftId, platform: p.platform, kind: "article", status: "scheduled",
    createdAt: now, at: now, mode, text: p.text, contentKey: p.contentKey, ...(via ? { via } : {}),
  });
  const jobId = await ctx.scheduler.runAfter(0, internal.socialNode.runScheduled, { publishId: id });
  await ctx.db.patch(id, { jobId, groupId: id });
  await disarm();
  return id;
}

/** Send a scheduled post now: each row's job is moved to "right away"; the scheduler then posts it or makes it due. */
export async function publishNowFor(ctx: MutationCtx, rows: Doc<"publishes">[]) {
  const live = rows.filter((r) => r.status !== "canceled");
  if (!live.length) fail("INVALID_INPUT", "This post was cancelled.");
  const notScheduled = live.find((r) => r.status !== "scheduled");
  if (notScheduled) fail("INVALID_INPUT", `This post is already ${notScheduled.status}. Only scheduled posts can be sent now.`);
  const now = Date.now();
  for (const r of live) {
    if (r.jobId) await ctx.scheduler.cancel(r.jobId);
    const jobId = await ctx.scheduler.runAfter(0, internal.socialNode.runScheduled, { publishId: r._id });
    await ctx.db.patch(r._id, { at: now, jobId, error: undefined });
  }
}

/** Cancel every account of a post that has not gone out yet. */
export async function cancelGroupFor(ctx: MutationCtx, userId: Id<"users">, rows: Doc<"publishes">[]) {
  const blocked = editableError(statusesOf(rows), "cancel");
  if (blocked) fail("INVALID_INPUT", blocked);
  for (const r of rows) if (r.status === "scheduled" || r.status === "due") await cancelFor(ctx, userId, r._id);
}

export const voiceOf = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const p = await ctx.db.query("voice").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    return p ? { tone: p.tone, audience: p.audience, wordsToUse: p.wordsToUse, wordsToAvoid: p.wordsToAvoid, samplePosts: p.samplePosts } : null;
  },
});

// ---------- reliability: stuck posts, and what each article has on each platform ----------

/**
 * A post whose job died mid-way (deploy or crash) would show "Posting…" forever. After 15 minutes it is marked
 * failed with an honest message. It is never retried automatically: the platform may already have it.
 */
export const sweepStuck = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - STUCK_POSTING_MS;
    const stuck = await ctx.db.query("publishes").withIndex("by_status_since", (q) => q.eq("status", "posting").lt("postingSince", cutoff)).take(200);
    for (const p of stuck) {
      await ctx.db.patch(p._id, {
        status: "failed",
        finishedAt: Date.now(),
        error: `We could not confirm this post. Check your ${PLATFORM_NAMES[p.platform]} account before posting it again.`,
      });
    }
    return stuck.length;
  },
});

export type PostState = { platform: SocialPlatform; posted?: { at: number; url?: string }; pending?: { at: number; status: "scheduled" | "due" | "posting" } };

/** Live, per platform: has this article already gone out, or is it waiting? Resurrect locks its buttons on this. */
export const postStateForItem = query({
  args: { itemId: v.id("items") },
  handler: async (ctx, { itemId }): Promise<PostState[]> => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const item = await ctx.db.get(itemId);
    if (!item || item.userId !== user._id) return [];
    const out: PostState[] = [];
    for (const platform of ARTICLE_PLATFORMS) {
      const rows = await ctx.db
        .query("publishes")
        .withIndex("by_user_key", (q) => q.eq("userId", user._id).eq("contentKey", articleKey(itemId, platform)))
        .take(50);
      const posted = rows.filter((r) => r.status === "posted").sort((a, b) => (b.at ?? b.createdAt) - (a.at ?? a.createdAt))[0];
      const pending = rows.find((r) => r.status === "scheduled" || r.status === "due" || r.status === "posting");
      out.push({
        platform,
        posted: posted ? { at: posted.at ?? posted.createdAt, url: posted.url } : undefined,
        pending: pending ? { at: pending.at ?? pending.createdAt, status: pending.status as "scheduled" | "due" | "posting" } : undefined,
      });
    }
    // YouTube from an article: a video post linked to this article (composeFor with itemId).
    const yt = await ctx.db.query("publishes").withIndex("by_item", (q) => q.eq("itemId", itemId).eq("platform", "youtube")).take(50);
    const mine = yt.filter((r) => r.userId === user._id);
    const ytPosted = mine.filter((r) => r.status === "posted").sort((a, b) => (b.at ?? b.createdAt) - (a.at ?? a.createdAt))[0];
    const ytPending = mine.find((r) => r.status === "scheduled" || r.status === "due" || r.status === "posting");
    out.push({
      platform: "youtube",
      posted: ytPosted ? { at: ytPosted.at ?? ytPosted.createdAt, url: ytPosted.url } : undefined,
      pending: ytPending ? { at: ytPending.at ?? ytPending.createdAt, status: ytPending.status as "scheduled" | "due" | "posting" } : undefined,
    });
    return out;
  },
});
