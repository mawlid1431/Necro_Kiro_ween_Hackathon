import { decodeHTML } from "entities";

/** `s` cut to at most `max` UTF-16 units without splitting an emoji or styled letter in half
 *  (a lone surrogate is not valid JSON, so Convex could not return or store the value). */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

// HTML -> plain text without Node APIs, so Convex queries (V8 runtime) can use it.
// (lib/feeds/normalize.ts has the same idea but imports node:crypto, which queries cannot load.)
export function htmlToPlain(html: string, max = Infinity): string {
  const text = decodeHTML(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<\/(p|div|h[1-6]|li|blockquote|tr)>|<br\s*\/?>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
  return text.length > max ? clip(text, max - 1) + "…" : text;
}
