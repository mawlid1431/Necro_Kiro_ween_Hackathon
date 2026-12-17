"use client";

import { Logo } from "@/components/brand/Logo";
import { MacbookScroll } from "@/components/ui/macbook-scroll";
import { DashboardDesktopScreen } from "@/components/landing/Mockups";
import { landing } from "@/lib/copy";

/**
 * Scroll-open MacBook mock of the Necro Dashboard.
 * Aceternity motion, Necro brand: display type, logo badge, coded screen (no foreign demo assets).
 */
export function MacbookShowcase() {
  return (
    <section aria-labelledby="macbook-showcase-title" className="relative w-full overflow-hidden bg-page">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-ecto/15 to-transparent" />
      <h2 id="macbook-showcase-title" className="sr-only">
        {landing.macbook.title}
      </h2>
      <MacbookScroll
        showGradient={false}
        title={
          <span className="font-display">
            {landing.macbook.title}
            <br />
            <span className="text-copy">{landing.macbook.sub}</span>
          </span>
        }
        badge={<Logo variant="symbol" className="w-9 -rotate-12" />}
        screen={<DashboardDesktopScreen />}
      />
    </section>
  );
}
