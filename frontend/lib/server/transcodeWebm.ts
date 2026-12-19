import "server-only";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);

/** WebM bytes in, H.264/AAC MP4 bytes out. Used when Instagram or LinkedIn is the destination. */
export function transcodeWebmToMp4(bytes: Uint8Array): Uint8Array {
  const ffmpegPath = require("ffmpeg-static") as string | null;
  if (!ffmpegPath) throw new Error("ffmpeg is not available on this server.");
  const dir = mkdtempSync(join(tmpdir(), "necro-webm-"));
  try {
    const input = join(dir, "in.webm");
    const output = join(dir, "out.mp4");
    writeFileSync(input, bytes);
    const r = spawnSync(
      ffmpegPath,
      // 'veryfast': far less encode CPU than the default 'medium', slightly larger file (CPU guard).
      ["-y", "-i", input, "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", output],
      { encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error((r.stderr || r.stdout || "ffmpeg failed").slice(0, 400));
    return new Uint8Array(readFileSync(output));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
