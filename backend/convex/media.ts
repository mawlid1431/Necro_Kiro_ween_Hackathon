// Post media (images, and videos for YouTube/TikTok/LinkedIn): where each file lives, its real facts, and how long
// it is kept.
//
// A media id is an `uploads` row id (older posts may still hold the Convex storage id of their file; every lookup
// here takes either). New files go straight to Cloudinary (mediaNode.storeMedia, or a signed browser upload); only
// the upload-link flows pass through Convex storage, and mediaNode.offload moves those out at once.
//
// A file is kept only while something needs it (stillNeeded): media the user keeps in their library, a scheduled or
// posting post (posting includes "the platform is still processing it"), a reminder until 48 hours after it was due,
// a failed post for 7 days (it can be retried), a draft touched in the last 14 days, and an upload not used yet for
// 24 hours. When a post is confirmed posted or is cancelled, `release` deletes its file at once if nothing else needs
// it; the hourly `sweep` catches the rest. The same file sent twice by the same user is one media row (sameFile).
//
// Lifecycle of a file (lifecycleOf): uploading (still in Convex storage) → ready → scheduled → publishing → published
// → cleanup (Cloudinary delete pending; the row is no longer usable and the media is taken off the finished posts:
// "media removed after posting") → deleted (Cloudinary confirmed the asset is gone; a log line, purged after 30 days).
// A Cloudinary delete is retried with backoff and then by the half-hourly cleanup cron until it is confirmed.
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { inspectMp4, type ByteReader, type MediaFacts } from "../lib/media/mp4";
import { isVideoType } from "../lib/social/post";
import { fail, requireUser } from "./lib/auth";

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
/** After MAX_OFFLOAD_TRIES failures, wait this long then allow another batch of tries (never abandon a Cloudinary-configured deploy). */
export const OFFLOAD_RETRY_AFTER_MS = 30 * 60_000;
/** A Cloudinary delete not confirmed after this long is retried by the cleanup cron (its own retries span ~15 minutes). */
export const CLEANUP_RETRY_AFTER_MS = 30 * 60_000;

const cloudValidator = v.object({
  publicId: v.string(),
  url: v.string(),
  resourceType: v.union(v.literal("image"), v.literal("video")),
  provider: v.optional(v.literal("imagekit")), // absent = Cloudinary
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

// ---------- finding media ----------

/** The media row for an id of either kind (deleted rows included; see live()). */
export async function mediaRow(ctx: QueryCtx | MutationCtx, id: string | undefined | null): Promise<Doc<"uploads"> | null> {
  if (!id) return null;
  const row = ctx.db.normalizeId("uploads", id);
  if (row) return await ctx.db.get(row);
  const st = ctx.db.system.normalizeId("_storage", id);
  return st ? await ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", st)).unique() : null;
}

/** Usable media: not being cleaned up or deleted. */
export const live = (u: Doc<"uploads"> | null | undefined): u is Doc<"uploads"> => !!u && (u.status ?? "ready") === "ready";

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

/** The user's usable media with exactly this content (same hash): the same file is stored and uploaded once. */
export async function sameFileRow(ctx: QueryCtx | MutationCtx, userId: Id<"users">, contentHash: string | undefined): Promise<Doc<"uploads"> | null> {
  if (!contentHash) return null;
  const rows = await ctx.db.query("uploads").withIndex("by_user_hash", (q) => q.eq("userId", userId).eq("contentHash", contentHash)).take(20);
  return rows.find(live) ?? null;
}

/** The same file sent again: its media, counted as uploaded now (so it gets a fresh 24 hours to be used). */
export const reuseSameFile = internalMutation({
  args: { userId: v.id("users"), contentHash: v.string() },
  handler: async (ctx, { userId, contentHash }): Promise<Doc<"uploads"> | null> => {
    const row = await sameFileRow(ctx, userId, contentHash);
    if (!row) return null;
    await ctx.db.patch(row._id, { createdAt: Date.now() });
    return (await ctx.db.get(row._id))!;
  },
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

/**
 * A file that arrived in Convex storage and has no row yet: when the user already has the same file, the new copy is
 * deleted and their existing media is returned (counted as uploaded now); otherwise null.
 */
export async function reuseInsteadOf(ctx: MutationCtx, userId: Id<"users">, storageId: Id<"_storage">, contentHash: string | undefined): Promise<Doc<"uploads"> | null> {
  const same = await sameFileRow(ctx, userId, contentHash);
  if (!same || same.storageId === storageId) return null;
  await ctx.storage.delete(storageId);
  await ctx.db.patch(same._id, { createdAt: Date.now() });
  return (await ctx.db.get(same._id))!;
}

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
    const same = await reuseInsteadOf(ctx, a.userId, a.storageId, a.contentHash ?? meta.sha256);
    if (same) return same;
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
    if (!row) return;
    const tries = (row.offloadTries ?? 0) + 1;
    await ctx.db.patch(row._id, { offloadTries: tries, offloadError: error.slice(0, 300) });
    // Exhausted this batch: cool down, then clear the counter so the cron can try again. Without this,
    // a transient Cloudinary outage would leave the file in Convex storage forever.
    if (tries >= MAX_OFFLOAD_TRIES) {
      console.warn(JSON.stringify({ ev: "media-offload", ok: false, mediaId, tries, retryAfterMs: OFFLOAD_RETRY_AFTER_MS, error: error.slice(0, 120) }));
      await ctx.scheduler.runAfter(OFFLOAD_RETRY_AFTER_MS, internal.media.resetOffloadTries, { mediaId });
    }
  },
});

/** Clears a spent offload counter so pendingOffload can pick the row up again. */
export const resetOffloadTries = internalMutation({
  args: { mediaId: v.id("uploads") },
  handler: async (ctx, { mediaId }) => {
    const row = await ctx.db.get(mediaId);
    if (!live(row) || row.cloud || !row.storageId) return;
    await ctx.db.patch(mediaId, { offloadTries: 0 });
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

/** Does the user's library, a post or a draft still need this media? */
export async function stillNeeded(ctx: QueryCtx | MutationCtx, u: Doc<"uploads">, now = Date.now()): Promise<boolean> {
  if (u.kept) return true;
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
 * Deletes the file (Convex storage now, Cloudinary via mediaNode.destroy, which marks the row "deleted" once Cloudinary
 * confirms), makes the row unusable at once (no link, publicId kept for the delete and the log) and takes the media off
 * every post and draft that still points at it.
 */
export async function dropMedia(ctx: MutationCtx, u: Doc<"uploads">, why: string) {
  if (!live(u)) return;
  const now = Date.now();
  if (u.storageId && (await ctx.db.system.get(u.storageId))) await ctx.storage.delete(u.storageId);
  if (u.cloud) {
    await ctx.scheduler.runAfter(0, internal.mediaNode.destroy, {
      mediaId: u._id,
      publicId: u.cloud.publicId,
      resourceType: u.cloud.resourceType,
      provider: u.cloud.provider,
    });
  }
  for (const id of idsOf(u)) {
    for (const p of await ctx.db.query("publishes").withIndex("by_image", (q) => q.eq("imageId", id)).take(200)) {
      await ctx.db.patch(p._id, { imageId: undefined, mediaRemovedAt: now });
    }
    for (const d of await ctx.db.query("postDrafts").withIndex("by_image", (q) => q.eq("imageId", id)).take(50)) await ctx.db.patch(d._id, { imageId: undefined });
    for (const d of await ctx.db.query("drafts").withIndex("by_video", (q) => q.eq("youtube.videoId", id)).take(50)) {
      if (d.youtube) await ctx.db.patch(d._id, { youtube: { ...d.youtube, videoId: undefined } });
    }
  }
  await ctx.db.patch(u._id, {
    status: u.cloud ? "cleanup" : "deleted",
    deletedAt: now,
    storageId: undefined,
    kept: undefined,
    ...(u.cloud ? { cloud: { ...u.cloud, url: "" } } : {}),
  });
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
      if (u.status === "cleanup") continue; // its Cloudinary delete is not confirmed yet (cleanupPending retries it)
      if (await stillNeeded(ctx, u, now)) continue;
      await dropMedia(ctx, u, "cleanup");
      dropped++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.media.sweep, { cursor: page.continueCursor });
    return { dropped, purged };
  },
});

export const destroyFailed = internalMutation({
  args: { mediaId: v.id("uploads"), error: v.optional(v.string()) },
  handler: async (ctx, { mediaId, error }) => {
    const row = await ctx.db.get(mediaId);
    if (row) await ctx.db.patch(mediaId, { destroyTries: (row.destroyTries ?? 0) + 1, ...(error ? { cleanupError: error.slice(0, 300) } : {}) });
  },
});

/** Cloudinary confirmed the asset is gone: the cleanup is finished. Safe to call twice, or for a purged row. */
export const cleaned = internalMutation({
  args: { mediaId: v.id("uploads") },
  handler: async (ctx, { mediaId }) => {
    const row = await ctx.db.get(mediaId);
    if (row?.status === "cleanup") await ctx.db.patch(mediaId, { status: "deleted", cleanupError: undefined });
  },
});

/** Media whose Cloudinary delete is still not confirmed CLEANUP_RETRY_AFTER_MS after it started (oldest first). */
export const pendingCleanup = internalQuery({
  args: { limit: v.number() },
  handler: async (ctx, { limit }) => {
    const rows = await ctx.db
      .query("uploads")
      .withIndex("by_status", (q) => q.eq("status", "cleanup").lt("deletedAt", Date.now() - CLEANUP_RETRY_AFTER_MS))
      .take(limit);
    return rows
      .filter((u) => u.cloud)
      .map((u) => ({ mediaId: u._id, publicId: u.cloud!.publicId, resourceType: u.cloud!.resourceType, provider: u.cloud!.provider }));
  },
});

// ---------- the user's library: media kept on purpose ----------

/** Keep media in the library (never deleted automatically, even after its posts went out), or stop keeping it. */
export const setKept = mutation({
  args: { mediaId: v.string(), kept: v.boolean() },
  handler: async (ctx, { mediaId, kept }) => {
    const user = await requireUser(ctx);
    const row = await ownedMedia(ctx, user._id, mediaId);
    if (!row) fail("NOT_FOUND", "That image or video no longer exists.");
    await ctx.db.patch(row._id, { kept: kept || undefined });
    if (!kept) await releaseLater(ctx, row._id); // nothing else needs it: it goes now, like after a post
    return { mediaId: row._id, kept };
  },
});

/** The media the user keeps in their library, newest first, with links. */
export const library = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const rows = await ctx.db.query("uploads").withIndex("by_user", (q) => q.eq("userId", user._id)).order("desc").take(500);
    const out = [];
    for (const u of rows.filter((r) => live(r) && r.kept)) {
      out.push({ mediaId: u._id, url: await mediaUrl(ctx, u._id), contentType: u.contentType, size: u.size, createdAt: u.createdAt, facts: u.media ?? null });
    }
    return out;
  },
});

export type Lifecycle = "uploading" | "ready" | "scheduled" | "publishing" | "published" | "cleanup" | "deleted";

/** Where a file is in its life (see the top of this file), from its row and the posts that use it. */
export async function lifecycleOf(ctx: QueryCtx | MutationCtx, u: Doc<"uploads">): Promise<Lifecycle> {
  if (u.status === "deleted" || u.status === "cleanup") return u.status;
  if (u.storageId && !u.cloud) return "uploading";
  const posts = (await Promise.all(idsOf(u).map((id) => ctx.db.query("publishes").withIndex("by_image", (q) => q.eq("imageId", id)).take(200)))).flat();
  if (posts.some((p) => p.status === "posting")) return "publishing";
  if (posts.some((p) => p.status === "scheduled" || p.status === "due")) return "scheduled";
  if (posts.some((p) => p.status === "posted")) return "published";
  return "ready";
}

/** The user's media right now (for the storage report): files kept, bytes, where each is in its life. */
export const storageOf = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const rows = await ctx.db.query("uploads").withIndex("by_user", (q) => q.eq("userId", userId)).take(1000);
    const kept = rows.filter(live);
    const lifecycle: Record<Lifecycle, number> = { uploading: 0, ready: 0, scheduled: 0, publishing: 0, published: 0, cleanup: 0, deleted: 0 };
    for (const u of rows) lifecycle[await lifecycleOf(ctx, u)]++;
    return {
      files: kept.length,
      images: kept.filter((u) => !isVideoType(u.contentType)).length,
      videos: kept.filter((u) => isVideoType(u.contentType)).length,
      bytes: kept.reduce((n, u) => n + u.size, 0),
      inConvexStorage: kept.filter((u) => u.storageId).length,
      inLibrary: kept.filter((u) => u.kept).length,
      cleanupPending: lifecycle.cleanup,
      deletedLast30Days: lifecycle.deleted,
      lifecycle,
      oldestKeptAt: kept.length ? Math.min(...kept.map((u) => u.createdAt)) : null,
    };
  },
});
