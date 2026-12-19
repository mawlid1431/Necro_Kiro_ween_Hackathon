// Where post media lives until it is posted: Cloudinary first, ImageKit when Cloudinary can't take the file (down, full,
// refusing it). Every stored file remembers its provider (uploads.cloud.provider, absent = Cloudinary), so reading,
// posting and deleting always go to the store that holds it. Browser/assistant uploads get a Cloudinary ticket plus an
// ImageKit fallback ticket; the server reads back whichever one arrived before it becomes media.
import * as cld from "./cloudinary";
import * as ik from "./imagekit";
import type { CloudAsset, ResourceType } from "./cloudinary";

export type Provider = "cloudinary" | "imagekit";
export type StoredAsset = CloudAsset & { provider: Provider };
export type Ticket = { url: string; fields: Record<string, string>; publicId: string; provider: Provider };
export type Tickets = Ticket & { fallback?: Ticket };

type Env = Record<string, string | undefined>;
export const configs = (env: Env = process.env) => ({ cloudinary: cld.cloudinaryConfig(env), imagekit: ik.imagekitConfig(env) });
/** Some store is set up (otherwise files stay in Convex storage, as in tests and local dev). */
export const anyStore = (env: Env = process.env) => {
  const c = configs(env);
  return !!(c.cloudinary || c.imagekit);
};
export const providerOf = (cloud: { provider?: Provider } | undefined): Provider => cloud?.provider ?? "cloudinary";
/** Which store a browser-upload id points at: ImageKit ids are paths with an extension. */
export const providerOfUploadId = (publicId: string): Provider => (ik.isImageKitPath(publicId) ? "imagekit" : "cloudinary");

const randomName = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);

/** Network errors, timeouts and 5xx/429 are worth one more try; a refusal (bad file, quota, size) is not. */
export function transient(e: unknown): boolean {
  const m = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /TimeoutError|AbortError|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket|HTTP 5\d\d|HTTP 429|Server Error|Service Unavailable|Bad Gateway/i.test(m);
}

async function withRetry<T>(fn: () => Promise<T>, tries = 2, waitMs = 1500): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || !transient(e)) throw e;
      await new Promise((r) => setTimeout(r, waitMs * i));
    }
  }
}

export type Uploaders = {
  cloudinary: (file: Blob, o: { resourceType: ResourceType; publicId: string }) => Promise<CloudAsset>;
  imagekit: (file: Blob, o: { resourceType: ResourceType; path: string }) => Promise<CloudAsset>;
};

function realUploaders(env: Env): Uploaders {
  const c = configs(env);
  return {
    cloudinary: (file, o) => cld.uploadAsset(c.cloudinary!, file, o),
    imagekit: (file, o) => ik.uploadAsset(c.imagekit!, file, o),
  };
}

/**
 * Stores a checked file: Cloudinary (one retry on network trouble), then ImageKit if Cloudinary failed or isn't set up.
 * `base` is "necro/posts/<user>/<name>" (no extension). Throws only when every configured store failed.
 */
export async function uploadWithFallback(
  file: Blob,
  o: { resourceType: ResourceType; base: string; contentType?: string },
  env: Env = process.env,
  uploaders: Uploaders = realUploaders(env),
  log: (ev: Record<string, unknown>) => void = (ev) => console.warn(JSON.stringify(ev)),
): Promise<StoredAsset> {
  const c = configs(env);
  const errors: string[] = [];
  if (c.cloudinary) {
    try {
      return { ...(await withRetry(() => uploaders.cloudinary(file, { resourceType: o.resourceType, publicId: o.base }))), provider: "cloudinary" };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      errors.push(`Cloudinary: ${error}`);
      log({ ev: "media-store-fallback", from: "cloudinary", to: c.imagekit ? "imagekit" : null, bytes: file.size, error });
    }
  }
  if (c.imagekit) {
    try {
      const path = `${o.base}.${ik.extFor(o.contentType, o.resourceType)}`;
      return { ...(await withRetry(() => uploaders.imagekit(file, { resourceType: o.resourceType, path }))), provider: "imagekit" };
    } catch (e) {
      errors.push(`ImageKit: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw new Error(errors.length ? `Could not store the file. ${errors.join(" ")}` : "No media store is configured.");
}

/** Browser/assistant upload tickets for one new file under the user's folder: Cloudinary, with ImageKit as the fallback. */
export async function ticketsFor(o: { userId: string; resourceType: ResourceType; contentType?: string }, env: Env = process.env): Promise<Tickets | null> {
  const c = configs(env);
  const base = `${cld.folderFor(o.userId)}/${randomName()}`;
  const ikTicket = async (): Promise<Ticket | undefined> => {
    if (!c.imagekit) return undefined;
    const path = `${base}.${ik.extFor(o.contentType, o.resourceType)}`;
    return { ...(await ik.browserUpload(c.imagekit, { path })), publicId: path, provider: "imagekit" };
  };
  if (c.cloudinary) {
    const main: Ticket = { ...(await cld.browserUpload(c.cloudinary, { resourceType: o.resourceType, publicId: base })), publicId: base, provider: "cloudinary" };
    const fallback = await ikTicket();
    return fallback ? { ...main, fallback } : main;
  }
  const only = await ikTicket();
  return only ?? null;
}

/** Reads back what a browser upload stored (never trusting the client). Null when it isn't there. */
export async function readBack(provider: Provider, a: { publicId: string; resourceType: ResourceType }, env: Env = process.env): Promise<StoredAsset | null> {
  const c = configs(env);
  if (provider === "imagekit") {
    if (!c.imagekit) return null;
    const asset = await withRetry(() => ik.getAsset(c.imagekit!, a));
    return asset ? { ...asset, provider } : null;
  }
  if (!c.cloudinary) return null;
  const asset = await withRetry(() => cld.getAsset(c.cloudinary!, a));
  return asset ? { ...asset, provider } : null;
}

/** Deletes a stored file from its store and confirms it is gone (throws if it is still there). */
export async function destroyConfirmed(a: { provider?: Provider; publicId: string; resourceType: ResourceType }, env: Env = process.env): Promise<void> {
  const c = configs(env);
  const provider = a.provider ?? "cloudinary";
  if (provider === "imagekit") {
    if (!c.imagekit) throw new Error("ImageKit is not configured, so the file can't be deleted yet.");
    await ik.destroyAsset(c.imagekit, a);
    if (await ik.getAsset(c.imagekit, a)) throw new Error("ImageKit still has the file after the delete");
    return;
  }
  if (!c.cloudinary) throw new Error("Cloudinary is not configured, so the file can't be deleted yet.");
  await cld.destroyAsset(c.cloudinary, a);
  if (await cld.getAsset(c.cloudinary, a)) throw new Error("Cloudinary still has the asset after the delete");
}

/** Best-effort delete of a file that was just stored but is not wanted (bad type, duplicate, failed save). */
export async function discard(a: { provider: Provider; publicId: string; resourceType: ResourceType }, env: Env = process.env): Promise<void> {
  const c = configs(env);
  if (a.provider === "imagekit") await (c.imagekit ? ik.destroyAsset(c.imagekit, a) : Promise.resolve()).catch(() => {});
  else await (c.cloudinary ? cld.destroyAsset(c.cloudinary, a) : Promise.resolve()).catch(() => {});
}

/** An H.264 MP4 rendition of a stored WebM (Instagram and LinkedIn can't take WebM), or null. */
export const mp4RenditionUrl = (url: string): string | null => cld.cloudinaryMp4Url(url) ?? ik.imagekitMp4Url(url);

/** The `uploads.cloud` value for a stored file (provider only written for ImageKit; absent means Cloudinary). */
export function cloudField(a: StoredAsset): { publicId: string; url: string; resourceType: ResourceType; provider?: "imagekit" } {
  return { publicId: a.publicId, url: a.url, resourceType: a.resourceType, ...(a.provider === "imagekit" ? { provider: "imagekit" as const } : {}) };
}
