# Writing

Each post is one `.mdx` file in this folder. Its file name is its URL:
`zappad.mdx` would be `/writing/zappad`.

There are no posts yet. While `FILES` in `index.ts` is empty, `/writing` is a
404 and the homepage and footer leave Writing out. `_template.mdx` keeps the
look: it uses every piece below.

## Adding a post

1. Copy `_template.mdx` to `my-new-post.mdx`.
2. Change the `metadata` at the top: `title`, `date` (`yyyy-mm-dd`), a one-line
   `summary`, `tags`, and `draft`. While `draft` is `true` the post shows up in
   `npm run dev`, but production leaves it out of every list, the feed, and the
   routes.
3. List it in `index.ts`: one import, and one line in `FILES`.
4. Write. Reading time is counted for you.

## What you can use in a post

Plain markdown works: headings (`##` and `###`), links, lists, `code`, fenced
code blocks (add `title="file.ts"` after the language to name the block), and
quotes. On top of that:

- `<Sidenote>…</Sidenote>`: put it straight after the word it's about. It sits in
  the margin on a wide screen and opens under the line on a phone.
- `<Figure src={img} alt="…" caption="…" />`: import the image at the top of the
  post (`import shot from "./my-post/shot.jpg"`). Add `wide` to let it run past
  the text, or `narrow` for tall images.
- `<Callout label="note">…</Callout>`, `<PullQuote cite="…">…</PullQuote>` (one a
  post at most), `<Kbd>⌘ K</Kbd>`, `<Sc>yc</Sc>` for small capitals, and
  `<Specs><Spec k="mcu">…</Spec></Specs>` for a spec sheet.
- `<Embed caption="…">…</Embed>` around any live component from the site, like
  `<Pinball />` or `<ZapPad />`.
- The demo kit in `src/components/writing/demos/kit.tsx` (a framed stage,
  sliders, switches, a replay button, a loop that sleeps offscreen) for
  making small interactive demos.

HTML comments don't work in MDX. Use `{/* like this */}`.
