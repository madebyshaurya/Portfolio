<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Running it locally (the Mac has frozen before)

- Start the dev server only with `npm run dev`. It runs `scripts/guard.mjs`, which keeps Next at low priority and stops the whole process tree past 40 processes, 6 GB, or 6 busy cores for a minute. `npm run build:local` does the same for a build. Never run a bare `next dev`.
- One dev server per folder; the guard refuses a second. Stop it before `npm install`.
- `next.config.ts` pins the Turbopack root to this folder. Keep it: a stray `~/package-lock.json` once made Next treat the home folder as the project and respawn ~2,000 workers.
- A healthy idle dev server is 4–5 processes and ~300 MB.
