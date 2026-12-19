// Sites whose pages don't advertise a feed (or block readers), but that do publish one at a known address.
// Pure: no network. summonFor tries these feeds before reading the page.

export type KnownFeeds = { feeds: string[] } | { error: string } | null;

// github.com/<first segment> pages that are not a user or organisation.
const GITHUB_RESERVED = new Set([
  "about", "account", "collections", "contact", "customer-stories", "enterprise", "events", "explore", "features",
  "login", "marketplace", "new", "notifications", "orgs", "pricing", "pulls", "issues", "search", "settings",
  "signup", "sponsors", "team", "topics", "trending",
]);
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/;

/** The feeds to try for this address, an explanation when the site has none, or null for an ordinary site. */
export function knownFeeds(input: string): KnownFeeds {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const segs = u.pathname.split("/").filter(Boolean);
  const last = segs[segs.length - 1] ?? "";
  if (/\.(atom|rss|xml)$/i.test(last)) return null; // already a feed address

  if (host === "github.com") {
    const [owner, repo] = segs;
    if (!owner || GITHUB_RESERVED.has(owner.toLowerCase()))
      return { error: "GitHub's home page has no feed. Paste a repository (github.com/owner/repo) for its releases, or a user (github.com/name) for their activity." };
    if (!NAME.test(owner)) return null;
    if (!repo) return { feeds: [`https://github.com/${owner}.atom`] };
    const r = repo.replace(/\.git$/i, "");
    if (!NAME.test(r)) return null;
    return { feeds: [`https://github.com/${owner}/${r}/releases.atom`, `https://github.com/${owner}/${r}/commits.atom`, `https://github.com/${owner}/${r}/tags.atom`] };
  }
  if (host === "producthunt.com") {
    // Product Hunt has one public feed (the newest products); product pages often block readers.
    return segs[0] === "feed" ? null : { feeds: ["https://www.producthunt.com/feed"] };
  }
  if (host === "medium.com" && segs[0]?.startsWith("@") && segs[0] !== "@") return { feeds: [`https://medium.com/feed/${segs[0]}`] };
  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com")
    return { error: "X (Twitter) doesn't publish RSS feeds, so Necro can't follow it. Follow the person's blog, newsletter, YouTube channel or GitHub instead." };
  return null;
}
