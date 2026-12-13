// The pixel look's palette: the site's greys and its orange family from
// stylize/palette.ts, the reds and blues the bridge and the water need, and a
// handful of dusk colours (indigo, slate, lavender, the Belt of Venus' pink)
// so a twilight sky dithers smoothly instead of jumping between hues.
import { PIXEL_PALETTE } from "@/components/stylize/palette";

const pick = (hex: string) => {
  if (!PIXEL_PALETTE.includes(hex)) throw new Error(`not in the site palette: ${hex}`);
  return hex;
};

export const DUSK_PALETTE = [
  // greys
  ...["#09090b", "#18181b", "#27272a", "#3f3f46", "#71717a", "#a1a1aa", "#d4d4d8", "#ececee", "#ffffff"].map(pick),
  // the orange family: the bridge, sodium light
  ...["#2a0f05", "#9a330c", "#e2480f", "#ff6a1f", "#ffd9b8"].map(pick),
  // reds: aviation lights, tail lights
  ...["#450a0a", "#b91c1c"].map(pick),
  // blues
  ...["#0c1a3a", "#60a5fa", "#c7ddff"].map(pick),
  // dusk: indigo to lavender, slate, the Belt of Venus, sea and scrub
  "#1e1b3a", "#312e5c", "#4c4a7a", "#7b7aa8", "#b3aed0", "#c9a9b8", "#e8b9a6",
  "#3b4a63", "#6b7f9e", "#9cc0e6", "#1b2b33", "#24301f",
];
