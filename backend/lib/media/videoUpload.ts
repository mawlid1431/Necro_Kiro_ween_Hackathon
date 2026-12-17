// Videos sent to Necro through MCP tool calls only (start_video_upload → upload_video_chunk → finish_video_upload),
// for assistants whose sandbox can reach Necro's MCP endpoint but not its storage host. Also the checks every video
// from an assistant gets (chunks or videoUrl). Pure: used by the Convex functions, the MCP tool layer and the tests.
import { instagramVideoProblems, MAX_VIDEO_BYTES, VIDEO_TYPES } from "../social/post";
import { aspectLabel, describeMedia, type MediaFacts } from "./mp4";

export type VideoType = (typeof VIDEO_TYPES)[number];

/**
 * Raw bytes per chunk. One chunk travels as base64 (4/3 larger, ~683 KB) inside one JSON-RPC tools/call. The MCP SDK's
 * Streamable HTTP transport refuses request bodies over 4 MiB (DEFAULT_MAX_REQUEST_BODY_SIZE) and Vercel functions
 * over 4.5 MB, so this leaves room to spare for the JSON around it and for retries by clients that add whitespace.
 */
export const CHUNK_BYTES = 512 * 1024;
/** The base64 length of a full chunk (no whitespace). */
export const CHUNK_BASE64_MAX = Math.ceil(CHUNK_BYTES / 3) * 4;
/** Unfinished uploads (and their chunks) are deleted this long after start_video_upload. */
export const UPLOAD_TTL_MS = 3_600_000;
/** Uploads one user may have open at once (each holds up to 100 MB of chunks until finished or expired). */
export const MAX_OPEN_UPLOADS = 3;
/** upload_video_chunk calls per key per hour (six full 100 MB uploads at 512 KiB). Per user: twice that. */
export const CHUNK_CALLS_PER_HOUR = 1_200;
/** The shorter side of a video, in pixels, below which no platform takes it (TikTok's minimum). */
export const MIN_VIDEO_SIDE = 360;
/** How long Necro waits for a videoUrl download (the MCP route allows 300 s, which leaves room for the Cloudinary upload). */
export const VIDEO_URL_TIMEOUT_MS = 120_000;
/** Redirects a videoUrl may take; every hop is checked again (https, public address). */
export const VIDEO_URL_MAX_REDIRECTS = 3;
/** A finish_video_upload that has not ended after this long crashed (Convex actions stop at 10 minutes): it may run again. */
export const CLAIM_STALE_MS = 10 * 60_000;

/** What an assistant does with a videoId. */
export const VIDEO_NEXT =
  "Pass videoId as imageId to draft_post: for YouTube add youtubeTitle (youtubeShort: true for a Short); for TikTok call " +
  "get_tiktok_creator_info and ask the user for the TikTok choices; Instagram posts a video as a Reel (WebM is converted to MP4); LinkedIn takes MP4, and WebM is converted to MP4. Nothing is posted yet.";

/** The smallest chunk a client may ask for (an assistant that writes each chunk out as text needs small ones). */
export const MIN_CHUNK_BYTES = 16 * 1024;
/** Most chunks one upload may have (Convex arrays hold 8,192 values; this keeps the upload row small). */
export const MAX_CHUNKS = 2_000;

export const chunkCountFor = (totalBytes: number, chunkSize = CHUNK_BYTES) => Math.ceil(totalBytes / chunkSize);
/** The exact size chunk `index` must have: chunkSize, except the last one, which is the rest of the file. */
export const chunkSizeAt = (totalBytes: number, index: number, chunkSize = CHUNK_BYTES) => Math.min(chunkSize, totalBytes - index * chunkSize);

/** Why a requested chunk size cannot be used for this file, or null. */
export function chunkSizeError(chunkSize: number, totalBytes: number): string | null {
  if (!Number.isInteger(chunkSize) || chunkSize < MIN_CHUNK_BYTES || chunkSize > CHUNK_BYTES) {
    return `chunkSize must be a whole number of bytes from ${MIN_CHUNK_BYTES} to ${CHUNK_BYTES}.`;
  }
  if (chunkCountFor(totalBytes, chunkSize) > MAX_CHUNKS) {
    return `With chunkSize ${chunkSize} this file needs more than ${MAX_CHUNKS} chunks. Use a chunkSize of at least ${Math.ceil(totalBytes / MAX_CHUNKS)}.`;
  }
  return null;
}

/** The chunk indexes not received yet, in order. */
export function missingChunks(chunkCount: number, got: readonly number[]): number[] {
  const have = new Set(got);
  const out: number[] = [];
  for (let i = 0; i < chunkCount; i++) if (!have.has(i)) out.push(i);
  return out;
}

/** A declared video type in Necro's own spelling, or null when it is not one Necro posts. */
export function videoTypeOf(mimeType: string): VideoType | null {
  const t = mimeType.trim().toLowerCase().replace(/^video\/mov$/, "video/quicktime");
  return (VIDEO_TYPES as readonly string[]).includes(t) ? (t as VideoType) : null;
}

/** Decodes one chunk of standard base64 (line breaks allowed), or null when it is not valid base64. */
export function decodeBase64Chunk(text: string): Uint8Array | null {
  const s = text.replace(/\s+/g, "");
  if (!s || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  let bin: string;
  try {
    bin = atob(s);
  } catch {
    return null;
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** What the file really is, from its first bytes (at least 64): MP4, MOV or WebM, or null. */
export function sniffVideo(head: Uint8Array): VideoType | null {
  if (head.length >= 12) {
    const box = ascii(head, 4, 8);
    if (box === "ftyp") return ascii(head, 8, 12) === "qt  " ? "video/quicktime" : "video/mp4";
    if (["moov", "mdat", "wide", "free", "skip"].includes(box)) return "video/quicktime"; // QuickTime files without ftyp
  }
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    return ascii(head, 0, Math.min(head.length, 64)).includes("webm") ? "video/webm" : null; // Matroska that is not WebM
  }
  return null;
}

/** MP4 and MOV are one family (the same boxes; a .mov sent as video/mp4 is still read); WebM is another. */
export const sameFamily = (a: VideoType, b: VideoType) => (a === "video/webm") === (b === "video/webm");

export const humanMb = (bytes: number) => `${Math.round((bytes / 1_048_576) * 10) / 10} MB`;

/** Why a declared total size cannot be uploaded, or null. */
export function totalBytesError(totalBytes: number): string | null {
  if (!Number.isInteger(totalBytes) || totalBytes < 1) return "totalBytes must be the file's size in bytes (a whole number above 0).";
  if (totalBytes > MAX_VIDEO_BYTES) {
    return `The video is ${humanMb(totalBytes)} (${totalBytes} bytes); the limit is 100 MB (${MAX_VIDEO_BYTES} bytes). Compress or trim it, then start again.`;
  }
  return null;
}

type PlatformCheck = { ok: boolean; problems: string[] };
export type VideoVerdict = {
  /** Problems no platform accepts: the video is refused. */
  errors: string[];
  summary: string | null;
  /** Per platform: whether this video fits, and why not. Draft checks (check_post_quality) say the same. */
  checks: { youtube: PlatformCheck; youtubeShort: PlatformCheck; tiktok: PlatformCheck; linkedin: PlatformCheck; instagram: PlatformCheck } | null;
  note?: string;
};

const check = (problems: string[]): PlatformCheck => ({ ok: !problems.length, problems });

/** The checks every video from an assistant gets: what is refused outright, and what each platform will say. */
export function videoVerdict(type: VideoType, facts: MediaFacts | undefined): VideoVerdict {
  if (!facts) {
    if (type === "video/webm") {
      return { errors: [], summary: null, checks: null, note: "WebM is accepted. Necro converts it to an H.264 MP4 for Instagram and LinkedIn before posting, and checks the converted file then. YouTube receives the WebM." };
    }
    return {
      errors: ["Necro could not read this video: it has no readable 'moov' box or video track, so the file is incomplete or damaged. Export it again as MP4 (H.264) and send it again."],
      summary: null,
      checks: null,
    };
  }
  const { width: w, height: h, durationSec: s, fps } = facts;
  const errors: string[] = [];
  if (Math.min(w, h) < MIN_VIDEO_SIDE) errors.push(`The video is ${w}×${h}: it must be at least ${MIN_VIDEO_SIDE} px on its shorter side. Export it at 720p or 1080p.`);
  if (s < 1) errors.push("The video is shorter than 1 second. Upload the full video.");

  const horizontal = w > h;
  const short: string[] = [];
  if (horizontal) short.push(`A Short must be vertical or square; this video is ${aspectLabel(w, h)} horizontal.`);
  if (s > 180) short.push(`A Short can be up to 3 minutes; this video is ${Math.round(s)} s.`);
  const tiktok: string[] = [];
  if (fps && (fps < 23 || fps > 60)) tiktok.push(`TikTok takes 23 to 60 fps; this video is ${Math.round(fps)} fps.`);
  if (s > 600) tiktok.push(`TikTok videos can be up to 10 minutes; this one is ${Math.round(s)} s.`);
  const linkedin: string[] = [];
  if (type !== "video/mp4" && type !== "video/webm") linkedin.push("LinkedIn takes MP4 videos only.");
  if (s < 3 || s > 600) linkedin.push("LinkedIn videos must be 3 seconds to 10 minutes.");
  return { errors, summary: describeMedia(facts), checks: { youtube: check([]), youtubeShort: check(short), tiktok: check(tiktok), linkedin: check(linkedin), instagram: check(instagramVideoProblems(type, facts)) } };
}
