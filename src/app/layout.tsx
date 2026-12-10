import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Inter } from "next/font/google";
import localFont from "next/font/local";
import { brand } from "@/config/brand";
import { ServiceWorker } from "@/components/pwa/service-worker";
import { FeedbackProvider } from "@/components/ui/feedback";
import { NavProgress } from "@/components/ui/nav-progress";
import { KeyboardLayer } from "@/components/a11y/keyboard-layer";
import "./globals.css";

// Clean, professional sans - the one typeface for the whole product: UI, body
// text, app headings and marketing headlines (font-display / press-display).
const sans = Inter({
  subsets: ["latin"],
  variable: "--ff-sans",
  weight: ["400", "500", "600", "700", "800"],
  display: "swap",
});

// Kept in the repo: fetching JetBrains Mono from Google at build time started failing every deployment on 4 Nov 2026.
const mono = localFont({
  src: [
    { path: "./fonts/jetbrains-mono-latin-400.woff2", weight: "400", style: "normal" },
    { path: "./fonts/jetbrains-mono-latin-500.woff2", weight: "500", style: "normal" },
  ],
  variable: "--ff-mono",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(brand.url),
  title: {
    default: brand.productName,
    template: `%s · ${brand.shortName}`,
  },
  description: brand.description,
  applicationName: brand.name,
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/icon.png",
    apple: "/icon.png",
  },
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: brand.name },
  keywords: [
    "church management software Ghana",
    "church management system",
    "church attendance app",
    "biometric church attendance",
    "face recognition church check-in",
    "church tithe and offering records",
    "church accounting software",
    "Mobile Money church giving",
    "church SMS",
    brand.name,
  ],
  openGraph: {
    type: "website",
    title: brand.productName,
    description: brand.supportingLine,
    siteName: brand.name,
    locale: "en_GH",
    url: brand.url,
  },
  twitter: {
    card: "summary_large_image",
    title: brand.productName,
    description: brand.supportingLine,
  },
};

export const viewport: Viewport = {
  themeColor: "#faf8f4",
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  // Draw edge to edge (under the notch and home bar); fixed bars pad themselves back with env(safe-area-inset-*).
  viewportFit: "cover",
  // Android: the keyboard shrinks the page, so bottom bars and sheets stay above it.
  interactiveWidget: "resizes-content",
};

/** Marks the platform on <html> for small finish differences (sheet corners, backdrops). Never used to decide
 *  behaviour: touch, hover and the notch are read from media queries and env(). */
const PLATFORM_SCRIPT = `(function(){try{var u=navigator.userAgent,d=document.documentElement;var ios=/iPad|iPhone|iPod/.test(u)||(/Macintosh/.test(u)&&navigator.maxTouchPoints>1);d.dataset.platform=ios?"ios":/Android/.test(u)?"android":"other";if(window.matchMedia("(display-mode: standalone)").matches||navigator.standalone)d.dataset.standalone="1"}catch(e){}})()`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${sans.variable} ${mono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: PLATFORM_SCRIPT }} />
      </head>
      <body className="antialiased">
        <a href="#main-content" className="skip-link">Skip to main content</a>
        <Suspense fallback={null}>
          <NavProgress />
        </Suspense>
        <FeedbackProvider>{children}</FeedbackProvider>
        <KeyboardLayer />
        <ServiceWorker />
      </body>
    </html>
  );
}
