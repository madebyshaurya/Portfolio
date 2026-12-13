import path from "node:path";
import createMDX from "@next/mdx";
import type { NextConfig } from "next";

// Pin the project root to this folder. A stray ~/package-lock.json made Next
// pick the home folder as the root: Turbopack then watched all of ~, couldn't
// resolve tailwindcss, and respawned PostCSS workers until the Mac froze.
// npm scripts always run from this folder, so cwd is the project root.
const projectRoot = path.resolve();

const nextConfig: NextConfig = {
  turbopack: { root: projectRoot },
  // the badge sits over the story on a phone; compile errors still show
  devIndicators: false,
  outputFileTracingRoot: projectRoot,
  pageExtensions: ["js", "jsx", "mdx", "ts", "tsx"],
  // the site is one page now: the old project pages, the bookshelf and the
  // homepage's old trial versions (/v/light, /v/pixel) all go home
  redirects: () => [
    { source: "/work", destination: "/", permanent: false },
    { source: "/work/:path*", destination: "/", permanent: false },
    { source: "/books", destination: "/", permanent: false },
    { source: "/v", destination: "/", permanent: false },
    { source: "/v/:path*", destination: "/", permanent: false },
  ],
  images: {
    qualities: [50, 75],
    remotePatterns: [
      { hostname: "api.microlink.io" },
      { hostname: "images.unsplash.com" },
      { hostname: "plus.unsplash.com" },
      { hostname: "images.cnippet.dev" },
      { hostname: "github.com" },
      { hostname: "avatars.githubusercontent.com" },
    ],
  },
};

// Writing: posts are MDX files in src/content/writing. Their one remark
// plugin goes by path (Turbopack can only pass strings to the loader); it adds
// each post's reading time and passes code-fence titles through.
const withMDX = createMDX({
  options: {
    remarkPlugins: [path.resolve("src/content/writing/remark-posts.mjs")],
  },
});

export default withMDX(nextConfig);
