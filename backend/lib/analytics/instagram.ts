import type { MetricTotals } from "./types";

export type InstagramDaily = { day: string } & MetricTotals;
export type InstagramContent = {
  platformContentId: string;
  title?: string;
  caption?: string;
  url?: string;
  thumbnailUrl?: string;
  publishedAt?: number;
  mediaProductType?: string;
  views?: number;
  reach?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
};

export type InstagramAnalyticsResult = { daily: InstagramDaily[]; content: InstagramContent[] };

type InsightValue = { value?: number; end_time?: string };
type InsightMetric = {
  name?: string;
  values?: InsightValue[];
  total_value?: { value?: number };
};

type MediaItem = {
  id?: string;
  caption?: string;
  permalink?: string;
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
  thumbnail_url?: string;
  media_type?: string;
  media_product_type?: string;
};

const IG_GRAPH = () => `https://graph.instagram.com${process.env.INSTAGRAM_GRAPH_VERSION ? `/${process.env.INSTAGRAM_GRAPH_VERSION}` : ""}`;

function dayFromEndTime(endTime: string | undefined): string | null {
  if (!endTime) return null;
  const day = endTime.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

function metricKey(name: string): keyof MetricTotals | null {
  if (name === "reach") return "reach";
  if (name === "views" || name === "impressions") return name === "views" ? "views" : "impressions";
  if (name === "profile_views") return "profileViews";
  if (name === "follower_count") return "followers";
  return null;
}

/** Turn account insight time-series (or total_value) into daily snapshots. Pure. */
export function normalizeInstagramAccountInsights(metrics: InsightMetric[]): InstagramDaily[] {
  const byDay = new Map<string, InstagramDaily>();
  for (const m of metrics) {
    const key = m.name ? metricKey(m.name) : null;
    if (!key) continue;
    if (m.values?.length) {
      for (const v of m.values) {
        const day = dayFromEndTime(v.end_time);
        if (!day || typeof v.value !== "number" || !Number.isFinite(v.value)) continue;
        const row = byDay.get(day) ?? { day };
        row[key] = v.value;
        byDay.set(day, row);
      }
      continue;
    }
    // total_value has no day series — caller stamps onto a single day separately
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** Map media rows + optional insight metrics into content rows. Pure. */
export function normalizeInstagramMedia(
  items: (MediaItem & { insights?: InsightMetric[] })[],
): InstagramContent[] {
  const out: InstagramContent[] = [];
  for (const it of items) {
    if (!it.id) continue;
    const insightMap = new Map<string, number>();
    for (const m of it.insights ?? []) {
      if (!m.name) continue;
      const fromValues = m.values?.[0]?.value;
      const fromTotal = m.total_value?.value;
      const n = typeof fromValues === "number" ? fromValues : typeof fromTotal === "number" ? fromTotal : undefined;
      if (typeof n === "number" && Number.isFinite(n)) insightMap.set(m.name, n);
    }
    const views = insightMap.get("views") ?? insightMap.get("impressions");
    const reach = insightMap.get("reach");
    const shares = insightMap.get("shares");
    const saves = insightMap.get("saved");
    const publishedAt = it.timestamp ? Date.parse(it.timestamp) : undefined;
    const row: InstagramContent = {
      platformContentId: it.id,
      caption: it.caption,
      title: it.caption?.slice(0, 80),
      url: it.permalink,
      thumbnailUrl: it.thumbnail_url,
      publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
      mediaProductType: it.media_product_type ?? it.media_type,
    };
    if (typeof views === "number") row.views = views;
    if (typeof reach === "number") row.reach = reach;
    if (typeof it.like_count === "number") row.likes = it.like_count;
    if (typeof it.comments_count === "number") row.comments = it.comments_count;
    if (typeof shares === "number") row.shares = shares;
    if (typeof saves === "number") row.saves = saves;
    out.push(row);
  }
  return out;
}

async function igGet<T>(path: string, accessToken: string, params: Record<string, string> = {}): Promise<T> {
  const url = new URL(`${IG_GRAPH()}${path.startsWith("/") ? path : `/${path}`}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("access_token", accessToken);
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  const text = await res.text();
  let body: T & { error?: { message?: string; code?: number } } = {} as T & { error?: { message?: string; code?: number } };
  try {
    body = text ? (JSON.parse(text) as typeof body) : body;
  } catch {
    throw new Error(`Instagram Analytics: bad JSON (${text.slice(0, 160)})`);
  }
  if (!res.ok || body.error) {
    const msg = body.error?.message || `HTTP ${res.status}`;
    if (/permission|scope|oauth|insight|(#10)|(#100)|401|403/i.test(msg) || res.status === 401 || res.status === 403) {
      throw new Error(`Instagram analytics needs manage_insights. Reconnect Instagram. (${msg.slice(0, 160)})`);
    }
    throw new Error(`Instagram Analytics: ${msg.slice(0, 200)}`);
  }
  return body;
}

function unixDay(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00.000Z`) / 1000);
}

async function fetchAccountDaily(
  accessToken: string,
  igUserId: string,
  startDay: string,
  endDay: string,
): Promise<InstagramDaily[]> {
  const since = unixDay(startDay);
  const until = unixDay(endDay) + 86_400;
  // Prefer time-series for reach + profile visits (Meta Instagram Login).
  const primary = await igGet<{ data?: InsightMetric[] }>(`/${igUserId}/insights`, accessToken, {
    metric: "reach,profile_views",
    period: "day",
    since: String(since),
    until: String(until),
  }).catch(async (err) => {
    // Older apps may still expose impressions instead of views on the account object.
    const fallback = await igGet<{ data?: InsightMetric[] }>(`/${igUserId}/insights`, accessToken, {
      metric: "reach",
      period: "day",
      since: String(since),
      until: String(until),
    }).catch(() => {
      throw err;
    });
    return fallback;
  });

  // Prefer time-series views when Meta returns them; otherwise media insights fill views later.
  const withViews = await igGet<{ data?: InsightMetric[] }>(`/${igUserId}/insights`, accessToken, {
    metric: "views",
    period: "day",
    since: String(since),
    until: String(until),
  }).catch(() => null);

  return normalizeInstagramAccountInsights([...(primary.data ?? []), ...(withViews?.data ?? [])]);
}

async function fetchMediaInsights(accessToken: string, mediaId: string, productType?: string): Promise<InsightMetric[]> {
  const metrics =
    productType === "REELS" || productType === "REEL"
      ? "reach,views,shares,total_interactions"
      : productType === "STORY"
        ? "reach,views,replies"
        : "reach,views,saved,shares,total_interactions";
  const body = await igGet<{ data?: InsightMetric[] }>(`/${mediaId}/insights`, accessToken, { metric: metrics }).catch(async () => {
    // Minimal set that works across most media for Instagram Login.
    return igGet<{ data?: InsightMetric[] }>(`/${mediaId}/insights`, accessToken, { metric: "reach,views" }).catch(() => ({ data: [] }));
  });
  return body.data ?? [];
}

/**
 * Fetch Instagram organic account + media insights (reach, views, profile visits).
 * Requires `instagram_business_manage_insights` on the stored token.
 */
export async function fetchInstagramAnalytics(
  accessToken: string,
  opts: { igUserId: string; startDay: string; endDay: string },
): Promise<InstagramAnalyticsResult> {
  // Insights need manage_insights; media likes may still work with basic publish scopes.
  let daily: InstagramDaily[] = [];
  let insightsDenied: Error | null = null;
  try {
    daily = await fetchAccountDaily(accessToken, opts.igUserId, opts.startDay, opts.endDay);
  } catch (e) {
    insightsDenied = e instanceof Error ? e : new Error(String(e));
  }

  const profile = await igGet<{ followers_count?: number }>(`/${opts.igUserId}`, accessToken, {
    fields: "followers_count",
  }).catch(() => null);
  if (typeof profile?.followers_count === "number" && Number.isFinite(profile.followers_count)) {
    const end = daily.find((d) => d.day === opts.endDay);
    if (end) end.followers = profile.followers_count;
    else daily.push({ day: opts.endDay, followers: profile.followers_count });
  }

  const mediaBody = await igGet<{ data?: MediaItem[] }>(`/${opts.igUserId}/media`, accessToken, {
    fields: "id,caption,media_type,media_product_type,permalink,thumbnail_url,timestamp,like_count,comments_count",
    limit: "25",
  }).catch((e) => {
    if (insightsDenied) throw insightsDenied;
    throw e;
  });

  const items: (MediaItem & { insights?: InsightMetric[] })[] = [];
  for (const it of mediaBody.data ?? []) {
    if (!it.id) continue;
    const insights = await fetchMediaInsights(accessToken, it.id, it.media_product_type ?? it.media_type);
    items.push({ ...it, insights });
  }
  const content = normalizeInstagramMedia(items);

  if (!daily.length && content.length) {
    const totals = content.reduce(
      (acc, c) => {
        if (c.views !== undefined) acc.views = (acc.views ?? 0) + c.views;
        if (c.reach !== undefined) acc.reach = (acc.reach ?? 0) + c.reach;
        if (c.likes !== undefined) acc.likes = (acc.likes ?? 0) + c.likes;
        if (c.comments !== undefined) acc.comments = (acc.comments ?? 0) + c.comments;
        if (c.shares !== undefined) acc.shares = (acc.shares ?? 0) + c.shares;
        return acc;
      },
      {} as MetricTotals,
    );
    if (Object.keys(totals).length) daily.push({ day: opts.endDay, ...totals });
  }

  if (!daily.length && !content.length) {
    throw (
      insightsDenied ??
      new Error("Instagram returned no analytics. Allow analytics (manage_insights), then Refresh live.")
    );
  }

  return { daily, content };
}
