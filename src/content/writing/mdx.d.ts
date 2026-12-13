// The named exports every post has: its metadata, written in the file, and
// its reading time, added by remark-posts.mjs. A script, not a module,
// so it adds to the `*.mdx` declaration from @types/mdx.
declare module "*.mdx" {
  export const metadata: import("./types").PostMeta;
  export const readingTime: number;
}
