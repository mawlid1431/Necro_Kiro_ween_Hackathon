// Cloudinary: where post images and videos wait until they are posted (convex/mediaNode.ts moves them there from
// Convex storage, convex/media.ts deletes them once nothing needs them). Signed REST calls, no SDK.
// https://cloudinary.com/documentation/image_upload_api_reference

export type CloudinaryConfig = { cloudName: string; apiKey: string; apiSecret: string };
export type ResourceType = "image" | "video";
export type CloudAsset = { publicId: string; url: string; resourceType: ResourceType; bytes: number };

/** Free plan: 10 MB per image, 100 MB per video (one request; bigger files would need chunked uploads). */
export const CLOUDINARY_MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 8 * 60_000;

export function cloudinaryConfig(env: Record<string, string | undefined> = process.env): CloudinaryConfig | null {
  const cloudName = env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = env.CLOUDINARY_API_SECRET?.trim();
  return cloudName && apiKey && apiSecret ? { cloudName, apiKey, apiSecret } : null;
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

async function signedForm(cfg: CloudinaryConfig, params: Record<string, string | number>): Promise<FormData> {
  const all = { ...params, timestamp: Math.floor(Date.now() / 1000) };
  const form = new FormData();
  for (const [k, v] of Object.entries(all)) form.append(k, String(v));
  form.append("api_key", cfg.apiKey);
  form.append("signature", await sign(all, cfg.apiSecret));
  return form;
}

async function call(cfg: CloudinaryConfig, path: string, form: FormData, timeoutMs: number): Promise<Record<string, unknown>> {
  const res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/${path}`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg = (body.error as { message?: string } | undefined)?.message ?? `HTTP ${res.status}`;
    throw new Error(`Cloudinary ${path}: ${msg}`);
  }
  return body;
}

/** Stores the file as is (no transformation) under `publicId`; uploading the same id again replaces it. */
export async function uploadAsset(cfg: CloudinaryConfig, file: Blob, o: { resourceType: ResourceType; publicId: string }): Promise<CloudAsset> {
  const form = await signedForm(cfg, { public_id: o.publicId, overwrite: "true" });
  form.append("file", file, o.resourceType === "video" ? "upload.mp4" : "upload.jpg"); // without a file name it is not sent as a file part
  const body = await call(cfg, `${o.resourceType}/upload`, form, UPLOAD_TIMEOUT_MS);
  const url = typeof body.secure_url === "string" ? body.secure_url : "";
  const bytes = typeof body.bytes === "number" ? body.bytes : -1;
  if (!url.startsWith("https://")) throw new Error("Cloudinary upload: no secure_url in the answer");
  if (bytes !== file.size) throw new Error(`Cloudinary upload: stored ${bytes} bytes, sent ${file.size}`);
  return { publicId: String(body.public_id ?? o.publicId), url, resourceType: o.resourceType, bytes };
}

/** Deletes the asset and its CDN copies. An asset that is already gone counts as deleted. */
export async function destroyAsset(cfg: CloudinaryConfig, a: { publicId: string; resourceType: ResourceType }): Promise<void> {
  const form = await signedForm(cfg, { public_id: a.publicId, invalidate: "true" });
  const body = await call(cfg, `${a.resourceType}/destroy`, form, 30_000);
  if (body.result !== "ok" && body.result !== "not found") throw new Error(`Cloudinary destroy: ${String(body.result)}`);
}
