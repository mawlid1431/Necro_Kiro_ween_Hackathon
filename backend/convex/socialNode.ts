"use node";

// Connectors: OAuth with each platform and "Post now". Runs on Node for crypto and the SSRF-safe fetch.
// Every action resolves the caller from their Clerk session (users.currentId), never from an argument.

import { createHash, createHmac } from "node:crypto";
import { v } from "convex/values";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { connectPlatform, socialPlatform } from "./schema";
import { factsOf, mediaBlob } from "./media";
import { mp4RenditionUrl } from "../lib/media/store";
import { inspectMp4, type MediaFacts } from "../lib/media/mp4";
import { checkPost } from "../lib/quality/check";
import { fail } from "./lib/auth";
import { randomToken, seal, unseal } from "../lib/social/crypto";
import { signedImageUrl } from "../lib/social/imageSig";
import { parseLinkCard } from "../lib/social/og";
import {
  draftFor,
  finalPost,
  isArticlePlatform,
  isAutoRetryable,
  isVideoType,
  needsMp4,
  POST_LIMITS,
  postLength,
  type ConnectPlatform,
  type SocialPlatform,
  type TikTokVideoOptions,
  type YouTubeOptions,
} from "../lib/social/post";
import {
  authorizeUrl,
  credsFor,
  exchangeCode,
  fetchProfile,
  linkedInAnalyticsCreds,
  LINKEDIN_ANALYTICS_ONLY_SCOPES,
  completeInstagramContainer,
  publishInstagram,
  publishInstagramVideo,
  publishLinkedIn,
  publishLinkedInImagePost,
  publishLinkedInVideoPost,
  publishTikTok,
  publishTikTokVideo,
  publishX,
  publishYouTube,
  refreshTokens,
  SocialError,
  tiktokCreatorInfo,
  tiktokPublishStatus,
  USES_PKCE,
  type Creds,
  type PlatformStatus,
  type LinkedInArticle,
  type TikTokCreator,
  type ImageBytes,
  type TikTokOptions,
  type Tokens,
  type VideoFile,
} from "../lib/social/providers";
import { safeFetch } from "../lib/security/ssrf";
import { CONFIRM_MAX_MS } from "./social";

const NAMES: Record<ConnectPlatform, string> = { linkedin: "LinkedIn", x: "X", instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube" };

function appUrl(): string {
  const u = process.env.APP_URL?.replace(/\/$/, "");
  if (!u) throw new Error("APP_URL is not set");
  return u;
}

const redirectUri = (p: ConnectPlatform) => `${appUrl()}/connectors/callback/${p}`;

function requireCreds(p: ConnectPlatform): Creds {
  const c = credsFor(p);
  if (!c) fail("FORBIDDEN", `${NAMES[p]} is not set up on this Necro server yet.`);
  return c;
}

/** Step 1: where to send the browser. The state and PKCE verifier are stored for the callback. */
export const begin = action({
  args: { platform: connectPlatform, purpose: v.optional(v.literal("analytics")) },
  handler: async (ctx, { platform, purpose }): Promise<{ url: string }> => {
    const userId = await ctx.runQuery(internal.users.currentId, {});
    // LinkedIn analytics uses its own app (see linkedInAnalyticsCreds). Other platforms reconnect normally.
    if (purpose === "analytics" && platform === "linkedin") {
      const ac = linkedInAnalyticsCreds();
      if (!ac) fail("FORBIDDEN", "LinkedIn analytics is not set up on this Necro server yet.");
      const conn = await ctx.runQuery(internal.social.getConnection, { userId, platform });
      if (!conn) fail("FORBIDDEN", "Connect LinkedIn first, then allow analytics.");
      const state = randomToken(24);
      await ctx.runMutation(internal.social.saveState, { userId, platform, state, purpose });
      return { url: authorizeUrl(platform, { clientId: ac.clientId, redirectUri: redirectUri(platform), state, scope: LINKEDIN_ANALYTICS_ONLY_SCOPES }) };
    }
    const creds = requireCreds(platform);
    const state = randomToken(24);
    const verifier = USES_PKCE[platform] ? randomToken(48) : undefined;
    const codeChallenge = verifier ? createHash("sha256").update(verifier).digest("base64url") : undefined;
    await ctx.runMutation(internal.social.saveState, { userId, platform, state, verifier });
    return { url: authorizeUrl(platform, { clientId: creds.clientId, redirectUri: redirectUri(platform), state, codeChallenge }) };
  },
});

/** Step 2: the callback page hands over `code` and `state`; tokens are exchanged, sealed and stored. */
export const complete = action({
  args: { platform: connectPlatform, code: v.string(), state: v.string() },
  handler: async (ctx, { platform, code, state }): Promise<{ name: string }> => {
    const userId = await ctx.runQuery(internal.users.currentId, {});
    if (code.length > 2048 || state.length > 200) fail("INVALID_INPUT", "That sign-in link is not valid.");
    const saved = await ctx.runMutation(internal.social.takeState, { userId, platform, state });
    if (!saved) fail("FORBIDDEN", "This connection attempt expired or was already used. Start again from Connectors.");
    if (saved.purpose === "analytics" && platform === "linkedin") return await completeLinkedInAnalytics(ctx, userId, code);
    const creds = requireCreds(platform);
    try {
      const tokens = await exchangeCode(platform, creds, { code, redirectUri: redirectUri(platform), codeVerifier: saved.verifier });
      const profile = await fetchProfile(platform, tokens.accessToken, tokens.accountId);
      const connectionId = await ctx.runMutation(internal.social.saveConnection, {
        userId,
        platform,
        accountId: profile.accountId,
        username: profile.username,
        name: profile.name,
        avatarUrl: profile.avatarUrl,
        ...sealTokens(tokens),
      });
      // Connection success ≠ analytics success: queue a sync; UI shows needs_reconnect / errors separately.
      await ctx.scheduler.runAfter(0, internal.analyticsNode.syncConnection, { connectionId });
      return { name: profile.name || profile.username || NAMES[platform] };
    } catch (e) {
      if (e instanceof SocialError) fail("FORBIDDEN", `${NAMES[platform]} said: ${e.message}`);
      throw e;
    }
  },
});

/** Second LinkedIn sign-in: analytics app only. The token joins the existing posting connection. */
async function completeLinkedInAnalytics(ctx: ActionCtx, userId: Id<"users">, code: string): Promise<{ name: string }> {
  const ac = linkedInAnalyticsCreds();
  if (!ac) fail("FORBIDDEN", "LinkedIn analytics is not set up on this Necro server yet.");
  try {
    const tokens = await exchangeCode("linkedin", ac, { code, redirectUri: redirectUri("linkedin") });
    // The shared exchange falls back to posting scopes when LinkedIn omits `scope`; only trust real analytics scopes.
    const scope = /r_member_postAnalytics/.test(tokens.scope ?? "") ? tokens.scope : undefined;
    const connectionId = await ctx.runMutation(internal.social.saveAnalyticsTokens, {
      userId,
      platform: "linkedin",
      ...sealTokens({ ...tokens, scope }),
    });
    if (!connectionId) fail("FORBIDDEN", "Connect LinkedIn first, then allow analytics.");
    await ctx.scheduler.runAfter(0, internal.analyticsNode.syncConnection, { connectionId });
    return { name: "LinkedIn analytics" };
  } catch (e) {
    if (e instanceof SocialError) fail("FORBIDDEN", `LinkedIn said: ${e.message}`);
    throw e;
  }
}

function sealTokens(t: Tokens) {
  return {
    accessToken: seal(t.accessToken),
    refreshToken: t.refreshToken ? seal(t.refreshToken) : undefined,
    expiresAt: t.expiresAt,
    refreshExpiresAt: t.refreshExpiresAt,
    scope: t.scope,
  };
}

/** A working access token: refreshed first when it expires within 5 minutes and the platform allows it. */
async function freshToken(ctx: ActionCtx, c: Doc<"connections">): Promise<string> {
  const p = c.platform;
  const soon = Date.now() + 5 * 60 * 1000;
  if (!c.expiresAt || c.expiresAt > soon) return unseal(c.accessToken);
  const tokens: Tokens = { accessToken: unseal(c.accessToken), refreshToken: c.refreshToken ? unseal(c.refreshToken) : undefined };
  const next = c.expiresAt > Date.now() || tokens.refreshToken ? await refreshTokens(p, requireCreds(p), tokens).catch(() => null) : null;
  if (!next) {
    await ctx.runMutation(internal.social.markExpired, { connectionId: c._id });
    fail("FORBIDDEN", `Your ${NAMES[p]} connection has expired. Reconnect it in Connectors.`);
  }
  await ctx.runMutation(internal.social.updateTokens, { connectionId: c._id, ...sealTokens(next) });
  return next.accessToken;
}

/** The card LinkedIn will show: title, description and picture read from the article, like the preview. */
async function linkedInArticle(link: string, fallbackTitle: string): Promise<LinkedInArticle> {
  const article: LinkedInArticle = { url: link, title: fallbackTitle };
  try {
    const page = await safeFetch(link, { userAgent: "LinkedInBot/1.0", accept: "text/html,application/xhtml+xml", maxBytes: 2 * 1024 * 1024, timeoutMs: 8000 });
    const card = parseLinkCard(page.body, page.url);
    article.title = card.title || fallbackTitle;
    article.description = card.description;
    if (card.image) {
      const img = await safeFetch(card.image, { raw: true, accept: "image/jpeg,image/png,image/gif", maxBytes: 8 * 1024 * 1024, timeoutMs: 8000 });
      const type = img.contentType.split(";")[0].trim().toLowerCase();
      if (img.bytes && ["image/jpeg", "image/png", "image/gif"].includes(type)) article.image = { bytes: img.bytes, type };
    }
  } catch {
    // An unreachable article still gets a card with its title.
  }
  return article;
}

const tiktokOptions = v.object({ privacyLevel: v.string(), allowComments: v.boolean(), yourBrand: v.boolean(), brandedContent: v.boolean() });

/** "Post now": the exact text the preview shows, through the platform's official API. Status is live in `publishes`. */
export const publish = action({
  args: { draftId: v.id("drafts"), platform: socialPlatform, text: v.string(), tiktok: v.optional(tiktokOptions) },
  handler: async (ctx, { draftId, platform, text, tiktok }): Promise<{ url?: string; note?: string }> => {
    const userId = await ctx.runQuery(internal.users.currentId, {});
    const { draft, item, source } = await ctx.runQuery(internal.social.draftForPublish, { userId, draftId });
    if (!isArticlePlatform(platform)) fail("INVALID_INPUT", "YouTube posts need a video: use New post in Witching Hour.");
    if (draft.platform !== draftFor(platform)) fail("INVALID_INPUT", "That draft is for another platform.");
    const post = finalPost(platform, text, draft.hashtags, item.link);
    if (!post.trim()) fail("INVALID_INPUT", "The post is empty.");
    if (postLength(platform, post) > POST_LIMITS[platform]) fail("INVALID_INPUT", `Too long for ${NAMES[platform]}. Trim it to post.`);
    if (platform === "tiktok") {
      if (!tiktok?.privacyLevel) fail("INVALID_INPUT", "Choose who can see the TikTok post.");
      if (tiktok.brandedContent && tiktok.privacyLevel === "SELF_ONLY") fail("INVALID_INPUT", "Branded content cannot be private on TikTok.");
    }

    const conn = await ctx.runQuery(internal.social.getConnection, { userId, platform });
    if (!conn) fail("FORBIDDEN", `Connect ${NAMES[platform]} first, in Connectors.`);

    const publishId: Id<"publishes"> = await ctx.runMutation(internal.social.startPublish, { userId, itemId: item._id, draftId, platform });
    const r = await sendAndRecord(ctx, { publishId, platform, post, conn, tiktok, attach: { kind: "article", item, source } });
    if (!r.ok) fail("FORBIDDEN", r.error);
    return { url: r.url, note: r.note };
  },
});

type PostItem = { title: string; link?: string };

/** What goes with the text: the article (link card / generated image), or your own uploaded image. */
type Attachment =
  | { kind: "article"; item: PostItem; source: string }
  | { kind: "manual"; image?: ImageBytes & { url: string }; video?: VideoFile; youtube?: YouTubeOptions; tiktok?: TikTokVideoOptions };

/** Sends one post through the platform API and records the result on its `publishes` row (Post now and scheduled). */
async function sendAndRecord(
  ctx: ActionCtx,
  a: { publishId: Id<"publishes">; platform: SocialPlatform; post: string; conn: Doc<"connections">; attach: Attachment; tiktok?: TikTokOptions },
): Promise<{ ok: true; url?: string; note?: string } | { ok: false; error: string }> {
  const { publishId, platform, post, conn, attach } = a;
  try {
    const token = await freshToken(ctx, conn);
    let out;
    if (attach.kind === "manual") {
      const img = attach.image;
      if (platform === "linkedin" && attach.video) {
        out = await publishLinkedInVideoPost(token, conn.accountId, post, attach.video, post.split("\n")[0] ?? "");
      } else if (platform === "linkedin") {
        out = img
          ? await publishLinkedInImagePost(token, conn.accountId, post, img, post.split("\n")[0] ?? "")
          : await publishLinkedIn(token, conn.accountId, post);
      } else if (platform === "x") {
        out = await publishX(token, conn.username, post, img);
      } else if (platform === "instagram") {
        if (attach.video) out = await publishInstagramVideo(token, conn.accountId, post, attach.video);
        else {
          if (!img) throw new SocialError("INVALID_INPUT", "Instagram needs a JPEG image or an MP4, MOV or WebM video.");
          out = await publishInstagram(token, conn.accountId, post, img.url);
        }
      } else if (platform === "youtube") {
        if (!attach.video) throw new SocialError("INVALID_INPUT", "YouTube needs a video.");
        if (!attach.youtube?.title.trim()) throw new SocialError("INVALID_INPUT", "YouTube needs a video title.");
        out = await publishYouTube(token, attach.video, { title: attach.youtube.title, description: post, privacy: attach.youtube.privacy, madeForKids: attach.youtube.madeForKids, short: attach.youtube.short, tags: attach.youtube.tags });
      } else {
        if (!attach.video || !attach.tiktok) throw new SocialError("INVALID_INPUT", "TikTok images are shared by you, from the reminder.");
        // TikTok's rules: check the creator's current settings before every post; the saved choice must still be allowed.
        const creator = await tiktokCreatorInfo(token);
        if (creator.privacyOptions.length && !creator.privacyOptions.includes(attach.tiktok.privacyLevel)) {
          throw new SocialError("INVALID_INPUT", "Your TikTok account no longer allows the audience chosen for this post. Edit the post and choose again.");
        }
        out = await publishTikTokVideo(token, attach.video, {
          caption: post,
          privacyLevel: attach.tiktok.privacyLevel,
          allowComments: attach.tiktok.allowComments && !creator.commentDisabled,
          allowDuet: attach.tiktok.allowDuet && !creator.duetDisabled,
          allowStitch: attach.tiktok.allowStitch && !creator.stitchDisabled,
          yourBrand: attach.tiktok.yourBrand,
          brandedContent: attach.tiktok.brandedContent,
          aiGenerated: attach.tiktok.aiGenerated,
        });
      }
    } else {
      const { item, source } = attach;
      const image = () => signedImageUrl(appUrl(), item.title, source || hostOf(item.link));
      if (platform === "youtube") {
        throw new SocialError("INVALID_INPUT", "YouTube posts need a video: use New post in Witching Hour.");
      } else if (platform === "linkedin") {
        out = await publishLinkedIn(token, conn.accountId, post, item.link ? await linkedInArticle(item.link, item.title) : undefined);
      } else if (platform === "x") {
        out = await publishX(token, conn.username, post);
      } else if (platform === "instagram") {
        out = await publishInstagram(token, conn.accountId, post, image());
      } else {
        if (!a.tiktok) throw new SocialError("INVALID_INPUT", "TikTok needs your privacy choice for each post.");
        out = await publishTikTok(token, item.title, post, image(), a.tiktok);
      }
    }
    if (out.pending) await ctx.runMutation(internal.social.awaitConfirm, { publishId, platformId: out.pending, note: out.note });
    else await ctx.runMutation(internal.social.finishPublish, { publishId, status: "posted", url: out.url, note: out.note });
    return { ok: true, url: out.url, note: out.note };
  } catch (e) {
    const message =
      e instanceof SocialError
        ? `${NAMES[platform]} said: ${e.message}`
        : e instanceof Error && "data" in e
          ? String((e as { data?: { message?: string } }).data?.message ?? e.message)
          : "Something went wrong while posting.";
    if (e instanceof SocialError && e.code === "AUTH_EXPIRED") await ctx.runMutation(internal.social.markExpired, { connectionId: conn._id });
    const retryable = e instanceof SocialError ? e.code === "PLATFORM" && isAutoRetryable(message) : isAutoRetryable(message);
    await ctx.runMutation(internal.social.finishPublish, { publishId, status: "failed", error: message.slice(0, 400), retryable });
    return { ok: false, error: message };
  }
}

/** Runs at a scheduled time (or right away for Post now from the composer): reminders turn due; auto posts go out. */
export const runScheduled = internalAction({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }) => {
    const row = await ctx.runMutation(internal.social.claimScheduled, { publishId });
    if (!row) return; // cancelled, moved, already run, or a reminder (now due)
    const failRow = (error: string, retryable = false) => ctx.runMutation(internal.social.finishPublish, { publishId, status: "failed", error, retryable });
    const conn = await ctx.runQuery(internal.social.getConnection, { userId: row.userId, platform: row.platform });
    if (!conn || !credsFor(row.platform)) return void (await failRow(`${NAMES[row.platform]} is not connected any more. Reconnect it and reschedule.`));

    if (row.kind === "manual" || !row.draftId) {
      let image: (ImageBytes & { url: string }) | undefined;
      let video: VideoFile | undefined;
      if (row.imageId) {
        const [blob, url, found] = await Promise.all([
          mediaBlob(ctx, row.imageId),
          ctx.runQuery(internal.media.urlOf, { id: row.imageId }),
          ctx.runQuery(internal.social.ownedUpload, { userId: row.userId, id: row.imageId }),
        ]);
        if (!blob || !url) return void (await failRow("The image or video for this post no longer exists."));
        let upload = found;
        let type = upload?.contentType || blob.type;
        // Post now can run before the upload's inspection finishes. Read the file first, then decide.
        if (isVideoType(type) && upload && !upload.inspectedAt) {
          await ctx.runAction(internal.media.inspect, { mediaId: upload._id });
          upload = await ctx.runQuery(internal.social.ownedUpload, { userId: row.userId, id: row.imageId });
        }
        let facts = factsOf(upload);
        let published = blob;
        let publicUrl: string | undefined = url.startsWith("https://") ? url : undefined; // what Instagram fetches
        try {
          if (needsMp4(row.platform, type)) {
            published = await mp4FromWebm(upload, blob);
            type = "video/mp4";
            publicUrl = upload?.cloud?.url ? (mp4RenditionUrl(upload.cloud.url) ?? undefined) : undefined;
            facts = await readFacts(published);
            if (!facts) return void (await failRow("Necro could not convert this WebM into a readable MP4, so it was not sent. Export an H.264 MP4 with AAC audio and retry."));
          } else if (row.platform === "instagram" && isVideoType(type) && !facts) {
            return void (await failRow("Necro could not read this video, so it was not sent to Instagram. Export it again as an H.264 MP4 with AAC audio and retry."));
          }
        } catch (e) {
          const message = e instanceof SocialError ? e.message : "Necro could not convert this WebM into an MP4.";
          const retryable = e instanceof SocialError ? e.code === "PLATFORM" && isAutoRetryable(message) : isAutoRetryable(message);
          return void (await failRow(message.slice(0, 400), retryable));
        }
        const critical = checkPost({
          platform: row.platform,
          text: row.text ?? "",
          hashtags: [],
          youtube: row.youtube,
          media: { kind: isVideoType(type) ? "video" : "image", contentType: type, size: published.size, facts },
          automatic: true,
        }).issues.find((i) => i.severity === "critical" && i.area === "media");
        if (critical) return void (await failRow(`Quality check before posting: ${critical.message} ${critical.fix}`));
        if (isVideoType(type)) video = { blob: published, type, url: publicUrl };
        else image = { bytes: new Uint8Array(await published.arrayBuffer()), type: type || "image/jpeg", url };
      }
      await sendAndRecord(ctx, { publishId, platform: row.platform, post: row.text ?? "", conn, attach: { kind: "manual", image, video, youtube: row.youtube, tiktok: row.tiktok } });
      return;
    }
    if (!isArticlePlatform(row.platform)) return void (await failRow("YouTube posts need a video."));
    const articlePlatform = row.platform;
    try {
      const { draft, item, source } = await ctx.runQuery(internal.social.draftForPublish, { userId: row.userId, draftId: row.draftId });
      const post = finalPost(articlePlatform, row.text ?? draft.text, draft.hashtags, item.link);
      if (postLength(row.platform, post) > POST_LIMITS[row.platform]) return void (await failRow(`Too long for ${NAMES[row.platform]}.`));
      await sendAndRecord(ctx, { publishId, platform: row.platform, post, conn, attach: { kind: "article", item, source } });
    } catch {
      await failRow("The article or draft for this post no longer exists.");
    }
  },
});

/**
 * A post the platform accepted but was still processing: asks the platform again. Posted (and its media released)
 * only when the platform confirms; failed (media kept for a retry) when it refuses or never confirms in CONFIRM_MAX_MS.
 * A check that cannot reach the platform counts as "still processing".
 */
export const confirmPublish = internalAction({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }) => {
    const row = await ctx.runQuery(internal.social.confirmRow, { publishId });
    if (!row?.confirm) return;
    const finish = (a: { status: "posted" | "failed"; error?: string; note?: string; url?: string }) => ctx.runMutation(internal.social.finishPublish, { publishId, ...a });
    let status: PlatformStatus = { state: "processing" };
    let liveUrl: string | undefined;
    try {
      const conn = await ctx.runQuery(internal.social.getConnection, { userId: row.userId, platform: row.platform });
      if (conn && row.platform === "tiktok") status = await tiktokPublishStatus(await freshToken(ctx, conn), row.confirm.platformId);
      else if (conn && row.platform === "instagram") {
        const done = await completeInstagramContainer(await freshToken(ctx, conn), conn.accountId, row.confirm.platformId);
        if (done.state === "done") {
          liveUrl = done.published.url;
          status = { state: "done", postId: done.published.postId };
        } else if (done.state === "failed") status = { state: "failed", reason: done.reason };
      }
    } catch (e) {
      if (e instanceof SocialError && e.code === "AUTH_EXPIRED") {
        const conn = await ctx.runQuery(internal.social.getConnection, { userId: row.userId, platform: row.platform });
        if (conn) await ctx.runMutation(internal.social.markExpired, { connectionId: conn._id });
        return void (await finish({ status: "failed", error: `${NAMES[row.platform]} said: the connection expired. Reconnect it, then retry.` }));
      }
      status = { state: "processing" };
    }
    if (status.state === "done") return void (await finish({ status: "posted", url: liveUrl, note: undefined }));
    if (status.state === "failed") {
      const hint = row.platform === "instagram" ? " Export an H.264 or HEVC MP4 or MOV, with AAC audio, 23–60 fps, 3 seconds to 15 minutes, and at most 1920 px wide." : "";
      return void (await finish({ status: "failed", error: `${NAMES[row.platform]} said: it could not post it (${status.reason}).${hint}`.slice(0, 400) }));
    }
    if (Date.now() - row.confirm.since >= CONFIRM_MAX_MS) {
      return void (await finish({ status: "failed", error: `${NAMES[row.platform]} did not confirm this post. Check your ${NAMES[row.platform]} account before posting it again.` }));
    }
    await ctx.runMutation(internal.social.confirmLater, { publishId });
  },
});

function hostOf(u?: string): string {
  try {
    return u ? new URL(u).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

/** What TikTok requires the post screen to show: the creator's name and their allowed privacy levels. */
export const tiktokCreator = action({
  args: {},
  handler: async (ctx): Promise<TikTokCreator | null> => {
    const userId = await ctx.runQuery(internal.users.currentId, {});
    const conn = await ctx.runQuery(internal.social.getConnection, { userId, platform: "tiktok" });
    if (!conn) return null;
    try {
      return await tiktokCreatorInfo(await freshToken(ctx, conn));
    } catch (e) {
      if (e instanceof SocialError) fail("FORBIDDEN", `TikTok said: ${e.message}`);
      throw e;
    }
  },
});

/** Daily: keep Instagram's 60-day tokens alive (they can only be refreshed while still valid). */
export const refreshInstagram = internalAction({
  args: {},
  handler: async (ctx) => {
    const creds = credsFor("instagram");
    if (!creds) return;
    const ids = await ctx.runQuery(internal.social.instagramDue, {});
    for (const connectionId of ids) {
      const c = await ctx.runQuery(internal.social.connectionById, { connectionId });
      if (!c) continue;
      const next = await refreshTokens("instagram", creds, { accessToken: unseal(c.accessToken) }).catch(() => null);
      if (next) await ctx.runMutation(internal.social.updateTokens, { connectionId, ...sealTokens(next) });
    }
  },
});

/** Reads an MP4 the same way the upload inspector does, from bytes already in memory. */
async function readFacts(blob: Blob): Promise<MediaFacts | undefined> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return inspectMp4({
    size: bytes.byteLength,
    read: async (start, length) => bytes.subarray(start, Math.min(start + length, bytes.byteLength)),
  });
}

/**
 * Instagram and LinkedIn do not accept WebM. Prefer a Cloudinary H.264 rendition of the same asset.
 * Otherwise ask the Next.js server (which has ffmpeg) to transcode the bytes.
 */
async function mp4FromWebm(upload: { cloud?: { url: string } } | null, blob: Blob): Promise<Blob> {
  const fromCloud = upload?.cloud?.url ? mp4RenditionUrl(upload.cloud.url) : null;
  if (fromCloud) {
    const res = await fetch(fromCloud, { signal: AbortSignal.timeout(8 * 60_000) });
    if (!res.ok) throw new SocialError("PLATFORM", `Could not convert the WebM to MP4 (HTTP ${res.status}).`);
    const out = await res.blob();
    if (out.size < 1024) throw new SocialError("INVALID_INPUT", "Necro could not convert this WebM into an MP4. Export an H.264 MP4 and retry.");
    return out;
  }
  const app = (process.env.APP_URL ?? "").replace(/\/$/, "");
  const secret = process.env.MCP_SERVER_SECRET;
  if (!app || !secret) {
    throw new SocialError("NOT_CONFIGURED", "This WebM needs converting to MP4 for Instagram and LinkedIn, and conversion is not set up. Upload an MP4 instead.");
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const exp = Date.now() + 10 * 60_000;
  const sig = createHmac("sha256", secret).update(`${exp}.${bytes.byteLength}`).digest("base64url");
  const res = await fetch(`${app}/api/media/transcode`, {
    method: "POST",
    headers: { "content-type": "video/webm", "x-necro-exp": String(exp), "x-necro-sig": sig },
    body: bytes,
    signal: AbortSignal.timeout(8 * 60_000),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new SocialError(res.status >= 500 ? "PLATFORM" : "INVALID_INPUT", body.message || `Could not convert the WebM to MP4 (HTTP ${res.status}).`);
  }
  return await res.blob();
}

/**
 * get_tiktok_creator_info (MCP): what TikTok requires before a post, for an AI assistant to show the user: the
 * account's name, the audiences it allows, which interactions are off, and the longest video it accepts.
 * Checks the key first (read-only keys may look: nothing changes).
 */
export const tiktokCreatorForKey = action({
  args: { secret: v.string(), userId: v.id("users"), keyId: v.union(v.id("apiKeys"), v.id("mcpGrants")) },
  handler: async (ctx, { secret, userId, keyId }): Promise<TikTokCreator & { connected: boolean }> => {
    await ctx.runQuery(api.mcpWrite.assertReadKey, { secret, userId, keyId });
    const conn = await ctx.runQuery(internal.social.getConnection, { userId, platform: "tiktok" });
    if (!conn || conn.status !== "active") {
      return { connected: false, privacyOptions: [], commentDisabled: false, duetDisabled: false, stitchDisabled: false };
    }
    try {
      const info = await tiktokCreatorInfo(await freshToken(ctx, conn));
      await ctx.runMutation(internal.social.noteTikTokAccount, { connectionId: conn._id, accountPublic: info.privacyOptions.includes("PUBLIC_TO_EVERYONE") });
      return { connected: true, ...info };
    } catch (e) {
      if (e instanceof SocialError) fail("FORBIDDEN", `TikTok said: ${e.message}`);
      throw e;
    }
  },
});
