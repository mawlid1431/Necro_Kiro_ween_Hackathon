// Cloudinary: where post images and videos live until they are posted (convex/mediaNode.ts uploads them,
// convex/media.ts deletes them once nothing needs them). Signed REST calls, no SDK. Server only: the API secret never
// leaves the backend (browser uploads get a one-off signature for one public_id, never the secret).
// https://cloudinary.com/documentation/image_upload_api_reference

export type CloudinaryConfig = { cloudName: string; apiKey: string; apiSecret: string };
export type ResourceType = "image" | "video";
/** What Cloudinary itself read from the file (used when Necro's own MP4 reader can't, e.g. WebM). */
export type CloudMeta = { width?: number; height?: number; durationSec?: number; fps?: number; hasAudio?: boolean; format?: string };
export type CloudAsset = { publicId: string; url: string; resourceType: ResourceType; bytes: number; meta: CloudMeta; etag?: string };

/** Every Necro post file: necro/posts/<userId>/<name>. */
export const folderFor = (userId: string) => `necro/posts/${userId}`;
/** Files above this go up in CHUNK_BYTES pieces (Cloudinary's large-file upload; each piece but the last ≥ 5 MB). */
export const SINGLE_UPLOAD_MAX = 100 * 1024 * 1024;
export const CHUNK_BYTES = 20 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 8 * 60_000;

export function cloudinaryConfig(env: Record<string, string | undefined> = process.env): CloudinaryConfig | null {
  const cloudName = env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = env.CLOUDINARY_API_SECRET?.trim();
  return cloudName && apiKey && apiSecret ? { cloudName, apiKey, apiSecret } : null;
}

/**
 * Non-localhost APP_URL means this deployment is expected to use Cloudinary. Without keys, callers must not
 * silently park post media in Convex storage forever (tests and local leave APP_URL empty or localhost).
 */
export function cloudinaryExpected(env: Record<string, string | undefined> = process.env): boolean {
  const app = env.APP_URL?.trim();
  if (!app) return false;
  try {
    const host = new URL(app).hostname.toLowerCase();
    return host !== "localhost" && host !== "127.0.0.1";
  } catch {
    return false;
  }
}

/** Cloudinary's signature: SHA-1 of the sorted "key=value" pairs joined by "&", then the API secret. */
export async function sign(params: Record<string, string | number>, apiSecret: string): Promise<string> {
  const base = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(base + apiSecret));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A Cloudinary video URL that delivers the same asset as an H.264/AAC MP4.
 * Instagram and LinkedIn cannot take WebM; this is what Necro downloads and uploads to them.
 */
export function cloudinaryMp4Url(secureUrl: string): string | null {
  try {
    const u = new URL(secureUrl);
    if (u.protocol !== "https:" || !u.hostname.endsWith("res.cloudinary.com")) return null;
    const marker = "/video/upload/";
    const i = u.pathname.indexOf(marker);
    if (i < 0) return null;
    const rest = u.pathname.slice(i + marker.length).replace(/\.[a-z0-9]+$/i, "");
    u.pathname = `${u.pathname.slice(0, i)}${marker}f_mp4,vc_h264,ac_aac/${rest}.mp4`;
    return u.toString();
  } catch {
    return null;
  }
}

const api = (cfg: CloudinaryConfig, path: string) => `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/${path}`;

async function signedFields(cfg: CloudinaryConfig, params: Record<string, string | number>): Promise<Record<string, string>> {
  const all = { ...params, timestamp: Math.floor(Date.now() / 1000) };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(all)) out[k] = String(v);
  return { ...out, api_key: cfg.apiKey, signature: await sign(all, cfg.apiSecret) };
}

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return form;
}

async function answer(res: Response, what: string): Promise<Record<string, unknown>> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg = (body.error as { message?: string } | undefined)?.message ?? `HTTP ${res.status}`;
    throw new Error(`Cloudinary ${what}: ${msg}`);
  }
  return body;
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

/** The facts in an upload answer or an Admin API resource. */
export function metaOf(body: Record<string, unknown>): CloudMeta {
  const video = body.video as { frame_rate?: unknown } | undefined;
  const audio = body.audio as { codec?: unknown } | undefined;
  const fps = num(body.frame_rate) ?? num(video?.frame_rate);
  return {
    width: num(body.width),
    height: num(body.height),
    durationSec: num(body.duration),
    fps: fps !== undefined ? Math.round(fps * 100) / 100 : undefined,
    hasAudio: audio ? !!audio.codec : undefined,
    format: typeof body.format === "string" ? body.format : undefined,
  };
}

function assetOf(body: Record<string, unknown>, resourceType: ResourceType, publicId: string, size: number): CloudAsset {
  const url = typeof body.secure_url === "string" ? body.secure_url : "";
  const bytes = num(body.bytes) ?? -1;
  if (!url.startsWith("https://")) throw new Error("Cloudinary upload: no secure_url in the answer");
  if (bytes !== size) throw new Error(`Cloudinary upload: stored ${bytes} bytes, sent ${size}`);
  return { publicId: String(body.public_id ?? publicId), url, resourceType, bytes, meta: metaOf(body), etag: typeof body.etag === "string" ? body.etag : undefined };
}

/**
 * Stores the file as is (no transformation) under `publicId`; uploading the same id again replaces it. Big files go up
 * in chunks with one X-Unique-Upload-Id (Cloudinary joins them; the last answer describes the whole file).
 */
export async function uploadAsset(
  cfg: CloudinaryConfig,
  file: Blob,
  o: { resourceType: ResourceType; publicId: string },
  limits: { single: number; chunk: number } = { single: SINGLE_UPLOAD_MAX, chunk: CHUNK_BYTES },
): Promise<CloudAsset> {
  const name = o.resourceType === "video" ? "upload.mp4" : "upload.jpg"; // without a file name it is not sent as a file part
  const signal = AbortSignal.timeout(UPLOAD_TIMEOUT_MS);
  if (file.size <= limits.single) {
    const form = formOf(await signedFields(cfg, { public_id: o.publicId, overwrite: "true" }));
    form.append("file", file, name);
    const body = await answer(await fetch(api(cfg, `${o.resourceType}/upload`), { method: "POST", body: form, signal }), `${o.resourceType}/upload`);
    return assetOf(body, o.resourceType, o.publicId, file.size);
  }
  const fields = await signedFields(cfg, { public_id: o.publicId, overwrite: "true" });
  const uploadId = `necro-${crypto.randomUUID()}`;
  let body: Record<string, unknown> = {};
  for (let start = 0; start < file.size; start += limits.chunk) {
    const end = Math.min(start + limits.chunk, file.size);
    const form = formOf(fields);
    form.append("file", file.slice(start, end), name);
    const res = await fetch(api(cfg, `${o.resourceType}/upload`), {
      method: "POST",
      body: form,
      signal,
      headers: { "X-Unique-Upload-Id": uploadId, "Content-Range": `bytes ${start}-${end - 1}/${file.size}` },
    });
    body = await answer(res, `${o.resourceType}/upload (bytes ${start}-${end - 1})`);
  }
  return assetOf(body, o.resourceType, o.publicId, file.size);
}

/** A one-off signed upload a browser can POST a file to (multipart, field "file"): one public_id, never the secret. */
export async function browserUpload(cfg: CloudinaryConfig, o: { resourceType: ResourceType; publicId: string }): Promise<{ url: string; fields: Record<string, string> }> {
  return { url: api(cfg, `${o.resourceType}/upload`), fields: await signedFields(cfg, { public_id: o.publicId }) };
}

function basicAuth(cfg: CloudinaryConfig) {
  return { Authorization: `Basic ${btoa(`${cfg.apiKey}:${cfg.apiSecret}`)}` };
}

/** The stored asset as Cloudinary describes it (Admin API), or null when there is none. */
export async function getAsset(cfg: CloudinaryConfig, a: { publicId: string; resourceType: ResourceType }): Promise<CloudAsset | null> {
  const res = await fetch(api(cfg, `resources/${a.resourceType}/upload/${a.publicId.split("/").map(encodeURIComponent).join("/")}`), {
    headers: basicAuth(cfg),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 404) return null;
  const body = await answer(res, "resource");
  const bytes = num(body.bytes) ?? 0;
  return assetOf(body, a.resourceType, a.publicId, bytes);
}

/** Deletes the asset and its CDN copies. An asset that is already gone counts as deleted (deleting twice is fine). */
export async function destroyAsset(cfg: CloudinaryConfig, a: { publicId: string; resourceType: ResourceType }): Promise<void> {
  const form = formOf(await signedFields(cfg, { public_id: a.publicId, invalidate: "true" }));
  const body = await answer(await fetch(api(cfg, `${a.resourceType}/destroy`), { method: "POST", body: form, signal: AbortSignal.timeout(30_000) }), `${a.resourceType}/destroy`);
  if (body.result !== "ok" && body.result !== "not found") throw new Error(`Cloudinary destroy: ${String(body.result)}`);
}

/** How much is stored under a folder (Admin API listing, images and videos). */
export async function usageUnder(cfg: CloudinaryConfig, prefix: string): Promise<{ images: number; videos: number; bytes: number; truncated: boolean }> {
  const out = { images: 0, videos: 0, bytes: 0, truncated: false };
  for (const type of ["image", "video"] as const) {
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ prefix: `${prefix}/`, max_results: "500", ...(cursor ? { next_cursor: cursor } : {}) });
      const body = await answer(await fetch(`${api(cfg, `resources/${type}/upload`)}?${q}`, { headers: basicAuth(cfg), signal: AbortSignal.timeout(30_000) }), "resources");
      const list = (body.resources as { bytes?: number }[] | undefined) ?? [];
      out[type === "image" ? "images" : "videos"] += list.length;
      out.bytes += list.reduce((n, r) => n + (r.bytes ?? 0), 0);
      cursor = typeof body.next_cursor === "string" ? body.next_cursor : undefined;
      if (!cursor) break;
      if (page === 9) out.truncated = true;
    }
  }
  return out;
}
