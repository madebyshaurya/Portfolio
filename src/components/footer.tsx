import Link from "next/link";
import type { ReactNode } from "react";
import { site, socials } from "@/components/story/content";
import { posts } from "@/content/writing";

const onPaper =
  "relative rounded-[2px] text-zinc-500 decoration-zinc-300 underline-offset-4 transition-colors duration-200 after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] hover:text-zinc-900 hover:underline focus-visible:outline-[1.5px] focus-visible:outline-offset-[3px] focus-visible:outline-zinc-900";

/**
 * The end of the page. With a scene, the picture itself, edge to edge and
 * nothing written on it: the page simply ends in the view. Without one (the
 * writing pages, the 404), a quiet row of links.
 */
export function Footer({ scene, children }: { scene?: ReactNode; children?: ReactNode } = {}) {
  if (scene) {
    return (
      // on a phone the same 4:5 as the light at the top, so the page opens and closes on one shape
      <footer aria-label="The Golden Gate" className="relative isolate aspect-[4/5] w-full overflow-hidden bg-white sm:aspect-auto sm:h-[clamp(380px,64svh,680px)] print:hidden">
        <p className="sr-only">The Golden Gate Bridge from the Marin Headlands, lit as it is right now.</p>
        <div aria-hidden data-scene="golden-gate" className="absolute inset-0">
          {scene}
        </div>
        {/* whatever sits on the picture (the "?") */}
        {children}
      </footer>
    );
  }

  return (
    <footer className="px-6 pb-8 pt-10 sm:px-10">
      <div className="mx-auto flex max-w-[540px] flex-wrap items-baseline justify-between gap-x-6 gap-y-3 text-[13px]">
        <Elsewhere className={onPaper} />
        <p className="text-zinc-500">
          <span suppressHydrationWarning>
            &copy; {new Date().getFullYear()} {site.name}
          </span>
        </p>
      </div>
    </footer>
  );
}

/**
 * The socials, and writing once there's something to read. With `pencil`, each
 * link is handed to the PencilLayer around it, which draws a pencil line under
 * it on hover (and nothing at rest).
 */
export function Elsewhere({ className, pencil = false }: { className: string; pencil?: boolean }) {
  return (
    <nav aria-label="Elsewhere">
      <ul role="list" className="flex flex-wrap gap-x-5 gap-y-2">
        {socials.map(({ text, href }) => {
          const away = href.startsWith("http");
          return (
            <li key={text}>
              <a
                href={href}
                target={away ? "_blank" : undefined}
                // "me": the profiles are his, so they can vouch for this page and it for them
                rel={away ? "me noopener noreferrer" : undefined}
                data-pl={pencil ? `elsewhere-${text}` : undefined}
                data-pl-bare={pencil ? "" : undefined}
                className={className}
              >
                {text}
                {away && <span className="sr-only"> (opens in a new tab)</span>}
              </a>
            </li>
          );
        })}
        {posts.length > 0 && (
          <li>
            <Link href="/writing" data-pl={pencil ? "elsewhere-writing" : undefined} data-pl-bare={pencil ? "" : undefined} className={className}>
              writing
            </Link>
          </li>
        )}
      </ul>
    </nav>
  );
}
