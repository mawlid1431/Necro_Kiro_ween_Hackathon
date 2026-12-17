// Rule-based quality checks for a post before it goes out: writing, platform fit, media and technical readiness.
// Every finding names what is wrong and how to fix it. A "critical" finding blocks automatic publishing.
// Shared by the app (Resurrect, composer, calendar) and MCP, so both get the same verdict.
import { finalPost, instagramVideoProblems, POST_LIMITS, postLength, youtubeOptionsError, type SocialPlatform, type YouTubeOptions } from "../social/post";
import { aspectLabel, resolutionClass, type MediaFacts } from "../media/mp4";

export type Severity = "critical" | "warning" | "info";
export type QualityArea = "writing" | "platform" | "media" | "technical" | "facts";
export type QualityIssue = { severity: Severity; area: QualityArea; message: string; fix: string };

export type QualityInput = {
  platform: SocialPlatform;
  text: string;
  hashtags: string[];
  link?: string;
  /** The article the post is about: numbers and long quotes are compared against it. */
  sourceText?: string;
  youtube?: YouTubeOptions;
  media?: { kind: "image" | "video"; contentType?: string; size?: number; facts?: MediaFacts };
  /** True when the post is about to go out automatically (MCP automation, a scheduled auto post). */
  automatic?: boolean;
};

export type QualityReport = {
  score: number; // 0–100
  scores: Record<QualityArea, number>;
  blocked: boolean; // a critical issue: do not publish automatically
  issues: QualityIssue[];
  summary: string;
  checkedBy: "rules" | string; // "rules", or "rules + <model>" after an AI review
};

const PENALTY: Record<Severity, number> = { critical: 45, warning: 12, info: 3 };

/** Phrases that mark text as generic or machine-written. */
export const GENERIC_PHRASES = [
  "in today's fast-paced world",
  "in today's digital age",
  "in the ever-evolving",
  "ever-changing landscape",
  "delve into",
  "dive deep",
  "game-changer",
  "game changer",
  "unlock the power",
  "unleash the power",
  "revolutionize",
  "tapestry",
  "it's important to note",
  "it is important to note",
  "in conclusion",
  "let's dive in",
  "buckle up",
  "elevate your",
  "harness the power",
  "a testament to",
  "navigating the",
  "seamlessly",
  "cutting-edge",
  "the world of",
];

/** Characters each platform shows before "…see more": the hook must fit. */
const HOOK_LIMIT: Partial<Record<SocialPlatform, number>> = { linkedin: 210, instagram: 125, youtube: 150, tiktok: 100 };
const HASHTAG_RANGE: Record<SocialPlatform, [number, number]> = { linkedin: [0, 5], x: [0, 2], instagram: [0, 15], tiktok: [0, 6], youtube: [0, 3] };

export function checkPost(input: QualityInput): QualityReport {
  const issues: QualityIssue[] = [];
  const add = (severity: Severity, area: QualityArea, message: string, fix: string) => issues.push({ severity, area, message, fix });
  const { platform } = input;
  const text = input.text.trim();
  const post = finalPost(platform, text, input.hashtags, input.link);
  const lower = text.toLowerCase();

  // ---------- writing ----------
  if (!text) add("critical", "writing", "The post is empty.", "Write the post, or generate it again.");
  else {
    const words = lower.match(/[\p{L}\p{N}']+/gu) ?? [];
    if (words.length < 8 && platform !== "x") add("warning", "writing", "The post is very short for this platform.", "Add the one idea a reader should take away.");
    const firstLine = text.split(/\n/)[0] ?? "";
    const hook = HOOK_LIMIT[platform];
    if (hook && firstLine.length > hook)
      add("warning", "writing", `The opening line is ${firstLine.length} characters; only about ${hook} show before "see more".`, "Shorten the first line so the hook is visible.");
    const generic = GENERIC_PHRASES.filter((p) => lower.includes(p));
    if (generic.length) add("warning", "writing", `Generic phrasing: "${generic.slice(0, 3).join('", "')}".`, "Replace it with a concrete fact, number or opinion from the article.");
    const repeated = repeatedPhrase(words);
    if (repeated) add("warning", "writing", `The phrase "${repeated}" is repeated.`, "Say it once, then move on.");
    const emoji = (text.match(/\p{Extended_Pictographic}/gu) ?? []).length;
    if (emoji > 4) add("warning", "writing", `${emoji} emoji: it reads as noise.`, "Keep two at most.");
    const letters = text.replace(/[^\p{L}]/gu, "");
    const caps = letters.replace(/[^\p{Lu}]/gu, "").length;
    if (letters.length > 40 && caps / letters.length > 0.5) add("warning", "writing", "Most of the post is in capitals.", "Write it in sentence case.");
    if (/([!?])\1{2,}/.test(text)) add("info", "writing", "Repeated punctuation (!!! or ???).", "Use a single mark.");
    if (/ {2,}\S/.test(text.replace(/^ +/gm, ""))) add("info", "writing", "Double spaces in the text.", "Use single spaces.");
    if (/\b(lorem ipsum|todo|tbd|\[insert|\{\{)/i.test(text)) add("critical", "writing", "Placeholder text is still in the post.", "Replace the placeholder with the real words.");
  }

  // ---------- facts ----------
  if (input.sourceText && text) {
    const source = input.sourceText.toLowerCase();
    const numbers = [...new Set(text.match(/\b\d[\d,.]*%?/g) ?? [])].filter((n) => n.replace(/\D/g, "").length >= 2 && !(input.link ?? "").includes(n));
    const unsupported = numbers.filter((n) => !source.includes(n.toLowerCase()) && !source.includes(n.replace(/,/g, "")));
    if (unsupported.length)
      add("warning", "facts", `Numbers not found in the article: ${unsupported.slice(0, 4).join(", ")}.`, "Check them against the source, or remove them.");
    const quote = longQuote(text, source);
    if (quote) add("warning", "facts", `A long passage is copied word for word from the article ("${quote.slice(0, 60)}…").`, "Rephrase it, or quote a short line and credit the source.");
  }

  // ---------- platform ----------
  const length = postLength(platform, post);
  const limit = POST_LIMITS[platform];
  if (length > limit) add("critical", "platform", `${length} characters: ${platform} allows ${limit}.`, `Cut ${length - limit} characters.`);
  const [, maxTags] = HASHTAG_RANGE[platform];
  if (input.hashtags.length > maxTags) add("warning", "platform", `${input.hashtags.length} hashtags; ${maxTags} or fewer works best on this platform.`, "Keep only the most specific hashtags.");
  if (input.hashtags.some((h) => !/^#[\p{L}\p{N}_]+$/u.test(h))) add("warning", "platform", "A hashtag has spaces or symbols, so it will not link.", "Use letters, numbers and _ only.");
  if ((platform === "instagram" || platform === "tiktok") && /https?:\/\//.test(text)) add("info", "platform", "Links in captions are not clickable here.", 'Say "link in bio" instead.');
  if (platform === "youtube") {
    const err = youtubeOptionsError(input.youtube);
    if (err) add("critical", "platform", err, "Fix the YouTube title or tags.");
    else if (input.youtube) {
      const t = input.youtube.title.trim();
      if ([...t].length > 70) add("info", "platform", "Titles over about 70 characters are cut off in search and suggestions.", "Put the key words first.");
      if ((input.youtube.tags ?? []).length < 3) add("info", "platform", "Few tags.", "Add 3–10 specific tags.");
    }
    if (/[<>]/.test(text)) add("critical", "platform", "YouTube descriptions cannot contain < or >.", "Remove the angle brackets.");
    if (input.link && !post.includes(input.link)) add("warning", "platform", "The source article is not credited.", "Add the source link to the description.");
  }

  // ---------- media ----------
  const media = input.media;
  if (platform === "youtube" && media?.kind !== "video") add("critical", "media", "YouTube needs a video. An article or script is not a video.", "Attach your video file.");
  if (platform === "tiktok" && !media) add("critical", "media", "TikTok needs a video or an image.", "Attach your video.");
  if (platform === "instagram" && !media) add("critical", "media", "Instagram needs a JPEG image or an MP4, MOV or WebM video.", "Attach a JPEG, or an MP4, MOV or WebM video.");
  if (platform === "instagram" && media?.kind === "image" && media.contentType && media.contentType !== "image/jpeg")
    add("critical", "media", "Instagram's API only takes JPEG images.", "Convert the image to JPEG.");
  if ((platform === "instagram" || platform === "linkedin") && media?.contentType === "video/webm")
    add("info", "media", "This WebM is converted to an H.264 MP4 before it is posted.", "Upload an MP4 if you want to skip the conversion.");
  if (platform === "instagram" && media?.kind === "video") {
    for (const msg of instagramVideoProblems(media.contentType, media.facts)) add("critical", "media", msg, "Export an MP4 or MOV that meets Instagram's Reel rules, or post a JPEG instead.");
    if (media.facts && media.facts.width > media.facts.height) add("warning", "media", "This horizontal video will be a Reel with side bars. Vertical 9:16 fills the screen.", "Export it at 9:16 if you want it full screen.");
    if (media.facts?.bitrateKbps && media.facts.bitrateKbps > 25_000) add("warning", "media", "Instagram recommends a video bitrate of 25 Mbps or less.", "Re-export under 25 Mbps if Instagram rejects it.");
  }
  if (media?.kind === "video") {
    const f = media.facts;
    if (!f)
      add("info", "media", "The video's resolution and length could not be read (WebM, or not inspected yet).", "Upload an MP4 so Necro can check it.");
    else {
      const res = resolutionClass(f);
      const vertical = f.height > f.width;
      if (res === "low") add("critical", "media", `The video is ${f.width}×${f.height}: too small to publish well.`, "Export it at 720p or higher.");
      else if (res === "480p") add("warning", "media", `The video is ${f.width}×${f.height} (480p).`, "Export at 1080p if the source allows.");
      if (platform === "youtube" && input.youtube?.short) {
        if (!vertical && f.width !== f.height) add("critical", "media", `A Short must be vertical or square; this video is ${aspectLabel(f.width, f.height)} horizontal.`, "Export it at 9:16, or turn Short off.");
        if (f.durationSec > 180) add("critical", "media", `A Short can be up to 3 minutes; this video is ${Math.round(f.durationSec)} s.`, "Trim it, or turn Short off.");
      }
      if (platform === "youtube" && !input.youtube?.short && vertical) add("info", "media", "This vertical video may be treated as a Short by YouTube.", "Turn Short on, or use a 16:9 video.");
      if (platform === "tiktok" && !vertical) add("warning", "media", "TikTok is vertical: horizontal videos show with black bars.", "Export it at 9:16.");
      if (platform === "tiktok" && f.durationSec > 600) add("critical", "media", "TikTok videos can be up to 10 minutes.", "Trim the video.");
      if (platform === "linkedin" && (f.durationSec < 3 || f.durationSec > 600)) add("critical", "media", "LinkedIn videos must be 3 seconds to 10 minutes.", "Trim or extend the video.");
      if (!f.hasAudio) add("warning", "media", "The video has no audio track.", "Add narration or music, or add captions so it works muted.");
      if (f.fps && f.fps < 23) add("warning", "media", `Low frame rate (${Math.round(f.fps)} fps): motion will look choppy.`, "Export at 24, 30 or 60 fps.");
      if (f.durationSec < 1) add("critical", "media", "The video is shorter than a second.", "Upload the full video.");
    }
  }

  // ---------- technical ----------
  if (input.link && !/^https?:\/\//.test(input.link)) add("warning", "technical", "The source link is not a web address.", "Use the article's https link.");
  if (input.automatic && issues.some((i) => i.severity === "critical"))
    add("info", "technical", "Automatic publishing is paused for this post until the critical issues are fixed.", "Fix them, then publish or schedule again.");

  return report(issues, "rules");
}

export function report(issues: QualityIssue[], checkedBy: string): QualityReport {
  const areas: QualityArea[] = ["writing", "platform", "media", "technical", "facts"];
  const scores = Object.fromEntries(
    areas.map((a) => [a, Math.max(0, 100 - issues.filter((i) => i.area === a).reduce((n, i) => n + PENALTY[i.severity], 0))]),
  ) as Record<QualityArea, number>;
  const score = Math.round(0.35 * scores.writing + 0.2 * scores.platform + 0.2 * scores.media + 0.1 * scores.technical + 0.15 * scores.facts);
  const blocked = issues.some((i) => i.severity === "critical");
  const crit = issues.filter((i) => i.severity === "critical").length;
  const warn = issues.filter((i) => i.severity === "warning").length;
  const summary = blocked
    ? `${crit} critical issue${crit === 1 ? "" : "s"} to fix before publishing.`
    : warn
      ? `Ready to publish, with ${warn} suggestion${warn === 1 ? "" : "s"}.`
      : "Ready to publish.";
  const order: Severity[] = ["critical", "warning", "info"];
  return { score, scores, blocked, issues: [...issues].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity)), summary, checkedBy };
}

/**
 * Adds an AI editor's review to the rule-based report. The AI can add warnings and suggestions and refine the writing
 * score, but it can never add or clear a critical issue: blocking stays with the rules.
 */
export function mergeAiReview(
  rules: QualityReport,
  ai: { writing: number; engagement: number; issues: { severity: "warning" | "info"; message: string; fix: string }[]; verdict: string },
  model: string,
): QualityReport & { verdict: string } {
  const merged = report([...rules.issues, ...ai.issues.map((i) => ({ ...i, area: "writing" as const }))], `rules + ${model}`);
  const writing = Math.round((merged.scores.writing + ai.writing + ai.engagement) / 3);
  const scores = { ...merged.scores, writing };
  const score = Math.round(0.35 * scores.writing + 0.2 * scores.platform + 0.2 * scores.media + 0.1 * scores.technical + 0.15 * scores.facts);
  return { ...merged, scores, score, verdict: ai.verdict };
}

/** A 3–5 word phrase used three or more times. */
function repeatedPhrase(words: string[]): string | null {
  for (const n of [5, 4, 3]) {
    const seen = new Map<string, number>();
    for (let i = 0; i + n <= words.length; i++) {
      const gram = words.slice(i, i + n).join(" ");
      const c = (seen.get(gram) ?? 0) + 1;
      if (c >= (n === 3 ? 3 : 2) && gram.length > 12) return gram;
      seen.set(gram, c);
    }
  }
  return null;
}

/** 25 or more consecutive words copied from the source. */
function longQuote(text: string, source: string): string | null {
  const words = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  const flat = ` ${(source.match(/[\p{L}\p{N}']+/gu) ?? []).join(" ")} `;
  const n = 25;
  for (let i = 0; i + n <= words.length; i += 5) {
    const gram = words.slice(i, i + n).join(" ");
    if (flat.includes(` ${gram} `)) return gram;
  }
  return null;
}
