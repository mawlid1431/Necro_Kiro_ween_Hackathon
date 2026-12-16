// JSON recipe an AI assistant sends over MCP; Necro renders it server-side (no file leaves the sandbox).
import { z } from "zod";

export const MAX_RENDER_SEC = 180; // 3 minutes
export const DEFAULT_WIDTH = 1080;
export const DEFAULT_HEIGHT = 1920;
export const DEFAULT_FPS = 30;

const textEl = z.object({
  text: z.string().min(1).max(500),
  role: z.enum(["title", "subtitle", "body", "caption", "handle"]).default("body"),
  x: z.number().min(0).max(1).optional(),
  y: z.number().min(0).max(1).optional(),
});

const diagramNode = z.object({
  id: z.string().min(1).max(40),
  label: z.string().min(1).max(80),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

const diagramEdge = z.object({
  from: z.string().min(1).max(40),
  to: z.string().min(1).max(40),
});

export const sceneSchema = z.object({
  id: z.string().min(1).max(40),
  durationSec: z.number().min(0.5).max(30),
  template: z.enum(["title", "diagram", "phone", "stat", "end"]),
  texts: z.array(textEl).max(8).default([]),
  nodes: z.array(diagramNode).max(12).optional(),
  edges: z.array(diagramEdge).max(20).optional(),
  statValue: z.string().max(24).optional(),
  statLabel: z.string().max(80).optional(),
  background: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
});

export const captionSchema = z.object({
  text: z.string().min(1).max(200),
  startSec: z.number().min(0),
  keyword: z.string().max(40).optional(),
});

export const recipeSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  width: z.number().int().min(720).max(1080).default(DEFAULT_WIDTH),
  height: z.number().int().min(720).max(1920).default(DEFAULT_HEIGHT),
  fps: z.number().int().min(24).max(30).default(DEFAULT_FPS),
  scenes: z.array(sceneSchema).min(1).max(40),
  captions: z.array(captionSchema).max(60).default([]),
  voiceover: z
    .object({
      script: z.string().max(4000).optional(),
      voice: z.string().max(40).optional(),
      chunks: z.array(z.object({ text: z.string().max(500), startSec: z.number().min(0) })).max(40).optional(),
    })
    .optional(),
  musicStyle: z.string().max(80).optional(),
  brand: z
    .object({
      handle: z.string().max(40).optional(),
      primary: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
      secondary: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    })
    .optional(),
});

export type VideoRecipe = z.infer<typeof recipeSchema>;
export type VideoScene = z.infer<typeof sceneSchema>;

/** Validate and return the recipe, or a clear agent-fixable error string. */
export function parseRecipe(input: unknown): { ok: true; recipe: VideoRecipe; durationSec: number } | { ok: false; error: string } {
  const r = recipeSchema.safeParse(input);
  if (!r.success) {
    const issue = r.error.issues[0];
    const path = issue?.path?.length ? issue.path.join(".") : "recipe";
    return { ok: false, error: `${path}: ${issue?.message ?? "invalid recipe"}` };
  }
  const recipe = r.data;
  const durationSec = recipe.scenes.reduce((n, s) => n + s.durationSec, 0);
  if (durationSec > MAX_RENDER_SEC) {
    return { ok: false, error: `Total duration is ${durationSec.toFixed(1)} s; max is ${MAX_RENDER_SEC} s (3 minutes).` };
  }
  if (durationSec < 1) return { ok: false, error: "Total duration must be at least 1 second." };
  for (const c of recipe.captions) {
    if (c.startSec > durationSec + 0.05) return { ok: false, error: `caption "${c.text.slice(0, 40)}" starts after the video ends.` };
  }
  return { ok: true, recipe, durationSec };
}

/** SVG for one scene (uploaded to Cloudinary as an image frame). */
export function sceneSvg(scene: VideoScene, brand: VideoRecipe["brand"], width: number, height: number): string {
  const bg = scene.background ?? brand?.primary ?? "#0B1020";
  const accent = brand?.secondary ?? "#5EEAD4";
  const handle = brand?.handle ? `@${brand.handle.replace(/^@/, "")}` : "";
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const title = scene.texts.find((t) => t.role === "title")?.text ?? scene.texts[0]?.text ?? "";
  const sub = scene.texts.find((t) => t.role === "subtitle" || t.role === "body")?.text ?? "";
  const caption = scene.texts.find((t) => t.role === "caption")?.text ?? "";

  let body = "";
  if (scene.template === "title") {
    body = `
      <text x="${width / 2}" y="${height * 0.42}" fill="#F8FAFC" font-size="72" font-family="Arial,sans-serif" font-weight="700" text-anchor="middle">${escape(title)}</text>
      <text x="${width / 2}" y="${height * 0.52}" fill="#94A3B8" font-size="36" font-family="Arial,sans-serif" text-anchor="middle">${escape(sub)}</text>`;
  } else if (scene.template === "stat") {
    body = `
      <text x="${width / 2}" y="${height * 0.4}" fill="${accent}" font-size="120" font-family="Arial,sans-serif" font-weight="700" text-anchor="middle">${escape(scene.statValue ?? title)}</text>
      <text x="${width / 2}" y="${height * 0.52}" fill="#F8FAFC" font-size="40" font-family="Arial,sans-serif" text-anchor="middle">${escape(scene.statLabel ?? sub)}</text>`;
  } else if (scene.template === "end") {
    body = `
      <text x="${width / 2}" y="${height * 0.42}" fill="#F8FAFC" font-size="64" font-family="Arial,sans-serif" font-weight="700" text-anchor="middle">${escape(title || "Follow for more")}</text>
      <text x="${width / 2}" y="${height * 0.52}" fill="${accent}" font-size="44" font-family="Arial,sans-serif" text-anchor="middle">${escape(handle || sub)}</text>`;
  } else if (scene.template === "phone") {
    const x = width * 0.2;
    const y = height * 0.22;
    const w = width * 0.6;
    const h = height * 0.45;
    body = `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="40" fill="#111827" stroke="#334155" stroke-width="6"/>
      <rect x="${x + 16}" y="${y + 16}" width="${w - 32}" height="${h - 32}" rx="28" fill="#020617"/>
      <text x="${width / 2}" y="${y + h / 2}" fill="#F8FAFC" font-size="40" font-family="Arial,sans-serif" text-anchor="middle">${escape(title)}</text>
      <text x="${width / 2}" y="${y + h + 80}" fill="#94A3B8" font-size="32" font-family="Arial,sans-serif" text-anchor="middle">${escape(sub)}</text>`;
  } else {
    // diagram
    const nodes = scene.nodes ?? [];
    const edges = scene.edges ?? [];
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const lines = edges
      .map((e) => {
        const a = nodeMap.get(e.from);
        const b = nodeMap.get(e.to);
        if (!a || !b) return "";
        return `<line x1="${a.x * width}" y1="${a.y * height}" x2="${b.x * width}" y2="${b.y * height}" stroke="${accent}" stroke-width="4"/>`;
      })
      .join("");
    const boxes = nodes
      .map((n) => {
        const nx = n.x * width;
        const ny = n.y * height;
        return `<rect x="${nx - 120}" y="${ny - 40}" width="240" height="80" rx="16" fill="#111827" stroke="${accent}" stroke-width="3"/>
          <text x="${nx}" y="${ny + 10}" fill="#F8FAFC" font-size="28" font-family="Arial,sans-serif" text-anchor="middle">${escape(n.label)}</text>`;
      })
      .join("");
    body = `${lines}${boxes}
      <text x="${width / 2}" y="${height * 0.12}" fill="#F8FAFC" font-size="44" font-family="Arial,sans-serif" font-weight="700" text-anchor="middle">${escape(title)}</text>`;
  }

  if (caption) {
    body += `<text x="${width / 2}" y="${height * 0.88}" fill="#E2E8F0" font-size="34" font-family="Arial,sans-serif" text-anchor="middle">${escape(caption)}</text>`;
  }
  if (handle && scene.template !== "end") {
    body += `<text x="${width - 48}" y="${height - 48}" fill="#64748B" font-size="28" font-family="Arial,sans-serif" text-anchor="end">${escape(handle)}</text>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="${bg}"/>
  ${body}
</svg>`;
}
