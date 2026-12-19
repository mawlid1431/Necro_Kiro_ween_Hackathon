import type { Id } from "@backend/convex/_generated/dataModel";

export const IMAGE_ACCEPT = ["image/jpeg", "image/png"];
export const VIDEO_ACCEPT = ["video/mp4", "video/quicktime", "video/webm"];
export const MAX_IMAGE = 8 * 1024 * 1024;
export const MAX_VIDEO = 100 * 1024 * 1024;

/** The id of an uploaded image or video (older posts may still hold a Convex storage id). */
export type MediaId = Id<"uploads"> | Id<"_storage">;

/** A signed upload (Cloudinary, or ImageKit as `fallback` when Cloudinary refuses the file). */
type Ticket = { url: string; fields: Record<string, string>; publicId?: string; fallback?: { url: string; fields: Record<string, string>; publicId: string } };

function formFor(fields: Record<string, string>, file: File): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append("file", file);
  return form;
}

/** What uploadMedia needs from Convex (the hooks of the component that uploads). */
export type UploadApi = {
  ticket: (a: { contentType: string; size: number }) => Promise<Ticket | null>;
  registerCloud: (a: { publicId: string; resourceType: "image" | "video" }) => Promise<{ mediaId: Id<"uploads">; url: string; contentType: string }>;
  uploadUrl: () => Promise<string>;
  registerStored: (a: { storageId: Id<"_storage"> }) => Promise<{ mediaId: Id<"uploads">; url: string | null; contentType: string }>;
};

/** POSTs with progress; resolves with the answer's JSON. */
function post(url: string, body: XMLHttpRequestBodyInit, onProgress: (pct: number) => void, failed: string, contentType?: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    if (contentType) xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(failed));
      try {
        resolve(JSON.parse(xhr.responseText) as Record<string, unknown>);
      } catch {
        reject(new Error(failed));
      }
    };
    xhr.onerror = () => reject(new Error(failed));
    xhr.send(body);
  });
}

/**
 * Uploads a post image or video: straight from the browser to Cloudinary with a one-off signed ticket (the server then
 * checks what arrived), or to a Convex upload URL when Cloudinary is not set up. Returns the media id for the post.
 */
export async function uploadMedia(file: File, api: UploadApi, onProgress: (pct: number) => void, failed = "The upload failed. Try again."): Promise<{ mediaId: Id<"uploads">; contentType: string }> {
  const ticket = await api.ticket({ contentType: file.type, size: file.size });
  if (ticket) {
    const resourceType = file.type.startsWith("video/") ? "video" : "image";
    let publicId = ticket.publicId ?? ticket.fields.public_id;
    try {
      await post(ticket.url, formFor(ticket.fields, file), onProgress, failed);
    } catch (e) {
      // Cloudinary refused it (down, full, too big): send the same file to the ImageKit fallback instead.
      if (!ticket.fallback) throw e;
      onProgress(0);
      await post(ticket.fallback.url, formFor(ticket.fallback.fields, file), onProgress, failed);
      publicId = ticket.fallback.publicId;
    }
    const r = await api.registerCloud({ publicId, resourceType });
    return { mediaId: r.mediaId, contentType: r.contentType };
  }
  const answer = await post(await api.uploadUrl(), file, onProgress, failed, file.type);
  const r = await api.registerStored({ storageId: answer.storageId as Id<"_storage"> });
  return { mediaId: r.mediaId, contentType: r.contentType };
}
