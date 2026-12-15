// Media inspection: after a video is uploaded, Necro reads its real resolution, length, frame rate and audio
// from the file and stores them on the upload. Quality checks and Shorts rules use these facts, never guesses.
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { inspectMp4, type ByteReader, type MediaFacts } from "../lib/media/mp4";
import { isVideoType } from "../lib/social/post";

/** Called right after an upload row is inserted: videos are inspected in the background. */
export async function inspectLater(ctx: MutationCtx, storageId: Id<"_storage">, contentType: string) {
  if (isVideoType(contentType)) await ctx.scheduler.runAfter(0, internal.media.inspect, { storageId });
}

export const inspect = internalAction({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }): Promise<MediaFacts | null> => {
    const blob = await ctx.storage.get(storageId);
    if (!blob) return null;
    const reader: ByteReader = { size: blob.size, read: async (o, n) => new Uint8Array(await blob.slice(o, Math.min(o + n, blob.size)).arrayBuffer()) };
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
    const row = await ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique();
    if (!row) return;
    await ctx.db.patch(row._id, facts ? { media: facts, inspectedAt: Date.now(), unreadable: undefined } : { inspectedAt: Date.now(), unreadable: true });
  },
});

export const uploadFor = internalQuery({
  args: { userId: v.id("users"), storageId: v.id("_storage") },
  handler: async (ctx, { userId, storageId }): Promise<Doc<"uploads"> | null> => {
    const u = await ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique();
    return u && u.userId === userId ? u : null;
  },
});

/** The facts as the quality checks use them (rotation narrowed). */
export function factsOf(u: Pick<Doc<"uploads">, "media"> | null | undefined): MediaFacts | undefined {
  const m = u?.media;
  if (!m) return undefined;
  return { ...m, rotation: ([0, 90, 180, 270].includes(m.rotation) ? m.rotation : 0) as MediaFacts["rotation"], container: m.container === "mov" ? "mov" : "mp4" };
}
