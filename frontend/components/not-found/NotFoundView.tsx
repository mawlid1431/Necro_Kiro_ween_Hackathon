import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Animated404 } from "@/components/brand/Animated404";
import { FogBackground } from "@/components/brand/FogBackground";
import { Logo } from "@/components/brand/Logo";
import { Container } from "@/components/layout/Container";
import { LegalFooter } from "@/components/layout/LegalPage";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { Button } from "@/components/ui/button";
import { notFoundPage as copy } from "@/lib/copy";

/** Shared 404 UI for `app/not-found.tsx` (brand shell + Framer-style wave digits). */
export function NotFoundView() {
  return (
    <>
      <FogBackground />
      <SiteHeader />
      <main className="flex flex-1 flex-col justify-center py-16 sm:py-24">
        <Container className="flex flex-col items-center text-center">
          <Logo variant="symbol" className="w-12 animate-float sm:w-14" />
          <p className="mt-8 text-overline font-bold text-subtle uppercase">{copy.overline}</p>
          <div className="mt-6">
            <Animated404 />
          </div>
          <h1 className="mt-8 max-w-xl font-display text-[1.75rem] leading-9 font-bold text-balance sm:text-h1">{copy.title}</h1>
          <p className="mt-4 max-w-lg text-copy text-pretty">{copy.body}</p>
          <div className="mt-10 flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
            <Button asChild size="lg">
              <Link href="/">
                {copy.home}
                <ArrowRight aria-hidden strokeWidth={1.75} />
              </Link>
            </Button>
            <Button asChild size="lg" variant="secondary">
              <Link href="/dashboard">{copy.dashboard}</Link>
            </Button>
          </div>
          <Link href="/docs" className="mt-6 text-meta font-semibold text-ecto-ink hover:underline">
            {copy.docs}
          </Link>
        </Container>
      </main>
      <LegalFooter />
    </>
  );
}
