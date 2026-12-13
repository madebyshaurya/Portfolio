import type { MetadataRoute } from "next";
import { posts } from "@/content/writing";

const SITE = "https://www.shauryag.com";

/** the homepage, and the writing once there is some */
export default function sitemap(): MetadataRoute.Sitemap {
  if (!posts.length) return [{ url: SITE }];
  return [{ url: SITE }, { url: `${SITE}/writing` }, ...posts.map((p) => ({ url: `${SITE}/writing/${p.slug}`, lastModified: p.date }))];
}
