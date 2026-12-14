/**
 * Unicode text styles for social captions (𝐁𝐨𝐥𝐝, 𝘐𝘵𝘢𝘭𝘪𝘤, 𝓢𝓬𝓻𝓲𝓹𝓽, …). Social sites strip formatting, so these swap
 * plain letters for look-alike Unicode characters that survive copy-paste. Every style can be undone with `toPlain`.
 */

export type TextStyleKey =
  | "bold"
  | "italic"
  | "boldItalic"
  | "sans"
  | "sansBold"
  | "sansItalic"
  | "script"
  | "boldScript"
  | "fraktur"
  | "doubleStruck"
  | "mono"
  | "smallCaps"
  | "circled"
  | "squared"
  | "wide"
  | "strike"
  | "underline";

export type TextStyle = { key: TextStyleKey; name: string; group: "weight" | "fancy" | "shape" | "line" };

const A = 65; // "A"
const a = 97; // "a"
const ZERO = 48; // "0"

/** Math Alphanumeric blocks: [capital A, digit 0 or null]. Lowercase starts 26 after the capital. */
const MATH: Partial<Record<TextStyleKey, [number, number | null]>> = {
  bold: [0x1d400, 0x1d7ce],
  italic: [0x1d434, null],
  boldItalic: [0x1d468, 0x1d7ce],
  script: [0x1d49c, null],
  boldScript: [0x1d4d0, 0x1d7ce],
  fraktur: [0x1d504, null],
  doubleStruck: [0x1d538, 0x1d7d8],
  sans: [0x1d5a0, 0x1d7e2],
  sansBold: [0x1d5d4, 0x1d7ec],
  sansItalic: [0x1d608, 0x1d7e2],
  mono: [0x1d670, 0x1d7f6],
};

/** Letters Unicode placed in the older Letterlike block, leaving holes in the Math blocks. */
const HOLES: Partial<Record<TextStyleKey, Record<string, string>>> = {
  italic: { h: "ℎ" },
  script: { B: "ℬ", E: "ℰ", F: "ℱ", H: "ℋ", I: "ℐ", L: "ℒ", M: "ℳ", R: "ℛ", e: "ℯ", g: "ℊ", o: "ℴ" },
  fraktur: { C: "ℭ", H: "ℌ", I: "ℑ", R: "ℜ", Z: "ℨ" },
  doubleStruck: { C: "ℂ", H: "ℍ", N: "ℕ", P: "ℙ", Q: "ℚ", R: "ℝ", Z: "ℤ" },
};

const SMALL_CAPS = "ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀsᴛᴜᴠᴡxʏᴢ";
const STRIKE = "̶";
const UNDERLINE = "̲";

export const TEXT_STYLES: TextStyle[] = [
  { key: "bold", name: "Bold", group: "weight" },
  { key: "italic", name: "Italic", group: "weight" },
  { key: "boldItalic", name: "Bold italic", group: "weight" },
  { key: "sans", name: "Sans", group: "weight" },
  { key: "sansBold", name: "Sans bold", group: "weight" },
  { key: "sansItalic", name: "Sans italic", group: "weight" },
  { key: "script", name: "Script", group: "fancy" },
  { key: "boldScript", name: "Bold script", group: "fancy" },
  { key: "fraktur", name: "Gothic", group: "fancy" },
  { key: "doubleStruck", name: "Outline", group: "fancy" },
  { key: "mono", name: "Typewriter", group: "fancy" },
  { key: "smallCaps", name: "Small caps", group: "shape" },
  { key: "circled", name: "Bubbles", group: "shape" },
  { key: "squared", name: "Squares", group: "shape" },
  { key: "wide", name: "Wide", group: "shape" },
  { key: "strike", name: "Strikethrough", group: "line" },
  { key: "underline", name: "Underline", group: "line" },
];

function styleChar(ch: string, style: TextStyleKey): string {
  const code = ch.codePointAt(0)!;
  const upper = code >= A && code < A + 26;
  const lower = code >= a && code < a + 26;
  const digit = code >= ZERO && code < ZERO + 10;

  const hole = HOLES[style]?.[ch];
  if (hole) return hole;

  const math = MATH[style];
  if (math) {
    if (upper) return String.fromCodePoint(math[0] + code - A);
    if (lower) return String.fromCodePoint(math[0] + 26 + code - a);
    if (digit && math[1] !== null) return String.fromCodePoint(math[1] + code - ZERO);
    return ch;
  }

  switch (style) {
    case "smallCaps":
      return lower ? SMALL_CAPS[code - a] : ch;
    case "circled":
      if (upper) return String.fromCodePoint(0x24b6 + code - A);
      if (lower) return String.fromCodePoint(0x24d0 + code - a);
      if (digit) return code === ZERO ? "⓪" : String.fromCodePoint(0x2460 + code - ZERO - 1);
      return ch;
    case "squared":
      if (upper) return String.fromCodePoint(0x1f170 + code - A);
      if (lower) return String.fromCodePoint(0x1f170 + code - a);
      return ch;
    case "wide":
      if (upper) return String.fromCodePoint(0xff21 + code - A);
      if (lower) return String.fromCodePoint(0xff41 + code - a);
      if (digit) return String.fromCodePoint(0xff10 + code - ZERO);
      return ch === " " ? "　" : ch;
    case "strike":
      return /\s/.test(ch) ? ch : ch + STRIKE;
    case "underline":
      return /\s/.test(ch) ? ch : ch + UNDERLINE;
    default:
      return ch;
  }
}

/** Every styled character back to its plain letter (built once from the forward tables). */
const REVERSE = (() => {
  const map = new Map<string, string>();
  const plain = [...Array(26)].flatMap((_, i) => [String.fromCharCode(A + i), String.fromCharCode(a + i)]).concat([...Array(10)].map((_, i) => String(i)));
  for (const s of TEXT_STYLES) {
    if (s.key === "strike" || s.key === "underline") continue;
    for (const ch of plain) {
      const styled = styleChar(ch, s.key);
      // Small caps and squares share one form for two cases: keep lowercase for small caps, capitals for squares.
      if (styled !== ch && !map.has(styled)) map.set(styled, s.key === "squared" ? ch.toUpperCase() : ch);
    }
  }
  map.set("　", " ");
  return map;
})();

/** Undo any style from this file: the caption reads as plain text again. */
export function toPlain(text: string): string {
  return Array.from(text.replace(/[̶̲]/g, ""), (ch) => REVERSE.get(ch) ?? ch).join("");
}

/** Hashtags, @mentions and links only work in plain letters, so styling leaves them alone. */
const KEEP_PLAIN = /(https?:\/\/\S+|www\.\S+|[#@][\p{L}\p{N}_]+)/u;

/** Restyle text (already-styled characters are reset first, so styles switch rather than stack). */
export function applyTextStyle(text: string, style: TextStyleKey): string {
  return toPlain(text)
    .split(KEEP_PLAIN)
    .map((part, i) => (i % 2 ? part : Array.from(part, (ch) => styleChar(ch, style)).join("")))
    .join("");
}
