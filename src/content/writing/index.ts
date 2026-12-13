// Every post, newest first. A post is one .mdx file in this folder; to add
// one, copy _template.mdx, change its metadata, and list it below (see README.md).
//
// Only the metadata and reading time are imported here, never the post
// itself, so the homepage can list posts without shipping their contents.
import type { Post, PostMeta } from "./types";

// None yet. While this is empty, /writing is a 404 and the homepage and the
// footer leave Writing out; the first post listed here brings it all back.
const FILES: [slug: string, meta: PostMeta, minutes: number][] = [];

const showDrafts = process.env.NODE_ENV !== "production";

/** newest first; posts from the same day keep the order above */
export const posts: Post[] = FILES.map(([slug, meta, readingTime]) => ({ ...meta, slug, readingTime }))
  .filter((p) => showDrafts || !p.draft)
  .sort((a, b) => b.date.localeCompare(a.date));

export function getPost(slug: string): Post | undefined {
  return posts.find((p) => p.slug === slug);
}

/** the posts either side of this one in the list */
export function neighbours(slug: string): { newer?: Post; older?: Post } {
  const i = posts.findIndex((p) => p.slug === slug);
  if (i < 0) return {};
  return { newer: posts[i - 1], older: posts[i + 1] };
}

// dates are calendar days: format them in UTC so no timezone moves them
const LONG = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export const formatDate = (date: string, style: "long" | "short" = "long") =>
  (style === "long" ? LONG : SHORT).format(new Date(`${date}T00:00:00Z`));

export const yearOf = (date: string) => date.slice(0, 4);
