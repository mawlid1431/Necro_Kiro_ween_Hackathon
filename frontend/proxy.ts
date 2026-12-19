import { clerkMiddleware } from "@clerk/nextjs/server";

// Next.js 16 renamed middleware.ts to proxy.ts. Clerk 7 deprecates path-based
// protection here, so this only attaches the session; app/(app)/layout.tsx and
// every Convex function do the real auth checks.
export default clerkMiddleware();

// CPU guard (Dec 2026): on Vercel the proxy is its own function invocation, so it runs ONLY on routes whose
// server code calls auth() / currentUser(). Every page (public or signed-in) gets its Clerk session in the
// browser (ClerkProvider + UserGate) and its data from Convex, so pages need no proxy and stay on the CDN.
// Machine endpoints (/api/mcp, /api/render, /api/media, /oauth/*, /.well-known) use Bearer tokens or server
// secrets; running Clerk there made it try to verify every MCP Bearer token as a Clerk session.
// Add a path here only if its server code starts calling auth().
export const config = {
  // /oauth/authorize stays on, as before, so the consent decision keeps its server-side Clerk context. It is
  // opened only when someone connects an AI app, so it costs ~nothing.
  matcher: ["/api/link-preview", "/api/post-image", "/oauth/authorize"],
};
