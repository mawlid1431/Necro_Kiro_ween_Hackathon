import type { Id } from "@backend/convex/_generated/dataModel";

export const IMAGE_ACCEPT = ["image/jpeg", "image/png"];
export const VIDEO_ACCEPT = ["video/mp4", "video/quicktime", "video/webm"];
export const MAX_IMAGE = 8 * 1024 * 1024;
export const MAX_VIDEO = 100 * 1024 * 1024;

/** POSTs a file to a Convex upload URL, reporting progress (a video can take a while). */
export function uploadFile(url: string, file: File, onProgress: (pct: number) => void, failed = "The upload failed. Try again."): Promise<{ storageId: Id<"_storage"> }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(failed));
      try {
        resolve(JSON.parse(xhr.responseText) as { storageId: Id<"_storage"> });
      } catch {
        reject(new Error(failed));
      }
    };
    xhr.onerror = () => reject(new Error(failed));
    xhr.send(file);
  });
}
