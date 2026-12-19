# Necro: Vercel Fluid Active CPU report (2026-12-19)

## 1. Short version
Necro's public pages were already static, and its data lives in Convex, not on Vercel. The waste was in the
Clerk proxy (`frontend/proxy.ts`). It ran on almost every request, including the landing page, docs, robots,
sitemap, every MCP call (`/api/mcp`) and every OAuth call (`/oauth/token`). On machine calls, Clerk also tried
to verify the MCP Bearer token as a Clerk session. That was one extra function run, plus Clerk start-up, on
requests that never use a Clerk cookie. The proxy now runs only on the routes that need Clerk.

The pasted log also shows that **production uses a Clerk development instance** ("Clerk collects telemetry
data from its SDKs when connected to development instances"). Dev instances aren't meant for production.

Most of the pasted log (the `[Nest] … RouterExplorer Mapped …` lines) is **not Necro**. Those lines come from
the `talo-consultant-backend` project (a NestJS cold start: about 45 log lines for one `/api/v1/projects`
request). That project needs its own fix (pattern P7 below).

## 2. Architecture
- Vercel project for `necro.malitos.tech`: Next.js 16.4 (`frontend/`, `cacheComponents: true`), built from the repo root `vercel.json`.
- Data and auth checks: Convex (`backend/convex`), outside Vercel, so Convex calls cost no Vercel CPU.
- Before: `Visitor/bot/MCP client → Proxy function (Clerk) → page or route`
- After: `Visitor/bot → CDN (static, 0 functions)`; `MCP client → /api/mcp only`; `signed-in pages → Proxy → page`.

## 3. Findings
| # | Place | What it does | Impact | Fix |
|---|---|---|---|---|
| P10 | `frontend/proxy.ts` matcher | Clerk proxy on every page and on all `/api`, `/oauth` and `/.well-known` routes | High (grows with traffic, bots and MCP use) | Narrowed to the signed-in area, auth pages, `/oauth/authorize`, `/u/*`, `/api/link-preview`, `/api/post-image` |
| – | Vercel env (Production) | Clerk **development** instance in production, plus telemetry log lines on every cold start | Medium (logs) / risk (dev-instance limits) | Create a Clerk production instance and set its keys in Vercel. Until then, `CLERK_TELEMETRY_DISABLED=1` |
| P7 | `talo-consultant-backend` (another project) | NestJS boots with full route logging on each cold start | Medium, on that project | `logger: ['error','warn']` in production, Swagger off, pooled DB URL |

Checked, nothing to fix:
- P1: public pages are `○ Static`, and nothing uses `force-dynamic` or `no-store` (only `/oauth/authorize` uses `connection()`, on purpose).
- P3: no `revalidateTag`/`revalidatePath`.
- P4: timers. `useMinute` and `WitchingHour` only update the clock in the browser. The Analytics poll (3 min, visible tab only) calls Convex, not Vercel.
- OAuth refresh: access tokens last 1 h, so a connected app hits `/oauth/token` about once an hour. That's fine.

## 4. What changed
- `frontend/proxy.ts`: the matcher now lists only the routes that use a Clerk session. The comment explains when to add a path.

## 5. Verification
- `bun run typecheck`: passes.
- `bun run build`: passes. The public routes `/`, `/docs`, `/privacy`, `/terms`, `/robots.txt` and `/sitemap.xml` are `○ Static`. The compiled proxy matchers (`.next/server/functions-config-manifest.json`) are the 5 patterns above.
- `bun run lint`: 1 error in `components/home/Analytics.tsx:125` (`react-hooks/set-state-in-effect`). It's in an uncommitted change that came before this work, not from this fix.
- Not checked: sign-in and sign-out in the browser after the change, and the live site (the fix isn't deployed yet).

## 6. Still to do
1. Deploy `frontend/proxy.ts`. Then check that sign-in, the dashboard, the post image and link preview still work, and that Claude/ChatGPT MCP still connects.
2. Clerk dashboard: create a **production instance** for `necro.malitos.tech`, then put its `pk_live_…`/`sk_live_…` keys into Vercel → Settings → Environment Variables (Production) and redeploy.
3. Optional, until step 2 is done: add `CLERK_TELEMETRY_DISABLED=1` in Vercel (Production).
4. Optional: a Vercel Firewall custom rule that denies `/wp-`, `/.env`, `/xmlrpc`, `/phpmyadmin` and `/.git`.
5. One week after deploy, compare Usage → Fluid Active CPU for the Necro project.
