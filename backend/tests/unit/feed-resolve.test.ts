import { describe, expect, it } from "vitest";
import { FeedNotFound, resolveFeed, type PageFetcher } from "../../lib/feeds/resolve";
import { knownFeeds } from "../../lib/feeds/known";
import { httpErrorMessage, SafeFetchError, type SafeFetchResult } from "../../lib/security/ssrf";

const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>T</title></feed>`;
const ok = (url: string, body: string): SafeFetchResult => ({ url, status: 200, contentType: "text/html", etag: null, lastModified: null, permanentRedirect: false, notModified: false, body });

/** A tiny fake web: url → body, or an HTTP status (with an optional error page). */
function web(pages: Record<string, string | { status: number; body?: string }>): { fetch: PageFetcher; asked: string[] } {
  const asked: string[] = [];
  const fetch: PageFetcher = async (url, opts) => {
    asked.push(url);
    const p = pages[url];
    if (p === undefined) throw new SafeFetchError("HTTP_404", httpErrorMessage(404, url));
    if (typeof p === "string") return ok(url, p);
    const e = new SafeFetchError(`HTTP_${p.status}`, httpErrorMessage(p.status, url));
    if (opts?.keepErrorBody) e.body = p.body;
    throw e;
  };
  return { fetch, asked };
}

describe("known sites", () => {
  it("maps GitHub repos and users to their real feeds, and explains GitHub's home page", () => {
    expect(knownFeeds("https://github.com/vercel/next.js")).toEqual({
      feeds: ["https://github.com/vercel/next.js/releases.atom", "https://github.com/vercel/next.js/commits.atom", "https://github.com/vercel/next.js/tags.atom"],
    });
    expect(knownFeeds("https://github.com/torvalds")).toEqual({ feeds: ["https://github.com/torvalds.atom"] });
    expect(knownFeeds("https://github.com/")).toMatchObject({ error: expect.stringMatching(/repository/) });
    expect(knownFeeds("https://github.com/topics/ai")).toMatchObject({ error: expect.any(String) });
    expect(knownFeeds("https://github.com/vercel/next.js/releases.atom")).toBeNull();
  });
  it("sends any Product Hunt page to its feed, and says X has no feeds", () => {
    expect(knownFeeds("https://www.producthunt.com/products/producthub")).toEqual({ feeds: ["https://www.producthunt.com/feed"] });
    expect(knownFeeds("https://x.com/vercel")).toMatchObject({ error: expect.stringMatching(/doesn't publish RSS/) });
    expect(knownFeeds("https://medium.com/@vercel")).toEqual({ feeds: ["https://medium.com/feed/@vercel"] });
    expect(knownFeeds("https://example.com/blog")).toBeNull();
  });
});

describe("resolveFeed", () => {
  it("adds Product Hunt's feed even though the product page is blocked", async () => {
    const { fetch, asked } = web({ "https://www.producthunt.com/products/producthub": { status: 403 }, "https://www.producthunt.com/feed": ATOM });
    const r = await resolveFeed("https://www.producthunt.com/products/producthub", fetch);
    expect(r).toMatchObject({ via: "known", res: { url: "https://www.producthunt.com/feed" } });
    expect(asked).toEqual(["https://www.producthunt.com/feed"]); // never touched the blocked page
  });

  it("uses the feed a blocked page still names", async () => {
    const blocked = `<html><head><link rel="alternate" type="application/rss+xml" href="/rss.xml"></head></html>`;
    const { fetch } = web({ "https://blog.example/post": { status: 403, body: blocked }, "https://blog.example/rss.xml": ATOM });
    const r = await resolveFeed("https://blog.example/post", fetch);
    expect(r).toMatchObject({ via: "blocked-page", res: { url: "https://blog.example/rss.xml" } });
  });

  it("falls back to the site's usual feed address when a page is blocked and names nothing", async () => {
    const { fetch } = web({ "https://news.example/a": { status: 403, body: "<html>Access denied</html>" }, "https://news.example/feed": ATOM });
    const r = await resolveFeed("https://news.example/a", fetch);
    expect(r).toMatchObject({ via: "site", res: { url: "https://news.example/feed" } });
  });

  it("explains a blocked page with no feed in plain words, never a bare status code", async () => {
    const { fetch } = web({ "https://shop.example/x": { status: 403 } });
    const e = await resolveFeed("https://shop.example/x", fetch).catch((x) => x);
    expect(e).toBeInstanceOf(FeedNotFound);
    expect(e.message).toMatch(/shop\.example blocks automatic readers/);
    expect(e.message).not.toMatch(/^The server answered/);
  });

  it("finds the feed a normal page names, and offers the others as alternatives", async () => {
    const page = `<head><link rel="alternate" type="application/rss+xml" href="/a.xml"><link rel="alternate" type="application/atom+xml" href="/b.xml"></head>`;
    const { fetch } = web({ "https://site.example/": page, "https://site.example/a.xml": ATOM, "https://site.example/b.xml": ATOM });
    const r = await resolveFeed("https://site.example/", fetch);
    expect(r).toMatchObject({ via: "page", res: { url: "https://site.example/a.xml" }, alternatives: ["https://site.example/b.xml"] });
  });

  it("skips a named feed that is broken and uses the next one", async () => {
    const page = `<head><link rel="alternate" type="application/rss+xml" href="/dead.xml"><link rel="alternate" type="application/rss+xml" href="/live.xml"></head>`;
    const { fetch } = web({ "https://site.example/": page, "https://site.example/live.xml": ATOM });
    const r = await resolveFeed("https://site.example/", fetch);
    expect(r.res.url).toBe("https://site.example/live.xml");
  });

  it("says plainly when a page has no feed at all", async () => {
    const { fetch } = web({ "https://plain.example/": "<html><head></head><body>hi</body></html>" });
    await expect(resolveFeed("https://plain.example/", fetch)).rejects.toThrow(/doesn't publish a feed/);
  });

  it("refuses X with a reason, without fetching anything", async () => {
    const { fetch, asked } = web({});
    await expect(resolveFeed("https://x.com/vercel", fetch)).rejects.toThrow(/X \(Twitter\)/);
    expect(asked).toEqual([]);
  });
});

describe("httpErrorMessage", () => {
  it("names the site and what to do for each kind of error", () => {
    expect(httpErrorMessage(404, "https://www.a.com/x")).toMatch(/doesn't exist on a\.com/);
    expect(httpErrorMessage(429, "https://a.com")).toMatch(/limiting requests/);
    expect(httpErrorMessage(503, "https://a.com")).toMatch(/having problems/);
  });
});
