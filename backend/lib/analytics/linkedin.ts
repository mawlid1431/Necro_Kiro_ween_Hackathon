import type { MetricTotals } from "./types";

export type LinkedInDaily = { day: string } & MetricTotals;
export type LinkedInContent = {
  platformContentId: string;
  title?: string;
  url?: string;
  publishedAt?: number;
  impressions?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  reach?: number;
  clicks?: number;
};

export type LinkedInAnalyticsResult = { daily: LinkedInDaily[]; content: LinkedInContent[] };

type MetricPoint = { date?: string; value?: number; count?: number };

/** Aggregate TOTAL metric responses into one lifetime-style daily point on endDay (LinkedIn often returns totals, not series). */
export function normalizeLinkedInTotals(
  endDay: string,
  metrics: Partial<Record<"IMPRESSION" | "REACTION" | "COMMENT" | "RESHARE" | "MEMBERS_REACHED" | "LINK_CLICKS", number>>,
): LinkedInDaily[] {
  const point: LinkedInDaily = { day: endDay };
  if (metrics.IMPRESSION !== undefined) point.impressions = metrics.IMPRESSION;
  if (metrics.REACTION !== undefined) point.likes = metrics.REACTION;
  if (metrics.COMMENT !== undefined) point.comments = metrics.COMMENT;
  if (metrics.RESHARE !== undefined) point.shares = metrics.RESHARE;
  if (metrics.MEMBERS_REACHED !== undefined) point.reach = metrics.MEMBERS_REACHED;
  if (metrics.LINK_CLICKS !== undefined) point.clicks = metrics.LINK_CLICKS;
  return Object.keys(point).length > 1 ? [point] : [];
}

export function normalizeLinkedInDailySeries(
  metricType: string,
  points: MetricPoint[],
): LinkedInDaily[] {
  const key =
    metricType === "IMPRESSION"
      ? "impressions"
      : metricType === "REACTION"
        ? "likes"
        : metricType === "COMMENT"
          ? "comments"
          : metricType === "RESHARE"
            ? "shares"
            : metricType === "MEMBERS_REACHED"
              ? "reach"
              : metricType === "LINK_CLICKS"
                ? "clicks"
                : null;
  if (!key) return [];
  const out: LinkedInDaily[] = [];
  for (const p of points) {
    const day = p.date?.slice(0, 10);
    const value = p.value ?? p.count;
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof value !== "number") continue;
    out.push({ day, [key]: value });
  }
  return out;
}

const LI_VERSION = () => process.env.LINKEDIN_API_VERSION || "202611";

async function liGet(accessToken: string, path: string): Promise<unknown> {
  const res = await fetch(`https://api.linkedin.com${path}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": LI_VERSION(),
      "X-Restli-Protocol-Version": "2.0.0",
    },
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401 || res.status === 403 || /scope|unauthorized|ACCESS_DENIED|forbidden/i.test(text)) {
      throw new Error(`LinkedIn analytics needs r_member_postAnalytics (Community Management API). Reconnect LinkedIn. (${text.slice(0, 160)})`);
    }
    throw new Error(`LinkedIn Analytics HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return text ? JSON.parse(text) : {};
}

export async function fetchLinkedInAnalytics(
  accessToken: string,
  opts: { startDay: string; endDay: string },
): Promise<LinkedInAnalyticsResult> {
  const types = ["IMPRESSION", "REACTION", "COMMENT", "RESHARE", "MEMBERS_REACHED"] as const;
  const totals: Partial<Record<(typeof types)[number], number>> = {};
  let scopeDenied: Error | null = null;
  for (const queryType of types) {
    try {
      const body = (await liGet(
        accessToken,
        `/rest/memberCreatorPostAnalytics?q=me&queryType=${queryType}&aggregation=TOTAL`,
      )) as { elements?: { count?: number; value?: number }[] };
      const el = body.elements?.[0];
      const n = el?.count ?? el?.value;
      if (typeof n === "number") totals[queryType] = n;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/reconnect|r_member_postAnalytics|Community Management/i.test(msg)) {
        scopeDenied = e instanceof Error ? e : new Error(msg);
        break;
      }
      // Metric unavailable for this member / product — leave absent.
    }
  }
  if (scopeDenied && Object.keys(totals).length === 0) throw scopeDenied;
  const daily = normalizeLinkedInTotals(opts.endDay, totals);
  void opts.startDay;
  return { daily, content: [] };
}
