import type { ReactNode } from "react";
import { Check, Clock, Sparkles } from "lucide-react";
import { PlatformIcon } from "@/components/brand/PlatformIcon";
import { cn } from "@/lib/utils";

// Device mockups for the landing page, drawn in code from Necro's real screens (no screenshots to keep in sync).
// Decorative: every mockup is aria-hidden; the surrounding text says what it shows.

/** A phone frame. `tilt` leans it for the hero. */
export function Phone({ children, className, tilt = false }: { children: ReactNode; className?: string; tilt?: boolean }) {
  return (
    <div
      aria-hidden
      className={cn(
        "relative w-[15.5rem] shrink-0 rounded-[2.6rem] bg-midnight p-2.5 shadow-[0_30px_60px_-20px_rgb(13_10_20/0.45)] ring-1 ring-grave sm:w-[17rem]",
        tilt && "lg:-rotate-6",
        className,
      )}
    >
      <div className="relative aspect-[9/19] overflow-hidden rounded-[2.1rem] bg-page">
        <div className="absolute top-2 left-1/2 z-10 h-5 w-20 -translate-x-1/2 rounded-full bg-midnight" />
        <div className="flex h-full flex-col pt-9 text-left">{children}</div>
      </div>
    </div>
  );
}

function ScreenHeader({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="px-4 pb-2">
      <p className="font-display text-[1.05rem] leading-6 font-bold text-ink">{title}</p>
      <p className="text-[0.625rem] text-subtle">{sub}</p>
    </div>
  );
}

/** The Crypt with a Séance: the core reading moment. */
export function CryptScreen() {
  return (
    <>
      <ScreenHeader title="The Crypt" sub="Reader" />
      <div className="flex flex-col gap-1.5 px-3">
        {[
          ["Why small teams ship faster", "Simon Willison", true],
          ["The quiet return of RSS", "The Verge", false],
        ].map(([t, s, unread]) => (
          <div key={t as string} className="rounded-lg border border-line bg-surface px-2.5 py-1.5">
            <p className="flex items-center gap-1 text-[0.6875rem] leading-4 font-semibold text-ink">
              {unread ? <span className="size-1.5 shrink-0 rounded-full bg-ecto-dim" /> : null}
              {t}
            </p>
            <p className="text-[0.5625rem] text-subtle">{s} · 2h ago</p>
          </div>
        ))}
      </div>
      <div className="mx-3 mt-2 rounded-xl border border-line bg-surface-muted p-2.5">
        <div className="flex items-center justify-between">
          <p className="flex items-center gap-1 text-[0.6875rem] font-bold text-ink">
            <Sparkles className="size-3 text-ecto-ink" /> Séance
          </p>
          <span className="rounded-full bg-ecto/30 px-1.5 text-[0.5625rem] font-bold text-ecto-ink">82</span>
        </div>
        <ul className="mt-1.5 flex flex-col gap-1 text-[0.5625rem] leading-3.5 text-copy">
          <li>• Small teams cut handoffs and decide in hours.</li>
          <li>• Fewer meetings, more written context.</li>
          <li>• Ship small, learn, repeat.</li>
        </ul>
      </div>
      <div className="mx-3 mt-auto mb-3 flex gap-1.5">
        <span className="flex-1 rounded-md bg-ecto py-1.5 text-center text-[0.625rem] font-bold text-on-ecto">Resurrect</span>
        <span className="flex-1 rounded-md border border-line py-1.5 text-center text-[0.625rem] font-semibold text-ink">Listen</span>
      </div>
    </>
  );
}

/** Resurrect: a post in your voice, previewed as it will appear, ready to post or schedule. */
export function ResurrectScreen() {
  return (
    <>
      <ScreenHeader title="Resurrect" sub="Posts in your voice" />
      <div className="mx-3 flex gap-1 border-b border-line pb-1.5">
        {(["linkedin", "x", "instagram", "tiktok", "youtube"] as const).map((p, i) => (
          <span key={p} className={cn("flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.5rem] font-semibold", i === 0 ? "bg-surface-muted text-ink" : "text-subtle")}>
            <PlatformIcon platform={p} brand={i === 0} className="size-2.5" />
          </span>
        ))}
      </div>
      <div className="mx-3 mt-2 rounded-lg border border-line bg-surface p-2">
        <div className="flex items-center gap-1.5">
          <span className="size-5 rounded-full bg-ecto/50" />
          <div>
            <p className="text-[0.5625rem] font-semibold text-ink">You</p>
            <p className="text-[0.5rem] text-subtle">Now · 🌐</p>
          </div>
        </div>
        <p className="mt-1.5 text-[0.5625rem] leading-3.5 text-copy">Small teams ship faster because every decision is one conversation away. Three lessons I took from this…</p>
        <div className="mt-1.5 overflow-hidden rounded border border-line">
          <div className="h-12 bg-gradient-to-br from-crypt via-grave to-ecto-dim" />
          <p className="bg-surface-muted px-1.5 py-1 text-[0.5rem] font-semibold text-ink">Why small teams ship faster</p>
        </div>
      </div>
      <div className="mx-3 mt-auto mb-3 flex flex-col gap-1.5">
        <span className="rounded-md bg-ecto py-1.5 text-center text-[0.625rem] font-bold text-on-ecto">Post now to LinkedIn</span>
        <span className="rounded-md border border-line py-1.5 text-center text-[0.625rem] font-semibold text-ink">Schedule for later</span>
      </div>
    </>
  );
}

/** Witching Hour: the calendar of scheduled and published posts. */
export function CalendarScreen() {
  const marks: Record<number, "posted" | "scheduled" | "due"> = { 3: "posted", 6: "posted", 10: "scheduled", 12: "due", 17: "scheduled", 24: "scheduled" };
  return (
    <>
      <ScreenHeader title="Witching Hour" sub="Calendar and live timeline" />
      <div className="mx-3 rounded-lg border border-line bg-surface p-1.5">
        <div className="grid grid-cols-7 gap-0.5 text-center text-[0.5rem] text-subtle">
          {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
            <span key={i}>{d}</span>
          ))}
          {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
            <span
              key={d}
              className={cn(
                "rounded py-0.5 text-[0.5rem]",
                marks[d] === "posted" && "bg-ecto/25 font-bold text-ecto-ink",
                marks[d] === "scheduled" && "bg-surface-muted font-bold text-ink",
                marks[d] === "due" && "bg-candle/30 font-bold text-ink",
                d === 12 && "ring-1 ring-candle",
              )}
            >
              {d}
            </span>
          ))}
        </div>
      </div>
      <p className="mx-3 mt-2 text-[0.625rem] font-bold text-ink">Up next</p>
      <div className="mx-3 mt-1 flex flex-col gap-1">
        <div className="flex items-center gap-1.5 rounded-md border border-candle bg-candle/10 px-2 py-1">
          <PlatformIcon platform="instagram" brand className="size-3" />
          <span className="text-[0.5625rem] font-semibold text-ink">Time to post</span>
          <span className="ml-auto text-[0.5rem] text-subtle">now</span>
        </div>
        <div className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1">
          <PlatformIcon platform="linkedin" brand className="size-3" />
          <span className="text-[0.5625rem] font-semibold text-ink">Posts automatically</span>
          <span className="ml-auto text-[0.5rem] text-subtle">Fri 09:00</span>
        </div>
        <div className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1">
          <PlatformIcon platform="tiktok" brand className="size-3" />
          <span className="text-[0.5625rem] font-semibold text-ink">Posts automatically</span>
          <span className="ml-auto text-[0.5rem] text-subtle">Fri 12:30</span>
        </div>
        <div className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1">
          <PlatformIcon platform="youtube" brand className="size-3" />
          <span className="text-[0.5625rem] font-semibold text-ink">Posts automatically</span>
          <span className="ml-auto text-[0.5rem] text-subtle">Sat 18:00</span>
        </div>
      </div>
    </>
  );
}

/** Wide desktop Dashboard mock for the MacBook scroll lid — mirrors Home (stats, read next, posts, accounts). */
export function DashboardDesktopScreen() {
  const bars = [28, 42, 36, 58, 44, 72, 51, 68, 47, 81, 63, 55, 74, 88];
  const readNext = [
    { score: 91, title: "Why small teams ship faster", source: "Simon Willison" },
    { score: 84, title: "The quiet return of RSS", source: "The Verge" },
    { score: 78, title: "What rose for builders this week", source: "Necro digest" },
  ];
  const upNext = [
    { p: "instagram" as const, title: "Reel: what rose this week", when: "Fri 9:00 AM" },
    { p: "youtube" as const, title: "Why RSS is back from the dead", when: "Sat 6:00 PM" },
  ];
  const recent = [
    { p: "linkedin" as const, title: "Small teams ship faster when…", when: "Wed 8:10 PM" },
    { p: "x" as const, title: "Three notes from today’s Crypt", when: "Tue 1:22 PM" },
  ];
  const accounts = [
    ["linkedin", "LinkedIn", "@mowlid", "Live"],
    ["instagram", "Instagram", "@dev_malitos", "Live"],
    ["youtube", "YouTube", "@dev_malitos", "Live"],
    ["tiktok", "TikTok", "malitos", "Live"],
    ["x", "X", "@malitos", "Live"],
  ] as const;

  return (
    <div className="flex h-full flex-col bg-page text-left text-ink select-none">
      {/* Browser chrome */}
      <div className="flex shrink-0 items-center gap-2 border-b border-line bg-surface-muted px-2.5 py-1.5">
        <span className="flex gap-1" aria-hidden>
          <span className="size-1.5 rounded-full bg-danger/70" />
          <span className="size-1.5 rounded-full bg-candle/80" />
          <span className="size-1.5 rounded-full bg-ecto-dim/80" />
        </span>
        <div className="mx-auto flex h-4 w-[58%] items-center gap-1 rounded-full border border-line bg-surface px-2">
          <span className="size-1.5 shrink-0 rounded-full bg-ecto-dim/70" aria-hidden />
          <span className="truncate text-[0.4rem] font-medium text-subtle">necro.malitos.tech/dashboard</span>
        </div>
        <span className="text-[0.35rem] font-semibold text-subtle">100%</span>
      </div>

      {/* App chrome — Home | Analytics tabs like the real Dashboard */}
      <div className="flex shrink-0 items-center gap-3 border-b border-line bg-surface px-3 py-1.5">
        <span className="font-display text-[0.6rem] font-bold tracking-[0.14em]">NECRO</span>
        <nav className="flex gap-0.5 rounded-md bg-surface-muted p-0.5">
          <span className="rounded bg-surface px-2 py-0.5 text-[0.45rem] font-semibold shadow-sm ring-1 ring-line">Home</span>
          <span className="px-2 py-0.5 text-[0.45rem] font-semibold text-subtle">Analytics</span>
        </nav>
        <span className="ml-auto rounded-md bg-ecto px-2 py-0.5 text-[0.4rem] font-bold text-on-ecto">+ New post</span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden p-2">
        <div className="flex shrink-0 items-end justify-between gap-2">
          <div>
            <p className="font-display text-[0.78rem] font-bold leading-none">Good evening</p>
            <p className="mt-0.5 text-[0.4rem] text-subtle">Thursday · here is what rose and what is next</p>
          </div>
          <div className="flex gap-1">
            <span className="rounded border border-line bg-surface px-1.5 py-0.5 text-[0.38rem] font-semibold">Read what rose</span>
            <span className="rounded border border-line bg-surface px-1.5 py-0.5 text-[0.38rem] font-semibold">Witching Hour</span>
          </div>
        </div>

        {/* Due banner — matches Home “needs you” strip */}
        <div className="flex shrink-0 items-center gap-1.5 rounded-md border border-candle bg-candle/10 px-2 py-1">
          <Clock className="size-2.5 shrink-0 text-candle" aria-hidden />
          <span className="text-[0.4rem] font-semibold">1 post is due — open Witching Hour</span>
          <span className="ml-auto text-[0.35rem] text-subtle">now</span>
        </div>

        <div className="grid shrink-0 grid-cols-4 gap-1.5">
          {[
            ["Unread", "383", "in 3 feeds", false],
            ["Rose today", "254", "↑ 18% vs last week", true],
            ["Posted", "4", "last 30 days", false],
            ["Scheduled", "2", "1 due soon", true],
          ].map(([label, value, hint, warn]) => (
            <div key={label as string} className="rounded-lg border border-line bg-surface px-1.5 py-1 shadow-[var(--card-shadow)]">
              <p className="text-[0.38rem] font-semibold text-subtle">{label as string}</p>
              <p className="font-display text-[0.68rem] font-bold leading-tight">{value as string}</p>
              <p className={cn("text-[0.32rem]", warn ? "text-candle" : "text-ecto-ink")}>{hint as string}</p>
            </div>
          ))}
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[1.25fr_1fr_0.9fr] gap-1.5">
          {/* Activity + read next */}
          <div className="flex min-h-0 flex-col gap-1.5">
            <div className="flex min-h-0 flex-[1.15] flex-col rounded-lg border border-line bg-surface p-1.5 shadow-[var(--card-shadow)]">
              <div className="flex items-center justify-between gap-1">
                <div>
                  <p className="text-[0.48rem] font-bold">Activity</p>
                  <p className="text-[0.32rem] text-subtle">Last 14 days · articles risen</p>
                </div>
                <div className="flex gap-0.5 rounded bg-surface-muted p-0.5">
                  {["Articles", "AI", "Posts", "MCP"].map((t, i) => (
                    <span key={t} className={cn("rounded px-1 py-0.5 text-[0.3rem] font-semibold", i === 0 ? "bg-surface text-ink shadow-sm" : "text-subtle")}>
                      {t}
                    </span>
                  ))}
                </div>
              </div>
              <div className="mt-1.5 flex min-h-0 flex-1 items-end gap-0.5">
                {bars.map((h, i) => (
                  <span
                    key={i}
                    className="flex-1 rounded-t-sm bg-gradient-to-t from-ecto/35 to-ecto-dim"
                    style={{ height: `${h}%` }}
                  />
                ))}
              </div>
            </div>
            <div className="min-h-0 flex-1 rounded-lg border border-line bg-surface p-1.5 shadow-[var(--card-shadow)]">
              <div className="flex items-center justify-between">
                <p className="text-[0.48rem] font-bold">Read next</p>
                <span className="text-[0.3rem] font-semibold text-ecto-ink">The Crypt →</span>
              </div>
              <ul className="mt-1 flex flex-col gap-1">
                {readNext.map((row) => (
                  <li key={row.title} className="flex items-start gap-1">
                    <span className="grid size-3.5 shrink-0 place-items-center rounded bg-ecto/20 text-[0.32rem] font-bold text-ecto-ink tabular-nums">
                      {row.score}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[0.4rem] font-semibold leading-tight">{row.title}</span>
                      <span className="text-[0.3rem] text-subtle">{row.source}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Posts: up next + recent */}
          <div className="flex min-h-0 flex-col gap-1.5">
            <div className="min-h-0 flex-1 rounded-lg border border-line bg-surface p-1.5 shadow-[var(--card-shadow)]">
              <div className="flex items-center justify-between">
                <p className="text-[0.48rem] font-bold">Your posts</p>
                <span className="text-[0.3rem] font-semibold text-ecto-ink">Witching Hour →</span>
              </div>
              <p className="mt-1 text-[0.32rem] font-bold text-subtle">Up next</p>
              <ul className="mt-0.5 flex flex-col gap-1">
                {upNext.map((row) => (
                  <li key={row.title} className="flex items-start gap-1">
                    <PlatformIcon platform={row.p} brand className="mt-0.5 size-2.5 shrink-0" />
                    <span className="min-w-0">
                      <span className="block truncate text-[0.4rem] font-semibold leading-tight">{row.title}</span>
                      <span className="text-[0.3rem] text-subtle">Scheduled · {row.when}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-1.5 text-[0.32rem] font-bold text-subtle">Recent</p>
              <ul className="mt-0.5 flex flex-col gap-1">
                {recent.map((row) => (
                  <li key={row.title} className="flex items-start gap-1">
                    <PlatformIcon platform={row.p} brand className="mt-0.5 size-2.5 shrink-0" />
                    <span className="min-w-0">
                      <span className="block truncate text-[0.4rem] font-semibold leading-tight">{row.title}</span>
                      <span className="text-[0.3rem] text-subtle">Posted · {row.when}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="shrink-0 rounded-lg border border-line bg-surface p-1.5 shadow-[var(--card-shadow)]">
              <p className="text-[0.48rem] font-bold">Analytics snapshot</p>
              <div className="mt-1 grid grid-cols-3 gap-1">
                {[
                  ["Reach", "12.4k"],
                  ["Views", "8.1k"],
                  ["Eng.", "642"],
                ].map(([l, v]) => (
                  <div key={l} className="rounded bg-surface-muted px-1 py-0.5 text-center">
                    <p className="text-[0.3rem] text-subtle">{l}</p>
                    <p className="text-[0.42rem] font-bold tabular-nums">{v}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Accounts + tools */}
          <div className="flex min-h-0 flex-col gap-1.5">
            <div className="min-h-0 flex-1 rounded-lg border border-line bg-surface p-1.5 shadow-[var(--card-shadow)]">
              <div className="flex items-center justify-between">
                <p className="text-[0.48rem] font-bold">Connected</p>
                <span className="text-[0.3rem] font-semibold text-ecto-ink">Analytics →</span>
              </div>
              <ul className="mt-1 flex flex-col gap-1">
                {accounts.map(([p, name, who, st]) => (
                  <li key={p} className="flex items-center gap-1">
                    <PlatformIcon platform={p} brand className="size-2.5 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[0.38rem] font-semibold leading-tight">{name}</span>
                      <span className="block truncate text-[0.3rem] text-subtle">{who}</span>
                    </span>
                    <span className="text-[0.3rem] font-semibold text-ecto-ink">{st}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="shrink-0 rounded-lg border border-line bg-surface p-1.5 shadow-[var(--card-shadow)]">
              <p className="text-[0.48rem] font-bold">Tools today</p>
              <ul className="mt-1 space-y-1">
                {[
                  ["Séances", 12, 100],
                  ["Resurrects", 4, 50],
                  ["Captions", 2, 30],
                ].map(([label, used, limit]) => (
                  <li key={label as string}>
                    <div className="flex justify-between text-[0.32rem]">
                      <span className="font-semibold">{label}</span>
                      <span className="text-subtle tabular-nums">
                        {used}/{limit}
                      </span>
                    </div>
                    <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-line">
                      <div
                        className="h-full rounded-full bg-ecto-dim"
                        style={{ width: `${(Number(used) / Number(limit)) * 100}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A small floating status card around the hero phone (decorative). */
export function FloatCard({ icon, title, sub, className, delay = "0s" }: { icon: ReactNode; title: string; sub: string; className?: string; delay?: string }) {
  return (
    <div
      aria-hidden
      style={{ animationDelay: delay }}
      className={cn(
        "absolute z-20 flex items-center gap-2.5 rounded-xl border border-line bg-surface/95 px-3 py-2 text-left shadow-lg backdrop-blur-sm animate-float motion-reduce:animate-none",
        className,
      )}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-muted">{icon}</span>
      <span>
        <span className="block text-meta font-semibold whitespace-nowrap text-ink">{title}</span>
        <span className="block text-[0.6875rem] whitespace-nowrap text-subtle">{sub}</span>
      </span>
    </div>
  );
}

/** The hero stage: the reading moment on a phone, with what Necro does floating around it. */
export function HeroStage() {
  return (
    <div className="relative mx-auto mt-14 flex w-full max-w-3xl justify-center pb-6 sm:mt-16">
      <div aria-hidden className="absolute inset-x-8 top-10 bottom-0 -z-10 rounded-[3rem] bg-gradient-to-br from-ecto/30 via-violet-haze to-candle/20 blur-2xl" />
      <Phone tilt>
        <CryptScreen />
      </Phone>
      <FloatCard
        className="top-10 left-0 hidden sm:flex lg:-left-6"
        icon={<span className="size-2.5 rounded-full bg-ecto-dim shadow-glow" />}
        title="A new post rose"
        sub="Simon Willison · just now"
      />
      <FloatCard
        className="top-1/2 right-0 hidden sm:flex lg:-right-8"
        delay="1.2s"
        icon={<Sparkles className="size-4 text-ecto-ink" />}
        title="Séance: relevance 82"
        sub="3 key points, ready"
      />
      <FloatCard
        className="bottom-16 left-2 hidden md:flex lg:-left-10"
        delay="2.4s"
        icon={<PlatformIcon platform="linkedin" brand className="size-5" />}
        title="Posted to LinkedIn"
        sub="Exactly as previewed"
      />
      <FloatCard
        className="right-6 bottom-2 flex sm:hidden"
        delay="0.6s"
        icon={<Check className="size-4 text-ecto-ink" />}
        title="Read, summarise, share"
        sub="All in one place"
      />
      <FloatCard
        className="right-4 bottom-4 hidden lg:flex"
        delay="3s"
        icon={<Clock className="size-4 text-candle" />}
        title="Scheduled"
        sub="Fri 09:00 · Witching Hour"
      />
    </div>
  );
}
