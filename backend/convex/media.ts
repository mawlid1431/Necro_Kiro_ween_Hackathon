// Post media (images, and videos for YouTube/TikTok/LinkedIn): inspection, where the file lives, and how long.
//
// Life of a file: it arrives in Convex storage (upload URL, MCP upload or download), videos are inspected (real
// resolution, length, frame rate and audio, which quality checks and Shorts rules use, never guesses), then
// mediaNode.offload moves it to Cloudinary and deletes the Convex copy. The storageId stays its id everywhere.
// It is kept only while something needs it: a scheduled, posting or reminder post, a failed post that may be
// retried (FAILED_KEEP_MS), a draft, or a fresh upload not used yet (UNUSED_KEEP_MS). When a post goes out or is
// cancelled, `release` deletes the file at once if nothing else needs it; the hourly `sweep` catches the rest.
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { inspectMp4, type ByteReader, type MediaFacts } from "../lib/media/mp4";
import { isVideoType } from "../lib/social/post";

/** An upload never used in a post or draft is deleted after this long. */
export const UNUSED_KEEP_MS = 24 * 3_600_000;
/** A failed post keeps its media this long, so it can be retried. */
export const FAILED_KEEP_MS = 7 * 86_400_000;
/** Moving to Cloudinary is tried this many times (the half-hourly cron retries); after that the file stays in Convex. */
export const MAX_OFFLOAD_TRIES = 5;
const ACTIVE: ReadonlySet<Doc<"publishes">["status"]> = new Set(["scheduled", "posting", "due"]);

/** Called right after an upload row is inserted: videos are inspected first (from Convex storage), then moved. */
export async function afterUpload(ctx: MutationCtx, storageId: Id<"_storage">, contentType: string, o: { inspected?: boolean } = {}) {
  if (isVideoType(contentType) && !o.inspected) await ctx.scheduler.runAfter(0, internal.media.inspect, { storageId });
  else await ctx.scheduler.runAfter(0, internal.mediaNode.offload, { storageId });
}

async function rowOf(ctx: QueryCtx | MutationCtx, storageId: Id<"_storage">): Promise<Doc<"uploads"> | null> {
  return await ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique();
}

/** A link to the file: Cloudinary once moved, otherwise Convex storage. Null once the file was deleted. */
export async function mediaUrl(ctx: QueryCtx | MutationCtx, storageId: Id<"_storage">): Promise<string | null> {
  const row = await rowOf(ctx, storageId);
  if (row?.cloud) return row.cloud.url;
  return await ctx.storage.getUrl(storageId);
}

export const urlOf = internalQuery({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }): Promise<string | null> => await mediaUrl(ctx, storageId),
});

export const cloudOf = internalQuery({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => (await rowOf(ctx, storageId))?.cloud ?? null,
});

/** The file's bytes, wherever it lives (for posting and the caption writer). Null once it was deleted. */
export async function mediaBlob(ctx: ActionCtx, storageId: Id<"_storage">): Promise<Blob | null> {
  const local = await ctx.storage.get(storageId);
  if (local) return local;
  const cloud = await ctx.runQuery(internal.media.cloudOf, { storageId });
  if (!cloud) return null;
  const res = await fetch(cloud.url);
  return res.ok ? await res.blob() : null;
}

/** Reads only the bytes asked for (HTTP ranges), so a large video moved to Cloudinary is never loaded whole here. */
function rangeReader(url: string, size: number): ByteReader {
  return {
    size,
    read: async (o, n) => {
      const res = await fetch(url, { headers: { Range: `bytes=${o}-${Math.min(o + n, size) - 1}` } });
      if (res.status !== 206) throw new Error(`range read: HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

export const inspect = internalAction({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }): Promise<MediaFacts | null> => {
    const blob = await ctx.storage.get(storageId);
    let reader: ByteReader | null = blob
      ? { size: blob.size, read: async (o, n) => new Uint8Array(await blob.slice(o, Math.min(o + n, blob.size)).arrayBuffer()) }
      : null;
    if (!reader) {
      const [cloud, row] = await Promise.all([ctx.runQuery(internal.media.cloudOf, { storageId }), ctx.runQuery(internal.media.uploadByStorage, { storageId })]);
      if (!cloud || !row) return null;
      reader = rangeReader(cloud.url, row.size);
    }
    let facts: MediaFacts | undefined;
    try {
      facts = await inspectMp4(reader);
    } catch {
      facts = undefined;
    }
    await ctx.runMutation(internal.media.saveFacts, { storageId, facts });
    return facts ?? null;
  },
});

export const factsValidator = v.object({
  width: v.number(),
  height: v.number(),
  rotation: v.number(),
  durationSec: v.number(),
  fps: v.optional(v.number()),
  videoCodec: v.optional(v.string()),
  audioCodec: v.optional(v.string()),
  hasAudio: v.boolean(),
  bitrateKbps: v.optional(v.number()),
  container: v.string(),
});

export const saveFacts = internalMutation({
  args: { storageId: v.id("_storage"), facts: v.optional(factsValidator) },
  handler: async (ctx, { storageId, facts }) => {
    const row = await rowOf(ctx, storageId);
    if (!row) return;
    await ctx.db.patch(row._id, facts ? { media: facts, inspectedAt: Date.now(), unreadable: undefined } : { inspectedAt: Date.now(), unreadable: true });
    if (!row.cloud) await ctx.scheduler.runAfter(0, internal.mediaNode.offload, { storageId });
  },
});

export const uploadFor = internalQuery({
  args: { userId: v.id("users"), storageId: v.id("_storage") },
  handler: async (ctx, { userId, storageId }): Promise<Doc<"uploads"> | null> => {
    const u = await rowOf(ctx, storageId);
    return u && u.userId === userId ? u : null;
  },
});

export const uploadByStorage = internalQuery({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }): Promise<Doc<"uploads"> | null> => await rowOf(ctx, storageId),
});

/** The facts as the quality checks use them (rotation narrowed). */
export function factsOf(u: Pick<Doc<"uploads">, "media"> | null | undefined): MediaFacts | undefined {
  const m = u?.media;
  if (!m) return undefined;
  return { ...m, rotation: ([0, 90, 180, 270].includes(m.rotation) ? m.rotation : 0) as MediaFacts["rotation"], container: m.container === "mov" ? "mov" : "mp4" };
}

// ---------- Moving to Cloudinary (the work itself is in mediaNode.ts) ----------

/** The file is on Cloudinary: remember where, and delete the Convex copy. False when the upload was deleted meanwhile. */
export const saveCloud = internalMutation({
  args: {
    storageId: v.id("_storage"),
    cloud: v.object({ publicId: v.string(), url: v.string(), resourceType: v.union(v.literal("image"), v.literal("video")) }),
  },
  handler: async (ctx, { storageId, cloud }): Promise<boolean> => {
    const row = await rowOf(ctx, storageId);
    if (!row) return false;
    await ctx.db.patch(row._id, { cloud, offloadError: undefined });
    if (await ctx.db.system.get(storageId)) await ctx.storage.delete(storageId);
    return true;
  },
});

export const offloadFailed = internalMutation({
  args: { storageId: v.id("_storage"), error: v.string() },
  handler: async (ctx, { storageId, error }) => {
    const row = await rowOf(ctx, storageId);
    if (row) await ctx.db.patch(row._id, { offloadTries: (row.offloadTries ?? 0) + 1, offloadError: error.slice(0, 300) });
  },
});

/** Uploads still in Convex storage (newest first), skipping ones that just arrived (their own move is under way). */
export const pendingOffload = internalQuery({
  args: { limit: v.number() },
  handler: async (ctx, { limit }): Promise<Id<"_storage">[]> => {
    const settled = Date.now() - 5 * 60_000;
    const rows = await ctx.db.query("uploads").withIndex("by_created", (q) => q.lt("createdAt", settled)).order("desc").take(300);
    return rows.filter((u) => !u.cloud && (u.offloadTries ?? 0) < MAX_OFFLOAD_TRIES).slice(0, limit).map((u) => u.storageId);
  },
});

// ---------- How long a file is kept ----------

/** Does a post or draft still need this file? */
export async function stillNeeded(ctx: QueryCtx | MutationCtx, storageId: Id<"_storage">, now = Date.now()): Promise<boolean> {
  const posts = await ctx.db.query("publishes").withIndex("by_image", (q) => q.eq("imageId", storageId)).take(200);
  if (posts.some((p) => ACTIVE.has(p.status) || (p.status === "failed" && (p.finishedAt ?? p.createdAt) > now - FAILED_KEEP_MS))) return true;
  if (await ctx.db.query("postDrafts").withIndex("by_image", (q) => q.eq("imageId", storageId)).first()) return true;
  return !!(await ctx.db.query("drafts").withIndex("by_video", (q) => q.eq("youtube.videoId", storageId)).first());
}

/** Deletes the file (Convex storage and Cloudinary) and its upload row. */
export async function dropMedia(ctx: MutationCtx, u: Doc<"uploads">) {
  if (await ctx.db.system.get(u.storageId)) await ctx.storage.delete(u.storageId);
  if (u.cloud) await ctx.scheduler.runAfter(0, internal.mediaNode.destroy, { publicId: u.cloud.publicId, resourceType: u.cloud.resourceType });
  await ctx.db.delete(u._id);
}

/** A post with this media went out or was cancelled: delete the file unless something else still needs it. */
export async function releaseLater(ctx: MutationCtx, storageId: Id<"_storage"> | undefined) {
  if (storageId) await ctx.scheduler.runAfter(0, internal.media.release, { storageId });
}

export const release = internalMutation({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }): Promise<boolean> => {
    const row = await rowOf(ctx, storageId);
    if (!row || (await stillNeeded(ctx, storageId))) return false;
    await dropMedia(ctx, row);
    console.log(JSON.stringify({ ev: "media-release", storageId, cloud: !!row.cloud }));
    return true;
  },
});

/** Hourly: deletes every upload older than UNUSED_KEEP_MS that no post or draft needs any more. */
export const sweep = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor }): Promise<{ dropped: number }> => {
    const now = Date.now();
    const page = await ctx.db
      .query("uploads")
      .withIndex("by_created", (q) => q.lt("createdAt", now - UNUSED_KEEP_MS))
      .paginate({ cursor: cursor ?? null, numItems: 50 });
    let dropped = 0;
    for (const u of page.page) {
      if (await stillNeeded(ctx, u.storageId, now)) continue;
      await dropMedia(ctx, u);
      dropped++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.media.sweep, { cursor: page.continueCursor });
    if (dropped) console.log(JSON.stringify({ ev: "media-sweep", dropped }));
    return { dropped };
  },
});
