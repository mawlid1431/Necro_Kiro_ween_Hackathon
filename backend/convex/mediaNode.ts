"use node";

// Post media on Cloudinary, the Node side (a video up to MAX_VIDEO_BYTES is held in memory once):
// - storeMedia: a checked file goes straight to Cloudinary and gets its media row (MCP chunks, videoUrl, images); the
//   same file sent again by the same user is the media it already has (not uploaded twice).
// - offload: a file that came through Convex storage (upload links) moves to Cloudinary; the Convex copy goes.
// - browser uploads: a one-off signed upload for one public_id, then the server reads the result back from the Admin
//   API (never trusting the browser's word) before it becomes media.
// - destroy: deletes on Cloudinary and checks the asset is really gone, retried with backoff, then by the cleanup
//   cron until confirmed; a failed delete never affects posting.
// Without Cloudinary keys (tests, local dev) files stay in Convex storage and everything still works.
import { v } from "convex/values";
import { ConvexError } from "convex/values";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { cloudinaryExpected, folderFor, usageUnder, type CloudMeta } from "../lib/media/cloudinary";
import { usageUnder as imagekitUsage } from "../lib/media/imagekit";
import { anyStore, cloudField, configs, destroyConfirmed, discard, providerOfUploadId, readBack, ticketsFor, uploadWithFallback, type Tickets } from "../lib/media/store";
import { inspectMp4, type MediaFacts } from "../lib/media/mp4";
import { IMAGE_TYPES, isVideoType, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, VIDEO_TYPES } from "../lib/social/post";
import { live, rangeReader } from "./media";

const MAX_DESTROY_TRIES = 5;
const randomName = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);

/** Facts from Cloudinary when Necro's own MP4 reader had none (e.g. WebM). */
export function factsFromCloud(meta: CloudMeta, format?: string): MediaFacts | undefined {
  if (!meta.width || !meta.height || !meta.durationSec) return undefined;
  return {
    width: meta.width,
    height: meta.height,
    rotation: 0,
    durationSec: meta.durationSec,
    fps: meta.fps,
    hasAudio: meta.hasAudio ?? false,
    container: (format ?? meta.format) === "mov" ? "mov" : "mp4",
  };
}

/**
 * A checked file goes to Cloudinary (necro/posts/<userId>/<random>) and becomes the user's media. Without Cloudinary
 * keys it is kept in Convex storage instead. Returns the media row and its link.
 */
export async function storeMedia(
  ctx: ActionCtx,
  a: { userId: Id<"users">; file: Blob; contentType: string; facts?: MediaFacts; inspected?: boolean; contentHash?: string },
): Promise<{ row: Doc<"uploads">; url: string | null; provider?: string }> {
  if (a.contentHash) {
    const same = await ctx.runMutation(internal.media.reuseSameFile, { userId: a.userId, contentHash: a.contentHash });
    if (same) {
      console.log(JSON.stringify({ ev: "media-store", mediaId: same._id, reused: true }));
      return { row: same, url: await ctx.runQuery(internal.media.urlOf, { id: same._id }), provider: same.cloud ? (same.cloud.provider ?? "cloudinary") : "convex" };
    }
  }
  if (!anyStore()) {
    if (cloudinaryExpected()) {
      throw new ConvexError({
        code: "NOT_CONFIGURED",
        message: "No media store is configured (Cloudinary or ImageKit keys). Post media cannot be stored.",
      });
    }
    console.warn(JSON.stringify({ ev: "media-store", cloudinary: false, fallback: "convex-storage" }));
    const storageId = await ctx.storage.store(new Blob([a.file], { type: a.contentType }));
    const row = await ctx.runMutation(internal.media.registerStored, {
      userId: a.userId,
      storageId,
      contentType: a.contentType,
      contentHash: a.contentHash,
      facts: a.facts,
      inspected: a.inspected,
    });
    return { row, url: await ctx.storage.getUrl(storageId), provider: "convex" };
  }
  const resourceType = isVideoType(a.contentType) ? "video" : "image";
  const asset = await uploadWithFallback(a.file, { resourceType, base: `${folderFor(a.userId)}/${randomName()}`, contentType: a.contentType });
  const facts = a.facts ?? (resourceType === "video" ? factsFromCloud(asset.meta) : undefined);
  try {
    const row = await ctx.runMutation(internal.media.registerCloud, {
      userId: a.userId,
      contentType: a.contentType,
      size: asset.bytes,
      cloud: cloudField(asset),
      format: asset.meta.format,
      contentHash: a.contentHash,
      facts,
      inspected: resourceType === "video" ? true : a.inspected,
    });
    console.log(JSON.stringify({ ev: "media-store", mediaId: row._id, bytes: asset.bytes, resourceType, provider: asset.provider }));
    return { row, url: asset.url, provider: asset.provider ?? "cloudinary" };
  } catch (e) {
    await discard(asset);
    throw e;
  }
}

/** Moves one file from Convex storage to Cloudinary; returns its link, or null when it stays (no keys, gone, failed). */
export async function offloadNow(ctx: ActionCtx, mediaId: Id<"uploads">, file?: Blob): Promise<string | null> {
  if (!anyStore()) return null;
  const row = await ctx.runQuery(internal.media.rowOf, { id: mediaId });
  if (!live(row)) return null;
  if (row.cloud) return row.cloud.url;
  const blob = file ?? (row.storageId ? await ctx.storage.get(row.storageId) : null);
  if (!blob) {
    await ctx.runMutation(internal.media.offloadFailed, { mediaId, error: "The file is no longer in Convex storage." });
    return null;
  }
  const resourceType = isVideoType(row.contentType) ? "video" : "image";
  let asset;
  try {
    asset = await uploadWithFallback(blob, { resourceType, base: `${folderFor(row.userId)}/${row._id}`, contentType: row.contentType });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.warn(JSON.stringify({ ev: "media-offload", ok: false, mediaId, bytes: blob.size, error }));
    await ctx.runMutation(internal.media.offloadFailed, { mediaId, error });
    return null;
  }
  const kept = await ctx.runMutation(internal.media.saveCloud, { mediaId, cloud: cloudField(asset), format: asset.meta.format });
  if (!kept) {
    await discard(asset); // deleted while it was being moved: leave no copy
    return null;
  }
  console.log(JSON.stringify({ ev: "media-offload", ok: true, mediaId, bytes: asset.bytes, resourceType, provider: asset.provider }));
  return asset.url;
}

export const offload = internalAction({
  args: { mediaId: v.id("uploads") },
  handler: async (ctx, { mediaId }): Promise<string | null> => await offloadNow(ctx, mediaId),
});

/** Every 30 minutes: retries files whose move out of Convex storage failed (a few per run, one at a time). */
export const offloadPending = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    if (!anyStore()) return 0;
    const ids = await ctx.runQuery(internal.media.pendingOffload, { limit: 10 });
    let moved = 0;
    for (const id of ids) if (await offloadNow(ctx, id)) moved++;
    return moved;
  },
});

type Target = { mediaId?: Id<"uploads">; publicId: string; resourceType: "image" | "video"; provider?: "imagekit" };

/** One delete on the store that holds it, then a read-back: true once confirmed gone (and the row marked deleted). */
async function destroyOnce(ctx: ActionCtx, a: Target, attempt: number): Promise<boolean> {
  try {
    await destroyConfirmed(a);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (a.mediaId) await ctx.runMutation(internal.media.destroyFailed, { mediaId: a.mediaId, error });
    console.warn(JSON.stringify({ ev: "media-destroy", ok: false, publicId: a.publicId, provider: a.provider ?? "cloudinary", attempt, error }));
    return false;
  }
  if (a.mediaId) await ctx.runMutation(internal.media.cleaned, { mediaId: a.mediaId });
  console.log(JSON.stringify({ ev: "media-destroy", ok: true, publicId: a.publicId, provider: a.provider ?? "cloudinary", attempt }));
  return true;
}

/** Deletes on Cloudinary. Retried 1, 2, 4 and 8 minutes later; after that the cleanup cron keeps trying. */
export const destroy = internalAction({
  args: {
    mediaId: v.optional(v.id("uploads")),
    publicId: v.string(),
    resourceType: v.union(v.literal("image"), v.literal("video")),
    provider: v.optional(v.literal("imagekit")),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const attempt = a.attempt ?? 1;
    if (!anyStore() || (await destroyOnce(ctx, a, attempt))) return;
    if (attempt < MAX_DESTROY_TRIES) await ctx.scheduler.runAfter(60_000 * 2 ** (attempt - 1), internal.mediaNode.destroy, { ...a, attempt: attempt + 1 });
  },
});

/** Every 30 minutes: media whose Cloudinary delete is still not confirmed is tried again (one try each). */
export const cleanupPending = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    if (!anyStore()) return 0;
    const pending = await ctx.runQuery(internal.media.pendingCleanup, { limit: 25 });
    let done = 0;
    for (const p of pending) if (await destroyOnce(ctx, p, MAX_DESTROY_TRIES + 1)) done++;
    return done;
  },
});

// ---------- the web app's uploads: browser → Cloudinary directly ----------

const fail = (message: string, code = "INVALID_INPUT") => new ConvexError({ code, message });

/** Step 1: a one-off signed upload for one file (null without Cloudinary keys: the app then uses Convex's upload URL). */
export const uploadTicket = action({
  args: { contentType: v.string(), size: v.number() },
  handler: async (ctx, { contentType, size }): Promise<Tickets | null> => {
    const userId = await ctx.runQuery(internal.users.currentId, {});
    if (!anyStore()) {
      if (cloudinaryExpected()) throw fail("No media store is configured. Post media cannot be uploaded.", "NOT_CONFIGURED");
      return null; // local/tests: the app falls back to Convex generateUploadUrl
    }
    const type = contentType.toLowerCase();
    const video = isVideoType(type);
    if (!(video || (IMAGE_TYPES as readonly string[]).includes(type))) throw fail("Use a JPG or PNG image, or an MP4, MOV or WebM video.");
    if (size > (video ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) throw fail(video ? `Videos can be up to ${MAX_VIDEO_BYTES / 1_048_576} MB.` : "Images can be up to 8 MB.");
    await ctx.runQuery(internal.media.checkDailyUploads, { userId });
    return await ticketsFor({ userId, resourceType: video ? "video" : "image", contentType: type });
  },
});

const TYPE_OF: Record<string, string> = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" };

/** Step 2: the browser uploaded it; Necro reads it back from Cloudinary, checks it and makes it the user's media. */
export const registerBrowserUpload = action({
  args: { publicId: v.string(), resourceType: v.union(v.literal("image"), v.literal("video")) },
  handler: async (ctx, { publicId, resourceType }): Promise<{ mediaId: Id<"uploads">; url: string; contentType: string }> => {
    const userId = await ctx.runQuery(internal.users.currentId, {});
    if (!anyStore()) throw fail("Uploads are not set up.", "NOT_FOUND");
    if (!publicId.startsWith(`${folderFor(userId)}/`) || publicId.includes("..")) throw fail("That upload is not yours.", "NOT_FOUND");
    const asset = await readBack(providerOfUploadId(publicId), { publicId, resourceType });
    if (!asset) throw fail("The upload did not arrive. Try again.", "NOT_FOUND");
    const format = (asset.meta.format ?? "").toLowerCase();
    const contentType = TYPE_OF[format];
    const okType = !!contentType && (resourceType === "video" ? (VIDEO_TYPES as readonly string[]) : (IMAGE_TYPES as readonly string[])).includes(contentType);
    if (!okType || asset.bytes > (resourceType === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) {
      await discard(asset);
      throw fail(resourceType === "video" ? `Use an MP4, MOV or WebM video up to ${MAX_VIDEO_BYTES / 1_048_576} MB.` : "Use a JPG or PNG image up to 8 MB.");
    }
    const same = asset.etag ? await ctx.runMutation(internal.media.reuseSameFile, { userId, contentHash: asset.etag }) : null;
    const sameUrl = same ? await ctx.runQuery(internal.media.urlOf, { id: same._id }) : null;
    if (same && sameUrl && same.cloud?.publicId !== asset.publicId) {
      await discard(asset); // the same file is already here: keep one copy
      return { mediaId: same._id, url: sameUrl, contentType: same.contentType };
    }
    let facts: MediaFacts | undefined;
    if (resourceType === "video") {
      facts = format === "webm" ? undefined : await inspectMp4(rangeReader(asset.url, asset.bytes)).catch(() => undefined);
      facts ??= factsFromCloud(asset.meta, format);
    }
    const row = await ctx.runMutation(internal.media.registerCloud, {
      userId,
      contentType,
      size: asset.bytes,
      cloud: cloudField(asset),
      format,
      contentHash: asset.etag,
      facts,
      inspected: resourceType === "video",
    });
    return { mediaId: row._id, url: asset.url, contentType };
  },
});

// ---------- how much is stored ----------

type Kept = {
  files: number;
  images: number;
  videos: number;
  bytes: number;
  inConvexStorage: number;
  inLibrary: number;
  cleanupPending: number;
  deletedLast30Days: number;
  lifecycle: Record<string, number>;
  oldestKeptAt: number | null;
};
type StorageReport = { kept: Kept & { mb: number }; cloudinary: Record<string, unknown> | null; imagekit: Record<string, unknown> | null; rule: string };

/** For the MCP tool get_media_storage and Settings: what Necro keeps for this user, and what Cloudinary holds. */
export const storageReport = action({
  args: { secret: v.optional(v.string()), userId: v.optional(v.id("users")), keyId: v.optional(v.union(v.id("apiKeys"), v.id("mcpGrants"))) },
  handler: async (ctx, a): Promise<StorageReport> => {
    let userId: Id<"users">;
    if (a.secret && a.userId && a.keyId) {
      await ctx.runQuery(api.mcpWrite.assertReadKey, { secret: a.secret, userId: a.userId, keyId: a.keyId });
      userId = a.userId;
    } else userId = await ctx.runQuery(internal.users.currentId, {});
    const necro: Kept = await ctx.runQuery(internal.media.storageOf, { userId });
    const cfgs = configs();
    const mb = (b: number) => Math.round((b / 1_048_576) * 10) / 10;
    let cloudinary: Record<string, unknown> | null = null;
    let imagekit: Record<string, unknown> | null = null;
    if (cfgs.imagekit) {
      try {
        const u = await imagekitUsage(cfgs.imagekit, folderFor(userId));
        imagekit = { ...u, mb: mb(u.bytes), folder: `${folderFor(userId)}/`, role: "fallback when Cloudinary can't take a file" };
      } catch (e) {
        imagekit = { error: e instanceof Error ? e.message : String(e) };
      }
    }
    if (cfgs.cloudinary) {
      try {
        const u = await usageUnder(cfgs.cloudinary, folderFor(userId));
        cloudinary = { ...u, mb: mb(u.bytes), folder: `${folderFor(userId)}/` };
      } catch (e) {
        cloudinary = { error: e instanceof Error ? e.message : String(e) };
      }
    }
    return {
      kept: { ...necro, mb: mb(necro.bytes) },
      cloudinary,
      imagekit,
      rule:
        "Media is kept only while something needs it: media you keep in your library, scheduled posts, posts still going out (until the platform confirms), " +
        "reminders until 48 hours after they were due, failed posts for 7 days, drafts touched in the last 14 days, and unused uploads for 24 hours. " +
        "Then it is deleted from Cloudinary or ImageKit (whichever holds it), and the delete is checked until the store confirms it.",
    };
  },
});
