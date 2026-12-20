"use node";

// MCP video tools, the heavy steps (Node: up to 100 MB in memory). finish_video_upload joins the chunks sent with
// upload_video_chunk, checks the size and the sha256 given at start_video_upload, decides the type from the file's
// own bytes, reads its real facts and stores it on Cloudinary (never in Convex storage). upload_post_video with videoUrl downloads the file through the
// SSRF-safe fetcher (https only, private and internal networks blocked on every hop, 100 MB cap, time limit) and runs
// the same checks. upload_post_video with no args prefers a one-off Cloudinary signed upload (api.cloudinary.com) so
// sandboxes that block *.convex.cloud can still POST the file in one step; registerCloudVideo checks what arrived.
// Either way the result is the videoId draft_post accepts as imageId. Nothing is posted here.

import { createHash } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { action } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { mcpKeyId } from "./mcpWrite";
import { factsFromCloud, storeMedia } from "./mediaNode";
import { folderFor } from "../lib/media/cloudinary";
import { anyStore, cloudField, discard, providerOfUploadId, readBack, ticketsFor, type Ticket } from "../lib/media/store";
import { safeFetch, SafeFetchError } from "../lib/security/ssrf";
import { inspectMp4, type ByteReader, type MediaFacts } from "../lib/media/mp4";
import { directDownloadUrl, MAKE_PUBLIC, shareHostOf } from "../lib/media/shareLinks";
import { decodeFileArg, FILE_ARG_MAX_BYTES } from "../lib/media/fileArg";
import { sameFamily, sniffVideo, VIDEO_URL_MAX_REDIRECTS, VIDEO_URL_TIMEOUT_MS, videoTypeOf, videoVerdict, type VideoType } from "../lib/media/videoUpload";
import { MAX_VIDEO_BYTES, VIDEO_TYPES } from "../lib/social/post";

const keyed = { secret: v.string(), userId: v.id("users"), keyId: mcpKeyId };
const bad = (message: string, code = "INVALID_INPUT") => new ConvexError({ code, message });
const PAGE = 8;
/** Content types a file server may send for a video file besides the video types themselves. */
const GENERIC_TYPES = new Set(["application/octet-stream", "binary/octet-stream", "application/binary"]);
const TYPE_OF: Record<string, string> = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" };

type Result = Record<string, unknown> & { videoId: string };

const messageOf = (e: unknown) => (e instanceof ConvexError && typeof (e.data as { message?: unknown })?.message === "string" ? (e.data as { message: string }).message : String(e));
/** Upload failures go to the server log with the reason (the MCP route also writes a refused row to the audit log). */
const logFailure = (step: string, userId: string, reason: string) => console.warn(JSON.stringify({ ev: "mcp-video", step, user: userId, reason: reason.slice(0, 300) }));

/** What assistants should do when a one-shot host is blocked (never refuse a ~5 MB file as "too large for chunks"). */
export const CHUNKED_FALLBACK =
  "If you cannot reach the upload host, use start_video_upload → upload_video_chunk (repeat) → finish_video_upload. " +
  "Everything goes through this MCP connection. A 5 MB video is about 10 tool calls of 512 KiB each (or pass chunkSize: 65536 for smaller calls). " +
  "Send ONE chunk per tool call — do NOT encode the whole file as one base64 blob, and do NOT claim a multi-megabyte video is too large for chunked upload.";

/** The file's real type (from its bytes) and facts, after the checks every video from an assistant gets. */
async function vet(blob: Blob, declared: VideoType | null): Promise<{ type: VideoType; facts?: MediaFacts }> {
  const type = sniffVideo(new Uint8Array(await blob.slice(0, 64).arrayBuffer()));
  if (!type) throw bad("The file is not an MP4, MOV or WebM video: its first bytes are not a video header.");
  if (declared && !sameFamily(declared, type)) throw bad(`mimeType says ${declared}, but the file is ${type}. Send it with its real type.`);
  let facts: MediaFacts | undefined;
  if (type !== "video/webm") {
    const reader: ByteReader = { size: blob.size, read: async (o, n) => new Uint8Array(await blob.slice(o, Math.min(o + n, blob.size)).arrayBuffer()) };
    try {
      facts = await inspectMp4(reader);
    } catch {
      facts = undefined;
    }
  }
  const verdict = videoVerdict(type, facts);
  if (verdict.errors.length) throw bad(verdict.errors.join(" "));
  return { type, facts };
}

export const finishVideoUpload = action({
  args: { ...keyed, uploadId: v.string() },
  handler: async (ctx, a): Promise<Result> => {
    const claim = await ctx.runMutation(api.mcpVideo.claimFinish, a);
    if (claim.done) return { ...claim.result, alreadyFinished: true };
    const { uploadId } = claim;
    try {
      const hash = createHash("sha256");
      const pieces: Blob[] = [];
      let size = 0;
      for (let from = 0; from < claim.chunkCount; from += PAGE) {
        const page = await ctx.runQuery(internal.mcpVideo.chunkPage, { uploadId, from, count: PAGE });
        for (const [i, c] of page.entries()) {
          if (c.index !== from + i) throw bad(`Chunk ${from + i} is missing. Start again with start_video_upload.`);
          const bytes = new Uint8Array(c.data);
          hash.update(bytes);
          size += bytes.byteLength;
          pieces.push(new Blob([bytes]));
        }
      }
      if (size !== claim.totalBytes) {
        throw bad(`The chunks add up to ${size} bytes, not the ${claim.totalBytes} given at start_video_upload. Start again with start_video_upload.`);
      }
      const sha256 = hash.digest("hex");
      if (sha256 !== claim.sha256) {
        throw bad(
          `The video arrived damaged: its SHA-256 is ${sha256.slice(0, 16)}…, not the ${claim.sha256.slice(0, 16)}… given at start_video_upload. ` +
            "A chunk was changed on the way (or sha256 is of another file). Start again with start_video_upload and send every chunk again.",
        );
      }
      const { type, facts } = await vet(new Blob(pieces), claim.mimeType);
      const { row } = await storeMedia(ctx, { userId: a.userId, file: new Blob(pieces, { type }), contentType: type, facts, inspected: true, contentHash: sha256 });
      const result = await ctx.runMutation(internal.mcpVideo.completeUpload, { uploadId, mediaId: row._id, keyLabel: claim.keyLabel });
      if (!result) throw bad("This upload expired while Necro was putting it together. Start again with start_video_upload.", "NOT_FOUND");
      return result;
    } catch (e) {
      logFailure("finish_video_upload", a.userId, messageOf(e));
      if (e instanceof ConvexError) {
        await ctx.runMutation(internal.mcpVideo.dropUpload, { uploadId }); // the file itself is wrong: start again
        throw e;
      }
      await ctx.runMutation(internal.mcpVideo.releaseClaim, { uploadId }); // not the file's fault: the chunks stay
      throw bad("Necro could not put the video together just now. Call finish_video_upload again.");
    }
  },
});

export const storeVideoFromUrl = action({
  args: { ...keyed, videoUrl: v.string() },
  handler: async (ctx, a): Promise<Result> => {
    const { keyLabel } = await ctx.runMutation(api.mcpVideo.startUrlUpload, { secret: a.secret, userId: a.userId, keyId: a.keyId });
    try {
      const direct = directDownloadUrl(a.videoUrl);
      if ("error" in direct) throw bad(direct.error, direct.error.includes("https") ? "BLOCKED" : "INVALID_INPUT");
      let url: URL;
      try {
        url = new URL(direct.url);
      } catch {
        throw bad("videoUrl is not a valid URL.");
      }
      if (url.protocol !== "https:") throw bad("videoUrl must be an https:// link.", "BLOCKED");
      let blob: Blob;
      let contentType: string;
      try {
        const res = await safeFetch(url.toString(), {
          blob: true,
          httpsOnly: true,
          maxBytes: MAX_VIDEO_BYTES,
          timeoutMs: VIDEO_URL_TIMEOUT_MS,
          maxRedirects: VIDEO_URL_MAX_REDIRECTS,
          accept: "video/mp4,video/quicktime,video/webm;q=0.9,*/*;q=0.1",
        });
        blob = res.blob!;
        contentType = res.contentType.split(";")[0].trim().toLowerCase();
      } catch (e) {
        if (!(e instanceof SafeFetchError)) throw bad("The video could not be downloaded.");
        if (e.code === "BLOCKED" || e.code === "BAD_URL") throw bad(`${e.message} Necro only downloads from public https addresses.`, "BLOCKED");
        if (e.code === "TOO_LARGE") throw bad("The video at videoUrl is over 100 MB.");
        if (e.code === "TIMEOUT") throw bad(`The download took longer than ${VIDEO_URL_TIMEOUT_MS / 1000} seconds. Use a faster host, or send the file with start_video_upload.`);
        const service = shareHostOf(a.videoUrl);
        if (service && /^HTTP_(401|403|404)$/.test(e.code)) throw bad(`${service} wouldn't hand over that file: it isn't shared publicly, or the link is wrong. ${MAKE_PUBLIC[service]}`);
        throw bad(`The video could not be downloaded: ${e.message}`);
      }
      const declared = videoTypeOf(contentType);
      const service = shareHostOf(a.videoUrl);
      if (service && contentType.startsWith("text/html")) {
        // Drive and Dropbox answer a private (or deleted) file with a sign-in or info page instead of the file.
        throw bad(`${service} showed a web page instead of the video, so the file isn't shared publicly (or it was deleted). ${MAKE_PUBLIC[service]}`);
      }
      if (!declared && !GENERIC_TYPES.has(contentType)) {
        throw bad(`videoUrl answered with Content-Type ${contentType || "(none)"}, not a video. Give a direct link to the MP4, MOV or WebM file, not a web page.`);
      }
      const { type, facts } = await vet(blob, declared);
      const { row } = await storeMedia(ctx, { userId: a.userId, file: new Blob([blob], { type }), contentType: type, facts, inspected: true });
      const out = await ctx.runMutation(internal.mcpVideo.registerFetched, { userId: a.userId, keyId: a.keyId, keyLabel, mediaId: row._id, host: url.hostname });
      return service
        ? { ...out, cleanup: `Necro has its own copy now and doesn't need the ${service} link any more. You can stop sharing that file, or delete it, if the user wants.` }
        : out;
    } catch (e) {
      logFailure("upload_post_video:url", a.userId, messageOf(e));
      throw e;
    }
  },
});

/**
 * One-off signed Cloudinary upload for MCP (same idea as the web app's uploadTicket). Prefers api.cloudinary.com so
 * assistants blocked from *.convex.cloud can still POST the raw file once, then call registerCloudVideo / upload_post_video
 * with cloudPublicId. Null when Cloudinary is not configured (caller falls back to Convex uploadUrl or chunked).
 */
export const videoUploadTicket = action({
  args: keyed,
  handler: async (
    ctx,
    a,
  ): Promise<(Ticket & { resourceType: "video"; host: string; fallback?: Ticket & { host: string } }) | null> => {
    await ctx.runMutation(api.mcpVideo.startUrlUpload, a);
    const t = await ticketsFor({ userId: a.userId, resourceType: "video" });
    if (!t) return null;
    const hostOf = (x: Ticket) => new URL(x.url).hostname;
    const { fallback, ...main } = t;
    return { ...main, resourceType: "video", host: hostOf(main), ...(fallback ? { fallback: { ...fallback, host: hostOf(fallback) } } : {}) };
  },
});

/**
 * After the assistant POSTed the signed Cloudinary form: read the asset back (never trust the client), check it, and
 * make it the user's videoId. Same ownership folder rule as the web browser upload path.
 */
export const registerCloudVideo = action({
  args: { ...keyed, publicId: v.string() },
  handler: async (ctx, a): Promise<Result> => {
    const { keyLabel } = await ctx.runMutation(api.mcpVideo.startUrlUpload, { secret: a.secret, userId: a.userId, keyId: a.keyId });
    if (!anyStore()) throw bad("No media store is configured.", "NOT_CONFIGURED");
    const publicId = a.publicId.trim();
    if (!publicId.startsWith(`${folderFor(a.userId)}/`) || publicId.includes("..")) throw bad("That upload is not yours.", "NOT_FOUND");
    const provider = providerOfUploadId(publicId);
    const asset = await readBack(provider, { publicId, resourceType: "video" });
    if (!asset) throw bad("The upload did not arrive. POST the file to the signed uploadUrl (or its fallback), then call again with that publicId.", "NOT_FOUND");
    const host = provider === "imagekit" ? "upload.imagekit.io" : "api.cloudinary.com";
    const format = (asset.meta.format ?? "").toLowerCase();
    const contentType = TYPE_OF[format];
    if (!contentType || !(VIDEO_TYPES as readonly string[]).includes(contentType) || asset.bytes > MAX_VIDEO_BYTES) {
      await discard(asset);
      throw bad(`Use an MP4, MOV or WebM video up to ${MAX_VIDEO_BYTES / 1_048_576} MB.`);
    }
    const type = contentType as VideoType;
    let facts: MediaFacts | undefined;
    if (format !== "webm") {
      try {
        const reader: ByteReader = {
          size: asset.bytes,
          read: async (o, n) => {
            const res = await fetch(asset.url, { headers: { Range: `bytes=${o}-${Math.min(o + n, asset.bytes) - 1}` } });
            if (res.status !== 206) throw new Error(`range ${res.status}`);
            return new Uint8Array(await res.arrayBuffer());
          },
        };
        facts = await inspectMp4(reader);
      } catch {
        facts = undefined;
      }
    }
    facts ??= factsFromCloud(asset.meta, format);
    const verdict = videoVerdict(type, facts);
    if (verdict.errors.length) {
      await discard(asset);
      throw bad(verdict.errors.join(" "));
    }
    const same = asset.etag ? await ctx.runMutation(internal.media.reuseSameFile, { userId: a.userId, contentHash: asset.etag }) : null;
    if (same) {
      if (same.cloud?.publicId !== asset.publicId) await discard(asset);
      return await ctx.runMutation(internal.mcpVideo.registerFetched, {
        userId: a.userId,
        keyId: a.keyId,
        keyLabel,
        mediaId: same._id,
        host,
      });
    }
    try {
      const row = await ctx.runMutation(internal.media.registerCloud, {
        userId: a.userId,
        contentType: type,
        size: asset.bytes,
        cloud: cloudField(asset),
        format,
        contentHash: asset.etag,
        facts,
        inspected: true,
      });
      return await ctx.runMutation(internal.mcpVideo.registerFetched, {
        userId: a.userId,
        keyId: a.keyId,
        keyLabel,
        mediaId: row._id,
        host,
      });
    } catch (e) {
      await discard(asset);
      logFailure("upload_post_video:cloud", a.userId, messageOf(e));
      throw e;
    }
  },
});


/**
 * upload_post_video with fileBase64: the whole video in ONE call. Made for assistants whose app fills a tool argument
 * from a local file ("file reference": sha256:<hex>:<absolute path> is replaced by the file's content), so the bytes
 * never pass through the model. The sha256 (from the reference, or given on its own) is checked here.
 */
export const storeVideoFromBase64 = action({
  args: { ...keyed, fileBase64: v.string(), sha256: v.optional(v.string()), fileName: v.optional(v.string()) },
  handler: async (ctx, a): Promise<Result> => {
    const { keyLabel } = await ctx.runMutation(api.mcpVideo.startUrlUpload, { secret: a.secret, userId: a.userId, keyId: a.keyId });
    try {
      const file = decodeFileArg(a.fileBase64, a.sha256);
      if ("error" in file) throw bad(file.error);
      const blob = new Blob([file.bytes]);
      const { type, facts } = await vet(blob, null);
      const { row, provider } = await storeMedia(ctx, { userId: a.userId, file: new Blob([file.bytes], { type }), contentType: type, facts, inspected: true, contentHash: file.sha256 });
      const out = await ctx.runMutation(internal.mcpVideo.registerFetched, { userId: a.userId, keyId: a.keyId, keyLabel, mediaId: row._id, host: "mcp-file" });
      return { ...out, sha256: file.sha256, storedOn: provider ?? "cloudinary", maxBytesPerCall: FILE_ARG_MAX_BYTES };
    } catch (e) {
      logFailure("upload_post_video:file", a.userId, messageOf(e));
      throw e;
    }
  },
});
