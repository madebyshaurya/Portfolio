// Intricate architectural & landscape graphite sketch of the Golden Gate from
// Hawk Hill, projected in the exact same camera frame as the WebGL renderer
// (world.ts + fallback.ts + shaders.ts). Every landmark derives directly from
// world.ts's exported bridge/camera constants and the surveyed Marin headlands
// DEM, so framing changes across any viewport or orientation align automatically.
//
// Drawn in an unmistakable artist's hierarchy (~2.55 s total):
//   1. Two Art Deco towers first (stepped legs, cellular ribs, recessed portal
//      struts, below-deck X-bracing, concrete piers & south fender) [0.00 -> 0.58s]
//   2. Twin soaring main suspension cables & side-span backstays  [0.24 -> 0.86s]
//      -> reads unmistakably as the Golden Gate within the first 0.85 s
//   3. Arched deck, stiffening truss + lattice ticks, Fort Point steel arch &
//      south approach viaduct, and full suspender rhythm          [0.58 -> 1.32s]
//   4. Near Marin headland DEM silhouette, internal slope contours, Franciscan
//      chert rock facets, and foreground coyote brush crest       [1.04 -> 1.66s]
//   5. Delicate 2H far landscape: horizon, layered East Bay hills & Angel Island,
//      Alcatraz, Presidio ridge & treeline, shoreline, SF skyline [1.32 -> 1.94s]
//   6. Horizontal tower reflections, under-deck shadow & ripples  [1.70 -> 2.18s]
//   7. Organic directional hatching & cross-hatching in deep shadow masses
//      (Marin flank, cliff crevices, foreground brush, tower bays)[1.84 -> 2.55s]

import {
  bboxOfStrokes,
  freshSeed,
  rng,
  strokeFromPoints,
  type Box,
  type GraphiteWash,
  type Point,
  type Pt,
  type Stroke,
  type StrokeTiming,
} from "@/components/pencil";
import { placer } from "./fallback";
import { DEM } from "./terrain";
import {
  BR,
  CAM_Z,
  DIP,
  GROUND,
  VIEW_AZ,
  bridgeXY,
  cableZ,
  drop,
  frame,
  ll,
  roadway,
  trussBottom,
} from "./world";

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export type SketchLayer = {
  id: string;
  box: Box;
  strokes: Stroke[];
  steps: StrokeTiming[];
  /** optional gentle tooth override for SVG fallbacks */
  tooth?: readonly [number, number, number];
};

const FAINT_TOOTH = [0.56, 1.14, 0.32] as const;

export type TimedWash = {
  wash: GraphiteWash;
  step: StrokeTiming;
};

export type GoldenGateSketchData = {
  width: number;
  height: number;
  layers: SketchLayer[];
  /** broad side-of-pencil cotton-paper tonal shading passes (Marin flank, brush mass, Presidio trees) */
  washes: TimedWash[];
  totalDuration: number;
};

// ---------------------------------------------------------------------------
// exact terrain & foreground brush silhouettes (matching world.ts & shaders.ts)

let demSmoothed: Float32Array | null = null;
function getDemSmoothed(): Float32Array {
  if (!demSmoothed) {
    const s = atob(DEM.h);
    const nd = DEM.dists.length;
    const nb = DEM.nb;
    const raw = new Float32Array(s.length);
    for (let i = 0; i < s.length; i++) raw[i] = s.charCodeAt(i) * DEM.q;
    // match world.ts's close-range smoothing so near Hawk Hill slopes never staircase
    const out = new Float32Array(raw);
    for (let pass = 0; pass < 5; pass++) {
      const src = pass === 0 ? raw : new Float32Array(out);
      for (let b = 0; b < nb; b++) {
        for (let d = 0; d < 22; d++) {
          const idx = b * nd + d;
          if (src[idx] <= 0) continue;
          let sum = 0;
          let wsum = 0;
          for (let db = -2; db <= 2; db++) {
            const bb = Math.max(0, Math.min(nb - 1, b + db));
            const wb = db === 0 ? 3 : Math.abs(db) === 1 ? 2 : 1;
            for (let dd = -1; dd <= 1; dd++) {
              const di = Math.max(0, Math.min(nd - 1, d + dd));
              const v = src[bb * nd + di];
              if (v <= 0) continue;
              const wt = wb * (dd === 0 ? 2 : 1);
              sum += v * wt;
              wsum += wt;
            }
          }
          if (wsum > 0) out[idx] = sum / wsum;
        }
      }
    }
    demSmoothed = out;
  }
  return demSmoothed;
}

function catmullClamped(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  const v = 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  return Math.max(Math.min(p1, p2), Math.min(Math.max(p1, p2), v));
}

function demHeight(bDeg: number, r: number): number {
  const h = getDemSmoothed();
  const ds = DEM.dists;
  const nd = ds.length;
  const fb = (bDeg - DEM.b0) / DEM.db;
  const ib = Math.max(0, Math.min(DEM.nb - 2, Math.floor(fb)));
  const tb = clamp(fb - ib, 0, 1);
  const at = (b: number, d: number) => h[clamp(b, 0, DEM.nb - 1) * nd + clamp(d, 0, nd - 1)];
  if (r <= ds[0]) {
    const z0 = catmullClamped(at(ib - 1, 0), at(ib, 0), at(ib + 1, 0), at(ib + 2, 0), tb);
    return GROUND + (z0 - GROUND) * (r / ds[0]);
  }
  let lo = 0;
  let hi = nd - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ds[mid] <= r) lo = mid;
    else hi = mid;
  }
  const h00 = at(ib, lo);
  const h10 = at(ib + 1, lo);
  const h01 = at(ib, hi);
  const h11 = at(ib + 1, hi);
  if (h00 <= 0 && h10 <= 0 && h01 <= 0 && h11 <= 0) return 0;
  const td = clamp((r - ds[lo]) / (ds[hi] - ds[lo]), 0, 1);
  const row = (b: number) => catmullClamped(at(b, lo - 1), at(b, lo), at(b, hi), at(b, hi + 1), td);
  const z = catmullClamped(row(ib - 1), row(ib), row(ib + 1), row(ib + 2), tb);
  return z <= 0.4 ? 0 : z;
}

/** maximum elevation angle (deg) and distance (m) of the near Marin headland ridge strictly in front of the bridge */
function nearHeadlandPeak(bDeg: number): { el: number; dist: number } {
  if (bDeg < DEM.b0 || bDeg > DEM.b0 + DEM.db * (DEM.nb - 1)) return { el: -80, dist: 1650 };
  let maxEl = -80;
  let bestR = 1650;
  const ds = DEM.dists;
  for (let i = 0; i < ds.length; i++) {
    const r = ds[i];
    if (r > 1650) break;
    const z = demHeight(bDeg, r);
    if (z <= 1) continue;
    const el = Math.atan((z - drop(r) - CAM_Z) / r) * R2D;
    if (el > maxEl) {
      maxEl = el;
      bestR = r;
    }
  }
  return { el: maxEl, dist: bestR };
}

/** gentle Gaussian smoothing over visible ridge samples */
function smoothRidge(raw: Float32Array, limitY: number): Float32Array {
  const n = raw.length;
  let cur = new Float32Array(raw);
  const next = new Float32Array(n);
  const weights = [1, 3, 5, 6, 5, 3, 1];
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      if (cur[i] >= limitY) {
        next[i] = cur[i];
        continue;
      }
      let sum = 0;
      let wsum = 0;
      for (let k = -3; k <= 3; k++) {
        const j = clamp(i + k, 0, n - 1);
        if (cur[j] < limitY) {
          const wt = weights[k + 3];
          sum += cur[j] * wt;
          wsum += wt;
        }
      }
      next[i] = wsum > 0 ? sum / wsum : cur[i];
    }
    cur = new Float32Array(next);
  }
  return cur;
}

// deterministic GLSL-equivalent noise matching shaders.ts brushTop(b)
function fract(x: number) {
  return x - Math.floor(x);
}
function hash12(px: number, py: number): number {
  let x = fract(px * 0.1031);
  let y = fract(py * 0.1031);
  let z = fract(px * 0.1031);
  const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
  x += d;
  y += d;
  z += d;
  return fract((x + y) * z);
}
function noise2(px: number, py: number): number {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash12(ix, iy);
  const b = hash12(ix + 1, iy);
  const c = hash12(ix, iy + 1);
  const d = hash12(ix + 1, iy + 1);
  return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy;
}
function fbm2(px: number, py: number): number {
  let s = 0;
  let a = 0.5;
  let x = px;
  let y = py;
  for (let i = 0; i < 4; i++) {
    s += a * noise2(x, y);
    x = x * 2.03 + 17.1;
    y = y * 2.03 + 17.1;
    a *= 0.5;
  }
  return s / 0.9375;
}

// ---------------------------------------------------------------------------
// geographic landmark tables (matching world.ts exactly)

const SF_WATERFRONT: readonly [number, number][] = [
  [37.806, -122.402],
  [37.8105, -122.409],
  [37.8105, -122.415],
  [37.808, -122.4215],
  [37.8095, -122.4295],
  [37.8085, -122.435],
  [37.8065, -122.445],
  [37.8045, -122.455],
  [37.8065, -122.465],
  [37.8106, -122.4771],
];

// [lat, lon, height (m), halfWidth (m), taper (0 = box, 1 = pyramid)] matching world.ts TOWERS
const SF_SKYLINE_TOWERS: readonly [number, number, number, number, number][] = [
  [37.7898, -122.3969, 326, 26, 0.25], // Salesforce Tower
  [37.7952, -122.4028, 260, 24, 0.92], // Transamerica Pyramid
  [37.7898, -122.3952, 245, 20, 0.15], // 181 Fremont
  [37.792, -122.4036, 237, 28, 0.05], // 555 California
  [37.7915, -122.399, 212, 22, 0.1], // 345 California
  [37.7905, -122.3962, 197, 21, 0.0], // Millennium Tower
  [37.7865, -122.392, 195, 22, 0.0], // One Rincon Hill
  [37.7855, -122.3895, 185, 21, 0.0], // Harrison
  [37.787, -122.3935, 180, 22, 0.0], // 399 Fremont
  [37.7935, -122.3965, 175, 24, 0.0], // One Embarcadero
  [37.7945, -122.3995, 172, 22, 0.0], // Embarcadero Center
  [37.7885, -122.4, 168, 23, 0.0], // 505 Montgomery
  [37.7928, -122.4012, 165, 21, 0.0], // 580 California
  [37.791, -122.4015, 158, 22, 0.0], // One Bush
  [37.7925, -122.3945, 150, 22, 0.0], // Embarcadero Four
  [37.788, -122.3978, 154, 21, 0.0], // 535 Mission
  [37.7908, -122.4048, 145, 20, 0.0], // Russ Building
  [37.8024, -122.4058, 128, 9, 0.15], // Coit Tower atop Telegraph Hill
];

// exact East Bay hill field from world.ts (additive Gaussians including broad 4 km foothill bases)
const EAST_BAY_HILLS: readonly [number, number, number, number][] = [
  [37.925, -122.29, 300, 1700],
  [37.897, -122.25, 430, 1600],
  [37.879, -122.233, 480, 1500],
  [37.857, -122.222, 440, 1500],
  [37.836, -122.205, 420, 1500],
  [37.815, -122.188, 440, 1500],
  [37.795, -122.168, 440, 1500],
  [37.773, -122.148, 390, 1600],
  [37.75, -122.128, 340, 1700],
  [37.715, -122.105, 360, 2100],
  [37.675, -122.075, 390, 2400],
  [37.86, -122.17, 300, 4000],
  [37.8, -122.12, 300, 4000],
  [37.72, -122.06, 350, 4800],
];

const SF_HILLS: readonly [number, number, number, number][] = [
  [37.8024, -122.4058, 70, 230], // Telegraph Hill
  [37.8005, -122.4185, 75, 350], // Russian Hill
  [37.7925, -122.4155, 85, 380], // Nob Hill
  [37.792, -122.436, 90, 800], // Pacific Heights
  [37.798, -122.466, 85, 900], // Presidio
  [37.792, -122.478, 70, 600], // Presidio bluffs
  [37.7544, -122.4477, 255, 900], // Twin Peaks
  [37.758, -122.458, 245, 600], // Mt Sutro
];

/** tower leg width along the bridge axis (m), matching shaders.ts legW(z) */
function legWidthAt(z: number): number {
  return z < 72 ? 16.2 : z < 114 ? 13.8 : z < 152 ? 11.6 : z < 188 ? 9.6 : 7.8;
}

/** tower leg thickness across the bridge (m), matching shaders.ts legA(z) */
function legDepthAt(z: number): number {
  return z < 72 ? 9.8 : z < 114 ? 8.6 : z < 152 ? 7.5 : z < 188 ? 6.4 : 5.4;
}

/** Art Deco portal strut vertical bands [zLo, zHi] above deck, matching shaders.ts */
const PORTAL_STRUTS: readonly [number, number][] = [
  [217.5, 224.0],
  [184.5, 191.0],
  [147.5, 155.0],
  [109.0, 117.5],
];

/**
 * Generates the intricate Golden Gate architectural & landscape pencil sketch
 * for a box of size `width x height` CSS pixels. Built once per viewport size.
 */
export function buildGoldenGateSketch(width: number, height: number, seed?: number): GoldenGateSketchData {
  const w = Math.max(60, width);
  const h = Math.max(60, height);
  const aspect = w / h;
  const compact = w < 640;
  const r = rng(seed ?? freshSeed());
  const nextSeed = () => (r() * 0xffffffff) >>> 0;

  // exact camera projection shared with world.ts & fallback.ts
  const at = placer(aspect);
  const fr = frame(w, h, 2.2);
  const halfW = Math.atan(w / 2 / fr.f);
  const halfV = Math.atan(h / 2 / fr.f);
  const brushBase = fr.pitch - (w < h ? 0.9 : 0.88) * halfV;
  const azMin = VIEW_AZ - halfW * R2D - 2;
  const azMax = VIEW_AZ + halfW * R2D + 2;

  // responsive graphite weight so mobile (390px), laptop (1440px) & ultra-wide (1920px) stay refined
  const sc = clamp(Math.sqrt((w * h) / (1440 * 576)), 0.72, 1.15);
  const sw = (px: number) => px * sc;

  const projectAzEl = (az: number, el: number): [number, number] => {
    const [fx, fy] = at(az, el);
    return [fx * w, fy * h];
  };

  /** projects a 3D world point (m, east/north/up from sea level) to CSS pixels */
  const projectWorld = (x: number, y: number, z: number, withDrop = false): [number, number] => {
    const dist = Math.hypot(x, y);
    const az = Math.atan2(x, y) * R2D;
    const dz = (withDrop ? z - drop(dist) : z) - CAM_Z;
    const el = Math.atan2(dz, dist) * R2D;
    return projectAzEl(az, el);
  };

  /** projects a point in bridge coordinates (s along north+, n across east+, z m up) */
  const projectBridge = (s: number, n: number, z: number): [number, number] => {
    const [x, y] = bridgeXY(s, n);
    return projectWorld(x, y, z, false);
  };

  // foreground brush skyline matching shaders.ts brushTop(b)
  const brushEl = (azDeg: number): number => {
    const b = azDeg * D2R;
    const x = (b - fr.yaw) / halfW;
    const slope = 3.6 + (-4.4 - 3.6) * smoothstep(-1.05, 0.35, x);
    return (
      brushBase * R2D +
      slope +
      1.35 * (fbm2(azDeg * 0.14, 3.1) - 0.5) +
      0.38 * (noise2(azDeg * 0.52, 5.4) - 0.5)
    );
  };

  // pre-sample occlusion silhouettes along screen x so behind-the-hill strokes clip seamlessly
  const COLS = 160;
  const rawHeadY = new Float32Array(COLS + 1);
  const headDist = new Float32Array(COLS + 1);
  const brushY = new Float32Array(COLS + 1);
  const horizonY = projectAzEl(VIEW_AZ, -DIP * R2D)[1];

  for (let i = 0; i <= COLS; i++) {
    const frac = i / COLS;
    const dx = (frac - 0.5) * w;
    const az = VIEW_AZ + Math.atan(dx / fr.f) * R2D;
    const pk = nearHeadlandPeak(az);
    rawHeadY[i] = pk.el > -70 ? projectAzEl(az, pk.el)[1] : h + 40;
    headDist[i] = pk.dist;
    brushY[i] = projectAzEl(az, brushEl(az))[1];
  }
  const headY = smoothRidge(rawHeadY, h + 20);

  const sampleCurveAtX = (arr: Float32Array, sx: number): number => {
    const u = clamp(sx / w, 0, 1) * COLS;
    const i = Math.min(COLS - 1, Math.floor(u));
    const frac = u - i;
    return arr[i] + (arr[i + 1] - arr[i]) * frac;
  };
  const hillAt = (sx: number) => sampleCurveAtX(headY, sx);
  const brushAt = (sx: number) => sampleCurveAtX(brushY, sx);
  const fgTopAt = (sx: number) => Math.min(hillAt(sx), brushAt(sx));
  const onHill = (sx: number) => hillAt(sx) < brushAt(sx) - 4 && hillAt(sx) < h - 6;
  const slopeAt = (arr: Float32Array, sx: number) => (sampleCurveAtX(arr, sx + 6) - sampleCurveAtX(arr, sx - 6)) / 12;

  /** clips a polyline to the viewport and above an optional foreground silhouette */
  const clipRuns = (pts: Point[], maxY?: (x: number) => number): Point[][] => {
    const runs: Point[][] = [];
    let cur: Point[] = [];
    for (const pt of pts) {
      const inX = pt.x >= -14 && pt.x <= w + 14;
      const inY = pt.y >= -14 && pt.y <= h + 14;
      const visible = inX && inY && (!maxY || pt.y <= maxY(pt.x) + 1.5);
      if (visible) {
        cur.push(pt);
      } else if (cur.length >= 2) {
        runs.push(cur);
        cur = [];
      } else {
        cur = [];
      }
    }
    if (cur.length >= 2) runs.push(cur);
    return runs;
  };

  /** the longest stretch of a polyline whose points all satisfy `keep` */
  const longestRun = (pts: Point[], keep: (x: number, y: number) => boolean): Point[] => {
    let best: Point[] = [];
    let cur: Point[] = [];
    for (const pt of pts) {
      if (keep(pt.x, pt.y)) cur.push(pt);
      else cur = [];
      if (cur.length > best.length) best = cur;
    }
    return best;
  };

  type Entry = { stroke: Stroke; at: number; dur: number };
  const makeLayer = (id: string, entries: Entry[], tooth?: SketchLayer["tooth"]): SketchLayer | null => {
    if (!entries.length) return null;
    const strokes = entries.map((e) => e.stroke);
    const steps = entries.map((e) => ({ at: e.at, dur: e.dur }));
    return { id, box: bboxOfStrokes(strokes, 8), strokes, steps, ...(tooth ? { tooth } : {}) };
  };

  const addStroke = (
    list: Entry[],
    pts: Point[],
    at: number,
    dur: number,
    opts: {
      width: number;
      tone: number;
      jitter?: number;
      taperIn?: number;
      taperOut?: number;
      smooth?: boolean;
      heavyLand?: boolean;
      step?: number;
    },
  ) => {
    if (pts.length < 2) return;
    // canvas-only sketch skips SVG string building (paths: false) and keeps fast typed StrokeGeom
    const made = strokeFromPoints(pts, {
      width: opts.width,
      tone: opts.tone,
      jitter: opts.jitter ?? 0.2,
      taperIn: opts.taperIn ?? 5,
      taperOut: opts.taperOut ?? 8,
      seed: nextSeed(),
      smooth: opts.smooth ?? true,
      heavyLand: opts.heavyLand ?? false,
      step: opts.step ?? 2.2,
      withGeom: true,
      paths: false,
    });
    for (const stroke of made) list.push({ stroke, at, dur });
  };

  // =========================================================================
  // ACT 1 (0.00s -> 0.58s): THE TWO ART DECO TOWERS FIRST
  // Stepped silhouettes (exact legW/legA setbacks), crown saddle finials,
  // vertical Art Deco cellular fluting ribs, 4 recessed portal struts above
  // deck + 3 X-braced tiers below deck, concrete piers & south fender ring.
  // =========================================================================
  const towerEntries: Entry[] = [];
  const towerHatchEntries: Entry[] = [];

  const drawTower = (sT: number, baseAt: number, isNear: boolean) => {
    const toneMain = isNear ? 1.18 : 1.02;
    const toneFar = isNear ? 0.84 : 0.74;
    const legStrokeW = sw(isNear ? 2.15 : 1.75);
    const farStrokeW = sw(isNear ? 1.55 : 1.25);

    const [cxTop] = projectBridge(sT, -BR.half, BR.towerTop);
    const maxVisibleY = fgTopAt(cxTop) - 1.5;
    const zStops = [BR.pier, 71, 72.5, 113, 114.5, 151, 152.5, 187, 188.5, BR.towerTop];

    // 1a. West (near) leg: north & south stepped Art Deco edges
    for (const side of [-1, 1] as const) {
      const pts: Point[] = [];
      for (const z of zStops) {
        const hw = legWidthAt(z) * 0.5;
        const [px, py] = projectBridge(sT + side * hw, -BR.half - legDepthAt(z) * 0.48, z);
        if (py <= maxVisibleY + 6) {
          pts.push({ x: px, y: Math.min(py, maxVisibleY), p: 0.84 + (z / BR.towerTop) * 0.14 });
        }
      }
      const ordered = side === -1 ? pts.reverse() : pts;
      if (ordered.length >= 2) {
        addStroke(towerEntries, ordered, baseAt + (side === -1 ? 0 : 48), 210, {
          width: legStrokeW,
          tone: toneMain,
          jitter: 0.12,
          taperIn: 3,
          taperOut: 5,
          smooth: false,
          heavyLand: true,
          step: 1.8,
        });
      }
    }

    // 1b. Side perspective arris (showing 3D cellular thickness of the near leg)
    {
      const sideSign = isNear ? -1 : 1;
      const pts: Point[] = [];
      for (const z of [BR.towerTop, 188, 152, 114, 72, BR.pier]) {
        const hw = legWidthAt(z) * 0.5;
        const [px, py] = projectBridge(sT + sideSign * hw, -BR.half + legDepthAt(z) * 0.45, z);
        if (py <= maxVisibleY + 5) {
          pts.push({ x: px, y: Math.min(py, maxVisibleY), p: 0.72 + (z / BR.towerTop) * 0.12 });
        }
      }
      if (pts.length >= 2) {
        addStroke(towerEntries, pts, baseAt + 88, 175, {
          width: sw(isNear ? 1.25 : 1.0),
          tone: toneMain * 0.72,
          jitter: 0.11,
          taperIn: 3,
          taperOut: 5,
          smooth: false,
          step: 2.0,
        });
      }
    }

    // 1c. Art Deco stepped cable saddle finial cap above BR.towerTop
    for (const nLeg of [-BR.half, BR.half]) {
      const capW = legWidthAt(BR.towerTop) * 0.36;
      const [xL, yBase] = projectBridge(sT + capW, nLeg, BR.towerTop);
      const [xR] = projectBridge(sT - capW, nLeg, BR.towerTop);
      const [, yCap] = projectBridge(sT, nLeg, BR.towerTop + 4.5);
      if (yBase < maxVisibleY - 4) {
        addStroke(
          towerEntries,
          [
            { x: xL, y: yBase, p: 0.85 },
            { x: xL, y: yCap, p: 0.92 },
            { x: xR, y: yCap, p: 0.9 },
            { x: xR, y: yBase, p: 0.82 },
          ],
          baseAt + (nLeg < 0 ? 110 : 155),
          65,
          {
            width: sw(nLeg < 0 ? (isNear ? 1.55 : 1.25) : isNear ? 1.2 : 1.0),
            tone: nLeg < 0 ? toneMain * 0.96 : toneFar * 0.95,
            jitter: 0.08,
            taperIn: 1.5,
            taperOut: 2,
            smooth: false,
          },
        );
      }
    }

    // 1d. Vertical Art Deco cellular fluting rib & setback shadow-lip ticks on near leg
    {
      const [rx0, ry0] = projectBridge(sT, -BR.half - legDepthAt(210) * 0.45, 222);
      const [rx1, ry1] = projectBridge(sT, -BR.half - legDepthAt(35) * 0.45, Math.max(BR.pier + 4, 24));
      const yEnd = Math.min(ry1, maxVisibleY - 2);
      if (yEnd - ry0 > 18) {
        addStroke(
          towerEntries,
          [
            { x: rx0, y: ry0, p: 0.68 },
            { x: (rx0 + rx1) * 0.5, y: (ry0 + yEnd) * 0.5, p: 0.56 },
            { x: rx1, y: yEnd, p: 0.64 },
          ],
          baseAt + 125,
          140,
          { width: sw(isNear ? 1.05 : 0.85), tone: toneMain * 0.58, jitter: 0.1, taperIn: 4, taperOut: 6 },
        );
      }
      // crisp shadow lip ticks right beneath each Art Deco tier setback
      for (const [si, zStep] of [187, 151, 113].entries()) {
        const hw = legWidthAt(zStep - 2) * 0.52;
        const [xA, yA] = projectBridge(sT + hw, -BR.half - legDepthAt(zStep) * 0.46, zStep);
        const [xB, yB] = projectBridge(sT - hw, -BR.half - legDepthAt(zStep) * 0.46, zStep);
        if (Math.max(yA, yB) < maxVisibleY - 3) {
          addStroke(
            towerEntries,
            [
              { x: xA, y: yA, p: 0.9 },
              { x: xB, y: yB, p: 0.82 },
            ],
            baseAt + 145 + si * 22,
            45,
            { width: sw(isNear ? 1.35 : 1.05), tone: toneMain * 0.88, jitter: 0.06, taperIn: 1.2, taperOut: 1.5, smooth: false },
          );
        }
      }
    }

    // 1e. East (far) twin tower leg: both vertical edges in subtle perspective
    {
      for (const side of [-1, 1] as const) {
        const pts: Point[] = [];
        for (const z of [BR.towerTop, 188, 152, 114, 72, BR.pier]) {
          const hw = legWidthAt(z) * (side === -1 ? 0.42 : -0.42);
          const [px, py] = projectBridge(sT + hw, BR.half, z);
          if (py <= maxVisibleY + 5) {
            pts.push({ x: px, y: Math.min(py, maxVisibleY), p: 0.78 + (z / BR.towerTop) * 0.1 });
          }
        }
        if (pts.length >= 2) {
          addStroke(towerEntries, pts, baseAt + 115 + (side === 1 ? 35 : 0), 185, {
            width: side === -1 ? farStrokeW : farStrokeW * 0.76,
            tone: side === -1 ? toneFar : toneFar * 0.78,
            jitter: 0.12,
            taperIn: 3,
            taperOut: 5,
            smooth: false,
            step: 2.0,
          });
        }
      }
    }

    // 1f. Four recessed Art Deco portal struts above the deck (top bevel + darker recessed soffit + portal shadow)
    PORTAL_STRUTS.forEach(([zLo, zHi], idx) => {
      const [wxHi, wyHi] = projectBridge(sT, -BR.half, zHi);
      const [exHi, eyHi] = projectBridge(sT, BR.half, zHi);
      const [wxLo, wyLo] = projectBridge(sT, -BR.half, zLo);
      const [exLo, eyLo] = projectBridge(sT, BR.half, zLo);
      if (Math.max(wyLo, eyLo) > maxVisibleY - 3) return;
      const dx = exHi - wxHi;
      const dy = eyHi - wyHi;
      const d = Math.hypot(dx, dy) || 1;
      const ext = Math.max(1.8, sw(isNear ? 2.6 : 1.9));
      const ux = dx / d;
      const uy = dy / d;

      // top sunlit bevel edge
      addStroke(
        towerEntries,
        [
          { x: wxHi - ux * ext, y: wyHi - uy * ext, p: 0.88 },
          { x: exHi + ux * ext, y: eyHi + uy * ext, p: 0.82 },
        ],
        baseAt + 175 + idx * 32,
        75,
        {
          width: sw(idx === 0 ? (isNear ? 1.85 : 1.5) : isNear ? 1.4 : 1.15),
          tone: toneMain * (idx === 0 ? 1.02 : 0.9),
          jitter: 0.08,
          taperIn: 1.5,
          taperOut: 2,
          smooth: false,
        },
      );
      // recessed shadowed soffit underside (slightly firmer, defines the Art Deco portal beam depth!)
      addStroke(
        towerEntries,
        [
          { x: wxLo - ux * (ext * 0.7), y: wyLo - uy * (ext * 0.7), p: 0.94 },
          { x: exLo + ux * (ext * 0.7), y: eyLo + uy * (ext * 0.7), p: 0.88 },
        ],
        baseAt + 190 + idx * 32,
        72,
        {
          width: sw(isNear ? 1.65 : 1.3),
          tone: toneMain * 1.04,
          jitter: 0.08,
          taperIn: 1.5,
          taperOut: 2,
          smooth: false,
        },
      );
      // late subtle graphite shading inside the recessed portal strut face
      if (Math.abs(wyLo - wyHi) > 2.2) {
        const xm = (wxHi + exHi) * 0.5;
        const ym = (wyHi + wyLo + eyHi + eyLo) * 0.25;
        addStroke(
          towerHatchEntries,
          [
            { x: wxLo + ux * 1.5, y: ym, p: 0.76 },
            { x: xm + ux * (d * 0.36), y: ym + uy * (d * 0.36), p: 0.62 },
          ],
          1880 + idx * 24 + (isNear ? 0 : 40),
          55,
          { width: sw(isNear ? 1.45 : 1.1), tone: toneMain * 0.56, jitter: 0.08, taperIn: 1.5, taperOut: 2, smooth: false },
        );
      }
    });

    // 1g. Below-deck bracing: 3 horizontal struts + diagonal X-bracing down to concrete pier
    const subStruts = [51.5, 34.0, 16.5];
    subStruts.forEach((z, idx) => {
      const [wx, wy] = projectBridge(sT, -BR.half, z);
      const [ex, ey] = projectBridge(sT, BR.half, z);
      if (Math.max(wy, ey) > maxVisibleY - 3) return;
      addStroke(
        towerEntries,
        [
          { x: wx, y: wy, p: 0.82 },
          { x: ex, y: ey, p: 0.74 },
        ],
        baseAt + 305 + idx * 20,
        55,
        { width: sw(isNear ? 1.2 : 0.95), tone: toneMain * 0.78, jitter: 0.08, taperIn: 1.5, taperOut: 2, smooth: false },
      );
      // X-diagonals inside each bay between struts
      const zNext = idx === 0 ? 65.5 : subStruts[idx - 1];
      const [wxT, wyT] = projectBridge(sT, -BR.half + 2, zNext);
      const [exT, eyT] = projectBridge(sT, BR.half - 2, zNext);
      const [wxB, wyB] = projectBridge(sT, -BR.half + 2, z);
      const [exB, eyB] = projectBridge(sT, BR.half - 2, z);
      if (Math.max(wyB, eyB) < maxVisibleY - 3 && Math.hypot(exT - wxB, eyT - wyB) > 4) {
        addStroke(
          towerEntries,
          [
            { x: wxB, y: wyB, p: 0.68 },
            { x: exT, y: eyT, p: 0.58 },
          ],
          baseAt + 320 + idx * 20,
          48,
          { width: sw(isNear ? 0.85 : 0.7), tone: toneMain * 0.55, jitter: 0.06, taperIn: 1, taperOut: 1.5, smooth: false },
        );
        addStroke(
          towerEntries,
          [
            { x: exB, y: eyB, p: 0.64 },
            { x: wxT, y: wyT, p: 0.56 },
          ],
          baseAt + 332 + idx * 20,
          48,
          { width: sw(isNear ? 0.85 : 0.7), tone: toneMain * 0.52, jitter: 0.06, taperIn: 1, taperOut: 1.5, smooth: false },
        );
      }
    });

    // 1h. Concrete pier pedestal & (on South Tower) wide elliptical fender ring
    {
      const [pTLx, pTLy] = projectBridge(sT + 20, -32, BR.pier);
      const [pTRx, pTRy] = projectBridge(sT - 20, -32, BR.pier);
      const [pBLx, pBLy] = projectBridge(sT + 22, -32, 0.5);
      const [pBRx, pBRy] = projectBridge(sT - 22, -32, 0.5);
      const midX = (pBLx + pBRx) * 0.5;
      if (Math.min(pBLy, pBRy) < fgTopAt(midX) - 3) {
        // pier top cap + waterline base
        addStroke(
          towerEntries,
          [
            { x: pTLx, y: pTLy, p: 0.86 },
            { x: pTRx, y: pTRy, p: 0.8 },
          ],
          baseAt + 355,
          65,
          { width: sw(isNear ? 1.75 : 1.4), tone: toneMain * 0.82, jitter: 0.1, taperIn: 2, taperOut: 3, smooth: false },
        );
        addStroke(
          towerEntries,
          [
            { x: pBLx, y: pBLy, p: 0.9 },
            { x: pBRx, y: pBRy, p: 0.84 },
          ],
          baseAt + 375,
          75,
          { width: sw(isNear ? 2.1 : 1.65), tone: toneMain * 0.92, jitter: 0.12, taperIn: 2.5, taperOut: 3.5, smooth: false },
        );
        // South Tower wide concrete elliptical fender ring
        if (!isNear) {
          const [fLx, fLy] = projectBridge(sT + 42, -32, 4.5);
          const [fRx, fRy] = projectBridge(sT - 42, -32, 4.5);
          const [fBLx, fBLy] = projectBridge(sT + 44, -32, 0.2);
          const [fBRx, fBRy] = projectBridge(sT - 44, -32, 0.2);
          addStroke(
            towerEntries,
            [
              { x: fLx, y: fLy, p: 0.78 },
              { x: fRx, y: fRy, p: 0.74 },
            ],
            baseAt + 385,
            75,
            { width: sw(1.35), tone: toneMain * 0.76, jitter: 0.1, taperIn: 2, taperOut: 3, smooth: false },
          );
          addStroke(
            towerEntries,
            [
              { x: fBLx, y: fBLy, p: 0.88 },
              { x: fBRx, y: fBRy, p: 0.84 },
            ],
            baseAt + 400,
            80,
            { width: sw(1.8), tone: toneMain * 0.9, jitter: 0.12, taperIn: 3, taperOut: 4, smooth: false },
          );
        }
      }
    }

    // 1i. Architectural leg tonal shading (late pass, grounds tower volume)
    {
      const sideSign = isNear ? -1 : 1;
      const [tx0, ty0] = projectBridge(sT + sideSign * 3.5, -BR.half, 214);
      const [tx1, ty1] = projectBridge(sT + sideSign * 4.5, -BR.half, Math.max(BR.pier + 5, 22));
      const yEnd = Math.min(ty1, maxVisibleY - 3);
      if (yEnd - ty0 > 18) {
        addStroke(
          towerHatchEntries,
          [
            { x: tx0, y: ty0, p: 0.72 },
            { x: (tx0 + tx1) * 0.5, y: (ty0 + yEnd) * 0.5, p: 0.62 },
            { x: tx1, y: yEnd, p: 0.7 },
          ],
          1840 + (isNear ? 0 : 55),
          140,
          { width: sw(isNear ? 1.5 : 1.15), tone: toneMain * 0.54, jitter: 0.14, taperIn: 5, taperOut: 7 },
        );
      }
    }
  };

  // Towers FIRST: 0.00s (North Tower) & 0.13s (South Tower) -> unmistakable by ~0.55s!
  drawTower(BR.tower, 0, true);
  drawTower(-BR.tower, 130, false);

  // =========================================================================
  // ACT 2 (0.24s -> 0.86s): TWIN MAIN SUSPENSION CABLES
  // Soaring west & east catenaries + backstays right as towers finish!
  // By 0.85s, both towers + sweeping cables read 100% as the Golden Gate.
  // =========================================================================
  const cableEntries: Entry[] = [];

  const buildCableSpan = (
    s0: number,
    s1: number,
    nOff: number,
    stepsN: number,
    at: number,
    dur: number,
    width: number,
    tone: number,
  ) => {
    const pts: Point[] = [];
    for (let i = 0; i <= stepsN; i++) {
      const t = i / stepsN;
      const s = s0 + (s1 - s0) * t;
      const [px, py] = projectBridge(s, nOff, cableZ(s));
      const p = 0.8 + 0.16 * Math.abs(2 * t - 1);
      pts.push({ x: px, y: py, p });
    }
    clipRuns(pts, (x) => fgTopAt(x) - 1).forEach((run, idx) => {
      addStroke(cableEntries, run, at + idx * 30, dur, {
        width,
        tone,
        jitter: 0.11,
        taperIn: 3.5,
        taperOut: 5.5,
      });
    });
  };

  // West (near) main cable: north backstay -> soaring main catenary -> south backstay
  buildCableSpan(BR.anchor, BR.tower, -BR.half, 16, 240, 150, sw(1.9), 1.04);
  buildCableSpan(BR.tower, -BR.tower, -BR.half, 42, 330, 340, sw(2.1), 1.12);
  buildCableSpan(-BR.tower, -BR.anchor, -BR.half, 16, 610, 160, sw(1.75), 0.98);

  // East (far) twin main cable: lighter behind it for 3D architectural parallax
  buildCableSpan(BR.anchor, BR.tower, BR.half, 14, 310, 140, sw(1.25), 0.64);
  buildCableSpan(BR.tower, -BR.tower, BR.half, 36, 420, 310, sw(1.35), 0.7);
  buildCableSpan(-BR.tower, -BR.anchor, BR.half, 14, 670, 150, sw(1.18), 0.6);

  // =========================================================================
  // ACT 3 (0.58s -> 1.32s): ARCHED DECK, STIFFENING TRUSS, FORT POINT ARCH
  // & VIADUCT, AND FULL ARCHITECTURAL SUSPENDER RHYTHM
  // =========================================================================
  const deckEntries: Entry[] = [];
  const deckLine: [number, number][] = [];

  // 3a. Arched roadway top curb, truss bottom chord, far east truss edge & delicate diagonal truss lattice
  {
    const topPts: Point[] = [];
    const botPts: Point[] = [];
    const eastPts: Point[] = [];
    const n = 56;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const s = BR.north + (BR.south - BR.north) * t;
      const [tx, ty] = projectBridge(s, -BR.half, roadway(s) + 1.1);
      const [bx, by] = projectBridge(s, -BR.half, trussBottom(s));
      const [ex, ey] = projectBridge(s, BR.half, roadway(s) + 0.5);
      const p = 0.9 - 0.1 * Math.pow(t, 1.3);
      topPts.push({ x: tx, y: ty, p });
      botPts.push({ x: bx, y: by, p: p * 0.86 });
      eastPts.push({ x: ex, y: ey, p: p * 0.65 });
    }
    for (const pt of topPts) deckLine.push([pt.x, pt.y]);

    for (const run of clipRuns(topPts, (x) => fgTopAt(x) - 1)) {
      addStroke(deckEntries, run, 580, 320, {
        width: sw(2.0),
        tone: 1.06,
        jitter: 0.12,
        taperIn: 5,
        taperOut: 8,
      });
    }
    for (const run of clipRuns(botPts, (x) => fgTopAt(x) - 1)) {
      addStroke(deckEntries, run, 650, 290, {
        width: sw(1.45),
        tone: 0.78,
        jitter: 0.12,
        taperIn: 6,
        taperOut: 9,
      });
    }
    for (const run of clipRuns(eastPts, (x) => fgTopAt(x) - 1)) {
      addStroke(deckEntries, run, 700, 260, {
        width: sw(0.95),
        tone: 0.46,
        jitter: 0.12,
        taperIn: 8,
        taperOut: 10,
      });
    }

    // subtle open-steel truss vertical/diagonal rhythm ticks tucked inside the truss depth
    const trussStep = compact ? 52 : 38;
    let tIdx = 0;
    for (let s = BR.anchor - 20; s >= -BR.anchor - 240; s -= trussStep) {
      if (Math.abs(Math.abs(s) - BR.tower) < 18) continue;
      const [tx, ty] = projectBridge(s, -BR.half, roadway(s) + 0.4);
      const [bx, by] = projectBridge(s - trussStep * 0.35, -BR.half, trussBottom(s - trussStep * 0.35));
      if (tx < 4 || tx > w - 4) continue;
      if (Math.max(ty, by) > fgTopAt(tx) - 1.5) continue;
      if (Math.abs(by - ty) < 1.6) continue;
      addStroke(
        deckEntries,
        [
          { x: tx, y: ty, p: 0.68 },
          { x: bx, y: by, p: 0.56 },
        ],
        830 + tIdx * 6,
        36,
        { width: sw(0.72), tone: 0.52, jitter: 0.05, taperIn: 0.8, taperOut: 1, smooth: false, step: 1.5 },
      );
      tIdx++;
    }
  }

  // 3b. Concrete anchorage pylons (south & north if visible), Fort Point steel arch + spandrels & viaduct bents
  {
    // South concrete anchorage pylon at s = -BR.anchor (-983 m)
    const drawPylon = (sA: number, at: number) => {
      const zTop = roadway(sA) + 2;
      const [xL, yTop] = projectBridge(sA + 13, -BR.half, zTop);
      const [xR] = projectBridge(sA - 13, -BR.half, zTop);
      const [, yBot] = projectBridge(sA, -BR.half, 1);
      if (xR < -6 || xL > w + 6) return;
      const yB = Math.min(yBot, fgTopAt((xL + xR) * 0.5) - 1);
      if (yB - yTop < 6) return;
      addStroke(
        deckEntries,
        [
          { x: xL, y: yB, p: 0.8 },
          { x: xL, y: yTop, p: 0.86 },
          { x: xR, y: yTop, p: 0.82 },
          { x: xR, y: yB, p: 0.78 },
        ],
        at,
        110,
        { width: sw(1.35), tone: 0.84, jitter: 0.1, taperIn: 2, taperOut: 3, smooth: false },
      );
      // subtle shadowed face vertical stroke inside pylon
      const xm = (xL + xR) * 0.5;
      addStroke(
        deckEntries,
        [
          { x: xm, y: yTop + 2, p: 0.65 },
          { x: xm, y: yB - 1, p: 0.58 },
        ],
        at + 45,
        70,
        { width: sw(1.1), tone: 0.48, jitter: 0.1, taperIn: 2, taperOut: 3, smooth: false },
      );
    };
    drawPylon(-BR.anchor, 840);
    drawPylon(BR.anchor, 860);

    // Fort Point steel arch spanning 97 m (s from -993 to -1089, archZ = 14 + 42*(1 - u^2)) matching shaders.ts
    const archTopPts: Point[] = [];
    const archBotPts: Point[] = [];
    const archN = 18;
    for (let i = 0; i <= archN; i++) {
      const u = -1 + (2 * i) / archN; // -1..+1
      const s = -BR.anchor - 58 + u * 48;
      const archZ = 14 + 42 * Math.max(0, 1 - u * u);
      const [ax, ay] = projectBridge(s, -BR.half, archZ + 2.2);
      const [bx, by] = projectBridge(s, -BR.half, archZ - 2.4);
      archTopPts.push({ x: ax, y: ay, p: 0.86 });
      archBotPts.push({ x: bx, y: by, p: 0.72 });
    }
    for (const run of clipRuns(archTopPts, (x) => fgTopAt(x) - 1)) {
      addStroke(deckEntries, run, 890, 160, { width: sw(1.5), tone: 0.9, jitter: 0.1, taperIn: 3, taperOut: 4 });
    }
    for (const run of clipRuns(archBotPts, (x) => fgTopAt(x) - 1)) {
      addStroke(deckEntries, run, 930, 145, { width: sw(1.05), tone: 0.64, jitter: 0.1, taperIn: 3, taperOut: 4 });
    }
    // delicate vertical spandrel columns rising from the Fort Point arch up to the deck truss
    for (let k = -3; k <= 3; k++) {
      const u = k / 3.8;
      const s = -BR.anchor - 58 + u * 48;
      const archZ = 14 + 42 * Math.max(0, 1 - u * u) + 1.5;
      const deckZ = trussBottom(s);
      if (deckZ - archZ < 3) continue;
      const [x0, y0] = projectBridge(s, -BR.half, deckZ);
      const [x1, y1] = projectBridge(s, -BR.half, archZ);
      if (x0 < 2 || x0 > w - 2 || y1 > fgTopAt(x1) - 1.5) continue;
      addStroke(
        deckEntries,
        [
          { x: x0, y: y0, p: 0.72 },
          { x: x1, y: y1, p: 0.62 },
        ],
        965 + (k + 3) * 14,
        45,
        { width: sw(0.85), tone: 0.62, jitter: 0.06, taperIn: 1, taperOut: 1.5, smooth: false },
      );
    }
    // brick Fort Point masonry roofline & seawall nestled underneath the steel arch
    {
      const [fpLx, fpLy] = projectBridge(-BR.anchor - 28, -BR.half - 6, 15);
      const [fpRx, fpRy] = projectBridge(-BR.anchor - 84, -BR.half - 6, 15);
      const [fpBLx, fpBLy] = projectBridge(-BR.anchor - 26, -BR.half - 6, 1);
      const [fpBRx, fpBRy] = projectBridge(-BR.anchor - 86, -BR.half - 6, 1);
      if (fpLx < w - 2 && fpRx > 2 && Math.max(fpBLy, fpBRy) < fgTopAt((fpLx + fpRx) * 0.5) - 2) {
        addStroke(
          deckEntries,
          [
            { x: fpBLx, y: fpBLy, p: 0.74 },
            { x: fpLx, y: fpLy, p: 0.76 },
            { x: fpRx, y: fpRy, p: 0.72 },
            { x: fpBRx, y: fpBRy, p: 0.78 },
          ],
          1040,
          100,
          { width: sw(1.05), tone: 0.64, jitter: 0.1, taperIn: 2, taperOut: 2.5, smooth: false },
        );
      }
    }

    // South approach viaduct bents every 44 m past Fort Point arch (matching shaders.ts)
    let bentIdx = 0;
    for (let s = -BR.anchor - 120; s > BR.south + 40; s -= 44) {
      const [x0, y0] = projectBridge(s, -BR.half, trussBottom(s));
      const [x1, y1] = projectBridge(s, -BR.half, 4);
      if (x0 < 2 || x0 > w - 2) continue;
      const yEnd = Math.min(y1, fgTopAt(x0) - 2);
      if (yEnd - y0 < 5) continue;
      addStroke(
        deckEntries,
        [
          { x: x0, y: y0, p: 0.74 },
          { x: x1, y: yEnd, p: 0.6 },
        ],
        1020 + bentIdx * 18,
        55,
        { width: sw(1.0), tone: 0.64, jitter: 0.08, taperIn: 1.5, taperOut: 2, smooth: false },
      );
      bentIdx++;
    }
  }

  // 3c. Full architectural rhythm of vertical suspenders (dense harp-string cadence matching real 50 ft spacing)
  {
    // Real Golden Gate suspenders sit every 15.24 m (50 ft); draw every 2nd on desktop (~30.5 m)
    // and every 3rd on compact portrait (~45.7 m) so the iconic vertical curtain reads cleanly
    const mult = compact ? 3 : 2;
    const sp = BR.suspender * mult;
    const westS: number[] = [];
    for (let s = BR.anchor - 28; s >= -BR.anchor + 28; s -= sp) {
      if (Math.abs(Math.abs(s) - BR.tower) < 18) continue;
      westS.push(s);
    }

    westS.forEach((sBase, idx) => {
      const s = sBase + (r() - 0.5) * 3.0;
      const cz = cableZ(s);
      const rz = roadway(s);
      if (cz - rz < 3.6) return;
      const [x0, y0] = projectBridge(s, -BR.half, cz);
      const [x1, y1] = projectBridge(s, -BR.half, rz);
      if (x0 < 3 || x0 > w - 3) return;
      const yBot = Math.min(y1, fgTopAt(x1) - 1.5);
      const lenPx = Math.hypot(x1 - x0, yBot - y0);
      if (lenPx < 2.8) return;

      const at = 780 + (idx / Math.max(1, westS.length)) * 420;
      addStroke(
        deckEntries,
        [
          { x: x0, y: y0 + 0.35, p: 0.78 },
          { x: x1 + (r() - 0.5) * 0.3, y: yBot - 0.35, p: 0.6 },
        ],
        at,
        54,
        {
          width: sw(0.9),
          tone: 0.6 + (r() - 0.5) * 0.1,
          jitter: 0.055,
          taperIn: 1.4,
          taperOut: 2.0,
          smooth: false,
          step: 2.0,
        },
      );
    });

    // faint far-plane (east) suspender echoes near the towers where vertical height & parallax separate the planes
    const eastStep = BR.suspender * (compact ? 6 : 4);
    let eIdx = 0;
    for (let s = BR.anchor - 40; s >= -BR.anchor + 40; s -= eastStep) {
      if (Math.abs(Math.abs(s) - BR.tower) < 28 || Math.abs(s) < 130) continue;
      const cz = cableZ(s);
      const rz = roadway(s);
      if (cz - rz < 14) continue;
      const [x0, y0] = projectBridge(s, BR.half, cz);
      const [x1, y1] = projectBridge(s, BR.half, rz);
      if (x0 < 4 || x0 > w - 4) continue;
      const yBot = Math.min(y1, fgTopAt(x1) - 2);
      if (yBot - y0 < 7) continue;
      addStroke(
        deckEntries,
        [
          { x: x0, y: y0 + 0.4, p: 0.62 },
          { x: x1, y: yBot - 0.4, p: 0.48 },
        ],
        910 + eIdx * 12,
        48,
        { width: sw(0.72), tone: 0.38, jitter: 0.05, taperIn: 1.2, taperOut: 1.8, smooth: false, step: 2.2 },
      );
      eIdx++;
    }
  }

  // =========================================================================
  // ACT 4 (1.04s -> 1.66s): NEAR MARIN HEADLAND CONTOURS, ROCK FACETS &
  // FOREGROUND COYOTE BRUSH CREST
  // =========================================================================
  const headlandEntries: Entry[] = [];

  // 4a. Smoothed DEM outer skyline of the Marin headland descending right toward the North Tower
  let hillEnd = 0;
  for (let i = 0; i <= COLS; i++) {
    if (onHill((i / COLS) * w)) hillEnd = (i / COLS) * w;
  }

  {
    const hillPts: Point[] = [];
    for (let i = 0; i <= COLS; i++) {
      const sx = (i / COLS) * w;
      const hy = headY[i];
      const by = brushY[i];
      if (hy < by - 3 && hy < h - 5) {
        hillPts.push({ x: sx, y: hy, p: 0.78 + 0.16 * (1 - i / COLS) });
      }
    }
    clipRuns(hillPts).forEach((run, idx) => {
      addStroke(headlandEntries, run, 1040 + idx * 35, 260, {
        width: sw(1.75),
        tone: 0.9,
        jitter: 0.24,
        taperIn: 8,
        taperOut: 14,
      });
    });
  }

  // 4b. Internal Marin headland topographic ridge/spur contours & craggy Franciscan chert rock facets
  if (hillEnd > 32) {
    // Organic curving internal terrain folds descending from the headland ridge into the shadowed flank
    const contourCount = compact ? 3 : 5;
    for (let c = 0; c < contourCount; c++) {
      const frac0 = 0.08 + c * (0.62 / contourCount) + (r() - 0.5) * 0.04;
      const xStart = hillEnd * frac0;
      const span = hillEnd * (0.28 + r() * 0.24);
      const xEnd = Math.min(hillEnd - 3, xStart + span);
      if (xEnd - xStart < 18 * sc) continue;
      const depthStart = (7 + c * 7 + r() * 6) * sc;
      const depthDrop = (14 + c * 9 + r() * 12) * sc;
      const pts: Point[] = [];
      const steps = 14;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const sx = xStart + (xEnd - xStart) * t;
        const top = hillAt(sx);
        const bot = Math.min(h - 4, brushAt(sx) + 4);
        const sy = top + depthStart + depthDrop * Math.pow(t, 1.35) + Math.sin(t * Math.PI * 2 + c) * 2.5 * sc;
        if (sy > top + 3 && sy < bot) {
          pts.push({ x: sx, y: sy, p: 0.66 - 0.18 * t + (r() - 0.5) * 0.08 });
        }
      }
      if (pts.length >= 4) {
        addStroke(headlandEntries, pts, 1170 + c * 52, 165, {
          width: sw(1.15 - c * 0.06),
          tone: 0.68 - c * 0.04,
          jitter: 0.24,
          taperIn: 6,
          taperOut: 12,
        });
      }
    }

    // Craggy Franciscan chert rock facets & vertical cliff strata on the steep right bluff above the North Tower base
    const rockX0 = hillEnd * 0.52;
    const rockX1 = hillEnd * 0.96;
    const facetCount = compact ? 5 : 9;
    for (let k = 0; k < facetCount; k++) {
      const t = (k + 0.3 + r() * 0.4) / facetCount;
      const rx = rockX0 + (rockX1 - rockX0) * t;
      const top = hillAt(rx);
      const bot = Math.min(h - 6, brushAt(rx) - 2);
      const avail = bot - top;
      if (avail < 12 * sc) continue;
      const y0 = top + avail * (0.1 + r() * 0.42);
      const len = Math.min(avail * 0.62, (12 + r() * 24) * sc);
      // angular craggy fracture lines angled steeper down the rocky cliff face
      const ang = (58 + r() * 26) * D2R;
      const midBreak = (r() - 0.5) * 4.5 * sc;
      const xMid = rx + Math.cos(ang) * len * 0.48 + midBreak;
      const yMid = y0 + Math.sin(ang) * len * 0.48;
      const x1 = rx + Math.cos(ang + (r() - 0.5) * 0.25) * len;
      const y1 = Math.min(bot, y0 + Math.sin(ang) * len);
      if (y1 - y0 < 5) continue;
      addStroke(
        headlandEntries,
        [
          { x: rx, y: y0, p: 0.84 },
          { x: xMid, y: yMid, p: 0.78 },
          { x: x1, y: y1, p: 0.56 },
        ],
        1250 + k * 28,
        85,
        { width: sw(1.15 + r() * 0.35), tone: 0.78 + r() * 0.16, jitter: 0.18, taperIn: 2.5, taperOut: 5, smooth: false },
      );
    }
  }

  // 4c. Foreground coyote brush crest & loose coastal sagebrush tufts along the bottom frame
  {
    let at = 1330;
    const humps: { c: number; half: number; rise: number }[] = [];
    for (let x = r() * 26 * sc; x < w; x += (20 + r() * 34) * sc) {
      humps.push({ c: x, half: (5 + r() * 9) * sc, rise: (1.4 + r() * 2.4) * sc });
    }
    const tuftAt = (x: number) =>
      humps.reduce((y, hp) => {
        const q = 1 - ((x - hp.c) / hp.half) ** 2;
        return q > 0 ? Math.max(y, hp.rise * q ** 0.7) : y;
      }, 0);
    const segs = compact ? 3 : 5;
    let x0 = -6;
    for (let s = 0; s < segs && x0 < w; s++) {
      const x1 = s === segs - 1 ? w + 6 : Math.min(w + 6, x0 + ((w + 12) / segs) * (0.82 + r() * 0.36));
      const pts: Point[] = [];
      for (let x = x0; x <= x1; x += 4 * sc) {
        const y = brushAt(x) - tuftAt(x) + (r() - 0.5) * 0.9 * sc;
        if (y < h - 2) pts.push({ x, y, p: 0.64 + 0.18 * (1 - x / w) });
      }
      if (pts.length >= 3) {
        addStroke(headlandEntries, pts, at, 130 + (x1 - x0) * 0.25, {
          width: sw(1.45),
          tone: onHill((x0 + x1) / 2) ? 0.64 : 0.82,
          jitter: 0.28,
          taperIn: 8,
          taperOut: 12,
        });
        at += 65;
      }
      x0 = x1 + (5 + r() * 9) * sc;
    }

    // subtle scalloped sagebrush shrub crowns tucked inside the foreground band
    const shrubs = compact ? 3 : 5;
    for (let k = 0; k < shrubs; k++) {
      const cx = w * (0.1 + ((k + r() * 0.65) * 0.76) / shrubs);
      const y0 = brushAt(cx) + (8 + r() * 11) * sc;
      if (y0 > h - 7) continue;
      const span = (13 + r() * 14) * sc;
      const bumps = r() < 0.5 ? 2 : 3;
      const lift = (2.2 + r() * 2.2) * sc;
      const pts: Point[] = [];
      for (let i = 0; i <= 14; i++) {
        const q = i / 14;
        pts.push({
          x: cx - span / 2 + q * span,
          y: y0 - lift * Math.abs(Math.sin(Math.PI * bumps * q)) ** 0.8,
          p: 0.64,
        });
      }
      addStroke(headlandEntries, pts, at + k * 28, 95, {
        width: sw(1.15),
        tone: 0.72,
        jitter: 0.2,
        taperIn: 3,
        taperOut: 5,
      });
    }
  }

  // =========================================================================
  // ACT 5 (1.32s -> 1.94s): DELICATE 2H FAR LANDSCAPE
  // Sea horizon (broken cleanly behind far hills & skyline), layered East Bay
  // hills, Angel & Yerba Buena Islands, Alcatraz Island, San Francisco
  // peninsula + Presidio ridge + shoreline + airy misty downtown skyline.
  // =========================================================================
  const horizonEntries: Entry[] = [];

  // precompute SF ridge & East Bay ridge screen Y envelopes so the sea horizon never cuts through hills or downtown
  const sfHillsPre = SF_HILLS.map(([lat, lon, hillH, rad]) => {
    const [hx, hy] = ll(lat, lon);
    const dist = Math.hypot(hx, hy);
    return { dist, hAz: Math.atan2(hx, hy) * R2D, hillH, rad };
  });
  const sfRidgeElAt = (az: number): number => {
    let topEl = -3.4;
    for (const sh of sfHillsPre) {
      const off = sh.dist * Math.abs(az - sh.hAz) * D2R;
      const z = 14 + sh.hillH * Math.exp(-(off * off) / (2 * sh.rad * sh.rad));
      const el = Math.atan((z - drop(sh.dist) - CAM_Z) / sh.dist) * R2D;
      if (el > topEl) topEl = el;
    }
    const tipFade = smoothstep(102, 106, az);
    return -2.2 + (topEl + 2.2) * tipFade;
  };

  const ebHillsXY = EAST_BAY_HILLS.map(([lat, lon, hillH, rad]) => {
    const [hx, hy] = ll(lat, lon);
    return { hx, hy, hillH, k2: 1 / (2 * rad * rad) };
  });
  const ebRidgeElAt = (az: number): number => {
    const ar = az * D2R;
    const sx = Math.sin(ar);
    const sy = Math.cos(ar);
    let topEl = -DIP * R2D;
    for (const dist of [19000, 23500, 28500]) {
      const px = sx * dist;
      const py = sy * dist;
      let z = 8;
      for (const bh of ebHillsXY) {
        const dx = px - bh.hx;
        const dy = py - bh.hy;
        z += bh.hillH * Math.exp(-(dx * dx + dy * dy) * bh.k2);
      }
      if (z > 20) {
        const el = Math.atan((z - drop(dist) - CAM_Z) / dist) * R2D;
        if (el > topEl) topEl = el;
      }
    }
    const diablo = 0.36 * Math.exp(-Math.pow((az - 89.2) / 2.2, 2));
    return Math.max(topEl, -DIP * R2D + diablo);
  };

  const sfRidgeYAt = (sx: number): number => {
    const az = VIEW_AZ + Math.atan((sx - w * 0.5) / fr.f) * R2D;
    if (az < 102 || az > 154) return h + 40;
    return projectAzEl(az, sfRidgeElAt(az))[1];
  };

  // project downtown towers early so the sea horizon breaks cleanly around the skyline silhouette
  const sfTowers = SF_SKYLINE_TOWERS.map(([lat, lon, th, halfW, taper]) => {
    const [tx, ty] = ll(lat, lon);
    const dist = Math.hypot(tx, ty);
    const az = Math.atan2(tx, ty) * R2D;
    const topEl = Math.atan((th - drop(dist) - CAM_Z) / dist) * R2D;
    const baseEl = Math.atan((28 - drop(dist) - CAM_Z) / dist) * R2D;
    const [x, yTop] = projectAzEl(az, topEl);
    const [, yBase] = projectAzEl(az, baseEl);
    const halfPx = clamp((halfW / dist) * fr.f * 1.1, 1.2 * sc, 4.8 * sc);
    return { x, yTop, yBase, halfPx, taper, th };
  })
    .filter((t) => t.x > w * 0.08 && t.x < w * 0.92)
    .sort((a, b) => a.x - b.x);

  const skySpanX0 = sfTowers.length ? Math.min(...sfTowers.map((t) => t.x - t.halfPx)) - 8 * sc : Infinity;
  const skySpanX1 = sfTowers.length ? Math.max(...sfTowers.map((t) => t.x + t.halfPx)) + 8 * sc : -Infinity;

  // 5a. Whisper-delicate 2H sea horizon across open bay gaps (broken cleanly behind far hills & skyline)
  {
    const hzRuns: Point[][] = [];
    let cur: Point[] = [];
    const n = 72;
    for (let i = 0; i <= n; i++) {
      const frac = i / n;
      const sx = w * (0.004 + frac * 0.992);
      const az = VIEW_AZ + Math.atan((sx - w * 0.5) / fr.f) * R2D;
      const [px, py] = projectAzEl(az, -DIP * R2D);
      const ebEl = ebRidgeElAt(az);
      const ebBlocked = ebEl > -DIP * R2D + 0.08;
      const sfBlocked = az >= 103 && az <= 153 && sfRidgeElAt(az) > -DIP * R2D - 0.12;
      const skyBlocked = px >= skySpanX0 && px <= skySpanX1;
      const fgBlocked = py > fgTopAt(px) - 5;
      if (!ebBlocked && !sfBlocked && !skyBlocked && !fgBlocked) {
        const p = 0.54 + 0.14 * Math.abs(frac - 0.5) * 2 + (r() - 0.5) * 0.08;
        cur.push({ x: px, y: py, p });
      } else {
        if (cur.length >= 3) hzRuns.push(cur);
        cur = [];
      }
    }
    if (cur.length >= 3) hzRuns.push(cur);
    hzRuns.forEach((run, idx) => {
      addStroke(horizonEntries, run, 1320 + idx * 32, 200, {
        width: sw(0.84),
        tone: 0.36,
        jitter: 0.12,
        taperIn: 14,
        taperOut: 18,
      });
    });
  }

  // 5b. Layered East Bay / Berkeley-Oakland hills (matching world.ts additive Gaussian terrain), Angel & Yerba Buena Islands
  {
    const ridgePts: Point[] = [];
    const midPts: Point[] = [];
    const azStart = Math.max(azMin, 78);
    const azEnd = Math.min(azMax, 136);
    const n = 58;
    for (let i = 0; i <= n; i++) {
      const az = azStart + (i / n) * (azEnd - azStart);
      const topEl = ebRidgeElAt(az);
      const [px, py] = projectAzEl(az, topEl);
      const sfY = sfRidgeYAt(px);
      // break softly where the SF skyline or closer peninsula rises higher than the far East Bay ridge
      const behindSky = px >= skySpanX0 + 4 * sc && px <= skySpanX1 - 4 * sc && topEl < 0.25;
      if (topEl > -DIP * R2D + 0.04 && py < sfY - 2 && !behindSky) {
        ridgePts.push({ x: px, y: py, p: 0.58 + (r() - 0.5) * 0.12 });
      } else {
        ridgePts.push({ x: px, y: h + 60, p: 0 });
      }
      const midEl = -DIP * R2D + (topEl + DIP * R2D) * 0.44;
      const [mx, my] = projectAzEl(az, midEl);
      if (topEl > -DIP * R2D + 0.24 && my < sfY - 4 && az < 118) {
        midPts.push({ x: mx, y: my, p: 0.46 + (r() - 0.5) * 0.1 });
      } else {
        midPts.push({ x: mx, y: h + 60, p: 0 });
      }
    }
    for (const run of clipRuns(ridgePts, (x) => fgTopAt(x) - 6)) {
      addStroke(horizonEntries, run, 1380, 220, {
        width: sw(0.92),
        tone: 0.4,
        jitter: 0.18,
        taperIn: 14,
        taperOut: 18,
      });
    }
    for (const run of clipRuns(midPts, (x) => fgTopAt(x) - 6)) {
      addStroke(horizonEntries, run, 1450, 175, {
        width: sw(0.76),
        tone: 0.28,
        jitter: 0.16,
        taperIn: 12,
        taperOut: 16,
      });
    }

    // Angel Island rounded dome (visible on wider viewports) & Yerba Buena Island (left-center bay)
    const islands: readonly [number, number, number, number, number][] = [
      [37.8609, -122.4326, 240, 1120, 0.42], // Angel Island
      [37.8095, -122.3655, 106, 620, 0.46], // Yerba Buena Island
    ];
    islands.forEach(([lat, lon, topH, radM, maxFrac], ii) => {
      const [ix, iy] = ll(lat, lon);
      const iDist = Math.hypot(ix, iy);
      const iAz = Math.atan2(ix, iy) * R2D;
      const iBaseEl = Math.atan((-drop(iDist) - CAM_Z) / iDist) * R2D;
      const iTopEl = Math.atan((topH - drop(iDist) - CAM_Z) / iDist) * R2D;
      const [icx, iyBase] = projectAzEl(iAz, iBaseEl);
      const [, iyTop] = projectAzEl(iAz, iTopEl);
      if (icx > -10 && icx < w * maxFrac && iyBase < fgTopAt(clamp(icx, 4, w - 4)) - 6) {
        const half = Math.max(12 * sc, (radM / iDist) * fr.f);
        const aPts: Point[] = [];
        for (let i = 0; i <= 14; i++) {
          const u = -1 + (2 * i) / 14;
          const hFrac = Math.pow(Math.max(0, 1 - u * u), 0.72);
          aPts.push({ x: icx + u * half, y: iyBase - (iyBase - iyTop) * hFrac, p: 0.5 + 0.16 * hFrac });
        }
        for (const run of clipRuns(aPts, (x) => fgTopAt(x) - 5)) {
          addStroke(horizonEntries, run, 1430 + ii * 45, 130, {
            width: sw(0.86),
            tone: ii === 0 ? 0.44 : 0.4,
            jitter: 0.14,
            taperIn: 5,
            taperOut: 7,
          });
        }
        const baseRun = clipRuns(
          [
            { x: icx - half * 0.92, y: iyBase, p: 0.46 },
            { x: icx + half * 0.92, y: iyBase, p: 0.42 },
          ],
          (x) => fgTopAt(x) - 5,
        );
        for (const run of baseRun) {
          addStroke(horizonEntries, run, 1480 + ii * 40, 85, {
            width: sw(0.74),
            tone: 0.32,
            jitter: 0.09,
            taperIn: 4,
            taperOut: 5,
            smooth: false,
          });
        }
      }
    });
  }

  // 5c. Alcatraz Island on the left bay water (flat-topped rock + cellhouse/lighthouse crown + waterline)
  {
    const [ax, ay] = ll(37.8267, -122.423);
    const dist = Math.hypot(ax, ay);
    const az = Math.atan2(ax, ay) * R2D;
    const baseEl = Math.atan((-drop(dist) - CAM_Z) / dist) * R2D;
    const topEl = Math.atan((41 - drop(dist) - CAM_Z) / dist) * R2D;
    const [cx, yBase] = projectAzEl(az, baseEl);
    const [, yTop] = projectAzEl(az, topEl);
    if (cx > w * 0.02 && cx < w * 0.38 && yBase < fgTopAt(cx) - 8) {
      const half = Math.max(10, (240 / dist) * fr.f);
      const hPx = Math.max(3, yBase - yTop);
      // island rock profile with subtle cellhouse block & tiny lighthouse notch
      addStroke(
        horizonEntries,
        [
          { x: cx - half, y: yBase, p: 0.58 },
          { x: cx - half * 0.72, y: yBase - hPx * 0.72, p: 0.72 },
          { x: cx - half * 0.25, y: yTop, p: 0.76 },
          { x: cx + half * 0.12, y: yTop - hPx * 0.22, p: 0.74 }, // lighthouse/watertower peak
          { x: cx + half * 0.24, y: yTop + hPx * 0.12, p: 0.72 },
          { x: cx + half * 0.74, y: yBase - hPx * 0.56, p: 0.68 },
          { x: cx + half, y: yBase, p: 0.54 },
        ],
        1500,
        130,
        { width: sw(0.9), tone: 0.52, jitter: 0.11, taperIn: 3, taperOut: 4, smooth: false },
      );
      addStroke(
        horizonEntries,
        [
          { x: cx - half * 1.08, y: yBase + 0.6, p: 0.6 },
          { x: cx + half * 1.08, y: yBase + 0.6, p: 0.52 },
        ],
        1540,
        90,
        { width: sw(0.8), tone: 0.44, jitter: 0.09, taperIn: 3, taperOut: 4, smooth: false },
      );
    }
  }

  // 5d. San Francisco peninsula: rolling hills, Presidio cypress contour, curving waterfront & airy misty downtown skyline
  const sfCoastScreen: Pt[] = [];
  {
    const az0 = Math.max(azMin, 102);
    const az1 = Math.min(azMax, 152);
    const ridgePts: Point[] = [];
    const presidioTreePts: Point[] = [];
    const n = 44;
    for (let i = 0; i <= n; i++) {
      const az = az0 + (i / n) * (az1 - az0);
      const tipEl = sfRidgeElAt(az);
      const [px, py] = projectAzEl(az, tipEl);
      ridgePts.push({ x: px, y: py, p: 0.58 + (r() - 0.5) * 0.12 });

      // Presidio wooded ridge contour (soft cypress band from Crissy Field toward Fort Point)
      if (az >= 121 && az <= 148) {
        const [tx, ty] = projectAzEl(az, tipEl - 0.52 - 0.14 * Math.sin(az * 0.9));
        presidioTreePts.push({ x: tx, y: ty, p: 0.52 + (r() - 0.5) * 0.1 });
      }
    }
    for (const run of clipRuns(ridgePts, (x) => fgTopAt(x) - 5)) {
      addStroke(horizonEntries, run, 1460, 220, {
        width: sw(0.92),
        tone: 0.4,
        jitter: 0.2,
        taperIn: 10,
        taperOut: 14,
      });
    }
    for (const run of clipRuns(presidioTreePts, (x) => fgTopAt(x) - 5)) {
      addStroke(horizonEntries, run, 1540, 170, {
        width: sw(0.86),
        tone: 0.36,
        jitter: 0.24,
        taperIn: 10,
        taperOut: 12,
      });
    }

    // Curving SF waterfront shoreline (North Beach -> Marina -> Crissy Field -> Fort Point)
    const coastPts: Point[] = SF_WATERFRONT.map(([lat, lon], idx) => {
      const [cx, cy] = ll(lat, lon);
      const [px, py] = projectWorld(cx, cy, 0, true);
      sfCoastScreen.push({ x: px, y: py });
      return { x: px, y: py, p: 0.56 + 0.16 * (idx / SF_WATERFRONT.length) };
    });
    for (const run of clipRuns(coastPts, (x) => fgTopAt(x) - 4)) {
      addStroke(horizonEntries, run, 1560, 210, {
        width: sw(0.96),
        tone: 0.46,
        jitter: 0.16,
        taperIn: 10,
        taperOut: 12,
      });
    }

    // Delicate misty 2H SF downtown skyline (exact world.ts TOWERS, seated smoothly into the SF hillside crest)
    sfTowers.forEach((t, idx) => {
      const hillY = sfRidgeYAt(t.x);
      const yB = Math.min(Math.max(t.yBase, horizonY + 1.0), hillY + 2.8 * sc);
      const hPx = yB - t.yTop;
      if (hPx < 2.2) return;
      const at = 1590 + (idx / Math.max(1, sfTowers.length)) * 260;
      const hw = t.halfPx;
      const topHw = hw * (1 - t.taper * 0.88);
      const isHero = t.th >= 230 || t.taper > 0.7;

      const outline: Point[] =
        t.taper > 0.7
          ? [
              // Transamerica Pyramid: delicate pointed spire rising out of the city mist
              { x: t.x - hw, y: yB, p: 0.46 },
              { x: t.x, y: t.yTop - 1.5 * sc, p: 0.82 },
              { x: t.x + hw, y: yB, p: 0.44 },
            ]
          : [
              { x: t.x - hw, y: yB, p: 0.44 },
              { x: t.x - topHw, y: t.yTop, p: 0.78 },
              { x: t.x + topHw, y: t.yTop, p: 0.74 },
              { x: t.x + hw, y: yB, p: 0.42 },
            ];
      addStroke(horizonEntries, outline, at, 60, {
        width: sw(isHero ? 0.84 : 0.68),
        tone: isHero ? 0.46 : 0.34,
        jitter: 0.05,
        taperIn: 2.2,
        taperOut: 2.6,
        smooth: false,
        step: 1.6,
      });
      if (isHero && hPx > 7) {
        addStroke(
          horizonEntries,
          [
            { x: t.x + topHw * 0.42, y: t.yTop + 1.5, p: 0.54 },
            { x: t.x + hw * 0.52, y: yB - 0.8, p: 0.4 },
          ],
          at + 26,
          42,
          { width: sw(0.68), tone: 0.28, jitter: 0.05, taperIn: 1.5, taperOut: 2, smooth: false },
        );
      }
    });
  }

  // =========================================================================
  // ACT 6 (1.70s -> 2.18s): GENTLE HORIZONTAL WATER REFLECTIONS & BAY RIPPLES
  // Shimmering vertical-stacked tower reflections + under-deck shadow strokes
  // + perspective-foreshortened open bay current ripples.
  // =========================================================================
  const waterEntries: Entry[] = [];
  {
    const deck = deckLine[0] && deckLine[0][0] > deckLine[deckLine.length - 1][0] ? [...deckLine].reverse() : deckLine;
    const deckYAt = (x: number): number => {
      if (deck.length < 2) return horizonY;
      if (x <= deck[0][0]) return deck[0][1];
      for (let i = 1; i < deck.length; i++) {
        if (x <= deck[i][0]) {
          const frac = (x - deck[i - 1][0]) / Math.max(1e-3, deck[i][0] - deck[i - 1][0]);
          return deck[i - 1][1] + (deck[i][1] - deck[i - 1][1]) * frac;
        }
      }
      return deck[deck.length - 1][1];
    };
    const [ntX] = projectBridge(BR.tower, -14, 0);
    const [stX] = projectBridge(-BR.tower, -14, 0);
    const spanL = Math.max(16, Math.min(ntX, stX));
    const spanR = Math.min(w - 16, Math.max(ntX, stX));
    const open = (x: number, y: number) => x > 8 && x < w - 8 && y < fgTopAt(x) - 7 * sc;

    let at = 1700;
    const ripple = (x: number, y: number, len: number, tone: number, width: number, stepAt = 24): boolean => {
      const drift = (r() - 0.5) * 1.4 * sc;
      const pts: Point[] = [
        { x: x - len * 0.5, y, p: 0.44 },
        { x: x - len * 0.16, y: y + drift * 0.5, p: 0.7 },
        { x: x + len * 0.18, y: y + drift, p: 0.66 },
        { x: x + len * 0.5, y: y + drift * 0.35, p: 0.42 },
      ];
      if (!pts.every((pt) => open(pt.x, pt.y))) return false;
      addStroke(waterEntries, pts, at, 65 + len * 0.65, {
        width,
        tone,
        jitter: 0.16,
        taperIn: Math.min(12, len * 0.28),
        taperOut: Math.min(14, len * 0.32),
      });
      at += stepAt + r() * 14;
      return true;
    };

    // 6a. Shimmering vertical-stacked horizontal reflections under both towers
    for (const [ti, sT] of [BR.tower, -BR.tower].entries()) {
      const [tx, ty] = projectBridge(sT, -14, 0);
      if (tx < 18 || tx > w - 18 || ty > fgTopAt(tx) - 20) continue;
      let ry = ty + 3.5 * sc;
      const ticks = compact ? 8 : 11;
      let tat = 1710 + ti * 80;
      for (let k = 0; k < ticks; k++) {
        ry += (3.8 + k * 1.65 + r() * 2.0) * sc;
        if (ry > fgTopAt(tx) - 8) break;
        const hw = Math.max(3.5 * sc, (12.5 - k * 0.95 + (r() - 0.5) * 3.6) * sc);
        const off = (r() - 0.5) * 3.2 * sc;
        addStroke(
          waterEntries,
          [
            { x: tx - hw + off, y: ry, p: 0.66 },
            { x: tx + off * 0.25, y: ry + (r() - 0.5) * 0.6, p: 0.78 },
            { x: tx + hw + off, y: ry + (r() - 0.5) * 0.7, p: 0.52 },
          ],
          tat,
          52,
          { width: sw(1.25 - k * 0.035), tone: 0.68 - k * 0.04, jitter: 0.1, taperIn: 2.5, taperOut: 3.5 },
        );
        tat += 20;
      }
    }

    // 6b. Under-deck bridge shadow water strokes (closer together directly below the span)
    const under = compact ? 5 : 8;
    for (let i = 0; i < under; i++) {
      const x = spanL + (spanR - spanL) * ((i + 0.18 + r() * 0.64) / under);
      const y = deckYAt(x) + (9 + (i % 3) * 6 + r() * 6) * sc;
      ripple(x, y, (26 + r() * 44) * sc, 0.58 + r() * 0.09, sw(1.15), 16);
    }

    // 6c. Open bay perspective ripples (delicate short whispers near SF, longer calm swells nearer foreground)
    const openCount = compact ? 8 : 14;
    for (let i = 0; i < openCount; i++) {
      const d = (i + 0.3 + (r() - 0.5) * 0.35) / openCount;
      for (let tries = 0; tries < 8; tries++) {
        const x = w * (0.12 + r() * 0.8);
        const top = Math.max(horizonY + 12 * sc, deckYAt(x) + 16 * sc);
        const bottom = fgTopAt(x) - 10 * sc;
        if (bottom - top < 12) continue;
        const y = top + (bottom - top) * Math.pow(d, 1.15);
        const len = (28 + 104 * d) * sc * (0.7 + r() * 0.5);
        if (ripple(x, y, len, 0.44 + 0.16 * d, sw(0.95 + 0.28 * d), 14)) break;
      }
    }
  }

  // =========================================================================
  // ACT 7 (1.80s -> 2.55s): BROAD SIDE-OF-PENCIL TONAL WASHES + CONTINUOUS
  // SCULPTURAL DIRECTIONAL HATCHING & CROSS-HATCHING
  // Gives the Marin headland, rocky bluff, Presidio trees, and foreground
  // brush cohesive velvety graphite mass instead of isolated eyelash tufts.
  // =========================================================================
  const washes: TimedWash[] = [];

  // 7w-a. Organic tapered 2H whisper wash nestled between the Presidio ridge and waterfront (zero rectangular cutoff)
  {
    const coastSorted = [...sfCoastScreen].sort((a, b) => a.x - b.x);
    const coastYAt = (sx: number): number => {
      if (coastSorted.length < 2) return horizonY + 26 * sc;
      if (sx <= coastSorted[0].x) return coastSorted[0].y;
      for (let i = 1; i < coastSorted.length; i++) {
        if (sx <= coastSorted[i].x) {
          const frac = (sx - coastSorted[i - 1].x) / Math.max(1e-3, coastSorted[i].x - coastSorted[i - 1].x);
          return coastSorted[i - 1].y + (coastSorted[i].y - coastSorted[i - 1].y) * frac;
        }
      }
      return coastSorted[coastSorted.length - 1].y;
    };

    const az0 = Math.max(azMin, 118);
    const az1 = Math.min(azMax, 152);
    const steps = 18;
    const upper: Pt[] = [];
    const lower: Pt[] = [];
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const az = az0 + frac * (az1 - az0);
      const ridgeEl = sfRidgeElAt(az);
      const [px, topY] = projectAzEl(az, ridgeEl - 0.16);
      if (px < -10 || px > w + 10) continue;
      const clipY = fgTopAt(clamp(px, 0, w)) - 3;
      const yT = Math.min(topY, clipY);
      const baseY = Math.min(coastYAt(px) - 1, clipY);
      // gently pinch left tip to zero thickness near Crissy Field so the wash feathers naturally
      const taper = smoothstep(0.0, 0.28, frac);
      const yB = yT + Math.max(0.5, (baseY - yT) * taper);
      upper.push({ x: px, y: yT });
      lower.push({ x: px, y: yB });
    }
    const pPoly = [...upper, ...lower.reverse()];
    if (upper.length >= 4) {
      const firstP = upper[0];
      const lastP = upper[upper.length - 1];
      washes.push({
        wash: {
          poly: pPoly,
          angle: -6 * D2R,
          from: { x: firstP.x, y: firstP.y },
          to: { x: lastP.x, y: lastP.y + 22 * sc },
          density: 0.1,
          seed: nextSeed(),
        },
        step: { at: 1620, dur: 280 },
      });
    }
  }

  // 7w-b. Marin headland broad side-of-4B-pencil tonal shadow wash (sunlit upper-left ridge -> dark steep flank)
  if (hillEnd > 32) {
    const hPoly: Pt[] = [];
    const n = 36;
    for (let i = 0; i <= n; i++) {
      const sx = (i / n) * hillEnd;
      hPoly.push({ x: sx, y: hillAt(sx) + 1 });
    }
    for (let i = n; i >= 0; i--) {
      const sx = (i / n) * hillEnd;
      hPoly.push({ x: sx, y: Math.min(h + 4, brushAt(sx) + 6) });
    }
    washes.push({
      wash: {
        poly: hPoly,
        angle: 56 * D2R,
        from: { x: hillEnd * 0.14, y: hillAt(hillEnd * 0.14) },
        to: { x: hillEnd * 0.88, y: Math.min(h, brushAt(hillEnd * 0.72)) },
        density: 0.28,
        seed: nextSeed(),
      },
      step: { at: 1780, dur: 520 },
    });
  }

  // 7w-c. Foreground coyote brush velvety lower hillside shadow wash (only where the brush shoulder is visible)
  {
    let brushEnd = 0;
    for (let sx = 0; sx <= w; sx += 4) {
      if (brushAt(sx) < h - 1) brushEnd = sx;
    }
    if (brushEnd > 24) {
      const bPoly: Pt[] = [];
      const n = 36;
      const span = Math.min(w, brushEnd + 10);
      for (let i = 0; i <= n; i++) {
        const sx = (i / n) * span;
        bPoly.push({ x: sx, y: Math.min(h + 4, brushAt(sx) + 1.5) });
      }
      bPoly.push({ x: span + 4, y: h + 4 }, { x: -4, y: h + 4 });
      washes.push({
        wash: {
          poly: bPoly,
          angle: 118 * D2R,
          from: { x: span * 0.92, y: Math.min(h, brushAt(span * 0.85)) },
          to: { x: span * 0.08, y: h },
          density: 0.25,
          seed: nextSeed(),
        },
        step: { at: 1880, dur: 540 },
      });
    }
  }

  const hatchEntries: Entry[] = [...towerHatchEntries];
  {
    const frameFade = (x: number, y: number) =>
      smoothstep(0, w * 0.03, x) * smoothstep(0, w * 0.04, w - x) * smoothstep(0, Math.max(5, h * 0.025), h - y);
    const inHeadland = (x: number, y: number) =>
      x > 1 && x < w - 1 && y > hillAt(x) + 1.5 * sc && y < Math.min(h - 1, brushAt(x) - 1.5 * sc);
    const inBrush = (x: number, y: number) => x > 1 && x < w - 1 && y < h - 1 && y > brushAt(x) + 1.5 * sc;

    type HatchStroke = {
      x: number;
      y: number;
      ang: number;
      len: number;
      shade: number;
      cross: boolean;
      widthScale: number;
      mass: "headland" | "brush";
    };
    const batches: HatchStroke[][] = [];

    /** builds a cohesive flowing cluster of organic hand-drawn hatch strokes with gentle wrist fan */
    const addCluster = (
      x0: number,
      x1: number,
      topFn: (x: number) => number,
      angleFn: (x: number) => number,
      shade: number,
      baseLen: number,
      spacing: number,
      opts: { cross?: boolean; insetExtra?: number; widthScale?: number; mass?: "headland" | "brush" } = {},
    ) => {
      const span = x1 - x0;
      if (span < 4) return;
      const n = Math.min(16, Math.max(4, Math.round(span / spacing)));
      const clusterDrift = (r() - 0.5) * 7 * D2R;
      const group: HatchStroke[] = [];
      for (let k = 0; k < n; k++) {
        const frac = (k + 0.5) / n;
        const x = x0 + frac * span + (r() - 0.5) * spacing * 0.55;
        const arch = 1 - 0.28 * (2 * frac - 1) ** 2;
        const rhythm = k % 2 ? 0.62 + r() * 0.34 : 0.88 + r() * 0.34;
        const inset = (1.4 + r() * 3.8 + (opts.insetExtra ?? 0) + (r() < 0.3 ? 4 + r() * 9 : 0)) * sc;
        const wristFan = (frac - 0.5) * 9 * D2R + (r() - 0.5) * 8 * D2R + clusterDrift;
        group.push({
          x,
          y: topFn(x) + inset,
          ang: angleFn(x) + wristFan,
          len: baseLen * arch * rhythm,
          shade,
          cross: !!opts.cross,
          widthScale: opts.widthScale ?? 1,
          mass: opts.mass ?? "headland",
        });
      }
      batches.push(group);
    };

    // 7a. Marin headland continuous sculptural contour hatching across upper ridge AND lower interior slope
    if (hillEnd > 30) {
      const hillAngle = (x: number) => {
        const t = Math.atan(slopeAt(headY, x));
        return t + clamp(52 * D2R - t * 0.42, 34 * D2R, 62 * D2R);
      };
      // Tier 1: continuous overlapping sweeps hanging from the headland skyline
      const ridgeN = compact ? 5 : 8;
      for (let i = 0; i < ridgeN; i++) {
        const segW = hillEnd / ridgeN;
        const x0 = Math.max(2, i * segW - segW * 0.22);
        const x1 = Math.min(hillEnd - 2, (i + 1) * segW + segW * 0.22);
        const c = (x0 + x1) * 0.5;
        const shade = (0.46 + 0.54 * (c / hillEnd)) * frameFade(c, hillAt(c) + 10);
        if (shade < 0.14) continue;
        addCluster(x0, x1, hillAt, hillAngle, shade, (32 + 48 * shade) * sc, (5.4 - 1.7 * shade) * sc);
      }

      // Tier 2: deeper mid-slope & lower-belly contour strokes so the headland has sculptural 3D volume (no white belly!)
      const midN = compact ? 4 : 6;
      for (let i = 0; i < midN; i++) {
        const segW = (hillEnd * 0.92) / midN;
        const x0 = Math.max(4, i * segW);
        const x1 = Math.min(hillEnd - 4, (i + 1) * segW + segW * 0.28);
        const c = (x0 + x1) * 0.5;
        const avail = Math.min(h - 6, brushAt(c)) - hillAt(c);
        if (avail < 26 * sc) continue;
        const shade = (0.48 + 0.52 * (c / hillEnd)) * frameFade(c, hillAt(c) + avail * 0.45);
        addCluster(
          x0,
          x1,
          (x) => hillAt(x) + Math.min(avail * 0.36, (18 + i * 4) * sc),
          (x) => hillAngle(x) + 8 * D2R,
          shade * 0.88,
          (28 + 38 * shade) * sc,
          (6.2 - 1.5 * shade) * sc,
          { widthScale: 0.92 },
        );
      }

      // Tier 3: deep cross-hatching in the shadowed right flank & rocky cliff faces above the North Tower
      const crossN = compact ? 3 : 5;
      for (let i = 0; i < crossN; i++) {
        const c = hillEnd * (0.28 + ((i + 0.45) / crossN) * 0.64);
        const half = ((26 + r() * 32) * sc) / 2;
        const shade = (0.56 + 0.44 * (c / hillEnd)) * frameFade(c, hillAt(c) + 16);
        if (shade < 0.18) continue;
        const crossAng = (x: number) => hillAngle(x) + (34 + r() * 10) * D2R;
        addCluster(
          Math.max(4, c - half),
          Math.min(hillEnd - 3, c + half),
          hillAt,
          crossAng,
          shade * 0.92,
          (22 + 32 * shade) * sc,
          (5.6 - 1.4 * shade) * sc,
          { cross: true, insetExtra: 5 + i * 4, widthScale: 0.86 },
        );
      }
    }

    // 7b. Continuous feathered foreground coyote brush shading (tucked on the visible Marin scrub shoulder)
    {
      const brushN = compact ? 7 : 13;
      const segW = w / brushN;
      for (let i = 0; i < brushN; i++) {
        const x0 = Math.max(2, i * segW - segW * 0.18);
        const x1 = Math.min(w - 2, (i + 1) * segW + segW * 0.18);
        const c = (x0 + x1) * 0.5;
        if (brushAt(c) >= h - 4) continue;
        const shade = (0.36 + 0.64 * (1 - c / w) ** 1.15) * frameFade(c, brushAt(c) + 8);
        if (shade < 0.14) continue;
        const lean = (52 + r() * 18) * D2R;
        const angle = (x: number) => Math.PI - lean + 0.55 * Math.atan(slopeAt(brushY, x));
        const len = (18 + 38 * shade ** 1.35) * sc;
        addCluster(x0, x1, brushAt, angle, shade, len, (4.8 - 1.4 * shade) * sc, { mass: "brush" });
      }

      // Deep lower-left cross-hatching in the shadowed coyote brush shoulder (left ~55% of frame)
      const leftCrossN = compact ? 3 : 6;
      for (let i = 0; i < leftCrossN; i++) {
        const c = w * (0.05 + ((i + 0.4) / leftCrossN) * 0.48);
        if (brushAt(c) >= h - 4) continue;
        const half = ((24 + r() * 32) * sc) / 2;
        const shade = (0.58 + 0.42 * (1 - c / (w * 0.6))) * frameFade(c, brushAt(c) + 10);
        if (shade < 0.18) continue;
        const crossAngle = (x: number) => (40 + r() * 16) * D2R + 0.4 * Math.atan(slopeAt(brushY, x));
        addCluster(
          Math.max(2, c - half),
          Math.min(w * 0.62, c + half),
          brushAt,
          crossAngle,
          shade * 0.86,
          (18 + 26 * shade) * sc,
          (5.4 - 1.2 * shade) * sc,
          { cross: true, insetExtra: 4 + i * 2, widthScale: 0.85, mass: "brush" },
        );
      }
    }

    // Schedule hatching batches smoothly across 1.84s -> 2.55s
    const batchGap = Math.min(26, 520 / Math.max(1, batches.length));
    batches.forEach((group, bi) => {
      let at = 1840 + bi * batchGap + r() * 14;
      for (const s of group) {
        const ux = Math.cos(s.ang);
        const uy = Math.sin(s.ang);
        const bow = (r() - 0.5) * 2.6 * sc;
        const pts: Point[] = [];
        for (let i = 0; i <= 6; i++) {
          const q = i / 6;
          const b = bow * 4 * q * (1 - q);
          pts.push({
            x: s.x + ux * q * s.len - uy * b,
            y: s.y + uy * q * s.len + ux * b,
            p: (0.78 - 0.38 * q * q) * (0.86 + r() * 0.22),
          });
        }
        const run = longestRun(pts, s.mass === "brush" ? inBrush : inHeadland);
        if (run.length < 3) continue;
        const dur = 18 + s.len * 0.48;
        addStroke(hatchEntries, run, at, dur, {
          width: sw((0.92 + 0.42 * s.shade) * s.widthScale) * (0.86 + r() * 0.26),
          tone: (s.cross ? 0.52 : 0.54 + 0.46 * s.shade) * (0.86 + r() * 0.24),
          jitter: 0.14,
          taperIn: 2.2,
          taperOut: Math.min(12, s.len * 0.46),
          step: 2.5,
        });
        at += dur * 0.34 + 3 + r() * 4;
      }
    });
  }

  const layers = [
    makeLayer("horizon", horizonEntries, FAINT_TOOTH),
    makeLayer("towers", towerEntries),
    makeLayer("cables", cableEntries),
    makeLayer("deck", deckEntries),
    makeLayer("water", waterEntries, FAINT_TOOTH),
    makeLayer("headland", headlandEntries),
    makeLayer("hatching", hatchEntries),
  ].filter((l): l is SketchLayer => l !== null);

  const washEnd = washes.reduce((m, wItem) => Math.max(m, wItem.step.at + wItem.step.dur), 0);
  const totalDuration = layers.reduce(
    (max, l) => l.steps.reduce((m, s) => Math.max(m, s.at + s.dur), max),
    Math.max(2400, washEnd),
  );

  return { width: w, height: h, layers, washes, totalDuration };
}
