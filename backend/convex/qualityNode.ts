"use node";
// AI side of post quality: an editor's review on top of the rule-based checks, and "refine": edit a post exactly as
// asked ("make the opening stronger") without regenerating it. Private task "quality" (the user's unpublished post).
// When no model answers, the rules still run and the report says the AI review did not happen: never a silent pass.
import { ConvexError, v } from "convex/values";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { socialPlatform, youtubeOptions } from "./schema";
import { fail } from "./lib/auth";
import { ladderObject } from "./lib/ladder";
import { AllRungsFailed } from "../lib/ai/router";
import { QUALITY_SYSTEM, QualityReviewSchema, qualityPrompt, REFINE_SYSTEM, RefineSchema, refinePrompt } from "../lib/ai/prompts";
import { checkPost, mergeAiReview, type QualityInput, type QualityReport } from "../lib/quality/check";
import { POST_LIMITS, type SocialPlatform } from "../lib/social/post";
import type { QualityContext } from "./quality";

export type ReviewedReport = QualityReport & { verdict?: string; aiNote?: string };

const isLimit = (err: unknown) => err instanceof ConvexError && (err.data as { code?: string })?.code === "LIMIT";

export async function reviewInput(ctx: ActionCtx, userId: Id<"users">, input: QualityInput): Promise<ReviewedReport> {
  const rules = checkPost(input);
  let usageId: Id<"aiUsage">;
  try {
    usageId = await ctx.runMutation(internal.aiUsage.reserve, { userId, task: "quality" });
  } catch (err) {
    if (isLimit(err)) return { ...rules, aiNote: "Today's AI reviews are used up: these are the rule-based checks only." };
    throw err;
  }
  try {
    const { out, spec } = await ladderObject(
      ctx,
      "quality",
      {
        system: QUALITY_SYSTEM,
        prompt: qualityPrompt({ platform: input.platform, text: input.text, title: input.youtube?.title, source: input.sourceText }),
        schema: QualityReviewSchema,
        maxOutputTokens: 700,
      },
      { userId },
    );
    await ctx.runMutation(internal.aiUsage.finalize, { usageId, model: spec, inputTokens: out.inputTokens, outputTokens: out.outputTokens });
    return mergeAiReview(rules, out.output, spec);
  } catch (err) {
    await ctx.runMutation(internal.aiUsage.release, { usageId });
    if (!(err instanceof AllRungsFailed)) throw err;
    return { ...rules, aiNote: "No AI model answered, so this is the rule-based check only. Try the AI review again later." };
  }
}

export async function refineFor(
  ctx: ActionCtx,
  userId: Id<"users">,
  p: { platform: SocialPlatform; text: string; instruction: string; sourceText?: string },
): Promise<{ text: string; changes: string; model: string }> {
  const instruction = p.instruction.trim();
  if (!instruction) fail("INVALID_INPUT", "Say how to change the post, e.g. \"make the opening stronger\".");
  if (!p.text.trim()) fail("INVALID_INPUT", "There is no text to refine yet.");
  const limit = POST_LIMITS[p.platform];
  const usageId = await ctx.runMutation(internal.aiUsage.reserve, { userId, task: "quality" });
  try {
    const { out, spec } = await ladderObject(
      ctx,
      "quality",
      { system: REFINE_SYSTEM, prompt: refinePrompt({ platform: p.platform, limit, text: p.text, instruction, source: p.sourceText }), schema: RefineSchema, maxOutputTokens: 1500 },
      { userId },
    );
    await ctx.runMutation(internal.aiUsage.finalize, { usageId, model: spec, inputTokens: out.inputTokens, outputTokens: out.outputTokens });
    const text = out.output.text.trim();
    if (text.length > limit) fail("INVALID_INPUT", `The refined post came back too long for ${p.platform} (${text.length}/${limit}). Try a shorter instruction.`);
    return { text, changes: out.output.changes, model: spec };
  } catch (err) {
    await ctx.runMutation(internal.aiUsage.release, { usageId });
    if (err instanceof AllRungsFailed) fail("AI_UNAVAILABLE", "No AI model is available to refine the post right now. Edit it yourself, or try again in a minute.");
    throw err;
  }
}

/** The Resurrect editor: review the text as it is now, with the article and the attached video. */
export const review = action({
  args: {
    draftId: v.id("drafts"),
    platform: socialPlatform,
    text: v.string(),
    hashtags: v.array(v.string()),
    youtube: v.optional(youtubeOptions),
    video: v.optional(v.union(v.id("_storage"), v.null())),
  },
  handler: async (ctx, { draftId, platform, text, hashtags, youtube, video }): Promise<ReviewedReport> => {
    const userId: Id<"users"> = await ctx.runQuery(internal.users.currentId, {});
    const c: QualityContext | null = await ctx.runQuery(internal.quality.draftContextFor, { userId, draftId, platform, video });
    if (!c) fail("NOT_FOUND", "That draft could not be found.");
    return await reviewInput(ctx, userId, { platform, text, hashtags, youtube, link: c.link, sourceText: c.sourceText, media: c.media });
  },
});

/** The Resurrect editor: an AI edit of the current text, returned for the user to accept (not saved). */
export const refine = action({
  args: { draftId: v.id("drafts"), platform: socialPlatform, text: v.string(), instruction: v.string() },
  handler: async (ctx, { draftId, platform, text, instruction }): Promise<{ text: string; changes: string; model: string }> => {
    const userId: Id<"users"> = await ctx.runQuery(internal.users.currentId, {});
    const c: QualityContext | null = await ctx.runQuery(internal.quality.draftContextFor, { userId, draftId, platform });
    if (!c) fail("NOT_FOUND", "That draft could not be found.");
    return await refineFor(ctx, userId, { platform, text, instruction, sourceText: c.sourceText });
  },
});

/** MCP check_post_quality: rules always, plus the AI review when asked. */
export const reportForMcp = internalAction({
  args: {
    userId: v.id("users"),
    postDraftId: v.optional(v.id("postDrafts")),
    draftId: v.optional(v.id("drafts")),
    publishId: v.optional(v.id("publishes")),
    platform: v.optional(socialPlatform),
    ai: v.boolean(),
  },
  handler: async (ctx, { ai, ...args }): Promise<{ platform: SocialPlatform; report: ReviewedReport }[]> => {
    const rows: { platform: SocialPlatform; input: QualityInput; report: QualityReport }[] = await ctx.runQuery(internal.quality.reportFor, args);
    if (!ai) return rows.map((r) => ({ platform: r.platform, report: r.report }));
    const out = [];
    for (const r of rows) out.push({ platform: r.platform, report: await reviewInput(ctx, args.userId, r.input) });
    return out;
  },
});

export const refineInternal = internalAction({
  args: { userId: v.id("users"), platform: socialPlatform, text: v.string(), instruction: v.string(), sourceText: v.optional(v.string()) },
  handler: (ctx, { userId, ...p }): Promise<{ text: string; changes: string; model: string }> => refineFor(ctx, userId, p),
});
