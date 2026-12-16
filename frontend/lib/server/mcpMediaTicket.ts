// Pure ticket helpers (no Next.js runtime): used by /api/mcp/media and by MCP tools (also imported from backend tests).
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Id } from "@backend/convex/_generated/dataModel";

/** One hour: enough to split a 100 MB file and PUT every chunk. */
export const TICKET_TTL_MS = 3_600_000;

export type MediaTicket = {
  userId: Id<"users">;
  keyId: Id<"apiKeys"> | Id<"mcpGrants">;
  exp: number;
};

/** Opaque ticket from an authenticated MCP tool call: the assistant's curl has no Bearer token. */
export function issueMediaTicket(
  secret: string,
  a: { userId: Id<"users">; keyId: Id<"apiKeys"> | Id<"mcpGrants"> },
  now = Date.now(),
): string {
  const payload = Buffer.from(JSON.stringify({ userId: a.userId, keyId: a.keyId, exp: now + TICKET_TTL_MS }), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyMediaTicket(secret: string, ticket: string, now = Date.now()): MediaTicket | null {
  const [payload, sig] = ticket.split(".");
  if (!payload || !sig) return null;
  const expect = createHmac("sha256", secret).update(payload).digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as MediaTicket;
    if (!data.userId || !data.keyId || typeof data.exp !== "number" || data.exp < now) return null;
    return data;
  } catch {
    return null;
  }
}
