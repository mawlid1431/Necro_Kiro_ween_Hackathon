// Pushes server-side variables from backend/.env.local to the Convex deployment
// (Convex functions read Convex env vars, not .env.local).
// Run from backend/:  bun run env:push            (dev deployment)
//                     bun run env:push -- --prod  (production deployment)
// Values are passed as process arguments, never through a shell, and never printed.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const PUSH = [
  "CLERK_JWT_ISSUER_DOMAIN",
  "APP_URL",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GOOGLE_PAID_TIER",
  "AI_CHAIN_SEANCE",
  "AI_CHAIN_RESURRECT",
  "AI_CHAIN_DOCTOR",
  "AI_CHAIN_BRIEFING",
  "AI_CHAIN_ASK",
  "AI_EMBED_MODEL",
  "AI_CHAIN_CAPTION", // optional: image-capable models for "Write with AI" (default: paid OpenRouter vision models)
  "AI_BUDGET_GROQ",
  "AI_BUDGET_GOOGLE",
  "AI_BUDGET_OPENROUTER",
  "AI_BUDGET_OPENROUTER_FREE",
  "MCP_SERVER_SECRET",
  "AGENT_SERVER_SECRET",
  "NECRO_BOT_CONTACT_URL",
  // Connectors (docs/specs/connectors.md). Unset platforms show "Not set up yet".
  "SOCIAL_TOKEN_KEY",
  "POST_IMAGE_SECRET",
  "LINKEDIN_CLIENT_ID",
  "LINKEDIN_CLIENT_SECRET",
  "LINKEDIN_ANALYTICS_SCOPES", // optional: set to 1 after Community Management API is approved
  "X_CLIENT_ID",
  "X_CLIENT_SECRET",
  "INSTAGRAM_APP_ID",
  "INSTAGRAM_APP_SECRET",
  "TIKTOK_CLIENT_KEY",
  "TIKTOK_CLIENT_SECRET",
  "TIKTOK_ANALYTICS_SCOPES", // optional: set to 1 after sandbox has video.list + user.info.stats
  "YOUTUBE_CLIENT_ID", // Google Cloud OAuth client (Web application), YouTube Data API v3 enabled
  "YOUTUBE_CLIENT_SECRET",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
];

const prod = process.argv.includes("--prod");
const env = new Map<string, string>();
for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env.set(m[1], m[2].trim());
}

let failed = 0;
for (const key of PUSH) {
  const value = env.get(key);
  if (!value) {
    console.log(`skip  ${key} (not set in .env.local)`);
    continue;
  }
  const args = ["convex", "env", "set", ...(prod ? ["--prod"] : []), key, value];
  const r = spawnSync("bunx", args, { stdio: ["ignore", "ignore", "pipe"], shell: false });
  if (r.status === 0) console.log(`set   ${key}`);
  else {
    failed++;
    console.log(`FAIL  ${key}: ${r.stderr.toString().trim().split("\n").pop()}`);
  }
}
process.exit(failed ? 1 : 0);
