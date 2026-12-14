"use client";
// The studio is fully client-side (PixiJS needs the browser), so the page
// dynamically imports it with SSR disabled. params is a Promise in Next 15+.
import dynamic from "next/dynamic";
import { use } from "react";

const Studio = dynamic(() => import("@/components/studio/Studio"), {
  ssr: false,
  loading: () => <div className="page-center muted">Booting canvas engine...</div>,
});

export default function StudioPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = use(params);
  return <Studio projectId={projectId} />;
}
