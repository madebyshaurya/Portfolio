/** What every post exports as `metadata`. */
export type PostMeta = {
  title: string;
  /** yyyy-mm-dd */
  date: string;
  /** one line, for the index, the homepage and the feed */
  summary: string;
  tags: string[];
  /** a draft shows while developing, and stays out of production lists, routes and the feed */
  draft: boolean;
};

export type Post = PostMeta & {
  slug: string;
  /** minutes, counted when the post compiles (remark-posts.mjs) */
  readingTime: number;
};
