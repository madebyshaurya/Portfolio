"use client";

// Hand-written short text where every glyph is unique: individual micro-rotation,
// independent x/y scale, smooth baseline and slant drift along each word,
// spacing jitter, per-glyph pressure/tone, double-pass graphite buildup, and
// page-locked paper tooth. Repeated letters actively diverge so "ll" or "mm"
// never looks stamped from a font. Written glyph-by-glyph with natural pacing
// (narrow strokes quick, wide letters measured, a breath between words).

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { paced } from "./pace";
import { GRAPHITE_INK, PaperFilter } from "./paper";
import { freshSeed, rng, seedOf, type Box, type Pt } from "./stroke";

export type HandwritingGlyph = {
  char: string;
  /** x position relative to the run's left edge, in px */
  x: number;
  /** baseline offset relative to the run's baseline, in px */
  y: number;
  /** measured visual advance width of this character */
  w: number;
  /** rotation in deg (calm, +-3 deg) */
  rot: number;
  /** independent x/y scale (~0.94..1.06) so repeated letters subtly differ in proportion */
  sx: number;
  sy: number;
  /** shear/slant in deg (word-level drift + per-glyph micro slant) */
  skew: number;
  /** primary graphite pressure opacity */
  main: number;
  /** subtle secondary graphite pass opacity + offset for organic stroke weight */
  again: number;
  dx: number;
  dy: number;
  /** start time and writing duration in ms */
  at: number;
  dur: number;
  /** vertical letters write mostly top-down; other letters sweep diagonally down-right */
  axis: "down" | "across";
};

export type HandwritingLayout = {
  text: string;
  size: number;
  width: number;
  glyphs: HandwritingGlyph[];
  /** total writing duration in ms */
  duration: number;
};

export type HandwritingLayoutOptions = {
  size?: number;
  /** CSS font family string for canvas width measurement */
  fontFamily?: string;
  /** integer seed; omit for fresh random per visit */
  seed?: number;
  /** delay offset in ms added to every glyph's `at` (default 0) */
  startAt?: number;
};

const NARROW = new Set(["i", "l", "1", ".", ",", "'", "’", "‘", "!", ":", ";", "|", "j", "t", "f", "r"]);
const WIDE = new Set(["m", "w", "M", "W", "6", "8", "0", "g", "k", "b", "d", "p", "q"]);

let measureCtx: CanvasRenderingContext2D | null | undefined;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  if (typeof document === "undefined") return null;
  measureCtx = document.createElement("canvas").getContext("2d");
  return measureCtx;
}

/** the pencil hand's CSS font family, as declared on the root (layout.tsx) or on `el` */
export function pencilHandFamily(el?: Element | null): string {
  if (typeof document === "undefined") return "";
  return getComputedStyle(el ?? document.documentElement).getPropertyValue("--font-pencil").trim();
}

/** whether the pencil hand's face is loaded at `size` (true when there's nothing to wait for) */
export function pencilHandLoaded(size: number, el?: Element | null): boolean {
  const family = pencilHandFamily(el);
  if (!family || typeof document === "undefined" || !document.fonts) return true;
  try {
    return document.fonts.check(`${size}px ${family}`);
  } catch {
    return true;
  }
}

/**
 * Resolves once the pencil hand can be measured: when its face has loaded,
 * or after `timeout` ms on a slow first visit. Glyphs are spaced from canvas
 * metrics, so laying them out before this would space them with the
 * fallback face's widths.
 */
export function pencilHandReady(size = 24, opts: { timeout?: number; el?: Element | null } = {}): Promise<void> {
  const family = pencilHandFamily(opts.el);
  if (pencilHandLoaded(size, opts.el)) return Promise.resolve();
  return new Promise((resolve) => {
    const t = window.setTimeout(resolve, opts.timeout ?? 2500);
    const done = () => {
      window.clearTimeout(t);
      resolve();
    };
    document.fonts.load(`${size}px ${family}`).then(done, done);
  });
}

function advanceOf(ctx: CanvasRenderingContext2D | null, prev: string, ch: string, size: number): number {
  if (!ctx) {
    if (ch === " ") return size * 0.28;
    if (NARROW.has(ch)) return size * 0.24;
    if (WIDE.has(ch)) return size * 0.48;
    return size * 0.36;
  }
  if (prev && prev !== " " && ch !== " ") {
    // preserve natural kerning pairs where the font has them
    return Math.max(size * 0.14, ctx.measureText(prev + ch).width - ctx.measureText(prev).width);
  }
  return Math.max(size * 0.14, ctx.measureText(ch).width);
}

/**
 * Measures and lays out a short handwritten phrase into individually varied
 * glyphs with natural writing timestamps. Pure aside from offscreen canvas
 * glyph measurement.
 */
export function layoutHandwriting(text: string, opts: HandwritingLayoutOptions = {}): HandwritingLayout {
  const size = opts.size ?? 24;
  const fontFamily = opts.fontFamily ?? "cursive";
  const r = rng(opts.seed ?? freshSeed());
  const ctx = getMeasureCtx();
  if (ctx) ctx.font = `${size}px ${fontFamily}`;

  const glyphs: HandwritingGlyph[] = [];
  // remember the last orientation of each letter so repeated chars actively differ
  const prevChar = new Map<string, { rot: number; sx: number; sy: number; skew: number }>();

  let x = 0;
  let t = opts.startAt ?? 0;
  let prev = "";
  let wordIndex = 0;
  let wordPos = 0;
  // gentle slant and baseline drift that evolve smoothly across each word
  let wordSlant = (r() - 0.55) * 3.0;
  let baseWave = (r() - 0.5) * 0.6;
  const wavePh = r() * Math.PI * 2;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const adv = advanceOf(ctx, prev, ch, size);

    if (ch === " ") {
      x += adv * (0.9 + r() * 0.24);
      // natural breath between words
      t += 80 + r() * 45;
      prev = ch;
      wordIndex++;
      wordPos = 0;
      wordSlant = Math.max(-4, Math.min(3.5, wordSlant + (r() - 0.5) * 2.2));
      baseWave = (r() - 0.5) * 0.7;
      continue;
    }

    const key = ch.toLowerCase();
    const last = prevChar.get(key);

    // pick rotation (+-2.8 deg), independent scale (+-6%), and calm slant; push away from prior identical letter
    let rot = (r() - 0.5) * 5.6;
    let sx = 0.94 + r() * 0.12;
    let sy = 0.94 + r() * 0.12;
    let skew = wordSlant + (r() - 0.5) * 2.6;

    if (last) {
      // ensure repeated letters visibly differ without looking cartoonish
      if (Math.sign(rot) === Math.sign(last.rot) || Math.abs(rot - last.rot) < 1.6) {
        rot = -Math.sign(last.rot || 1) * (1.2 + r() * 1.6);
      }
      if (Math.abs(sx - last.sx) < 0.035) {
        sx = last.sx > 1 ? 0.94 + r() * 0.04 : 1.02 + r() * 0.04;
      }
      if (Math.abs(sy - last.sy) < 0.035) {
        sy = last.sy > 1 ? 0.94 + r() * 0.04 : 1.02 + r() * 0.04;
      }
      if (Math.abs(skew - last.skew) < 1.4) {
        skew = last.skew + (last.skew > 0 ? -1 : 1) * (1.4 + r() * 1.2);
      }
    }
    prevChar.set(key, { rot, sx, sy, skew });

    // smooth hand-line drift + small per-letter baseline settle
    const yDrift = baseWave + Math.sin(i * 0.55 + wavePh + wordIndex * 0.9) * 0.5 + (r() - 0.5) * 1.0;
    // small natural spacing jitter with a hair of breathing room so tilted letters never crowd
    const kerningJit = 0.25 + (r() - 0.5) * 0.65;
    if (i > 0 && prev !== " ") x += kerningJit;

    // pressure arcs gently over a word: firmer landing on first letter, softer drift across
    const wordArc = wordPos === 0 ? 0.06 : Math.max(-0.07, 0.035 - wordPos * 0.014);
    const pressure = Math.max(0.74, Math.min(1, 0.86 + wordArc + (r() - 0.5) * 0.18));
    const again = Math.max(0.14, Math.min(0.42, (pressure - 0.55) * 0.72 + (r() - 0.5) * 0.08));
    const passAng = r() * Math.PI * 2;
    const passDist = 0.16 + r() * 0.28;

    // writing duration matches stroke complexity
    const baseDur = NARROW.has(ch) ? 56 : WIDE.has(ch) ? 112 : 82;
    const dur = Math.round(baseDur * (0.85 + r() * 0.3));

    glyphs.push({
      char: ch,
      x,
      y: yDrift,
      w: adv,
      rot: Math.round(rot * 100) / 100,
      sx: Math.round(sx * 1000) / 1000,
      sy: Math.round(sy * 1000) / 1000,
      skew: Math.round(skew * 100) / 100,
      main: Math.round(pressure * 1000) / 1000,
      again: Math.round(again * 1000) / 1000,
      dx: Math.round(Math.cos(passAng) * passDist * 100) / 100,
      dy: Math.round(Math.sin(passAng) * passDist * 100) / 100,
      at: Math.round(t),
      dur,
      axis: NARROW.has(ch) && ch !== "." && ch !== "," ? "down" : "across",
    });

    x += adv * sx;
    // subtle lift between letters inside a word
    t += dur + 14 + r() * 20;
    prev = ch;
    wordPos++;
  }

  const lastG = glyphs[glyphs.length - 1];
  const duration = lastG ? lastG.at + lastG.dur - (opts.startAt ?? 0) : 0;

  return {
    text,
    size,
    width: Math.max(1, x),
    glyphs,
    duration,
  };
}

// ---------------------------------------------------------------------------
// glyph-by-glyph mask animation helpers (shared by PencilHandwriting & PencilLayer)

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const writeEase = (t: number) => t * t * (3 - 2 * t);
/** px of soft leading edge on a glyph's reveal: about one stroke of the hand, so the graphite appears at the tip */
const GLYPH_FEATHER = 2.2;

/** cached mask rects per svg so animation frames never run querySelector */
type GlyphMaskEls = { solid: SVGRectElement; soft: SVGRectElement; axis: string; span: number; start: number };
const maskCache = new WeakMap<SVGSVGElement, Map<number, GlyphMaskEls>>();
const written = new WeakMap<SVGSVGElement, Map<number, number>>();

function getGlyphMaskEls(svg: SVGSVGElement, index: number): GlyphMaskEls | null {
  let byIdx = maskCache.get(svg);
  if (!byIdx) maskCache.set(svg, (byIdx = new Map()));
  let cached = byIdx.get(index);
  if (cached && cached.solid.isConnected) return cached;
  const solid = svg.querySelector<SVGRectElement>(`rect[data-gw="${index}"]`);
  const soft = svg.querySelector<SVGRectElement>(`rect[data-gf="${index}"]`);
  if (!solid || !soft) return null;
  cached = {
    solid,
    soft,
    axis: solid.dataset.axis ?? "across",
    span: Number(solid.dataset.span) || 20,
    start: Number(solid.dataset.start) || 0,
  };
  byIdx.set(index, cached);
  return cached;
}

/** sets a single glyph's mask progress k in [0, 1] */
export function setGlyphMask(svg: SVGSVGElement, index: number, k: number) {
  const els = getGlyphMaskEls(svg, index);
  if (!els) return;
  let seen = written.get(svg);
  if (!seen) written.set(svg, (seen = new Map()));
  seen.set(index, k);
  const { solid, soft, axis, span, start } = els;
  const front = (span + GLYPH_FEATHER) * clamp01(k);
  const solidLen = Math.max(0, front - GLYPH_FEATHER);
  const featherLen = Math.min(GLYPH_FEATHER, Math.max(0, front));

  if (axis === "down") {
    solid.setAttribute("height", String(solidLen));
    soft.setAttribute("y", String(start + solidLen));
    soft.setAttribute("height", String(featherLen));
  } else {
    solid.setAttribute("width", String(solidLen));
    soft.setAttribute("x", String(start + solidLen));
    soft.setAttribute("width", String(featherLen));
  }
}

export function finishHandwritingMasks(svg: SVGSVGElement, count: number) {
  for (let i = 0; i < count; i++) setGlyphMask(svg, i, 1);
}

export function hideHandwritingMasks(svg: SVGSVGElement, count: number) {
  for (let i = 0; i < count; i++) setGlyphMask(svg, i, 0);
}

/** updates all glyph masks for elapsed time `elapsedMs`; returns true if any glyph is still writing */
export function updateHandwritingFrame(svg: SVGSVGElement, layout: HandwritingLayout, elapsedMs: number): boolean {
  let busy = false;
  for (let i = 0; i < layout.glyphs.length; i++) {
    const g = layout.glyphs[i];
    if (elapsedMs < g.at) {
      busy = true;
      continue;
    }
    const u = clamp01((elapsedMs - g.at) / Math.max(g.dur, 1));
    if (u < 1) busy = true;
    const k = writeEase(u);
    // (hide and finish always write; a frame skips a glyph already where it should be)
    if (written.get(svg)?.get(i) !== k) setGlyphMask(svg, i, k);
  }
  return busy;
}

// ---------------------------------------------------------------------------
// reusable SVG defs + glyph renderer (embedded inside PencilLayer or standalone SVG)

export function HandwritingDefs({
  idPrefix,
  layout,
  x,
  y,
  tilt,
  anchor = "start",
  hidden,
}: {
  idPrefix: string;
  layout: HandwritingLayout;
  x: number;
  y: number;
  tilt: number;
  anchor?: "start" | "end";
  hidden: boolean;
}) {
  const x0 = anchor === "end" ? x - layout.width : x;
  const asc = layout.size * 1.05;
  const desc = layout.size * 0.42;
  const fullH = asc + desc;

  return (
    <>
      <linearGradient id={`${idPrefix}gx`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#fff" />
        <stop offset="1" stopColor="#fff" stopOpacity="0" />
      </linearGradient>
      <linearGradient id={`${idPrefix}gy`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#fff" />
        <stop offset="1" stopColor="#fff" stopOpacity="0" />
      </linearGradient>
      {layout.glyphs.map((g, i) => {
        const gx = x0 + g.x - 4;
        const gw = g.w * g.sx + 9;
        const gy = y + g.y - asc;
        const isDown = g.axis === "down";
        const span = isDown ? fullH : gw;
        const start = isDown ? gy : gx;
        const initSolid = hidden ? 0 : span + GLYPH_FEATHER;
        return (
          <mask key={i} id={`${idPrefix}gm${i}`} maskUnits="userSpaceOnUse" x={gx - 20} y={gy - 20} width={gw + 40} height={fullH + 40}>
            <g transform={`rotate(${tilt} ${x} ${y})`}>
              {isDown ? (
                <>
                  <rect
                    data-gw={i}
                    data-axis="down"
                    data-span={span}
                    data-start={start}
                    x={gx}
                    y={gy}
                    width={gw}
                    height={initSolid}
                    fill="#fff"
                  />
                  <rect
                    data-gf={i}
                    x={gx}
                    y={gy + initSolid}
                    width={gw}
                    height={0}
                    fill={`url(#${idPrefix}gy)`}
                  />
                </>
              ) : (
                <>
                  <rect
                    data-gw={i}
                    data-axis="across"
                    data-span={span}
                    data-start={start}
                    x={gx}
                    y={gy}
                    width={initSolid}
                    height={fullH}
                    fill="#fff"
                  />
                  <rect
                    data-gf={i}
                    x={gx + initSolid}
                    y={gy}
                    width={0}
                    height={fullH}
                    fill={`url(#${idPrefix}gx)`}
                  />
                </>
              )}
            </g>
          </mask>
        );
      })}
    </>
  );
}

export function HandwritingGlyphs({
  idPrefix,
  filterId,
  layout,
  x,
  y,
  tilt,
  anchor = "start",
  ink = GRAPHITE_INK,
}: {
  idPrefix: string;
  filterId: string;
  layout: HandwritingLayout;
  x: number;
  y: number;
  tilt: number;
  anchor?: "start" | "end";
  ink?: string;
}) {
  const x0 = anchor === "end" ? x - layout.width : x;

  return (
    <g filter={`url(#${filterId})`}>
      <g
        transform={`rotate(${tilt} ${x} ${y})`}
        fill={ink}
        style={{ fontFamily: "var(--font-pencil)", fontSize: layout.size }}
      >
        {layout.glyphs.map((g, i) => {
          const gx = x0 + g.x;
          const gy = y + g.y;
          const cx = gx + (g.w * g.sx) / 2;
          const cy = gy - layout.size * 0.28;
          // pivot per-glyph transform around its visual centre so baseline stays calm
          const xf = `translate(${cx.toFixed(2)} ${cy.toFixed(2)}) rotate(${g.rot}) skewX(${g.skew}) scale(${g.sx} ${g.sy}) translate(${(-cx).toFixed(2)} ${(-cy).toFixed(2)})`;
          return (
            <g key={i} mask={`url(#${idPrefix}gm${i})`}>
              <g transform={xf}>
                <text x={gx} y={gy} fillOpacity={g.main}>
                  {g.char}
                </text>
                <text x={gx + g.dx} y={gy + g.dy} fillOpacity={g.again}>
                  {g.char}
                </text>
              </g>
            </g>
          );
        })}
      </g>
    </g>
  );
}

// ---------------------------------------------------------------------------
// standalone <PencilHandwriting> component for external callers

export type PencilHandwritingProps = {
  text: string;
  /** font size in px (default 24) */
  size?: number;
  /** base phrase tilt in degrees (default -1.5) */
  tilt?: number;
  /** deterministic seed; omit for fresh unique variation per visit */
  seed?: number;
  /** animate writing glyph-by-glyph when true (default true) */
  draw?: boolean;
  /** render complete immediately without animating (default false) */
  drawn?: boolean;
  /** delay before starting to write, in ms (default 0) */
  delay?: number;
  /** called once the last glyph finishes writing */
  onDone?: () => void;
  /** fixed paper origin in SVG user space */
  paperOrigin?: Pt;
  className?: string;
  style?: CSSProperties;
};

/**
 * Standalone handwritten graphite text rendered in `--font-pencil` (Nanum Pen
 * Script) with per-glyph uniqueness and glyph-by-glyph writing animation.
 */
export function PencilHandwriting({
  text,
  size = 24,
  tilt = -1.5,
  seed,
  draw = true,
  drawn = false,
  delay = 0,
  onDone,
  paperOrigin = { x: 0, y: 0 },
  className = "",
  style,
}: PencilHandwritingProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [visitSeed] = useState(() => (typeof window === "undefined" ? seedOf(text) : freshSeed()));
  const resolvedSeed = seed ?? visitSeed;
  // 0 until the hand can be measured; bumped again if its face only arrives after the wait timed out
  const [metrics, setMetrics] = useState(0);
  // the writing clock outlives a re-layout, so late metrics re-space the glyphs without starting over
  const elapsedRef = useRef(0);

  useEffect(() => {
    let dead = false;
    let loaded = pencilHandLoaded(size);
    void pencilHandReady(size).then(() => {
      if (!dead) setMetrics((m) => m + 1);
    });
    const onLoad = () => {
      if (dead || loaded || !pencilHandLoaded(size)) return;
      loaded = true;
      setMetrics((m) => m + 1);
    };
    document.fonts?.addEventListener("loadingdone", onLoad);
    return () => {
      dead = true;
      document.fonts?.removeEventListener("loadingdone", onLoad);
    };
  }, [size]);

  const layout = useMemo(() => {
    if (!metrics) return null;
    const family = pencilHandFamily() || "cursive";
    return layoutHandwriting(text, { size, fontFamily: family, seed: resolvedSeed, startAt: delay });
  }, [text, size, resolvedSeed, delay, metrics]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !layout?.glyphs.length) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (drawn || reduce) {
      finishHandwritingMasks(svg, layout.glyphs.length);
      if (draw || drawn) onDoneRef.current?.();
      return;
    }
    if (!draw) {
      elapsedRef.current = 0;
      hideHandwritingMasks(svg, layout.glyphs.length);
      return;
    }

    hideHandwritingMasks(svg, layout.glyphs.length);
    updateHandwritingFrame(svg, layout, elapsedRef.current);
    let lastNow = performance.now();
    return paced(45, (now) => {
      if (!document.hidden) elapsedRef.current += Math.min(64, Math.max(0, now - lastNow));
      lastNow = now;
      if (updateHandwritingFrame(svg, layout, elapsedRef.current)) return true;
      finishHandwritingMasks(svg, layout.glyphs.length);
      onDoneRef.current?.();
      return false;
    });
  }, [layout, draw, drawn]);

  if (!layout) return null;

  const pad = 8;
  const rise = Math.abs(Math.sin((tilt * Math.PI) / 180)) * layout.width;
  const box: Box = {
    x: -pad,
    y: -Math.ceil(size * 1.05 + rise + pad),
    w: Math.ceil(layout.width + pad * 2),
    h: Math.ceil(size * 1.55 + rise * 2 + pad * 2),
  };

  return (
    <svg
      ref={svgRef}
      aria-label={text}
      role="img"
      focusable="false"
      viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
      width={box.w}
      height={box.h}
      className={className}
      style={{ overflow: "visible", mixBlendMode: "multiply", ...style }}
    >
      <defs>
        <PaperFilter id={`${uid}f`} box={box} preset="handwriting" paperOrigin={paperOrigin} />
        <HandwritingDefs idPrefix={uid} layout={layout} x={0} y={0} tilt={tilt} anchor="start" hidden={!drawn} />
      </defs>
      <HandwritingGlyphs idPrefix={uid} filterId={`${uid}f`} layout={layout} x={0} y={0} tilt={tilt} anchor="start" />
    </svg>
  );
}
