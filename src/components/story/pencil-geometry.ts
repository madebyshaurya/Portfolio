// Hand-drawn story marks built on the shared graphite primitives
// (src/components/pencil). Pure functions, no DOM: measured text line boxes
// come in, graphite Stroke arrays go out.

import {
  rng,
  seedOf,
  strokeFromPoints,
  wander,
  type Point,
  type Pt,
  type Stroke,
} from "@/components/pencil";

export { rng, seedOf, type Pt, type Stroke };

/** a line of marked text, measured relative to the layer it's drawn on */
export type Line = {
  x: number;
  y: number;
  w: number;
  h: number;
  /** the text's baseline, in the same space */
  baseline: number;
  /** the text's font size */
  size: number;
};

/** an inked rectangle (a glyph's actual ink, not its advance box), in layer space */
export type InkBox = { x0: number; x1: number; y0: number; y1: number };

/** what a loop has to go round, and the room it has: the ink of its glyphs, and the nearest ink either side */
export type LoopFit = { ink: InkBox[]; left: number; right: number };

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const smoothstep = (t: number) => t * t * (3 - 2 * t);
const DEG = Math.PI / 180;

/** samples a parametric centreline about every 2px (strokeFromPoints smooths and resamples further) */
function sampleCurve(length: number, at: (t: number) => Point): Point[] {
  const n = Math.max(8, Math.ceil(length / 2.5));
  return Array.from({ length: n + 1 }, (_, i) => at(i / n));
}

/** a cubic Bezier from a to d through c1, c2 */
function bezier(a: Pt, c1: Pt, c2: Pt, d: Pt, t: number): Pt {
  const m = 1 - t;
  return {
    x: m * m * m * a.x + 3 * m * m * t * c1.x + 3 * m * t * t * c2.x + t * t * t * d.x,
    y: m * m * m * a.y + 3 * m * m * t * c1.y + 3 * m * t * t * c2.y + t * t * t * d.y,
  };
}

/**
 * One pass of the pencil: a slight slant, an organic bow, gentle hand wander,
 * natural pressure breathing (firm landing, slight thinning through the fast
 * stretch), and a light lift-off hook over the last `hookLen` px.
 */
function passPoints(
  r: () => number,
  from: Pt,
  to: Pt,
  o: { bow: number; wobble: number; hook: number; hookLen: number; pressure: number },
): Point[] {
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  const ux = (to.x - from.x) / (len || 1);
  const uy = (to.y - from.y) / (len || 1);
  const wob = wander(r, o.wobble, [21, 49, 97]);
  const press = wander(r, 0.11, [34, 82]);
  const peak = 0.18 + r() * 0.44;
  const hookFrom = Math.max(0.55, 1 - o.hookLen / (len || 1));

  return sampleCurve(len, (t) => {
    const s = t * len;
    const h = clamp01((t - hookFrom) / (1 - hookFrom));
    const off = o.bow * Math.sin(Math.PI * t) + wob(s) - o.hook * h * h;
    // slightly firmer at the landing and around the natural pressure peak, tapering lightly at lift
    const land = 0.1 * Math.exp(-Math.pow(t / 0.11, 2));
    const lift = -0.22 * h * h;
    const p = o.pressure * (0.78 + 0.18 * Math.exp(-Math.pow((t - peak) / 0.34, 2)) + land + lift + press(s));
    return {
      x: from.x + ux * s - uy * off,
      y: from.y + uy * s + ux * off,
      p: clamp01(p),
    };
  });
}

// ---------------------------------------------------------------------------
// marks

/**
 * A line under a stretch of text. Three hands:
 * - "mark": an emphasis by hand, pressed firmly, climbing slightly as it goes,
 *   ending just past the last letter with a light flick up at the lift;
 * - "rest": the fine, light graphite line under a link. Given `snap` on a 1x
 *   screen, it stays level on a single device pixel row so it reads as one
 *   clean line instead of breaking into dashes;
 * - "hover": a firmer graphite line drawn along a link on hover.
 * `stop` is the x it must end before (the next glyph's ink, or a little into
 * the space before the next word), so a line never runs under what follows.
 */
export function underline(
  line: Line,
  seed: number,
  hand: "mark" | "rest" | "hover" = "mark",
  snap?: (y: number) => number,
  /** one device pixel in CSS px, for snapped 1x resting lines */
  px = 1,
  stop = Infinity,
): Stroke[] {
  const r = rng(seed);
  const end = (x: number) => Math.max(line.x + line.w * 0.6, Math.min(x, stop));

  if (hand === "mark") {
    // sits clear below the baseline, climbs 1.3-2.7px, and lifts within a few px of the last letter
    const drop = Math.max(3.6, line.size * (0.31 + r() * 0.06));
    const x0 = line.x + 0.6 - r() * 2.2;
    const x1 = end(line.x + line.w + 0.8 + r() * 2.6);
    const y0 = line.baseline + drop + r() * 0.9;
    const rise = 1.3 + r() * 1.4;
    const pts = passPoints(
      r,
      { x: x0, y: y0 },
      { x: x1, y: y0 - rise },
      {
        bow: (r() - 0.35) * 1.7,
        wobble: 0.38 + r() * 0.22,
        hook: 1.1 + r() * 0.9,
        hookLen: 6 + r() * 3,
        pressure: 0.96,
      },
    );
    return strokeFromPoints(pts, {
      width: 2.3 + r() * 0.36,
      seed: (r() * 0xffffffff) >>> 0,
      taperIn: 3.8 + r() * 1.6,
      taperOut: 8.5 + r() * 4.5,
      tone: 1.08 + r() * 0.14,
      jitter: 0.18,
      smooth: false,
    });
  }

  const rest = hand === "rest";
  const drop = Math.max(2.5, line.size * 0.21);

  if (rest && snap) {
    // 1x screens: level on one pixel row, subtle tone wave and soft ends so it still reads as pencil
    const y = snap(line.baseline + drop + 0.3);
    const x0 = Math.round(line.x) - 0.5;
    const x1 = end(Math.round(line.x + line.w) + 0.5);
    const len = Math.max(4, x1 - x0);
    const wave = wander(r, 0.08, [26, 64]);
    const pts = sampleCurve(len, (t) => ({
      x: x0 + len * t,
      y,
      p: clamp01(0.9 + wave(t * len)),
    }));
    return strokeFromPoints(pts, {
      width: Math.max(1.05, px * 1.08),
      seed: (r() * 0xffffffff) >>> 0,
      taperIn: 2.5,
      taperOut: 3.5,
      tone: 0.9,
      jitter: 0,
      bare: true,
      smooth: false,
      heavyLand: false,
    });
  }

  const x0 = line.x - (rest ? 0.5 + r() * 0.8 : 1.5 + r() * 2);
  const x1 = end(line.x + line.w + (rest ? 0.6 + r() * 1.2 : 2 + r() * 3.5));
  const y0 = line.baseline + drop + (r() - 0.3) * 0.6;
  const rise = (rest ? 0.15 + r() * 0.4 : 0.5 + r() * 1.3) * Math.min(1.3, (x1 - x0) / 110);
  const pts = passPoints(
    r,
    { x: x0, y: y0 },
    { x: x1, y: y0 - rise },
    {
      bow: (r() - 0.42) * (rest ? 0.3 : 1.1),
      wobble: rest ? 0.12 : 0.34,
      hook: rest ? 0.15 * r() : 0.6 + r() * 0.8,
      hookLen: rest ? 5 : 7 + r() * 3,
      pressure: rest ? 0.84 : 0.96,
    },
  );
  return strokeFromPoints(pts, {
    width: rest ? 1.2 + r() * 0.15 : 1.95 + r() * 0.28,
    seed: (r() * 0xffffffff) >>> 0,
    taperIn: rest ? 2.5 : 3.5,
    taperOut: rest ? 4 : 6.5,
    tone: rest ? 0.78 : 1.0,
    jitter: rest ? 0.08 : 0.16,
    smooth: false,
    heavyLand: false,
  });
}

/**
 * Two or three loose passes under a stretch of text in one continuous gesture,
 * cut at the hairpin turns so each pass pauses naturally on reversal and
 * multiplies darker wherever the strokes cross.
 */
export function scribble(line: Line, seed: number): Stroke[] {
  const r = rng(seed);
  const y0 = line.baseline + Math.max(2.6, line.size * 0.17);
  const L = line.x;
  const R = line.x + line.w;
  const w = line.w;
  const a: [Pt, Pt] = [
    { x: L - 3 - r() * 2.5, y: y0 + r() * 0.5 },
    { x: R + 2 + r() * 3, y: y0 - 0.5 - r() * 0.8 },
  ];
  const b0 = { x: a[1].x - 1.5 - r() * 1.8, y: a[1].y + 1.8 + r() * 0.6 };
  const bx = L + w * (0.12 + r() * 0.2);
  const b: [Pt, Pt] = [b0, { x: bx, y: b0.y + (b0.x - bx) * Math.tan((0.9 + r() * 0.7) * DEG) }];
  const c0 = { x: b[1].x + 3.2 + r() * 2.4, y: b[1].y + 1.7 + r() * 0.7 };
  const cx = L + w * (0.5 + r() * 0.16);
  const c: [Pt, Pt] = [c0, { x: cx, y: c0.y - (cx - c0.x) * Math.tan((3.2 + r() * 1.3) * DEG) }];
  const passes = w > 90 ? [a, b, c] : [a, b];
  const pressure = [0.95, 0.76, 0.85];
  const round = [1 + r() * 0.7, 2.8 + r() * 1.4];

  const pts: Point[] = [];
  const cuts: number[] = [];
  passes.forEach(([from, to], i) => {
    const run = passPoints(r, from, to, {
      bow: (r() - 0.5) * 1.3,
      wobble: 0.36,
      hook: 0,
      hookLen: 1,
      pressure: pressure[i],
    });
    pts.push(...(i === 0 ? run : run.slice(1)));
    const next = passes[i + 1];
    if (!next) return;
    const dir = i % 2 === 1 ? -1 : 1;
    const k = round[i];
    const c1 = { x: to.x + dir * k, y: to.y + 0.2 };
    const c2 = { x: next[0].x + dir * (k + 0.6), y: next[0].y - 0.3 };
    const turn = sampleCurve(4 + k * 2, (t) => ({
      ...bezier(to, c1, c2, next[0], t),
      p: 0.7 + 0.14 * Math.abs(2 * t - 1),
    }));
    cuts.push(pts.length - 1 + Math.round(turn.length / 2));
    pts.push(...turn.slice(1));
  });

  return strokeFromPoints(pts, {
    width: 2.25 + r() * 0.25,
    seed: (r() * 0xffffffff) >>> 0,
    taperIn: 4,
    taperOut: 7,
    tone: 1.04,
    cuts,
    jitter: 0.18,
    smooth: false,
  });
}

/** the hand's radial waver round a loop, outward only, before the tail drifts */
const LOOP_K_MIN = 0.992;
const LOOP_K_MAX = 1.034;
/** px from a loop's inner edge to the letters it goes round */
const LOOP_CLEAR_IN = 1.6;
/** px from a loop's outer edge to the nearest letter outside it */
const LOOP_CLEAR_OUT = 3.8;

/**
 * An imperfect hand-drawn loop round a phrase: a flattish, slightly boxy
 * ellipse fitted round the actual ink of its glyphs, kept clear of the ink
 * either side, and uniquely tilted and proportioned per visit. It starts at
 * the upper right, goes round anticlockwise and carries on past its start,
 * the tail drifting a little outward so it crosses the landing stroke and
 * builds up darker graphite there (multiply).
 */
export function circle(line: Line, seed: number, fit?: LoopFit): Stroke[] {
  const r = rng(seed);
  const width = 2.05 + r() * 0.26;
  const hw = width / 2;
  const ink = fit?.ink.length
    ? fit.ink
    : [{ x0: line.x, x1: line.x + line.w, y0: line.baseline - line.size * 0.72, y1: line.baseline + line.size * 0.2 }];
  const X0 = Math.min(...ink.map((b) => b.x0));
  const X1 = Math.max(...ink.map((b) => b.x1));
  const Y0 = Math.min(...ink.map((b) => b.y0));
  const Y1 = Math.max(...ink.map((b) => b.y1));
  // centred on the ink, leaning a little toward whichever side has more room
  const left = fit?.left ?? -Infinity;
  const right = fit?.right ?? Infinity;
  const lean = Number.isFinite(left + right) ? Math.max(-1.6, Math.min(1.6, (left + right) / 2 - (X0 + X1) / 2)) : 0;
  const cx = (X0 + X1) / 2 + lean + (r() - 0.5) * 0.5;
  const cy = (Y0 + Y1) / 2 + (r() - 0.5) * 0.7;

  // across: as wide as the room allows, never reaching the neighbours (split the difference if both can't hold)
  const rxNeed = (Math.max(cx - X0, X1 - cx) + LOOP_CLEAR_IN + hw) / LOOP_K_MIN;
  const room = Math.min(cx - left, right - cx);
  const rxRoom = (room - LOOP_CLEAR_OUT - hw) / LOOP_K_MAX;
  const rx = rxRoom >= rxNeed ? Math.min(rxNeed + 2 + r() * 3, rxRoom) : (rxNeed + rxRoom) / 2;

  // up and down: just tall enough that every glyph's ink corner sits inside. A hand tilts the loop to
  // follow the phrase (a descender low on the left and figures high on the right lean it up to the right)
  // rather than drawing it taller, so the tilt is the one that needs the least height, give or take a little
  const ax = rx * LOOP_K_MIN - hw - LOOP_CLEAR_IN;
  const corners = ink.flatMap((b) => [
    [b.x0, b.y0],
    [b.x1, b.y0],
    [b.x0, b.y1],
    [b.x1, b.y1],
  ]);
  const ayFor = (n: number, tilt: number) =>
    corners.reduce((need, [x, y]) => {
      const dx = (x - cx) * Math.cos(tilt) + (y - cy) * Math.sin(tilt);
      const dy = -(x - cx) * Math.sin(tilt) + (y - cy) * Math.cos(tilt);
      const q = 1 - Math.min(0.97, Math.abs(dx) / ax) ** n;
      return Math.max(need, Math.abs(dy) / q ** (1 / n));
    }, 0);
  const n = 2.3 + r() * 0.35;
  let best = 0;
  for (let t = -0.14; t <= 0.141; t += 0.02) {
    if (ayFor(n, t) + Math.abs(t) * 6 < ayFor(n, best) + Math.abs(best) * 6) best = t;
  }
  const tilt = best + (r() - 0.5) * 0.03;
  const ay = ayFor(n, tilt);
  const ry = Math.min(line.size * 0.95, Math.max(line.size * 0.55, (ay + hw + LOOP_CLEAR_IN) / LOOP_K_MIN + r() * 0.6));

  const start = -Math.PI / 2 + 0.36 + r() * 0.34;
  const sweep = Math.PI * 2 + 0.52 + r() * 0.38;
  const tail = 1.45 + r() * 0.9;
  const ph1 = r() * Math.PI * 2;
  const ph2 = r() * Math.PI * 2;
  const se = (c: number) => Math.sign(c) * Math.abs(c) ** (2 / n);
  const len = Math.PI * (rx + ry) * (sweep / (Math.PI * 2));

  const pts = sampleCurve(len, (t) => {
    const th = start - t * sweep; // anticlockwise on screen
    const k =
      (LOOP_K_MIN + LOOP_K_MAX) / 2 +
      0.012 * Math.sin(2 * th + ph1) +
      0.008 * Math.sin(3 * th + ph2);
    let ex = rx * k * se(Math.cos(th));
    let ey = ry * k * se(Math.sin(th));
    // the second time over the top the hand has drifted out, so the tail crosses the start rather than tracing it
    const out = tail * smoothstep(clamp01((t - 0.74) / 0.26));
    const rad = Math.hypot(ex, ey) || 1;
    ex += (ex / rad) * out;
    ey += (ey / rad) * out;
    // presses firmer on the pull down the left and along the bottom, eases off on the tail
    const tailFade = clamp01((t - 0.82) / 0.18);
    const p =
      0.76 +
      0.18 * Math.sin(Math.PI * t * 0.85 + 0.25) +
      0.06 * Math.sin(t * 15 + ph1) -
      0.24 * tailFade * tailFade;
    return {
      x: cx + ex * Math.cos(tilt) - ey * Math.sin(tilt),
      y: cy + ex * Math.sin(tilt) + ey * Math.cos(tilt),
      p: clamp01(p),
    };
  });

  // split seamlessly mid-loop so the crossing tail renders in a second multiply pass over the start
  const split = Math.round(pts.length * 0.54);
  return strokeFromPoints(pts, {
    width,
    seed: (r() * 0xffffffff) >>> 0,
    taperIn: 5,
    taperOut: 14,
    tone: 1.04 + r() * 0.1,
    cuts: [split],
    continuous: true,
    jitter: 0.16,
    smooth: false,
  });
}

/**
 * A quick, confident hand-drawn arrow from a note to the text along a cubic
 * Bezier: one arched shaft, then the head as a single stroke, in along one
 * barb, round a tight turn at the tip and out along the other. `width` and
 * `tone` let it match the weight of the letters it comes from.
 */
export function arrow(path: [Pt, Pt, Pt, Pt], seed: number, width = 2, tone = 1.3): Stroke[] {
  const r = rng(seed);
  const [a, b, c, d] = path;
  const bez = (t: number) => bezier(a, b, c, d, t);
  let arc = 0;
  for (let i = 1, q = bez(0); i <= 24; i++) {
    const z = bez(i / 24);
    arc += Math.hypot(z.x - q.x, z.y - q.y);
    q = z;
  }
  const wob = wander(r, 0.3, [30, 72]);
  const shaftPts = sampleCurve(arc, (t) => {
    const q = bez(t);
    const z = bez(Math.min(1, t + 0.01));
    const l = Math.hypot(z.x - q.x, z.y - q.y) || 1;
    const o = wob(t * arc) * Math.sin(Math.PI * t);
    // lands light at the note, firms up through the sweep, arrives pressed at the tip
    const p = 0.8 + 0.16 * Math.sin(Math.PI * t * 0.7) + 0.04 * t;
    return {
      x: q.x - ((z.y - q.y) / l) * o,
      y: q.y + ((z.x - q.x) / l) * o,
      p: clamp01(p),
    };
  });

  const [shaft] = strokeFromPoints(shaftPts, {
    width: width * (0.98 + r() * 0.08),
    seed: (r() * 0xffffffff) >>> 0,
    taperIn: 4,
    taperOut: 1.6,
    tone,
    jitter: 0.12,
    smooth: false,
  });

  const e = bez(0.88);
  const back = Math.atan2(e.y - d.y, e.x - d.x);
  const len = width * (3.5 + r() * 0.65);
  const spread = 0.48 + r() * 0.12;
  const lean = (r() - 0.5) * 0.14;
  const at = (ang: number, dist: number): Pt => ({ x: d.x + Math.cos(ang) * dist, y: d.y + Math.sin(ang) * dist });
  const upper = back - spread + lean;
  const lower = back + spread + lean;
  const len2 = len * (0.88 + r() * 0.16);
  const headPts: Point[] = [
    { ...at(upper, len), p: 0.7 },
    { ...at(upper, len * 0.5), p: 0.88 },
    { ...at(upper, 0.85), p: 0.97 },
    { x: d.x, y: d.y, p: 1 },
    { ...at(lower, 0.85), p: 0.97 },
    { ...at(lower, len2 * 0.5), p: 0.89 },
    { ...at(lower, len2), p: 0.72 },
  ];
  const [head] = strokeFromPoints(headPts, {
    width: width * 0.9,
    seed: (r() * 0xffffffff) >>> 0,
    taperIn: 2.0,
    taperOut: 2.8,
    tone: tone * 1.04,
    jitter: 0.05,
    step: 0.75,
  });

  return [shaft, head].filter(Boolean);
}
