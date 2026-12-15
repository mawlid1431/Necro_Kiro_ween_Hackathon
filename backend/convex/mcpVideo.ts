// MCP: a video sent to Necro through tool calls only, for assistants whose sandbox reaches Necro's MCP endpoint but not
// the storage host behind upload_post_video's uploadUrl. start_video_upload → upload_video_chunk (in order, base64,
// idempotent per index) → finish_video_upload (mcpVideoNode.finishVideoUpload joins, checks and stores the file).
// Public like mcpWrite.ts (the Next.js MCP route calls them), so every one re-checks MCP_SERVER_SECRET and a live
// write key owned by the user, and an upload is only ever visible to the user who started it. Nothing here posts.

import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { fail } from "./lib/auth";
import { hitLimit } from "./rateLimits";
import { audit, liveKey, mcpKeyId, writeKey } from "./mcpWrite";
import { MAX_UPLOADS_PER_DAY } from "./social";
import { factsOf, factsValidator, mediaUrl } from "./media";
import {
  CHUNK_BASE64_MAX,
  CHUNK_BYTES,
  CHUNK_CALLS_PER_HOUR,
  CLAIM_STALE_MS,
  MAX_OPEN_UPLOADS,
  UPLOAD_TTL_MS,
  VIDEO_NEXT,
  chunkCountFor,
  chunkSizeAt,
  chunkSizeError,
  decodeBase64Chunk,
  missingChunks,
  humanMb,
  totalBytesError,
  videoTypeOf,
  videoVerdict,
  type VideoType,
} from "../lib/media/videoUpload";
import { clip } from "../lib/text";

const keyed = { secret: v.string(), userId: v.id("users"), keyId: mcpKeyId };
const HOUR = 3_600_000;
/** Chunks deleted per transaction (16 × 512 KiB stays well inside Convex's per-mutation write limit). */
const PURGE_BATCH = 16;

const GONE = "No upload with that uploadId. Unfinished uploads are deleted 1 hour after start_video_upload: start again.";

/** The user's upload, still open for chunks or finishing. Another user's id, an unknown id and an expired one look alike. */
async function ownedUpload(ctx: QueryCtx | MutationCtx, userId: Id<"users">, uploadId: string): Promise<Doc<"videoUploads">> {
  const id = ctx.db.normalizeId("videoUploads", uploadId);
  const up = id ? await ctx.db.get(id) : null;
  if (!up || up.userId !== userId || up.expiresAt <= Date.now()) fail("NOT_FOUND", GONE);
  return up;
}

/** The daily upload cap (images and videos together) and the open-uploads cap. */
async function underUploadCaps(ctx: MutationCtx, userId: Id<"users">, chunked: boolean) {
  const today = await ctx.db
    .query("uploads")
    .withIndex("by_user", (q) => q.eq("userId", userId).gt("createdAt", Date.now() - 86_400_000))
    .take(MAX_UPLOADS_PER_DAY);
  if (today.length >= MAX_UPLOADS_PER_DAY) fail("LIMIT", `You can upload up to ${MAX_UPLOADS_PER_DAY} images and videos a day. Try again tomorrow.`);
  if (!chunked) return;
  let open = 0;
  for (const status of ["open", "assembling"] as const) {
    const rows = await ctx.db.query("videoUploads").withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", status)).take(MAX_OPEN_UPLOADS + 1);
    open += rows.filter((r) => r.expiresAt > Date.now()).length;
  }
  if (open >= MAX_OPEN_UPLOADS) {
    fail("LIMIT", `You already have ${MAX_OPEN_UPLOADS} unfinished video uploads. Finish one with finish_video_upload, or wait: each is deleted 1 hour after it started.`);
  }
}

/** What every video tool answers: the videoId, the real facts and what each platform will say. */
export async function videoResult(ctx: QueryCtx | MutationCtx, row: Doc<"uploads">) {
  const facts = factsOf(row);
  const verdict = videoVerdict(row.contentType as VideoType, facts);
  return {
    videoId: row.storageId,
    imageId: row.storageId,
    previewUrl: await mediaUrl(ctx, row.storageId),
    contentType: row.contentType,
    bytes: row.size,
    width: facts?.width ?? null,
    height: facts?.height ?? null,
    durationSec: facts?.durationSec ?? null,
    fps: facts?.fps ?? null,
    hasAudio: facts?.hasAudio ?? null,
    media: facts ? { ...facts, summary: verdict.summary } : null,
    checks: verdict.checks,
    ...(verdict.note ? { note: verdict.note } : {}),
    next: VIDEO_NEXT,
  };
}

/** Registers a checked video for the user, with the facts already read (so check_post_quality has them at once). */
async function insertVideo(
  ctx: MutationCtx,
  a: { userId: Id<"users">; storageId: Id<"_storage">; contentType: string; facts?: Doc<"uploads">["media"] },
): Promise<Doc<"uploads">> {
  const meta = await ctx.db.system.get(a.storageId);
  if (!meta) fail("NOT_FOUND", "The stored video is missing. Send it again.");
  const now = Date.now();
  const id = await ctx.db.insert("uploads", {
    userId: a.userId,
    storageId: a.storageId,
    contentType: a.contentType,
    size: meta.size,
    createdAt: now,
    contentHash: meta.sha256,
    inspectedAt: now,
    ...(a.facts ? { media: a.facts } : { unreadable: true }),
  });
  return (await ctx.db.get(id))!;
}

async function purgeFirst(ctx: MutationCtx, uploadId: Id<"videoUploads">) {
  const rows = await ctx.db.query("videoUploadChunks").withIndex("by_upload_index", (q) => q.eq("uploadId", uploadId)).take(PURGE_BATCH);
  for (const r of rows) await ctx.db.delete(r._id);
  if (rows.length === PURGE_BATCH) await ctx.scheduler.runAfter(0, internal.mcpVideo.purgeChunks, { uploadId });
}

// ---------- start_video_upload ----------

export const start = mutation({
  args: { ...keyed, fileName: v.string(), mimeType: v.string(), totalBytes: v.number(), sha256: v.string(), chunkSize: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const key = await writeKey(ctx, a.secret, a.userId, a.keyId);
    const type = videoTypeOf(a.mimeType);
    if (!type) {
      fail("INVALID_INPUT", `Only MP4, MOV or WebM videos can be posted: mimeType must be video/mp4, video/quicktime or video/webm (got ${clip(a.mimeType.trim(), 60) || "nothing"}).`);
    }
    const sizeError = totalBytesError(a.totalBytes);
    if (sizeError) fail("INVALID_INPUT", sizeError);
    const sha256 = a.sha256.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256)) fail("INVALID_INPUT", "sha256 must be the 64-character hex SHA-256 of the whole file (sha256sum or shasum -a 256 prints it).");
    const fileName = clip(a.fileName.replace(/[\u0000-\u001f\u007f]/g, "").trim(), 200);
    if (!fileName) fail("INVALID_INPUT", "Give the file's name, e.g. video.mp4.");
    const chunkSize = a.chunkSize ?? CHUNK_BYTES;
    const chunkError = chunkSizeError(chunkSize, a.totalBytes);
    if (chunkError) fail("INVALID_INPUT", chunkError);
    await underUploadCaps(ctx, a.userId, true);

    const now = Date.now();
    const chunkCount = chunkCountFor(a.totalBytes, chunkSize);
    const uploadId = await ctx.db.insert("videoUploads", {
      userId: a.userId,
      keyId: a.keyId,
      fileName,
      mimeType: type,
      totalBytes: a.totalBytes,
      sha256,
      chunkSize,
      chunkCount,
      got: [],
      status: "open",
      createdAt: now,
      expiresAt: now + UPLOAD_TTL_MS,
    });
    await ctx.scheduler.runAfter(UPLOAD_TTL_MS, internal.mcpVideo.expire, { uploadId });
    await audit(ctx, { userId: a.userId, keyId: a.keyId, keyLabel: key.prefix, tool: "start_video_upload", status: "ok", message: clip(`${fileName}, ${humanMb(a.totalBytes)}, ${chunkCount} chunks`, 200) });
    return {
      uploadId,
      chunkSize,
      chunkCount,
      totalBytes: a.totalBytes,
      expiresAt: new Date(now + UPLOAD_TTL_MS).toISOString(),
      next:
        `Send chunks 0 to ${chunkCount - 1} with upload_video_chunk: chunk i is bytes [i × ${chunkSize}, (i + 1) × ${chunkSize}) of the ` +
        "file as standard base64 (the last chunk is the rest). Then call finish_video_upload.",
    };
  },
});

// ---------- upload_video_chunk ----------

export const chunk = mutation({
  args: { ...keyed, uploadId: v.string(), index: v.number(), dataBase64: v.string(), sha256: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await liveKey(ctx, a.secret, a.userId, a.keyId, true);
    if (!(await hitLimit(ctx, `mcpchunk:${a.keyId}`, CHUNK_CALLS_PER_HOUR, HOUR))) {
      fail("LIMIT", `An AI assistant can send up to ${CHUNK_CALLS_PER_HOUR} video chunks an hour with one key. Try again later.`);
    }
    if (!(await hitLimit(ctx, `mcpchunku:${a.userId}`, CHUNK_CALLS_PER_HOUR * 2, HOUR))) {
      fail("LIMIT", `AI assistants can send up to ${CHUNK_CALLS_PER_HOUR * 2} video chunks an hour on one account. Try again later.`);
    }
    const up = await ownedUpload(ctx, a.userId, a.uploadId);
    if (up.status !== "open") fail("INVALID_INPUT", "This upload is finished (or being finished): call finish_video_upload for its videoId.");
    const { index } = a;
    if (!Number.isInteger(index) || index < 0 || index >= up.chunkCount) {
      fail("INVALID_INPUT", `index must be a whole number from 0 to ${up.chunkCount - 1} for this upload (${up.chunkCount} chunks).`);
    }
    if (a.dataBase64.length > CHUNK_BASE64_MAX + CHUNK_BASE64_MAX / 16) {
      fail("INVALID_INPUT", `dataBase64 is too long: one chunk is at most ${CHUNK_BYTES} bytes (${CHUNK_BASE64_MAX} base64 characters).`);
    }
    const bytes = decodeBase64Chunk(a.dataBase64);
    if (!bytes) fail("INVALID_INPUT", `Chunk ${index} is not valid base64 (standard alphabet A-Z a-z 0-9 + /, with = padding). Send it again.`);
    const want = chunkSizeAt(up.totalBytes, index, up.chunkSize);
    if (bytes.length !== want) {
      const last = index === up.chunkCount - 1;
      fail(
        "INVALID_INPUT",
        `Chunk ${index} must be exactly ${want} bytes${last ? " (the last chunk is the rest of the file)" : ""}; it decoded to ${bytes.length}. ` +
          `Cut the file at multiples of chunkSize (${up.chunkSize}) and send it again.`,
      );
    }
    if (a.sha256 !== undefined) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
      const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
      if (hex !== a.sha256.trim().toLowerCase()) fail("INVALID_INPUT", `Chunk ${index} arrived damaged: its SHA-256 does not match the sha256 sent with it. Send this chunk again.`);
    }

    const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const existing = await ctx.db.query("videoUploadChunks").withIndex("by_upload_index", (q) => q.eq("uploadId", up._id).eq("index", index)).unique();
    if (existing) await ctx.db.patch(existing._id, { data, size: bytes.length });
    else await ctx.db.insert("videoUploadChunks", { uploadId: up._id, index, size: bytes.length, data });
    const got = up.got.includes(index) ? up.got : [...up.got, index];
    if (got !== up.got) await ctx.db.patch(up._id, { got });
    const missing = missingChunks(up.chunkCount, got);
    const bytesSoFar = got.reduce((n, i) => n + chunkSizeAt(up.totalBytes, i, up.chunkSize), 0);
    return {
      uploadId: up._id,
      index,
      replaced: !!existing,
      received: got.length,
      chunkCount: up.chunkCount,
      bytesSoFar,
      totalBytes: up.totalBytes,
      missing: missing.slice(0, 50), // the first 50; missingCount has them all
      missingCount: missing.length,
      next: missing.length ? `Send chunk ${missing[0]} next.` : "Every chunk is in: call finish_video_upload.",
    };
  },
});

// ---------- finish_video_upload (the joining runs in mcpVideoNode.finishVideoUpload) ----------

/** Marks the upload as being finished, or returns the videoId of one that already was (finishing is idempotent). */
export const claimFinish = mutation({
  args: { ...keyed, uploadId: v.string() },
  handler: async (ctx, a) => {
    const key = await writeKey(ctx, a.secret, a.userId, a.keyId);
    const up = await ownedUpload(ctx, a.userId, a.uploadId);
    if (up.status === "done" && up.videoId) {
      const row = await ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", up.videoId!)).unique();
      if (row) return { done: true as const, result: await videoResult(ctx, row) };
    }
    if (up.status === "assembling" && (up.claimedAt ?? 0) > Date.now() - CLAIM_STALE_MS) {
      fail("LIMIT", "Necro is still putting this video together. Call finish_video_upload again in a few seconds.");
    }
    const missing = missingChunks(up.chunkCount, up.got);
    if (missing.length) {
      const list = missing.length > 20 ? `${missing.slice(0, 20).join(", ")} and ${missing.length - 20} more` : missing.join(", ");
      fail("INVALID_INPUT", `Missing chunks: ${list} (Necro has ${up.got.length} of ${up.chunkCount}). Send them with upload_video_chunk, then finish again.`);
    }
    await ctx.db.patch(up._id, { status: "assembling", claimedAt: Date.now() });
    return {
      done: false as const,
      uploadId: up._id,
      chunkCount: up.chunkCount,
      totalBytes: up.totalBytes,
      sha256: up.sha256,
      mimeType: up.mimeType as VideoType,
      fileName: up.fileName,
      keyLabel: key.prefix,
    };
  },
});

/** A page of chunks, in order, for the joining action (8 × 512 KiB per read keeps each query small). */
export const chunkPage = internalQuery({
  args: { uploadId: v.id("videoUploads"), from: v.number(), count: v.number() },
  handler: async (ctx, { uploadId, from, count }) => {
    const rows = await ctx.db
      .query("videoUploadChunks")
      .withIndex("by_upload_index", (q) => q.eq("uploadId", uploadId).gte("index", from).lt("index", from + count))
      .collect();
    return rows.map((r) => ({ index: r.index, data: r.data }));
  },
});

/** The joined file is stored and checked: register it, mark the upload done and delete its chunks. */
export const completeUpload = internalMutation({
  args: { uploadId: v.id("videoUploads"), storageId: v.id("_storage"), contentType: v.string(), facts: v.optional(factsValidator), keyLabel: v.string() },
  handler: async (ctx, a) => {
    const up = await ctx.db.get(a.uploadId);
    if (!up || up.status !== "assembling") {
      await ctx.storage.delete(a.storageId);
      fail("NOT_FOUND", "This upload expired while Necro was putting it together. Start again with start_video_upload.");
    }
    const row = await insertVideo(ctx, { userId: up.userId, storageId: a.storageId, contentType: a.contentType, facts: a.facts });
    await ctx.db.patch(up._id, { status: "done", videoId: a.storageId });
    await purgeFirst(ctx, up._id);
    await audit(ctx, { userId: up.userId, keyId: up.keyId, keyLabel: a.keyLabel, tool: "finish_video_upload", status: "ok", message: clip(`${up.fileName}, ${humanMb(row.size)}`, 200) });
    return await videoResult(ctx, row);
  },
});

/** The video was refused (damaged, wrong type, too small…): the upload and its chunks go. */
export const dropUpload = internalMutation({
  args: { uploadId: v.id("videoUploads") },
  handler: async (ctx, { uploadId }) => {
    const up = await ctx.db.get(uploadId);
    if (up && up.status !== "done") await ctx.db.delete(uploadId);
    await purgeFirst(ctx, uploadId);
  },
});

/** Finishing failed for a reason that is not the video's (storage hiccup): the chunks stay and finish may run again. */
export const releaseClaim = internalMutation({
  args: { uploadId: v.id("videoUploads") },
  handler: async (ctx, { uploadId }) => {
    const up = await ctx.db.get(uploadId);
    if (up?.status === "assembling") await ctx.db.patch(uploadId, { status: "open", claimedAt: undefined });
  },
});

// ---------- clean-up: unfinished uploads go 1 hour after they started ----------

async function expireOne(ctx: MutationCtx, up: Doc<"videoUploads">) {
  if (up.status !== "done") {
    console.log(JSON.stringify({ ev: "mcp-video", upload: up._id, status: "expired", step: up.status, received: up.got.length, of: up.chunkCount }));
  }
  await ctx.db.delete(up._id);
  await purgeFirst(ctx, up._id);
}

/** Scheduled by start_video_upload for UPLOAD_TTL_MS later. */
export const expire = internalMutation({
  args: { uploadId: v.id("videoUploads") },
  handler: async (ctx, { uploadId }) => {
    const up = await ctx.db.get(uploadId);
    if (up && up.expiresAt <= Date.now()) await expireOne(ctx, up);
  },
});

/** Cron backstop for an expiry that did not run. */
export const sweepExpired = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db.query("videoUploads").withIndex("by_expires", (q) => q.lte("expiresAt", Date.now())).take(50);
    for (const up of old) await expireOne(ctx, up);
  },
});

export const purgeChunks = internalMutation({
  args: { uploadId: v.id("videoUploads") },
  handler: (ctx, { uploadId }) => purgeFirst(ctx, uploadId),
});

// ---------- upload_post_video with videoUrl (the download runs in mcpVideoNode.storeVideoFromUrl) ----------

/** Called before anything is downloaded: live write key, write-call cap, daily upload cap. */
export const startUrlUpload = mutation({
  args: keyed,
  handler: async (ctx, a) => {
    const key = await writeKey(ctx, a.secret, a.userId, a.keyId);
    await underUploadCaps(ctx, a.userId, false);
    return { keyLabel: key.prefix };
  },
});

export const registerFetched = internalMutation({
  args: {
    userId: v.id("users"),
    keyId: mcpKeyId,
    keyLabel: v.string(),
    storageId: v.id("_storage"),
    contentType: v.string(),
    facts: v.optional(factsValidator),
    host: v.string(),
  },
  handler: async (ctx, a) => {
    const row = await insertVideo(ctx, a);
    await audit(ctx, { userId: a.userId, keyId: a.keyId, keyLabel: a.keyLabel, tool: "upload_post_video", status: "ok", message: clip(`from ${a.host}, ${humanMb(row.size)}`, 200) });
    return await videoResult(ctx, row);
  },
});
