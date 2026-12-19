# Necro: Vercel Fluid Active CPU report (2026-12-19)

## 1. Short version
Necro's data lives in Convex (no Vercel CPU), and its pages are static. The Vercel CPU went to three things:
1. **The Clerk proxy** (`frontend/proxy.ts`) ran as an extra function on nearly every request: every page, every
   MCP call, `/oauth/token` and `/.well-known`. On MCP calls it also tried to verify the Bearer token as a Clerk session.
2. **MCP screenshots** (`get_page_image`, `screenshot_page`, `get_all_page_images`). Each call starts a **full
   headless Chromium inside a Vercel function**, signs it in and renders up to 3 of your pages, each loaded through
   the proxy (the `/dashboard`, `/graveyard` and `/discover` lines in your log). This is by far the most CPU per call,
   and each key was allowed 60 an hour.
3. **Video encoding** (MCP `create_video_from_script` → `/api/render/run`, WebM → MP4 in `/api/media/transcode`).
   ffmpeg ran at its slowest default preset.

## 2. Architecture
- Vercel project `necro.malitos.tech` = Next.js 16.4 in `frontend/`. Convex (`backend/convex`) runs outside Vercel.
- Before: `every request → Clerk proxy function → page/route`; `screenshot → Chromium → N pages → N proxy runs`.
- After: `pages → CDN (0 functions)`; proxy only on `/api/link-preview`, `/api/post-image`, `/oauth/authorize`.

## 3. Findings and fixes
| # | Place | Problem | Impact | Fix |
|---|---|---|---|---|
| 1 | `frontend/proxy.ts` | Proxy on every page and machine route | High (grows with traffic, bots, MCP) | Matcher = only the 2 routes that call `auth()`, plus the consent page |
| 2 | `backend/convex/mcpWrite.ts:484` | Headless Chromium per screenshot, 60/h per key | High per call | Limit lowered to **15/h per key** (docs text in `lib/copy.ts` updated) |
| 3 | `frontend/lib/server/renderRecipe.ts` | ffmpeg default `medium` preset on still slides | Medium | `-preset veryfast -tune stillimage` |
| 4 | `frontend/lib/server/transcodeWebm.ts` | ffmpeg default preset | Medium | `-preset veryfast` |
| 5 | `frontend/app/api/post-image/route.tsx` | Signed image not kept by the CDN | Low | `s-maxage=3600` |
| 6 | Vercel env | Clerk **development** instance in production | Logs / risk | You: create a Clerk production instance and set its keys in Vercel |

Checked, nothing to fix:
- No `force-dynamic` or `no-store` pages and no revalidation storms.
- Client timers (`useMinute`, `WitchingHour`) don't call the server.
- The Analytics poll goes to Convex every 3 minutes, only while the tab is visible.
- OAuth tokens last 1 hour, so `/oauth/token` is called about once an hour per connected app.

## 4. Verification
- Frontend `bun run typecheck` and `bun run build`: pass. All pages are static or partial prerender.
- Backend `bun run typecheck`: passes. `bun run test`: 461 passed, 1 skipped.
- Local production server: `/`, `/dashboard`, `/sign-in` and `/oauth/authorize` → 200. `/api/link-preview` signed out → 401,
  so `auth()` still works.
- Already broken before this work, not caused by it: `/oauth/authorize` logs "Expected the resume to render
  <ReactClerkProvider>…" (it happens with or without the proxy). Lint error in `components/home/Analytics.tsx:125`
  (your uncommitted change).
- Not checked: a real sign-in in a browser, and the live site (nothing is deployed yet).

## 5. Still to do
1. Deploy the frontend (Vercel) **and** the backend (`cd backend && bun run deploy`) for the new screenshot limit.
2. After deploy: sign in, open the dashboard, make a post image, and test a link preview and an MCP screenshot.
3. Clerk production instance → set `pk_live`/`sk_live` in Vercel (Production). Until then, `CLERK_TELEMETRY_DISABLED=1`.
4. Optional: a Vercel Firewall rule that denies `/wp-`, `/.env`, `/xmlrpc`, `/phpmyadmin` and `/.git`.
5. Compare Usage → Fluid Active CPU a week after deploy.
