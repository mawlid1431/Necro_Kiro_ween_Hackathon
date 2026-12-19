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
  saves?: number;
};

export type LinkedInAnalyticsResult = { daily: LinkedInDaily[]; content: LinkedInContent[] };

type MetricPoint = { date?: string; value?: number; count?: number };

/** Aggregate TOTAL metric responses into one lifetime-style daily point on endDay. */
export function normalizeLinkedInTotals(
  endDay: string,
  metrics: Partial<Record<"IMPRESSION" | "REACTION" | "COMMENT" | "RESHARE" | "MEMBERS_REACHED" | "LINK_CLICKS" | "POST_SAVE" | "FOLLOWER_GAINED_FROM_CONTENT" | "PROFILE_VIEW_FROM_CONTENT", number>>,
): LinkedInDaily[] {
  const point: LinkedInDaily = { day: endDay };
  if (metrics.IMPRESSION !== undefined) point.impressions = metrics.IMPRESSION;
  if (metrics.REACTION !== undefined) point.likes = metrics.REACTION;
  if (metrics.COMMENT !== undefined) point.comments = metrics.COMMENT;
  if (metrics.RESHARE !== undefined) point.shares = metrics.RESHARE;
  if (metrics.MEMBERS_REACHED !== undefined) point.reach = metrics.MEMBERS_REACHED;
  if (metrics.LINK_CLICKS !== undefined) point.clicks = metrics.LINK_CLICKS;
  if (metrics.POST_SAVE !== undefined) point.saves = metrics.POST_SAVE;
  if (metrics.FOLLOWER_GAINED_FROM_CONTENT !== undefined) point.followersDelta = metrics.FOLLOWER_GAINED_FROM_CONTENT;
  if (metrics.PROFILE_VIEW_FROM_CONTENT !== undefined) point.profileViews = metrics.PROFILE_VIEW_FROM_CONTENT;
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
                : metricType === "POST_SAVE"
                  ? "saves"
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

/** Merge same-day metric rows into one snapshot per day. */
export function mergeLinkedInDaily(rows: LinkedInDaily[]): LinkedInDaily[] {
  const byDay = new Map<string, LinkedInDaily>();
  for (const row of rows) {
    const cur = byDay.get(row.day) ?? { day: row.day };
    Object.assign(cur, row);
    byDay.set(row.day, cur);
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** Pull a LinkedIn share/ugcPost URN from a feed URL Necro stored after publish. */
export function linkedInUrnFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  const m = url.match(/urn:li:(ugcPost|share):(\d+)/i);
  if (!m) return null;
  return `urn:li:${m[1]}:${m[2]}`;
}

const LI_VERSION = () => process.env.LINKEDIN_API_VERSION || "202611";

function dateRangeParam(startDay: string, endDay: string): string {
  const [sy, sm, sd] = startDay.split("-").map(Number);
  // LinkedIn end is exclusive — bump one calendar day past endDay.
  const end = new Date(Date.UTC(Number(endDay.slice(0, 4)), Number(endDay.slice(5, 7)) - 1, Number(endDay.slice(8, 10)) + 1));
  const ey = end.getUTCFullYear();
  const em = end.getUTCMonth() + 1;
  const ed = end.getUTCDate();
  return `(start:(day:${sd},month:${sm},year:${sy}),end:(day:${ed},month:${em},year:${ey}))`;
}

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

type Element = {
  count?: number;
  value?: number;
  metricType?: string | { [k: string]: string };
  dateRange?: { start?: { year?: number; month?: number; day?: number } };
};

function metricTypeOf(el: Element): string | undefined {
  if (typeof el.metricType === "string") return el.metricType;
  if (el.metricType && typeof el.metricType === "object") {
    const vals = Object.values(el.metricType);
    return vals.find((v) => typeof v === "string");
  }
  return undefined;
}

function dayOf(el: Element): string | undefined {
  const s = el.dateRange?.start;
  if (!s?.year || !s.month || !s.day) return undefined;
  return `${s.year}-${String(s.month).padStart(2, "0")}-${String(s.day).padStart(2, "0")}`;
}

// Per LinkedIn docs (LinkedIn-Version 2026-04+): these support DAILY aggregation…
const DAILY_TYPES = ["IMPRESSION", "REACTION", "COMMENT", "RESHARE", "POST_SAVE"] as const;
// …and these are TOTAL only (MEMBERS_REACHED + DAILY is rejected).
const TOTAL_TYPES = ["MEMBERS_REACHED", "LINK_CLICKS", "FOLLOWER_GAINED_FROM_CONTENT", "PROFILE_VIEW_FROM_CONTENT"] as const;

async function fetchMemberSeries(
  accessToken: string,
  startDay: string,
  endDay: string,
): Promise<LinkedInDaily[]> {
  const range = dateRangeParam(startDay, endDay);
  const collected: LinkedInDaily[] = [];
  let scopeDenied: Error | null = null;

  for (const queryType of DAILY_TYPES) {
    try {
      const body = (await liGet(
        accessToken,
        `/rest/memberCreatorPostAnalytics?q=me&queryType=${queryType}&aggregation=DAILY&dateRange=${range}`,
      )) as { elements?: Element[] };
      const points: MetricPoint[] = (body.elements ?? []).map((el) => ({
        date: dayOf(el),
        count: el.count ?? el.value,
      }));
      collected.push(...normalizeLinkedInDailySeries(queryType, points));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/reconnect|r_member_postAnalytics|Community Management/i.test(msg)) {
        scopeDenied = e instanceof Error ? e : new Error(msg);
        break;
      }
    }
  }

  const totals: Partial<Record<(typeof TOTAL_TYPES)[number] | (typeof DAILY_TYPES)[number], number>> = {};
  for (const queryType of TOTAL_TYPES) {
    if (scopeDenied) break;
    try {
      const body = (await liGet(
        accessToken,
        `/rest/memberCreatorPostAnalytics?q=me&queryType=${queryType}&aggregation=TOTAL&dateRange=${range}`,
      )) as { elements?: Element[] };
      const el = body.elements?.[0];
      const n = el?.count ?? el?.value;
      if (typeof n === "number") totals[queryType] = n;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/reconnect|r_member_postAnalytics|Community Management/i.test(msg)) {
        scopeDenied = e instanceof Error ? e : new Error(msg);
        break;
      }
    }
  }

  let daily = mergeLinkedInDaily(collected);
  if (!daily.length) {
    // Fall back to lifetime TOTAL for core engagement if DAILY returned nothing.
    for (const queryType of DAILY_TYPES) {
      if (scopeDenied) break;
      try {
        const body = (await liGet(
          accessToken,
          `/rest/memberCreatorPostAnalytics?q=me&queryType=${queryType}&aggregation=TOTAL`,
        )) as { elements?: Element[] };
        const el = body.elements?.[0];
        const n = el?.count ?? el?.value;
        if (typeof n === "number") totals[queryType] = n;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/reconnect|r_member_postAnalytics|Community Management/i.test(msg)) {
          scopeDenied = e instanceof Error ? e : new Error(msg);
          break;
        }
      }
    }
    daily = normalizeLinkedInTotals(endDay, totals);
  } else if (Object.keys(totals).length) {
    // Stamp reach/clicks onto endDay without wiping the series.
    const endRow = daily.find((d) => d.day === endDay) ?? { day: endDay };
    if (totals.MEMBERS_REACHED !== undefined) endRow.reach = totals.MEMBERS_REACHED;
    if (totals.LINK_CLICKS !== undefined) endRow.clicks = totals.LINK_CLICKS;
    if (totals.FOLLOWER_GAINED_FROM_CONTENT !== undefined) endRow.followersDelta = totals.FOLLOWER_GAINED_FROM_CONTENT;
    if (totals.PROFILE_VIEW_FROM_CONTENT !== undefined) endRow.profileViews = totals.PROFILE_VIEW_FROM_CONTENT;
    daily = mergeLinkedInDaily([...daily.filter((d) => d.day !== endDay), endRow]);
  }

  if (scopeDenied && !daily.length) throw scopeDenied;
  return daily;
}

async function fetchPostTotals(
  accessToken: string,
  urn: string,
): Promise<Partial<Record<"IMPRESSION" | "REACTION" | "COMMENT" | "RESHARE" | "MEMBERS_REACHED" | "LINK_CLICKS" | "POST_SAVE" | "FOLLOWER_GAINED_FROM_CONTENT" | "PROFILE_VIEW_FROM_CONTENT", number>>> {
  const kind = urn.includes("ugcPost") ? "ugc" : "share";
  const entity = `(${kind}:${encodeURIComponent(urn)})`;
  const out: Partial<Record<"IMPRESSION" | "REACTION" | "COMMENT" | "RESHARE" | "MEMBERS_REACHED" | "LINK_CLICKS" | "POST_SAVE" | "FOLLOWER_GAINED_FROM_CONTENT" | "PROFILE_VIEW_FROM_CONTENT", number>> = {};
  for (const queryType of [...DAILY_TYPES, ...TOTAL_TYPES] as const) {
    try {
      const body = (await liGet(
        accessToken,
        `/rest/memberCreatorPostAnalytics?q=entity&entity=${entity}&queryType=${queryType}&aggregation=TOTAL`,
      )) as { elements?: Element[] };
      const el = body.elements?.[0];
      const n = el?.count ?? el?.value;
      if (typeof n === "number") out[queryType] = n;
    } catch {
      // Single-post metric unavailable — leave absent.
    }
  }
  return out;
}

async function fetchFollowerCount(accessToken: string, endDay: string): Promise<LinkedInDaily | null> {
  try {
    const body = (await liGet(accessToken, "/rest/memberFollowersCount?q=me")) as {
      elements?: { memberFollowersCount?: number }[];
    };
    const n = body.elements?.[0]?.memberFollowersCount;
    if (typeof n !== "number" || !Number.isFinite(n)) return null;
    return { day: endDay, followers: n };
  } catch {
    // Needs r_member_profileAnalytics — leave followers absent when the product isn't granted.
    return null;
  }
}

export async function fetchLinkedInAnalytics(
  accessToken: string,
  opts: { startDay: string; endDay: string; postUrls?: string[] },
): Promise<LinkedInAnalyticsResult> {
  let daily = await fetchMemberSeries(accessToken, opts.startDay, opts.endDay);
  const followers = await fetchFollowerCount(accessToken, opts.endDay);
  if (followers) daily = mergeLinkedInDaily([...daily, followers]);

  const content: LinkedInContent[] = [];
  const seen = new Set<string>();
  for (const url of opts.postUrls ?? []) {
    const urn = linkedInUrnFromUrl(url);
    if (!urn || seen.has(urn)) continue;
    seen.add(urn);
    if (content.length >= 15) break;
    const metrics = await fetchPostTotals(accessToken, urn);
    if (!Object.keys(metrics).length) continue;
    content.push({
      platformContentId: urn,
      url,
      title: "LinkedIn post",
      impressions: metrics.IMPRESSION,
      likes: metrics.REACTION,
      comments: metrics.COMMENT,
      shares: metrics.RESHARE,
      reach: metrics.MEMBERS_REACHED,
      clicks: metrics.LINK_CLICKS,
      saves: metrics.POST_SAVE,
    });
  }

  return { daily, content };
}
