import { v } from "convex/values";
import { internalMutation, internalQuery, mutation } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { platform } from "./schema";
import { fail, requireOwned, requireUser } from "./lib/auth";
import { cleanHashtags, PLATFORM_LIMITS } from "../lib/ai/prompts";
import { cleanYouTubeTags, isVideoType, youtubeOptionsError } from "../lib/social/post";
import { learnedLine, scheduleLearn } from "./learning";

export type YouTubeDraft = NonNullable<Doc<"drafts">["youtube"]>;

export type DraftView = {
  _id: Id<"drafts">;
  platform: "linkedin" | "x" | "instagram" | "youtube";
  text: string; // YouTube: the description
  hashtags: string[];
  status: "draft" | "copied" | "shared";
  model: string;
  ghost: boolean; // "template draft" in the UI
  youtube?: YouTubeDraft;
};

const youtubeDraftArgs = v.object({
  title: v.string(),
  tags: v.array(v.string()),
  thumbnailIdea: v.optional(v.string()),
  videoId: v.optional(v.id("_storage")),
  privacy: v.optional(v.union(v.literal("public"), v.literal("unlisted"), v.literal("private"))),
  madeForKids: v.optional(v.boolean()),
  short: v.optional(v.boolean()),
});

export const update = mutation({
  args: { draftId: v.id("drafts"), text: v.string(), hashtags: v.array(v.string()), youtube: v.optional(youtubeDraftArgs) },
  handler: async (ctx, { draftId, text, hashtags, youtube }) => {
    const user = await requireUser(ctx);
    const d = await requireOwned(ctx, user._id, draftId);
    const max = PLATFORM_LIMITS[d.platform];
    if (text.length > max) fail("INVALID_INPUT", `This draft can be up to ${max} characters.`);
    const tags = cleanHashtags(hashtags);
    if (tags.length > 6 || tags.some((t) => t.length > 60)) fail("INVALID_INPUT", "Use up to 6 hashtags.");
    if (youtube !== undefined) {
      if (d.platform !== "youtube") fail("INVALID_INPUT", "Only a YouTube draft has video details.");
      if (/[<>]/.test(text)) fail("INVALID_INPUT", "YouTube descriptions cannot contain < or >.");
      const yt = { ...youtube, title: youtube.title.trim(), tags: cleanYouTubeTags(youtube.tags) };
      const bad = yt.title ? youtubeOptionsError({ title: yt.title, privacy: yt.privacy ?? "public", madeForKids: !!yt.madeForKids, tags: yt.tags }) : null;
      if (bad) fail("INVALID_INPUT", bad);
      if (yt.videoId) {
        // An article is not a video: the user attaches one they uploaded. It must be theirs, and a video.
        const up = await ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", yt.videoId!)).unique();
        if (!up || up.userId !== user._id) fail("NOT_FOUND", "That video could not be found. Upload it again.");
        if (!isVideoType(up.contentType)) fail("INVALID_INPUT", "YouTube needs a video file (MP4, MOV or WebM).");
      }
      await ctx.db.patch(draftId, { text, hashtags: tags, youtube: yt });
      return;
    }
    await ctx.db.patch(draftId, { text, hashtags: tags });
  },
});

export const setStatus = mutation({
  args: { draftId: v.id("drafts"), status: v.union(v.literal("copied"), v.literal("shared")) },
  handler: async (ctx, { draftId, status }) => {
    const user = await requireUser(ctx);
    const d = await requireOwned(ctx, user._id, draftId);
    // "shared" is the furthest state; copying after sharing does not move it back.
    if (d.status === "shared" && status === "copied") return;
    await ctx.db.patch(draftId, { status });
  },
});

/** Everything raiseResurrect needs, owner-checked. */
export const context = internalQuery({
  args: { userId: v.id("users"), itemId: v.id("items") },
  handler: async (ctx, { userId, itemId }) => {
    const item = await requireOwned(ctx, userId, itemId);
    const grave = await ctx.db.get(item.graveId);
    const voice = await ctx.db.query("voice").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    const seance = await ctx.db.query("seances").withIndex("by_item", (q) => q.eq("itemId", itemId)).first();
    const source = grave ? (grave.customTitle ?? grave.title) : "the source";
    const user = await ctx.db.get(userId);
    return {
      item: { title: item.title, link: item.link ?? grave?.siteUrl ?? "", contentHtml: item.fullHtml ?? item.contentHtml, excerpt: item.excerpt },
      interests: user?.interests ?? [],
      learned: learnedLine(user),
      // Posts this user really published through Necro: their real voice, used when they saved fewer than 3 samples.
      publishedPosts: (await ctx.db.query("sharedPosts").withIndex("by_user_posted", (q) => q.eq("userId", userId)).order("desc").take(3)).map((p) => p.text),
      source,
      voice: voice
        ? { tone: voice.tone, audience: voice.audience, wordsToUse: voice.wordsToUse, wordsToAvoid: voice.wordsToAvoid, samplePosts: voice.samplePosts }
        : null,
      summary: seance?.summary ?? null,
    };
  },
});

/**
 * Re-raising replaces the item's drafts for the platforms written now (a new YouTube draft leaves the LinkedIn, X
 * and Instagram ones alone, and the other way round). Finalises the usage row (none for Ghost drafts).
 */
export const replaceForItem = internalMutation({
  args: {
    userId: v.id("users"),
    itemId: v.id("items"),
    usageId: v.optional(v.id("aiUsage")),
    model: v.string(),
    inputTokens: v.number(),
    outputTokens: v.number(),
    drafts: v.array(v.object({ platform, text: v.string(), hashtags: v.array(v.string()), youtube: v.optional(youtubeDraftArgs) })),
  },
  handler: async (ctx, a): Promise<DraftView[]> => {
    await requireOwned(ctx, a.userId, a.itemId);
    if (a.usageId && (await ctx.db.get(a.usageId))) {
      await ctx.db.patch(a.usageId, { model: a.model, inputTokens: a.inputTokens, outputTokens: a.outputTokens });
    }
    const writing = new Set(a.drafts.map((d) => d.platform));
    for (const old of await ctx.db.query("drafts").withIndex("by_item", (q) => q.eq("itemId", a.itemId)).collect()) {
      if (old.userId !== a.userId || !writing.has(old.platform)) continue;
      const fresh = a.drafts.find((d) => d.platform === old.platform);
      // A re-written YouTube draft keeps the video and choices the user already attached.
      if (old.youtube && fresh?.youtube) fresh.youtube = { ...fresh.youtube, videoId: old.youtube.videoId, privacy: old.youtube.privacy, madeForKids: old.youtube.madeForKids, short: old.youtube.short };
      await ctx.db.delete(old._id);
    }
    const out: DraftView[] = [];
    for (const d of a.drafts) {
      const _id = await ctx.db.insert("drafts", { userId: a.userId, itemId: a.itemId, ...d, status: "draft", model: a.model });
      out.push({ _id, ...d, status: "draft", model: a.model, ghost: a.model.startsWith("ghost:") });
    }
    await scheduleLearn(ctx, a.userId); // asking for posts about an article says it matters to this reader
    return out;
  },
});
