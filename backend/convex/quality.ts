// Quality checks for posts (lib/quality/check.ts) with what they need from the database: the source article (to
// catch invented numbers and long copied passages), the link, and the real facts of the attached video.
// The app runs the checks live on the text being edited; MCP runs them here.
import { v } from "convex/values";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getCurrentUser } from "./lib/auth";
import { socialPlatform } from "./schema";
import { factsOf, mediaUrl } from "./media";
import { checkPost, type QualityInput, type QualityReport } from "../lib/quality/check";
import type { MediaFacts } from "../lib/media/mp4";
import { isVideoType, type SocialPlatform } from "../lib/social/post";

const SOURCE_MAX = 20_000;

export type QualityContext = {
  link?: string;
  sourceText?: string;
  media?: { kind: "image" | "video"; contentType?: string; size?: number; facts?: MediaFacts; inspecting?: boolean };
};

function plain(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SOURCE_MAX);
}

async function articleContext(ctx: QueryCtx, userId: Id<"users">, itemId: Id<"items"> | undefined): Promise<Pick<QualityContext, "link" | "sourceText">> {
  const item = itemId ? await ctx.db.get(itemId) : null;
  if (!item || item.userId !== userId) return {};
  const grave = await ctx.db.get(item.graveId);
  return { link: item.link ?? grave?.siteUrl, sourceText: `${item.title}. ${plain(item.fullHtml ?? item.contentHtml)}` };
}

async function mediaContext(ctx: QueryCtx, userId: Id<"users">, storageId: Id<"_storage"> | undefined): Promise<QualityContext["media"]> {
  if (!storageId) return undefined;
  const u = await ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique();
  if (!u || u.userId !== userId) return undefined;
  const video = isVideoType(u.contentType);
  return { kind: video ? "video" : "image", contentType: u.contentType, size: u.size, facts: factsOf(u), inspecting: video && !u.inspectedAt };
}

/** An article draft: the article, and the video attached to a YouTube draft (Instagram/TikTok use Necro's JPEG card). */
export async function draftContext(ctx: QueryCtx, userId: Id<"users">, draft: Doc<"drafts">, platform: SocialPlatform): Promise<QualityContext> {
  const article = await articleContext(ctx, userId, draft.itemId);
  if (platform === "youtube") return { ...article, media: await mediaContext(ctx, userId, draft.youtube?.videoId) };
  if (platform === "instagram" || platform === "tiktok") return { ...article, media: { kind: "image", contentType: "image/jpeg" } };
  return article;
}

/** The check input for a draft as saved (MCP, and the app before any edits). */
export function draftInput(draft: Doc<"drafts">, platform: SocialPlatform, c: QualityContext): QualityInput {
  const y = draft.youtube;
  return {
    platform,
    text: draft.text,
    hashtags: draft.hashtags,
    link: c.link,
    sourceText: c.sourceText,
    media: c.media,
    youtube: platform === "youtube" && y ? { title: y.title, tags: y.tags, privacy: y.privacy ?? "public", madeForKids: y.madeForKids ?? false, short: y.short } : undefined,
  };
}

/**
 * Context for the Resurrect editor: it runs checkPost on the live text with this. `video` is the video attached in
 * the editor but not saved yet (null: removed); left out, the draft's saved video is used.
 */
export const contextForDraft = query({
  args: { draftId: v.id("drafts"), platform: socialPlatform, video: v.optional(v.union(v.id("_storage"), v.null())) },
  handler: async (ctx, { draftId, platform, video }): Promise<QualityContext | null> => {
    const user = await getCurrentUser(ctx);
    const draft = await ctx.db.get(draftId);
    if (!user || !draft || draft.userId !== user._id) return null;
    const c = await draftContext(ctx, user._id, draft, platform);
    if (platform !== "youtube" || video === undefined) return c;
    return { ...c, media: video ? await mediaContext(ctx, user._id, video) : undefined };
  },
});

export const draftContextFor = internalQuery({
  args: { userId: v.id("users"), draftId: v.id("drafts"), platform: socialPlatform, video: v.optional(v.union(v.id("_storage"), v.null())) },
  handler: async (ctx, { userId, draftId, platform, video }): Promise<QualityContext | null> => {
    const draft = await ctx.db.get(draftId);
    if (!draft || draft.userId !== userId) return null;
    const c = await draftContext(ctx, userId, draft, platform);
    if (platform !== "youtube" || video === undefined) return c;
    return { ...c, media: video ? await mediaContext(ctx, userId, video) : undefined };
  },
});

/** A post that has not gone out (one row of a publishes group), as it will be sent. */
export async function publishInput(ctx: QueryCtx, userId: Id<"users">, p: Doc<"publishes">): Promise<QualityInput> {
  const article = await articleContext(ctx, userId, p.itemId);
  if (p.kind === "article") {
    const draft = p.draftId ? await ctx.db.get(p.draftId) : null;
    return {
      platform: p.platform,
      text: p.text ?? draft?.text ?? "",
      hashtags: draft?.hashtags ?? [],
      ...article,
      media: p.platform === "instagram" || p.platform === "tiktok" ? { kind: "image", contentType: "image/jpeg" } : undefined,
    };
  }
  return { platform: p.platform, text: p.text ?? "", hashtags: [], sourceText: article.sourceText, media: await mediaContext(ctx, userId, p.imageId), youtube: p.youtube };
}

/** Context for the calendar's edit dialog. */
export const contextForPublish = query({
  args: { publishId: v.id("publishes") },
  handler: async (ctx, { publishId }): Promise<QualityContext | null> => {
    const user = await getCurrentUser(ctx);
    const p = await ctx.db.get(publishId);
    if (!user || !p || p.userId !== user._id) return null;
    const input = await publishInput(ctx, user._id, p);
    return { link: input.link, sourceText: input.sourceText, media: input.media };
  },
});

/** MCP drafts (postDrafts): own text and media, optionally about a Necro article. */
export async function postDraftInput(ctx: QueryCtx, row: Doc<"postDrafts">, platform: SocialPlatform): Promise<QualityInput> {
  const article = await articleContext(ctx, row.userId, row.itemId);
  return { platform, text: row.text, hashtags: [], sourceText: article.sourceText, media: await mediaContext(ctx, row.userId, row.imageId), youtube: row.youtube };
}

/** Rule-based report for anything MCP can point at: an MCP draft, an article draft, or a post not yet out. */
export const reportFor = internalQuery({
  args: {
    userId: v.id("users"),
    postDraftId: v.optional(v.id("postDrafts")),
    draftId: v.optional(v.id("drafts")),
    publishId: v.optional(v.id("publishes")),
    platform: v.optional(socialPlatform),
  },
  handler: async (ctx, { userId, postDraftId, draftId, publishId, platform }): Promise<{ platform: SocialPlatform; input: QualityInput; report: QualityReport }[]> => {
    if (postDraftId) {
      const row = await ctx.db.get(postDraftId);
      if (!row || row.userId !== userId) return [];
      const inputs = await Promise.all(row.platforms.filter((p) => !platform || p === platform).map((p) => postDraftInput(ctx, row, p)));
      return inputs.map((input) => ({ platform: input.platform, input, report: checkPost(input) }));
    }
    if (draftId) {
      const d = await ctx.db.get(draftId);
      if (!d || d.userId !== userId) return [];
      const p: SocialPlatform = platform ?? d.platform;
      const input = draftInput(d, p, await draftContext(ctx, userId, d, p));
      return [{ platform: p, input, report: checkPost(input) }];
    }
    if (publishId) {
      const row = await ctx.db.get(publishId);
      if (!row || row.userId !== userId) return [];
      const rows = row.groupId
        ? await ctx.db.query("publishes").withIndex("by_user_group", (q) => q.eq("userId", userId).eq("groupId", row.groupId)).take(20)
        : [row];
      const out = [];
      for (const r of rows.filter((x) => !platform || x.platform === platform)) {
        const input = await publishInput(ctx, userId, r);
        out.push({ platform: r.platform, input, report: checkPost({ ...input, automatic: r.mode === "auto" }) });
      }
      return out;
    }
    return [];
  },
});

/** Facts about an uploaded image or video, read from the file (MCP inspect_media). */
export const mediaFor = internalQuery({
  args: { userId: v.id("users"), storageId: v.id("_storage") },
  handler: async (ctx, { userId, storageId }) => {
    const u = await ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique();
    if (!u || u.userId !== userId) return null;
    return { contentType: u.contentType, bytes: u.size, facts: factsOf(u) ?? null, inspected: !!u.inspectedAt, unreadable: !!u.unreadable, url: await mediaUrl(ctx, storageId) };
  },
});
