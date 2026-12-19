// ImageKit: the fallback store for post images and videos when Cloudinary can't take a file (down, full, over its
// size limit). Same shapes as ./cloudinary.ts so lib/media/store.ts can use either. Plain REST, no SDK.
// Checked against the official SDK (imagekit npm 6.x) and live calls:
// - server upload: POST upload.imagekit.io/api/v1/files/upload, Basic auth "<privateKey>:".
// - browser upload: POST upload.imagekit.io/api/v2/files/upload with a JWT (HS256, private key, header kid = public key)
//   whose payload must equal the form fields: ImageKit refuses a form that changes the name or folder.
// - delivery: <urlEndpoint>/<filePath>?tr=orig-true is the exact original bytes (without it ImageKit may re-encode).
// - files: GET /v1/files?path=&searchQuery=, GET /v1/files/{id}/details, GET /v1/files/{id}/metadata, DELETE /v1/files/{id}.
import type { CloudAsset, CloudMeta, ResourceType } from "./cloudinary";

export type ImageKitConfig = { urlEndpoint: string; publicKey: string; privateKey: string };

const UPLOAD_V1 = "https://upload.imagekit.io/api/v1/files/upload";
const UPLOAD_V2 = "https://upload.imagekit.io/api/v2/files/upload";
const API = "https://api.imagekit.io/v1";
const UPLOAD_TIMEOUT_MS = 8 * 60_000;
const API_TIMEOUT_MS = 30_000;
/** A browser ticket is good for this long (ImageKit allows up to an hour). */
export const TICKET_SECONDS = 60 * 60;

export function imagekitConfig(env: Record<string, string | undefined> = process.env): ImageKitConfig | null {
  const urlEndpoint = env.IMAGEKIT_URL_ENDPOINT?.trim().replace(/\/+$/, "");
  const publicKey = env.IMAGEKIT_PUBLIC_KEY?.trim();
  const privateKey = env.IMAGEKIT_PRIVATE_KEY?.trim();
  return urlEndpoint && publicKey && privateKey && urlEndpoint.startsWith("https://") ? { urlEndpoint, publicKey, privateKey } : null;
}

/** ImageKit public ids are paths with an extension ("necro/posts/<user>/<name>.mp4"); Cloudinary's never have one. */
export const isImageKitPath = (publicId: string) => /\.(mp4|mov|webm|jpe?g|png)$/i.test(publicId);
/** ImageKit file ids: 24 hex characters. */
export const isImageKitFileId = (id: string) => /^[a-f0-9]{24}$/i.test(id);

const EXT: Record<string, string> = { "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "image/jpeg": "jpg", "image/png": "png" };
/** The file name for a content type (videos default to .mp4, images to .jpg). */
export const extFor = (contentType: string | undefined, resourceType: ResourceType) =>
  EXT[(contentType ?? "").toLowerCase()] ?? (resourceType === "video" ? "mp4" : "jpg");

function split(path: string): { folder: string; fileName: string } {
  const clean = path.replace(/^\/+/, "");
  const i = clean.lastIndexOf("/");
  return { folder: `/${clean.slice(0, i)}`, fileName: clean.slice(i + 1) };
}

const basic = (cfg: ImageKitConfig) => ({ Authorization: `Basic ${btoa(`${cfg.privateKey}:`)}` });
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlJson = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));

async function hs256(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))));
}

/** The v2 upload token: a JWT that binds every form field, so the browser can't change the name or folder. */
export async function uploadToken(cfg: ImageKitConfig, fields: Record<string, string>, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const head = b64urlJson({ alg: "HS256", typ: "JWT", kid: cfg.publicKey });
  const body = b64urlJson({ ...fields, iat: now, exp: now + TICKET_SECONDS });
  return `${head}.${body}.${await hs256(cfg.privateKey, `${head}.${body}`)}`;
}

async function answer(res: Response, what: string): Promise<Record<string, unknown>> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(`ImageKit ${what}: ${typeof body.message === "string" ? body.message : `HTTP ${res.status}`}`);
  return body;
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

/** The exact original file (no ImageKit re-encoding): what Necro posts. */
export const originalUrl = (cfg: ImageKitConfig, filePath: string) => `${cfg.urlEndpoint}/${filePath.replace(/^\/+/, "")}?tr=orig-true`;
/** An H.264 MP4 rendition (for WebM going to Instagram/LinkedIn). */
export function imagekitMp4Url(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || !u.hostname.endsWith("imagekit.io")) return null;
    return `${u.origin}${u.pathname}?tr=f-mp4`; // ImageKit's MP4 output is H.264/AAC
  } catch {
    return null;
  }
}

function metaOf(body: Record<string, unknown>, filePath: string): CloudMeta {
  const format = typeof body.format === "string" ? body.format : filePath.split(".").pop()?.toLowerCase();
  return {
    width: num(body.width),
    height: num(body.height),
    durationSec: num(body.duration),
    hasAudio: body.audioCodec === undefined ? undefined : !!body.audioCodec,
    format: format === "jpeg" ? "jpg" : format,
  };
}

function assetOf(cfg: ImageKitConfig, body: Record<string, unknown>, resourceType: ResourceType, meta?: CloudMeta): CloudAsset {
  const fileId = typeof body.fileId === "string" ? body.fileId : "";
  const filePath = typeof body.filePath === "string" ? body.filePath : "";
  if (!fileId || !filePath) throw new Error("ImageKit: no fileId/filePath in the answer");
  return { publicId: fileId, url: originalUrl(cfg, filePath), resourceType, bytes: num(body.size) ?? 0, meta: meta ?? metaOf(body, filePath) };
}

/** Server upload (the backend holds the file). `path` is "necro/posts/<user>/<name>.<ext>"; the same path is replaced. */
export async function uploadAsset(cfg: ImageKitConfig, file: Blob, o: { resourceType: ResourceType; path: string }): Promise<CloudAsset> {
  const { folder, fileName } = split(o.path);
  const form = new FormData();
  form.append("file", file, fileName);
  form.append("fileName", fileName);
  form.append("folder", folder);
  form.append("useUniqueFileName", "false");
  form.append("overwriteFile", "true");
  const body = await answer(await fetch(UPLOAD_V1, { method: "POST", headers: basic(cfg), body: form, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) }), "upload");
  const asset = assetOf(cfg, body, o.resourceType);
  if (asset.bytes !== file.size) throw new Error(`ImageKit upload: stored ${asset.bytes} bytes, sent ${file.size}`);
  return asset;
}

/** A one-off signed upload a browser can POST a file to (multipart, field "file"): one exact path, never the key. */
export async function browserUpload(cfg: ImageKitConfig, o: { path: string }): Promise<{ url: string; fields: Record<string, string> }> {
  const { folder, fileName } = split(o.path);
  const fields = { fileName, folder, useUniqueFileName: "false", overwriteFile: "false" };
  return { url: UPLOAD_V2, fields: { ...fields, token: await uploadToken(cfg, fields) } };
}

async function metadata(cfg: ImageKitConfig, fileId: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${API}/files/${encodeURIComponent(fileId)}/metadata`, { headers: basic(cfg), signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  return res.ok ? ((await res.json().catch(() => ({}))) as Record<string, unknown>) : {};
}

/**
 * The stored file, or null when there is none. `ref` is a file id (rows) or a path (browser uploads, before Necro
 * knows the id). Videos get width/height/duration from ImageKit's metadata.
 */
/**
 * Looking a file up by path uses ImageKit's search index, which lags an upload by about a second (measured live):
 * a path lookup that finds nothing tries again a few times before saying the file isn't there.
 */
export const PATH_LOOKUP_TRIES = 6;
export const PATH_LOOKUP_WAIT_MS = 1000;

async function findByPath(cfg: ImageKitConfig, path: string, tries: number, waitMs: number): Promise<Record<string, unknown> | undefined> {
  const { folder, fileName } = split(path);
  const q = new URLSearchParams({ path: folder, searchQuery: `name = "${fileName.replace(/"/g, "")}"`, limit: "2" });
  for (let i = 1; ; i++) {
    const res = await fetch(`${API}/files?${q}`, { headers: basic(cfg), signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    const list = (await answer(res, "list")) as unknown;
    const hit = Array.isArray(list) ? (list as Record<string, unknown>[]).find((f) => f.type !== "folder" && f.filePath === `${folder}/${fileName}`) : undefined;
    if (hit || i >= tries) return hit;
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

export async function getAsset(
  cfg: ImageKitConfig,
  a: { publicId: string; resourceType: ResourceType },
  lookup: { tries: number; waitMs: number } = { tries: PATH_LOOKUP_TRIES, waitMs: PATH_LOOKUP_WAIT_MS },
): Promise<CloudAsset | null> {
  let body: Record<string, unknown> | undefined;
  if (isImageKitFileId(a.publicId)) {
    const res = await fetch(`${API}/files/${encodeURIComponent(a.publicId)}/details`, { headers: basic(cfg), signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    if (res.status === 404) return null;
    body = await answer(res, "details");
  } else {
    const hit = await findByPath(cfg, a.publicId, lookup.tries, lookup.waitMs);
    if (!hit) return null;
    body = hit;
  }
  const filePath = String(body.filePath ?? "");
  const m = a.resourceType === "video" ? await metadata(cfg, String(body.fileId)) : {};
  const meta = metaOf({ ...body, ...m }, filePath);
  return assetOf(cfg, body, a.resourceType, meta);
}

/** Deletes the file. Already gone counts as deleted (deleting twice is fine). */
export async function destroyAsset(cfg: ImageKitConfig, a: { publicId: string }): Promise<void> {
  if (!isImageKitFileId(a.publicId)) {
    const found = await getAsset(cfg, { publicId: a.publicId, resourceType: "image" }, { tries: 1, waitMs: 0 });
    if (!found) return;
    a = found;
  }
  const res = await fetch(`${API}/files/${encodeURIComponent(a.publicId)}`, { method: "DELETE", headers: basic(cfg), signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  if (res.status !== 204 && res.status !== 404 && !res.ok) await answer(res, "delete");
}

/** How much is stored under a folder (images and videos). */
export async function usageUnder(cfg: ImageKitConfig, prefix: string): Promise<{ images: number; videos: number; bytes: number; truncated: boolean }> {
  const out = { images: 0, videos: 0, bytes: 0, truncated: false };
  const pageSize = 1000;
  for (let page = 0; page < 10; page++) {
    const q = new URLSearchParams({ path: `/${prefix.replace(/^\/+/, "")}`, type: "file", limit: String(pageSize), skip: String(page * pageSize) });
    const list = (await answer(await fetch(`${API}/files?${q}`, { headers: basic(cfg), signal: AbortSignal.timeout(API_TIMEOUT_MS) }), "list")) as unknown;
    const files = Array.isArray(list) ? (list as { fileType?: string; size?: number; filePath?: string }[]) : [];
    for (const f of files) {
      if (/\.(mp4|mov|webm)$/i.test(f.filePath ?? "")) out.videos++;
      else out.images++;
      out.bytes += f.size ?? 0;
    }
    if (files.length < pageSize) return out;
  }
  out.truncated = true;
  return out;
}
