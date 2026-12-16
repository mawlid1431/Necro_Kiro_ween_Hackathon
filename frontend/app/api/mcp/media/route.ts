import { createHash } from "node:crypto";
import { api } from "@backend/convex/_generated/api";
import { CHUNK_BYTES } from "@backend/lib/media/videoUpload";
import { CORS, originOf, preflight } from "@/lib/server/mcpOAuth";
import { convexServer, serverSecret } from "@/lib/server/convex";
import { verifyMediaTicket } from "@/lib/server/mcpMediaTicket";

// Same-origin video ingest for sandboxed assistants (claude.ai) that can reach Necro's MCP host but not
// api.cloudinary.com or *.convex.cloud. They get a one-time ticket from upload_post_video, then curl binary
// chunks here (no base64 through the chat). We forward into the existing MCP chunked pipeline → Cloudinary.

export const maxDuration = 300;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS } });
}

function ticketOf(req: Request): string | null {
  const url = new URL(req.url);
  return url.searchParams.get("ticket") ?? req.headers.get("x-necro-upload-ticket");
}

type AuthOk = { secret: string; userId: ReturnType<typeof verifyMediaTicket> extends infer T ? NonNullable<T>["userId"] : never; keyId: NonNullable<ReturnType<typeof verifyMediaTicket>>["keyId"]; convex: ReturnType<typeof convexServer> };
type AuthFail = { error: Response };

async function auth(req: Request): Promise<AuthOk | AuthFail> {
  const ticket = ticketOf(req);
  if (!ticket) return { error: json(401, { error: "UNAUTHORIZED", message: "Pass ticket= from upload_post_video (or X-Necro-Upload-Ticket)." }) };
  let secret: string;
  try {
    secret = serverSecret("MCP_SERVER_SECRET");
  } catch {
    return { error: json(503, { error: "NOT_CONFIGURED", message: "The MCP server is not configured." }) };
  }
  const who = verifyMediaTicket(secret, ticket);
  if (!who) return { error: json(401, { error: "UNAUTHORIZED", message: "Upload ticket expired or invalid. Call upload_post_video again." }) };
  return { secret, userId: who.userId, keyId: who.keyId, convex: convexServer() };
}

/** Start a chunked upload, or finish one. */
export async function POST(req: Request): Promise<Response> {
  const a = await auth(req);
  if ("error" in a) return a.error;
  const { secret, userId, keyId, convex } = a;
  const k = { secret, userId, keyId };

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json(400, { error: "INVALID_INPUT", message: "JSON body required." });
  }
  const phase = String(body.phase ?? "");

  try {
    if (phase === "start") {
      const fileName = String(body.fileName ?? "");
      const mimeType = String(body.mimeType ?? "video/mp4");
      const totalBytes = Number(body.totalBytes);
      const sha256 = String(body.sha256 ?? "");
      const chunkSize = body.chunkSize !== undefined ? Number(body.chunkSize) : CHUNK_BYTES;
      const started = await convex.mutation(api.mcpVideo.start, { ...k, fileName, mimeType, totalBytes, sha256, chunkSize });
      const origin = originOf(req);
      return json(200, {
        ...started,
        putUrl: `${origin}/api/mcp/media`,
        next:
          `For i in 0..${started.chunkCount - 1}: PUT ${origin}/api/mcp/media?ticket=…&uploadId=${started.uploadId}&index=i ` +
          `with Content-Type application/octet-stream and the raw bytes of chunk i (size ${started.chunkSize}, last chunk may be shorter). ` +
          `Then POST { "phase": "finish", "uploadId": "${started.uploadId}" } to the same URL with the ticket. ` +
          `Example: split -b ${started.chunkSize} -d video.mp4 /tmp/necro-chunk. && for i in $(seq 0 $((${started.chunkCount} - 1))); do ` +
          `curl -sS -X PUT "${origin}/api/mcp/media?ticket=TICKET&uploadId=${started.uploadId}&index=$i" -H "Content-Type: application/octet-stream" ` +
          `--data-binary @/tmp/necro-chunk.$(printf '%02d' $i); done`,
      });
    }
    if (phase === "finish") {
      const uploadId = String(body.uploadId ?? "");
      if (!uploadId) return json(400, { error: "INVALID_INPUT", message: "uploadId required." });
      const result = await convex.action(api.mcpVideoNode.finishVideoUpload, { ...k, uploadId });
      return json(200, result);
    }
    return json(400, { error: "INVALID_INPUT", message: 'phase must be "start" or "finish".' });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return json(400, { error: "FAILED", message: message.slice(0, 400) });
  }
}

/** One binary chunk (not base64): bridges into mcpVideo.chunk. */
export async function PUT(req: Request): Promise<Response> {
  const a = await auth(req);
  if ("error" in a) return a.error;
  const { secret, userId, keyId, convex } = a;
  const url = new URL(req.url);
  const uploadId = url.searchParams.get("uploadId") ?? "";
  const index = Number(url.searchParams.get("index"));
  if (!uploadId || !Number.isInteger(index) || index < 0) {
    return json(400, { error: "INVALID_INPUT", message: "putUrl needs uploadId and index query params." });
  }
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength === 0) return json(400, { error: "INVALID_INPUT", message: "Empty chunk body." });
  if (buf.byteLength > CHUNK_BYTES) {
    return json(400, { error: "INVALID_INPUT", message: `Chunk too large: max ${CHUNK_BYTES} bytes raw.` });
  }
  const dataBase64 = Buffer.from(buf).toString("base64");
  const chunkSha256 = createHash("sha256").update(buf).digest("hex");
  try {
    const result = await convex.mutation(api.mcpVideo.chunk, {
      secret,
      userId,
      keyId,
      uploadId,
      index,
      dataBase64,
      chunkSha256,
    });
    return json(200, result);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return json(400, { error: "FAILED", message: message.slice(0, 400) });
  }
}

export const OPTIONS = preflight;
