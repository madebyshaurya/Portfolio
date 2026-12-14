import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { posts } from "@/content/writing";
import { WritingShell } from "@/components/writing/shell";
import { PostRows } from "@/components/writing/post-rows";
import { toRows } from "@/components/writing/writing-list";

export const metadata: Metadata = {
  title: "Writing",
  description: "Build logs from Shaurya Gupta: how the things I make work, with the demos inside them.",
  alternates: {
    canonical: "/writing",
    types: { "application/rss+xml": "/writing/rss.xml" },
  },
  openGraph: {
    type: "website",
    url: "/writing",
    title: "Writing · Shaurya Gupta",
    description: "Build logs from Shaurya Gupta: how the things I make work, with the demos inside them.",
  },
};

export default function WritingIndex() {
  // no posts yet: no page either, rather than an empty one
  if (!posts.length) notFound();
  return (
    <WritingShell>
      <div className="max-w-2xl">
        <header className="mt-16 sm:mt-24">
          <h1 className="font-title text-[32px] font-normal leading-tight tracking-[-0.02em] text-zinc-900">Writing</h1>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-zinc-500">
            build logs, mostly. how the things i make actually work, with the{" "}
            <span className="font-[family-name:var(--font-editorial)] text-[15px] italic text-zinc-700">working</span> parts left in, so you can poke them.
          </p>
        </header>

        <div className="mb-6 mt-10 h-px bg-zinc-100" />

        <PostRows rows={toRows(posts)} />

        <p className="mt-10 font-mono text-[11.5px] text-zinc-400">
          <a href="/writing/rss.xml" className="rounded-sm transition-colors duration-200 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900">
            rss
          </a>
          <span aria-hidden="true"> · </span>
          {posts.length} {posts.length === 1 ? "post" : "posts"}
        </p>
      </div>
    </WritingShell>
  );
}
