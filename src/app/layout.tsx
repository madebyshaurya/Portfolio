import type { Metadata, Viewport } from "next";
import { Schibsted_Grotesk } from "next/font/google";
import { site } from "@/components/story/content";
import { pencilHand } from "@/components/story/fonts";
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

export const metadata: Metadata = {
  metadataBase: new URL("https://www.shauryag.com"),
  title: site.name,
  description: site.description,
  alternates: { canonical: "/" },
  // title and description carry over from each page
  openGraph: { type: "website", siteName: site.name, url: "/" },
  twitter: { card: "summary_large_image", creator: "@madebyshaurya" },
};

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
