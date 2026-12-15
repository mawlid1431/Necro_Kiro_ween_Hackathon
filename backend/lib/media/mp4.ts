// Reads the real facts of an MP4/MOV file (ISO base media boxes) without decoding it:
// resolution, rotation, duration, frame rate, codecs and whether there is an audio track.
// Pure and dependency-free, so it runs in Convex actions and tests alike.

export type ByteReader = { size: number; read(offset: number, length: number): Promise<Uint8Array> };

export type MediaFacts = {
  container: "mp4" | "mov";
  width: number; // as displayed, after rotation
  height: number;
  rotation: 0 | 90 | 180 | 270;
  durationSec: number;
  fps?: number;
  videoCodec?: string; // sample entry fourcc: avc1, hvc1, hev1, av01, vp09…
  audioCodec?: string; // mp4a, ac-3, opus…
  hasAudio: boolean;
  bitrateKbps?: number;
};

type Box = { type: string; start: number; headerSize: number; size: number };

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts"]);
const MAX_BOXES = 4096;

export function bytesReader(bytes: Uint8Array): ByteReader {
  return { size: bytes.byteLength, read: async (o, n) => bytes.subarray(o, Math.min(o + n, bytes.byteLength)) };
}

const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const i32 = (b: Uint8Array, o: number) => u32(b, o) | 0;
const u64 = (b: Uint8Array, o: number) => u32(b, o) * 2 ** 32 + u32(b, o + 4);
const fourcc = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

async function children(r: ByteReader, from: number, to: number): Promise<Box[]> {
  const out: Box[] = [];
  let at = from;
  while (at + 8 <= to && out.length < MAX_BOXES) {
    const h = await r.read(at, 16);
    if (h.byteLength < 8) break;
    let size = u32(h, 0);
    const type = fourcc(h, 4);
    let headerSize = 8;
    if (size === 1) {
      if (h.byteLength < 16) break;
      size = u64(h, 8);
      headerSize = 16;
    } else if (size === 0) size = to - at;
    if (size < headerSize || at + size > to) break;
    out.push({ type, start: at, headerSize, size });
    at += size;
  }
  return out;
}

const body = (r: ByteReader, b: Box, max = 1 << 20) => r.read(b.start + b.headerSize, Math.min(b.size - b.headerSize, max));

/** Undefined when the file is not an MP4/MOV we can read (WebM, damaged, or no moov box). */
export async function inspectMp4(r: ByteReader): Promise<MediaFacts | undefined> {
  const top = await children(r, 0, r.size);
  const ftyp = top.find((b) => b.type === "ftyp");
  const moov = top.find((b) => b.type === "moov");
  if (!moov) return undefined;
  const brand = ftyp ? fourcc(await body(r, ftyp, 4), 0) : "";
  const container: MediaFacts["container"] = brand === "qt  " ? "mov" : "mp4";

  let durationSec = 0;
  let video: { width: number; height: number; rotation: MediaFacts["rotation"]; fps?: number; codec?: string } | undefined;
  let audioCodec: string | undefined;
  let hasAudio = false;

  for (const box of await children(r, moov.start + moov.headerSize, moov.start + moov.size)) {
    if (box.type === "mvhd") {
      const b = await body(r, box, 32);
      const v1 = b[0] === 1;
      const timescale = v1 ? u32(b, 20) : u32(b, 12);
      const duration = v1 ? u64(b, 24) : u32(b, 16);
      if (timescale) durationSec = duration / timescale;
    }
    if (box.type !== "trak") continue;
    const track = await readTrack(r, box);
    if (track.handler === "vide" && !video) video = track.video;
    if (track.handler === "soun") {
      hasAudio = true;
      audioCodec ??= track.codec;
    }
    if (!durationSec && track.durationSec) durationSec = track.durationSec;
  }
  if (!video) return undefined;
  return {
    container,
    width: video.width,
    height: video.height,
    rotation: video.rotation,
    durationSec: Math.round(durationSec * 100) / 100,
    fps: video.fps,
    videoCodec: video.codec,
    audioCodec,
    hasAudio,
    bitrateKbps: durationSec > 0 ? Math.round((r.size * 8) / durationSec / 1000) : undefined,
  };
}

async function readTrack(r: ByteReader, trak: Box) {
  let width = 0;
  let height = 0;
  let rotation = 0 as MediaFacts["rotation"];
  let handler = "";
  let codec: string | undefined;
  let timescale = 0;
  let mediaDuration = 0;
  let samples = 0;

  const walk = async (box: Box): Promise<void> => {
    if (CONTAINERS.has(box.type)) {
      for (const c of await children(r, box.start + box.headerSize, box.start + box.size)) await walk(c);
      return;
    }
    if (box.type === "tkhd") {
      const b = await body(r, box, 96);
      const off = b[0] === 1 ? 52 : 40; // the 3×3 matrix
      const a = i32(b, off) / 65536;
      const bb = i32(b, off + 4) / 65536;
      width = u32(b, off + 36) / 65536;
      height = u32(b, off + 40) / 65536;
      const deg = Math.round((Math.atan2(bb, a) * 180) / Math.PI);
      rotation = (((deg % 360) + 360) % 360) as MediaFacts["rotation"];
      if (![0, 90, 180, 270].includes(rotation)) rotation = 0;
    } else if (box.type === "mdhd") {
      const b = await body(r, box, 32);
      const v1 = b[0] === 1;
      timescale = v1 ? u32(b, 20) : u32(b, 12);
      mediaDuration = v1 ? u64(b, 24) : u32(b, 16);
    } else if (box.type === "hdlr") {
      // QuickTime adds a data-handler hdlr inside minf ("alis"); the track type is the first one, in mdia.
      handler ||= fourcc(await body(r, box, 16), 8);
    } else if (box.type === "stsd") {
      const b = await body(r, box, 16);
      if (u32(b, 4) > 0) codec = fourcc(b, 12).trim();
    } else if (box.type === "stts") {
      const b = await body(r, box);
      const entries = u32(b, 4);
      for (let i = 0; i < entries && 8 + i * 8 + 8 <= b.byteLength; i++) samples += u32(b, 8 + i * 8);
    }
  };
  for (const c of await children(r, trak.start + trak.headerSize, trak.start + trak.size)) await walk(c);

  const durationSec = timescale ? mediaDuration / timescale : 0;
  const fps = handler === "vide" && durationSec > 0 && samples > 0 ? Math.round((samples / durationSec) * 100) / 100 : undefined;
  const sideways = rotation === 90 || rotation === 270;
  return {
    handler,
    codec,
    durationSec,
    video: { width: Math.round(sideways ? height : width), height: Math.round(sideways ? width : height), rotation, fps, codec },
  };
}

/** Plain-language facts, e.g. "1080×1920 (9:16 vertical), 42.5 s, 30 fps, H.264, with audio". */
export function describeMedia(m: MediaFacts): string {
  const shape = m.width === m.height ? "square" : m.width > m.height ? "horizontal" : "vertical";
  const codec = { avc1: "H.264", avc3: "H.264", hvc1: "HEVC", hev1: "HEVC", av01: "AV1", vp09: "VP9" }[m.videoCodec ?? ""] ?? m.videoCodec;
  return [`${m.width}×${m.height} (${aspectLabel(m.width, m.height)} ${shape})`, `${m.durationSec} s`, m.fps ? `${Math.round(m.fps)} fps` : "", codec ?? "", m.hasAudio ? "with audio" : "no audio"]
    .filter(Boolean)
    .join(", ");
}

export function aspectLabel(w: number, h: number): string {
  const r = w / h;
  const known: [number, string][] = [[16 / 9, "16:9"], [9 / 16, "9:16"], [1, "1:1"], [4 / 5, "4:5"], [4 / 3, "4:3"], [3 / 4, "3:4"], [21 / 9, "21:9"]];
  const hit = known.find(([k]) => Math.abs(r - k) < 0.02);
  return hit ? hit[1] : `${Math.round(r * 100) / 100}:1`;
}

/** The resolution class a video genuinely has, by its shorter side. Never rounds up. */
export function resolutionClass(m: Pick<MediaFacts, "width" | "height">): "4K" | "1440p" | "1080p" | "720p" | "480p" | "low" {
  const short = Math.min(m.width, m.height);
  if (short >= 2160) return "4K";
  if (short >= 1440) return "1440p";
  if (short >= 1080) return "1080p";
  if (short >= 720) return "720p";
  if (short >= 480) return "480p";
  return "low";
}
