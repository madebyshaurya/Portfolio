// The pencil sketch of the 3D scene. Every stroke is a real line of the scene,
// projected through the render's own camera (geo.ts cameraFor for the box), so
// the drawing lands on the photograph that develops over it.
//
// The lines come from public/gg/sketch/sketch.json, baked by
// scripts/gg-data/sketch/bake.mjs in ENU metres and already cut to what the
// Battery Spencer eye can see (every framing looks from that one eye, so the
// hidden parts don't depend on the box): the bridge's feature edges (creases
// and silhouettes of its meshes, from bridge.ts), its cables, suspenders,
// truss and deck chords, the light standards, the terrain's silhouettes and
// shoreline, the downtown skyline, its tallest towers and the city's blocks
// from the OSM buildings, the brush clumps of materials/scrub.ts, hachures on
// the shaded slopes and a few current lines on the water. Here they are only
// projected, clipped and paced (the brush is outlined here, nearest first).
//
// Drawn like an architect would, in about 2.5 s: the near tower, the cables
// off its saddles, the far tower, the deck and its truss, the suspenders, the
// headland and its brush, the far hills and the city, the shore and the water,
// then the hachures and a soft graphite wash over the near land.

import { bboxOfStrokes, rng, strokeFromPoints, type GraphiteWash, type Point, type Pt, type Stroke } from "@/components/pencil";
import type { GoldenGateSketchData, SketchLayer, TimedWash } from "../sketch-geometry";
import { BRIDGE_AXIS, cameraFor, projectEnu, TOWERS, type CameraSpec, type Vec3 } from "./geo";

type Line = { d: number; p: number[] };
type Baked = {
  v: 2;
  eye: number[];
  edges: (Line & { w: number })[];
  lines: (Line & { k: string; w: number; o: number })[];
  /** [x0 y0 z0 x1 y1 z1] per light standard */
  lamps: number[];
  ridges: Line[];
  coast: Line[];
  skyline: Line[];
  towers: Line[];
  /** the city's blocks: top outlines and outer walls, nearest first, hidden-line cut at bake */
  boxes: Line[];
  /** [x0 y0 z0 x1 y1 z1 shade%] per hachure */
  hatch: number[];
  /** [x0 y0 z0 x1 y1 z1 rnd%] per current line */
  water: number[];
  /** the brush clumps of materials/scrub.ts per terrain variant: [x y z width height seed visibleFrom] each */
  scrub: { desktop: number[]; phone: number[] };
};

/** terrain.ts pickTerrainVariant, which decides the grid the renderer (and so its brush) stands on */
const terrainVariant = (cssWidth: number, dpr: number) => (cssWidth * Math.min(dpr, 2) < 1100 || cssWidth < 700 ? "phone" : "desktop");

export type SketchBuild = (w: number, h: number, seed: number) => GoldenGateSketchData;

const URL_LINES = "/gg/sketch/sketch.json";
let pending: Promise<SketchBuild> | null = null;

/** fetch the baked lines once; resolves to a builder for any box size */
export function loadSketchLines(): Promise<SketchBuild> {
  pending ??= fetch(URL_LINES)
    .then((r) => {
      if (!r.ok) throw new Error(`sketch lines: ${r.status}`);
      return r.json() as Promise<Baked>;
    })
    .then((b) => {
      if (b.v !== 2) throw new Error("sketch lines: unknown version");
      return (w: number, h: number, seed: number) => {
        const t = performance.now();
        const out = buildSketch(b, w, h, seed);
        if (process.env.NODE_ENV !== "production" && location.search.includes("ggdbg=sketch")) {
          const n = out.layers.reduce((s, l) => s + l.strokes.length, 0);
          console.warn(`gg sketch ${w}x${h}: ${n} strokes, ${(performance.now() - t).toFixed(0)} ms`);
        }
        return out;
      };
    })
    .catch((e: unknown) => {
      pending = null;
      throw e;
    });
  return pending;
}

const FAINT_TOOTH = [0.56, 1.14, 0.32] as const;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** graphite fades with distance, as aerial perspective greys the photograph */
const far = (d: number) => clamp(1.22 - 0.32 * Math.log10(Math.max(d, 50) / 300), 0.45, 1.15);

type Run = { pts: Point[]; len: number };

/** project a flat [x y z ...] polyline (already visible) and clip it to the frame (with a margin) */
function project(flat: number[], cam: CameraSpec, w: number, h: number, maxSeg = 8): Run[] {
  const runs: Run[] = [];
  let cur: Point[] = [];
  let len = 0;
  const M = 16;
  const flush = () => {
    if (cur.length >= 2 && len >= 1.5) runs.push({ pts: cur, len });
    cur = [];
    len = 0;
  };
  const push = (q: Vec3) => {
    const s = projectEnu(cam, q);
    const x = s.u * w;
    const y = s.v * h;
    if (!(s.depth > 1.5 && x > -M && x < w + M && y > -M && y < h + M)) return flush();
    const last = cur[cur.length - 1];
    if (last) {
      const d = Math.hypot(x - last.x, y - last.y);
      if (d < 0.35) return;
      len += d;
    }
    cur.push({ x, y });
  };
  const n = Math.floor(flat.length / 3);
  if (n < 2) return runs;
  let a: Vec3 = [flat[0], flat[1], flat[2]];
  let sa = projectEnu(cam, a);
  for (let i = 1; i < n; i++) {
    const b: Vec3 = [flat[3 * i], flat[3 * i + 1], flat[3 * i + 2]];
    const sb = projectEnu(cam, b);
    // straight in 3D is straight on screen, except across a long, near stretch: subdivide those
    const px = sa.depth > 1.5 && sb.depth > 1.5 ? Math.hypot((sb.u - sa.u) * w, (sb.v - sa.v) * h) : 60;
    const k = clamp(Math.ceil(px / (maxSeg * 6)), 1, 40);
    for (let j = 0; j < k; j++) {
      const t = j / k;
      push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
    a = b;
    sa = sb;
  }
  push(a);
  flush();
  return runs;
}

type Item = { run: Run; width: number; tone: number; smooth: boolean; key: number; jitter?: number };
type Entry = { stroke: Stroke; at: number; dur: number };

function buildSketch(L: Baked, width: number, height: number, seed: number): GoldenGateSketchData {
  const w = Math.max(60, width);
  const h = Math.max(60, height);
  const cam = cameraFor(w, h);
  const r = rng(seed);
  const nextSeed = () => (r() * 0xffffffff) >>> 0;
  // the same graphite weights on a phone (390 px) as on a wide desktop
  const sc = clamp(Math.sqrt((w * h) / (1440 * 576)), 0.72, 1.15);
  const sw = (px: number) => px * sc;
  // the hand varies a little each visit: pressure and how far into the hills it bothers to hatch
  const hand = { press: 0.92 + 0.16 * r(), hatch: 0.85 + 0.3 * r() };

  const make = (items: Item[], a: number, b: number, opts: { pxPerMs?: number; keep?: boolean; maxDur?: number } = {}): Entry[] => {
    const speed = opts.pxPerMs ?? 0.95;
    if (!opts.keep) items.sort((p, q) => p.key - q.key);
    const out: Entry[] = [];
    const n = items.length;
    items.forEach((it, i) => {
      const dur = clamp(60 + it.run.len / speed, 70, opts.maxDur ?? 460);
      const at = a + Math.max(0, b - a - dur) * (n > 1 ? i / (n - 1) : 0) + r() * 18;
      const made = strokeFromPoints(it.run.pts, {
        width: it.width,
        tone: clamp(it.tone * hand.press, 0.05, 1.2),
        jitter: it.jitter ?? (it.smooth ? 0.2 : 0.1),
        taperIn: Math.min(3, it.run.len * 0.25),
        taperOut: Math.min(8, it.run.len * 0.3),
        seed: nextSeed(),
        smooth: it.smooth,
        heavyLand: it.tone > 0.9,
        step: it.run.len > 60 ? 2.5 : 2,
        withGeom: true,
        paths: false,
      });
      for (const stroke of made) out.push({ stroke, at, dur });
    });
    return out;
  };

  // ---- the bridge: feature edges split near / far, then bridge.ts's wires and chords
  const nearTower: Item[] = [];
  const farTower: Item[] = [];
  for (const e of L.edges) {
    for (const run of project(e.p, cam, w, h)) {
      if (run.len < 2.5) continue;
      const k = far(e.d);
      // outlines (silhouettes, w = 1) firm; the creases inside them, the cells and ribs, light
      const outline = e.w > 0.9;
      const item: Item = {
        run,
        width: sw(outline ? 1.45 : 0.4 + 0.5 * e.w) * (0.65 + 0.35 * k),
        tone: (outline ? 1 : 0.16 + 0.42 * e.w) * k,
        smooth: false,
        // outlines first, then the creases inside them, left to right
        key: (1 - e.w) * 1e5 + run.pts[0].x,
      };
      (e.d < 900 ? nearTower : farTower).push(item);
    }
  }
  const cables: Item[] = [];
  const deck: Item[] = [];
  const susp: Item[] = [];
  const suspX: number[] = [];
  for (const l of L.lines) {
    for (const run of project(l.p, cam, w, h)) {
      if (run.len < (l.k === "suspender" ? 4 : 3)) continue;
      const k = far(l.d);
      const item: Item = {
        run,
        width: sw(0.5 + 1.4 * l.w) * (0.7 + 0.3 * k),
        tone: (0.38 + 0.7 * l.w) * k,
        smooth: l.k === "cable",
        key: l.o * 1e4 + run.pts[0].x,
      };
      if (l.k === "cable") cables.push(item);
      else if (l.k === "suspender") {
        // a pencil doesn't draw two suspenders inside the same couple of pixels
        const x0 = run.pts[0].x;
        const x1 = run.pts[run.pts.length - 1].x;
        if (suspX.some((u, j) => j % 2 === 0 && Math.abs(u - x0) < 2.2 * sc && Math.abs(suspX[j + 1] - x1) < 2.2 * sc)) continue;
        suspX.push(x0, x1);
        susp.push(item);
      } else deck.push(item);
    }
  }
  for (let i = 0; i + 5 < L.lamps.length; i += 6) {
    for (const run of project(L.lamps.slice(i, i + 6), cam, w, h)) {
      if (run.len < 4) continue;
      deck.push({ run, width: sw(0.7), tone: 0.55, smooth: false, key: 6e4 + run.pts[0].x });
    }
  }

  // ---- the land
  const near: Item[] = [];
  const farLand: Item[] = [];
  const nearRuns: Point[][] = [];
  for (const l of L.ridges) {
    for (const run of project(l.p, cam, w, h, 10)) {
      // the scrub's own little crests a few metres off read as scribbles: only the long ones
      if (run.len < (l.d < 60 ? 60 : 10)) continue;
      const k = far(l.d);
      const isNear = l.d < 900;
      (isNear ? near : farLand).push({
        run,
        width: sw(isNear ? 1.6 : 0.75 + 0.5 * k),
        tone: isNear ? 0.95 : 0.3 + 0.5 * k,
        smooth: true,
        key: run.pts[0].x,
      });
      if (isNear) nearRuns.push(run.pts);
    }
  }
  const city: Item[] = [];
  for (const l of L.skyline) {
    for (const run of project(l.p, cam, w, h, 10)) {
      if (run.len < 4) continue;
      city.push({ run, width: sw(0.75), tone: 0.6, smooth: false, key: run.pts[0].x });
    }
  }
  for (const l of L.towers) {
    for (const run of project(l.p, cam, w, h)) {
      if (run.len < 3) continue;
      city.push({ run, width: sw(0.6), tone: 0.45, smooth: false, key: run.pts[0].x + 0.5 });
    }
  }
  // the blocks between the skyline and the shore: small, light, a texture more than a survey
  for (const l of L.boxes) {
    for (const run of project(l.p, cam, w, h)) {
      if (run.len < 3.5) continue;
      city.push({ run, width: sw(0.5), tone: 0.2 + 0.25 * far(l.d), smooth: false, key: run.pts[0].x + 0.7, jitter: 0.04 });
    }
  }
  const shore: Item[] = [];
  for (const l of L.coast) {
    for (const run of project(l.p, cam, w, h, 10)) {
      if (run.len < 8) continue;
      shore.push({ run, width: sw(0.75), tone: 0.3 + 0.3 * far(l.d), smooth: true, key: run.pts[0].x });
    }
  }

  // hachures and current lines: one per little patch of paper, so a phone isn't drawn solid
  const grid = (cell: number) => {
    const cols = Math.ceil(w / cell) + 2;
    const used = new Set<number>();
    return (x: number, y: number) => {
      const k = Math.floor(y / cell + 1) * cols + Math.floor(x / cell + 1);
      if (used.has(k)) return false;
      used.add(k);
      return true;
    };
  };
  const hatch: Item[] = [];
  {
    const free = grid(5.2 * sc);
    for (let i = 0; i + 6 < L.hatch.length; i += 7) {
      const shade = L.hatch[i + 6] / 100;
      if (shade * hand.hatch < 0.12) continue;
      for (const run of project(L.hatch.slice(i, i + 6), cam, w, h)) {
        if (run.len < 3) continue;
        const a = run.pts[0];
        if (!free(a.x, a.y)) continue;
        hatch.push({ run, width: sw(0.7), tone: 0.22 + 0.5 * shade, smooth: false, key: a.x + a.y * 0.3, jitter: 0.05 });
      }
    }
  }
  const water: Item[] = [];
  {
    const free = grid(30 * sc);
    for (let i = 0; i + 6 < L.water.length; i += 7) {
      for (const run of project(L.water.slice(i, i + 6), cam, w, h)) {
        if (run.len < 10) continue;
        const a = run.pts[0];
        if (!free(a.x, a.y)) continue;
        water.push({ run, width: sw(0.55), tone: 0.12 + 0.12 * (L.water[i + 6] / 100), smooth: false, key: a.y, jitter: 0.06 });
      }
    }
  }

  // the brush on the brow and the Lime Point ridge, nearest first: each clump's ragged dome as the
  // scrub shader draws it (an ellipse about 30 % up its card, flatter or rounder by its seed), and
  // nothing of a farther clump where a nearer one already stands (a 2 px mask of the drawn domes)
  const brush: Item[] = [];
  {
    const S = L.scrub[terrainVariant(w, typeof window === "undefined" ? 1 : window.devicePixelRatio || 1)];
    const eye = L.eye;
    const order: number[] = [];
    for (let i = 0; i + 6 < S.length; i += 7) order.push(i);
    const dist = (i: number) => Math.hypot(S[i] - eye[0], S[i + 1] - eye[1]);
    order.sort((a, b) => dist(a) - dist(b));
    const C = 2;
    const mw = Math.ceil(w / C) + 1;
    const mh = Math.ceil(h / C) + 1;
    const mask = new Uint8Array(mw * mh);
    const masked = (p: Point) => {
      const i = Math.floor(p.x / C);
      const j = Math.floor(p.y / C);
      return i >= 0 && j >= 0 && i < mw && j < mh && mask[j * mw + i] === 1;
    };
    for (const i of order) {
      const base: Vec3 = [S[i], S[i + 1], S[i + 2]];
      const cw = S[i + 3];
      const ch = S[i + 4];
      const sd = S[i + 5];
      const v0 = S[i + 6];
      const c = projectEnu(cam, [base[0], base[1], base[2] + ch * 0.5]);
      const px = (cw / Math.max(c.depth, 1)) * (h / (2 * Math.tan((cam.vFovDeg * Math.PI) / 360)));
      // the clumps a few metres off are drawn soft and out of focus (scrub.ts): a pencil leaves them out
      if (c.depth < 14 || px < 5 || px > 110 * sc || c.u * w < -px || c.u * w > w + px || c.v * h < -px || c.v * h > h + px) continue;
      const dx = eye[0] - base[0];
      const dy = eye[1] - base[1];
      const dl = Math.hypot(dx, dy) || 1;
      const right: [number, number] = [dy / dl, -dx / dl];
      const k = 1.3 + 0.6 * ((sd * 3.31) % 1);
      const t0 = Math.asin(Math.min(0.99, (0.3 * k) / 0.92));
      const N = clamp(Math.round(px / 5), 9, 22);
      const outline: Point[] = [];
      const vis: boolean[] = [];
      for (let n = 0; n <= N; n++) {
        const t = -t0 + ((Math.PI + 2 * t0) * n) / N;
        const rag = 1 + 0.1 * Math.sin(t * 5 + sd * 40) + 0.06 * Math.sin(t * 11 + sd * 90);
        const u = clamp(0.5 + 0.46 * Math.cos(t) * rag, 0.08, 0.92);
        const v = clamp(0.3 + (0.92 * Math.sin(t) * rag) / k, 0, 0.9);
        const q = projectEnu(cam, [base[0] + right[0] * (u - 0.5) * cw, base[1] + right[1] * (u - 0.5) * cw, base[2] + v * ch]);
        const p = { x: q.u * w, y: q.v * h };
        outline.push(p);
        vis.push(v >= v0 && !masked(p));
      }
      let cur: Point[] = [];
      let len = 0;
      const flush = () => {
        if (cur.length >= 2 && len > 4) {
          const near = c.depth < 60;
          brush.push({ run: { pts: cur, len }, width: sw(near ? 1.15 : 0.85), tone: near ? 0.72 : 0.5, smooth: true, key: c.depth, jitter: 0.3 });
        }
        cur = [];
        len = 0;
      };
      outline.forEach((p, n) => {
        if (!vis[n]) return flush();
        const last = cur[cur.length - 1];
        if (last) len += Math.hypot(p.x - last.x, p.y - last.y);
        cur.push(p);
      });
      flush();
      // this dome hides what stands behind it
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of outline) {
        x0 = Math.min(x0, p.x);
        x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y);
        y1 = Math.max(y1, p.y);
      }
      for (let j = Math.max(0, Math.floor(y0 / C)); j <= Math.min(mh - 1, Math.floor(y1 / C)); j++) {
        const y = (j + 0.5) * C;
        for (let ii = Math.max(0, Math.floor(x0 / C)); ii <= Math.min(mw - 1, Math.floor(x1 / C)); ii++) {
          const x = (ii + 0.5) * C;
          let inside = false;
          for (let a = 0, b = outline.length - 1; a < outline.length; b = a++) {
            const pa = outline[a];
            const pb = outline[b];
            if (pa.y > y !== pb.y > y && x < ((pb.x - pa.x) * (y - pa.y)) / (pb.y - pa.y) + pa.x) inside = !inside;
          }
          if (inside) mask[j * mw + ii] = 1;
        }
      }
    }
  }

  // the towers' reflections: broken horizontal dashes down from each pier, as a hand puts in rippled water
  const ripples: Item[] = [];
  for (const t of [TOWERS.north, TOWERS.south]) {
    const base: Vec3 = [t.enu[0], t.enu[1], 0];
    const c = projectEnu(cam, base);
    if (c.depth < 5) continue;
    const towerPx = (c.v - projectEnu(cam, [base[0], base[1], t.top]).v) * h;
    const ac = BRIDGE_AXIS.across;
    const a = projectEnu(cam, [base[0] - ac[0] * 16, base[1] - ac[1] * 16, 0]);
    const b = projectEnu(cam, [base[0] + ac[0] * 16, base[1] + ac[1] * 16, 0]);
    const half = (Math.abs(a.u - b.u) * w) / 2 + 2;
    const x0 = c.u * w;
    const y0 = c.v * h;
    if (x0 < -half || x0 > w + half || y0 > h || y0 < 0) continue;
    const n = clamp(Math.round(towerPx / 16), 3, 10);
    for (let i = 0; i < n; i++) {
      const y = y0 + 3 + ((i + 0.5) * towerPx * 0.42 * (1 + i * 0.06)) / n;
      if (y > h) break;
      const len = half * (1.15 - (0.55 * i) / n) * (0.65 + 0.6 * r());
      const xc = x0 + (r() - 0.5) * half * 0.5;
      const pts: Point[] = [
        { x: xc - len, y },
        { x: xc + len, y: y + (r() - 0.5) * 0.8 },
      ];
      ripples.push({ run: { pts, len: 2 * len }, width: sw(0.85), tone: 0.4 * (1 - (0.5 * i) / n), smooth: false, key: y });
    }
  }

  // the near land's top edge across the frame (the highest near ridge at each x), in spans of x
  const STEP = 4;
  const nx = Math.ceil(w / STEP) + 1;
  const env = new Float32Array(nx).fill(Infinity);
  for (const pts of nearRuns) {
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1];
      const q = pts[i];
      const ka = Math.max(0, Math.ceil(Math.min(p.x, q.x) / STEP));
      const kb = Math.min(nx - 1, Math.floor(Math.max(p.x, q.x) / STEP));
      for (let k = ka; k <= kb; k++) {
        const y = q.x === p.x ? Math.min(p.y, q.y) : p.y + ((q.y - p.y) * (k * STEP - p.x)) / (q.x - p.x);
        if (y < env[k]) env[k] = y;
      }
    }
  }
  const spans: [number, number][] = [];
  for (let k = 0, s0 = -1; k <= nx; k++) {
    const ok = k < nx && env[k] < h - 2;
    if (ok && s0 < 0) s0 = k;
    if (!ok && s0 >= 0) {
      if ((k - s0) * STEP >= 40) spans.push([s0, k - 1]);
      s0 = -1;
    }
  }
  // close hatching under that edge: the shaded flank of the headland in the foreground
  for (const [ka, kb] of spans) {
    const nH = clamp(Math.round(((kb - ka) * STEP) / (5 * sc)), 0, 140);
    for (let i = 0; i < nH; i++) {
      const k = Math.min(kb, ka + Math.floor(((kb - ka) * (i + r() * 0.7)) / Math.max(1, nH)));
      const x = k * STEP;
      const yTop = env[k] + 3 + r() * 7 * sc;
      if (!(yTop < h - 3)) continue;
      const len = sw(12 + r() * 20);
      const ang = 1.08 + (r() - 0.5) * 0.22;
      const pts: Point[] = [
        { x, y: yTop },
        { x: x - Math.cos(ang) * len, y: yTop + Math.sin(ang) * len },
      ];
      hatch.push({ run: { pts, len }, width: sw(0.85), tone: 0.45 + 0.25 * r(), smooth: false, key: x });
    }
  }

  const layers = [
    // all of it down before the photograph starts developing (sketch.tsx: at 78 % of the total)
    layer("tower", make(nearTower, 0, 680, { pxPerMs: 1.25 })),
    layer("cables", make(cables, 220, 860, { pxPerMs: 2.2 })),
    layer("far-tower", make(farTower, 420, 980, { pxPerMs: 0.9 })),
    layer("deck", make(deck, 560, 1300, { pxPerMs: 1.6 })),
    layer("suspenders", make(susp, 760, 1380, { pxPerMs: 2.4, maxDur: 220 })),
    layer("headland", make(near, 880, 1480, { pxPerMs: 1.6 })),
    layer("brush", make(brush, 980, 1620, { pxPerMs: 1.4, keep: true, maxDur: 240 })),
    layer("horizon", make([...farLand, ...city], 1000, 1760, { pxPerMs: 1.8 }), FAINT_TOOTH),
    layer("water", make([...shore, ...water, ...ripples], 1180, 1860, { pxPerMs: 1.8 }), FAINT_TOOTH),
    layer("hatching", make(hatch, 1250, 1950, { pxPerMs: 0.7, maxDur: 160 })),
  ].filter((l): l is SketchLayer => l !== null);

  // a soft side-of-the-pencil wash over the near land, darkening downhill
  const washes: TimedWash[] = [];
  for (const [ka, kb] of spans) {
    const poly: Pt[] = [];
    for (let k = ka; k <= kb; k++) poly.push({ x: k * STEP, y: env[k] });
    poly.push({ x: kb * STEP, y: h + 4 }, { x: ka * STEP, y: h + 4 });
    let top = Infinity;
    for (let k = ka; k <= kb; k++) top = Math.min(top, env[k]);
    const x = ((ka + kb) / 2) * STEP;
    const wash: GraphiteWash = { poly, angle: -0.42, from: { x, y: top }, to: { x, y: h }, density: 0.15, seed: nextSeed() };
    washes.push({ wash, step: { at: 1450, dur: 650 } });
  }

  const washEnd = washes.reduce((m, x) => Math.max(m, x.step.at + x.step.dur), 0);
  const totalDuration = layers.reduce((max, l) => l.steps.reduce((m, s) => Math.max(m, s.at + s.dur), max), Math.max(2400, washEnd));
  return { width: w, height: h, layers, washes, totalDuration };
}

function layer(id: string, entries: Entry[], tooth?: SketchLayer["tooth"]): SketchLayer | null {
  if (!entries.length) return null;
  const strokes = entries.map((e) => e.stroke);
  return { id, box: bboxOfStrokes(strokes, 8), strokes, steps: entries.map((e) => ({ at: e.at, dur: e.dur })), ...(tooth ? { tooth } : {}) };
}
