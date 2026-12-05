// SPDX-License-Identifier: Apache-2.0
import type { Metadata } from "next";
import localFont from "next/font/local";
import { Provider } from "@/components/provider";
import { siteUrl } from "@/lib/shared";
import "./global.css";

const sans = localFont({
  src: [
    { path: "../fonts/Inter-Regular.woff2", weight: "400" },
    { path: "../fonts/Inter-Bold.woff2", weight: "700" },
  ],
  variable: "--font-inter",
});
const mono = localFont({
  src: [
    { path: "../fonts/JetBrainsMono-Regular.woff2", weight: "400" },
    { path: "../fonts/JetBrainsMono-Bold.woff2", weight: "700" },
  ],
  variable: "--font-jbmono",
});

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { template: "%s · Just Shipped docs", default: "Just Shipped docs" },
  description:
    "How to run Just Shipped: turn a release's commits, pull requests and tickets into a changelog, posts, store text and images you review.",
  icons: { icon: "/assets/img/logo-icon.svg" },
  openGraph: { images: "/assets/img/og.png", siteName: "Just Shipped" },
  twitter: { card: "summary_large_image" },
};

export default function Layout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <Provider>{children}</Provider>
      </body>
    </html>
  );
}
