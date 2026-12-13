// Botanical graphite shadow study of the exact canopy in canopy.ts, projected
// onto the wall along the exact sun, glass-reflection or street-lamp geometry
// used by scene.ts. Built asynchronously in short slices from the shared cached
// Canopy so the sketch aligns with the live WebGL shadows with zero >50 ms tasks.
//
// Drawn in natural artist's order (~2.1 s total), with physical penumbra contrast
// matching scene.ts TWIG_FS so crisp near wood reads dark while distant blurred
// limbs soften into atmospheric graphite washes:
//   0. limbs:    sculptural primary boughs (solid tapered graphite body + shadow edge)
//   1. branches: tapering secondary/tertiary branches and crisp leaf-bearing twigs
//   2. leaves:   curated foreground maple/linden/locust silhouettes + palmate veins & tone
//   3. clusters: soft curved mid-depth leaf arcs and out-of-focus background bough washes
//   4. hatching: short clustered directional graphite shading inside dense shadow masses

import {
  freshSeed,
  rng,
  strokeFromPoints,
  unionBox,
  type Box,
  type Point,
  type Stroke,
  type StrokeTiming,
} from "@/components/pencil";
import { STRIDE, TILE, xformPoint, type Canopy } from "./canopy";
import { LAMP, lampPos, lightAt, type Light, type Tone, type Vec3 } from "./sky";

/** matches scene.ts wall view framing */
const VIEW = 1.6;
const VIEW_AREA = VIEW * VIEW * 0.625;
const VIEW_MAX = 2.1;

/** calm wind pose matching scene.ts's initial/still frame so handoff has zero jump */
export const SKETCH_POSE_TIME = 4.0;

/** gentler paper tooth for distant washes, clusters and tonal hatching */
const SOFT_TOOTH = [0.58, 1.18, 0.42] as const;

export type DappledSketchStroke = {
  stroke: Stroke;
  step: StrokeTiming;
  /** tight padded bounding box in SVG user space for fast per-stroke reveal masks */
  box: Box;
};

export type DappledSketchLayer = {
  id: string;
  box: Box;
  items: DappledSketchStroke[];
  tooth?: readonly [number, number, number];
};

export type DappledSketchData = {
  width: number;
  height: number;
  layers: DappledSketchLayer[];
  totalDuration: number;
  phase: Light["phase"];
  /** deeper charcoal-graphite at night/twilight so lines read clearly on dim warm paper */
  ink: string;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const fract = (x: number) => x - Math.floor(x);
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm3 = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// ---------------------------------------------------------------------------
// Exact mirror of scene.ts WIND_GLSL so the sketch matches u_time = 4.0

function h11(p: number): number {
  let x = fract(p * 0.1031);
  x *= x + 33.33;
  x *= x + x;
  return fract(x);
}

function vn(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return (h11(i) * (1 - u) + h11(i + 1) * u) * 2 - 1;
}

function fbm3(x: number): number {
  return 0.57 * vn(x) + 0.29 * vn(x * 2.13 + 17.1) + 0.14 * vn(x * 4.37 + 41.3);
}

function windAt(px: number, py: number, pz: number, t0: number): number {
  const t = t0 - px / 3 - py * 0.14 - pz * 0.22;
  const swell = 0.5 + 0.5 * fbm3(t * 0.037 + 3.1);
  const g = Math.max(0, fbm3(t * 0.15 + 7.3) - 0.1);
  return 0.28 + 0.5 * swell + 3.4 * g * g;
}

function rotPivot(
  px: number,
  py: number,
  pz: number,
  pivX: number,
  pivY: number,
  pivZ: number,
  pivW: number,
  tq: number,
  freq: number,
  amp: number,
  t0: number,
): Vec3 {
  if (pivW === 0) return [px, py, pz];
  const w = windAt(pivX, pivY, pivZ, t0);
  const osc = fbm3(t0 * freq + pivW * 173);
  const a = amp * (tq * 0.65 * w * w + osc * w);
  const az = amp * 0.36 * fbm3(t0 * (freq * 0.83) + pivW * 91 + 13.7) * w;
  let dx = px - pivX;
  let dy = py - pivY;
  const dz = pz - pivZ;
  const sa = Math.sin(a);
  const ca = Math.cos(a);
  const nx = ca * dx - sa * dy;
  const ny = sa * dx + ca * dy;
  dx = nx;
  dy = ny;
  const sz = Math.sin(az);
  const cz = Math.cos(az);
  return [pivX + cz * dx - sz * dz, pivY + dy, pivZ + sz * dx + cz * dz];
}

type Piv4 = [number, number, number, number];

function displace(
  p: Vec3,
  p0: Piv4,
  p1: Piv4,
  p2: Piv4,
  p3: Piv4,
  tq0: number,
  tq1: number,
  tq2: number,
  tq3: number,
  t0: number,
): Vec3 {
  let cur = p;
  cur = rotPivot(cur[0], cur[1], cur[2], p3[0], p3[1], p3[2], p3[3], tq3, 1.75, 0.13, t0);
  cur = rotPivot(cur[0], cur[1], cur[2], p2[0], p2[1], p2[2], p2[3], tq2, 1.05, 0.082, t0);
  cur = rotPivot(cur[0], cur[1], cur[2], p1[0], p1[1], p1[2], p1[3], tq1, 0.52, 0.04, t0);
  cur = rotPivot(cur[0], cur[1], cur[2], p0[0], p0[1], p0[2], p0[3], tq0, 0.24, 0.014, t0);
  return cur;
}

// ---------------------------------------------------------------------------
// Precomputed canonical leaf outlines in tile space: cx in [-0.5, 0.5], cy in [0, 1]
// Exact formulas matching canopy.ts maple(), linden(), locust()

type TilePt = { cx: number; cy: number; p: number };

function mapleRadius(th: number, variant: number): number {
  const lobes =
    variant === 0
      ? [
          { a: 0, l: 1.0, w: 0.64 },
          { a: 1.02, l: 0.95, w: 0.62 },
          { a: -1.02, l: 0.95, w: 0.62 },
          { a: 2.08, l: 0.5, w: 0.5 },
          { a: -2.08, l: 0.5, w: 0.5 },
        ]
      : [
          { a: 0.04, l: 0.96, w: 0.62 },
          { a: 1.0, l: 1.0, w: 0.64 },
          { a: -1.06, l: 0.9, w: 0.6 },
          { a: 2.1, l: 0.46, w: 0.5 },
          { a: -2.04, l: 0.54, w: 0.5 },
        ];
  const wrap = (d: number) => {
    const ad = Math.abs(d);
    return ad > Math.PI ? Math.PI * 2 - ad : ad;
  };
  const K = 14;
  let acc = 0;
  for (const lb of lobes) {
    const u = wrap(th - lb.a) / lb.w;
    let v = Math.pow(Math.max(0, 1 - u * u), 0.55) * lb.l;
    v += 0.16 * lb.l * Math.pow(Math.max(0, 1 - u / 0.16), 1.4);
    if (lb.l > 0.8) {
      for (const tu of [0.5, -0.5, 0.78, -0.78]) {
        const d = Math.abs(u - tu);
        v += (Math.abs(tu) > 0.6 ? 0.07 : 0.1) * lb.l * Math.pow(Math.max(0, 1 - d / 0.09), 1.3);
      }
    }
    acc += Math.exp(v * K);
  }
  acc += Math.exp(0.12 * K);
  return (Math.log(acc) / K) * 118;
}

/** smooth, organic 42-point botanical contour for crisp foreground Norway maple leaves */
function buildMapleFull(variant: number): TilePt[] {
  const shift = variant === 1 ? 0.03 : 0;
  const pts: TilePt[] = [
    { cx: 0, cy: 0.0, p: 0.58 },
    { cx: 0.008, cy: 0.19, p: 0.7 },
    { cx: 0, cy: 96 / 256, p: 0.78 },
  ];
  // dense uniform angular sampling + exact lobe peaks so sinuses curve organically and points stay crisp
  const N = 42;
  for (let i = 0; i <= N; i++) {
    const th = clamp(-Math.PI + (i / N) * Math.PI * 2 + shift, -Math.PI, Math.PI);
    const rr = mapleRadius(th, variant);
    const cx = (Math.sin(th) * rr) / 256;
    const cy = (96 + Math.cos(th) * rr) / 256;
    const tipBoost = rr > 102 ? 0.94 : rr > 76 ? 0.82 : 0.62;
    pts.push({ cx, cy, p: tipBoost });
  }
  return pts;
}

/** soft, open, curved partial-crown contour for mid-depth blurred maple leaves (never a geometric star) */
function buildMapleGesture(variant: number): TilePt[] {
  const shift = variant === 1 ? 0.03 : 0;
  const pts: TilePt[] = [];
  // sweep across the three upper lobes only (~60% of perimeter), letting edges trail off softly
  const N = 22;
  const a0 = -1.72;
  const a1 = 1.72;
  for (let i = 0; i <= N; i++) {
    const q = i / N;
    const th = a0 + q * (a1 - a0) + shift;
    const rr = mapleRadius(th, variant);
    const env = Math.sin(Math.PI * q);
    pts.push({
      cx: (Math.sin(th) * rr) / 256,
      cy: (96 + Math.cos(th) * rr) / 256,
      p: 0.44 + 0.44 * env,
    });
  }
  return pts;
}

function buildLindenContour(detailed: boolean): TilePt[] {
  const n = detailed ? 24 : 14;
  const pts: TilePt[] = detailed ? [{ cx: 0, cy: 0, p: 0.6 }, { cx: 0, cy: 92 / 256, p: 0.72 }] : [];
  const a0 = detailed ? -Math.PI : -2.1;
  const a1 = detailed ? Math.PI : 2.1;
  for (let i = 0; i <= n; i++) {
    const th = a0 + (i / n) * (a1 - a0);
    const c = 0.5 * (1 + Math.cos(th));
    let rr = 96 * (0.16 + 0.9 * Math.pow(c, 0.85));
    rr += 96 * 0.2 * Math.pow(Math.max(0, 1 - Math.abs(th) / 0.3), 2.5);
    pts.push({
      cx: (Math.sin(th) * rr) / 256,
      cy: (92 + Math.cos(th) * rr) / 256,
      p: Math.abs(th) < 0.4 ? 0.9 : 0.7,
    });
  }
  return pts;
}

const MAPLE_FULL: [TilePt[], TilePt[]] = [buildMapleFull(0), buildMapleFull(1)];
const MAPLE_GESTURE: [TilePt[], TilePt[]] = [buildMapleGesture(0), buildMapleGesture(1)];
const LINDEN_FULL = buildLindenContour(true);
const LINDEN_GESTURE = buildLindenContour(false);

// Graceful slightly curved palmate veins radiating from blade base into the main 3 lobes
const MAPLE_VEINS: readonly [TilePt, TilePt, TilePt][] = [
  [
    { cx: 0, cy: 96 / 256, p: 0.78 },
    { cx: 0.008, cy: 0.58, p: 0.56 },
    { cx: 0, cy: 0.77, p: 0.24 },
  ],
  [
    { cx: 0, cy: 96 / 256, p: 0.7 },
    { cx: 0.16, cy: 0.48, p: 0.5 },
    { cx: 0.31, cy: 0.57, p: 0.22 },
  ],
  [
    { cx: 0, cy: 96 / 256, p: 0.7 },
    { cx: -0.16, cy: 0.48, p: 0.5 },
    { cx: -0.31, cy: 0.57, p: 0.22 },
  ],
];

// ---------------------------------------------------------------------------
// Main builder

export type BuildDappledSketchOptions = {
  canopy: Canopy;
  tone: Tone;
  /** instant in ms since epoch */
  atMs: number;
  width: number;
  height: number;
  seed?: number;
};

/**
 * Generates an intricate botanical graphite study of the projected canopy for a
 * box of `width x height` CSS pixels at the instant `atMs`, yielding between
 * stages so initial page load stays under the 50 ms long-task budget.
 */
export async function buildDappledSketchAsync(
  opts: BuildDappledSketchOptions,
  isDead?: () => boolean,
): Promise<DappledSketchData | null> {
  const { canopy, tone, atMs, width, height, seed } = opts;
  const w = Math.max(60, Math.round(width));
  const h = Math.max(60, Math.round(height));
  const r = rng(seed ?? freshSeed());
  const nextSeed = () => (r() * 0xffffffff) >>> 0;
  const mobile = w < 640;

  // exact wall projection matching scene.ts
  const viewW = Math.min(VIEW_MAX, Math.sqrt((VIEW_AREA * w) / h));
  const viewH = (viewW * h) / w;
  const ppm = w / viewW;
  const sc = clamp(Math.sqrt((w * h) / (1408 * 558)), 0.74, 1.12);
  const sw = (px: number) => px * sc;

  const light = lightAt(atMs, tone);
  const lamp = lampPos(tone);
  const lampKey = light.key === "lamp";
  const sDir = light.dir;
  const projX = sDir[0] / sDir[2];
  const projY = sDir[1] / sDir[2];
  const lx = lamp[0];
  const ly = lamp[1];
  const D = lamp[2];
  const minD = 0.1 * D;
  const ptW = light.point;

  // exact penumbra Jacobian matching scene.ts deriveLight (lines 1179-1241)
  const lampD = Math.hypot(lx, ly, D) || 1;
  const kVec: Vec3 = lampKey ? [lx / lampD, ly / lampD, D / lampD] : sDir;
  const kz = Math.max(kVec[2], 0.12);
  const refV: Vec3 = Math.abs(kVec[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0];
  const e1 = norm3(cross(refV, kVec));
  const e2 = cross(kVec, e1);
  const penScale = lampKey ? (LAMP.lensR * D) / lampD : Math.tan(light.radius);
  const j1x = ((e1[0] * kVec[2] - kVec[0] * e1[2]) / (kz * kz)) * penScale;
  const j1y = ((e1[1] * kVec[2] - kVec[1] * e1[2]) / (kz * kz)) * penScale;
  const j2x = ((e2[0] * kVec[2] - kVec[0] * e2[2]) / (kz * kz)) * penScale;
  const j2y = ((e2[1] * kVec[2] - kVec[1] * e2[2]) / (kz * kz)) * penScale;
  const shadeSoft = 1 + 1.5 * light.shade;

  const blurPxAt = (z: number): number => {
    const denom = lampKey ? Math.max(D - z, 0.5) : 1;
    const rMin = (z * penScale) / denom / kz;
    const rMaj = rMin / kz;
    return Math.sqrt(rMin * rMaj) * ppm * shadeSoft;
  };

  /** exact 1D analytical twig contrast on the wall (scene.ts TWIG_FS twigOcc at dist = 0) */
  const twigContrast = (radPx: number, z: number, wallNx: number, wallNy: number, fade: number): number => {
    const jPerp = Math.hypot(wallNx * j1x + wallNy * j1y, wallNx * j2x + wallNy * j2y);
    const penPx = ((jPerp * z) / (lampKey ? Math.max(D - z, 0.5) : 1)) * ppm * shadeSoft;
    const b = Math.max(1.2, penPx * 1.35);
    const u = Math.min(1, radPx / b);
    return 0.5 * (3 * u - u * u * u) * fade;
  };

  const pointFade = (z: number): number => {
    if (ptW < 0.01) return 1;
    const f = 1 - smoothstep(D - 2.0, D - 0.85, z);
    return 1 + (f - 1) * ptW;
  };

  const projectPx = (wx: number, wy: number, wz: number): [number, number] => {
    const z = Math.max(wz, 0.06);
    const parX = wx - z * projX;
    const parY = wy - z * projY;
    let qx = parX;
    let qy = parY;
    if (ptW > 0.001) {
      const mag = D / Math.max(D - z, minD);
      const ptX = lx + (wx - lx) * mag;
      const ptY = ly + (wy - ly) * mag;
      qx = parX + (ptX - parX) * ptW;
      qy = parY + (ptY - parY) * ptW;
    }
    return [(qx + viewW * 0.5) * ppm, (viewH * 0.5 - qy) * ppm];
  };

  const isDim = light.phase === "night" || light.phase === "twilight";
  const ink = isDim ? "#252321" : "#393735";
  const toneBoost = isDim ? 1.14 : 1.0;

  const padM = 0.3;
  const rx0 = -viewW * 0.5 - padM;
  const ry0 = -viewH * 0.5 - padM;
  const rx1 = viewW * 0.5 + padM;
  const ry1 = viewH * 0.5 + padM;

  const boxHitsView = (min: Vec3, max: Vec3): boolean => {
    if (ptW < 0.01) {
      const zLo = Math.max(0.06, min[2]);
      const zHi = Math.max(0.06, max[2]);
      const x0 = projX >= 0 ? min[0] - zHi * projX : min[0] - zLo * projX;
      const x1 = projX >= 0 ? max[0] - zLo * projX : max[0] - zHi * projX;
      const y0 = projY >= 0 ? min[1] - zHi * projY : min[1] - zLo * projY;
      const y1 = projY >= 0 ? max[1] - zLo * projY : max[1] - zHi * projY;
      return x1 >= rx0 && x0 <= rx1 && y1 >= ry0 && y0 <= ry1;
    }
    if (ptW > 0.99 && min[2] >= D - 0.85) return false;
    const zLo = Math.max(0.06, min[2]);
    const zHi = ptW > 0.99 ? Math.min(max[2], D - 0.85) : Math.max(0.06, max[2]);
    if (zHi < zLo) return false;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let cx = 0; cx < 2; cx++) {
      const x = cx ? max[0] : min[0];
      for (let cy = 0; cy < 2; cy++) {
        const y = cy ? max[1] : min[1];
        for (let cz = 0; cz < 2; cz++) {
          const z = cz ? zHi : zLo;
          const mag = D / Math.max(D - z, minD);
          const qx = (x - z * projX) * (1 - ptW) + (lx + (x - lx) * mag) * ptW;
          const qy = (y - z * projY) * (1 - ptW) + (ly + (y - ly) * mag) * ptW;
          if (qx < x0) x0 = qx;
          if (qx > x1) x1 = qx;
          if (qy < y0) y0 = qy;
          if (qy > y1) y1 = qy;
        }
      }
    }
    return x1 >= rx0 && x0 <= rx1 && y1 >= ry0 && y0 <= ry1;
  };

  const addStroke = (
    list: DappledSketchStroke[],
    pts: Point[],
    at: number,
    dur: number,
    strokeOpts: {
      width: number;
      tone: number;
      jitter?: number;
      taperIn?: number;
      taperOut?: number;
      smooth?: boolean;
      heavyLand?: boolean;
      step?: number;
      bare?: boolean;
    },
  ) => {
    if (pts.length < 2) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const x = pts[i].x;
      const y = pts[i].y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (maxX < -12 || minX > w + 12 || maxY < -12 || minY > h + 12) return;

    const made = strokeFromPoints(pts, {
      width: strokeOpts.width,
      tone: clamp(strokeOpts.tone * toneBoost, 0.12, 1.35),
      jitter: strokeOpts.jitter ?? 0.2,
      taperIn: strokeOpts.taperIn ?? 5,
      taperOut: strokeOpts.taperOut ?? 8,
      seed: nextSeed(),
      smooth: strokeOpts.smooth ?? true,
      heavyLand: strokeOpts.heavyLand ?? false,
      step: strokeOpts.step ?? 2.6,
      bare: strokeOpts.bare ?? false,
    });
    const pad = Math.ceil(strokeOpts.width * 0.7 + 8 + (strokeOpts.jitter ?? 0.2) * 3);
    const box: Box = {
      x: Math.floor(minX - pad),
      y: Math.floor(minY - pad),
      w: Math.max(2, Math.ceil(maxX - minX + pad * 2)),
      h: Math.max(2, Math.ceil(maxY - minY + pad * 2)),
    };
    for (const stroke of made) {
      list.push({ stroke, step: { at, dur }, box });
    }
  };

  // =========================================================================
  // SLICE 1: Project visible canopy -> branch chains + leaf candidates + shadow grid
  // =========================================================================
  const GW = 84;
  const GH = Math.max(36, Math.round((GW * h) / w));
  const occRaw = new Float32Array(GW * GH);
  const cellW = w / GW;
  const cellH = h / GH;

  const splatDisc = (sx: number, sy: number, radPx: number, val: number) => {
    const gx0 = Math.max(0, Math.floor((sx - radPx) / cellW));
    const gx1 = Math.min(GW - 1, Math.ceil((sx + radPx) / cellW));
    const gy0 = Math.max(0, Math.floor((sy - radPx) / cellH));
    const gy1 = Math.min(GH - 1, Math.ceil((sy + radPx) / cellH));
    const r2 = Math.max(4, radPx * radPx);
    for (let gy = gy0; gy <= gy1; gy++) {
      const dy = (gy + 0.5) * cellH - sy;
      const row = gy * GW;
      for (let gx = gx0; gx <= gx1; gx++) {
        const dx = (gx + 0.5) * cellW - sx;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r2) continue;
        const f = val * (1 - d2 / r2);
        const idx = row + gx;
        occRaw[idx] = 1 - (1 - occRaw[idx]) * (1 - f);
      }
    }
  };

  type ChainNode = { x: number; y: number; r: number; z: number; blur: number; fade: number; contrast: number };
  type BranchChain = {
    order: number;
    nodes: ChainNode[];
    maxR: number;
    avgZ: number;
    avgBlur: number;
    avgContrast: number;
    lenPx: number;
  };

  type LeafCand = {
    cx: number;
    cy: number;
    radPx: number;
    minAxisPx: number;
    z: number;
    blur: number;
    fade: number;
    tile: number;
    curve: number;
    O: Vec3;
    U: Vec3;
    V: Vec3;
    aspectWL: number;
    score: number;
    edgeContrast: number;
    occ: number;
  };

  const chains: BranchChain[] = [];
  const leafCands: LeafCand[] = [];
  const viewPad = 40;
  const twigs = canopy.twigs;
  const leaves = canopy.leaves;

  const xPiv = (
    arr: Float32Array,
    off: number,
    base: Vec3,
    cosY: number,
    sinY: number,
    mirror: number,
    scale: number,
    seedOff: number,
  ): Piv4 => {
    const pw = arr[off + 3];
    if (pw === 0) return [0, 0, 0, 0];
    const p = xformPoint([arr[off], arr[off + 1], arr[off + 2]], base, cosY, sinY, mirror, scale);
    return [p[0], p[1], p[2], pw + seedOff];
  };

  for (let ii = 0; ii < canopy.instances.length; ii++) {
    const inst = canopy.instances[ii];
    let hit = false;
    for (let q = 0; q < inst.quads.length; q++) {
      if (boxHitsView(inst.quads[q].min, inst.quads[q].max)) {
        hit = true;
        break;
      }
    }
    if (!hit) continue;

    const tpl = canopy.templates[inst.template];
    const { base, cosY, sinY, mirror, scale, seedOff, clear } = inst;

    let curChain: BranchChain | null = null;
    let prevKey = -1;
    let prevBx = 0;
    let prevBy = 0;

    const flushChain = () => {
      if (curChain && curChain.nodes.length >= 2 && curChain.lenPx >= 6) {
        let zSum = 0;
        let bSum = 0;
        let cSum = 0;
        for (const nd of curChain.nodes) {
          zSum += nd.z;
          bSum += nd.blur;
          cSum += nd.contrast;
        }
        curChain.avgZ = zSum / curChain.nodes.length;
        curChain.avgBlur = bSum / curChain.nodes.length;
        curChain.avgContrast = cSum / curChain.nodes.length;
        chains.push(curChain);
      }
      curChain = null;
    };

    for (let k = 0; k < tpl.twigCount; k++) {
      const o = (tpl.twigStart + k) * STRIDE;
      const p0w = twigs[o + 15];
      const p1w = twigs[o + 19];
      const p2w = twigs[o + 23];
      const p3w = twigs[o + 27];
      const order = p0w === 0 ? 0 : p1w === 0 ? 1 : p2w === 0 ? 2 : p3w === 0 ? 3 : 4;

      const p0 = xPiv(twigs, o + 12, base, cosY, sinY, mirror, scale, seedOff);
      const p1 = xPiv(twigs, o + 16, base, cosY, sinY, mirror, scale, seedOff);
      const p2 = xPiv(twigs, o + 20, base, cosY, sinY, mirror, scale, seedOff);
      const p3 = xPiv(twigs, o + 24, base, cosY, sinY, mirror, scale, seedOff);
      const tq0 = twigs[o + 28];
      const tq1 = twigs[o + 29];
      const tq2 = twigs[o + 30];
      const tq3 = twigs[o + 31];

      const wA = xformPoint([twigs[o], twigs[o + 1], twigs[o + 2]], base, cosY, sinY, mirror, scale);
      const wB = xformPoint([twigs[o + 4], twigs[o + 5], twigs[o + 6]], base, cosY, sinY, mirror, scale);
      const A = displace(wA, p0, p1, p2, p3, tq0, tq1, tq2, tq3, SKETCH_POSE_TIME);
      const B = displace(wB, p0, p1, p2, p3, tq0, tq1, tq2, tq3, SKETCH_POSE_TIME);
      const zA = Math.max(A[2], 0.06);
      const zB = Math.max(B[2], 0.06);
      const fA = pointFade(zA);
      const fB = pointFade(zB);
      if (Math.max(fA, fB) <= 0.02) {
        flushChain();
        continue;
      }

      const [ax, ay] = projectPx(A[0], A[1], zA);
      const [bx, by] = projectPx(B[0], B[1], zB);
      if (
        Math.max(ax, bx) < -viewPad ||
        Math.min(ax, bx) > w + viewPad ||
        Math.max(ay, by) < -viewPad ||
        Math.min(ay, by) > h + viewPad
      ) {
        flushChain();
        continue;
      }

      const segLen = Math.hypot(bx - ax, by - ay);
      if (segLen < 0.4) continue;
      // wall-space perpendicular normal for exact penumbra contrast
      const wnx = (by - ay) / segLen;
      const wny = (bx - ax) / segLen;

      const magA = ptW > 0.001 ? 1 + (D / Math.max(D - zA, minD) - 1) * ptW : 1;
      const magB = ptW > 0.001 ? 1 + (D / Math.max(D - zB, minD) - 1) * ptW : 1;
      const rA = 0.5 * twigs[o + 3] * scale * magA * ppm;
      const rB = 0.5 * twigs[o + 7] * scale * magB * ppm;
      const bA = blurPxAt(zA);
      const bB = blurPxAt(zB);
      const cA = twigContrast(rA, zA, wnx, wny, fA);
      const cB = twigContrast(rB, zB, wnx, wny, fB);

      if (order <= 2 || rA > 1.8) {
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5;
        const rad = Math.max(rA, rB) + Math.min(26, (bA + bB) * 0.42);
        splatDisc(mx, my, rad, 0.58 * Math.max(cA, cB));
      }

      const key = order * 1e6 + Math.round((p3w || p2w || p1w || p0w) * 1e5);
      if (curChain && prevKey === key && Math.hypot(ax - prevBx, ay - prevBy) < 2.5) {
        curChain.nodes.push({ x: bx, y: by, r: rB, z: zB, blur: bB, fade: fB, contrast: cB });
        if (rB > curChain.maxR) curChain.maxR = rB;
        curChain.lenPx += segLen;
      } else {
        flushChain();
        curChain = {
          order,
          nodes: [
            { x: ax, y: ay, r: rA, z: zA, blur: bA, fade: fA, contrast: cA },
            { x: bx, y: by, r: rB, z: zB, blur: bB, fade: fB, contrast: cB },
          ],
          maxR: Math.max(rA, rB),
          avgZ: 0,
          avgBlur: 0,
          avgContrast: 0,
          lenPx: segLen,
        };
      }
      prevKey = key;
      prevBx = bx;
      prevBy = by;
    }
    flushChain();

    for (let k = 0; k < tpl.leafCount; k++) {
      const o = (tpl.leafStart + k) * STRIDE;
      const lSeed = fract(k * 0.6180339 + seedOff * 0.137);
      const rest = xformPoint([leaves[o], leaves[o + 1], leaves[o + 2]], base, cosY, sinY, mirror, scale);
      if (clear > 0 && rest[2] < clear - 0.5 * fract(lSeed * 7.13)) continue;

      const approxZ = Math.max(rest[2], 0.06);
      const approxFade = pointFade(approxZ);
      if (approxFade <= 0.02) continue;
      const [approxX, approxY] = projectPx(rest[0], rest[1], approxZ);
      if (approxX < -100 || approxX > w + 100 || approxY < -100 || approxY > h + 100) continue;

      const p0 = xPiv(leaves, o + 12, base, cosY, sinY, mirror, scale, seedOff);
      const p1 = xPiv(leaves, o + 16, base, cosY, sinY, mirror, scale, seedOff);
      const p2 = xPiv(leaves, o + 20, base, cosY, sinY, mirror, scale, seedOff);
      const p3 = xPiv(leaves, o + 24, base, cosY, sinY, mirror, scale, seedOff);
      const tq0 = leaves[o + 28];
      const tq1 = leaves[o + 29];
      const tq2 = leaves[o + 30];
      const tq3 = leaves[o + 31];

      const wv = windAt(rest[0], rest[1], rest[2], SKETCH_POSE_TIME);
      const twist = 0.16 * wv * fbm3(SKETCH_POSE_TIME * 3.1 + lSeed * 311);
      const roll = clamp(leaves[o + 7] + 0.36 * wv * fbm3(SKETCH_POSE_TIME * 4.3 + lSeed * 517), -0.82, 0.82);
      const ang = leaves[o + 3] + twist;
      const pitch = leaves[o + 6];
      const L = leaves[o + 4];
      const W = leaves[o + 5];
      const tile = leaves[o + 8];
      const curve = leaves[o + 9] + leaves[o + 10] * 0.55 * wv * fbm3(SKETCH_POSE_TIME * 1.7 + lSeed * 71);

      const cp = Math.cos(pitch);
      const ux = Math.cos(ang) * cp;
      const uy = Math.sin(ang) * cp;
      const uz = Math.sin(pitch);
      const vx = -Math.sin(ang) * Math.cos(roll);
      const vy = Math.cos(ang) * Math.cos(roll);
      const vz = Math.sin(roll);

      const bx0 = leaves[o];
      const by0 = leaves[o + 1];
      const bz0 = leaves[o + 2];
      const O = displace(rest, p0, p1, p2, p3, tq0, tq1, tq2, tq3, SKETCH_POSE_TIME);
      const wTip = xformPoint([bx0 + ux * L, by0 + uy * L, bz0 + uz * L], base, cosY, sinY, mirror, scale);
      const wSide = xformPoint([bx0 + vx * W, by0 + vy * W, bz0 + vz * W], base, cosY, sinY, mirror, scale);
      const PTip = displace(wTip, p0, p1, p2, p3, tq0, tq1, tq2, tq3, SKETCH_POSE_TIME);
      const PSide = displace(wSide, p0, p1, p2, p3, tq0, tq1, tq2, tq3, SKETCH_POSE_TIME);
      const U: Vec3 = [PTip[0] - O[0], PTip[1] - O[1], PTip[2] - O[2]];
      const V: Vec3 = [PSide[0] - O[0], PSide[1] - O[1], PSide[2] - O[2]];

      const midW: Vec3 = [O[0] + U[0] * 0.55, O[1] + U[1] * 0.55, O[2] + U[2] * 0.55];
      const z = Math.max(midW[2], 0.06);
      const fade = pointFade(z);
      if (fade <= 0.02) continue;
      const [cx, cy] = projectPx(midW[0], midW[1], z);
      const [tx, ty] = projectPx(O[0] + U[0] * 0.92, O[1] + U[1] * 0.92, Math.max(O[2] + U[2] * 0.92, 0.06));
      const [sxP, syP] = projectPx(midW[0] + V[0] * 0.44, midW[1] + V[1] * 0.44, Math.max(midW[2] + V[2] * 0.44, 0.06));
      const axisA = Math.hypot(tx - cx, ty - cy);
      const axisB = Math.hypot(sxP - cx, syP - cy);
      const radPx = Math.max(axisA, axisB);
      const minAxisPx = Math.min(axisA, axisB);
      const blur = blurPxAt(z);

      // splat all depths so far overlapping foliage clouds register their true shadow darkness
      const splatR = Math.max(cellW * 1.2, radPx * 1.0 + Math.min(34, blur * 0.65));
      const splatOp = clamp((radPx / (radPx + blur * 0.3)) * 0.6 * fade, 0.18, 0.6);
      splatDisc(cx, cy, splatR, splatOp);

      if (cx < -radPx * 0.55 || cx > w + radPx * 0.55 || cy < -radPx * 0.55 || cy > h + radPx * 0.55) continue;
      if (radPx < 5.5) continue;

      leafCands.push({
        cx,
        cy,
        radPx,
        minAxisPx,
        z,
        blur,
        fade,
        tile,
        curve,
        O,
        U,
        V,
        aspectWL: W / Math.max(L, 1e-4),
        score: 0,
        edgeContrast: 0,
        occ: 0,
      });
    }
  }

  // two separable 3-tap box blur passes -> soft shadow envelope
  const occMass = new Float32Array(occRaw);
  const tmp = new Float32Array(GW * GH);
  for (let pass = 0; pass < 2; pass++) {
    for (let gy = 0; gy < GH; gy++) {
      const row = gy * GW;
      for (let gx = 0; gx < GW; gx++) {
        const l = gx > 0 ? occMass[row + gx - 1] : occMass[row + gx];
        const c = occMass[row + gx];
        const rr = gx < GW - 1 ? occMass[row + gx + 1] : occMass[row + gx];
        tmp[row + gx] = 0.25 * l + 0.5 * c + 0.25 * rr;
      }
    }
    for (let gy = 0; gy < GH; gy++) {
      const row = gy * GW;
      const up = Math.max(0, gy - 1) * GW;
      const dn = Math.min(GH - 1, gy + 1) * GW;
      for (let gx = 0; gx < GW; gx++) {
        occMass[row + gx] = 0.25 * tmp[up + gx] + 0.5 * tmp[row + gx] + 0.25 * tmp[dn + gx];
      }
    }
  }

  const sampleOcc = (arr: Float32Array, sx: number, sy: number): number => {
    const gx = clamp(Math.floor(sx / cellW), 0, GW - 1);
    const gy = clamp(Math.floor(sy / cellH), 0, GH - 1);
    return arr[gy * GW + gx];
  };

  let minBlur = Infinity;
  for (const lf of leafCands) if (lf.blur < minBlur) minBlur = lf.blur;
  if (!Number.isFinite(minBlur)) minBlur = 4;
  const globalSoftness = smoothstep(10, 32, minBlur);

  await yieldTask();
  if (isDead?.()) return null;

  // =========================================================================
  // SLICE 2: LAYER 0 & 1 — Physically-Contrasted Limbs, Branches & Crisp Twigs
  // =========================================================================
  const limbItems: DappledSketchStroke[] = [];
  const branchItems: DappledSketchStroke[] = [];
  const clusterItems: DappledSketchStroke[] = [];

  const clipChain = (nodes: ChainNode[], pad = 10): ChainNode[][] => {
    const inside = (nd: ChainNode) => nd.x >= -pad && nd.x <= w + pad && nd.y >= -pad && nd.y <= h + pad;
    const runs: ChainNode[][] = [];
    let cur: ChainNode[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const nd = nodes[i];
      if (inside(nd)) {
        if (cur.length === 0 && i > 0) cur.push(nodes[i - 1]);
        cur.push(nd);
      } else if (cur.length > 0) {
        cur.push(nd);
        if (cur.length >= 2) runs.push(cur);
        cur = [];
      }
    }
    if (cur.length >= 2) runs.push(cur);
    return runs;
  };

  // Use physical penumbra contrast (`avgContrast`) so blurred far boughs don't read as dark hard bars
  const bigLimbs = chains
    .filter((c) => {
      if (c.order > 1 && c.maxR < 4.2) return false;
      if (c.avgContrast < 0.28) return false;
      if (c.order === 0) {
        const mid = c.nodes[c.nodes.length >> 1];
        if (c.avgBlur > 14 || sampleOcc(occMass, mid.x, mid.y) > 0.58) return false;
      }
      return true;
    })
    .sort((a, b) => b.avgContrast * (b.maxR * 2 + b.lenPx * 0.03) - a.avgContrast * (a.maxR * 2 + a.lenPx * 0.03))
    .slice(0, mobile ? 10 : 16);

  const medBranches = chains
    .filter((c) => c.order === 2 && c.maxR < 4.2 && c.lenPx >= 18 && c.avgContrast >= 0.24)
    .sort((a, b) => b.avgContrast * b.lenPx - a.avgContrast * a.lenPx)
    .slice(0, mobile ? 18 : 28);

  const fineTwigs = chains
    .filter((c) => c.order >= 3 && c.lenPx >= 16 && c.avgContrast >= 0.28 && c.avgBlur < Math.max(13, minBlur * 1.9))
    .map((c) => {
      const mid = c.nodes[c.nodes.length >> 1];
      const occ = sampleOcc(occMass, mid.x, mid.y);
      const visScore = c.avgContrast * (1.1 - occ * 0.85) * Math.min(1.4, c.lenPx / 45);
      return { c, visScore };
    })
    .sort((a, b) => b.visScore - a.visScore)
    .slice(0, mobile ? 18 : 30)
    .map((x) => x.c);

  bigLimbs.forEach((chain, idx) => {
    const runs = clipChain(chain.nodes, 12);
    const baseAt = Math.min(310, idx * (mobile ? 30 : 24));
    const cScale = smoothstep(0.22, 0.92, chain.avgContrast);
    // scale-invariant physical penumbra blur (wall metres) so mobile and desktop soften identically
    const avgBlurM = chain.avgBlur / Math.max(ppm, 1);
    const blurF = smoothstep(0.015, 0.036, avgBlurM);
    for (const run of runs) {
      if (run.length < 2) continue;
      // soften mid/far limbs running behind dense leaf cover so they sit behind the foliage
      let occSum = 0;
      for (let i = 0; i < run.length; i++) occSum += sampleOcc(occMass, run[i].x, run[i].y);
      const avgOcc = occSum / run.length;
      const canopyVeil = chain.avgZ > 1.7 ? 1 - 0.36 * smoothstep(0.48, 0.85, avgOcc) : 1;
      const sharpF = (1 - blurF * 0.45) * (0.45 + 0.55 * cScale) * canopyVeil;
      const fadeF = run[0].fade;
      const dur = clamp(140 + chain.lenPx * 0.48, 140, 310);

      const bodyW = clamp(chain.maxR * 1.65, 2.4 * sc, 24 * sc);
      const bodyPts: Point[] = run.map((nd, i) => ({
        x: nd.x,
        y: nd.y,
        p: clamp((nd.r / Math.max(chain.maxR, 1)) * (0.94 - 0.12 * (i / run.length)), 0.22, 0.96),
      }));

      // Out-of-focus or low-contrast limb: soft atmospheric wash only (no dark hard line)
      if (blurF > 0.38 || chain.avgContrast < 0.65) {
        addStroke(clusterItems, bodyPts, baseAt + 110, dur, {
          width: bodyW * 1.08,
          tone: clamp(0.26 + 0.24 * cScale, 0.2, 0.48) * canopyVeil * fadeF,
          jitter: 0.42,
          taperIn: 14,
          taperOut: 20,
          step: 3.0,
        });
        continue;
      }

      // Crisp near structural limb: solid textured graphite body + expressive asymmetric shadow contour
      addStroke(limbItems, bodyPts, baseAt, dur, {
        width: bodyW,
        tone: 0.56 * sharpF * fadeF,
        jitter: 0.3,
        taperIn: 8,
        taperOut: 14,
        heavyLand: true,
        step: 2.8,
      });

      if (chain.maxR >= 4.8) {
        const n = run.length;
        const edgePts: Point[] = [];
        const lightEdgePts: Point[] = [];
        const sideSign = r() < 0.5 ? 1 : -1;
        for (let i = 0; i < n; i++) {
          if (run[i].r < 3.0) continue;
          const prev = run[Math.max(0, i - 1)];
          const next = run[Math.min(n - 1, i + 1)];
          const dx = next.x - prev.x;
          const dy = next.y - prev.y;
          const len = Math.hypot(dx, dy) || 1;
          const nx = -dy / len;
          const ny = dx / len;
          const rad = Math.min(18 * sc, run[i].r * 0.72);
          const pEdge = clamp(0.88 - 0.3 * (i / Math.max(1, n - 1)), 0.38, 0.94);
          edgePts.push({ x: run[i].x + nx * rad * sideSign, y: run[i].y + ny * rad * sideSign, p: pEdge });
          if (i >= Math.floor(n * 0.14) && i <= Math.ceil(n * 0.82)) {
            lightEdgePts.push({ x: run[i].x - nx * rad * 0.8 * sideSign, y: run[i].y - ny * rad * 0.8 * sideSign, p: pEdge * 0.66 });
          }
        }
        if (edgePts.length >= 2) {
          addStroke(limbItems, edgePts, baseAt + 42, dur * 0.88, {
            width: sw(1.9),
            tone: 0.9 * sharpF * fadeF,
            jitter: 0.34,
            taperIn: 10,
            taperOut: 14,
            step: 2.6,
          });
        }
        if (lightEdgePts.length >= 2 && chain.maxR >= 7.5 && avgBlurM < 0.018) {
          addStroke(limbItems, lightEdgePts, baseAt + 86, dur * 0.68, {
            width: sw(1.2),
            tone: 0.48 * sharpF * fadeF,
            jitter: 0.36,
            taperIn: 12,
            taperOut: 16,
            bare: true,
            step: 3.0,
          });
        }
      }
    }
  });

  // Layer 1: Secondary branches & crisp twigs (240 ms -> 950 ms)
  const allBranches = [...medBranches, ...fineTwigs];
  allBranches.forEach((chain, idx) => {
    const runs = clipChain(chain.nodes, 8);
    const frac = idx / Math.max(1, allBranches.length - 1);
    const isFine = chain.order >= 3;
    const at = Math.round(240 + frac * 560 + (r() - 0.5) * 28);
    const cScale = smoothstep(0.2, 0.85, chain.avgContrast);
    for (const run of runs) {
      if (run.length < 2) continue;
      const pts: Point[] = run.map((nd, i) => ({
        x: nd.x,
        y: nd.y,
        p: clamp(0.84 - 0.38 * (i / Math.max(1, run.length - 1)) + (r() - 0.5) * 0.08, 0.34, 0.92),
      }));
      const dur = clamp(68 + chain.lenPx * 0.62, 68, 200);
      const target = cScale < 0.45 ? clusterItems : branchItems;
      addStroke(target, pts, at, dur, {
        width: sw(isFine ? clamp(chain.maxR * 0.95, 0.85, 1.45) : clamp(chain.maxR * 1.15, 1.25, 2.6)),
        tone: (isFine ? 0.74 : 0.84) * (0.38 + 0.62 * cScale) * run[0].fade,
        jitter: isFine ? 0.18 : 0.24,
        taperIn: 4,
        taperOut: 8,
        bare: isFine || cScale < 0.45,
        step: isFine ? 2.8 : 2.6,
      });
    }
  });

  await yieldTask();
  if (isDead?.()) return null;

  // =========================================================================
  // SLICE 3a: Curate Leaves & Draw Tier 1 Crisp Foreground Maple Leaves
  // =========================================================================
  for (const lf of leafCands) {
    lf.occ = sampleOcc(occMass, lf.cx, lf.cy);
    const probeR = Math.max(cellW * 1.4, lf.radPx * 1.35);
    let minNeigh = 1;
    let maxNeigh = 0;
    for (let a = 0; a < 8; a++) {
      const th = a * (Math.PI / 4);
      const sx = lf.cx + Math.cos(th) * probeR;
      const sy = lf.cy + Math.sin(th) * probeR;
      if (sx < 0 || sx > w || sy < 0 || sy > h) continue;
      const oVal = sampleOcc(occMass, sx, sy);
      if (oVal < minNeigh) minNeigh = oVal;
      if (oVal > maxNeigh) maxNeigh = oVal;
    }
    lf.edgeContrast = Math.max(0, 0.88 - minNeigh);
    const relSharp = 1 / (1 + Math.max(0, lf.blur - minBlur * 0.8) / 8);
    const sizeScore = smoothstep(7, 24, lf.radPx) * (1 - 0.22 * smoothstep(58, 115, lf.radPx));
    // gently penalize edge-on sliver leaves so full recognizable maple silhouettes win
    const faceOn = smoothstep(0.18, 0.55, lf.minAxisPx / Math.max(lf.radPx, 1));
    const isolatedBonus = lf.occ < 0.45 && maxNeigh < 0.55 ? 0.35 : 0;
    lf.score =
      relSharp * 1.45 +
      lf.edgeContrast * 1.5 +
      sizeScore * 0.72 +
      faceOn * 0.65 +
      isolatedBonus +
      (r() - 0.5) * 0.18;
  }

  leafCands.sort((a, b) => b.score - a.score);

  const placedT1: { x: number; y: number; r: number }[] = [];
  const placedT2: { x: number; y: number; r: number }[] = [];
  const tier1: LeafCand[] = [];
  const tier2: LeafCand[] = [];
  // keep soft grazing scenes (high globalSoftness) restrained and atmospheric
  const maxTier1 = Math.round((mobile ? 38 : 60) * (1 - 0.42 * globalSoftness));
  const maxTier2 = mobile ? 24 : 40;

  const isTooClose = (list: { x: number; y: number; r: number }[], x: number, y: number, rad: number, k: number) => {
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const minD2 = (p.r + rad) * k;
      const dx = x - p.x;
      const dy = y - p.y;
      if (dx * dx + dy * dy < minD2 * minD2) return true;
    }
    return false;
  };

  const qCols = 4;
  const qRows = 2;
  const qCap2 = Math.ceil(maxTier2 / (qCols * qRows)) + 3;
  const qCount2 = new Uint8Array(qCols * qRows);

  for (const lf of leafCands) {
    // skip razor-thin edge-on shards
    if (lf.minAxisPx < 4.5 && lf.radPx / Math.max(lf.minAxisPx, 0.5) > 3.2) continue;

    if (tier1.length < maxTier1 && lf.radPx >= 8.5 && lf.blur < Math.max(15, minBlur * 1.9)) {
      const spacing = lf.edgeContrast > 0.42 ? 0.48 : 0.64;
      if (!isTooClose(placedT1, lf.cx, lf.cy, lf.radPx, spacing)) {
        tier1.push(lf);
        placedT1.push({ x: lf.cx, y: lf.cy, r: lf.radPx });
        continue;
      }
    }
    if (tier2.length < maxTier2 && lf.radPx >= 8.0 && lf.blur < Math.max(38, minBlur * 4.5)) {
      const qi =
        clamp(Math.floor((lf.cx / w) * qCols), 0, qCols - 1) +
        clamp(Math.floor((lf.cy / h) * qRows), 0, qRows - 1) * qCols;
      if (
        qCount2[qi] < qCap2 &&
        !isTooClose(placedT1, lf.cx, lf.cy, lf.radPx, 0.46) &&
        !isTooClose(placedT2, lf.cx, lf.cy, lf.radPx, 0.68)
      ) {
        tier2.push(lf);
        placedT2.push({ x: lf.cx, y: lf.cy, r: lf.radPx });
        qCount2[qi]++;
      }
    }
  }

  const projectLeafPt = (lf: LeafCand, cx: number, cy: number): [number, number] => {
    const k = lf.curve;
    let along = cy;
    let across = 0;
    let sk = 0;
    let ck = 1;
    if (Math.abs(k) > 1e-3) {
      const ks = k * cy;
      sk = Math.sin(ks);
      ck = Math.cos(ks);
      along = sk / k;
      across = (1 - ck) / k;
    }
    const uCoeff = along - cx * lf.aspectWL * sk;
    const vCoeff = across / Math.max(lf.aspectWL, 1e-4) + cx * ck;
    const wx = lf.O[0] + lf.U[0] * uCoeff + lf.V[0] * vCoeff;
    const wy = lf.O[1] + lf.U[1] * uCoeff + lf.V[1] * vCoeff;
    const wz = lf.O[2] + lf.U[2] * uCoeff + lf.V[2] * vCoeff;
    return projectPx(wx, wy, wz);
  };

  const sweepKey = (lf: LeafCand) => (lf.cx / w) * 0.62 + (lf.cy / h) * 0.38;
  tier1.sort((a, b) => sweepKey(a) - sweepKey(b));
  tier2.sort((a, b) => sweepKey(a) - sweepKey(b));

  const leafItems: DappledSketchStroke[] = [];

  const drawLeaf = (lf: LeafCand, list: DappledSketchStroke[], at: number, detailed: boolean) => {
    const isLocust = lf.tile >= TILE.locust;
    const isLinden = lf.tile === TILE.linden;
    const sharpF = (1 - smoothstep(7, 30, lf.blur) * 0.44) * (1 - globalSoftness * 0.32);

    if (isLocust) {
      const rachis: Point[] = [];
      for (let i = 0; i <= 7; i++) {
        const [x, y] = projectLeafPt(lf, 0, i / 7);
        rachis.push({ x, y, p: 0.78 - 0.3 * (i / 7) });
      }
      addStroke(list, rachis, at, detailed ? 105 : 75, {
        width: sw(detailed ? 1.05 : 0.88),
        tone: (detailed ? 0.78 : 0.48) * sharpF * lf.fade,
        jitter: 0.14,
        taperIn: 3,
        taperOut: 6,
        bare: !detailed,
        step: 2.8,
      });
      const pairs = detailed ? 5 : 4;
      for (let i = 0; i < pairs; i++) {
        const cy = 0.16 + (i / (pairs - 1)) * 0.74;
        const size = 1 - 0.45 * Math.abs(cy - 0.45);
        for (const sgn of [-1, 1]) {
          const [x0, y0] = projectLeafPt(lf, sgn * 0.03, cy);
          const [x1, y1] = projectLeafPt(lf, sgn * 0.24 * size, cy + 0.06);
          addStroke(list, [{ x: x0, y: y0, p: 0.72 }, { x: x1, y: y1, p: 0.44 }], at + 20 + i * 9, 38, {
            width: sw(detailed ? 0.95 : 0.8),
            tone: (detailed ? 0.68 : 0.44) * sharpF * lf.fade,
            jitter: 0.1,
            taperIn: 2,
            taperOut: 3,
            smooth: false,
            bare: true,
            step: 3.0,
          });
        }
      }
      return;
    }

    const variant = lf.tile === TILE.maple2 ? 1 : 0;
    const rawContour = isLinden
      ? detailed
        ? LINDEN_FULL
        : LINDEN_GESTURE
      : detailed
        ? MAPLE_FULL[variant]
        : MAPLE_GESTURE[variant];

    const flip = r() < 0.5;
    const contour =
      detailed && flip
        ? [...rawContour.slice(0, 3), ...rawContour.slice(3).reverse()]
        : flip
          ? [...rawContour].reverse()
          : rawContour;

    const pts: Point[] = [];
    // subtle per-leaf organic hand scale wobble so neighboring leaves never feel stamped
    const wobblePh = r() * Math.PI * 2;
    for (let i = 0; i < contour.length; i++) {
      const tp = contour[i];
      const wMul = i >= 3 ? 1 + 0.035 * Math.sin(i * 0.65 + wobblePh) : 1;
      const cx = tp.cx * wMul;
      const cy = i >= 3 ? 96 / 256 + (tp.cy - 96 / 256) * wMul : tp.cy;
      const [x, y] = projectLeafPt(lf, cx, cy);
      const pr = clamp(tp.p * (detailed ? 0.94 : 0.74) + (r() - 0.5) * 0.1, 0.32, 0.98);
      pts.push({ x, y, p: pr });
    }

    const dur = detailed ? clamp(85 + lf.radPx * 1.8, 90, 165) : clamp(60 + lf.radPx * 1.1, 65, 115);
    addStroke(list, pts, at, dur, {
      width: sw(detailed ? clamp(0.95 + lf.radPx * 0.013, 1.0, 1.42) : clamp(0.95 + lf.radPx * 0.01, 0.95, 1.25)),
      tone: (detailed ? 0.88 : 0.46) * sharpF * lf.fade * (0.9 + r() * 0.2),
      jitter: detailed ? 0.18 : 0.28,
      taperIn: detailed ? 3.5 : 8,
      taperOut: detailed ? 6 : 12,
      // smooth curves on gestures; crisp sampled points on detailed maple leaves
      smooth: !detailed,
      heavyLand: detailed,
      bare: !detailed,
      step: detailed ? 2.6 : 3.0,
    });

    // Organic botanical veins & delicate asymmetric inner shadow flicks on crisp foreground maple leaves
    if (detailed && !isLinden && lf.radPx >= 12) {
      const veinCount = lf.radPx >= 18 ? 3 : 1;
      for (let v = 0; v < veinCount; v++) {
        const [a, m, b] = MAPLE_VEINS[v];
        const lenK = 0.85 + r() * 0.22;
        const [x0, y0] = projectLeafPt(lf, a.cx, a.cy);
        const [xm, ym] = projectLeafPt(lf, m.cx * lenK, a.cy + (m.cy - a.cy) * lenK);
        const [x1, y1] = projectLeafPt(lf, b.cx * lenK, a.cy + (b.cy - a.cy) * lenK);
        addStroke(
          list,
          [
            { x: x0, y: y0, p: a.p },
            { x: xm, y: ym, p: m.p },
            { x: x1, y: y1, p: b.p },
          ],
          at + Math.round(dur * 0.65) + v * 15,
          44,
          {
            width: sw(0.8),
            tone: 0.56 * sharpF * lf.fade,
            jitter: 0.12,
            taperIn: 2,
            taperOut: 5,
            bare: true,
            step: 3.0,
          },
        );
      }

      // Delicate asymmetric contour shading tucked along ONE side of the central/side lobe
      if (lf.radPx >= 14.5 && r() < 0.78) {
        const side = r() < 0.5 ? 1 : -1;
        const ticks = lf.radPx >= 22 ? 3 : 2;
        for (let t = 0; t < ticks; t++) {
          const u = 0.4 + t * 0.13 + (r() - 0.5) * 0.04;
          const [x0, y0] = projectLeafPt(lf, side * (0.04 + t * 0.03), u);
          const [x1, y1] = projectLeafPt(lf, side * (0.24 - t * 0.04), u + 0.09 + (r() - 0.5) * 0.03);
          addStroke(
            list,
            [
              { x: x0, y: y0, p: 0.66 },
              { x: x1, y: y1, p: 0.28 },
            ],
            at + Math.round(dur * 0.76) + t * 14,
            34,
            {
              width: sw(0.92),
              tone: 0.42 * sharpF * lf.fade,
              jitter: 0.14,
              taperIn: 2,
              taperOut: 4,
              smooth: false,
              bare: true,
              step: 3.0,
            },
          );
        }
      }
    }
  };

  // Layer 2: Crisp foreground & silhouette maple leaves (440 ms -> 1440 ms)
  const midT1 = tier1.length >> 1;
  for (let idx = 0; idx < tier1.length; idx++) {
    if (idx === midT1 && midT1 > 8) {
      await yieldTask();
      if (isDead?.()) return null;
    }
    const frac = idx / Math.max(1, tier1.length - 1);
    const at = Math.round(440 + frac * 840 + (r() - 0.5) * 35);
    drawLeaf(tier1[idx], leafItems, Math.max(380, at), true);
  }

  await yieldTask();
  if (isDead?.()) return null;

  // =========================================================================
  // SLICE 3b: Tier 2 Softer Curved Mid-Depth Leaf Gestures (820 ms -> 1580 ms)
  // =========================================================================
  tier2.forEach((lf, idx) => {
    const frac = idx / Math.max(1, tier2.length - 1);
    const at = Math.round(820 + frac * 640 + (r() - 0.5) * 35);
    drawLeaf(lf, clusterItems, Math.max(760, at), false);
  });

  await yieldTask();
  if (isDead?.()) return null;

  // =========================================================================
  // SLICE 4: LAYER 4 — Compact, Sculpted Directional Graphite Hatching
  //          Interleaved across ALL shadow masses so left, top & right finish
  //          together before develop starts (980 ms -> 1820 ms)
  // =========================================================================
  const hatchItems: DappledSketchStroke[] = [];
  {
    let peakOcc = 0;
    for (let i = 0; i < occMass.length; i++) if (occMass[i] > peakOcc) peakOcc = occMass[i];

    if (peakOcc > 0.24) {
      const baseAng = ((130 + r() * 12) * Math.PI) / 180;
      const sunAng = Math.atan2(-kVec[1], kVec[0]);
      const grazeBlend = smoothstep(0.45, 0.16, light.graze);
      const normSun = sunAng < 0 ? sunAng + Math.PI : sunAng;
      const hatchAng = baseAng + (normSun - baseAng) * grazeBlend * 0.72;

      const ux = Math.cos(hatchAng);
      const uy = Math.sin(hatchAng);
      const pxN = -uy;
      const pyN = ux;

      const occThresh = Math.min(0.46, peakOcc * 0.5);
      const maxClusters = mobile ? 14 : 26;
      const maxStrokes = mobile ? 60 : 104;

      type HCluster = { x: number; y: number; density: number; count: number; span: number; len: number; order: number };
      const clusters: HCluster[] = [];
      const cols = mobile ? 6 : 11;
      const rows = mobile ? 7 : 5;
      for (let ry = 0; ry < rows; ry++) {
        for (let rx = 0; rx < cols; rx++) {
          const cx = w * ((rx + 0.22 + r() * 0.56) / cols);
          const cy = h * ((ry + 0.22 + r() * 0.56) / rows);
          const occ = sampleOcc(occMass, cx, cy);
          if (occ < occThresh) continue;
          const relD = clamp((occ - occThresh) / Math.max(0.15, peakOcc - occThresh), 0, 1);
          // Compact wrist-scale hatching clusters (18-44 px), never long stiff rain spears
          const unit = Math.min(w, h) * (mobile ? 0.095 : 0.082);
          clusters.push({
            x: cx,
            y: cy,
            density: relD,
            count: Math.round(3 + relD * (mobile ? 2.5 : 3.5)),
            span: unit * (0.55 + 0.55 * relD) * (0.85 + r() * 0.3),
            len: unit * (0.55 + 0.65 * relD) * (0.85 + r() * 0.3),
            order: r(),
          });
        }
      }

      // Keep balanced spatial coverage across all shadow clouds (left, top, right, bottom)
      clusters.sort((a, b) => b.density + (r() - 0.5) * 0.3 - (a.density + (r() - 0.5) * 0.3));
      const chosen = clusters.slice(0, maxClusters);
      // Interleave timing across the frame (pseudo-random organic touch-ups) so every shadow mass shades in together
      chosen.sort((a, b) => a.order - b.order);

      let emitted = 0;
      const clusterGap = 620 / Math.max(1, chosen.length);
      chosen.forEach((cl, ci) => {
        if (emitted >= maxStrokes) return;
        let at = Math.round(980 + ci * clusterGap + r() * 18);
        const n = cl.count;
        for (let k = 0; k < n && emitted < maxStrokes; k++) {
          const t = n === 1 ? 0 : (k / (n - 1)) * 2 - 1;
          const off = t * cl.span * 0.5 + (r() - 0.5) * 2.5 * sc;
          const edgeEnv = 1 - 0.36 * t * t;
          const alt = k % 2 === 0 ? 0.9 + r() * 0.24 : 0.62 + r() * 0.24;
          const halfLen = cl.len * 0.5 * edgeEnv * alt;
          const angJit = (r() - 0.5) * 0.14;
          const hux = Math.cos(hatchAng + angJit);
          const huy = Math.sin(hatchAng + angJit);
          const bx = cl.x + pxN * off;
          const by = cl.y + pyN * off;
          const bow = (r() - 0.5) * 3.2 * sc;

          let best: Point[] = [];
          let cur: Point[] = [];
          const stepsN = 6;
          for (let s = 0; s <= stepsN; s++) {
            const q = s / stepsN;
            const along = (q - 0.5) * 2 * halfLen;
            const bOff = bow * 4 * q * (1 - q);
            const sx = bx + hux * along - huy * bOff;
            const sy = by + huy * along + hux * bOff;
            const inFrame = sx >= 5 && sx <= w - 5 && sy >= 5 && sy <= h - 5;
            const inShade = inFrame && sampleOcc(occMass, sx, sy) >= occThresh * 0.84;
            if (inShade) {
              cur.push({ x: sx, y: sy, p: 0.76 - 0.38 * q * q });
            } else {
              if (cur.length > best.length) best = cur;
              cur = [];
            }
          }
          if (cur.length > best.length) best = cur;
          if (best.length < 3) continue;

          const dur = Math.round(24 + halfLen * 0.85);
          addStroke(hatchItems, best, at, dur, {
            width: sw(1.0 + 0.42 * cl.density) * (0.9 + r() * 0.2),
            tone: (0.34 + 0.34 * cl.density) * (0.88 + r() * 0.24),
            jitter: 0.16,
            taperIn: 4,
            taperOut: 9,
            bare: true,
            step: 3.4,
          });
          emitted++;
          at += Math.round(dur * 0.45 + 7 + r() * 7);
        }

        // subtle short cross-hatch in the densest dark shadow pockets
        if (cl.density > 0.72 && emitted + 2 < maxStrokes && r() < 0.68) {
          const crossAng = hatchAng + (r() < 0.5 ? 1 : -1) * (0.45 + r() * 0.12);
          const cux = Math.cos(crossAng);
          const cuy = Math.sin(crossAng);
          const cpx = -cuy;
          const cpy = cux;
          for (let k = 0; k < 3 && emitted < maxStrokes; k++) {
            const off = (k - 1) * 6.5 * sc + (r() - 0.5) * 2 * sc;
            const hl = cl.len * 0.36 * (0.8 + r() * 0.32);
            const sx0 = cl.x + cpx * off - cux * hl;
            const sy0 = cl.y + cpy * off - cuy * hl;
            const sx1 = cl.x + cpx * off + cux * hl;
            const sy1 = cl.y + cpy * off + cuy * hl;
            if (
              sx0 < 6 || sx0 > w - 6 || sy0 < 6 || sy0 > h - 6 ||
              sx1 < 6 || sx1 > w - 6 || sy1 < 6 || sy1 > h - 6 ||
              sampleOcc(occMass, (sx0 + sx1) * 0.5, (sy0 + sy1) * 0.5) < occThresh * 1.12
            ) continue;
            addStroke(
              hatchItems,
              [
                { x: sx0, y: sy0, p: 0.68 },
                { x: (sx0 + sx1) * 0.5, y: (sy0 + sy1) * 0.5, p: 0.56 },
                { x: sx1, y: sy1, p: 0.34 },
              ],
              at + 20 + k * 18,
              40,
              {
                width: sw(1.05),
                tone: 0.4 + 0.18 * cl.density,
                jitter: 0.14,
                taperIn: 3,
                taperOut: 7,
                bare: true,
                step: 3.4,
              },
            );
            emitted++;
          }
        }
      });
    }
  }

  const makeLayer = (
    id: string,
    items: DappledSketchStroke[],
    tooth?: DappledSketchLayer["tooth"],
  ): DappledSketchLayer | null => {
    if (!items.length) return null;
    let box: Box = { x: 0, y: 0, w: 0, h: 0 };
    for (const it of items) box = unionBox(box, it.box);
    const x0 = Math.max(-16, box.x);
    const y0 = Math.max(-16, box.y);
    const x1 = Math.min(w + 16, box.x + box.w);
    const y1 = Math.min(h + 16, box.y + box.h);
    const clamped: Box = { x: x0, y: y0, w: Math.max(2, x1 - x0), h: Math.max(2, y1 - y0) };
    return { id, box: clamped, items, ...(tooth ? { tooth } : {}) };
  };

  const midL = leafItems.length >> 1;
  const layers = [
    makeLayer("limbs", limbItems),
    makeLayer("branches", branchItems),
    makeLayer("leavesA", leafItems.slice(0, midL)),
    makeLayer("leavesB", leafItems.slice(midL)),
    makeLayer("clusters", clusterItems, SOFT_TOOTH),
    makeLayer("hatching", hatchItems, SOFT_TOOTH),
  ].filter((l): l is DappledSketchLayer => l !== null);

  const totalDuration = layers.reduce(
    (max, l) => l.items.reduce((m, it) => Math.max(m, it.step.at + it.step.dur), max),
    1800,
  );

  return { width: w, height: h, layers, totalDuration, phase: light.phase, ink };
}
