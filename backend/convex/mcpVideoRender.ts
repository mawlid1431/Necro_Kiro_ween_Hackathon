// MCP create_video_from_script: the agent sends only a JSON recipe; rendering runs in mcpVideoRenderNode.
import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { assertSecret, fail } from "./lib/auth";
import { hitLimit } from "./rateLimits";
import { audit, liveKey, mcpKeyId, writeKey } from "./mcpWrite";
import { mediaUrl } from "./media";
import { parseRecipe, MAX_RENDER_SEC } from "../lib/media/videoRecipe";
import { clip } from "../lib/text";

const keyed = { secret: v.string(), userId: v.id("users"), keyId: mcpKeyId };
export const RENDER_KEEP_MS = 24 * 3_600_000;
export const MAX_RENDERS_PER_HOUR = 6;

export const create = mutation({
  args: { ...keyed, recipe: v.any() },
  handler: async (ctx, a) => {
    const key = await writeKey(ctx, a.secret, a.userId, a.keyId);
    const parsed = parseRecipe(a.recipe);
    if (!parsed.ok) fail("INVALID_INPUT", parsed.error);
    if (!(await hitLimit(ctx, `mcprender:${a.keyId}`, MAX_RENDERS_PER_HOUR, 3_600_000))) {
      fail("LIMIT", `An AI assistant can start up to ${MAX_RENDERS_PER_HOUR} video renders an hour with one key.`);
    }
    const now = Date.now();
    const renderId = await ctx.db.insert("videoRenders", {
      userId: a.userId,
      keyId: a.keyId,
      status: "queued",
      recipe: JSON.stringify(parsed.recipe),
      durationSec: parsed.durationSec,
      width: parsed.recipe.width,
      height: parsed.recipe.height,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + RENDER_KEEP_MS,
    });
    await ctx.scheduler.runAfter(0, internal.mcpVideoRenderNode.run, { renderId });
    await audit(ctx, {
      userId: a.userId,
      keyId: a.keyId,
      keyLabel: key.prefix,
      tool: "create_video_from_script",
      status: "ok",
      message: clip(`${parsed.durationSec.toFixed(0)}s, ${parsed.recipe.scenes.length} scenes`, 200),
    });
    return {
      renderId,
      status: "queued" as const,
      durationSec: parsed.durationSec,
      maxDurationSec: MAX_RENDER_SEC,
      next: "Poll get_render_status with this renderId until status is done (videoId) or failed.",
    };
  },
});

export const status = query({
  args: { ...keyed, renderId: v.string() },
  handler: async (ctx, a) => {
    await liveKey(ctx, a.secret, a.userId, a.keyId, false);
    const id = ctx.db.normalizeId("videoRenders", a.renderId);
    const row = id ? await ctx.db.get(id) : null;
    if (!row || row.userId !== a.userId) fail("NOT_FOUND", "Unknown renderId.");
    return {
      renderId: row._id,
      status: row.status,
      videoId: row.videoId ?? null,
      imageId: row.videoId ?? null,
      previewUrl: row.videoId ? await mediaUrl(ctx, row.videoId) : null,
      durationSec: row.durationSec ?? null,
      width: row.width ?? null,
      height: row.height ?? null,
      error: row.error ?? null,
      next:
        row.status === "done"
          ? "Pass videoId as imageId to draft_post / update_post."
          : row.status === "failed"
            ? "Fix the recipe from the error and call create_video_from_script again."
            : "Still working — poll again in a few seconds.",
    };
  },
});

async function applyMark(
  ctx: MutationCtx,
  a: {
    renderId: Id<"videoRenders">;
    status: "queued" | "rendering" | "done" | "failed";
    videoId?: Id<"uploads">;
    error?: string;
    durationSec?: number;
    width?: number;
    height?: number;
  },
) {
  const row = await ctx.db.get(a.renderId);
  if (!row) return;
  await ctx.db.patch(a.renderId, {
    status: a.status,
    updatedAt: Date.now(),
    ...(a.videoId ? { videoId: a.videoId } : {}),
    ...(a.error !== undefined ? { error: a.error.slice(0, 400) } : {}),
    ...(a.durationSec !== undefined ? { durationSec: a.durationSec } : {}),
    ...(a.width !== undefined ? { width: a.width } : {}),
    ...(a.height !== undefined ? { height: a.height } : {}),
  });
}

const markArgs = {
  renderId: v.id("videoRenders"),
  status: v.union(v.literal("queued"), v.literal("rendering"), v.literal("done"), v.literal("failed")),
  videoId: v.optional(v.id("uploads")),
  error: v.optional(v.string()),
  durationSec: v.optional(v.number()),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
};

export const mark = internalMutation({
  args: markArgs,
  handler: async (ctx, a) => {
    await applyMark(ctx, a);
  },
});

/** Same as mark, but callable from the Vercel render worker (MCP_SERVER_SECRET). */
export const workerMark = mutation({
  args: { secret: v.string(), ...markArgs },
  handler: async (ctx, a) => {
    assertSecret(a.secret, "MCP_SERVER_SECRET");
    const { secret: _s, ...rest } = a;
    await applyMark(ctx, rest);
  },
});

export const get = internalQuery({
  args: { renderId: v.id("videoRenders") },
  handler: async (ctx, { renderId }) => await ctx.db.get(renderId),
});

/** Render worker auth: MCP_SERVER_SECRET + renderId (no user session on /api/render/run). */
export const publicRow = query({
  args: { renderId: v.id("videoRenders"), secret: v.string() },
  handler: async (ctx, { renderId, secret }) => {
    assertSecret(secret, "MCP_SERVER_SECRET");
    return await ctx.db.get(renderId);
  },
});

export const sweepExpired = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db.query("videoRenders").withIndex("by_expires", (q) => q.lte("expiresAt", now)).take(50);
    for (const r of rows) {
      if (r.status === "done" || r.status === "failed" || r.status === "queued") await ctx.db.delete(r._id);
    }
  },
});
