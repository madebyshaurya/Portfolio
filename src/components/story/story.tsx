import { Fragment } from "react";
import { ageToday } from "@/lib/age";
import { age, marks, signature, story, storyLinks, type Link } from "./content";
import { pencilHand } from "./fonts";
import { PencilLayer, type MarkSpec } from "./pencil-layer";
import { segment, smarten, type Piece, type Run } from "./segments";
import { Signature } from "./signature";

// cut once, when the module loads: the text only changes with a deploy (his age, which
// doesn't wait for one, is filled in as it renders)
const storyRuns = segment(story, storyLinks, marks, age);
const specs: MarkSpec[] = marks.map((m) => ({
  kind: m.kind,
  text: smarten(m.text),
  note: m.kind === "arrow-note" ? smarten(m.note) : undefined,
}));

/** described once, for every link that opens elsewhere, so copied text doesn't pick it up */
const NEW_TAB = "story-new-tab";

/**
 * His story, told the way dris.one tells Dris's: a narrow column of short
 * first-person paragraphs, signed at the end in pencil, like a letter. Every
 * word comes from content.ts. The pencil marks and link lines are drawn over
 * it by the PencilLayer; the text itself is plain, server-rendered HTML.
 */
export function Story({ className = "" }: { className?: string }) {
  return (
    <article aria-label="About me" className={`${pencilHand.variable} ${className}`}>
      <span id={NEW_TAB} hidden>
        opens in a new tab
      </span>
      <PencilLayer marks={specs}>
        <div className="space-y-[1.35em] text-left">
          {storyRuns.map((runs, i) => (
            <p key={i}>
              <Runs runs={runs} links={storyLinks} prefix="s" />
            </p>
          ))}
        </div>
        <Signature name={signature} />
      </PencilLayer>
    </article>
  );
}

function Runs({ runs, links, prefix }: { runs: Run[]; links: Link[]; prefix: string }) {
  return runs.map((r, i) => {
    if (r.kind === "text") return <Bit key={i} piece={r.piece} />;
    if (r.kind === "slot") {
      // the phrase's closing punctuation and the room for its note, never split across lines,
      // then (when the note is set inline) a break, so the note ends its line as an aside;
      // the note itself is drawn (and hidden from screen readers), so it's also here in words
      const mark = marks[r.mark];
      return (
        <span key={i} className="whitespace-nowrap">
          {r.tail.map((p, j) => (
            <Bit key={j} piece={p} />
          ))}
          <span data-slot={r.mark} data-end={i === runs.length - 1 ? "" : undefined} className="pl-slot" />
          <span aria-hidden className="pl-br" />
          {mark?.kind === "arrow-note" && <span className="sr-only select-none"> ({smarten(mark.note)})</span>}
        </span>
      );
    }
    const link = links[r.link];
    const away = link.href.startsWith("http");
    return (
      <a
        key={i}
        href={link.href}
        target={away ? "_blank" : undefined}
        rel={away ? "noopener noreferrer" : undefined}
        aria-describedby={away ? NEW_TAB : undefined}
        data-pl={`${prefix}${r.link}`}
        data-pl-cover={r.covered ? "" : undefined}
        className="pl-link sm:whitespace-nowrap"
      >
        {r.pieces.map((p, j) => (
          <Bit key={j} piece={p} />
        ))}
      </a>
    );
  });
}

function Bit({ piece }: { piece: Piece }) {
  if (piece.age) return <Fragment>{ageToday()}</Fragment>;
  if (!piece.marks.length) return <Fragment>{piece.text}</Fragment>;
  // a loop can't go round a phrase that breaks across two lines, and needs a little room each side
  const loop = piece.marks.some((m) => marks[m]?.kind === "circle");
  return (
    <span data-mark={piece.marks.join(" ")} className={loop ? "pl-loop whitespace-nowrap" : undefined}>
      {piece.text}
    </span>
  );
}
