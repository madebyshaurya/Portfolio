import { Nanum_Pen_Script } from "next/font/google";

/**
 * The hand the margin notes are written in: Nanum Pen Script, a quick,
 * slightly uneven print that, under the graphite filter, looks like it was
 * written with a pencil, and stays legible at a small size ("lol" reads as
 * "lol", where thinner hands turn it into slashes). Only the story uses it,
 * so only the homepage loads it.
 */
export const pencilHand = Nanum_Pen_Script({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-pencil",
  display: "swap",
});
