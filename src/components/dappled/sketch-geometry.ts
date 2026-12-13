// Museum-grade botanical graphite shadow study of the exact canopy in canopy.ts,
// projected onto the wall along the exact sun, glass-reflection or street-lamp
// geometry used by scene.ts. Built asynchronously in short slices from the
// shared cached Canopy with `withGeom: true, paths: false` for the Retina 2D
// canvas graphite renderer (`sketch.tsx`), keeping every slice well under 50 ms.
//
// Strict connected-tree invariant (zero floating leaves):
// Every drawn leaf (foreground or mid-depth) walks `leafParentTwig -> twigParent`
// back to the entering bough / frame edge, guaranteeing its exact curved petiole,
// leafy shoot, tertiary, secondary, and primary limb chain are continuously drawn.
// Every side-of-pencil graphite wash is clipped strictly inside real botanical
// silhouettes (maple leaf blades and tapered limbs), never arbitrary floating shapes.
//
// Drawn in natural botanical artist's order (~2.15 s total):
//   1. Entering main limbs & sweeping branches            (0.00 - 0.65 s)
//   2. Forking twigs, leafy shoots & curved petioles      (0.34 - 1.08 s)
//   3. Foreground maple leaves + veins & mid-depth leaves (0.64 - 1.66 s)
//   4. Velvety cotton-paper inner-leaf & cluster shading  (1.18 - 2.10 s)

import {
  freshSeed,
  rng,
  strokeFromPoints,
  type GraphiteWash,
  type Point,
  type Pt,
  type Stroke,
  type StrokeTiming,
} from "@/components/pencil";
import { mapleRadius, SINUS_V, STRIDE, TILE, xformPoint, type Canopy } from "./canopy";
import { LAMP, lampPos, lightAt, type Light, type Tone, type Vec3 } from "./sky";

/** matches scene.ts wall view framing */
const VIEW = 1.6;
const VIEW_AREA = VIEW * VIEW * 0.625;
const VIEW_MAX = 2.1;

/** calm wind pose matching scene.ts's initial/still frame so handoff has zero jump */
export const SKETCH_POSE_TIME = 4.0;

export type DappledSketchStroke = {
  stroke: Stroke;
  step: StrokeTiming;
};

export type DappledSketchWash = {
  wash: GraphiteWash;
  step: StrokeTiming;
};

export type DappledSketchData = {
  width: number;
  height: number;
  strokes: DappledSketchStroke[];
  washes: DappledSketchWash[];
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
// Exact mirror of scene.ts WIND_NOISE_GLSL / DISPLACE_GLSL at u_time = 4.0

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
// Exact formulas matching canopy.ts mapleRadius() and linden() anchored at SINUS_V

type TilePt = { cx: number; cy: number; p: number };

const SINUS_PX = Math.round(SINUS_V * 256);

function mapleVariantOf(tile: number): number {
  if (tile === TILE.maple2) return 1;
  if (tile === TILE.maple3) return 2;
  if (tile === TILE.maple4) return 3;
  return 0;
}

/** silky 64-point organic botanical contour starting & closing smoothly at the blade sinus */
function buildMapleFull(variant: number): TilePt[] {
  const pts: TilePt[] = [];
  const N = 64;
  for (let i = 0; i <= N; i++) {
    const th = -Math.PI + (i / N) * Math.PI * 2;
    const rr = mapleRadius(th, variant);
    const cx = (Math.sin(th) * rr) / 256;
    const cy = (SINUS_PX + Math.cos(th) * rr) / 256;
    const tipBoost = rr > 108 ? 0.94 : rr > 78 ? 0.80 : 0.58;
    pts.push({ cx, cy, p: tipBoost });
  }
  return pts;
}

/** softer 44-point organic maple silhouette for mid-depth overlapping leaves */
function buildMapleSoft(variant: number): TilePt[] {
  const pts: TilePt[] = [];
  const N = 44;
  const a0 = -2.75;
  const a1 = 2.75;
  for (let i = 0; i <= N; i++) {
    const q = i / N;
    const th = a0 + q * (a1 - a0);
    const rr = mapleRadius(th, variant);
    const env = Math.sin(Math.PI * q);
    pts.push({
      cx: (Math.sin(th) * rr) / 256,
      cy: (SINUS_PX + Math.cos(th) * rr) / 256,
      p: 0.44 + 0.42 * env,
    });
  }
  return pts;
}

function buildLindenContour(detailed: boolean): TilePt[] {
  const n = detailed ? 32 : 22;
  const pts: TilePt[] = [];
  const a0 = detailed ? -Math.PI : -2.6;
  const a1 = detailed ? Math.PI : 2.6;
  for (let i = 0; i <= n; i++) {
    const th = a0 + (i / n) * (a1 - a0);
    const c = 0.5 * (1 + Math.cos(th));
    let rr = 104 * (0.16 + 0.9 * Math.pow(c, 0.85));
    rr += 104 * 0.2 * Math.pow(Math.max(0, 1 - Math.abs(th) / 0.3), 2.5);
    pts.push({
      cx: (Math.sin(th) * rr) / 256,
      cy: (SINUS_PX + Math.cos(th) * rr) / 256,
      p: Math.abs(th) < 0.4 ? 0.9 : 0.68,
    });
  }
  return pts;
}

const MAPLE_FULL: TilePt[][] = [0, 1, 2, 3].map(buildMapleFull);
const MAPLE_SOFT: TilePt[][] = [0, 1, 2, 3].map(buildMapleSoft);
const LINDEN_FULL = buildLindenContour(true);
const LINDEN_SOFT = buildLindenContour(false);

// Palmate veins radiating organically from the exact blade sinus (0, SINUS_V) into the 5 maple lobes
const MAPLE_VEINS: readonly [TilePt, TilePt, TilePt][] = [
  [
    { cx: 0, cy: SINUS_V, p: 0.82 },
    { cx: 0.008, cy: SINUS_V + 0.25, p: 0.54 },
    { cx: 0, cy: SINUS_V + 0.47, p: 0.20 },
  ],
  [
    { cx: 0, cy: SINUS_V, p: 0.72 },
    { cx: 0.18, cy: SINUS_V + 0.11, p: 0.48 },
    { cx: 0.34, cy: SINUS_V + 0.21, p: 0.18 },
  ],
  [
    { cx: 0, cy: SINUS_V, p: 0.72 },
    { cx: -0.18, cy: SINUS_V + 0.11, p: 0.48 },
    { cx: -0.34, cy: SINUS_V + 0.21, p: 0.18 },
  ],
  [
    { cx: 0, cy: SINUS_V, p: 0.56 },
    { cx: 0.11, cy: SINUS_V - 0.04, p: 0.36 },
    { cx: 0.19, cy: SINUS_V - 0.09, p: 0.16 },
  ],
  [
    { cx: 0, cy: SINUS_V, p: 0.56 },
    { cx: -0.11, cy: SINUS_V - 0.04, p: 0.36 },
    { cx: -0.19, cy: SINUS_V - 0.09, p: 0.16 },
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
 * Generates a connected Retina-canvas botanical graphite study of the projected
 * canopy for `width x height` CSS pixels at `atMs`, yielding between slices so
 * initial page load stays strictly under the 50 ms long-task budget.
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

  // exact penumbra Jacobian matching scene.ts deriveLight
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
  /** low-angle grazing morning/evening sunlight softens & stretches shadows across the wall */
  const grazeSoft = lampKey ? 0 : smoothstep(0.36, 0.14, light.graze);

  const blurPxAt = (z: number): number => {
    const denom = lampKey ? Math.max(D - z, 0.5) : 1;
    const rMin = (z * penScale) / denom / kz;
    const rMaj = rMin / kz;
    return Math.sqrt(rMin * rMaj) * ppm * shadeSoft;
  };

  /** analytical twig contrast on the wall (scene.ts TWIG_FS) */
  const twigContrast = (radPx: number, z: number, wallNx: number, wallNy: number, fade: number): number => {
    const jPerp = Math.hypot(wallNx * j1x + wallNy * j1y, wallNx * j2x + wallNy * j2y);
    const penPx = ((jPerp * z) / (lampKey ? Math.max(D - z, 0.5) : 1)) * ppm * shadeSoft;
    const b = Math.max(1.1, penPx * 1.15);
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
  const ink = isDim ? "#211f1d" : "#343230";
  const toneBoost = isDim ? 1.14 : 1.0;

  const padM = 0.34;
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

  const strokes: DappledSketchStroke[] = [];
  const washes: DappledSketchWash[] = [];

  const addStroke = (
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
    if (maxX < -18 || minX > w + 18 || maxY < -18 || minY > h + 18) return;

    const made = strokeFromPoints(pts, {
      width: strokeOpts.width,
      tone: clamp(strokeOpts.tone * toneBoost, 0.14, 1.38),
      jitter: strokeOpts.jitter ?? 0.16,
      taperIn: strokeOpts.taperIn ?? 4,
      taperOut: strokeOpts.taperOut ?? 7,
      seed: nextSeed(),
      smooth: strokeOpts.smooth ?? true,
      heavyLand: strokeOpts.heavyLand ?? false,
      step: strokeOpts.step ?? 2.0,
      bare: strokeOpts.bare ?? false,
      withGeom: true,
      paths: false,
    });
    for (const stroke of made) {
      strokes.push({ stroke, step: { at: Math.max(0, Math.round(at)), dur: Math.max(24, Math.round(dur)) } });
    }
  };

  const addWash = (wash: GraphiteWash, at: number, dur: number) => {
    if (wash.poly.length < 3 || wash.density <= 0.01) return;
    washes.push({
      wash: { ...wash, density: clamp(wash.density * toneBoost, 0.02, 0.42) },
      step: { at: Math.max(0, Math.round(at)), dur: Math.max(80, Math.round(dur)) },
    });
  };

  // =========================================================================
  // SLICE 1: Project visible canopy -> structural wood, lazy twig cache,
  //          leaf candidates with exact parent twig links, and shadow grid
  // =========================================================================
  const GW = 76;
  const GH = Math.max(34, Math.round((GW * h) / w));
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

  type ProjTwig = {
    instIdx: number;
    gIdx: number;
    parent: number;
    order: number;
    ax: number;
    ay: number;
    bx: number;
    by: number;
    rA: number;
    rB: number;
    zA: number;
    zB: number;
    bA: number;
    bB: number;
    fA: number;
    fB: number;
    cA: number;
    cB: number;
    lenPx: number;
    inView: boolean;
  };

  type LeafCand = {
    instIdx: number;
    gLeafIdx: number;
    parentTwig: number;
    shootRoot: number;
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

  const twigs = canopy.twigs;
  const leaves = canopy.leaves;
  const twigParent = canopy.twigParent;
  const twigOrder = canopy.twigOrder;
  const leafParentTwig = canopy.leafParentTwig;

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

  const twigCache = new Map<number, ProjTwig>();
  const twigKey = (instIdx: number, gTwig: number) => instIdx * 1_000_000 + gTwig;

  const getProjTwig = (instIdx: number, gTwig: number): ProjTwig | null => {
    if (gTwig < 0) return null;
    const key = twigKey(instIdx, gTwig);
    const cached = twigCache.get(key);
    if (cached) return cached;

    const inst = canopy.instances[instIdx];
    const { base, cosY, sinY, mirror, scale, seedOff } = inst;
    const o = gTwig * STRIDE;
    const order = twigOrder[gTwig];
    const parent = twigParent[gTwig];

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
    const [ax, ay] = projectPx(A[0], A[1], zA);
    const [bx, by] = projectPx(B[0], B[1], zB);
    const lenPx = Math.hypot(bx - ax, by - ay);
    const wnx = lenPx > 0.01 ? (by - ay) / lenPx : 0;
    const wny = lenPx > 0.01 ? (bx - ax) / lenPx : 1;
    const magA = ptW > 0.001 ? 1 + (D / Math.max(D - zA, minD) - 1) * ptW : 1;
    const magB = ptW > 0.001 ? 1 + (D / Math.max(D - zB, minD) - 1) * ptW : 1;
    const rA = 0.5 * twigs[o + 3] * scale * magA * ppm;
    const rB = 0.5 * twigs[o + 7] * scale * magB * ppm;
    const bA = blurPxAt(zA);
    const bB = blurPxAt(zB);
    const cA = twigContrast(rA, zA, wnx, wny, fA);
    const cB = twigContrast(rB, zB, wnx, wny, fB);
    const pad = 42;
    const inView =
      Math.max(ax, bx) >= -pad &&
      Math.min(ax, bx) <= w + pad &&
      Math.max(ay, by) >= -pad &&
      Math.min(ay, by) <= h + pad;

    const pt: ProjTwig = {
      instIdx,
      gIdx: gTwig,
      parent,
      order,
      ax,
      ay,
      bx,
      by,
      rA,
      rB,
      zA,
      zB,
      bA,
      bB,
      fA,
      fB,
      cA,
      cB,
      lenPx,
      inView,
    };
    twigCache.set(key, pt);
    return pt;
  };

  /** find the shoot/tertiary anchor ID for grouping opposite-paired leaves into natural sprays */
  const findShootAnchor = (gTwig: number): number => {
    let cur = gTwig;
    let steps = 0;
    while (cur >= 0 && steps < 10) {
      if (twigOrder[cur] <= 3) return cur;
      cur = twigParent[cur];
      steps++;
    }
    return gTwig;
  };

  const leafCands: LeafCand[] = [];
  const structuralKeys = new Set<number>();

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

    // project primary boughs (and only thick high-contrast secondaries) so framing arches enter cleanly
    // without leaving bare dead secondary tips hanging inside open paper
    for (let k = 0; k < tpl.twigCount; k++) {
      const gIdx = tpl.twigStart + k;
      const ord = twigOrder[gIdx];
      if (ord > 2) continue;
      const tw = getProjTwig(ii, gIdx);
      if (!tw || !tw.inView || Math.max(tw.fA, tw.fB) <= 0.02) continue;
      const mx = (tw.ax + tw.bx) * 0.5;
      const my = (tw.ay + tw.by) * 0.5;
      const maxR = Math.max(tw.rA, tw.rB);
      const maxC = Math.max(tw.cA, tw.cB);
      const rad = maxR + Math.min(26, (tw.bA + tw.bB) * 0.42);
      splatDisc(mx, my, rad, 0.56 * maxC);
      if (ord === 1 && maxC >= 0.32) {
        structuralKeys.add(twigKey(ii, gIdx));
      }
    }

    // project leaves & splat real canopy occlusion
    for (let k = 0; k < tpl.leafCount; k++) {
      const gLeafIdx = tpl.leafStart + k;
      const o = gLeafIdx * STRIDE;
      const lSeed = fract(k * 0.6180339 + seedOff * 0.137);
      const rest = xformPoint([leaves[o], leaves[o + 1], leaves[o + 2]], base, cosY, sinY, mirror, scale);
      if (clear > 0 && rest[2] < clear - 0.5 * fract(lSeed * 7.13)) continue;

      const approxZ = Math.max(rest[2], 0.06);
      const approxFade = pointFade(approxZ);
      if (approxFade <= 0.02) continue;
      const [approxX, approxY] = projectPx(rest[0], rest[1], approxZ);
      if (approxX < -105 || approxX > w + 105 || approxY < -105 || approxY > h + 105) continue;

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

      const isLocust = tile >= 3 && tile <= 5;
      const midAlong = isLocust ? 0.5 : 0.28;
      const midW: Vec3 = [O[0] + U[0] * midAlong, O[1] + U[1] * midAlong, O[2] + U[2] * midAlong];
      const z = Math.max(midW[2], 0.06);
      const fade = pointFade(z);
      if (fade <= 0.02) continue;
      const [cx, cy] = projectPx(midW[0], midW[1], z);
      const tipAlong = isLocust ? 0.92 : 0.66;
      const [tx, ty] = projectPx(O[0] + U[0] * tipAlong, O[1] + U[1] * tipAlong, Math.max(O[2] + U[2] * tipAlong, 0.06));
      const [sxP, syP] = projectPx(midW[0] + V[0] * 0.44, midW[1] + V[1] * 0.44, Math.max(midW[2] + V[2] * 0.44, 0.06));
      const axisA = Math.hypot(tx - cx, ty - cy);
      const axisB = Math.hypot(sxP - cx, syP - cy);
      const radPx = Math.max(axisA, axisB);
      const minAxisPx = Math.min(axisA, axisB);
      const blur = blurPxAt(z);

      const splatR = Math.max(cellW * 1.2, radPx * 1.02 + Math.min(34, blur * 0.65));
      const splatOp = clamp((radPx / (radPx + blur * 0.3)) * 0.6 * fade, 0.18, 0.6);
      splatDisc(cx, cy, splatR, splatOp);

      if (cx < -radPx * 0.35 || cx > w + radPx * 0.35 || cy < -radPx * 0.35 || cy > h + radPx * 0.35) continue;
      if (radPx < 6.5) continue;

      const parentTwig = leafParentTwig[gLeafIdx];
      leafCands.push({
        instIdx: ii,
        gLeafIdx,
        parentTwig,
        shootRoot: findShootAnchor(parentTwig),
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

  // two separable 3-tap box blur passes -> soft shadow density field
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
  const globalSoftness = Math.max(smoothstep(10, 32, minBlur), grazeSoft * 0.85);

  await yieldTask();
  if (isDead?.()) return null;

  // =========================================================================
  // SLICE 2: Curate Connected Leaf Sprays & Trace Mandatory Ancestor Chains
  // =========================================================================
  for (const lf of leafCands) {
    lf.occ = sampleOcc(occMass, lf.cx, lf.cy);
    const probeR = Math.max(cellW * 1.4, lf.radPx * 1.38);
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
    lf.edgeContrast = Math.max(0, 0.90 - minNeigh);
    const relSharp = 1 / (1 + Math.max(0, lf.blur - minBlur * 0.8) / 8);
    const sizeScore = smoothstep(8.0, 24, lf.radPx) * (1 - 0.26 * smoothstep(56, 110, lf.radPx));
    const aspectRatio = lf.radPx / Math.max(lf.minAxisPx, 0.5);
    const faceOn = smoothstep(0.24, 0.58, lf.minAxisPx / Math.max(lf.radPx, 1)) * (1 - smoothstep(2.4, 3.4, aspectRatio));
    const isolatedBonus = lf.occ < 0.45 && maxNeigh < 0.55 ? 0.28 : 0;
    lf.score =
      relSharp * 1.50 +
      lf.edgeContrast * 1.55 +
      sizeScore * 0.72 +
      faceOn * 0.85 +
      isolatedBonus +
      (r() - 0.5) * 0.14;
  }

  leafCands.sort((a, b) => b.score - a.score);

  const placedT1: { x: number; y: number; r: number }[] = [];
  const placedT2: { x: number; y: number; r: number }[] = [];
  const tier1: LeafCand[] = [];
  const tier2: LeafCand[] = [];
  const selectedShoots = new Set<number>();

  // keep dreamy grazing morning scenes (high grazeSoft) airy & restrained
  const maxTier1 = Math.round((mobile ? 34 : 56) * (1 - 0.52 * globalSoftness));
  const maxTier2 = Math.round((mobile ? 20 : 34) * (1 - 0.35 * grazeSoft));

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

  const maxAspect = grazeSoft > 0.35 ? 2.65 : 2.95;
  const shootKeyOf = (lf: LeafCand) => lf.instIdx * 1_000_000 + lf.shootRoot;

  // Pass 0 selects leading focal sprays; Pass 1 adds opposite-paired companions on those exact shoots
  for (let pass = 0; pass < 2; pass++) {
    for (const lf of leafCands) {
      if (tier1.length >= maxTier1) break;
      const ar = lf.radPx / Math.max(lf.minAxisPx, 0.5);
      if (lf.minAxisPx < 5.2 || ar > maxAspect) continue;
      if (lf.radPx < 9.0 || lf.radPx > 125 || lf.blur >= Math.max(15, minBlur * 1.95)) continue;
      if (lf.parentTwig < 0) continue;
      const sk = shootKeyOf(lf);
      const isCompanion = selectedShoots.has(sk);
      if (pass === 1 && !isCompanion) continue;
      const spacing = isCompanion ? 0.40 : lf.edgeContrast > 0.42 ? 0.50 : 0.64;
      if (!isTooClose(placedT1, lf.cx, lf.cy, lf.radPx, spacing)) {
        tier1.push(lf);
        placedT1.push({ x: lf.cx, y: lf.cy, r: lf.radPx });
        selectedShoots.add(sk);
      }
    }
  }

  // Tier 2 softer overlapping mid-depth leaves (100% connected via ancestor walk too)
  const qCols = 4;
  const qRows = 2;
  const qCap2 = Math.ceil(maxTier2 / (qCols * qRows)) + 2;
  const qCount2 = new Uint8Array(qCols * qRows);
  for (const lf of leafCands) {
    if (tier2.length >= maxTier2) break;
    if (lf.parentTwig < 0) continue;
    const ar = lf.radPx / Math.max(lf.minAxisPx, 0.5);
    if (lf.minAxisPx < 5.0 || ar > maxAspect) continue;
    if (lf.radPx < 9.0 || lf.radPx > 130 || lf.blur >= Math.max(36, minBlur * 4.2)) continue;
    // keep soft mid-depth leaves cleanly inside the frame so no stray edge fragments appear
    if (lf.cx < 10 || lf.cx > w - 10 || lf.cy < 10 || lf.cy > h - 10) continue;
    const qi =
      clamp(Math.floor((lf.cx / w) * qCols), 0, qCols - 1) +
      clamp(Math.floor((lf.cy / h) * qRows), 0, qRows - 1) * qCols;
    if (
      qCount2[qi] < qCap2 &&
      !isTooClose(placedT1, lf.cx, lf.cy, lf.radPx, 0.44) &&
      !isTooClose(placedT2, lf.cx, lf.cy, lf.radPx, 0.64)
    ) {
      tier2.push(lf);
      placedT2.push({ x: lf.cx, y: lf.cy, r: lf.radPx });
      qCount2[qi]++;
    }
  }

  // STRICT CONNECTED-TREE WALK:
  // Mark every ancestor twig segment from EVERY drawn leaf back to the entering limb/frame edge.
  const requiredWood = new Map<number, number>(); // twigKey -> best tier (1 or 2)
  const leafPetioleSegs = new Map<LeafCand, ProjTwig[]>();

  const traceLeafAncestors = (lf: LeafCand, tier: number) => {
    const petSegs: ProjTwig[] = [];
    let cur = lf.parentTwig;
    let outsideRun = 0;
    let steps = 0;
    while (cur >= 0 && steps < 96) {
      steps++;
      const tw = getProjTwig(lf.instIdx, cur);
      if (!tw || Math.max(tw.fA, tw.fB) <= 0.01) break;
      if (tw.order === 5) {
        petSegs.push(tw);
      } else {
        const k = twigKey(lf.instIdx, cur);
        const prev = requiredWood.get(k);
        if (prev === undefined || tier < prev) requiredWood.set(k, tier);
      }
      if (!tw.inView) {
        outsideRun++;
        if (outsideRun >= 2) break;
      } else {
        outsideRun = 0;
      }
      cur = tw.parent;
    }
    petSegs.reverse();
    leafPetioleSegs.set(lf, petSegs);
  };

  for (const lf of tier1) traceLeafAncestors(lf, 1);
  for (const lf of tier2) traceLeafAncestors(lf, 2);

  // Include prominent primary framing limbs traced continuously back to the frame edge
  for (const sk of structuralKeys) {
    const tw = twigCache.get(sk);
    if (!tw || tw.order === 0) continue;
    let cur = tw.gIdx;
    let outsideRun = 0;
    let steps = 0;
    while (cur >= 0 && steps < 48) {
      steps++;
      const seg = getProjTwig(tw.instIdx, cur);
      if (!seg || Math.max(seg.fA, seg.fB) <= 0.01 || seg.order === 0) break;
      const k = twigKey(tw.instIdx, cur);
      if (!requiredWood.has(k)) requiredWood.set(k, 3);
      if (!seg.inView) {
        outsideRun++;
        if (outsideRun >= 2) break;
      } else {
        outsideRun = 0;
      }
      cur = seg.parent;
    }
  }

  await yieldTask();
  if (isDead?.()) return null;

  // =========================================================================
  // SLICE 3: Assemble Continuous Connected Wood Chains & Draw Stages 1-2
  //          (Limbs 0-650ms -> Branches/Twigs 340-1060ms)
  // =========================================================================
  const childMap = new Map<number, number[]>();
  for (const k of requiredWood.keys()) {
    const tw = twigCache.get(k);
    if (!tw || tw.parent < 0) continue;
    const pk = twigKey(tw.instIdx, tw.parent);
    if (!requiredWood.has(pk)) continue;
    let arr = childMap.get(pk);
    if (!arr) {
      arr = [];
      childMap.set(pk, arr);
    }
    arr.push(k);
  }

  type WoodChain = {
    instIdx: number;
    order: number;
    tier: number;
    segs: ProjTwig[];
    parentEndKey: number;
    maxR: number;
    avgZ: number;
    avgBlur: number;
    avgContrast: number;
    lenPx: number;
    startAt: number;
    endAt: number;
  };

  const woodChains: WoodChain[] = [];
  const visited = new Set<number>();

  const starts: number[] = [];
  for (const k of requiredWood.keys()) {
    const tw = twigCache.get(k)!;
    const pk = tw.parent >= 0 ? twigKey(tw.instIdx, tw.parent) : -1;
    const pTw = pk >= 0 && requiredWood.has(pk) ? twigCache.get(pk)! : null;
    if (!pTw || pTw.order !== tw.order) {
      starts.push(k);
    } else {
      const sibs = childMap.get(pk) ?? [];
      const sameOrderSibs = sibs.filter((sk) => twigCache.get(sk)?.order === pTw.order);
      if (sameOrderSibs.length > 1) starts.push(k);
    }
  }

  starts.sort((a, b) => twigCache.get(a)!.order - twigCache.get(b)!.order || a - b);

  for (const startKey of starts) {
    if (visited.has(startKey)) continue;
    const first = twigCache.get(startKey)!;
    const segs: ProjTwig[] = [first];
    visited.add(startKey);
    let tier = requiredWood.get(startKey) ?? 3;
    let curKey = startKey;

    while (true) {
      const kids = childMap.get(curKey);
      if (!kids || kids.length === 0) break;
      const sameOrder = kids.filter((ck) => !visited.has(ck) && twigCache.get(ck)?.order === first.order);
      if (sameOrder.length !== 1) break;
      const nextKey = sameOrder[0];
      visited.add(nextKey);
      segs.push(twigCache.get(nextKey)!);
      const t = requiredWood.get(nextKey) ?? 3;
      if (t < tier) tier = t;
      curKey = nextKey;
    }

    let maxR = 0;
    let zSum = 0;
    let bSum = 0;
    let cSum = 0;
    let lenPx = 0;
    let anyVisible = false;
    for (const s of segs) {
      if (s.rA > maxR) maxR = s.rA;
      if (s.rB > maxR) maxR = s.rB;
      zSum += (s.zA + s.zB) * 0.5;
      bSum += (s.bA + s.bB) * 0.5;
      cSum += (s.cA + s.cB) * 0.5;
      lenPx += s.lenPx;
      if (s.inView) anyVisible = true;
    }
    if (!anyVisible || lenPx < 1.2) continue;

    const pk = first.parent >= 0 ? twigKey(first.instIdx, first.parent) : -1;
    woodChains.push({
      instIdx: first.instIdx,
      order: first.order,
      tier,
      segs,
      parentEndKey: requiredWood.has(pk) ? pk : -1,
      maxR,
      avgZ: zSum / segs.length,
      avgBlur: bSum / segs.length,
      avgContrast: cSum / segs.length,
      lenPx,
      startAt: 0,
      endAt: 0,
    });
  }

  const segArrival = new Map<number, number>();
  const sunAng = Math.atan2(-kVec[1], kVec[0]);
  const grazeAtten = 1 - 0.52 * grazeSoft;

  woodChains.sort((a, b) => a.order - b.order || b.maxR - a.maxR);

  let limbCount = 0;
  let branchCount = 0;
  let twigCount = 0;

  for (const chain of woodChains) {
    const parentTime = chain.parentEndKey >= 0 ? segArrival.get(chain.parentEndKey) : undefined;
    const isLimb = chain.order <= 1 || chain.maxR >= 5.2;
    const isMedBranch = !isLimb && chain.order === 2;
    const isFineTwig = !isLimb && !isMedBranch;

    let startAt: number;
    let dur: number;
    if (isLimb) {
      startAt = parentTime !== undefined ? Math.min(340, parentTime - 35) : Math.min(260, limbCount * 40);
      dur = clamp(180 + chain.lenPx * 0.52, 180, 360);
      limbCount++;
    } else if (isMedBranch) {
      startAt = parentTime !== undefined ? clamp(parentTime - 28, 180, 560) : 220 + (branchCount % 12) * 32;
      dur = clamp(115 + chain.lenPx * 0.58, 115, 250);
      branchCount++;
    } else {
      startAt = parentTime !== undefined ? clamp(parentTime - 24, 340, 880) : 400 + (twigCount % 18) * 28;
      dur = clamp(68 + chain.lenPx * 0.68, 68, 180);
      twigCount++;
    }
    chain.startAt = Math.max(0, startAt);
    chain.endAt = chain.startAt + dur;

    let accLen = 0;
    const totalLen = Math.max(1, chain.lenPx);
    for (const seg of chain.segs) {
      accLen += seg.lenPx;
      segArrival.set(twigKey(chain.instIdx, seg.gIdx), chain.startAt + (accLen / totalLen) * dur);
    }

    const nodes: { x: number; y: number; r: number; fade: number; contrast: number }[] = [
      { x: chain.segs[0].ax, y: chain.segs[0].ay, r: chain.segs[0].rA, fade: chain.segs[0].fA, contrast: chain.segs[0].cA },
    ];
    for (const seg of chain.segs) {
      nodes.push({ x: seg.bx, y: seg.by, r: seg.rB, fade: seg.fB, contrast: seg.cB });
    }

    const avgBlurM = chain.avgBlur / Math.max(ppm, 1);
    const blurF = smoothstep(0.012, 0.030, avgBlurM);
    const cScale = smoothstep(0.18, 0.90, chain.avgContrast);
    const supportsT1 = chain.tier === 1;
    const supportsT2 = chain.tier === 2;
    const fadeF = nodes[0].fade;

    if (isLimb) {
      // Broad structural limb: smooth tapered cotton-paper wash clipped to the limb silhouette,
      // with natural collar taper at parent forks so joints flow cleanly without overlapping tape ends
      const n = nodes.length;
      const hasForkBase = chain.parentEndKey >= 0;
      const leftPts: Pt[] = [];
      const rightPts: Pt[] = [];
      const shadowEdge: Point[] = [];
      const litEdge: Point[] = [];
      const sideSign = r() < 0.5 ? 1 : -1;

      for (let i = 0; i < n; i++) {
        const prev = nodes[Math.max(0, i - 1)];
        const next = nodes[Math.min(n - 1, i + 1)];
        const dx = next.x - prev.x;
        const dy = next.y - prev.y;
        const l = Math.hypot(dx, dy) || 1;
        const nx = -dy / l;
        const ny = dx / l;
        const forkPinch = hasForkBase && i === 0 ? 0.35 : hasForkBase && i === 1 ? 0.82 : 1;
        const rad = clamp(nodes[i].r * 0.92 * forkPinch, 1.2 * sc, 20 * sc);
        leftPts.push({ x: nodes[i].x + nx * rad, y: nodes[i].y + ny * rad });
        rightPts.push({ x: nodes[i].x - nx * rad, y: nodes[i].y - ny * rad });
        const pEdge = clamp((0.88 - 0.28 * (i / Math.max(1, n - 1))) * (hasForkBase && i === 0 ? 0.45 : 1), 0.30, 0.94);
        shadowEdge.push({ x: nodes[i].x + nx * rad * 0.86 * sideSign, y: nodes[i].y + ny * rad * 0.86 * sideSign, p: pEdge });
        if (!hasForkBase || i >= 1) {
          litEdge.push({ x: nodes[i].x - nx * rad * 0.82 * sideSign, y: nodes[i].y - ny * rad * 0.82 * sideSign, p: pEdge * 0.58 });
        }
      }

      const limbPoly = [...leftPts, ...rightPts.reverse()];
      const p0 = nodes[0];
      const pLast = nodes[n - 1];
      const limbAng = Math.atan2(pLast.y - p0.y, pLast.x - p0.x);
      const midN = nodes[n >> 1];
      const perpX = -Math.sin(limbAng) * chain.maxR * sideSign;
      const perpY = Math.cos(limbAng) * chain.maxR * sideSign;

      const washDensity =
        blurF > 0.45 && !supportsT1
          ? clamp(0.10 + 0.11 * cScale, 0.08, 0.20) * fadeF * grazeAtten
          : clamp(0.16 + 0.16 * cScale * (1 - blurF * 0.42), 0.12, 0.30) * fadeF * grazeAtten;
      addWash(
        {
          poly: limbPoly,
          angle: limbAng + (r() - 0.5) * 0.16,
          from: { x: midN.x - perpX, y: midN.y - perpY },
          to: { x: midN.x + perpX, y: midN.y + perpY },
          density: washDensity,
          seed: nextSeed(),
        },
        chain.startAt,
        dur * 0.95,
      );

      // Soft grazing or deeply blurred limbs stay velvety wash-only; sharp limbs get sculptural contour accents
      if ((blurF < 0.62 || supportsT1) && grazeSoft < 0.68) {
        const sharpGain = (1 - blurF * 0.48) * (0.52 + 0.48 * cScale) * grazeAtten;
        addStroke(shadowEdge, chain.startAt + 18, dur * 0.92, {
          width: sw(clamp(1.18 + chain.maxR * 0.08, 1.25, 2.05)),
          tone: Math.max(supportsT1 ? 0.54 * grazeAtten : 0.36 * grazeAtten, 0.90 * sharpGain) * fadeF,
          jitter: 0.22,
          taperIn: hasForkBase ? 14 : 8,
          taperOut: 14,
          heavyLand: !hasForkBase,
          step: 2.0,
        });
        if (chain.maxR >= 4.5 && blurF < 0.48 && litEdge.length >= 2) {
          addStroke(litEdge, chain.startAt + 48, dur * 0.78, {
            width: sw(clamp(0.90 + chain.maxR * 0.035, 0.90, 1.32)),
            tone: Math.max(supportsT1 ? 0.34 * grazeAtten : 0.24 * grazeAtten, 0.48 * sharpGain) * fadeF,
            jitter: 0.24,
            taperIn: 14,
            taperOut: 16,
            bare: true,
            step: 2.4,
          });
        }
      }
      continue;
    }

    // Secondary branches, tertiaries & leafy shoots: continuous tapered organic graphite line
    const pts: Point[] = nodes.map((nd, i) => ({
      x: nd.x,
      y: nd.y,
      p: clamp(0.86 - 0.34 * (i / Math.max(1, nodes.length - 1)) + (r() - 0.5) * 0.05, 0.36, 0.94),
    }));

    const baseWidth = isMedBranch
      ? sw(clamp(chain.maxR * 1.15, 1.4, 3.0))
      : sw(clamp(chain.maxR * 1.02, 1.02, 1.9));

    const minTone = (supportsT1 ? 0.60 : supportsT2 ? 0.40 : 0.28) * grazeAtten;
    const rawTone = (isFineTwig ? 0.80 : 0.86) * (0.42 + 0.58 * cScale) * (1 - blurF * 0.32) * grazeAtten;
    const toneVal = Math.max(minTone, rawTone) * fadeF;

    addStroke(pts, chain.startAt, dur, {
      width: baseWidth,
      tone: toneVal,
      jitter: isFineTwig ? 0.14 : 0.18,
      taperIn: 3.5,
      taperOut: 6.5,
      heavyLand: isMedBranch && grazeSoft < 0.5,
      bare: (isFineTwig && !supportsT1) || grazeSoft > 0.5,
      step: 2.0,
    });
  }

  await yieldTask();
  if (isDead?.()) return null;

  // =========================================================================
  // SLICE 4: Draw Connected Petioles + Leaves + Velvety Leaf-Silhouette Washes
  //          (Leaves 640 - 1660 ms, Inner-Blade Tonal Washes 1180 - 2100 ms)
  // =========================================================================
  const projectLeafPt = (lf: LeafCand, cx: number, cy: number): [number, number] => {
    const isLocust = lf.tile >= 3 && lf.tile <= 5;
    const sPivot = isLocust ? 0 : SINUS_V;
    const sy = cy - sPivot;
    const k = lf.curve;
    let along = sy;
    let across = 0;
    let sk = 0;
    let ck = 1;
    if (Math.abs(k) > 1e-3) {
      const ks = k * sy;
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

  const sweepKey = (lf: LeafCand) => (lf.cx / w) * 0.60 + (lf.cy / h) * 0.40;
  tier1.sort((a, b) => sweepKey(a) - sweepKey(b));
  tier2.sort((a, b) => sweepKey(a) - sweepKey(b));

  // Queue of exact leaf-silhouette washes to lay in smoothly during Stage 4 (1180 - 2080 ms)
  const leafWashes: { poly: Pt[]; from: Pt; to: Pt; density: number; ang: number; order: number }[] = [];

  const drawLeafWithPetiole = (lf: LeafCand, baseAt: number, detailed: boolean) => {
    const isLocust = lf.tile >= 3 && lf.tile <= 5;
    const isLinden = lf.tile === TILE.linden;
    const sharpF = (1 - smoothstep(7, 30, lf.blur) * 0.34) * grazeAtten;
    const petSegs = leafPetioleSegs.get(lf) ?? [];

    let parentArr = baseAt - 55;
    if (petSegs.length > 0 && petSegs[0].parent >= 0) {
      const a = segArrival.get(twigKey(lf.instIdx, petSegs[0].parent));
      if (a !== undefined) parentArr = Math.max(baseAt - 85, a - 12);
    } else if (lf.parentTwig >= 0) {
      const a = segArrival.get(twigKey(lf.instIdx, lf.parentTwig));
      if (a !== undefined) parentArr = Math.max(baseAt - 55, a - 10);
    }

    const petAt = clamp(parentArr, detailed ? 480 : 720, detailed ? 1400 : 1520);
    const petDur = detailed ? 54 : 44;

    // 1. Exact curved 3D petiole straight from shoot node -> mid -> blade sinus
    if (petSegs.length > 0) {
      const petPts: Point[] = [{ x: petSegs[0].ax, y: petSegs[0].ay, p: 0.88 }];
      for (let i = 0; i < petSegs.length; i++) {
        const s = petSegs[i];
        petPts.push({ x: s.bx, y: s.by, p: i === petSegs.length - 1 ? 0.78 : 0.72 });
      }
      const avgPetR = petSegs.reduce((acc, s) => acc + (s.rA + s.rB) * 0.5, 0) / petSegs.length;
      addStroke(petPts, petAt, petDur, {
        width: sw(detailed ? clamp(avgPetR * 0.82, 0.96, 1.45) : clamp(avgPetR * 0.72, 0.85, 1.22)),
        tone: (detailed ? 0.88 : 0.54) * Math.max(0.62, sharpF) * lf.fade,
        jitter: 0.11,
        taperIn: 2,
        taperOut: 3,
        smooth: true,
        heavyLand: detailed && grazeSoft < 0.5,
        bare: !detailed || grazeSoft > 0.5,
        step: 1.9,
      });
    }

    const leafAt = petAt + Math.round(petDur * 0.65);

    // 2. Honey locust pinnate frond (garden tone)
    if (isLocust) {
      const rachis: Point[] = [];
      for (let i = 0; i <= 8; i++) {
        const [x, y] = projectLeafPt(lf, 0, i / 8);
        rachis.push({ x, y, p: 0.82 - 0.34 * (i / 8) });
      }
      addStroke(rachis, leafAt, detailed ? 105 : 75, {
        width: sw(detailed ? 1.15 : 0.92),
        tone: (detailed ? 0.84 : 0.52) * sharpF * lf.fade,
        jitter: 0.14,
        taperIn: 2.5,
        taperOut: 6,
        bare: !detailed,
        step: 2.2,
      });
      const pairs = detailed ? 6 : 4;
      for (let i = 0; i < pairs; i++) {
        const cy = 0.15 + (i / (pairs - 1)) * 0.76;
        const size = 1 - 0.45 * Math.abs(cy - 0.45);
        for (const sgn of [-1, 1]) {
          const [x0, y0] = projectLeafPt(lf, sgn * 0.02, cy);
          const [x1, y1] = projectLeafPt(lf, sgn * 0.24 * size, cy + 0.06);
          addStroke(
            [
              { x: x0, y: y0, p: 0.76 },
              { x: x1, y: y1, p: 0.44 },
            ],
            leafAt + 18 + i * 8,
            36,
            {
              width: sw(detailed ? 0.98 : 0.82),
              tone: (detailed ? 0.74 : 0.48) * sharpF * lf.fade,
              jitter: 0.1,
              taperIn: 2,
              taperOut: 3,
              smooth: false,
              bare: true,
              step: 2.4,
            },
          );
        }
      }
      return;
    }

    // 3. Silky 64-point Norway maple (4 organic variants) or littleleaf linden blade contour
    const variant = mapleVariantOf(lf.tile);
    const rawContour = isLinden
      ? detailed
        ? LINDEN_FULL
        : LINDEN_SOFT
      : detailed
        ? MAPLE_FULL[variant]
        : MAPLE_SOFT[variant];

    const flip = r() < 0.5;
    const contour = flip ? [...rawContour].reverse() : rawContour;
    const pts: Point[] = [];
    const wobblePh = r() * Math.PI * 2;
    for (let i = 0; i < contour.length; i++) {
      const tp = contour[i];
      const wMul = 1 + 0.022 * Math.sin(i * 0.48 + wobblePh);
      const cx = tp.cx * wMul;
      const cy = SINUS_V + (tp.cy - SINUS_V) * wMul;
      const [x, y] = projectLeafPt(lf, cx, cy);
      const pr = clamp(tp.p * (detailed ? 0.92 : 0.72) + (r() - 0.5) * 0.07, 0.30, 0.96);
      pts.push({ x, y, p: pr });
    }

    const dur = detailed ? clamp(86 + lf.radPx * 1.65, 90, 165) : clamp(64 + lf.radPx * 1.1, 68, 118);
    addStroke(pts, leafAt, dur, {
      width: sw(detailed ? clamp(0.92 + lf.radPx * 0.011, 0.96, 1.34) : clamp(0.86 + lf.radPx * 0.008, 0.88, 1.14)),
      tone: (detailed ? 0.90 : 0.48) * Math.max(0.58, sharpF) * lf.fade * (0.92 + r() * 0.16),
      jitter: detailed ? 0.12 : 0.18,
      taperIn: detailed ? 3 : 6,
      taperOut: detailed ? 5 : 9,
      // Catmull-Rom smooth curves through 64 dense points -> silky organic sinuses & crisp lobe points
      smooth: true,
      heavyLand: detailed && grazeSoft < 0.5,
      bare: !detailed || grazeSoft > 0.5,
      step: detailed ? 1.8 : 2.3,
    });

    // 4. Delicate curved palmate veins radiating from the exact sinus into the lobes
    if (!isLinden && lf.radPx >= (detailed ? 11 : 17)) {
      const veinCount = !detailed ? 1 : lf.radPx >= 24 ? 5 : lf.radPx >= 15.5 ? 3 : 1;
      for (let v = 0; v < veinCount; v++) {
        const [a, m, b] = MAPLE_VEINS[v];
        const lenK = 0.86 + r() * 0.20;
        const [x0, y0] = projectLeafPt(lf, a.cx, a.cy);
        const [xm, ym] = projectLeafPt(lf, m.cx * lenK, a.cy + (m.cy - a.cy) * lenK);
        const [x1, y1] = projectLeafPt(lf, b.cx * lenK, a.cy + (b.cy - a.cy) * lenK);
        addStroke(
          [
            { x: x0, y: y0, p: a.p },
            { x: xm, y: ym, p: m.p },
            { x: x1, y: y1, p: b.p },
          ],
          leafAt + Math.round(dur * 0.56) + v * 13,
          40,
          {
            width: sw(v >= 3 ? 0.66 : 0.76),
            tone: (detailed ? 0.54 : 0.34) * Math.max(0.62, sharpF) * lf.fade,
            jitter: 0.09,
            taperIn: 1.5,
            taperOut: 4.5,
            bare: true,
            step: 2.2,
          },
        );
      }
    }

    // 5. Velvety side-of-pencil graphite tone wash clipped STRICTLY inside the real leaf silhouette!
    //    Darker inside overlapping clusters (lf.occ), lighter on sunlit solitary leaves -> museum-grade tonal depth
    //    with ZERO hard-edged cut-out blobs spilling into blank paper!
    if (!isLinden && lf.radPx >= 11 && (detailed || lf.occ > 0.36)) {
      const fullContour = MAPLE_FULL[variant];
      const poly: Pt[] = [];
      for (let i = 0; i < fullContour.length; i += 2) {
        const tp = fullContour[i];
        const [x, y] = projectLeafPt(lf, tp.cx, tp.cy);
        poly.push({ x, y });
      }
      // shade naturally from the sunlit upper lobe edge down toward the shaded basal sinus
      const [sx0, sy0] = projectLeafPt(lf, (r() - 0.5) * 0.35, SINUS_V + 0.48);
      const [sx1, sy1] = projectLeafPt(lf, (r() - 0.5) * 0.25, SINUS_V - 0.04);
      const baseDen = detailed ? 0.085 + 0.145 * lf.occ : 0.065 + 0.095 * lf.occ;
      leafWashes.push({
        poly,
        from: { x: sx0, y: sy0 },
        to: { x: sx1, y: sy1 },
        density: clamp(baseDen * lf.fade * (0.85 + 0.15 * grazeAtten), 0.06, 0.24),
        ang: sunAng + (r() - 0.5) * 0.55,
        order: sweepKey(lf) + (r() - 0.5) * 0.12,
      });
    }
  };

  // Foreground crisp maple leaves (640 - 1500 ms)
  const midT1 = tier1.length >> 1;
  for (let idx = 0; idx < tier1.length; idx++) {
    if (idx === midT1 && midT1 > 10) {
      await yieldTask();
      if (isDead?.()) return null;
    }
    const frac = idx / Math.max(1, tier1.length - 1);
    const baseAt = 640 + frac * 760 + (r() - 0.5) * 30;
    drawLeafWithPetiole(tier1[idx], baseAt, true);
  }

  // Softer overlapping mid-depth leaves (860 - 1640 ms)
  for (let idx = 0; idx < tier2.length; idx++) {
    const frac = idx / Math.max(1, tier2.length - 1);
    const baseAt = 860 + frac * 680 + (r() - 0.5) * 30;
    drawLeafWithPetiole(tier2[idx], baseAt, false);
  }

  // Stage 4 (1180 - 2080 ms): Sweep velvety cotton-paper shading into the drawn maple leaf silhouettes
  leafWashes.sort((a, b) => a.order - b.order);
  leafWashes.forEach((lw, idx) => {
    const frac = idx / Math.max(1, leafWashes.length - 1);
    const at = 1180 + frac * 680 + r() * 25;
    addWash(
      {
        poly: lw.poly,
        angle: lw.ang,
        from: lw.from,
        to: lw.to,
        density: lw.density,
        seed: nextSeed(),
      },
      at,
      195,
    );
  });

  let totalDuration = 2050;
  for (const s of strokes) {
    const end = s.step.at + s.step.dur;
    if (end > totalDuration) totalDuration = end;
  }
  for (const ws of washes) {
    const end = ws.step.at + ws.step.dur;
    if (end > totalDuration) totalDuration = end;
  }

  return { width: w, height: h, strokes, washes, totalDuration, phase: light.phase, ink };
}
