import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { Footer } from "@/components/footer";
import { site } from "@/components/story/content";
import { PencilLayer } from "@/components/story/pencil-layer";

export const metadata: Metadata = {
  title: "Not found",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#ffffff" };

/**
 * Any url that isn't a page, and any notFound(): the homepage's white paper
 * and reading column, with one line on it and the way home, in the same
 * pencil as the homepage's links.
 */
export default function NotFound() {
  return (
    <div data-page="home" className="flex min-h-svh flex-1 flex-col bg-white">
      <main className="flex-1 px-6 pt-24 sm:pt-40">
        <div className="mx-auto max-w-[560px] text-[1rem] leading-[1.68] text-zinc-900">
          <Link
            href="/"
            className="rounded-[2px] text-[14px] font-medium transition-colors duration-200 hover:text-zinc-500 focus-visible:outline-[1.5px] focus-visible:outline-offset-[3px] focus-visible:outline-zinc-900"
          >
            {site.name}
          </Link>
          <PencilLayer className="mt-10">
            <h1 className="font-normal">
              nothing here.{" "}
              <Link href="/" data-pl="home" className="pl-link">
                go home
              </Link>
            </h1>
          </PencilLayer>
        </div>
      </main>
      <Footer />
    </div>
  );
}
