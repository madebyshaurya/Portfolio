import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { GeistSerifRegular } from "geist/font/serif/regular";
import localFont from "next/font/local";
import { Newsreader } from "next/font/google";

/**
 * The reading face, for post bodies only: Newsreader, by Production Type, made
 * for long reading on screens. Its optical size axis follows the font size, so
 * body text gets sturdy text cuts and pull quotes get the finer display ones.
 */
export const reading = Newsreader({
  subsets: ["latin"],
  style: ["normal", "italic"],
  axes: ["opsz"],
  variable: "--font-reading",
  display: "swap",
});

const editorialNew = localFont({
  src: [
    { path: "../../fonts/PPEditorialNew-Light.woff2", weight: "300", style: "normal" },
    { path: "../../fonts/PPEditorialNew-LightItalic.woff2", weight: "300", style: "italic" },
    { path: "../../fonts/PPEditorialNew-Regular.woff2", weight: "400", style: "normal" },
    { path: "../../fonts/PPEditorialNew-Italic.woff2", weight: "400", style: "italic" },
  ],
  variable: "--font-editorial",
  preload: false,
});

/**
 * The writing pages' other faces (Geist for code, captions and titles, PP
 * Editorial New for the odd italic), set on the writing shell so only those
 * pages load them.
 */
export const writingFaces = [GeistSans.variable, GeistMono.variable, GeistSerifRegular.variable, editorialNew.variable].join(" ");
