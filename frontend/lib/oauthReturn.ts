// Remembers which page started a platform sign-in, so the OAuth callback returns there (e.g. Analytics)
// instead of always landing on Settings. Same-tab sessionStorage only; nothing leaves the browser.

const KEY = "necro:oauthReturn";
const TTL_MS = 15 * 60 * 1000; // matches the server's OAuth state lifetime

type Saved = { platform: string; path: string; at: number };

/** Only same-site paths: "/x", never "//host" or "https://…" (no open redirect). */
function isSafePath(p: string): boolean {
  return p.startsWith("/") && !p.startsWith("//") && !p.startsWith("/\\");
}

export function rememberOAuthReturn(platform: string, path = window.location.pathname + window.location.search): void {
  try {
    if (!isSafePath(path)) return;
    sessionStorage.setItem(KEY, JSON.stringify({ platform, path, at: Date.now() } satisfies Saved));
  } catch {
    // Storage blocked: the callback falls back to Settings.
  }
}

/** Where to go after the callback: the saved page for this platform, or `fallback`. Reading clears it once done. */
export function oauthReturnPath(platform: string, fallback: string, { consume = true } = {}): string {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return fallback;
    const s = JSON.parse(raw) as Partial<Saved>;
    if (consume) sessionStorage.removeItem(KEY);
    if (s.platform !== platform || typeof s.path !== "string" || !isSafePath(s.path)) return fallback;
    if (typeof s.at !== "number" || Date.now() - s.at > TTL_MS) return fallback;
    return s.path;
  } catch {
    return fallback;
  }
}
