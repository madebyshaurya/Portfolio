// Core graphite stroke geometry: turns any polyline or curve of points (with
// optional per-point pressure) into realistic 2B-6B pencil strokes, complete
// with landing pressure, speed-thinning, curvature-coupled weight, lift-off
// flick, bevelled dry-graphite edge, broken directional streaks, and a
// curvature-aware timing curve so the hand naturally slows into turns.
// Pure functions, no DOM.

export type Pt = { x: number; y: number };

/** a polyline/curve vertex with optional pressure (0..1; defaults to natural hand curve) */
export type Point = { x: number; y: number; p?: number };

export type Box = { x: number; y: number; w: number; h: number };

/** compact typed stroke samples for high-speed canvas rendering (zero SVG string parsing) */
export type StrokeGeom = {
  /** sample count */
  n: number;
  /** spine x, y */
  x: Float32Array;
  y: Float32Array;
  /** unit normal nx, ny */
  nx: Float32Array;
  ny: Float32Array;
  /** cumulative arc length from 0 to length */
  cum: Float32Array;
  /** effective pressure [0..1] */
  p: Float32Array;
  /** end taper ramp [0..1] */
  ramp: Float32Array;
  /** main half-widths + and - */
  halfPos: Float32Array;
  halfNeg: Float32Array;
  /** dry-dust bevel half-widths + and - */
  bedPos: Float32Array;
  bedNeg: Float32Array;
  /** firm pressure core half-width (0 where pressure is light) */
  coreHalf: Float32Array;
  /** core offset along normal (toward firm bevel side) */
  coreShift: number;
  /** per-stroke deterministic seed for canvas lead-groove fibres */
  seed: number;
  /** tight bounds in user space */
  box: Box;
};

export type Stroke = {
  /** wider, soft dry-graphite bed along the bevelled edge (catches tall paper peaks) */
  bed: string;
  /** main graphite deposit outline, wider where the hand pressed harder */
  d: string;
  /** darker core broken into heavy-pressure runs ("" if none) */
  core: string;
  /** directional graphite grain streaks in three weights [light, mid, dark] */
  grain: [string, string, string];
  /** centreline in drawing order, for the reveal mask */
  spine: string;
  /** centreline arc length in px */
  length: number;
  /** nominal full stroke width in px, for mask stroke width */
  width: number;
  /** pressure / darkness multiplier (1 = 2B, >1 = firm 4B-6B, <1 = light 2H/HB) */
  tone: number;
  /** 33-entry LUT mapping elapsed time fraction u in [0,1] -> path fraction s/L in [0,1] */
  timing: number[];
  /** a `continuous` gesture's chunk: the share of the whole gesture's time it takes, as [from, to] in [0, 1] */
  span?: [number, number];
  /** optional compact typed geometry for direct Retina canvas rendering */
  geom?: StrokeGeom;
};

export type StrokeTiming = { at: number; dur: number };

export type StrokeOptions = {
  /** full width in px at pressure 1 (default 2.2) */
  width?: number;
  /** integer seed; omit for fresh random per call */
  seed?: number;
  /** distance in px for the pencil to land (default 4) */
  taperIn?: number;
  /** distance in px for the lift-off flick (default 8) */
  taperOut?: number;
  /** darkness/softness multiplier (default 1) */
  tone?: number;
  /** organic hand-tremor wander in px perpendicular to path (default 0.22) */
  jitter?: number;
  /** outline only, no streaks/core/bed (for 1px crisp resting lines) */
  bare?: boolean;
  /** resample spacing along the path in px (default 1.5) */
  step?: number;
  /** input point indices at which to split the reveal into separate strokes */
  cuts?: number[];
  /** default pressure when points omit `p` (default 0.85) */
  pressure?: number;
  /** smooth polyline vertices through a Catmull-Rom spline before sampling (default true) */
  smooth?: boolean;
  /** stronger landing deposit at stroke start (default true) */
  heavyLand?: boolean;
  /**
   * the `cuts` split one unbroken gesture (default false): the hand keeps moving through them, so the
   * chunks share one timing curve and each carries its `span` of it, instead of easing in and out alone
   */
  continuous?: boolean;
  /** populate typed `geom` arrays for direct canvas rendering (default false) */
  withGeom?: boolean;
  /** build SVG path strings `bed`/`d`/`core`/`grain`/`spine` (default true; set false with `withGeom` for canvas-only sketches) */
  paths?: boolean;
};

type Sample = { x: number; y: number; p: number };

// ---------------------------------------------------------------------------
// randomness & math

/** stable 32-bit FNV-1a seed from a string */
export function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32 PRNG */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** fresh client-side 32-bit random seed, unique per visit */
export function freshSeed(): number {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] || 1;
  }
  return ((Math.random() * 0xffffffff) >>> 0) || 1;
}

/** smooth multi-sine wander along arc length s (wavelengths in px) */
export function wander(r: () => number, amp: number, wavelengths: number[]) {
  const parts = wavelengths.map((l) => ({
    k: (Math.PI * 2) / (l * (0.72 + r() * 0.56)),
    ph: r() * Math.PI * 2,
    a: 0.45 + r() * 0.55,
  }));
  const norm = parts.reduce((s, p) => s + p.a, 0) || 1;
  return (s: number) => (amp * parts.reduce((sum, p) => sum + p.a * Math.sin(s * p.k + p.ph), 0)) / norm;
}

const smoothstep = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const f = (n: number) => (Math.round(n * 100) / 100).toString();

/** minimum jerk easing: zero velocity and acceleration at both ends */
export function handEase(t: number): number {
  const u = clamp01(t);
  return u * u * u * (10 - 15 * u + 6 * u * u);
}

/** evaluate a stroke's curvature-aware timing LUT at normalized elapsed time u in [0, 1] */
export function evalTiming(timing: readonly number[] | undefined, u: number): number {
  const t = clamp01(u);
  if (!timing || timing.length < 2) return handEase(t);
  const last = timing.length - 1;
  const idx = t * last;
  const i = Math.min(last - 1, Math.floor(idx));
  const frac = idx - i;
  return timing[i] + (timing[i + 1] - timing[i]) * frac;
}

/** schedules a sequence of strokes at natural hand speed with short breaths between */
export function scheduleStrokes(
  strokes: readonly Stroke[],
  opts?: { start?: number; pause?: number; speedPxPerSec?: number; minDur?: number; maxDur?: number },
): StrokeTiming[] {
  const pause = opts?.pause ?? 55;
  const speed = opts?.speedPxPerSec ?? 360;
  const minDur = opts?.minDur ?? 110;
  const maxDur = opts?.maxDur ?? 720;
  let at = opts?.start ?? 0;
  return strokes.map((s) => {
    const dur = Math.min(maxDur, Math.max(minDur, 75 + (s.length / speed) * 1000));
    const step = { at, dur };
    at += dur + pause;
    return step;
  });
}

// ---------------------------------------------------------------------------
// resampling & timing LUT

function catmullRom(p0: Sample, p1: Sample, p2: Sample, p3: Sample, t: number): Sample {
  const t2 = t * t;
  const t3 = t2 * t;
  const blend = (a: number, b: number, c: number, d: number) =>
    0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
  return {
    x: blend(p0.x, p1.x, p2.x, p3.x),
    y: blend(p0.y, p1.y, p2.y, p3.y),
    p: clamp01(blend(p0.p, p1.p, p2.p, p3.p)),
  };
}

/** computes an (N+1)-entry time->distance LUT combining minimum-jerk ends with curvature slow-down */
function buildTimingLut(samples: Sample[], start: number, end: number, cum: number[], N = 32): number[] {
  const segLen = cum[end] - cum[start];
  if (end <= start + 1 || segLen < 1e-3) {
    return Array.from({ length: N + 1 }, (_, i) => handEase(i / N));
  }

  // time cost per sample interval: slows proportionally to local turning angle (two-thirds power law)
  const m = end - start;
  const cost = new Float64Array(m + 1);
  for (let k = 1; k <= m; k++) {
    const i = start + k;
    const ds = Math.max(0.01, cum[i] - cum[i - 1]);
    let turn = 0;
    if (i > start && i < end) {
      const ax = samples[i].x - samples[i - 1].x;
      const ay = samples[i].y - samples[i - 1].y;
      const bx = samples[i + 1].x - samples[i].x;
      const by = samples[i + 1].y - samples[i].y;
      const la = Math.hypot(ax, ay);
      const lb = Math.hypot(bx, by);
      if (la > 1e-3 && lb > 1e-3) {
        const dot = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));
        const angle = Math.acos(dot);
        turn = Math.pow(Math.min(3, angle / Math.max(ds, 1)), 0.55);
      }
    }
    const frac = (cum[i] - cum[start]) / segLen;
    const endWeight = 1 + 0.52 * Math.exp(-Math.pow(frac / 0.14, 2)) + 0.42 * Math.exp(-Math.pow((1 - frac) / 0.16, 2));
    cost[k] = cost[k - 1] + ds * (1 + 2.6 * turn) * endWeight;
  }
  const totalCost = cost[m] || 1;

  const lut: number[] = [];
  let cursor = 0;
  for (let q = 0; q <= N; q++) {
    const u = q / N;
    const uShaped = 0.48 * u + 0.52 * handEase(u);
    const target = uShaped * totalCost;
    while (cursor < m - 1 && cost[cursor + 1] < target) cursor++;
    const c0 = cost[cursor];
    const c1 = cost[cursor + 1];
    const frac = c1 > c0 ? (target - c0) / (c1 - c0) : 0;
    const s = cum[start + cursor] + (cum[start + cursor + 1] - cum[start + cursor]) * frac;
    lut.push(Math.round(clamp01((s - cum[start]) / segLen) * 10000) / 10000);
  }
  lut[0] = 0;
  lut[N] = 1;
  return lut;
}

/** the chunk [s0, s1] (fractions of the whole path) of a gesture timed by `whole`: its time span, and its own 33-entry LUT */
function sliceTiming(whole: readonly number[], s0: number, s1: number): { span: [number, number]; timing: number[] } {
  const N = whole.length - 1;
  const timeAt = (s: number) => {
    let i = 0;
    while (i < N - 1 && whole[i + 1] < s) i++;
    const a = whole[i];
    const b = whole[i + 1];
    return (i + (b > a ? clamp01((s - a) / (b - a)) : 0)) / N;
  };
  const t0 = s0 <= 0 ? 0 : timeAt(s0);
  const t1 = s1 >= 1 ? 1 : timeAt(s1);
  const timing = Array.from({ length: 33 }, (_, q) => {
    const s = evalTiming(whole, t0 + ((t1 - t0) * q) / 32);
    return Math.round(clamp01((s - s0) / Math.max(1e-6, s1 - s0)) * 10000) / 10000;
  });
  timing[0] = 0;
  timing[32] = 1;
  return { span: [t0, t1], timing };
}

// ---------------------------------------------------------------------------
// core stroke builder

/**
 * Turns any polyline or curve of points (with optional pressure) into one or
 * more realistic graphite strokes. Models a slightly bevelled 2B-6B pencil
 * lead: firm landing, subtle speed thinning, a clean edge broken naturally by
 * cotton paper tooth, a whisper of dry dust on the trailing chisel edge, broken
 * pressure core, and directional lead streaks running along the path.
 */
export function strokeFromPoints(points: readonly Point[], opts: StrokeOptions = {}): Stroke[] {
  if (points.length < 2) return [];
  const {
    width = 2.2,
    seed,
    taperIn = 4,
    taperOut = 8,
    tone = 1,
    jitter = 0.22,
    bare = false,
    step = 1.5,
    cuts = [],
    pressure = 0.85,
    smooth = true,
    heavyLand = true,
    continuous = false,
    withGeom = false,
    paths = true,
  } = opts;

  const resolvedSeed = seed ?? freshSeed();
  const r = rng(resolvedSeed);
  const raw: Sample[] = points.map((pt) => ({ x: pt.x, y: pt.y, p: pt.p ?? pressure }));

  // resample polyline (optionally Catmull-Rom smoothed) to uniform ~`step` px intervals
  const samples: Sample[] = [];
  const cutSet = new Set(cuts);
  const mappedCuts: number[] = [];
  for (let i = 0; i < raw.length - 1; i++) {
    const p0 = raw[Math.max(0, i - 1)];
    const p1 = raw[i];
    const p2 = raw[i + 1];
    const p3 = raw[Math.min(raw.length - 1, i + 2)];
    const segDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const sub = Math.max(1, Math.ceil(segDist / step));
    if (i === 0) samples.push({ ...p1 });
    for (let k = 1; k <= sub; k++) {
      const t = k / sub;
      const s = smooth
        ? catmullRom(p0, p1, p2, p3, t)
        : {
            x: p1.x + (p2.x - p1.x) * t,
            y: p1.y + (p2.y - p1.y) * t,
            p: p1.p + (p2.p - p1.p) * t,
          };
      samples.push(s);
    }
    if (cutSet.has(i + 1) && i + 1 < raw.length - 1) {
      mappedCuts.push(samples.length - 1);
    }
  }

  // subtle hand tremor perpendicular to travel, zero at endpoints
  const n = samples.length;
  if (n < 2) return [];
  const cum = [0];
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y);
  }
  const total = cum[n - 1] || 1;

  if (jitter > 0.005) {
    const wob = wander(r, jitter, [19, 43, 89]);
    for (let i = 1; i < n - 1; i++) {
      const a = samples[i - 1];
      const b = samples[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const env = Math.sin(Math.PI * (cum[i] / total));
      const o = wob(cum[i]) * env;
      samples[i].x += (-dy / len) * o;
      samples[i].y += (dx / len) * o;
    }
    cum[0] = 0;
    for (let i = 1; i < n; i++) {
      cum[i] = cum[i - 1] + Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y);
    }
  }

  const finalTotal = cum[n - 1] || 1;
  const tin = Math.min(0.32, taperIn / finalTotal);
  const tout = Math.min(0.45, taperOut / finalTotal);

  // bevel direction: a hand-held pencil leans slightly to one side, making one edge crisp and the other feathered
  const bevelSign = r() < 0.5 ? 1 : -1;
  const pWander = wander(r, 0.11, [22, 54, 118]);
  // slow worn-lead contact width drift; crisp granular micro-breakup comes from the cotton-paper heightfield
  const eTopW = wander(r, 0.08, [12, 29]);
  const eBotW = wander(r, 0.08, [14, 33]);

  const nx = new Float64Array(n);
  const ny = new Float64Array(n);
  const ramp = new Float64Array(n);
  const effP = new Float64Array(n);
  const halfPos = new Float64Array(n);
  const halfNeg = new Float64Array(n);
  const bedPos = new Float64Array(n);
  const bedNeg = new Float64Array(n);
  const coreHalf = new Float64Array(n);
  const coreShift = -bevelSign * width * 0.1;

  for (let i = 0; i < n; i++) {
    const a = samples[Math.max(0, i - 1)];
    const b = samples[Math.min(n - 1, i + 1)];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    nx[i] = -dy / len;
    ny[i] = dx / len;

    const t = cum[i] / finalTotal;
    // crisp landing, graceful pointed lift-off taper
    const rIn = smoothstep(clamp01(t / Math.max(tin, 1e-4)));
    const rOutRaw = clamp01((1 - t) / Math.max(tout, 1e-4));
    const rOut = Math.pow(smoothstep(rOutRaw), 0.92);
    ramp[i] = rIn * rOut;

    // firm touch at landing, subtle fast-middle thinning, organic breath along the run
    const landBump = heavyLand ? 0.075 * Math.exp(-Math.pow((t - tin * 0.85) / Math.max(0.07, tin * 1.6), 2)) : 0;
    const midThin = -0.065 * Math.sin(Math.PI * t);
    const p = clamp01(samples[i].p + landBump + midThin + (bare ? 0 : pWander(cum[i])));
    effP[i] = p;

    const baseHalf = (width / 2) * (0.28 + 0.72 * p) * (bare ? 0.35 + 0.65 * ramp[i] : 0.12 + 0.88 * ramp[i]);
    const edgeA = bare ? 0 : eTopW(cum[i]) * Math.min(0.95, width * 0.32);
    const edgeB = bare ? 0 : eBotW(cum[i]) * Math.min(0.95, width * 0.32);

    halfPos[i] = Math.max(0.06, baseHalf * (bevelSign > 0 ? 1.06 : 0.94) + edgeA * ramp[i]);
    halfNeg[i] = Math.max(0.06, baseHalf * (bevelSign < 0 ? 1.06 : 0.94) + edgeB * ramp[i]);

    // fine halo of dry graphite grazing the tallest cotton peaks off the trailing chisel edge
    const feather = bare ? 0 : Math.min(0.48, 0.12 + width * 0.11) * ramp[i];
    bedPos[i] = halfPos[i] + feather * (bevelSign > 0 ? 1.4 : 0.48);
    bedNeg[i] = halfNeg[i] + feather * (bevelSign < 0 ? 1.4 : 0.48);

    // pressure core: kicks in smoothly on firm stretches, offset subtly toward the firm bevel keel
    coreHalf[i] = bare ? 0 : (width / 2) * 0.46 * ramp[i] * clamp01((p - 0.56) / 0.44);
  }

  // split into reveal chunks at any cut indices
  const edges = [0, ...mappedCuts.filter((c) => c > 0 && c < n - 1).sort((a, b) => a - b), n - 1];
  const chunkOf = (i: number) => {
    let k = 0;
    while (k < edges.length - 2 && i >= edges[k + 1]) k++;
    return k;
  };
  const grain: [string[], string[], string[]][] = edges.slice(1).map(() => [[], [], []]);
  const cores: string[][] = edges.slice(1).map(() => []);

  const at = (i: number, off: number) => `${f(samples[i].x + nx[i] * off)} ${f(samples[i].y + ny[i] * off)}`;
  const band = (a: number, b: number, lo: (i: number) => number, hi: (i: number) => number) => {
    const L: string[] = [];
    const R: string[] = [];
    for (let i = a; i <= b; i++) {
      L.push(at(i, hi(i)));
      R.push(at(i, lo(i)));
    }
    return `M${L.join("L")}L${R.reverse().join("L")}Z`;
  };

  if (paths && !bare) {
    // break the pressure core into natural continuous runs wherever coreHalf > 0.08
    let ci = 0;
    while (ci < n - 1) {
      while (ci < n - 1 && coreHalf[ci] < 0.08) ci++;
      let cj = ci;
      while (cj < n - 1 && coreHalf[cj] >= 0.08) cj++;
      if (cj > ci + 1) {
        let a = ci;
        while (a < cj) {
          const c = chunkOf(a);
          const b = Math.min(cj, edges[c + 1]);
          if (b > a) {
            cores[c].push(band(a, b, (q) => coreShift - coreHalf[q], (q) => coreShift + coreHalf[q]));
          }
          a = b === a ? a + 1 : b;
        }
      }
      ci = cj + 1;
    }

    // directional graphite grain fibres running along the worn lead face, kept inside the stroke
    const count = width >= 2.4 ? 7 : width >= 1.5 ? 5 : 3;
    for (let k = 0; k < count; k++) {
      const u = -0.74 + (1.48 * (k + 0.5)) / count + (r() - 0.5) * 0.12;
      const edge = Math.abs(u);
      const onFirmSide = u * bevelSign < 0;
      const shade = edge < 0.3 ? 2 : onFirmSide ? (r() < 0.6 ? 2 : 1) : r() < 0.65 ? 0 : 1;
      const fh = 0.12 + r() * 0.11;
      const drift = wander(r, 0.08, [16, 39]);
      const off = (i: number) => {
        const o = (u >= 0 ? u * halfPos[i] : u * halfNeg[i]) + drift(cum[i]) * ramp[i];
        return Math.min(halfPos[i] - fh, Math.max(-halfNeg[i] + fh, o));
      };
      let i = 0;
      let on = r() < 0.8;
      while (i < n - 1) {
        const runPx = on
          ? edge < 0.5
            ? 8 + r() * 34
            : 4 + r() * 16
          : 1.2 + r() * (edge < 0.5 ? 2.4 : 4.2);
        let j = i;
        while (j < n - 1 && cum[j] - cum[i] < runPx) j++;
        if (on && j > i) {
          let a = i;
          while (a < j) {
            const c = chunkOf(a);
            const b = Math.min(j, edges[c + 1]);
            if (b > a) {
              grain[c][shade].push(
                band(
                  a,
                  b,
                  (q) => off(q) - fh * (0.35 + 0.65 * ramp[q]),
                  (q) => off(q) + fh * (0.35 + 0.65 * ramp[q]),
                ),
              );
            }
            a = b === a ? a + 1 : b;
          }
        }
        i = j;
        on = !on;
      }
    }
  }

  const whole = continuous && edges.length > 2 ? buildTimingLut(samples, 0, n - 1, cum, 256) : null;

  return edges.slice(1).map((end, c) => {
    const start = edges[c];
    const sliced = whole ? sliceTiming(whole, cum[start] / finalTotal, cum[end] / finalTotal) : null;
    const len = cum[end] - cum[start];

    let geom: StrokeGeom | undefined;
    if (withGeom) {
      const m = end - start + 1;
      const gx = new Float32Array(m);
      const gy = new Float32Array(m);
      const gnx = new Float32Array(m);
      const gny = new Float32Array(m);
      const gcum = new Float32Array(m);
      const gp = new Float32Array(m);
      const gramp = new Float32Array(m);
      const ghp = new Float32Array(m);
      const ghn = new Float32Array(m);
      const gbp = new Float32Array(m);
      const gbn = new Float32Array(m);
      const gch = new Float32Array(m);
      const c0 = cum[start];
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (let k = 0; k < m; k++) {
        const idx = start + k;
        const sx = samples[idx].x;
        const sy = samples[idx].y;
        const pad = Math.max(bedPos[idx], bedNeg[idx]) + 1;
        if (sx - pad < x0) x0 = sx - pad;
        if (sx + pad > x1) x1 = sx + pad;
        if (sy - pad < y0) y0 = sy - pad;
        if (sy + pad > y1) y1 = sy + pad;
        gx[k] = sx;
        gy[k] = sy;
        gnx[k] = nx[idx];
        gny[k] = ny[idx];
        gcum[k] = cum[idx] - c0;
        gp[k] = effP[idx];
        gramp[k] = ramp[idx];
        ghp[k] = halfPos[idx];
        ghn[k] = halfNeg[idx];
        gbp[k] = bedPos[idx];
        gbn[k] = bedNeg[idx];
        gch[k] = coreHalf[idx];
      }
      geom = {
        n: m,
        x: gx,
        y: gy,
        nx: gnx,
        ny: gny,
        cum: gcum,
        p: gp,
        ramp: gramp,
        halfPos: ghp,
        halfNeg: ghn,
        bedPos: gbp,
        bedNeg: gbn,
        coreHalf: gch,
        coreShift,
        seed: (resolvedSeed ^ Math.imul(c + 1, 2654435761)) >>> 0,
        box: Number.isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 },
      };
    }

    let spineStr = "";
    let bedStr = "";
    let dStr = "";
    if (paths) {
      const spine: string[] = [];
      for (let i = start; i <= end; i++) spine.push(`${f(samples[i].x)} ${f(samples[i].y)}`);
      spineStr = `M${spine.join("L")}`;
      bedStr = bare ? "" : band(start, end, (i) => -bedNeg[i], (i) => bedPos[i]);
      dStr = band(start, end, (i) => -halfNeg[i], (i) => halfPos[i]);
    }

    return {
      bed: bedStr,
      d: dStr,
      core: paths ? cores[c].join("") : "",
      grain: (paths ? grain[c].map((g) => g.join("")) : ["", "", ""]) as [string, string, string],
      spine: spineStr,
      length: len,
      width,
      tone,
      timing: sliced ? sliced.timing : buildTimingLut(samples, start, end, cum),
      ...(sliced ? { span: sliced.span } : {}),
      ...(geom ? { geom } : {}),
    };
  });
}

// ---------------------------------------------------------------------------
// bounding box helpers

export function bboxOfPaths(ds: readonly string[]): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const d of ds) {
    if (!d) continue;
    const nums = d.match(/-?\d+(?:\.\d+)?/g);
    if (!nums) continue;
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = +nums[i];
      const y = +nums[i + 1];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function padBox(b: Box, p: number): Box {
  return {
    x: Math.floor(b.x - p),
    y: Math.floor(b.y - p),
    w: Math.ceil(b.w + 2 * p),
    h: Math.ceil(b.h + 2 * p),
  };
}

export function unionBox(a: Box, b: Box): Box {
  if (a.w <= 0 && a.h <= 0) return b;
  if (b.w <= 0 && b.h <= 0) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function bboxOfStrokes(strokes: readonly Stroke[], pad = 6): Box {
  let box: Box = { x: 0, y: 0, w: 0, h: 0 };
  const pathList: string[] = [];
  for (const s of strokes) {
    if (s.geom) {
      box = unionBox(box, s.geom.box);
    } else {
      if (s.bed) pathList.push(s.bed);
      if (s.d) pathList.push(s.d);
    }
  }
  if (pathList.length) box = unionBox(box, bboxOfPaths(pathList));
  return padBox(box, pad);
}

// ---------------------------------------------------------------------------
// hand-drawn "?" glyph (two strokes: hook + dot)

export type QuestionMarkOptions = {
  /** overall height in px (default 32; tuned for 28-40 px) */
  height?: number;
  /** top-left anchor x in px (default 0) */
  x?: number;
  /** top-left anchor y in px (default 0) */
  y?: number;
  /** stroke width in px (default height * 0.082) */
  width?: number;
  /** graphite tone multiplier (default 1.08) */
  tone?: number;
  /** deterministic seed; omit for fresh unique hand variation */
  seed?: number;
};

/**
 * Hand-drawn "?" written as two strokes: a fluid hook (slowing around the
 * crown and tucking cleanly into a short stem) followed by a firm pencil dot.
 * Nominal box is roughly `height * 0.68` wide by `height` tall from `(x, y)`.
 */
export function questionMark(opts: QuestionMarkOptions = {}): Stroke[] {
  const { height = 32, x = 0, y = 0, tone = 1.08, seed } = opts;
  const r = rng(seed ?? freshSeed());
  const w = height * (0.63 + (r() - 0.5) * 0.08);
  const sw = opts.width ?? Math.max(1.85, height * 0.084);
  const tilt = ((r() - 0.42) * 6.5 * Math.PI) / 180;
  const cx = x + w * 0.5;
  const cy = y + height * 0.5;

  const rot = (px: number, py: number, p: number): Point => {
    const dx = x + px * w - cx;
    const dy = y + py * height - cy;
    return {
      x: cx + dx * Math.cos(tilt) - dy * Math.sin(tilt),
      y: cy + dx * Math.sin(tilt) + dy * Math.cos(tilt),
      p,
    };
  };

  // distinct subtle character per visit while keeping clean legibility at 32px
  const j = () => (r() - 0.5) * 0.055;
  const crownLift = (r() - 0.5) * 0.035;
  const hookPts: Point[] = [
    rot(0.2 + j(), 0.25 + j(), 0.68),
    rot(0.32 + j(), 0.12 + crownLift, 0.88),
    rot(0.55 + j(), 0.09 + crownLift, 0.96),
    rot(0.77 + j(), 0.18 + j(), 0.94),
    rot(0.79 + j(), 0.34 + j(), 0.88),
    rot(0.64 + j(), 0.47 + j(), 0.84),
    rot(0.5 + j(), 0.56 + j(), 0.88),
    rot(0.49 + j(), 0.72 + j(), 0.72),
  ];

  const [hook] = strokeFromPoints(hookPts, {
    width: sw,
    seed: (r() * 0xffffffff) >>> 0,
    taperIn: Math.max(2, height * 0.08),
    taperOut: Math.max(3, height * 0.14),
    tone,
    jitter: Math.min(0.22, height * 0.0055),
    step: 1.0,
  });

  // real pencil dot: a tiny firm oval dab / micro-flick, never a compass circle
  const dx = 0.49 + (r() - 0.5) * 0.045;
  const dy = 0.885 + (r() - 0.5) * 0.03;
  const dab = 0.045 + r() * 0.016;
  const ang = (r() - 0.5) * 1.1;
  const dotPts: Point[] = [
    rot(dx - Math.cos(ang) * dab, dy - Math.sin(ang) * dab * 0.7, 0.92),
    rot(dx + Math.sin(ang) * dab * 0.35, dy - Math.cos(ang) * dab * 0.35, 1.0),
    rot(dx + Math.cos(ang) * dab, dy + Math.sin(ang) * dab * 0.7, 0.86),
  ];

  const [dot] = strokeFromPoints(dotPts, {
    width: sw * 1.16,
    seed: (r() * 0xffffffff) >>> 0,
    taperIn: 0.9,
    taperOut: 1.2,
    tone: tone * 1.1,
    jitter: 0.05,
    step: 0.7,
  });

  return [hook, dot].filter(Boolean);
}
