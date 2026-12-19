import "server-only";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRecipe, sceneSvg, type VideoRecipe } from "@backend/lib/media/videoRecipe";

// Native addons + ffmpeg binary: load via createRequire so Turbopack never places .node files in ESM chunks.
const require = createRequire(import.meta.url);

/** Turn a validated recipe JSON into an MP4 buffer (vertical Shorts-ready). */
export function renderRecipeToMp4(input: unknown): { bytes: Uint8Array; recipe: VideoRecipe; durationSec: number } {
  const parsed = parseRecipe(input);
  if (!parsed.ok) throw new Error(parsed.error);
  const { recipe, durationSec } = parsed;
  const { Resvg } = require("@resvg/resvg-js") as typeof import("@resvg/resvg-js");
  const ffmpegPath = require("ffmpeg-static") as string | null;
  if (!ffmpegPath) throw new Error("ffmpeg is not available on this server.");

  const dir = mkdtempSync(join(tmpdir(), "necro-render-"));
  try {
    const listPath = join(dir, "list.txt");
    const outPath = join(dir, "out.mp4");
    const lines: string[] = [];
    recipe.scenes.forEach((scene, i) => {
      const svg = sceneSvg(scene, recipe.brand, recipe.width, recipe.height);
      const png = new Resvg(svg, { fitTo: { mode: "width", value: recipe.width } }).render().asPng();
      const pngPath = join(dir, `s${i}.png`);
      writeFileSync(pngPath, png);
      // concat demuxer: duration applies to the previous file; repeat last file after its duration
      lines.push(`file '${pngPath.replace(/\\/g, "/")}'`);
      lines.push(`duration ${scene.durationSec}`);
    });
    // last image must be listed again without duration
    const last = join(dir, `s${recipe.scenes.length - 1}.png`).replace(/\\/g, "/");
    lines.push(`file '${last}'`);
    writeFileSync(listPath, lines.join("\n"));

    const r = spawnSync(
      ffmpegPath,
      [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listPath,
        "-vf",
        `scale=${recipe.width}:${recipe.height}:force_original_aspect_ratio=decrease,pad=${recipe.width}:${recipe.height}:(ow-iw)/2:(oh-ih)/2,fps=${recipe.fps},format=yuv420p`,
        "-c:v",
        "libx264",
        // Still slides: 'veryfast' + 'stillimage' cut encode CPU several times over the default 'medium' (CPU guard).
        "-preset",
        "veryfast",
        "-tune",
        "stillimage",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
        outPath,
      ],
      { encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error((r.stderr || r.stdout || "ffmpeg failed").slice(0, 400));
    return { bytes: new Uint8Array(readFileSync(outPath)), recipe, durationSec };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
