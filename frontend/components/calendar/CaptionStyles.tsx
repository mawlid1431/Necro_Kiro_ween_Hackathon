"use client";

import { useEffect, useState, type MouseEvent, type RefObject } from "react";
import { ChevronDown, RemoveFormatting } from "lucide-react";
import { captionStyles as copy } from "@/lib/copy";
import { applyTextStyle, TEXT_STYLES, toPlain, type TextStyleKey } from "@/lib/text-styles";
import { cn } from "@/lib/utils";

/** The styles shown in the always-visible bar; the rest live behind "More styles". */
const QUICK: TextStyleKey[] = ["bold", "italic", "boldItalic", "sansBold", "script", "mono", "strike"];
const GROUPS = ["weight", "fancy", "shape", "line"] as const;

/**
 * Text styles for a caption, YayText-style: select words (or nothing, for the whole caption) and pick a look.
 * Works on the plain textarea it is given, so the caption stays one string that pastes anywhere.
 */
export function CaptionStyles({
  textarea,
  value,
  onChange,
}: {
  textarea: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (next: string) => void;
}) {
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const [open, setOpen] = useState(false);

  // Follow the textarea's selection so the previews show the words you picked.
  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    const sync = () => setRange([el.selectionStart, el.selectionEnd]);
    const events = ["select", "keyup", "mouseup", "input", "focus"] as const;
    events.forEach((e) => el.addEventListener(e, sync));
    document.addEventListener("selectionchange", sync);
    return () => {
      events.forEach((e) => el.removeEventListener(e, sync));
      document.removeEventListener("selectionchange", sync);
    };
  }, [textarea]);

  const hasSelection = range[1] > range[0];
  const selected = hasSelection ? value.slice(range[0], range[1]) : "";
  // Cut by characters, not UTF-16 units, so a styled letter is never split in half.
  const sample = Array.from(toPlain(selected) || toPlain(value).trim().split(/\s+/).slice(0, 3).join(" ") || copy.sample)
    .slice(0, 28)
    .join("");

  function apply(fn: (s: string) => string) {
    const el = textarea.current;
    const [start, end] = el && el.selectionEnd > el.selectionStart ? [el.selectionStart, el.selectionEnd] : [0, value.length];
    const styled = fn(value.slice(start, end));
    onChange(value.slice(0, start) + styled + value.slice(end));
    // Keep the restyled words selected so you can try another look straight away.
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(start, start + styled.length);
      setRange([start, start + styled.length]);
    });
  }

  const keepFocus = (e: MouseEvent) => e.preventDefault(); // clicking a style must not lose the textarea selection

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-muted/50 p-2">
      <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label={copy.toolbar}>
        {QUICK.map((key) => {
          const name = TEXT_STYLES.find((s) => s.key === key)!.name;
          return (
            <button
              key={key}
              type="button"
              onMouseDown={keepFocus}
              onClick={() => apply((s) => applyTextStyle(s, key))}
              title={name}
              aria-label={copy.applyLabel(name)}
              className="inline-flex h-8 min-w-9 items-center justify-center rounded-md px-2 text-body text-ink transition-colors hover:bg-surface hover:shadow-sm focus-visible:outline-2 focus-visible:outline-ecto-dim"
            >
              {applyTextStyle("Aa", key)}
            </button>
          );
        })}
        <span aria-hidden className="mx-1 h-5 w-px bg-line" />
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => apply(toPlain)}
          title={copy.clear}
          aria-label={copy.clear}
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-meta text-subtle transition-colors hover:bg-surface hover:text-ink"
        >
          <RemoveFormatting aria-hidden className="size-4" strokeWidth={1.75} />
          <span className="hidden sm:inline">{copy.clear}</span>
        </button>
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="ml-auto inline-flex h-8 items-center gap-1 rounded-md px-2 text-meta font-semibold text-ecto-ink transition-colors hover:bg-surface"
        >
          {open ? copy.fewer : copy.more}
          <ChevronDown aria-hidden className={cn("size-4 transition-transform", open && "rotate-180")} />
        </button>
      </div>

      {open ? (
        <div className="flex flex-col gap-3 border-t border-line pt-2">
          {GROUPS.map((g) => (
            <div key={g} className="flex flex-col gap-1">
              <span className="px-1 text-[0.7rem] font-bold uppercase tracking-wide text-subtle">{copy.groups[g]}</span>
              <div className="grid gap-1 sm:grid-cols-2">
                {TEXT_STYLES.filter((s) => s.group === g).map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onMouseDown={keepFocus}
                    onClick={() => apply((t) => applyTextStyle(t, s.key))}
                    aria-label={copy.applyLabel(s.name)}
                    className="group flex min-w-0 items-center justify-between gap-3 rounded-md border border-transparent bg-surface px-3 py-2 text-left transition-colors hover:border-ecto-dim hover:bg-ecto/10"
                  >
                    <span className="truncate text-body text-ink">{applyTextStyle(sample, s.key)}</span>
                    <span className="shrink-0 text-[0.72rem] text-subtle group-hover:text-ecto-ink">{s.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <p className="px-1 text-[0.75rem] text-subtle">{hasSelection ? copy.hintSelected : copy.hint}</p>
    </div>
  );
}
