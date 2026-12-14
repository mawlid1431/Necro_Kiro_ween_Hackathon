"use client";

import { useState } from "react";
import { Clock, Play } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { docs } from "@/lib/copy";

type Video = { kind: "iframe"; src: string; thumb: string | null } | { kind: "file"; src: string; thumb: null };

/** Turn a YouTube, Vimeo or direct .mp4/.webm link into something we can play in a frame. */
function parseVideo(raw: string): Video | null {
  const url = raw.trim();
  if (!url) return null;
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

/** "Watch the tutorial" card at the top of Docs: a framed poster that opens the video in a player dialog. */
export function TutorialVideo() {
  const copy = docs.video;
  const [open, setOpen] = useState(false);
  const video = parseVideo(copy.url);

  return (
    <>
      <button
        type="button"
        onClick={() => video && setOpen(true)}
        disabled={!video}
        aria-label={video ? copy.play : copy.soon}
        className="group relative block aspect-video w-full overflow-hidden sm:aspect-[2/1] lg:aspect-[21/9] rounded-2xl border border-line bg-midnight text-left shadow-[var(--card-shadow)] ring-ecto-dim transition-[transform,box-shadow] focus-visible:ring-2 focus-visible:outline-none enabled:hover:-translate-y-0.5 enabled:hover:shadow-xl disabled:cursor-default"
      >
        {video?.thumb ? (
          // eslint-disable-next-line @next/next/no-img-element -- remote video poster, no optimisation needed
          <img src={video.thumb} alt="" className="absolute inset-0 size-full object-cover opacity-70 transition-opacity group-hover:opacity-85" />
        ) : (
          <div aria-hidden className="absolute inset-0 bg-[radial-gradient(ellipse_at_30%_20%,rgb(134_239_172/0.35),transparent_55%),radial-gradient(ellipse_at_80%_90%,rgb(134_239_172/0.18),transparent_50%)]" />
        )}
        <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-midnight/90 via-midnight/30 to-transparent" />

        <span className="absolute inset-0 grid place-items-center">
          <span className="grid size-16 place-items-center rounded-full bg-ecto text-on-ecto shadow-glow transition-transform group-enabled:group-hover:scale-110 sm:size-20">
            <Play aria-hidden className="ml-1 size-7 fill-current sm:size-8" />
          </span>
        </span>

        <span className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-4 sm:p-5">
          <span className="min-w-0">
            <span className="block text-overline font-bold tracking-wide text-ecto uppercase">{copy.overline}</span>
            <span className="mt-1 block font-display text-h3 leading-tight font-bold text-white">{copy.title}</span>
            <span className="mt-1 block text-meta text-white/75">{video ? copy.body : copy.soon}</span>
          </span>
          {copy.duration ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-black/50 px-2.5 py-1 text-[0.75rem] font-semibold text-white backdrop-blur">
              <Clock aria-hidden className="size-3.5" /> {copy.duration}
            </span>
          ) : null}
        </span>
      </button>

      {video ? (
        <Dialog open={open} onOpenChange={setOpen} title={copy.title} className="max-w-4xl p-3 sm:p-4">
          <div className="aspect-video w-full overflow-hidden rounded-lg bg-black">
            {open ? (
              video.kind === "file" ? (
                <video src={video.src} controls autoPlay playsInline className="size-full" />
              ) : (
                <iframe
                  src={video.src}
                  title={copy.title}
                  className="size-full"
                  allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                  allowFullScreen
                  referrerPolicy="strict-origin-when-cross-origin"
                />
              )
            ) : null}
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
