import type { Metadata, Viewport } from "next";
import { Schibsted_Grotesk } from "next/font/google";
import { pencilHand } from "@/components/story/fonts";
import { siteDescription, SITE_HANDLE, SITE_KEYWORDS, SITE_NAME, SITE_TITLE, SITE_URL } from "@/lib/seo";
import "./globals.css";

/**
 * The one text face: Schibsted Grotesk, a newspaper grotesque with a little
 * more character than a neutral sans, in the spirit of the Univers-like type
 * on dris.one. The writing pages bring their own faces (writing/fonts.ts).
 * The pencil hand is declared on the root, because the handwriting measures
 * its letters from there.
 */
const text = Schibsted_Grotesk({
  subsets: ["latin"],
  variable: "--font-text",
  display: "swap",
});

// every page is remade once it is a day old (in seconds; Next needs the plain number), so his age, in
// the story and in the metadata here, ticks over around his birthday without a deploy (lib/age.ts)
export const revalidate = 86400;

// a function, not a plain object, because the description has his age in it: an object would be
// fixed when the module loads, and miss his birthday
export function generateMetadata(): Metadata {
  const description = siteDescription();
  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: SITE_TITLE,
      template: `%s · ${SITE_NAME}`,
    },
    description,
    applicationName: SITE_NAME,
    authors: [{ name: SITE_NAME, url: SITE_URL }],
    creator: SITE_NAME,
    publisher: SITE_NAME,
    category: "technology",
    keywords: SITE_KEYWORDS,
    referrer: "origin-when-cross-origin",
    formatDetection: { email: false, address: false, telephone: false },
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        "max-video-preview": -1,
        "max-image-preview": "large",
        "max-snippet": -1,
      },
    },
    openGraph: {
      type: "website",
      locale: "en_US",
      siteName: SITE_NAME,
      title: SITE_TITLE,
      description,
      url: SITE_URL,
    },
    twitter: {
      card: "summary_large_image",
      site: SITE_HANDLE,
      creator: SITE_HANDLE,
      title: SITE_TITLE,
      description,
    },
  };
}

// the browser's own chrome in the stone the other pages sit on (the homepage sets white); the site
// has no dark version, so scrollbars and the like stay light for readers who prefer dark
export const viewport: Viewport = { themeColor: "#f5f5f4", colorScheme: "light" };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${text.variable} ${pencilHand.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        {children}
      </body>
    </html>
  );
}
