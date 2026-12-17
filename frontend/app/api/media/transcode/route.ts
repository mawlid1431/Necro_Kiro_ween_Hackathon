import { createHmac, timingSafeEqual } from "node:crypto";
import { serverSecret } from "@/lib/server/convex";
import { transcodeWebmToMp4 } from "@/lib/server/transcodeWebm";

export const maxDuration = 300;

const MAX_BYTES = 100 * 1024 * 1024;

function signed(secret: string, exp: number, length: number, sig: string): boolean {
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expect = createHmac("sha256", secret).update(`${exp}.${length}`).digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** Convex cannot run ffmpeg. It sends a WebM here and gets back the MP4 Instagram and LinkedIn will accept. */
export async function POST(req: Request): Promise<Response> {
  let secret: string;
  try {
    secret = serverSecret("MCP_SERVER_SECRET");
  } catch {
    return Response.json({ message: "Conversion is not set up." }, { status: 503 });
  }
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength < 1024 || bytes.byteLength > MAX_BYTES) {
    return Response.json({ message: "This video is the wrong size to convert." }, { status: 400 });
  }
  const exp = Number(req.headers.get("x-necro-exp"));
  if (!signed(secret, exp, bytes.byteLength, req.headers.get("x-necro-sig") ?? "")) {
    return Response.json({ message: "This conversion request is not signed." }, { status: 401 });
  }
  try {
    const mp4 = transcodeWebmToMp4(bytes);
    const copy = new Uint8Array(mp4.byteLength);
    copy.set(mp4);
    return new Response(new Blob([copy], { type: "video/mp4" }), { headers: { "content-type": "video/mp4" } });
  } catch {
    return Response.json({ message: "Necro could not convert this WebM into an MP4." }, { status: 422 });
  }
}
