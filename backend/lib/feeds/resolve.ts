// Turns whatever a person pasted (a feed, a site, a profile, a blocked page) into a feed, in this order:
//   1. Known sites: GitHub, Product Hunt, Medium… publish feeds their pages don't advertise. X has none: say so.
//   2. The address itself: a feed, or a page whose <head> names its feeds.
//   3. A blocked or failing page: the feeds its error page still names, then the site's usual feed addresses.
//   4. Nothing found: one plain reason (blocked, not found, busy, down, no feed) and what to try.
// Every feed found along the way that wasn't used comes back as `alternatives`, for one-tap "add this instead".

import { SafeFetchError, type SafeFetchResult } from "../security/ssrf";
import { bestIcon } from "./icons";
import { discoverFeeds, looksLikeFeed, parseAlternateLinks, probeOrigin, type Fetcher } from "./discover";
import { looksLikeJsonFeed } from "./jsonfeed";
import { knownFeeds } from "./known";

export type ResolvedFeed = { res: SafeFetchResult; alternatives: string[]; pageIcon: string | null; via: "known" | "direct" | "page" | "blocked-page" | "site" };

/** Why nothing could be added, in words for the person, with the feeds worth trying instead (may be empty). */
export class FeedNotFound extends Error {
  constructor(message: string, public suggestions: string[] = []) {
    super(message);
    this.name = "FeedNotFound";
  }
}

/** Fetches the page, keeping a blocked page's HTML (it can still name the feed). */
export type PageFetcher = (url: string, opts?: { keepErrorBody?: boolean }) => Promise<SafeFetchResult>;

const isFeed = (body: string) => looksLikeFeed(body) || looksLikeJsonFeed(body);
const uniq = (xs: string[], not: string) => [...new Set(xs)].filter((x) => x !== not).slice(0, 4);

/** The first of `urls` that is really a feed, with the rest as alternatives. */
async function firstFeed(urls: string[], fetch: Fetcher): Promise<{ res: SafeFetchResult; rest: string[] } | null> {
  for (let i = 0; i < urls.length; i++) {
    try {
      const res = await fetch(urls[i]);
      if (isFeed(res.body)) return { res, rest: urls.slice(i + 1) };
    } catch {
      continue; // try the next candidate
    }
  }
  return null;
}

export async function resolveFeed(input: string, fetchPage: PageFetcher): Promise<ResolvedFeed> {
  const fetch: Fetcher = (u) => fetchPage(u);

  // 1. Known sites.
  const known = knownFeeds(input);
  if (known && "error" in known) throw new FeedNotFound(known.error);
  if (known) {
    const hit = await firstFeed(known.feeds, fetch);
    if (hit) return { res: hit.res, alternatives: uniq(hit.rest, hit.res.url), pageIcon: null, via: "known" };
    // None answered: fall through and read the page like any other.
  }

  // 2. The address itself.
  let page: SafeFetchResult;
  try {
    page = await fetchPage(input, { keepErrorBody: true });
  } catch (e) {
    if (!(e instanceof SafeFetchError) || !e.code.startsWith("HTTP_")) throw e; // bad URL, blocked address, timeout…
    // 3. Blocked or failing page: its own feed links first, then the site's usual addresses.
    const named = e.body ? parseAlternateLinks(e.body, input).map((f) => f.feedUrl) : [];
    const hit = (await firstFeed(named, fetch)) ?? (await probeFirst(input, fetch));
    if (hit) return { res: hit.res, alternatives: uniq(hit.rest, hit.res.url), pageIcon: null, via: named.length ? "blocked-page" : "site" };
    throw new FeedNotFound(e.message);
  }
  if (isFeed(page.body)) return { res: page, alternatives: [], pageIcon: null, via: "direct" };

  const pageIcon = bestIcon(page.body, page.url); // the person pasted a site: its <head> has the real icons
  const found = (await discoverFeeds(page.url, async (u) => (u === page.url ? page : fetch(u)))).map((f) => f.feedUrl);
  const hit = await firstFeed(found, fetch);
  if (hit) return { res: hit.res, alternatives: uniq(hit.rest, hit.res.url), pageIcon, via: "page" };
  throw new FeedNotFound(
    found.length
      ? "This page names a feed, but it couldn't be read right now. Try again later."
      : "This page doesn't publish a feed. Look for an RSS link on the site (often /feed or /rss), or paste a blog, YouTube channel, GitHub repository or newsletter instead.",
    found,
  );
}

async function probeFirst(input: string, fetch: Fetcher): Promise<{ res: SafeFetchResult; rest: string[] } | null> {
  const [first] = await probeOrigin(input, fetch);
  if (!first) return null;
  try {
    const res = await fetch(first.feedUrl);
    return isFeed(res.body) ? { res, rest: [] } : null;
  } catch {
    return null;
  }
}
