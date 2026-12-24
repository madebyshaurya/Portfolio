import type { Metadata, Viewport } from "next";
import { Dappled } from "@/components/dappled/dappled";
import { Elsewhere, Footer } from "@/components/footer";
import { GoldenGate } from "@/components/goldengate/golden-gate";
import { LivePresence } from "@/components/presence/live-presence";
import { site } from "@/components/story/content";
import { PencilLayer } from "@/components/story/pencil-layer";
import { Story } from "@/components/story/story";
import { WritingList } from "@/components/writing/writing-list";
import { posts } from "@/content/writing";
import { homeJsonLd, serializeJsonLd } from "@/lib/seo";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
};

// the browser's own chrome in the page's white
export const viewport: Viewport = { themeColor: "#ffffff" };

/** the reading column (~70ch at 16px, the width where the story's left-aligned lines end most evenly) */
const column = "mx-auto w-full max-w-[532px]";

// (the ::after grows each link's tap target to about 40 px tall, and sideways until it meets
// the next link's, without moving the line;
// the pencil layer around them draws the underline on hover)
const caption =
  "relative rounded-[2px] text-zinc-500 transition-[color,opacity] duration-200 after:absolute after:-inset-x-2.5 after:-inset-y-3 after:content-[''] hover:text-zinc-900 active:opacity-70 focus-visible:text-zinc-900 focus-visible:outline-[1.5px] focus-visible:outline-offset-[3px] focus-visible:outline-zinc-900";

/**
 * The homepage, and the whole site: sunlight through a tree as you arrive
 * (the real sun where he lives, or the street lamp at night), his name and
 * links under it like a caption, his story in a narrow column with pencil
 * marks on it, and at the very end the Golden Gate, lit the way it is right
 * now, edge to edge.
 */
export default function Home() {
  return (
    <div data-page="home" className="flex min-h-svh flex-1 flex-col bg-white">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(homeJsonLd()) }} />
      <div className="px-3 pt-3 sm:px-4 sm:pt-4 print:hidden">
        <div data-hero-frame="" className="relative">
          <div role="img" aria-label="Leaf shadows moving on a wall, lit by the sun, or after dark by a street lamp">
            <Dappled tone="paper" className="aspect-[4/5] w-full rounded-2xl sm:aspect-auto sm:h-[clamp(380px,62svh,700px)] sm:rounded-[20px]" />
          </div>
          {/* hairline edge so a sunlit wall doesn't bleed ambiguously into the white paper */}
          <div aria-hidden className="pointer-events-none absolute inset-0 rounded-2xl shadow-[inset_0_0_0_1px_rgb(24_24_27/0.06)] sm:rounded-[20px]" />
          <LivePresence />
        </div>
      </div>

      <main className="px-6 pb-24 sm:pb-32">
        <header className={`${column} mt-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 sm:mt-5`}>
          <h1 className="text-[14px] font-medium leading-6 text-zinc-900">{site.name}</h1>
          <PencilLayer className="pl-quiet text-[13px] leading-6">
            <Elsewhere className={caption} pencil />
          </PencilLayer>
        </header>

        <Story className={`${column} mt-12 text-[1rem] leading-[1.68] text-zinc-900 sm:mt-14`} />

        {posts.length > 0 && (
          <div id="writing" className={`${column} mt-24`}>
            <WritingList limit={3} />
          </div>
        )}
      </main>

      <Footer scene={<GoldenGate look="paint" className="absolute inset-0" />} />
    </div>
  );
}
