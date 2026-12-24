"use client";

// Graphite over the text, as if someone went over a printout with a soft
// 2B-4B pencil. Built directly on the shared primitives in src/components/pencil
// so every mark, link line, margin note, and the Golden Gate sketch share the
// same cotton-paper tooth and hand physics:
//
// - marks: each [data-mark~="i"] stretch gets marks[i] (underline, scribble,
//   circle, or arrow-note), seeded freshly once per visit and kept stable
//   across resizes, drawn once when it scrolls into view;
// - links ([data-pl]): a fine graphite line at rest (kept crisp on 1x screens),
//   and a firmer stroke drawn on hover. Covered links ([data-pl-cover]) have a
//   mark for a resting line: a faint printed one (globals.css) holds its place
//   until the mark is drawn, and on hover the pencil goes over it once more.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  GRAPHITE_INK,
  HandwritingDefs,
  HandwritingGlyphs,
  LEAD_PRESETS,
  MASK_SLACK,
  PaperFilter,
  StrokeLead,
  bboxOfPaths,
  evalTiming,
  finishHandwritingMasks,
  finishStrokeMasks,
  freshSeed,
  hideHandwritingMasks,
  hideStrokeMasks,
  layoutHandwriting,
  padBox,
  paced,
  pencilHandReady,
  unionBox,
  updateHandwritingFrame,
  type Box,
  type HandwritingLayout,
  type PencilPreset,
  type StrokeTiming,
} from "@/components/pencil";
import { arrow, circle, scribble, underline, type InkBox, type Line, type LoopFit, type Pt, type Stroke } from "./pencil-geometry";

export type MarkSpec = { kind: "underline" | "scribble" | "circle" | "arrow-note"; text: string; note?: string };

/** the notes' hand, in px: in a margin, and smaller set inline, where it shares a line */
const NOTE_SIZE = 25;
const INLINE_SIZE = 21;
/** an inline note's arrow, in px: the room it takes before the note */
const SLOT_ARROW = 34;
/** px between the phrase's last mark (a full stop, say) and the arrow's tip, so they keep airy breathing room on desktop and mobile alike */
const SLOT_GAP = 9;
/** an arrow's lead width as a share of its note's size, so it matches the weight of the letters */
const ARROW_WEIGHT = 0.092;
/** resting link line opacity on HiDPI screens */
const REST_OPACITY = 0.76;
/** resting link line opacity on 1x screens (single snapped pixel row) */
const REST_1X_OPACITY = 0.62;
/** a margin note only for a phrase this close (px) to that edge of the column */
const NEAR_EDGE = 64;
/** how much lower (px) the second pass on a covered link sits than other links' hover line, so it lands just under the mark, not on it */
const SECOND_PASS = 4.2;
/** how long (ms) a tapped link keeps its line once the finger lifts: enough to finish drawing it and be seen */
const TAP_HOLD = 700;

type Note = {
  layout: HandwritingLayout;
  x: number;
  y: number;
  tilt: number;
  anchor: "start" | "end";
};

type Ink = {
  key: string;
  kind: "mark" | "link";
  markKind?: MarkSpec["kind"];
  box: Box;
  /** tight interactive hover region for arrow-note annotations (arrow + note only, never overlapping nearby lines) */
  hitBox?: Box;
  /** marks: strokes in drawing order. links: hover stroke */
  strokes: Stroke[];
  steps: StrokeTiming[];
  /** links: resting line */
  rest: Stroke[];
  /** 1x screen: keep resting line crisp on one pixel row */
  crisp: boolean;
  note?: Note;
  /** marks: already drawn (scrolled past before, or reduced motion) */
  drawn: boolean;
};

// ---------------------------------------------------------------------------
// timing

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function sequence(durs: number[], pause: number, start = 0): StrokeTiming[] {
  let at = start;
  return durs.map((dur) => {
    const s = { at, dur };
    at += dur + pause;
    return s;
  });
}

// ---------------------------------------------------------------------------
// measuring

const ratios = new Map<string, number>();
/** where the baseline sits in an inline box of this font, as a fraction of its height */
function baselineRatio(font: string): number {
  let r = ratios.get(font);
  if (r === undefined) {
    const m = document.createElement("canvas").getContext("2d");
    r = 0.8;
    if (m) {
      m.font = font;
      const t = m.measureText("Hxg");
      if (t.fontBoundingBoxAscent && t.fontBoundingBoxDescent) {
        r = t.fontBoundingBoxAscent / (t.fontBoundingBoxAscent + t.fontBoundingBoxDescent);
      }
    }
    ratios.set(font, r);
  }
  return r;
}

/** where the line of text at `top` (relative to the layer) starts and ends, in the paragraph holding `el` */
function lineExtent(el: Element, top: number, o: DOMRect): { x0: number; x1: number } {
  const block = el.closest("p,li") ?? el;
  const range = document.createRange();
  range.selectNodeContents(block);
  let x0 = Infinity;
  let x1 = -Infinity;
  for (const r of range.getClientRects()) {
    if (r.width < 0.5 || Math.abs(r.top - o.top - top) > 4) continue;
    x0 = Math.min(x0, r.left - o.left);
    x1 = Math.max(x1, r.right - o.left);
  }
  return { x0, x1 };
}

/** the line boxes a stretch of text sits on, relative to the layer */
function linesOf(els: Element[], o: DOMRect): Line[] {
  const lines: Line[] = [];
  for (const el of els) {
    const cs = getComputedStyle(el);
    const size = parseFloat(cs.fontSize) || 16;
    const ratio = baselineRatio(`${cs.fontWeight} ${size}px ${cs.fontFamily}`);
    // a focused link is padded to make room for its ring, which its rects include and its text doesn't
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padY = padTop + (parseFloat(cs.paddingBottom) || 0);
    for (const r of el.getClientRects()) {
      if (r.width < 0.5) continue;
      const y = r.top + padTop - o.top;
      const h = r.height - padY;
      const same = lines.find((l) => Math.abs(l.y - y) < 4);
      if (same) {
        const right = Math.max(same.x + same.w, r.right - o.left);
        same.x = Math.min(same.x, r.left - o.left);
        same.w = right - same.x;
      } else {
        lines.push({ x: r.left - o.left, y, w: r.width, h, baseline: y + h * ratio, size });
      }
    }
  }
  return lines.sort((a, b) => a.y - b.y || a.x - b.x);
}

type Glyph = { ch: string; left: number; top: number; ink: InkBox };

let inkCtx: CanvasRenderingContext2D | null | undefined;

/** the text nodes under `el`, in reading order, leaving out words kept for screen readers */
function textNodesOf(el: Element): Text[] {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!(n as Text).parentElement?.closest(".sr-only")) out.push(n as Text);
  }
  return out;
}

/** one character's advance box and its actual ink (from the font's own glyph metrics), relative to the layer */
function glyphAt(node: Text, i: number, o: DOMRect): Glyph | null {
  const range = document.createRange();
  range.setStart(node, i);
  range.setEnd(node, i + 1);
  const rects = range.getClientRects();
  const rect = rects[rects.length - 1];
  const el = node.parentElement;
  if (!rect || !el) return null;
  if (inkCtx === undefined) inkCtx = document.createElement("canvas").getContext("2d");
  const cs = getComputedStyle(el);
  const font = `${cs.fontWeight} ${parseFloat(cs.fontSize) || 16}px ${cs.fontFamily}`;
  const left = rect.left - o.left;
  const top = rect.top - o.top;
  const baseline = top + rect.height * baselineRatio(font);
  const ch = node.data[i];
  let ink: InkBox = { x0: left, x1: rect.right - o.left, y0: top, y1: top + rect.height };
  if (inkCtx && ch.trim()) {
    inkCtx.font = font;
    const m = inkCtx.measureText(ch);
    ink = {
      x0: left - m.actualBoundingBoxLeft,
      x1: left + m.actualBoundingBoxRight,
      y0: baseline - m.actualBoundingBoxAscent,
      y1: baseline + m.actualBoundingBoxDescent,
    };
  }
  return { ch, left, top, ink };
}

/**
 * The nearest glyph with ink before (dir -1) or after (dir 1) a stretch of
 * text on its line, and the first space between them if there is one; null
 * when the line breaks there first.
 */
function neighbour(parts: Element[], dir: 1 | -1, line: Line, o: DOMRect): { glyph: Glyph; gap: Glyph | null } | null {
  const edge = dir === 1 ? parts[parts.length - 1] : parts[0];
  const block = edge.closest("p,li");
  const own = textNodesOf(edge);
  if (!block || !own.length) return null;
  const nodes = textNodesOf(block);
  let ni = nodes.indexOf(own[dir === 1 ? own.length - 1 : 0]);
  if (ni < 0) return null;
  let ci = dir === 1 ? nodes[ni].data.length - 1 : 0;
  let gap: Glyph | null = null;
  for (let seen = 0; seen < 24; seen++) {
    ci += dir;
    while (ci < 0 || ci >= nodes[ni].data.length) {
      ni += dir;
      if (ni < 0 || ni >= nodes.length) return null;
      ci = dir === 1 ? 0 : nodes[ni].data.length - 1;
    }
    const g = glyphAt(nodes[ni], ci, o);
    if (!g) continue;
    if (Math.abs(g.top - line.y) > 4) return null;
    if (!g.ch.trim()) gap ??= g;
    else return { glyph: g, gap };
  }
  return null;
}

/** where a line under a stretch of text has to end: before punctuation right after it, or a few px into the space before the next word */
function stopAfter(parts: Element[], line: Line, o: DOMRect): number {
  const next = neighbour(parts, 1, line, o);
  if (!next) return Infinity;
  if (!next.gap) return next.glyph.ink.x0 - 1.6;
  return Math.min(next.gap.left + 4, next.glyph.ink.x0 - 2.5);
}

/** the ink a loop goes round on one line, and the ink of its neighbours either side */
function loopFit(parts: Element[], line: Line, o: DOMRect): LoopFit {
  const ink: InkBox[] = [];
  for (const el of parts) {
    for (const node of textNodesOf(el)) {
      for (let i = 0; i < node.data.length; i++) {
        if (!node.data[i].trim()) continue;
        const g = glyphAt(node, i, o);
        if (g && Math.abs(g.top - line.y) <= 4) ink.push(g.ink);
      }
    }
  }
  const before = neighbour(parts, -1, line, o);
  const after = neighbour(parts, 1, line, o);
  return { ink, left: before ? before.glyph.ink.x1 : -Infinity, right: after ? after.glyph.ink.x0 : Infinity };
}

/** the marks a covered link carries, as their ink keys */
function coveringMarks(el: Element): string[] {
  const keys = new Set<string>();
  for (const m of el.querySelectorAll("[data-mark]")) {
    for (const i of (m.getAttribute("data-mark") ?? "").split(" ")) if (i) keys.add(`m${i}`);
  }
  return [...keys];
}

/** the pencil is on this mark: any covered link under it lets go of its faint printed line */
function inkOver(root: HTMLElement, key: string) {
  for (const el of root.querySelectorAll("[data-pl-cover]")) {
    if (el.closest("[data-pencil-layer]") === root && coveringMarks(el).includes(key)) el.setAttribute("data-inked", "");
  }
}

// ---------------------------------------------------------------------------
// layout of one layer

function measure(
  root: HTMLElement,
  marks: MarkSpec[],
  drawn: Set<string>,
  seeds: Map<string, number>,
  still: boolean,
  write: boolean,
): Ink[] | null {
  const owned = (el: Element) => el.closest("[data-pencil-layer]") === root;
  const vw = document.documentElement.clientWidth;
  const crisp = window.devicePixelRatio < 1.5;
  const handFamily = getComputedStyle(root).getPropertyValue("--font-pencil").trim() || "cursive";
  const inks: Ink[] = [];

  /** returns a visit-stable random seed for `key` (unique per visit, unchanged on resize) */
  const seedFor = (key: string): number => {
    let s = seeds.get(key);
    if (s === undefined) {
      s = freshSeed();
      seeds.set(key, s);
    }
    return s;
  };

  // first decide where each margin note goes and measure its true per-glyph width
  type Placing = {
    i: number;
    slot: HTMLElement | null;
    mode: "slot" | "right" | "left";
    layout: HandwritingLayout;
    edge: number;
  };
  const placing: Placing[] = [];
  let o = root.getBoundingClientRect();

  marks.forEach((spec, i) => {
    if (spec.kind !== "arrow-note" || !spec.note) return;
    const parts = [...root.querySelectorAll(`[data-mark~="${i}"]`)].filter(owned);
    if (!parts.length) return;
    const slot = [...root.querySelectorAll<HTMLElement>(`[data-slot="${i}"]`)].find(owned) ?? null;
    const lines = linesOf(parts, o);
    if (!lines.length) return;
    const first = lines[0];
    const last = lines[lines.length - 1];
    const noteSeed = seedFor(`m${i}:note`);
    const marginLayout = layoutHandwriting(spec.note, { size: NOTE_SIZE, fontFamily: handFamily, seed: noteSeed });
    const need = marginLayout.width + 44;
    const right = vw - 12 - o.right;
    const left = o.left - 12;
    const toRight = o.width - (last.x + last.w);
    const toLeft = first.x;
    let mode: Placing["mode"];
    if (slot && slot.hasAttribute("data-end")) mode = "slot";
    else if (right >= need && toRight <= NEAR_EDGE && (toRight <= toLeft || left < need)) mode = "right";
    else if (left >= need && toLeft <= NEAR_EDGE) mode = "left";
    else mode = slot ? "slot" : left >= need ? "left" : "right";

    const layout =
      mode === "slot"
        ? layoutHandwriting(spec.note, { size: INLINE_SIZE, fontFamily: handFamily, seed: noteSeed })
        : marginLayout;
    const ext =
      mode === "left"
        ? lineExtent(parts[0], first.y, o)
        : mode === "right"
          ? lineExtent(parts[parts.length - 1], last.y, o)
          : null;
    const edge = ext ? (mode === "left" ? ext.x0 : ext.x1) : 0;
    placing.push({
      i,
      slot,
      mode,
      layout,
      edge: Number.isFinite(edge) ? edge : mode === "left" ? 0 : o.width,
    });
  });

  // make inline room for notes that need a slot
  const rooms = placing
    .filter((p) => p.slot)
    .map((p) => ({
      el: p.slot!,
      w: `${p.mode === "slot" ? Math.ceil(SLOT_GAP + SLOT_ARROW + 5 + p.layout.width + 6) : 0}px`,
      brk: p.mode === "slot" && !p.slot!.hasAttribute("data-end"),
    }));
  if (rooms.some((x) => x.el.style.width !== x.w || x.el.hasAttribute("data-break") !== x.brk)) {
    if (!write) return null;
    for (const x of rooms) {
      x.el.style.width = x.w;
      x.el.toggleAttribute("data-break", x.brk);
    }
    o = root.getBoundingClientRect();
  }

  // marks
  marks.forEach((spec, i) => {
    const parts = [...root.querySelectorAll(`[data-mark~="${i}"]`)].filter(owned);
    if (!parts.length) return;
    const lines = linesOf(parts, o);
    if (!lines.length) return;
    const key = `m${i}`;
    const seed = seedFor(key);
    let strokes: Stroke[] = [];
    let steps: StrokeTiming[] = [];
    let note: Note | undefined;

    if (spec.kind === "underline") {
      const stop = stopAfter(parts, lines[lines.length - 1], o);
      strokes = lines.flatMap((ln, j) =>
        underline(ln, seed + j * 97, "mark", undefined, 1, j === lines.length - 1 ? stop : Infinity),
      );
      steps = sequence(
        strokes.map((s) => clamp(240 + s.length * 1.65, 340, 720)),
        75,
      );
    } else if (spec.kind === "scribble") {
      strokes = lines.flatMap((ln, j) => scribble(ln, seed + j * 97));
      steps = sequence(
        strokes.map((s) => clamp(130 + s.length * 1.1, 175, 470)),
        52,
      );
    } else if (spec.kind === "circle") {
      // each loop is one gesture cut in two so its tail multiplies over its start: the halves share its timing
      let at = 0;
      steps = [];
      for (const [j, ln] of lines.entries()) {
        const loop = circle(ln, seed + j * 97, loopFit(parts, ln, o));
        const total = clamp(220 + loop.reduce((sum, s) => sum + s.length, 0) * 2.2, 400, 860);
        for (const s of loop) {
          const [a, b] = s.span ?? [0, 1];
          steps.push({ at: at + total * a, dur: total * (b - a) });
        }
        strokes.push(...loop);
        at += total + 90;
      }
    } else if (spec.kind === "arrow-note" && spec.note) {
      const p = placing.find((x) => x.i === i);
      if (!p) return;
      const first = lines[0];
      const last = lines[lines.length - 1];
      let from: Pt;
      let to: Pt;
      let c1: Pt;
      let c2: Pt;
      // subtle visit-stable tilt variation per note
      const tiltVar = ((seed & 0xff) / 255 - 0.5) * 1.1;

      if (p.mode === "slot" && p.slot) {
        const s = p.slot.getBoundingClientRect();
        const sx = s.left - o.left + SLOT_GAP;
        const sb = s.bottom - o.top;
        const archVar = (((seed >>> 8) & 0xff) / 255 - 0.5) * 2.2;
        note = {
          layout: p.layout,
          x: sx + SLOT_ARROW + 6,
          y: sb,
          tilt: -1.4 + tiltVar,
          anchor: "start",
        };
        // tail by the note's first letter, tip kept well clear of the full stop, arching gently over the gap
        from = { x: sx + SLOT_ARROW - 1, y: sb - 6.0 };
        to = { x: sx + 3.5, y: sb - 6.8 };
        c1 = { x: from.x - 10, y: from.y - 3.6 - archVar * 0.5 };
        c2 = { x: to.x + 11, y: to.y - 2.8 - archVar * 0.5 };
      } else {
        const onLeft = p.mode === "left";
        const ln = onLeft ? first : last;
        const dir = onLeft ? 1 : -1;
        const tipX = p.edge - dir * 5;
        const nx = onLeft
          ? Math.min(-30, tipX - 26)
          : Math.min(Math.max(o.width + 30, tipX + 26), vw - 12 - o.left - p.layout.width);
        note = {
          layout: p.layout,
          x: nx,
          y: ln.baseline - 1,
          tilt: -1.8 + tiltVar,
          anchor: onLeft ? "end" : "start",
        };
        from = { x: nx + dir * 6, y: ln.baseline - 7 };
        to = { x: tipX, y: ln.baseline - ln.size * 0.3 };
        const span = Math.abs(to.x - from.x);
        c1 = { x: from.x + dir * span * 0.35, y: ln.baseline - 11 };
        c2 = { x: to.x - dir * span * 0.3, y: ln.baseline - 10 };
      }
      strokes = arrow([from, c1, c2, to], seed, p.layout.size * ARROW_WEIGHT);
      // write the note glyph by glyph, pause a beat, sweep the shaft, lift, and draw the head in one go
      const shaftAt = p.layout.duration + 170;
      const shaft = clamp(140 + strokes[0].length * 3, 200, 380);
      const head = clamp(110 + (strokes[1]?.length ?? 0) * 5, 150, 240);
      steps = sequence([shaft, head], 70, shaftAt);
    }

    if (!strokes.length) return;

    const strokeBox = bboxOfPaths(strokes.flatMap((s) => (s.bed ? [s.bed, s.d] : [s.d])));
    let box = strokeBox;
    let hitBox: Box | undefined;
    if (note) {
      const w = note.layout.width;
      const sz = note.layout.size;
      const rise = w * 0.09 + 4;
      const noteLeft = note.anchor === "start" ? note.x : note.x - w;
      const nb: Box = {
        x: noteLeft - 5,
        y: note.y - sz * 1.05 - rise,
        w: w + 12,
        h: sz * 1.55 + rise * 2,
      };
      box = unionBox(box, nb);
      const hx0 = Math.min(strokeBox.x, noteLeft) - 3;
      const hx1 = Math.max(strokeBox.x + strokeBox.w, noteLeft + w) + 3;
      const hy0 = Math.min(strokeBox.y - 2, note.y - sz * 0.72);
      const hy1 = Math.max(strokeBox.y + strokeBox.h + 2, note.y + sz * 0.28);
      hitBox = { x: hx0, y: hy0, w: Math.max(1, hx1 - hx0), h: Math.max(1, hy1 - hy0) };
    }

    inks.push({
      key,
      kind: "mark",
      markKind: spec.kind,
      box: padBox(box, 7),
      hitBox,
      strokes,
      steps,
      rest: [],
      crisp: false,
      note,
      drawn: still || drawn.has(key),
    });
  });

  // links: fine graphite line at rest (a covered one has its mark), firmer stroke drawn on hover
  for (const el of root.querySelectorAll<HTMLElement>("[data-pl]")) {
    if (!owned(el)) continue;
    const covered = el.hasAttribute("data-pl-cover");
    const lines = linesOf([el], o);
    if (!lines.length) continue;
    const key = el.dataset.pl!;
    const seed = seedFor(`link:${key}`);
    const stop = stopAfter([el], lines[lines.length - 1], o);
    const stopOn = (j: number) => (j === lines.length - 1 ? stop : Infinity);
    const strokes = lines.flatMap((ln, j) =>
      underline(
        covered ? { ...ln, baseline: ln.baseline + SECOND_PASS } : ln,
        seed + 31 + j * 53,
        "hover",
        undefined,
        1,
        stopOn(j),
      ),
    );
    const steps = sequence(
      strokes.map((s) => clamp(170 + s.length * 1.0, 220, 460)),
      0,
    );
    const box = padBox(bboxOfPaths(strokes.flatMap((s) => (s.bed ? [s.bed, s.d] : [s.d]))), 7);
    const dpr = window.devicePixelRatio || 1;
    const origin = Math.round((o.top + box.y) * dpr);
    const snap = crisp ? (y: number) => box.y + (Math.floor(origin + (y - box.y) * dpr) + 0.5 - origin) / dpr : undefined;
    const rest =
      covered || el.hasAttribute("data-pl-bare")
        ? []
        : lines.flatMap((ln, j) => underline(ln, seed + j * 53, "rest", snap, 1 / dpr, stopOn(j)));
    inks.push({
      key,
      kind: "link",
      box,
      strokes,
      steps,
      rest,
      crisp,
      drawn: false,
    });
  }

  return inks;
}

/**
 * What a layout looks like, to tell when it has changed. Whether a mark is
 * drawn isn't part of it: that moves nothing, and a phone's address bar
 * resizes the window while marks are still being drawn.
 */
const signature = (inks: Ink[]) =>
  inks
    .map(
      (k) =>
        `${k.key}:${k.box.x},${k.box.y},${k.box.w},${k.box.h}:${k.crisp ? "c" : ""}:${k.note ? k.note.layout.width.toFixed(1) : ""}`,
    )
    .join("|");

// ---------------------------------------------------------------------------
// animation playback

/** reveals an ink's handwritten glyphs (letter by letter) and strokes (curvature-aware) */
function play(svg: SVGSVGElement, ink: Ink, onDone?: () => void): () => void {
  const paths = [...svg.querySelectorAll<SVGPathElement>("mask path[data-step]")];
  const doneFlags = new Uint8Array(paths.length);
  let noteDone = !ink.note;
  let elapsed = 0;
  let lastNow = performance.now();

  return paced(45, (now) => {
    if (!document.hidden) elapsed += Math.min(64, Math.max(0, now - lastNow));
    lastNow = now;

    let busy = false;
    if (ink.note && !noteDone) {
      if (updateHandwritingFrame(svg, ink.note.layout, elapsed)) busy = true;
      else noteDone = true;
    }

    for (let i = 0; i < paths.length; i++) {
      if (doneFlags[i]) continue;
      const el = paths[i];
      const s = ink.steps[i];
      if (!s) continue;
      if (elapsed < s.at) {
        busy = true;
        continue;
      }
      const u = clamp((elapsed - s.at) / Math.max(s.dur, 1), 0, 1);
      const k = evalTiming(ink.strokes[i]?.timing, u);
      if (u < 1) {
        busy = true;
        if (el.getAttribute("stroke-opacity") === "0") el.removeAttribute("stroke-opacity");
        el.setAttribute("stroke-dasharray", `${k} 2`);
      } else {
        doneFlags[i] = 1;
        if (el.getAttribute("stroke-opacity") === "0") el.removeAttribute("stroke-opacity");
        if (el.hasAttribute("stroke-dasharray")) el.removeAttribute("stroke-dasharray");
      }
    }

    if (busy) return true;
    finishStrokeMasks(svg);
    if (ink.note) finishHandwritingMasks(svg, ink.note.layout.glyphs.length);
    onDone?.();
    return false;
  });
}

function finish(svg: SVGSVGElement, ink: Ink) {
  finishStrokeMasks(svg);
  if (ink.note) finishHandwritingMasks(svg, ink.note.layout.glyphs.length);
}

function hide(svg: SVGSVGElement, ink?: Ink) {
  hideStrokeMasks(svg);
  if (ink?.note) hideHandwritingMasks(svg, ink.note.layout.glyphs.length);
}

// ---------------------------------------------------------------------------

const NONE: MarkSpec[] = [];

/** a finger's (or pen's) last tap: what it's on, until its line has had its moment */
type Tap = { on: EventTarget | null; timer: number };

/** whether the pointer is on a link. Touch screens leave :hover on whatever was tapped last, so after a tap only the tap counts */
function pointedAt(host: Element, tap: Tap | null): boolean {
  return tap ? tap.on instanceof Node && host.contains(tap.on) : host.matches(":hover");
}

export function PencilLayer({
  marks = NONE,
  className = "",
  children,
}: {
  /** marks[i] is drawn over the text tagged data-mark~="i" */
  marks?: MarkSpec[];
  className?: string;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [inks, setInks] = useState<Ink[]>([]);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  // shared between effects, never read during render; seeds stay stable across resizes within a visit
  const live = useRef({
    drawn: new Set<string>(),
    seeds: new Map<string, number>(),
    inks: [] as Ink[],
    still: false,
    runs: new Map<string, () => void>(),
    hotMarks: new Set<string>(),
    /** null while the pointer is a mouse */
    tap: null as Tap | null,
  });

  // measure once fonts load, and again whenever layout changes
  useEffect(() => {
    const root = rootRef.current;
    const overlay = overlayRef.current;
    if (!root || !overlay) return;
    const state = live.current;
    state.still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let dead = false;
    let sig = "";
    // the notes are spaced from the hand's own glyph widths, so nothing is laid out before it can be measured
    let handIn = false;

    const apply = (next: Ink[]) => {
      const s = signature(next);
      if (s !== sig) {
        sig = s;
        state.inks = next;
        flushSync(() => setInks(next));
      }
      root.dataset.ready = "";
      overlay.style.visibility = "";
    };
    const run = () => {
      raf = 0;
      if (!dead && handIn) apply(measure(root, marks, state.drawn, state.seeds, state.still, true)!);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(run);
    };

    const ro = new ResizeObserver(() => {
      if (dead || !handIn) return;
      const next = measure(root, marks, state.drawn, state.seeds, state.still, false);
      if (next) apply(next);
      else {
        overlay.style.visibility = "hidden";
        schedule();
      }
    });

    let dpr: MediaQueryList | null = null;
    const onDpr = () => {
      watchDpr();
      schedule();
    };
    const watchDpr = () => {
      dpr?.removeEventListener("change", onDpr);
      dpr = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dpr.addEventListener("change", onDpr);
    };
    watchDpr();

    void Promise.all([pencilHandReady(NOTE_SIZE, { el: root }), pencilHandReady(INLINE_SIZE, { el: root })]).then(() => {
      handIn = true;
      schedule();
    });
    void document.fonts.ready.then(schedule);
    ro.observe(root);
    window.addEventListener("resize", schedule);
    document.fonts.addEventListener("loadingdone", schedule);
    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      dpr?.removeEventListener("change", onDpr);
      window.removeEventListener("resize", schedule);
      document.fonts.removeEventListener("loadingdone", schedule);
    };
  }, [marks]);

  // marks draw once when scrolled into view; links keep their hover state across re-layouts
  useEffect(() => {
    const root = rootRef.current;
    const overlay = overlayRef.current;
    if (!root || !overlay) return;
    const state = live.current;
    const svgOf = (key: string) => overlay.querySelector<SVGSVGElement>(`svg[data-pk="${key}"]`);

    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          io.unobserve(e.target);
          const svg = e.target as SVGSVGElement;
          const key = svg.dataset.pk!;
          const ink = state.inks.find((k) => k.key === key);
          if (!ink || state.drawn.has(key)) continue;
          state.drawn.add(key);
          const t = window.setTimeout(() => {
            inkOver(root, key);
            state.runs.set(key, play(svg, ink));
          }, 180);
          state.runs.set(key, () => clearTimeout(t));
        }
      },
      { rootMargin: "0px 0px -4% 0px", threshold: 0.6 },
    );

    // a new layout mid-drawing shows the ink whole; the drawing has to stop first, or it would cut it back
    const complete = (svg: SVGSVGElement, ink: Ink) => {
      state.runs.get(ink.key)?.();
      state.runs.delete(ink.key);
      finish(svg, ink);
    };

    for (const ink of inks) {
      if (ink.kind !== "mark") continue;
      const svg = svgOf(ink.key);
      if (!svg) continue;
      if (ink.drawn) {
        inkOver(root, ink.key);
        complete(svg, ink);
      } else io.observe(svg);
    }

    for (const el of root.querySelectorAll<HTMLElement>("[data-pl]")) {
      if (el.closest("[data-pencil-layer]") !== root || !shouldShow(el, state.tap)) continue;
      if (el.hasAttribute("data-pl-cover")) {
        for (const key of coveringMarks(el)) {
          applyHot(svgOf(key), true, state.still);
        }
      }
      const svg = svgOf(el.dataset.pl!);
      const ink = inks.find((k) => k.key === el.dataset.pl);
      const g = svg?.querySelector<SVGGElement>(".pl-hot");
      if (svg && ink && g) {
        applyHot(svg, true, state.still);
        g.dataset.on = "1";
        g.style.opacity = "1";
        complete(svg, ink);
      }
    }
    for (const key of state.hotMarks) {
      applyHot(svgOf(key), true, state.still);
    }
    return () => io.disconnect();
  }, [inks]);

  // stop anything still drawing when the layer unmounts
  useEffect(() => {
    const runs = live.current.runs;
    return () => runs.forEach((stop) => stop());
  }, []);

  const toggleMarks = (target: EventTarget | null, related: EventTarget | null, on: boolean) => {
    const root = rootRef.current;
    const overlay = overlayRef.current;
    if (!root || !overlay || !(target instanceof Element)) return;
    const keys = markKeysFromTarget(target, root);
    if (!keys.length) return;
    const nextKeys = related instanceof Element ? new Set(markKeysFromTarget(related, root)) : null;
    const state = live.current;
    for (const key of keys) {
      if (!on && nextKeys?.has(key)) continue;
      if (on) state.hotMarks.add(key);
      else state.hotMarks.delete(key);
      applyHot(overlay.querySelector<SVGSVGElement>(`svg[data-pk="${key}"]`), on, state.still);
    }
  };

  const clearMarks = () => {
    const overlay = overlayRef.current;
    const state = live.current;
    if (!overlay || !state.hotMarks.size) return;
    for (const key of state.hotMarks) {
      applyHot(overlay.querySelector<SVGSVGElement>(`svg[data-pk="${key}"]`), false, state.still);
    }
    state.hotMarks.clear();
  };

  const toggle = (
    target: EventTarget | null,
    related: EventTarget | null,
    why: "enter" | "leave" | "focus" | "blur" | "sync",
  ) => {
    const root = rootRef.current;
    const overlay = overlayRef.current;
    if (!root || !overlay || !(target instanceof Element)) return;
    const el = (target.closest("[data-pl]") ?? target.closest("a,button")?.querySelector("[data-pl]") ?? null) as HTMLElement | null;
    if (!el || el.closest("[data-pencil-layer]") !== root) return;
    const host = el.closest("a,button") ?? el;
    if (related instanceof Node && host.contains(related)) return;
    const pinned = el.hasAttribute("data-pinned");
    const focused = host.matches(":focus-visible");
    const state = live.current;
    const hovered = pointedAt(host, state.tap);
    const on =
      why === "enter"
        ? true
        : why === "leave"
          ? pinned || focused
          : why === "blur"
            ? pinned || hovered
            : pinned || hovered || focused;

    if (el.hasAttribute("data-pl-cover")) {
      for (const key of coveringMarks(el)) {
        applyHot(overlay.querySelector<SVGSVGElement>(`svg[data-pk="${key}"]`), on, state.still);
      }
    }

    const key = el.dataset.pl!;
    const svg = overlay.querySelector<SVGSVGElement>(`svg[data-pk="${key}"]`);
    const ink = state.inks.find((k) => k.key === key);
    const g = svg?.querySelector<SVGGElement>(".pl-hot");
    if (!svg || !ink || !g) return;
    if (on === (g.dataset.on === "1")) return;
    g.dataset.on = on ? "1" : "0";
    applyHot(svg, on, state.still);
    state.runs.get(key)?.();
    if (on) {
      g.style.transition = "none";
      g.style.opacity = "1";
      if (state.still) finish(svg, ink);
      else {
        hide(svg, ink);
        state.runs.set(key, play(svg, ink));
      }
    } else {
      g.style.transition = "opacity 220ms ease";
      g.style.opacity = "0";
      const t = window.setTimeout(() => hide(svg, ink), 240);
      state.runs.set(key, () => clearTimeout(t));
    }
  };

  /** lets go of a tapped link's line, unless the pointer is back on that same link at `next` */
  const endTap = (next: EventTarget | null) => {
    const { tap } = live.current;
    if (!tap?.on) return;
    const { on } = tap;
    clearTimeout(tap.timer);
    tap.on = null;
    toggle(on, next, "leave");
  };

  return (
    <div
      ref={rootRef}
      data-pencil-layer=""
      className={`relative ${className}`}
      onPointerOver={(e) => {
        endTap(e.target);
        live.current.tap = e.pointerType === "mouse" ? null : { on: e.target, timer: 0 };
        toggle(e.target, e.relatedTarget, "enter");
        if (e.pointerType !== "touch") toggleMarks(e.target, e.relatedTarget, true);
      }}
      onPointerOut={(e) => {
        const { tap } = live.current;
        if (e.pointerType === "mouse") toggle(e.target, e.relatedTarget, "leave");
        else if (tap?.on) tap.timer = window.setTimeout(() => endTap(null), TAP_HOLD);
        if (e.pointerType !== "touch") toggleMarks(e.target, e.relatedTarget, false);
      }}
      // the tap turned into a scroll, so there's nothing to answer (this comes just before the pointerout)
      onPointerCancel={() => endTap(null)}
      onPointerLeave={clearMarks}
      onFocus={(e) => toggle(e.target, e.relatedTarget, "focus")}
      onBlur={(e) => toggle(e.target, e.relatedTarget, "blur")}
      onClick={(e) => {
        const t = e.target;
        requestAnimationFrame(() => toggle(t, null, "sync"));
      }}
    >
      {children}
      <div ref={overlayRef} aria-hidden className="pointer-events-none absolute inset-0">
        {inks.map((ink) => (
          <Graphite key={ink.key} ink={ink} id={`${uid}${ink.key}`} />
        ))}
      </div>
    </div>
  );
}

function hotTransform(mk: string | undefined): string {
  switch (mk) {
    case "circle":
      return "scale(1.016)";
    case "arrow-note":
      return "translateY(-0.5px) scale(1.016)";
    case "underline":
    case "scribble":
      return "scaleX(1.01) scaleY(1.08)";
    case "link":
      return "scaleX(1.008) scaleY(1.07)";
    default:
      return "";
  }
}

function applyHot(svg: SVGSVGElement | null, on: boolean, still: boolean) {
  if (!svg) return;
  svg.toggleAttribute("data-hot", on);
  svg.style.transform = on && !still ? hotTransform(svg.dataset.mk) : "";
}

/** resolves non-link mark keys (`m0`, `m1`, ...) under a hovered phrase, slot bridge, or arrow-note hit target */
function markKeysFromTarget(el: Element, root: HTMLElement): string[] {
  if (el.closest("[data-pl-cover]")) return [];
  const hit = el.closest<SVGElement>("[data-mark-hit]");
  if (hit && hit.closest("[data-pencil-layer]") === root && hit.dataset.markHit) {
    return [hit.dataset.markHit];
  }
  const markEl = el.closest<HTMLElement>("[data-mark]");
  if (markEl && markEl.closest("[data-pencil-layer]") === root && !markEl.closest("[data-pl-cover]")) {
    return (markEl.dataset.mark ?? "")
      .split(" ")
      .filter(Boolean)
      .map((i) => `m${i}`);
  }
  const slotEl =
    el.closest<HTMLElement>("[data-slot]") ??
    el.closest("span")?.querySelector<HTMLElement>(":scope > [data-slot]") ??
    null;
  if (slotEl && slotEl.closest("[data-pencil-layer]") === root && slotEl.dataset.slot) {
    return [`m${slotEl.dataset.slot}`];
  }
  return [];
}

function shouldShow(el: HTMLElement, tap: Tap | null): boolean {
  const host = el.closest("a,button") ?? el;
  return el.hasAttribute("data-pinned") || pointedAt(host, tap) || host.matches(":focus-visible");
}

const PAPER_ORIGIN: Pt = { x: 0, y: 0 };

/** One mark or link rendered as a tight SVG over its own patch of shared cotton paper. */
function Graphite({ ink, id }: { ink: Ink; id: string }) {
  const { x, y, w, h } = ink.box;
  const hidden = ink.kind === "link" || !ink.drawn;
  const n = ink.note;
  const preset: PencilPreset = ink.kind === "link" ? "link" : "mark";
  const leadStyle = LEAD_PRESETS[preset];
  const rest1xStyle = LEAD_PRESETS.link1x;
  const mk = ink.kind === "link" ? "link" : (ink.markKind ?? "mark");
  const origin = mk === "arrow-note" ? (n?.anchor === "end" ? "right center" : "left center") : "center center";

  return (
    <svg
      data-pk={ink.key}
      data-mk={mk}
      className="pl-svg"
      style={{ left: x, top: y, width: w, height: h, transformOrigin: origin }}
      viewBox={`${x} ${y} ${w} ${h}`}
      focusable="false"
    >
      <defs>
        <PaperFilter id={`${id}f`} box={ink.box} preset={preset} paperOrigin={PAPER_ORIGIN} />
        {ink.crisp && ink.rest.length > 0 && (
          <PaperFilter id={`${id}r1`} box={ink.box} preset="link1x" paperOrigin={PAPER_ORIGIN} />
        )}
        {n && (
          <>
            <PaperFilter id={`${id}t`} box={ink.box} preset="handwriting" paperOrigin={PAPER_ORIGIN} />
            <HandwritingDefs
              idPrefix={id}
              layout={n.layout}
              x={n.x}
              y={n.y}
              tilt={n.tilt}
              anchor={n.anchor}
              hidden={hidden}
            />
          </>
        )}
        {ink.strokes.map((s, i) => (
          <mask key={i} id={`${id}m${i}`} maskUnits="userSpaceOnUse" x={x} y={y} width={w} height={h}>
            <path
              data-step={i}
              d={s.spine}
              fill="none"
              stroke="#fff"
              strokeWidth={s.width + MASK_SLACK}
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={1}
              strokeDasharray={hidden ? "0 2" : undefined}
              strokeOpacity={hidden ? 0 : undefined}
            />
          </mask>
        ))}
      </defs>

      {ink.hitBox && (
        <rect
          data-mark-hit={ink.key}
          x={ink.hitBox.x}
          y={ink.hitBox.y}
          width={ink.hitBox.w}
          height={ink.hitBox.h}
          fill="transparent"
          style={{ pointerEvents: "all", cursor: "default" }}
        />
      )}

      {n && (
        <HandwritingGlyphs
          idPrefix={id}
          filterId={`${id}t`}
          layout={n.layout}
          x={n.x}
          y={n.y}
          tilt={n.tilt}
          anchor={n.anchor}
        />
      )}

      {ink.rest.length > 0 && (
        <g
          filter={`url(#${ink.crisp ? `${id}r1` : `${id}f`})`}
          fill={GRAPHITE_INK}
          opacity={ink.crisp ? REST_1X_OPACITY : REST_OPACITY}
        >
          {ink.rest.map((s, i) => (
            <StrokeLead key={i} stroke={s} style={ink.crisp ? rest1xStyle : leadStyle} />
          ))}
        </g>
      )}

      <g className={ink.kind === "link" ? "pl-hot" : undefined} style={ink.kind === "link" ? { opacity: 0 } : undefined}>
        {ink.strokes.map((s, i) => (
          <g key={i} mask={`url(#${id}m${i})`} style={{ mixBlendMode: "multiply" }}>
            <g filter={`url(#${id}f)`} fill={GRAPHITE_INK}>
              <StrokeLead stroke={s} style={leadStyle} />
            </g>
          </g>
        ))}
      </g>
    </svg>
  );
}
