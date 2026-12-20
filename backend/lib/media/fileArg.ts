// A whole file passed as ONE tool argument: base64 (optionally a data: URL), as an assistant's app fills it from a
// local file reference. Pure, so tests and actions share it.
import { createHash } from "node:crypto";

/**
 * The most one MCP call can carry. Necro's MCP endpoint runs on Vercel, which caps a request body at 4.5 MB, and
 * base64 adds a third: 3 MB of video is about 4 MB of text. Bigger files: a Drive/Dropbox link (videoUrl), or chunks.
 */
export const FILE_ARG_MAX_BYTES = 2_900_000; // ~3.9 MB as base64: under the MCP transport's 4 MiB request limit, with room for the rest of the call

/** sha256:<64 hex>:<absolute path>: a file reference the assistant's app did NOT replace with the file. */
const UNFILLED_REF = /^sha256:[0-9a-f]{64}:(\/|[A-Za-z]:[\\/])/i;
const B64 = /^[A-Za-z0-9+/_-]*={0,2}$/;

export function decodeFileArg(raw: string, expectSha256?: string): { bytes: Uint8Array<ArrayBuffer>; sha256: string } | { error: string } {
  let s = raw.trim();
  if (UNFILLED_REF.test(s)) {
    return {
      error:
        "fileBase64 still holds the file reference text, not the file: this app didn't attach the file. Use videoUrl instead " +
        "(put the video in the user's Google Drive, share it as 'Anyone with the link', and pass that link).",
    };
  }
  // A reference's own hash, if the app passed "sha256:<hex>:" in front of the content.
  let refSha: string | undefined;
  const pre = /^sha256:([0-9a-f]{64}):/i.exec(s);
  if (pre) {
    refSha = pre[1].toLowerCase();
    s = s.slice(pre[0].length);
  }
  const data = /^data:[^;,]+;base64,/i.exec(s);
  if (data) s = s.slice(data[0].length);
  s = s.replace(/\s+/g, "");
  if (!s || !B64.test(s)) return { error: "fileBase64 is not base64. Send the file's bytes as standard base64 (or a data:video/mp4;base64,… URL)." };
  const buf = Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const bytes = new Uint8Array(new ArrayBuffer(buf.byteLength));
  bytes.set(buf);
  if (!bytes.byteLength) return { error: "fileBase64 is empty." };
  if (bytes.byteLength > FILE_ARG_MAX_BYTES) {
    return {
      error:
        `This file is ${(bytes.byteLength / 1_048_576).toFixed(1)} MB; one call can carry up to 2.9 MB. ` +
        "Use videoUrl: put it in the user's Google Drive, share it as 'Anyone with the link', and pass that link.",
    };
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const want = (expectSha256 ?? refSha)?.trim().toLowerCase();
  if (want && want !== sha256) {
    return { error: `The file arrived damaged: its SHA-256 is ${sha256.slice(0, 16)}…, not the ${want.slice(0, 16)}… given. Send it again.` };
  }
  return { bytes, sha256 };
}
