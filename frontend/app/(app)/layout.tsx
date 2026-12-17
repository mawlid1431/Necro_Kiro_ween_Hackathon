import { Suspense } from "react";
import { FogBackground } from "@/components/brand/FogBackground";
import { Logo } from "@/components/brand/Logo";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { UserGate } from "@/components/providers/UserGate";
import { ConfirmProvider } from "@/components/ui/confirm";

/**
 * Signed-in area. Sign-in is enforced on the client by UserGate (signed-out visitors are sent
 * to /sign-in) and, for every piece of data, on the server by Convex (requireUser).
 * There is deliberately no `await auth.protect()` here: with cacheComponents that turns each
 * page into a prerender + resume, and Clerk's provider renders a different tree on resume
 * ("Expected the resume to render <ReactClerkProvider>…"), forcing a client re-render.
 */
// The signed-in pages render only after Clerk confirms the user on the client (UserGate) and read all
// their data live from Convex, so the server can never prove an instant navigation into them.
// Opt the area out of Next's dev-only instant-navigation validation instead of reporting a dropped segment.
export const instant = false;

function AppShellFallback() {
  return (
    <div className="flex min-h-[70vh] flex-1 items-center justify-center py-24" aria-busy aria-label="Opening the graveyard">
      <Logo variant="symbol" className="w-12 animate-float opacity-80" />
    </div>
  );
}

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <>
      <FogBackground />
      <SiteHeader />
      <Suspense fallback={<AppShellFallback />}>
        <ConfirmProvider>
          <UserGate>
            <div className="flex min-h-[70vh] flex-1 flex-col">{children}</div>
          </UserGate>
        </ConfirmProvider>
      </Suspense>
    </>
  );
}
