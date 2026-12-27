import type { Metadata, Viewport } from "next";
import "./globals.css";

const siteUrl = process.env.APP_URL || "https://aether-email-platform.vercel.app";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  applicationName: "AETHER",
  title: {
    default: "AETHER | AI-assisted email outreach",
    template: "%s · AETHER",
  },
  description:
    "Manage contacts, personalize outreach with AI, review every email, and run Gmail campaigns connected to Google Sheets.",
  robots: {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false, noimageindex: true },
  },
  openGraph: {
    type: "website",
    siteName: "AETHER",
    title: "AETHER | AI-assisted email outreach",
    description:
      "Manage contacts, personalize outreach with AI, review every email, and run Gmail campaigns connected to Google Sheets.",
    url: siteUrl,
  },
  twitter: {
    card: "summary",
    title: "AETHER | AI-assisted email outreach",
    description:
      "Manage contacts, personalize outreach with AI, review every email, and run Gmail campaigns connected to Google Sheets.",
  },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#2563eb" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
