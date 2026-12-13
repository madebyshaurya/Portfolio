"use client";

import { useEffect, useId, useRef, useState } from "react";
import { PencilStrokes, freshSeed, questionMark, type Stroke } from "@/components/pencil";

/** the whole note */
const NOTE = "all the simulations on this website are code.";

/**
 * A pencilled "?" in the bottom-right corner of a picture: the light at the
 * top, the Golden Gate at the end. It lives on the picture, so it's on screen
 * exactly while the picture is and never sits on the story. It pencils itself
 * in the first time it comes into view and, pressed, opens one line on how
 * the page is made. Over a dark developed scene (the bridge once its photo
 * has developed out of the sketch, or the leaf light at night), the graphite
 * turns to chalk so it reads on the scene.
 *
 * Laid inside a positioned box the size of the picture.
 */
export function Colophon({ picture }: { picture: "light" | "bridge" }) {
  const [open, setOpen] = useState(false);
  const [strokes, setStrokes] = useState<Stroke[] | null>(null);
  const [draw, setDraw] = useState(false);
  const [chalk, setChalk] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  // the hand is made up the first time the "?" is fully in view (a random hand can't be rendered on
  // the server and match), and drawn a moment later: longer while the page is still arriving, so it
  // doesn't land in the middle of everything else; the note closes once its picture has gone
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let timer = 0;
    const first = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting) return;
        first.disconnect();
        setStrokes((s) => s ?? makeHand());
        timer = window.setTimeout(() => setDraw(true), performance.now() < 3000 ? 900 : 350);
      },
      { threshold: 1 },
    );
    const gone = new IntersectionObserver(([e]) => {
      if (e && !e.isIntersecting) setOpen(false);
    });
    first.observe(el);
    gone.observe(el);
    return () => {
      clearTimeout(timer);
      first.disconnect();
      gone.disconnect();
    };
  }, []);

  // chalk once a dark developed scene sits under it:
  // - bridge: graphite on the white pencil-sketch paper, chalk once developing/developed
  // - light: graphite by day (and while sketching on paper), chalk at night once developed
  useEffect(() => {
    const host = root.current?.parentElement;
    if (!host) return;
    const update = () => {
      const phaseEl = host.querySelector("[data-phase]");
      const developed =
        phaseEl !== null &&
        (phaseEl.getAttribute("data-phase") === "developing" || phaseEl.getAttribute("data-phase") === "developed");
      if (picture === "bridge") {
        setChalk(developed);
        return;
      }
      const night = host.querySelector('[data-light="night"]') !== null;
      setChalk(night && (phaseEl === null || developed));
    };
    const mo = new MutationObserver(update);
    mo.observe(host, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-phase", "data-light"],
    });
    update();
    return () => mo.disconnect();
  }, [picture]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <div
      ref={root}
      data-colophon={picture}
      onBlur={(e) => {
        if (!root.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      // its own stacking context so nothing inside forces the browser to blend over a moving picture
      className="absolute bottom-2 right-2 isolate z-10 sm:bottom-4 sm:right-4 print:hidden"
    >
      {/* a disclosure: the button, then the note it shows (nothing in the note takes focus) */}
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={open ? id : undefined}
        aria-label="How this page is made"
        data-chalk={chalk || undefined}
        data-open={open || undefined}
        onClick={() => setOpen((o) => !o)}
        onFocus={() => {
          setStrokes((s) => s ?? makeHand());
          setDraw(true);
        }}
        // two rings, dark inside light, so focus shows on paper, on the light and on a night sky alike
        className={`grid size-11 cursor-pointer place-items-center rounded-full transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-safe:active:scale-[0.95] focus-visible:shadow-[0_0_0_4px_rgb(255_255_255/0.88)] focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-zinc-900 ${
          open ? "" : "motion-safe:hover:scale-[1.06]"
        }`}
      >
        <Glyph strokes={strokes} draw={draw} chalk={chalk} open={open} />
      </button>
      <div
        id={id}
        role="note"
        inert={!open}
        className={`absolute bottom-full right-0 mb-2 w-max max-w-[min(20rem,calc(100vw-2.5rem))] origin-bottom-right rounded-lg bg-white/95 px-3 py-2 text-[13px] leading-5 text-zinc-700 shadow-[0_0_0_1px_rgb(24_24_27/0.08),0_10px_28px_-10px_rgb(24_24_27/0.24)] transition-[opacity,transform,filter] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
          open
            ? "translate-y-0 scale-100 opacity-100 blur-0 backdrop-blur-md"
            : "pointer-events-none translate-y-1 scale-[0.94] opacity-0 blur-[2px]"
        }`}
      >
        {NOTE}
      </div>
    </div>
  );
}

const GLYPH = 32;
/** the box the "?" is drawn in, fixed so every visit's hand sits in the same place */
const GLYPH_BOX = { x: -6, y: -6, w: GLYPH * 0.72 + 12, h: GLYPH + 12 };

function makeHand(): Stroke[] {
  return questionMark({ height: GLYPH, seed: freshSeed() });
}

const PLAIN_LEAD = { mixBlendMode: "normal" as const };
const CUSHION_BLUR = { overflow: "visible" as const, filter: "blur(2.2px)" };

/**
 * The "?" itself, the hook in one stroke and then the dot, different on every
 * visit. A picture can be sunlit in one inch and deep shade in the next, so a
 * quiet blurred silhouette sits behind the lead (invisible on a matching
 * ground, gently lifting the stroke on dark leaf shade or bright water). It
 * stays separate from PencilStrokes so the animated SVG masks never sit under
 * a CSS filter (which can stall mask repaints in Chromium).
 */
function Glyph({ strokes, draw, chalk, open }: { strokes: Stroke[] | null; draw: boolean; chalk: boolean; open: boolean }) {
  const [done, setDone] = useState(false);
  const layer = (on: boolean) =>
    `pointer-events-none absolute inset-0 size-full transition-opacity duration-[1400ms] ease-in-out ${on ? "opacity-100" : "opacity-0"}`;
  return (
    <span
      aria-hidden
      className={`relative block h-[44px] w-[35px] transition-transform duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
        open ? "motion-safe:-rotate-6 motion-safe:scale-[1.06]" : ""
      }`}
    >
      {strokes && (
        <>
          <span className={`pointer-events-none absolute inset-0 size-full transition-opacity duration-500 ease-out ${done ? "opacity-100" : "opacity-0"}`}>
            <svg
              aria-hidden
              focusable="false"
              viewBox={`${GLYPH_BOX.x} ${GLYPH_BOX.y} ${GLYPH_BOX.w} ${GLYPH_BOX.h}`}
              className="size-full"
              style={CUSHION_BLUR}
            >
              <g fill="#f6f4ef" className={`transition-opacity duration-[1400ms] ease-in-out ${chalk ? "opacity-0" : "opacity-60"}`}>
                {strokes.map((s, i) => (
                  <path key={i} d={s.d} />
                ))}
              </g>
              <g fill="#18181b" className={`transition-opacity duration-[1400ms] ease-in-out ${chalk ? "opacity-55" : "opacity-0"}`}>
                {strokes.map((s, i) => (
                  <path key={i} d={s.d} />
                ))}
              </g>
            </svg>
          </span>
          <PencilStrokes
            strokes={strokes}
            viewBox={GLYPH_BOX}
            preset="handwriting"
            draw={draw}
            onDone={() => setDone(true)}
            ink="#2d2b29"
            multiplyStrokes={false}
            className={layer(!chalk)}
            style={PLAIN_LEAD}
          />
          <PencilStrokes
            strokes={strokes}
            viewBox={GLYPH_BOX}
            preset="handwriting"
            draw={draw}
            ink="#f4f4f5"
            multiplyStrokes={false}
            className={layer(chalk)}
            style={PLAIN_LEAD}
          />
        </>
      )}
    </span>
  );
}
