import type { Metadata } from "next";
import { NotFoundView } from "@/components/not-found/NotFoundView";
import { notFoundPage as copy } from "@/lib/copy";

export const metadata: Metadata = {
  title: copy.title,
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return <NotFoundView />;
}
