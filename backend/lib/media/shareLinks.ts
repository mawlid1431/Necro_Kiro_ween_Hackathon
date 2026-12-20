/** Turn common share-page URLs into a direct https file link Necro can download. */

export type ShareHost = "Google Drive" | "Dropbox";

const isDrive = (host: string) => /(^|\.)drive\.google\.com$/i.test(host) || /(^|\.)docs\.google\.com$/i.test(host) || /^drive\.usercontent\.google\.com$/i.test(host);
const isDropbox = (host: string) => /(^|\.)dropbox\.com$/i.test(host) || /(^|\.)dropboxusercontent\.com$/i.test(host);

/** Which file-sharing service a link belongs to, for plain error messages. */
export function shareHostOf(raw: string): ShareHost | null {
  try {
    const h = new URL(raw).hostname;
    return isDrive(h) ? "Google Drive" : isDropbox(h) ? "Dropbox" : null;
  } catch {
    return null;
  }
}

/** How to make a link public, per service. */
export const MAKE_PUBLIC: Record<ShareHost, string> = {
  "Google Drive": "In Google Drive: Share → General access → \"Anyone with the link\" (Viewer), then send the link again.",
  Dropbox: "In Dropbox: Share → \"Anyone with this link can view\", copy that link and send it again.",
};

export function directDownloadUrl(raw: string): { url: string; note?: string } | { error: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { error: "videoUrl is not a valid URL." };
  }
  if (u.protocol !== "https:") return { error: "videoUrl must be an https:// link." };

  // Google Drive: /file/d/FILE_ID/view, open?id=, uc?id= → the direct download host. confirm=t skips Drive's
  // "can't scan this file for viruses" page that big files get, so Necro receives the file itself.
  if (isDrive(u.hostname)) {
    const m = u.pathname.match(/\/file\/d\/([^/]+)/);
    const id = m?.[1] ?? u.searchParams.get("id");
    if (!id || /\/folders?\//.test(u.pathname)) return { error: "That Google Drive link is not a single file. Share the video file itself (drive.google.com/file/d/…), not a folder." };
    return {
      url: `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`,
      note: "Google Drive share link turned into a direct download. The file must be shared with 'Anyone with the link'.",
    };
  }

  // Dropbox: ?dl=0 shows a page; dl=1 sends the file. Works for old /s/ and new /scl/fi/ links.
  if (isDropbox(u.hostname)) {
    if (/\/(home|sh)\//.test(u.pathname)) return { error: "That Dropbox link is a folder or your own Dropbox page. Share the video file itself and use its link." };
    u.searchParams.delete("raw");
    u.searchParams.set("dl", "1");
    return { url: u.toString(), note: "Dropbox share link turned into a direct download." };
  }

  return { url: u.toString() };
}
