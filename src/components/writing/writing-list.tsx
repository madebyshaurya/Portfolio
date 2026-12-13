import Link from "next/link";
import { posts, yearOf } from "@/content/writing";
import type { Post } from "@/content/writing/types";
import { PostRows, type Row } from "./post-rows";

/** posts as list rows, the year shown on the first post of each year */
export function toRows(list: Post[]): Row[] {
  return list.map((p, i) => ({
    slug: p.slug, title: p.title, summary: p.summary, readingTime: p.readingTime,
    year: yearOf(p.date), showYear: i === 0 || yearOf(list[i - 1].date) !== yearOf(p.date),
  }));
}

/**
 * The homepage's Writing section: the latest posts, newest first, and a way
 * to the rest. Nothing at all until there's a post. Works inside a server or
 * a client component; the post list is metadata only, so no post's contents
 * come along.
 */
export function WritingList({ limit = 3 }: { limit?: number }) {
  if (!posts.length) return null;
  const latest = posts.slice(0, limit);
  return (
    <section aria-label="Writing">
      <h2 className="mb-5 text-xs uppercase tracking-wide text-zinc-400">
        Writing
      </h2>
      <PostRows rows={toRows(latest)} years={false} />
      <Link
        href="/writing"
        className="group mt-3 inline-flex items-center gap-1.5 rounded-sm text-[13px] text-zinc-500 transition-colors duration-200 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
      >
        {posts.length > latest.length ? `all ${posts.length} posts` : "all writing"}
        <span aria-hidden="true" className="transition-transform duration-200 ease-out group-hover:translate-x-0.5">→</span>
      </Link>
    </section>
  );
}
