import { createHmac, timingSafeEqual } from "node:crypto";
import { api } from "@backend/convex/_generated/api";
import type { Id } from "@backend/convex/_generated/dataModel";
import { folderFor } from "@backend/lib/media/cloudinary";
import { anyStore, uploadWithFallback } from "@backend/lib/media/store";
import { convexServer, serverSecret } from "@/lib/server/convex";
import { renderRecipeToMp4 } from "@/lib/server/renderRecipe";

export const maxDuration = 300;

function okSig(secret: string, renderId: string, exp: number, sig: string): boolean {
  if (exp < Date.now()) return false;
  const expect = createHmac("sha256", secret).update(`${renderId}.${exp}`).digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function POST(req: Request): Promise<Response> {
  let body: { renderId?: string; exp?: number; sig?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "INVALID_INPUT" }, { status: 400 });
  }
  const renderId = body.renderId ?? "";
  const exp = Number(body.exp);
  const sig = body.sig ?? "";
  let secret: string;
  try {
    secret = serverSecret("MCP_SERVER_SECRET");
  } catch {
    return Response.json({ error: "NOT_CONFIGURED" }, { status: 503 });
  }
  if (!okSig(secret, renderId, exp, sig)) return Response.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const convex = convexServer();
  const row = await convex.query(api.mcpVideoRender.publicRow, { renderId: renderId as Id<"videoRenders">, secret });
  if (!row) return Response.json({ error: "NOT_FOUND" }, { status: 404 });
  if (row.status === "done") return Response.json({ ok: true, skipped: true, videoId: row.videoId });

  try {
    await convex.mutation(api.mcpVideoRender.workerMark, { secret, renderId: row._id, status: "rendering" });
    const { bytes, recipe, durationSec } = renderRecipeToMp4(JSON.parse(row.recipe));
    if (!anyStore()) throw new Error("No media store (Cloudinary or ImageKit) is configured on the website.");
    const base = `${folderFor(row.userId)}/render_${row._id}`;
    // Cloudinary first; ImageKit when Cloudinary can't take it (needs IMAGEKIT_* on the website too).
    const asset = await uploadWithFallback(new Blob([Buffer.from(bytes)], { type: "video/mp4" }), { resourceType: "video", base, contentType: "video/mp4" });
    const stored = await convex.action(api.mcpVideoRenderNode.storeRendered, {
      secret,
      userId: row.userId,
      keyId: row.keyId,
      renderId: row._id,
      publicId: asset.provider === "imagekit" ? `${base}.mp4` : asset.publicId,
      url: asset.url,
      ...(asset.provider === "imagekit" ? { provider: "imagekit" as const } : {}),
      bytes: asset.bytes,
      width: recipe.width,
      height: recipe.height,
      durationSec,
    });
    return Response.json({ ok: true, videoId: stored.videoId });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await convex
      .mutation(api.mcpVideoRender.workerMark, { secret, renderId: row._id, status: "failed", error: message.slice(0, 400) })
      .catch(() => undefined);
    return Response.json({ error: "FAILED", message: message.slice(0, 400) }, { status: 500 });
  }
}
