/** Turn common share-page URLs into a direct https file link Necro can download. */
export function directDownloadUrl(raw: string): { url: string; note?: string } | { error: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { error: "videoUrl is not a valid URL." };
  }
  if (u.protocol !== "https:") return { error: "videoUrl must be an https:// link." };

  // Google Drive: /file/d/FILE_ID/view → uc?export=download&id=FILE_ID
  if (/(^|\.)drive\.google\.com$/i.test(u.hostname)) {
    const m = u.pathname.match(/\/file\/d\/([^/]+)/) || u.searchParams.get("id");
    const id = typeof m === "string" ? m : m?.[1];
    if (!id) return { error: "Google Drive link must be a file share (/file/d/… or ?id=…). Folders are not supported." };
    return {
      url: `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`,
      note: "Converted Google Drive share link to a direct download. The file must be shared with 'Anyone with the link'.",
    };
  }

  // Dropbox: www.dropbox.com/...?... → dl.dropboxusercontent.com or dl=1
  if (/(^|\.)dropbox\.com$/i.test(u.hostname) || /(^|\.)dropboxusercontent\.com$/i.test(u.hostname)) {
    u.searchParams.set("dl", "1");
    if (u.hostname === "www.dropbox.com") u.hostname = "dl.dropboxusercontent.com";
    return { url: u.toString(), note: "Converted Dropbox share link to a direct download." };
  }

  return { url: u.toString() };
}
