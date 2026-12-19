"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { motion, useReducedMotion, useScroll, useTransform } from "motion/react";
import { Clock, Maximize, Minimize, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { docs } from "@/lib/copy";

type Video = { kind: "iframe"; src: string; thumb: string | null } | { kind: "file"; src: string; thumb: null };

/** Turn a YouTube, Vimeo, site-relative or absolute .mp4/.webm link into something we can play. */
function parseVideo(raw: string): Video | null {
  const url = raw.trim();
  if (!url) return null;
  // Site-relative file (e.g. /docs/tutorial.mp4) — no host to parse.
  if (url.startsWith("/") && /\.(mp4|webm|mov)$/i.test(url)) return { kind: "file", src: url, thumb: null };
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\.|^m\./, "");
    let yt: string | null = null;
    if (host === "youtu.be") yt = u.pathname.slice(1);
    else if (host.endsWith("youtube.com") || host === "youtube-nocookie.com")
      yt = u.searchParams.get("v") ?? u.pathname.match(/\/(?:embed|shorts|live)\/([\w-]+)/)?.[1] ?? null;
    if (yt && /^[\w-]{6,}$/.test(yt)) {
      return {
        kind: "iframe",
        src: `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0&modestbranding=1`,
        thumb: `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`,
      };
    }
    const vimeo = host.endsWith("vimeo.com") ? u.pathname.match(/(\d{6,})/)?.[1] : null;
    if (vimeo) return { kind: "iframe", src: `https://player.vimeo.com/video/${vimeo}?autoplay=1&dnt=1`, thumb: null };
    if (/\.(mp4|webm|mov)$/i.test(u.pathname)) return { kind: "file", src: url, thumb: null };
    // Anything else that is already an embed link (Loom, Wistia…): frame it as is.
    if (u.protocol === "https:") return { kind: "iframe", src: url, thumb: null };
  } catch {
    /* not a URL */
  }
  return null;
}

const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

const HIDE_AFTER_MS = 2600;
const glass = "border border-white/20 bg-white/12 backdrop-blur-xl backdrop-saturate-150";

/**
 * "Watch the tutorial" at the top of Docs. A video file autoplays muted while it is on screen and pauses when it
 * scrolls away; it zooms and fades in as it comes into view and out as you scroll past. Click to pause or play,
 * and use the speaker button to turn the sound on. YouTube/Vimeo links keep a poster that opens the embed.
 */
export function TutorialVideo() {
  const copy = docs.video;
  const video = parseVideo(copy.url);
  const wrap = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();

  // Leaving: full size until its top reaches the top of the screen, then it shrinks and fades as you scroll past,
  // and grows back as you scroll up (progress is 0, full size, whenever it is not scrolled past: also on first load).
  const { scrollYProgress } = useScroll({ target: wrap, offset: ["start start", "end start"] });
  const scale = useTransform(scrollYProgress, [0, 1], [1, 0.86]);
  const opacity = useTransform(scrollYProgress, [0, 0.85], [1, 0]);

  if (!video) return null;
  return (
    // Arriving: zooms and fades in each time it comes into view from below.
    <motion.div
      initial={reduce ? false : { opacity: 0, scale: 0.92, y: 24 }}
      whileInView={{ opacity: 1, scale: 1, y: 0 }}
      viewport={{ amount: 0.2 }}
      transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
    >
      <motion.div ref={wrap} style={reduce ? undefined : { scale, opacity }} className="origin-top will-change-transform">
        {video.kind === "file" ? <FilePlayer src={video.src} /> : <EmbedPlayer video={video} />}
      </motion.div>
    </motion.div>
  );
}

function FilePlayer({ src }: { src: string }) {
  const copy = docs.video;
  const box = useRef<HTMLDivElement>(null);
  const el = useRef<HTMLVideoElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const userPaused = useRef(false); // the viewer paused it: scrolling back must not restart it
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [showUi, setShowUi] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [flash, setFlash] = useState<{ key: number; icon: "play" | "pause" } | null>(null);
  const [full, setFull] = useState(false);

  // Autoplay (muted) while at least a quarter of the player is on screen; pause when it scrolls away.
  useEffect(() => {
    const v = el.current;
    const b = box.current;
    if (!v || !b) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !userPaused.current) v.play().catch(() => {});
        else if (!entry.isIntersecting) v.pause();
      },
      { threshold: 0.25 },
    );
    io.observe(b);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const onFs = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      window.clearTimeout(hideTimer.current);
    };
  }, []);

  const poke = useCallback(() => {
    setShowUi(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setShowUi(false), HIDE_AFTER_MS);
  }, []);

  const toggle = useCallback(() => {
    const v = el.current;
    if (!v) return;
    if (v.paused) {
      userPaused.current = false;
      v.play().catch(() => {});
      setFlash({ key: Date.now(), icon: "play" });
    } else {
      userPaused.current = true;
      v.pause();
      setFlash({ key: Date.now(), icon: "pause" });
    }
    poke();
  }, [poke]);

  const toggleMute = useCallback(() => {
    const v = el.current;
    if (!v) return;
    v.muted = !v.muted;
    if (!v.muted && v.volume === 0) v.volume = 1;
    // Turning the sound on means the viewer wants to watch: play if it was paused.
    if (!v.muted && v.paused) {
      userPaused.current = false;
      v.play().catch(() => {});
    }
    poke();
  }, [poke]);

  const toggleFull = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else box.current?.requestFullscreen?.().catch(() => {});
  }, []);

  const seekTo = (clientX: number) => {
    const v = el.current;
    const t = track.current;
    if (!v || !t || !duration) return;
    const r = t.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    v.currentTime = ratio * duration;
    setTime(v.currentTime);
  };

  const onTrackDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    seekTo(e.clientX);
  };
  const onTrackMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging) seekTo(e.clientX);
  };
  const onTrackUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(false);
    poke();
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const v = el.current;
    if (!v) return;
    const k = e.key.toLowerCase();
    if (k === " " || k === "k") toggle();
    else if (k === "m") toggleMute();
    else if (k === "f") toggleFull();
    else if (k === "arrowright") v.currentTime = Math.min(v.duration || 0, v.currentTime + 5);
    else if (k === "arrowleft") v.currentTime = Math.max(0, v.currentTime - 5);
    else return;
    e.preventDefault();
    poke();
  };

  const uiVisible = showUi || !playing || dragging;
  const pct = duration ? (time / duration) * 100 : 0;

  return (
    <div
      ref={box}
      role="region"
      aria-label={copy.title}
      tabIndex={0}
      onKeyDown={onKey}
      onPointerMove={poke}
      onPointerLeave={() => !dragging && setShowUi(false)}
      className={`group relative overflow-hidden rounded-[14px] bg-black shadow-[var(--card-shadow)] focus-visible:ring-2 focus-visible:ring-ecto-dim focus-visible:outline-none ${full ? "rounded-none" : ""} ${uiVisible ? "" : "cursor-none"}`}
    >
      <div className={`relative w-full ${full ? "h-full" : "aspect-video"}`}>
        <video
          ref={el}
          src={src}
          muted={muted}
          loop
          playsInline
          preload="metadata"
          onClick={toggle}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
          onTimeUpdate={(e) => !dragging && setTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
          onDurationChange={(e) => setDuration(e.currentTarget.duration)}
          className="absolute inset-0 size-full cursor-pointer object-contain"
        />

        {/* Title, shown until the viewer starts interacting */}
        <div
          aria-hidden
          className={`pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/60 to-transparent p-4 pb-12 transition-opacity duration-300 sm:p-5 ${uiVisible ? "opacity-100" : "opacity-0"}`}
        >
          <span className="block text-overline font-bold tracking-wide text-ecto uppercase">{copy.overline}</span>
          <span className="mt-1 block font-display text-h3 leading-tight font-bold text-white">{copy.title}</span>
        </div>

        {/* Muted hint: autoplay starts silent, so say how to get sound */}
        {muted ? (
          <button
            type="button"
            onClick={toggleMute}
            className={`absolute top-3 right-3 z-20 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[0.75rem] font-semibold text-white transition-transform active:scale-95 sm:top-4 sm:right-4 ${glass} hover:bg-white/22`}
          >
            <VolumeX aria-hidden className="size-4" /> {copy.unmute}
          </button>
        ) : null}

        {/* Centre play/pause flash */}
        {flash ? (
          <span key={flash.key} aria-hidden className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
            <span className="grid size-[72px] animate-[vp-flash_1.1s_cubic-bezier(0.16,1,0.3,1)_forwards] place-items-center rounded-full bg-white/15 text-white backdrop-blur-lg">
              {flash.icon === "play" ? <Play className="ml-1 size-[26px] fill-current" /> : <Pause className="size-[26px] fill-current" />}
            </span>
          </span>
        ) : null}

        {/* Big play button while paused (and before the first play) */}
        {!playing ? (
          <button
            type="button"
            onClick={toggle}
            aria-label={copy.play}
            className="absolute inset-0 z-10 grid place-items-center"
          >
            <span className="grid size-16 place-items-center rounded-full bg-ecto text-on-ecto shadow-glow transition-transform hover:scale-110 sm:size-20">
              <Play aria-hidden className="ml-1 size-7 fill-current sm:size-8" />
            </span>
          </button>
        ) : null}

        {/* Bottom controls */}
        <div
          className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/70 to-transparent px-3 pt-14 pb-3 transition-[opacity,transform] duration-[250ms] ease-[cubic-bezier(0.16,1,0.3,1)] sm:px-4 sm:pb-4 ${uiVisible ? "opacity-100" : "pointer-events-none translate-y-2.5 opacity-0"}`}
        >
          <div
            ref={track}
            role="slider"
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(time)}
            aria-valuetext={`${fmt(time)} of ${fmt(duration)}`}
            onPointerDown={onTrackDown}
            onPointerMove={onTrackMove}
            onPointerUp={onTrackUp}
            className="group/track mb-2 flex h-8 cursor-pointer touch-none items-center"
          >
            <div
              className={`relative w-full rounded-full border border-white/15 bg-white/18 shadow-[inset_0_1px_2px_rgba(0,0,0,0.18)] backdrop-blur-md transition-[height] duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] ${dragging ? "h-[7px]" : "h-[5px] group-hover/track:h-[7px]"}`}
            >
              <div className="absolute inset-y-0 left-0 rounded-full bg-white/92" style={{ width: `${pct}%` }} />
              <div
                className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.4)] transition-[width,height,opacity] duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] ${dragging ? "h-3.5 w-7 opacity-100" : "h-3 w-5 opacity-0 group-hover/track:h-3.5 group-hover/track:w-7 group-hover/track:opacity-100"}`}
                style={{ left: `${pct}%` }}
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <CtrlButton label={playing ? "Pause" : "Play"} onClick={toggle}>
              {playing ? <Pause className="size-4 fill-current" /> : <Play className="ml-0.5 size-4 fill-current" />}
            </CtrlButton>
            <CtrlButton label={muted ? "Turn sound on" : "Mute"} onClick={toggleMute}>
              {muted ? <VolumeX className="size-[17px]" /> : <Volume2 className="size-[17px]" />}
            </CtrlButton>
            <span className="flex-1 pl-1.5 text-[0.75rem] tracking-[0.02em] text-white/70 tabular-nums">
              {fmt(time)} / {duration ? fmt(duration) : copy.duration || "0:00"}
            </span>
            <CtrlButton label={full ? "Exit full screen" : "Full screen"} onClick={toggleFull}>
              {full ? <Minimize className="size-3.5" /> : <Maximize className="size-3.5" />}
            </CtrlButton>
          </div>
        </div>
      </div>
    </div>
  );
}

function CtrlButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`grid size-8 place-items-center rounded-lg text-white/92 transition-[background,transform] duration-100 hover:border-white/30 hover:bg-white/22 active:scale-92 ${glass}`}
    >
      {children}
    </button>
  );
}

/** YouTube/Vimeo: a poster that opens the embed (their players bring their own controls). */
function EmbedPlayer({ video }: { video: Extract<Video, { kind: "iframe" }> }) {
  const copy = docs.video;
  const [playing, setPlaying] = useState(false);
  return (
    <div className="overflow-hidden rounded-[14px] bg-black shadow-[var(--card-shadow)]">
      <div className="relative aspect-video w-full overflow-hidden">
        {playing ? (
          <iframe
            src={video.src}
            title={copy.title}
            className="absolute inset-0 size-full"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : (
          <button type="button" onClick={() => setPlaying(true)} aria-label={copy.play} className="group absolute inset-0 block size-full text-left">
            {video.thumb ? (
              // eslint-disable-next-line @next/next/no-img-element -- remote video poster, no optimisation needed
              <img src={video.thumb} alt="" className="absolute inset-0 size-full object-cover opacity-80 transition-opacity group-hover:opacity-95" />
            ) : (
              <div aria-hidden className="absolute inset-0 bg-[radial-gradient(ellipse_at_30%_20%,rgb(134_239_172/0.35),transparent_55%)]" />
            )}
            <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
            <span className="absolute inset-0 grid place-items-center">
              <span className="grid size-16 place-items-center rounded-full bg-ecto text-on-ecto shadow-glow transition-transform group-hover:scale-110 sm:size-20">
                <Play aria-hidden className="ml-1 size-7 fill-current sm:size-8" />
              </span>
            </span>
            <span className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-4 sm:p-5">
              <span className="min-w-0">
                <span className="block text-overline font-bold tracking-wide text-ecto uppercase">{copy.overline}</span>
                <span className="mt-1 block font-display text-h3 leading-tight font-bold text-white">{copy.title}</span>
              </span>
              {copy.duration ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-black/50 px-2.5 py-1 text-[0.75rem] font-semibold text-white backdrop-blur">
                  <Clock aria-hidden className="size-3.5" /> {copy.duration}
                </span>
              ) : null}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
