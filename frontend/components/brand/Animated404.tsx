"use client";

import { motion } from "motion/react";
import { cn } from "@/lib/utils";
import { notFoundPage as copy } from "@/lib/copy";

/**
 * Mood-driven animated 404 (Framer wave idea): each digit rises and falls on a stagger.
 * Necro display type and ink — no Framer runtime.
 */
export function Animated404({ className }: { className?: string }) {
  const chars = copy.code.split("");
  return (
    <p
      aria-label={copy.code}
      className={cn("flex justify-center font-display font-bold tracking-[-0.04em] text-ink select-none", className)}
    >
      {chars.map((char, i) => (
        <motion.span
          key={`${char}-${i}`}
          aria-hidden
          animate={{ y: [0, -18, 0] }}
          transition={{ repeat: Infinity, duration: 2, delay: i * 0.2, ease: "easeInOut" }}
          className="inline-block text-[clamp(4.5rem,18vw,9rem)] leading-none"
        >
          {char}
        </motion.span>
      ))}
    </p>
  );
}
