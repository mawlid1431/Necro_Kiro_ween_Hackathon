// Post media (images, and videos for YouTube/TikTok/LinkedIn): where each file lives, its real facts, and how long
// it is kept.
//
// A media id is an `uploads` row id (older posts may still hold the Convex storage id of their file; every lookup
// here takes either). New files go straight to Cloudinary (mediaNode.storeMedia, or a signed browser upload); only
// the upload-link flows pass through Convex storage, and mediaNode.offload moves those out at once.
//
// A file is kept only while something needs it (stillNeeded): a scheduled or posting post, a reminder until 48 hours
// after it was due, a failed post for 7 days (it can be retried), a draft touched in the last 14 days, and an upload
// not used yet for 24 hours. When a post goes out or is cancelled, `release` deletes its file at once if nothing else
// needs it; the hourly `sweep` catches the rest. Deleting = Cloudinary destroy (retried with backoff), the row marked
// "deleted" without its link, and the media taken off the finished posts ("media removed after posting").
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { inspectMp4, type ByteReader, type MediaFacts } from "../lib/media/mp4";
import { isVideoType } from "../lib/social/post";
import { fail } from "./lib/auth";

export type MediaId = Id<"uploads"> | Id<"_storage">;

/** An upload never used in a post or draft is deleted after this long. */
export const UNUSED_KEEP_MS = 24 * 3_600_000;
/** A failed post keeps its media this long, so it can be retried. */
export const FAILED_KEEP_MS = 7 * 86_400_000;
/** A reminder keeps its media this long after it was due, so the user can still download and share it by hand. */
export const REMINDER_KEEP_MS = 48 * 3_600_000;
/** A draft nobody touched for this long no longer holds its media. */
export const DRAFT_KEEP_MS = 14 * 86_400_000;
/** A deleted media row (a log line by now) is purged after this long. */
export const DELETED_ROW_KEEP_MS = 30 * 86_400_000;
/** Moving a file out of Convex storage is tried this many times (the half-hourly cron retries). */
export const MAX_OFFLOAD_TRIES = 5;

const cloudValidator = v.object({ publicId: v.string(), url: v.string(), resourceType: v.union(v.literal("image"), v.literal("video")) });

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

// ---------- finding media ----------

/** The media row for an id of either kind (deleted rows included; see live()). */
export async function mediaRow(ctx: QueryCtx | MutationCtx, id: string | undefined | null): Promise<Doc<"uploads"> | null> {
  if (!id) return null;
  const row = ctx.db.normalizeId("uploads", id);
  if (row) return await ctx.db.get(row);
  const st = ctx.db.system.normalizeId("_storage", id);
  return st ? await ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", st)).unique() : null;
}

export const live = (u: Doc<"uploads"> | null | undefined): u is Doc<"uploads"> => !!u && u.status !== "deleted";

/** The user's media (not deleted), or null. */
export async function ownedMedia(ctx: QueryCtx | MutationCtx, userId: Id<"users">, id: string | undefined | null): Promise<Doc<"uploads"> | null> {
  const u = await mediaRow(ctx, id);
  return live(u) && u.userId === userId ? u : null;
}

/** A link to the file: Cloudinary, or Convex storage while it passes through. Null once deleted. */
export async function mediaUrl(ctx: QueryCtx | MutationCtx, id: string | undefined | null): Promise<string | null> {
  const u = await mediaRow(ctx, id);
  if (!live(u)) return null;
  if (u.cloud?.url) return u.cloud.url;
  return u.storageId ? await ctx.storage.getUrl(u.storageId) : null;
}

export const rowOf = internalQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }): Promise<Doc<"uploads"> | null> => await mediaRow(ctx, id),
});

export const urlOf = internalQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }): Promise<string | null> => await mediaUrl(ctx, id),
});

export const uploadFor = internalQuery({
  args: { userId: v.id("users"), id: v.string() },
  handler: async (ctx, { userId, id }): Promise<Doc<"uploads"> | null> => await ownedMedia(ctx, userId, id),
});

/** The file's bytes, wherever it lives (posting, captions). Null once deleted. */
export async function mediaBlob(ctx: ActionCtx, id: string): Promise<Blob | null> {
  const u = await ctx.runQuery(internal.media.rowOf, { id });
  if (!live(u)) return null;
  const local = u.storageId ? await ctx.storage.get(u.storageId) : null;
  if (local) return local;
  const url = u.cloud?.url ?? (await ctx.runQuery(internal.media.rowOf, { id }))?.cloud?.url; // moved meanwhile
  if (!url) return null;
  const res = await fetch(url);
  return res.ok ? await res.blob() : null;
}

/** The facts as the quality checks use them (rotation narrowed). */
export function factsOf(u: Pick<Doc<"uploads">, "media"> | null | undefined): MediaFacts | undefined {
  const m = u?.media;
  if (!m) return undefined;
  return { ...m, rotation: ([0, 90, 180, 270].includes(m.rotation) ? m.rotation : 0) as MediaFacts["rotation"], container: m.container === "mov" ? "mov" : "mp4" };
}

// ---------- registering ----------

/** A file already on Cloudinary (uploaded by the server, or by the browser and checked with the Admin API). */
export const registerCloud = internalMutation({
  args: {
    userId: v.id("users"),
    contentType: v.string(),
    size: v.number(),
    cloud: cloudValidator,
    format: v.optional(v.string()),
    contentHash: v.optional(v.string()),
    facts: v.optional(factsValidator),
    inspected: v.optional(v.boolean()), // facts were looked for (absent facts = unreadable)
  },
  handler: async (ctx, a): Promise<Doc<"uploads">> => {
    const now = Date.now();
    const id = await ctx.db.insert("uploads", {
      userId: a.userId,
      contentType: a.contentType,
      size: a.size,
      createdAt: now,
      cloud: a.cloud,
      ...(a.format ? { format: a.format } : {}),
      ...(a.contentHash ? { contentHash: a.contentHash } : {}),
      ...(a.inspected ? { inspectedAt: now, ...(a.facts ? { media: a.facts } : { unreadable: true }) } : {}),
    });
    return (await ctx.db.get(id))!;
  },
});

/** A file kept in Convex storage (no Cloudinary keys): same row, with storageId. */
export const registerStored = internalMutation({
  args: {
    userId: v.id("users"),
    storageId: v.id("_storage"),
    contentType: v.string(),
    contentHash: v.optional(v.string()),
    facts: v.optional(factsValidator),
    inspected: v.optional(v.boolean()),
  },
  handler: async (ctx, a): Promise<Doc<"uploads">> => {
    const meta = await ctx.db.system.get(a.storageId);
    if (!meta) fail("NOT_FOUND", "The stored file is missing. Send it again.");
    const now = Date.now();
    const id = await ctx.db.insert("uploads", {
      userId: a.userId,
      storageId: a.storageId,
      contentType: a.contentType,
      size: meta.size,
      createdAt: now,
      contentHash: a.contentHash ?? meta.sha256,
      ...(a.inspected ? { inspectedAt: now, ...(a.facts ? { media: a.facts } : { unreadable: true }) } : {}),
    });
    await afterUpload(ctx, id, a.contentType, { inspected: a.inspected });
    return (await ctx.db.get(id))!;
  },
});

export const DAILY_UPLOADS = 50;

/** Uploads per user per day (every way in counts). */
export async function underDailyUploads(ctx: QueryCtx | MutationCtx, userId: Id<"users">) {
  const today = await ctx.db.query("uploads").withIndex("by_user", (q) => q.eq("userId", userId).gt("createdAt", Date.now() - 86_400_000)).take(DAILY_UPLOADS);
  if (today.length >= DAILY_UPLOADS) fail("LIMIT", `You can upload up to ${DAILY_UPLOADS} images or videos a day.`);
}

export const checkDailyUploads = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    await underDailyUploads(ctx, userId);
    return true;
  },
});

/** After a row for a file in Convex storage is inserted: videos are inspected there first, then the file is moved. */
export async function afterUpload(ctx: MutationCtx, mediaId: Id<"uploads">, contentType: string, o: { inspected?: boolean } = {}) {
  if (isVideoType(contentType) && !o.inspected) await ctx.scheduler.runAfter(0, internal.media.inspect, { mediaId });
  else await ctx.scheduler.runAfter(0, internal.mediaNode.offload, { mediaId });
}

/** Reads only the bytes asked for (HTTP ranges), so a large video on Cloudinary is never loaded whole here. */
export function rangeReader(url: string, size: number): ByteReader {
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
  args: { mediaId: v.id("uploads") },
  handler: async (ctx, { mediaId }): Promise<MediaFacts | null> => {
    const u = await ctx.runQuery(internal.media.rowOf, { id: mediaId });
    if (!live(u)) return null;
    const blob = u.storageId ? await ctx.storage.get(u.storageId) : null;
    const reader: ByteReader | null = blob
      ? { size: blob.size, read: async (o, n) => new Uint8Array(await blob.slice(o, Math.min(o + n, blob.size)).arrayBuffer()) }
      : u.cloud?.url
        ? rangeReader(u.cloud.url, u.size)
        : null;
    if (!reader) return null;
    let facts: MediaFacts | undefined;
    try {
      facts = await inspectMp4(reader);
    } catch {
      facts = undefined;
    }
    await ctx.runMutation(internal.media.saveFacts, { mediaId, facts });
    return facts ?? null;
  },
});

export const saveFacts = internalMutation({
  args: { mediaId: v.id("uploads"), facts: v.optional(factsValidator) },
  handler: async (ctx, { mediaId, facts }) => {
    const row = await ctx.db.get(mediaId);
    if (!live(row)) return;
    await ctx.db.patch(row._id, facts ? { media: facts, inspectedAt: Date.now(), unreadable: undefined } : { inspectedAt: Date.now(), unreadable: true });
    if (row.storageId && !row.cloud) await ctx.scheduler.runAfter(0, internal.mediaNode.offload, { mediaId });
  },
});

// ---------- moving out of Convex storage (the upload itself is in mediaNode.ts) ----------

/** The file is on Cloudinary: remember where and delete the Convex copy. False when the media was deleted meanwhile. */
export const saveCloud = internalMutation({
  args: { mediaId: v.id("uploads"), cloud: cloudValidator, format: v.optional(v.string()) },
  handler: async (ctx, { mediaId, cloud, format }): Promise<boolean> => {
    const row = await ctx.db.get(mediaId);
    if (!live(row)) return false;
    if (row.storageId && (await ctx.db.system.get(row.storageId))) await ctx.storage.delete(row.storageId);
    await ctx.db.patch(row._id, { cloud, storageId: undefined, offloadError: undefined, ...(format ? { format } : {}) });
    return true;
  },
});

export const offloadFailed = internalMutation({
  args: { mediaId: v.id("uploads"), error: v.string() },
  handler: async (ctx, { mediaId, error }) => {
    const row = await ctx.db.get(mediaId);
    if (row) await ctx.db.patch(row._id, { offloadTries: (row.offloadTries ?? 0) + 1, offloadError: error.slice(0, 300) });
  },
});

/** Media still in Convex storage (newest first), skipping ones that just arrived (their own move is under way). */
export const pendingOffload = internalQuery({
  args: { limit: v.number() },
  handler: async (ctx, { limit }): Promise<Id<"uploads">[]> => {
    const settled = Date.now() - 5 * 60_000;
    const rows = await ctx.db.query("uploads").withIndex("by_created", (q) => q.lt("createdAt", settled)).order("desc").take(300);
    return rows.filter((u) => live(u) && u.storageId && !u.cloud && (u.offloadTries ?? 0) < MAX_OFFLOAD_TRIES).slice(0, limit).map((u) => u._id);
  },
});

// ---------- how long a file is kept ----------

/** Every id a post or draft may hold for this media (its row id, and the storage id older posts used). */
const idsOf = (u: Doc<"uploads">): MediaId[] => (u.storageId ? [u._id, u.storageId] : [u._id]);

/** Why a post still needs its media, or null when it is final (posted, cancelled, an old failure or reminder). */
export function postNeeds(p: Pick<Doc<"publishes">, "status" | "mode" | "at" | "createdAt" | "finishedAt">, now = Date.now()): string | null {
  if (p.status === "scheduled" || p.status === "posting") return p.status;
  const at = p.at ?? p.createdAt;
  if (p.mode === "reminder" && (p.status === "due" || p.status === "posted") && at > now - REMINDER_KEEP_MS) return "reminder";
  if (p.status === "due") return at > now - REMINDER_KEEP_MS ? "reminder" : null;
  if (p.status === "failed" && (p.finishedAt ?? p.createdAt) > now - FAILED_KEEP_MS) return "retry";
  return null;
}

/** Does a post or draft still need this media? */
export async function stillNeeded(ctx: QueryCtx | MutationCtx, u: Doc<"uploads">, now = Date.now()): Promise<boolean> {
  for (const id of idsOf(u)) {
    const posts = await ctx.db.query("publishes").withIndex("by_image", (q) => q.eq("imageId", id)).take(200);
    if (posts.some((p) => postNeeds(p, now))) return true;
    const drafts = await ctx.db.query("postDrafts").withIndex("by_image", (q) => q.eq("imageId", id)).take(50);
    if (drafts.some((d) => d.updatedAt > now - DRAFT_KEEP_MS)) return true;
    const yt = await ctx.db.query("drafts").withIndex("by_video", (q) => q.eq("youtube.videoId", id)).take(50);
    if (yt.some((d) => d._creationTime > now - DRAFT_KEEP_MS)) return true;
  }
  return false;
}

/**
 * Deletes the file (Convex storage now, Cloudinary via mediaNode.destroy with retries), marks the row deleted (no
 * link, publicId kept for the log) and takes the media off every post and draft that still points at it.
 */
export async function dropMedia(ctx: MutationCtx, u: Doc<"uploads">, why: string) {
  if (u.status === "deleted") return;
  const now = Date.now();
  if (u.storageId && (await ctx.db.system.get(u.storageId))) await ctx.storage.delete(u.storageId);
  if (u.cloud) await ctx.scheduler.runAfter(0, internal.mediaNode.destroy, { mediaId: u._id, publicId: u.cloud.publicId, resourceType: u.cloud.resourceType });
  for (const id of idsOf(u)) {
    for (const p of await ctx.db.query("publishes").withIndex("by_image", (q) => q.eq("imageId", id)).take(200)) {
      await ctx.db.patch(p._id, { imageId: undefined, mediaRemovedAt: now });
    }
    for (const d of await ctx.db.query("postDrafts").withIndex("by_image", (q) => q.eq("imageId", id)).take(50)) await ctx.db.patch(d._id, { imageId: undefined });
    for (const d of await ctx.db.query("drafts").withIndex("by_video", (q) => q.eq("youtube.videoId", id)).take(50)) {
      if (d.youtube) await ctx.db.patch(d._id, { youtube: { ...d.youtube, videoId: undefined } });
    }
  }
  await ctx.db.patch(u._id, { status: "deleted", deletedAt: now, storageId: undefined, ...(u.cloud ? { cloud: { ...u.cloud, url: "" } } : {}) });
  console.log(JSON.stringify({ ev: "media-delete", mediaId: u._id, why, cloud: !!u.cloud, bytes: u.size }));
}

/** A post with this media went out or was cancelled: delete the file now unless something else still needs it. */
export async function releaseLater(ctx: MutationCtx, id: MediaId | undefined) {
  if (id) await ctx.scheduler.runAfter(0, internal.media.release, { id });
}

export const release = internalMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }): Promise<boolean> => {
    const row = await mediaRow(ctx, id);
    if (!live(row) || (await stillNeeded(ctx, row))) return false;
    await dropMedia(ctx, row, "post finished");
    return true;
  },
});

/**
 * Hourly: deletes media older than UNUSED_KEEP_MS that nothing needs any more (posted, cancelled, old failures and
 * reminders, stale drafts, never used), and purges deleted rows after DELETED_ROW_KEEP_MS.
 */
export const sweep = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor }): Promise<{ dropped: number; purged: number }> => {
    const now = Date.now();
    const page = await ctx.db
      .query("uploads")
      .withIndex("by_created", (q) => q.lt("createdAt", now - UNUSED_KEEP_MS))
      .paginate({ cursor: cursor ?? null, numItems: 50 });
    let dropped = 0;
    let purged = 0;
    for (const u of page.page) {
      if (u.status === "deleted") {
        if ((u.deletedAt ?? 0) < now - DELETED_ROW_KEEP_MS) {
          await ctx.db.delete(u._id);
          purged++;
        }
        continue;
      }
      if (await stillNeeded(ctx, u, now)) continue;
      await dropMedia(ctx, u, "cleanup");
      dropped++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.media.sweep, { cursor: page.continueCursor });
    return { dropped, purged };
  },
});

export const destroyFailed = internalMutation({
  args: { mediaId: v.id("uploads") },
  handler: async (ctx, { mediaId }) => {
    const row = await ctx.db.get(mediaId);
    if (row) await ctx.db.patch(mediaId, { destroyTries: (row.destroyTries ?? 0) + 1 });
  },
});

/** The user's media right now (for the storage report): files kept, bytes, and how many are still in Convex. */
export const storageOf = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const rows = await ctx.db.query("uploads").withIndex("by_user", (q) => q.eq("userId", userId)).take(1000);
    const kept = rows.filter(live);
    return {
      files: kept.length,
      images: kept.filter((u) => !isVideoType(u.contentType)).length,
      videos: kept.filter((u) => isVideoType(u.contentType)).length,
      bytes: kept.reduce((n, u) => n + u.size, 0),
      inConvexStorage: kept.filter((u) => u.storageId).length,
      deletedLast30Days: rows.filter((u) => u.status === "deleted").length,
      oldestKeptAt: kept.length ? Math.min(...kept.map((u) => u.createdAt)) : null,
    };
  },
});
