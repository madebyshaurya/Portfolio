import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatDate, getPost, neighbours, posts } from "@/content/writing";
import type { Post } from "@/content/writing/types";
import { WritingShell } from "@/components/writing/shell";
import { ReadingProgress } from "@/components/writing/reading-progress";
import { reading } from "@/components/writing/fonts";
import s from "@/components/writing/prose.module.css";
import { articleJsonLd, serializeJsonLd, SITE_NAME } from "@/lib/seo";

type Props = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return posts.map((p) => ({ slug: p.slug }));
}
export const dynamicParams = false;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const post = getPost((await params).slug);
  if (!post) return {};
  const url = `/writing/${post.slug}`;
  return {
    title: post.title,
    description: post.summary,
    keywords: post.tags,
    alternates: {
      canonical: url,
      types: { "application/rss+xml": "/writing/rss.xml" },
    },
    openGraph: {
      type: "article",
      siteName: SITE_NAME,
      url,
      title: post.title,
      description: post.summary,
      publishedTime: post.date,
      authors: [SITE_NAME],
      tags: post.tags,
    },
    twitter: {
      card: "summary_large_image",
      title: post.title,
      description: post.summary,
    },
  };
}

export default async function PostPage({ params }: Props) {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) notFound();
  const { default: Content } = await import(`@/content/writing/${slug}.mdx`);
  const { newer, older } = neighbours(slug);

  const structuredData = serializeJsonLd(articleJsonLd(post));

  return (
    <WritingShell here={{ href: "/writing", label: "writing" }}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
      <ReadingProgress target="post" />
      <div className={reading.variable}>
        <header className="mx-auto mt-16 max-w-[36.5rem] sm:mt-24">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11.5px] text-zinc-400">
            <time dateTime={post.date}>{formatDate(post.date)}</time>
            <span aria-hidden="true">·</span>
            <span>{post.readingTime} min read</span>
            {post.draft ? <span className="rounded-full bg-zinc-100 px-1.5 text-zinc-500">draft</span> : null}
          </p>
          <h1 className="mt-3 text-balance font-title text-[34px] font-normal leading-[1.08] tracking-[-0.02em] text-zinc-900 sm:text-[42px]">
            {post.title}
          </h1>
          <p className="mt-4 text-pretty font-[family-name:var(--font-reading)] text-[18px] italic leading-[1.5] text-zinc-500 sm:text-[19.5px]">
            {post.summary}
          </p>
          <ul className="mt-5 flex flex-wrap gap-1.5" aria-label="Tags">
            {post.tags.map((t) => (
              <li key={t} className="rounded-full px-2 py-0.5 font-mono text-[11px] text-zinc-500 shadow-[inset_0_0_0_1px_#ececee]">
                {t}
              </li>
            ))}
          </ul>
        </header>

        <article id="post" className={`${s.article} mx-auto mt-12 max-w-[36.5rem] sm:mt-14`}>
          <Content />
        </article>
      </div>

      <PostNav newer={newer} older={older} />
    </WritingShell>
  );
}

function PostNav({ newer, older }: { newer?: Post; older?: Post }) {
  const card = (p: Post, dir: "newer" | "older") => (
    <Link
      href={`/writing/${p.slug}`}
      className={`group flex flex-col gap-1 rounded-xl p-4 shadow-[0_0_0_1px_rgba(0,0,0,0.06)] transition-[box-shadow,background-color] duration-200 hover:bg-zinc-50/60 hover:shadow-[0_0_0_1px_rgba(0,0,0,0.1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900 ${dir === "newer" ? "sm:items-end sm:text-right" : ""}`}
    >
      <span className="font-mono text-[11px] text-zinc-400">{dir === "older" ? "← older" : "newer →"}</span>
      <span className="text-[14.5px] font-medium leading-snug tracking-tight text-zinc-900">{p.title}</span>
    </Link>
  );
  return (
    <nav aria-label="More writing" className="mx-auto mt-24 max-w-[36.5rem] border-t border-zinc-100 pt-8">
      {newer || older ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {older ? card(older, "older") : <span className="hidden sm:block" />}
          {newer ? card(newer, "newer") : null}
        </div>
      ) : null}
      <Link
        href="/writing"
        className="mt-6 inline-flex items-center gap-1.5 rounded-sm text-[13px] text-zinc-500 transition-colors duration-200 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
      >
        <span aria-hidden="true">←</span> all writing
      </Link>
    </nav>
  );
}
