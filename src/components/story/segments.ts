// Turns the plain strings in content.ts into runs the page can render: which
// stretches are links, which carry a pencil mark, where the live age goes,
// and where a margin note can make room for itself inline. Pure and shared
// by the server render and the client, so both cut the text the same way.

import type { Link, Mark } from "./content";

/** straight quotes to curly ones, one character for one so every offset holds */
export function smarten(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const opening = i === 0 || /[\s([{—]/.test(s[i - 1]);
    if (c === "'") out += opening ? "‘" : "’";
    else if (c === '"') out += opening ? "“" : "”";
    else out += c;
  }
  return out;
}

/** a stretch of text with the same link, marks, and age-ness throughout */
export type Piece = { text: string; marks: number[]; age: boolean };

export type Run =
  | { kind: "text"; piece: Piece }
  | { kind: "link"; link: number; covered: boolean; pieces: Piece[] }
  /** where an arrow-note's note can sit inline: after the punctuation that ends its phrase, kept on the same line as it */
  | { kind: "slot"; mark: number; tail: Piece[] };

type Range = { block: number; start: number; end: number };

const WARN = process.env.NODE_ENV !== "production";

/** the first place `needle` appears, searching the blocks in order */
function locate(blocks: string[], needle: string, word = false): Range | null {
  for (let b = 0; b < blocks.length; b++) {
    let at = blocks[b].indexOf(needle);
    while (at >= 0 && word && (/\w/.test(blocks[b][at - 1] ?? "") || /\w/.test(blocks[b][at + needle.length] ?? ""))) {
      at = blocks[b].indexOf(needle, at + 1);
    }
    if (at >= 0) return { block: b, start: at, end: at + needle.length };
  }
  return null;
}

/**
 * Cuts each block into runs. Links never overlap (a later one that would is
 * dropped); marks may overlap links and each other. `age` is the number shown
 * live, found as a whole word.
 */
export function segment(raw: string[], links: Link[], marks: Mark[] = [], age?: string): Run[][] {
  const blocks = raw.map(smarten);
  const linkAt: (Range | null)[] = links.map((l) => locate(blocks, smarten(l.text)));
  const markAt: (Range | null)[] = marks.map((m) => locate(blocks, smarten(m.text)));
  const ageAt = age ? locate(blocks, age, true) : null;

  if (WARN) {
    links.forEach((l, i) => !linkAt[i] && console.warn(`[story] link text not found: "${l.text}"`));
    marks.forEach((m, i) => !markAt[i] && console.warn(`[story] mark text not found: "${m.text}"`));
  }

  // drop links that overlap an earlier one
  linkAt.forEach((r, i) => {
    if (!r) return;
    const clash = linkAt.some((o, j) => j < i && o && o.block === r.block && o.start < r.end && r.start < o.end);
    if (clash) linkAt[i] = null;
  });

  return blocks.map((text, b) => {
    // an arrow-note's slot goes after the characters that hug the end of its phrase (closing quote, full stop)
    const slots = marks
      .map((m, i) => ({ m, i, r: markAt[i] }))
      .filter((s): s is { m: Mark; i: number; r: Range } => s.m.kind === "arrow-note" && !!s.r && s.r.block === b)
      .map(({ i, r }) => {
        let at = r.end;
        while (at < text.length && !/\s/.test(text[at])) at++;
        return { mark: i, tailStart: r.end, at };
      });

    const cuts = new Set<number>([0, text.length]);
    const add = (r: Range | null) => r && r.block === b && (cuts.add(r.start), cuts.add(r.end));
    linkAt.forEach(add);
    markAt.forEach(add);
    add(ageAt);
    slots.forEach((s) => (cuts.add(s.tailStart), cuts.add(s.at)));
    const at = [...cuts].sort((x, y) => x - y);

    const inside = (r: Range | null, s: number, e: number) => !!r && r.block === b && r.start <= s && e <= r.end;
    const runs: Run[] = [];
    for (let k = 0; k < at.length - 1; k++) {
      const s = at[k];
      const e = at[k + 1];
      if (s === e) continue;
      const piece: Piece = {
        text: text.slice(s, e),
        marks: markAt.flatMap((r, i) => (inside(r, s, e) ? [i] : [])),
        age: inside(ageAt, s, e),
      };
      const link = linkAt.findIndex((r) => inside(r, s, e));
      const slot = slots.find((x) => x.tailStart <= s && e <= x.at);
      const last = runs[runs.length - 1];

      if (link >= 0) {
        if (last?.kind === "link" && last.link === link) last.pieces.push(piece);
        else {
          // a link that's already underlined or scribbled by hand needs no pencil line of its own
          const covered = marks.some(
            (m, i) => (m.kind === "underline" || m.kind === "scribble") && inside(markAt[i], linkAt[link]!.start, linkAt[link]!.end),
          );
          runs.push({ kind: "link", link, covered, pieces: [piece] });
        }
      } else if (slot) {
        if (last?.kind === "slot" && last.mark === slot.mark) last.tail.push(piece);
        else runs.push({ kind: "slot", mark: slot.mark, tail: [piece] });
      } else {
        runs.push({ kind: "text", piece });
      }

      // a slot with no tail (the phrase ends at a space) still needs to be there
      for (const x of slots) {
        if (x.at === e && x.tailStart === x.at && !runs.some((r) => r.kind === "slot" && r.mark === x.mark)) {
          runs.push({ kind: "slot", mark: x.mark, tail: [] });
        }
      }
    }
    return runs;
  });
}
