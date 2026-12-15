"use node";

// Moves post media from Convex storage to Cloudinary (Node: a video up to 100 MB is held in memory once) and deletes
// it there when convex/media.ts decides nothing needs it. Without Cloudinary keys (tests, local dev) files simply
// stay in Convex storage and everything still works.
import { v } from "convex/values";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { cloudinaryConfig, destroyAsset, uploadAsset } from "../lib/media/cloudinary";
import { isVideoType } from "../lib/social/post";

/** Moves one upload to Cloudinary and returns its new link; null when it stays in Convex (no keys, gone, or failed). */
export async function offloadNow(ctx: ActionCtx, storageId: Id<"_storage">, file?: Blob): Promise<string | null> {
  const cfg = cloudinaryConfig();
  if (!cfg) return null;
  const row = await ctx.runQuery(internal.media.uploadByStorage, { storageId });
  if (!row) return null;
  if (row.cloud) return row.cloud.url;
  const blob = file ?? (await ctx.storage.get(storageId));
  if (!blob) {
    await ctx.runMutation(internal.media.offloadFailed, { storageId, error: "The file is no longer in Convex storage." });
    return null;
  }
  const resourceType = isVideoType(row.contentType) ? "video" : "image";
  const publicId = `necro/${row.userId}/${storageId}`;
  let asset;
  try {
    asset = await uploadAsset(cfg, blob, { resourceType, publicId });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.warn(JSON.stringify({ ev: "media-offload", ok: false, storageId, bytes: blob.size, error }));
    await ctx.runMutation(internal.media.offloadFailed, { storageId, error });
    return null;
  }
  const kept = await ctx.runMutation(internal.media.saveCloud, {
    storageId,
    cloud: { publicId: asset.publicId, url: asset.url, resourceType: asset.resourceType },
  });
  if (!kept) {
    // The upload was deleted while it was being moved: do not leave the copy behind.
    await destroyAsset(cfg, asset).catch(() => {});
    return null;
  }
  console.log(JSON.stringify({ ev: "media-offload", ok: true, storageId, bytes: asset.bytes, resourceType }));
  return asset.url;
}

export const offload = internalAction({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }): Promise<string | null> => await offloadNow(ctx, storageId),
});

/** Every 30 minutes: retries uploads whose move failed (a few per run, one at a time). */
export const offloadPending = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    if (!cloudinaryConfig()) return 0;
    const ids = await ctx.runQuery(internal.media.pendingOffload, { limit: 10 });
    let moved = 0;
    for (const id of ids) if (await offloadNow(ctx, id)) moved++;
    return moved;
  },
});

export const destroy = internalAction({
  args: { publicId: v.string(), resourceType: v.union(v.literal("image"), v.literal("video")) },
  handler: async (_ctx, a) => {
    const cfg = cloudinaryConfig();
    if (!cfg) return;
    try {
      await destroyAsset(cfg, a);
    } catch (e) {
      console.warn(JSON.stringify({ ev: "media-destroy", ok: false, publicId: a.publicId, error: e instanceof Error ? e.message : String(e) }));
      throw e;
    }
  },
});
