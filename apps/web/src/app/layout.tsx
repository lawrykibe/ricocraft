import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "RicoCraft Studio",
  description:
    "Browser-based 2D animation studio: draw, rig, lip sync and export cartoons - with MCP tools for AI agents.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
