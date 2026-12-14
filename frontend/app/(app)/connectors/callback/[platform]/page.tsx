import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Container } from "@/components/layout/Container";
import { ConnectCallback } from "@/components/connectors/ConnectCallback";
import { CONNECT_PLATFORMS, type ConnectPlatform } from "@backend/lib/social/post";

// Live, client-gated data (see app/(app)/layout.tsx): opt out of dev-only instant-navigation validation.
export const instant = false;

// OAuth redirect URI for each platform: /connectors/callback/linkedin | x | instagram | tiktok | youtube
export const metadata: Metadata = { title: "Connecting…", robots: { index: false } };

export function generateStaticParams() {
  return CONNECT_PLATFORMS.map((platform) => ({ platform }));
}

export default async function CallbackPage({ params }: PageProps<"/connectors/callback/[platform]">) {
  const { platform } = await params;
  if (!CONNECT_PLATFORMS.includes(platform as ConnectPlatform)) notFound();
  return (
    <main className="flex-1">
      <Container>
        <ConnectCallback platform={platform as ConnectPlatform} />
      </Container>
    </main>
  );
}
