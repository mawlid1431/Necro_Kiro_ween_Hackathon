// MCP: post quality, refinement and media facts. Public (the Next.js MCP route calls them), so each one re-checks
// MCP_SERVER_SECRET and the key (liveKey / writeKey) like mcp.ts and mcpAgent.ts. Refining writes an mcpAudit row.
import { v } from "convex/values";
import { action, mutation, query } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { fail } from "./lib/auth";
import { audit, checkText, liveKey, mcpKeyId, writeKey } from "./mcpWrite";
import { socialPlatform } from "./schema";
import { mediaUrl, ownedMedia } from "./media";
import { describeMedia, resolutionClass, type MediaFacts } from "../lib/media/mp4";
import { checkPost, type QualityReport } from "../lib/quality/check";
import { postDraftInput } from "./quality";
import type { SocialPlatform } from "../lib/social/post";
import type { ReviewedReport } from "./qualityNode";

const keyed = { secret: v.string(), userId: v.id("users"), keyId: mcpKeyId };

type Target = { postDraftId?: Id<"postDrafts">; publishId?: Id<"publishes"> };

/** A postId from draft_post / generate_post_from_item (a draft) or from list_posts (a queued or sent post). */
export const resolveTarget = query({
  args: { ...keyed, postId: v.string() },
  handler: async (ctx, { secret, userId, keyId, postId }): Promise<Target> => {
    await liveKey(ctx, secret, userId, keyId, false);
    const draftId = ctx.db.normalizeId("postDrafts", postId);
    if (draftId) {
      const d = await ctx.db.get(draftId);
      if (d && d.userId === userId) return { postDraftId: draftId };
      const queued = await ctx.db.query("publishes").withIndex("by_user_idem", (q) => q.eq("userId", userId).eq("idemKey", `draft:${draftId}`)).first();
      if (queued) return { publishId: queued._id };
    }
    const grouped = await ctx.db.query("publishes").withIndex("by_user_group", (q) => q.eq("userId", userId).eq("groupId", postId)).first();
    if (grouped) return { publishId: grouped._id };
    const id = ctx.db.normalizeId("publishes", postId);
    const one = id ? await ctx.db.get(id) : null;
    if (one && one.userId === userId) return { publishId: one._id };
    fail("NOT_FOUND", "No post with that id. Get ids from list_posts or draft_post.");
  },
});

/** check_post_quality: scores, a verdict per platform, and whether automatic publishing is blocked. */
export const checkPostQuality = action({
  args: { ...keyed, postId: v.string(), platform: v.optional(socialPlatform), aiReview: v.boolean() },
  handler: async (ctx, a): Promise<Record<string, unknown>> => {
    const target: Target = await ctx.runQuery(api.mcpQuality.resolveTarget, { secret: a.secret, userId: a.userId, keyId: a.keyId, postId: a.postId });
    const rows: { platform: SocialPlatform; report: ReviewedReport }[] = await ctx.runAction(internal.qualityNode.reportForMcp, {
      userId: a.userId,
      ...target,
      platform: a.platform,
      ai: a.aiReview,
    });
    if (!rows.length) fail("NOT_FOUND", a.platform ? `That post does not go to ${a.platform}.` : "No post with that id.");
    const blocked = rows.filter((r) => r.report.blocked).map((r) => r.platform);
    return {
      postId: a.postId,
      platforms: rows.map((r) => ({ platform: r.platform, ...r.report })),
      readyToPublish: !blocked.length,
      blockedPlatforms: blocked,
      next: blocked.length
        ? "Do NOT publish yet: fix every critical issue (update_post, or refine_post for writing), then check again."
        : "Show the user the report with the post. Fix warnings if they agree (refine_post or update_post), then schedule or publish after their yes.",
    };
  },
});

function factsView(f: MediaFacts) {
  return {
    ...f,
    resolution: resolutionClass(f),
    aspect: f.width === f.height ? "square" : f.width > f.height ? "horizontal" : "vertical",
    summary: describeMedia(f),
    shortsEligible: f.height >= f.width && f.durationSec <= 180,
  };
}

export const mediaRow = query({
  args: { ...keyed, mediaId: v.string() },
  handler: async (ctx, { secret, userId, keyId, mediaId }) => {
    await liveKey(ctx, secret, userId, keyId, false);
    const u = await ownedMedia(ctx, userId, mediaId);
    if (!u) fail("NOT_FOUND", "No image or video with that id. Use an imageId / videoId from upload_post_image or upload_post_video. Media is deleted once its post is finished.");
    return { storageId: u._id, contentType: u.contentType, bytes: u.size, inspected: !!u.inspectedAt, unreadable: !!u.unreadable, media: u.media ?? null, url: await mediaUrl(ctx, u._id) };
  },
});

/** inspect_media: the real facts of an uploaded file. A video is read now if it was not inspected yet. */
export const inspectMedia = action({
  args: { ...keyed, mediaId: v.string() },
  handler: async (ctx, a): Promise<Record<string, unknown>> => {
    let row = await ctx.runQuery(api.mcpQuality.mediaRow, a);
    const video = row.contentType.startsWith("video/");
    if (video && !row.inspected) {
      await ctx.runAction(internal.media.inspect, { mediaId: row.storageId });
      row = await ctx.runQuery(api.mcpQuality.mediaRow, a);
    }
    const base = { mediaId: row.storageId, kind: video ? "video" : "image", contentType: row.contentType, bytes: row.bytes, previewUrl: row.url };
    if (!video) return { ...base, note: "Images are checked for type and size on upload (JPEG or PNG). Instagram's API needs JPEG." };
    if (!row.media) {
      return { ...base, facts: null, note: "Necro could not read this video's resolution and length yet (it reads MP4 and MOV). A WebM is converted to MP4 for Instagram and LinkedIn, and checked after that conversion." };
    }
    const m = row.media;
    return { ...base, facts: factsView({ ...m, rotation: m.rotation as MediaFacts["rotation"], container: m.container === "mov" ? "mov" : "mp4" }), note: "Read from the file itself, not estimated." };
  },
});

// ---------- refine_post: an AI edit of a draft's text, exactly as the user asked ----------

export const startRefine = mutation({
  args: { ...keyed, postId: v.string() },
  handler: async (ctx, a) => {
    const key = await writeKey(ctx, a.secret, a.userId, a.keyId);
    const id = ctx.db.normalizeId("postDrafts", a.postId);
    const d = id ? await ctx.db.get(id) : null;
    if (!d || d.userId !== a.userId) {
      fail("INVALID_INPUT", "refine_post edits drafts. For a scheduled post, write the new text yourself and use update_post (with the user's confirm).");
    }
    const input = await postDraftInput(ctx, d, d.platforms[0]);
    return { draftId: d._id, platforms: d.platforms, text: d.text, sourceText: input.sourceText, keyLabel: key.prefix };
  },
});

export const saveRefined = mutation({
  args: { ...keyed, draftId: v.id("postDrafts"), text: v.string(), keyLabel: v.string(), changes: v.string() },
  handler: async (ctx, a): Promise<{ platform: SocialPlatform; report: QualityReport }[]> => {
    await liveKey(ctx, a.secret, a.userId, a.keyId, true);
    const d = await ctx.db.get(a.draftId);
    if (!d || d.userId !== a.userId) fail("NOT_FOUND", "That draft was removed or queued meanwhile.");
    checkText(a.text, d.platforms);
    await ctx.db.patch(d._id, { text: a.text, updatedAt: Date.now() });
    await audit(ctx, { userId: a.userId, keyId: a.keyId, keyLabel: a.keyLabel, tool: "refine_post", postId: d._id, status: "ok", message: a.changes.slice(0, 200) });
    const fresh = (await ctx.db.get(d._id))!;
    const out = [];
    for (const p of fresh.platforms) out.push({ platform: p, report: checkPost(await postDraftInput(ctx, fresh, p)) });
    return out;
  },
});

export const refinePost = action({
  args: { ...keyed, postId: v.string(), instruction: v.string() },
  handler: async (ctx, a): Promise<Record<string, unknown>> => {
    const s = await ctx.runMutation(api.mcpQuality.startRefine, { secret: a.secret, userId: a.userId, keyId: a.keyId, postId: a.postId });
    // The tightest platform decides the limit, so the edit fits every platform of the draft.
    const platform = [...s.platforms].sort((x, y) => (x === "x" ? -1 : y === "x" ? 1 : 0))[0];
    const r = await ctx.runAction(internal.qualityNode.refineInternal, { userId: a.userId, platform, text: s.text, instruction: a.instruction, sourceText: s.sourceText });
    const quality = await ctx.runMutation(api.mcpQuality.saveRefined, { secret: a.secret, userId: a.userId, keyId: a.keyId, draftId: s.draftId, text: r.text, keyLabel: s.keyLabel, changes: r.changes });
    return {
      postId: s.draftId,
      status: "draft",
      before: s.text,
      text: r.text,
      changes: r.changes,
      refinedBy: r.model,
      quality,
      next: "Nothing is published. Show the user the new text and the quality report; schedule or publish only after their yes.",
    };
  },
});

/** get_production_capabilities: what Necro can and cannot make, so an assistant never promises more. */
export const capabilities = query({
  args: keyed,
  handler: async (ctx, { secret, userId, keyId }) => {
    await liveKey(ctx, secret, userId, keyId, false);
    return {
      text: {
        available: true,
        tools: ["generate_post_from_item (LinkedIn, X, Instagram, TikTok captions, YouTube title/description/tags/thumbnail idea)", "refine_post", "check_post_quality"],
        note: "Written by Necro's free model ladder in the user's voice; a template is used when no model answers, and the response says so.",
      },
      qualityChecks: {
        available: true,
        checks: ["length and hook per platform", "generic phrasing and repetition", "numbers not in the source article", "long copied passages", "hashtags", "YouTube title/tags/description rules", "video resolution, aspect ratio, length, frame rate and audio (read from MP4/MOV files)", "Shorts eligibility"],
        blocking: "Critical issues stop automatic publishing. An optional AI review adds suggestions but can never clear a critical issue.",
      },
      mediaInspection: { available: true, formats: ["MP4", "MOV"], note: "WebM is converted to MP4 for Instagram and LinkedIn, then inspected." },
      videoProduction: {
        available: true,
        tools: ["create_video_from_script", "get_render_status", "request_upload_link", "get_upload_status", "upload_post_video { videoUrl }", "start_video_upload (last resort)"],
        note:
          "Prefer create_video_from_script (JSON recipe only; Necro renders) or request_upload_link (user opens a short URL and picks the file). " +
          "Do not curl Necro, Cloudinary or Convex from the agent sandbox — MCP tool calls are separate from sandbox network. " +
          "Then draft_post with the videoId as imageId.",
      },
      thumbnails: { available: false, note: "Necro suggests a thumbnail idea; custom thumbnail upload to YouTube is not implemented (it needs a verified channel)." },
      publishing: {
        auto: ["LinkedIn (text, image, MP4 video; WebM is converted to MP4)", "YouTube (video; private until Necro's API audit passes)", "TikTok (video, after the creator's choices and consent)", "Instagram (JPEG image, or a video as a Reel that also shows on the feed; WebM is converted to MP4)", "X when connected with posting access"],
        reminder: "Anything else is a reminder the user shares themselves; Necro never reports it as posted.",
        notSupported: ["Facebook Pages"],
      },
    };
  },
});
