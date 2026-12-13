import type { Viewport } from "next";
import { Colophon } from "@/components/colophon";
import { Dappled } from "@/components/dappled/dappled";
import { Elsewhere, Footer } from "@/components/footer";
import { GoldenGate } from "@/components/goldengate/golden-gate";
import { site, socials } from "@/components/story/content";
import { PencilLayer } from "@/components/story/pencil-layer";
import { Story } from "@/components/story/story";
import { WritingList } from "@/components/writing/writing-list";
import { posts } from "@/content/writing";

// the browser's own chrome in the page's white
export const viewport: Viewport = { themeColor: "#ffffff" };

/** the reading column */
const column = "mx-auto w-full max-w-[540px]";

// (the ::after grows each link's tap target to about 40 px tall without moving the line;
// the pencil layer around them draws the underline on hover)
const caption =
  "relative rounded-[2px] text-zinc-500 transition-[color,opacity] duration-200 after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] hover:text-zinc-900 active:opacity-70 focus-visible:text-zinc-900 focus-visible:outline-[1.5px] focus-visible:outline-offset-[3px] focus-visible:outline-zinc-900";

/** who the page is about, for search engines: the person, his work, and his profiles */
const person = {
  "@context": "https://schema.org",
  "@type": "Person",
  name: site.name,
  url: "https://www.shauryag.com",
  jobTitle: "Founding Engineer",
  worksFor: { "@type": "Organization", name: "Trident", url: "https://tridentsecurity.io" },
  sameAs: socials.filter((s) => s.href.startsWith("http")).map((s) => s.href),
};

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
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(person).replace(/</g, "\\u003c") }} />
      <div className="px-3 pt-3 sm:px-4 sm:pt-4 print:hidden">
        <div className="relative">
          <div role="img" aria-label="Leaf shadows moving on a wall, lit by the sun, or after dark by a street lamp">
            <Dappled tone="paper" className="aspect-[4/5] w-full rounded-2xl sm:aspect-auto sm:h-[clamp(380px,62svh,700px)] sm:rounded-[20px]" />
          </div>
          {/* hairline edge so a sunlit wall doesn't bleed ambiguously into the white paper */}
          <div aria-hidden className="pointer-events-none absolute inset-0 rounded-2xl shadow-[inset_0_0_0_1px_rgb(24_24_27/0.06)] sm:rounded-[20px]" />
          <Colophon picture="light" />
        </div>
      </div>

      <main className="px-6 pb-28 sm:pb-36">
        <header className={`${column} mt-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 sm:mt-5`}>
          <h1 className="text-[14px] font-medium leading-6 text-zinc-900">{site.name}</h1>
          <PencilLayer className="pl-quiet text-[13px] leading-6">
            <Elsewhere className={caption} pencil />
          </PencilLayer>
        </header>

        <Story className={`${column} mt-12 text-[16px] leading-[1.55] text-zinc-900 sm:mt-16`} />

        {posts.length > 0 && (
          <div id="writing" className={`${column} mt-24`}>
            <WritingList limit={3} />
          </div>
        )}
      </main>

      <Footer scene={<GoldenGate look="paint" className="absolute inset-0" />}>
        <Colophon picture="bridge" />
      </Footer>
    </div>
  );
}
