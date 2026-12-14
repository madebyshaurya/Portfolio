import type { MetadataRoute } from "next";
import { posts } from "@/content/writing";
import { SITE_URL } from "@/lib/seo";

/** canonical indexable pages, updated automatically when posts are published */
export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const entries: MetadataRoute.Sitemap = [
    {
      url: SITE_URL,
      lastModified: now,
      changeFrequency: "weekly",
      priority: 1,
    },
  ];

  if (!posts.length) return entries;

  return [
    ...entries,
    {
      url: `${SITE_URL}/writing`,
      lastModified: new Date(posts[0].date),
      changeFrequency: "weekly",
      priority: 0.8,
    },
    ...posts.map((p) => ({
      url: `${SITE_URL}/writing/${p.slug}`,
      lastModified: new Date(p.date),
      changeFrequency: "monthly" as const,
      priority: 0.7,
    })),
  ];
}
