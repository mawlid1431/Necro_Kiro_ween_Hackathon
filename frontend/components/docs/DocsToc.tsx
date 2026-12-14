"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react";
import {
  Bot,
  Camera,
  Code2,
  Eye,
  GitBranch,
  KeyRound,
  LifeBuoy,
  ListTree,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  Rocket,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { docs as copy } from "@/lib/copy";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  start: Rocket,
  ways: GitBranch,
  key: KeyRound,
  clients: Terminal,
  agent: Bot,
  try: MessageSquareText,
  access: Eye,
  posting: PenLine,
  pictures: Camera,
  tools: Wrench,
  build: Code2,
  safety: ShieldCheck,
  help: LifeBuoy,
};
const STORE = "necro:docs-toc-collapsed";

/** Which section is on screen, so the sidebar can light it up. */
function useActiveSection(ids: string[]) {
  const [active, setActive] = useState(ids[0]);
  useEffect(() => {
    const els = ids
      .map((id) => document.getElementById(id))
      .filter((e): e is HTMLElement => !!e);
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries
          .filter((e) => e.isIntersecting)
          .sort(
            (a, b) => a.boundingClientRect.top - b.boundingClientRect.top,
          )[0];
        if (top) setActive(top.target.id);
      },
      { rootMargin: "-80px 0px -65% 0px" },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [ids]);
  return active;
}

const IDS = copy.toc.map((t) => t.id);

/** Where the active item sits inside a list, so a highlight can glide to it instead of jumping. */
function useIndicator(
  list: RefObject<HTMLElement | null>,
  active: string,
  layoutKey: unknown,
) {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const el = list.current?.querySelector<HTMLElement>(
        `[data-toc="${active}"]`,
      );
      if (el) setBox({ top: el.offsetTop, height: el.offsetHeight });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [list, active, layoutKey]);
  return box;
}

/** Glide to a section instead of jumping (respects reduced motion), and keep the #hash in the address bar. */
function smoothJump(e: MouseEvent<HTMLAnchorElement>, id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  e.preventDefault();
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({
    behavior: reduce ? "auto" : "smooth",
    block: "start",
  });
  history.replaceState(null, "", `#${id}`);
}

/**
 * Docs sidebar, Colab-style. Large screens: the full list with icons, which folds into an icon rail.
 * Small screens: a slim icon rail pinned to the left edge that opens a drawer with the names.
 */
export function DocsToc() {
  const active = useActiveSection(IDS);
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const deskList = useRef<HTMLUListElement>(null);
  const railList = useRef<HTMLDivElement>(null);
  const desk = useIndicator(deskList, active, collapsed);
  const rail = useIndicator(railList, active, null);
  const activeIndex = Math.max(0, (IDS as readonly string[]).indexOf(active));

  useEffect(() => {
    setCollapsed(localStorage.getItem(STORE) === "1"); // eslint-disable-line react-hooks/set-state-in-effect -- read saved choice after hydration
  }, []);
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  function toggle() {
    setCollapsed((c) => {
      localStorage.setItem(STORE, c ? "0" : "1");
      return !c;
    });
  }

  const item = (id: string, on: boolean) =>
    cn(
      "flex items-center gap-3 rounded-lg text-meta font-medium transition-colors",
      on ? "text-ink" : "text-subtle hover:bg-surface-muted/70 hover:text-ink",
    );

  return (
    <>
      {/* Large screens */}
      <nav
        aria-label={copy.onThisPage}
        className={cn(
          "hidden transition-[width] duration-200 lg:block",
          collapsed ? "w-12" : "w-60",
        )}
      >
        <div className="sticky top-24 flex flex-col gap-2">
          <div
            className={cn(
              "flex items-center",
              collapsed ? "justify-center" : "justify-between pl-3",
            )}
          >
            {!collapsed ? (
              <p className="text-overline font-bold text-subtle uppercase">
                {copy.onThisPage}
              </p>
            ) : null}
            <button
              type="button"
              onClick={toggle}
              aria-label={collapsed ? copy.tocExpand : copy.tocCollapse}
              title={collapsed ? copy.tocExpand : copy.tocCollapse}
              className="grid size-8 place-items-center rounded-lg text-subtle transition-colors hover:bg-surface-muted hover:text-ink"
            >
              {collapsed ? (
                <PanelLeftOpen aria-hidden className="size-4" />
              ) : (
                <PanelLeftClose aria-hidden className="size-4" />
              )}
            </button>
          </div>
          <ul
            ref={deskList}
            className={cn(
              "relative flex flex-col gap-0.5",
              !collapsed && "pl-3",
            )}
          >
            {/* Track + reading progress: fills down to the section you are on */}
            {!collapsed ? (
              <>
                <span
                  aria-hidden
                  className="absolute top-1 bottom-1 left-0 w-0.5 rounded-full bg-line"
                />
                <span
                  aria-hidden
                  className="absolute top-1 left-0 w-0.5 rounded-full bg-ecto-dim transition-[height] duration-500 ease-out motion-reduce:transition-none"
                  style={{ height: desk ? desk.top + desk.height - 4 : 0 }}
                />
              </>
            ) : null}
            {/* Sliding highlight behind the active item */}
            {desk ? (
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute rounded-lg bg-ecto/15 ring-1 ring-ecto-dim/30 transition-[transform,height] duration-300 ease-[cubic-bezier(.22,1,.36,1)] motion-reduce:transition-none",
                  collapsed ? "left-0 size-10" : "right-0 left-3",
                )}
                style={{
                  height: desk.height,
                  transform: `translateY(${desk.top}px)`,
                  top: 0,
                }}
              />
            ) : null}
            {copy.toc.map((t, i) => {
              const Icon = ICONS[t.id] ?? ListTree;
              const on = active === t.id;
              return (
                <li key={t.id} data-toc={t.id} className="relative">
                  {!collapsed ? (
                    <span
                      aria-hidden
                      className={cn(
                        "absolute top-1/2 -left-3 size-1.5 -translate-x-[2px] -translate-y-1/2 rounded-full transition-colors duration-300",
                        i <= activeIndex ? "bg-ecto-dim" : "bg-line",
                      )}
                    />
                  ) : null}
                  <a
                    href={`#${t.id}`}
                    onClick={(e) => smoothJump(e, t.id)}
                    aria-current={on ? "location" : undefined}
                    title={collapsed ? t.label : undefined}
                    aria-label={collapsed ? t.label : undefined}
                    className={cn(
                      item(t.id, on),
                      collapsed ? "size-10 justify-center" : "px-3 py-2",
                    )}
                  >
                    <Icon
                      aria-hidden
                      strokeWidth={1.75}
                      className={cn(
                        "size-4 shrink-0 transition-[color,transform] duration-300",
                        on && "scale-110 text-ecto-ink",
                      )}
                    />
                    {!collapsed ? (
                      <span className="truncate">{t.label}</span>
                    ) : null}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      </nav>

      {/* Small screens: icon rail on the left edge */}
      <nav
        aria-label={copy.onThisPage}
        className="fixed top-1/2 left-1.5 z-40 flex max-h-[80dvh] -translate-y-1/2 flex-col items-center gap-0.5 overflow-y-auto rounded-2xl border border-line bg-surface/90 p-1 shadow-lg backdrop-blur lg:hidden"
      >
        <button
          type="button"
          onClick={() => setDrawer(true)}
          aria-label={copy.tocOpen}
          aria-expanded={drawer}
          className="grid size-8 shrink-0 place-items-center rounded-lg text-ink hover:bg-surface-muted"
        >
          <PanelLeftOpen aria-hidden className="size-4" />
        </button>
        <span aria-hidden className="my-0.5 h-px w-5 shrink-0 bg-line" />
        <div
          ref={railList}
          className="relative flex flex-col items-center gap-0.5"
        >
          {rail ? (
            <span
              aria-hidden
              className="pointer-events-none absolute top-0 left-0 size-8 rounded-lg bg-ecto/20 transition-transform duration-300 ease-[cubic-bezier(.22,1,.36,1)] motion-reduce:transition-none"
              style={{ transform: `translateY(${rail.top}px)` }}
            />
          ) : null}
          {copy.toc.map((t) => {
            const Icon = ICONS[t.id] ?? ListTree;
            const on = active === t.id;
            return (
              <a
                key={t.id}
                data-toc={t.id}
                href={`#${t.id}`}
                onClick={(e) => smoothJump(e, t.id)}
                aria-label={t.label}
                title={t.label}
                aria-current={on ? "location" : undefined}
                className={cn(
                  "relative grid size-8 shrink-0 place-items-center rounded-lg transition-colors",
                  on
                    ? "text-ecto-ink"
                    : "text-subtle hover:bg-surface-muted hover:text-ink",
                )}
              >
                <Icon
                  aria-hidden
                  strokeWidth={1.75}
                  className={cn(
                    "size-4 transition-transform duration-300",
                    on && "scale-110",
                  )}
                />
              </a>
            );
          })}
        </div>
      </nav>

      {/* Small screens: drawer with names */}
      {drawer ? (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={copy.onThisPage}
        >
          <button
            type="button"
            aria-label={copy.tocClose}
            onClick={() => setDrawer(false)}
            className="absolute inset-0 bg-midnight/40 backdrop-blur-[2px]"
          />
          <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col gap-2 overflow-y-auto border-r border-line bg-surface p-3 shadow-xl animate-in slide-in-from-left">
            <div className="flex items-center justify-between pl-2">
              <p className="text-overline font-bold text-subtle uppercase">
                {copy.onThisPage}
              </p>
              <button
                type="button"
                onClick={() => setDrawer(false)}
                aria-label={copy.tocClose}
                className="grid size-8 place-items-center rounded-lg text-subtle hover:bg-surface-muted hover:text-ink"
              >
                <X aria-hidden className="size-4" />
              </button>
            </div>
            <ul className="flex flex-col gap-0.5">
              {copy.toc.map((t) => {
                const Icon = ICONS[t.id] ?? ListTree;
                const on = active === t.id;
                return (
                  <li key={t.id}>
                    <a
                      href={`#${t.id}`}
                      onClick={(e) => {
                        setDrawer(false);
                        smoothJump(e, t.id);
                      }}
                      aria-current={on ? "location" : undefined}
                      className={cn(item(t.id, on), "px-3 py-2.5")}
                    >
                      <Icon
                        aria-hidden
                        strokeWidth={1.75}
                        className={cn("size-4 shrink-0", on && "text-ecto-ink")}
                      />
                      <span>{t.label}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      ) : null}
    </>
  );
}
