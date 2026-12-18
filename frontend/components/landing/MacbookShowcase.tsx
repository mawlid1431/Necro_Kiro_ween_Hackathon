"use client";

import { Logo } from "@/components/brand/Logo";
import { Container } from "@/components/layout/Container";
import { MacbookScroll } from "@/components/ui/macbook-scroll";
import { DashboardDesktopScreen } from "@/components/landing/Mockups";
import { landing } from "@/lib/copy";

/**
 * Scroll-open MacBook mock of the Necro Dashboard.
 * Section intro stays readable without scrolling; the laptop opens as you scroll.
 */
export function MacbookShowcase() {
  return (
    <section aria-labelledby="macbook-showcase-title" className="relative w-full overflow-x-clip bg-page">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-48 bg-gradient-to-b from-ecto/15 via-ecto/5 to-transparent" />
      <Container className="relative z-10 pt-16 sm:pt-20">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-overline font-bold text-subtle uppercase">{landing.macbook.overline}</p>
          <h2 id="macbook-showcase-title" className="mt-3 font-display text-[1.75rem] leading-9 font-bold text-balance sm:text-h1">
            {landing.macbook.title}
          </h2>
          <p className="mt-3 text-copy">{landing.macbook.lead}</p>
        </div>
      </Container>
      <MacbookScroll
        showGradient={false}
        title={
          <span className="font-display">
            {landing.macbook.scrollTitle}
            <br />
            <span className="text-lg font-semibold text-copy sm:text-xl">{landing.macbook.sub}</span>
          </span>
        }
        badge={<Logo variant="symbol" className="w-9 -rotate-12 drop-shadow-md" />}
        screen={<DashboardDesktopScreen />}
      />
    </section>
  );
}
