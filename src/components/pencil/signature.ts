// Genuine connected handwritten signature strokes for "shaurya": his mostly
// cursive, half-printed hand in two gestures (`s-h-a-u-r` joined through a looped
// `h`, then `y-a` with a light lift-off tail after one pen lift), built
// from explicit cubic Beziers so cusps and loops stay crisp, with downstroke
// pressure weight, curvature-coupled speed, multiply darkening at self-crossings,
// and fresh subtle per-visit variation across every letter. Pure functions, no DOM.

import {
  bboxOfStrokes,
  freshSeed,
  rng,
  strokeFromPoints,
  type Box,
  type Point,
  type Pt,
  type Stroke,
  type StrokeTiming,
} from "./stroke";

export type SignatureOptions = {
  /** visual scale height matching typography (default 38) */
  size?: number;
  /** deterministic seed; omit for fresh unique hand variation per visit */
  seed?: number;
  /** delay before the pencil lands, in ms (default 220) */
  delay?: number;
  /** base stroke width in px (default derived from size) */
  width?: number;
};

export type SignatureResult = {
  strokes: Stroke[];
  steps: StrokeTiming[];
  box: Box;
  duration: number;
};

type CubicSeg = {
  a: Point;
  c1: Pt;
  c2: Pt;
  b: Point;
  /** optional cut index right before this segment (for multiply crossings inside one continuous gesture) */
  cut?: boolean;
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function sampleCubics(segs: readonly CubicSeg[], stepPx: number): { pts: Point[]; cuts: number[] } {
  const pts: Point[] = [];
  const cuts: number[] = [];

  for (let si = 0; si < segs.length; si++) {
    const { a, c1, c2, b, cut } = segs[si];
    if (cut && pts.length > 2) cuts.push(pts.length - 1);
    const chord =
      Math.hypot(c1.x - a.x, c1.y - a.y) +
      Math.hypot(c2.x - c1.x, c2.y - c1.y) +
      Math.hypot(b.x - c2.x, b.y - c2.y);
    const n = Math.max(4, Math.ceil(chord / stepPx));
    const startK = si === 0 ? 0 : 1;
    for (let k = startK; k <= n; k++) {
      const t = k / n;
      const m = 1 - t;
      const x = m * m * m * a.x + 3 * m * m * t * c1.x + 3 * m * t * t * c2.x + t * t * t * b.x;
      const y = m * m * m * a.y + 3 * m * m * t * c1.y + 3 * m * t * t * c2.y + t * t * t * b.y;
      const p0 = a.p ?? 0.8;
      const p1 = b.p ?? 0.8;
      // smooth cubic ease for pressure along each calligraphic stroke segment
      const ep = t * t * (3 - 2 * t);
      pts.push({ x, y, p: clamp01(p0 + (p1 - p0) * ep) });
    }
  }

  return { pts, cuts };
}

/**
 * Generates Shaurya's connected handwritten pencil signature ("shaurya") as
 * graphite Stroke[] with realistic ligatures, natural pen lifts (`s` / `haur` /
 * `ya`), downstroke weight, curvature-aware pacing, and unique per-visit letter
 * character.
 */
export function signatureStrokes(opts: SignatureOptions = {}): SignatureResult {
  const { size = 38, seed, delay = 220 } = opts;
  const r = rng(seed ?? freshSeed());
  const nextSeed = () => (r() * 0xffffffff) >>> 0;
  const j = (amp: number) => (r() - 0.5) * 2 * amp;

  // x-height unit scaled cleanly to sit inside the 56px signature slot
  const u = size * (0.395 + j(0.02));
  const sw = opts.width ?? Math.max(1.75, size * 0.058 + j(0.11));

  // per-visit hand posture: gentle rightward italic lean + slight rising baseline
  const slant = Math.tan(((13.5 + j(3.2)) * Math.PI) / 180);
  const riseRad = ((-2.6 + j(1.4)) * Math.PI) / 180;
  const cosR = Math.cos(riseRad);
  const sinR = Math.sin(riseRad);
  const wavePh = r() * Math.PI * 2;
  const waveAmp = 0.028 + r() * 0.032;
  const xStretch = 0.94 + r() * 0.13;

  // baseline anchor in local SVG coordinates (leaves room above for `h` ascender and below for `y` loop)
  const ox = 8;
  const oy = size * 0.86;

  /** maps normalized cursive letter grid (gx rightward, gy=0 baseline, gy=-1 x-height) to px */
  const pt = (gx: number, gy: number, p?: number): Point => {
    const bx = gx * xStretch * u;
    const by = (gy + Math.sin(gx * 0.95 + wavePh) * waveAmp) * u;
    // italic slant pivots around baseline so tall ascenders lean forward and descenders lean back
    const sx = bx + -by * slant;
    const sy = by;
    return {
      x: ox + sx * cosR - sy * sinR,
      y: oy + sx * sinR + sy * cosR,
      ...(p !== undefined ? { p } : {}),
    };
  };

  // per-signing letter variations so each visit and re-sign differs noticeably while staying unmistakably "shaurya"
  const sTop = -1.04 + j(0.09);
  const sMid = -0.5 + j(0.06);
  const sW = 0.78 + j(0.09);

  const hTop = -1.92 + j(0.18);
  const hTopLean = j(0.08);
  const hArch = -0.95 + j(0.08);
  const hW = 0.72 + j(0.07);

  // actively push the two `a` bowls apart in width/roundness so repeated letters never look identical
  const a1Wide = r() < 0.5 ? 1 : -1;
  const a1W = 0.68 + a1Wide * (0.045 + r() * 0.035);
  const a1H = -0.9 + j(0.06);
  const a2W = 0.68 - a1Wide * (0.045 + r() * 0.035);
  const a2H = -0.88 + j(0.06);

  const uW = 0.64 + j(0.07);
  const uH = -0.88 + j(0.06);

  const rH = -0.9 + j(0.06);
  const rArm = 0.47 + j(0.07);

  const yCupW = 0.6 + j(0.06);
  const yDepth = 0.94 + j(0.14);
  const yLoopW = 0.34 + j(0.08);
  const tailLen = 0.56 + r() * 0.46;
  const tailLift = -0.12 - r() * 0.2;

  // horizontal anchors for each letter (with gentle per-signing kerning)
  const xS = 0.05;
  const xH = xS + sW + 0.44 + j(0.055);
  const xA1 = xH + hW + 0.34 + j(0.05);
  const xU = xA1 + a1W + 0.41 + j(0.05);
  const xR = xU + uW + 0.41 + j(0.05);
  const xY = xR + rArm + 0.32 + j(0.055);
  const xA2 = xY + yCupW + 0.38 + j(0.05);

  // -------------------------------------------------------------------------
  // Gesture 1: `s - h - a - u - r`, one joined cursive run: a cursive `s` rising
  // from an entry stroke, swinging into the looped ascender of `h`, then the
  // rounder, half-printed `a`, `u` and `r` of his everyday hand
  const hBaseY = 0.02 + j(0.02);
  const hEnd = xH + hW;
  const a1End = xA1 + a1W;
  const uEnd = xU + uW;
  const sPeakX = xS + sW * (0.5 + j(0.06));
  const hLoopW = 0.36 + j(0.06);

  const haurSegs: CubicSeg[] = [
    // `s`: light entry stroke rising from the baseline to the pointed top
    {
      a: pt(xS - 0.16, 0.03 + j(0.02), 0.42),
      c1: pt(xS + 0.02, -0.26),
      c2: pt(sPeakX - sW * 0.22, sTop + 0.3),
      b: pt(sPeakX, sTop, 0.7),
    },
    // `s`: the belly swings out to the right and down
    {
      a: pt(sPeakX, sTop, 0.78),
      c1: pt(sPeakX + sW * 0.12, sTop + 0.26),
      c2: pt(xS + sW * 1.04, sMid - 0.02),
      b: pt(xS + sW * 0.96, -0.26 + j(0.03), 0.94),
    },
    // `s`: closes back along the baseline to the left
    {
      a: pt(xS + sW * 0.96, -0.26 + j(0.03), 0.94),
      c1: pt(xS + sW * 0.9, 0.05),
      c2: pt(xS + sW * 0.34, 0.07),
      b: pt(xS + sW * 0.12, -0.1 + j(0.03), 0.7),
    },
    // ligature `s` -> `h`: runs out under the `s` and climbs into the ascender loop
    {
      a: pt(xS + sW * 0.12, -0.1 + j(0.03), 0.62),
      c1: pt(xS + sW * 0.5, 0.08),
      c2: pt(xH + hLoopW * 0.5, -0.55),
      b: pt(xH + hLoopW, hTop + 0.62, 0.52),
      cut: true,
    },
    // `h`: the loop turns over the top
    {
      a: pt(xH + hLoopW, hTop + 0.62, 0.52),
      c1: pt(xH + hLoopW * 1.18, hTop + 0.28),
      c2: pt(xH + hLoopW * 0.86, hTop - 0.04),
      b: pt(xH + hLoopW * 0.42 + hTopLean, hTop, 0.66),
    },
    // `h`: and comes down hard as the stem, crossing the upstroke
    {
      a: pt(xH + hLoopW * 0.42 + hTopLean, hTop, 0.74),
      c1: pt(xH + 0.02 + hTopLean * 0.5, hTop + 0.06),
      c2: pt(xH + 0.01, -0.46),
      b: pt(xH, hBaseY, 0.96),
      cut: true,
    },
    // `h`: light retrace upward along stem into rounded shoulder arch
    {
      a: pt(xH, hBaseY, 0.62),
      c1: pt(xH + 0.05, -0.44),
      c2: pt(xH + hW * 0.26, hArch - 0.05),
      b: pt(xH + hW * 0.68, hArch, 0.76),
      cut: true,
    },
    // `h`: firm right leg down to baseline
    {
      a: pt(xH + hW * 0.68, hArch, 0.76),
      c1: pt(xH + hW * 1.02, hArch + 0.04),
      c2: pt(hEnd - 0.04, -0.34),
      b: pt(hEnd, -0.01 + j(0.02), 0.92),
    },
    // ligature `h` -> `a`: rises along the upper-left rim of `a` to 2-o'clock
    {
      a: pt(hEnd, -0.01 + j(0.02), 0.68),
      c1: pt(hEnd + 0.14, 0.06),
      c2: pt(xA1 + a1W * 0.1, a1H * 0.55),
      b: pt(xA1 + a1W * 0.42, a1H + 0.02, 0.58),
    },
    {
      a: pt(xA1 + a1W * 0.42, a1H + 0.02, 0.58),
      c1: pt(xA1 + a1W * 0.66, a1H - 0.1),
      c2: pt(a1End - 0.04, a1H - 0.06),
      b: pt(a1End + 0.02, a1H + 0.1, 0.64),
    },
    // `a` (1st): reverses counter-clockwise around the bowl
    {
      a: pt(a1End + 0.02, a1H + 0.1, 0.72),
      c1: pt(xA1 + a1W * 0.64, a1H - 0.14),
      c2: pt(xA1 + 0.04, a1H + 0.08),
      b: pt(xA1 + 0.02, -0.34, 0.92),
      cut: true,
    },
    {
      a: pt(xA1 + 0.02, -0.34, 0.92),
      c1: pt(xA1, 0.04),
      c2: pt(xA1 + a1W * 0.66, 0.08),
      b: pt(a1End - 0.02, -0.38, 0.72),
    },
    {
      a: pt(a1End - 0.02, -0.38, 0.72),
      c1: pt(a1End + 0.04, -0.58),
      c2: pt(a1End + 0.06, a1H + 0.16),
      b: pt(a1End + 0.06, a1H + 0.06, 0.66),
    },
    // `a` (1st): firm right stem straight down to baseline
    {
      a: pt(a1End + 0.06, a1H + 0.06, 0.86),
      c1: pt(a1End + 0.02, -0.54),
      c2: pt(a1End, -0.14),
      b: pt(a1End + 0.07, 0.0 + j(0.02), 0.92),
    },
    // ligature `a` -> `u`: light rising hairline
    {
      a: pt(a1End + 0.07, 0.0 + j(0.02), 0.68),
      c1: pt(a1End + 0.18, 0.06),
      c2: pt(xU - 0.08, -0.36),
      b: pt(xU, uH, 0.6),
    },
    // `u`: left stem down and rounded trough
    {
      a: pt(xU, uH, 0.84),
      c1: pt(xU - 0.05, -0.52),
      c2: pt(xU - 0.06, 0.02),
      b: pt(xU + uW * 0.34, 0.01 + j(0.02), 0.9),
    },
    {
      a: pt(xU + uW * 0.34, 0.01 + j(0.02), 0.82),
      c1: pt(xU + uW * 0.68, 0.02),
      c2: pt(uEnd - 0.1, -0.36),
      b: pt(uEnd, uH + 0.02, 0.62),
    },
    // `u`: right stem down to baseline
    {
      a: pt(uEnd, uH + 0.02, 0.86),
      c1: pt(uEnd - 0.05, -0.52),
      c2: pt(uEnd - 0.06, -0.1),
      b: pt(uEnd + 0.04, 0.0 + j(0.02), 0.92),
    },
    // ligature `u` -> `r`: rises to top of `r`'s stem
    {
      a: pt(uEnd + 0.04, 0.0 + j(0.02), 0.68),
      c1: pt(uEnd + 0.16, 0.06),
      c2: pt(xR - 0.1, -0.38),
      b: pt(xR, rH, 0.64),
    },
    // `r`: crisp stem down to baseline
    {
      a: pt(xR, rH, 0.86),
      c1: pt(xR - 0.03, -0.56),
      c2: pt(xR - 0.04, -0.18),
      b: pt(xR - 0.02, 0.01 + j(0.02), 0.9),
    },
    // `r`: rebounds up stem and opens into an unmistakable arched right shoulder
    {
      a: pt(xR - 0.02, 0.01 + j(0.02), 0.64),
      c1: pt(xR + 0.02, -0.4),
      c2: pt(xR + 0.08, rH - 0.06),
      b: pt(xR + rArm, rH + 0.08 + j(0.04), 0.72),
      cut: true,
    },
  ];

  // -------------------------------------------------------------------------
  // Gesture 3: `y - a` + understated confident exit flick
  const yRight = xY + yCupW;
  const a2End = xA2 + a2W;
  const yBotX = yRight - 0.24 + j(0.04);

  const yaSegs: CubicSeg[] = [
    // `y`: rounded cup down and up
    {
      a: pt(xY, -0.84 + j(0.04), 0.76),
      c1: pt(xY - 0.06, -0.48),
      c2: pt(xY - 0.04, 0.02),
      b: pt(xY + yCupW * 0.4, 0.01 + j(0.02), 0.9),
    },
    {
      a: pt(xY + yCupW * 0.4, 0.01 + j(0.02), 0.82),
      c1: pt(xY + yCupW * 0.74, 0.02),
      c2: pt(yRight - 0.1, -0.36),
      b: pt(yRight, -0.88 + j(0.04), 0.64),
    },
    // `y`: firm slanted descender down below baseline
    {
      a: pt(yRight, -0.88 + j(0.04), 0.9),
      c1: pt(yRight - 0.06, -0.24),
      c2: pt(yBotX + 0.12, yDepth * 0.56),
      b: pt(yBotX, yDepth, 0.94),
    },
    // `y`: lean, grown-up return loop sweeping diagonally up-right across the descender
    {
      a: pt(yBotX, yDepth, 0.8),
      c1: pt(yBotX - yLoopW * 0.48, yDepth + 0.16),
      c2: pt(yBotX - yLoopW * 1.08, yDepth - 0.02),
      b: pt(yBotX - yLoopW * 0.86, yDepth * 0.62, 0.62),
    },
    {
      a: pt(yBotX - yLoopW * 0.86, yDepth * 0.62, 0.62),
      c1: pt(yBotX - yLoopW * 0.64, yDepth * 0.24),
      c2: pt(yRight + 0.08, -0.24),
      b: pt(xA2 + a2W * 0.34, a2H + 0.04, 0.58),
      cut: true,
    },
    // ligature crests to 2-o'clock of final `a`
    {
      a: pt(xA2 + a2W * 0.34, a2H + 0.04, 0.58),
      c1: pt(xA2 + a2W * 0.62, a2H - 0.1),
      c2: pt(a2End - 0.04, a2H - 0.06),
      b: pt(a2End + 0.02, a2H + 0.1, 0.64),
    },
    // `a` (2nd): reverses counter-clockwise around its bowl
    {
      a: pt(a2End + 0.02, a2H + 0.1, 0.72),
      c1: pt(xA2 + a2W * 0.64, a2H - 0.14),
      c2: pt(xA2 + 0.04, a2H + 0.08),
      b: pt(xA2 + 0.02, -0.34, 0.92),
      cut: true,
    },
    {
      a: pt(xA2 + 0.02, -0.34, 0.92),
      c1: pt(xA2, 0.04),
      c2: pt(xA2 + a2W * 0.64, 0.08),
      b: pt(a2End - 0.02, -0.38, 0.72),
    },
    {
      a: pt(a2End - 0.02, -0.38, 0.72),
      c1: pt(a2End + 0.04, -0.58),
      c2: pt(a2End + 0.06, a2H + 0.16),
      b: pt(a2End + 0.06, a2H + 0.06, 0.66),
    },
    // `a` (2nd): firm right stem down to baseline
    {
      a: pt(a2End + 0.06, a2H + 0.06, 0.86),
      c1: pt(a2End + 0.02, -0.54),
      c2: pt(a2End, -0.14),
      b: pt(a2End + 0.06, 0.0 + j(0.02), 0.92),
    },
    // understated confident pencil lift-off flick
    {
      a: pt(a2End + 0.06, 0.0 + j(0.02), 0.82),
      c1: pt(a2End + 0.24, 0.07),
      c2: pt(a2End + tailLen * 0.62, tailLift * 0.4),
      b: pt(a2End + tailLen, tailLift, 0.24),
    },
  ];

  // build graphite strokes for each gesture (continuous cuts preserve fluid velocity across multiply crossings)
  const buildGesture = (segs: CubicSeg[], taperIn: number, taperOut: number, tone: number): Stroke[] => {
    const { pts, cuts } = sampleCubics(segs, 1.15);
    return strokeFromPoints(pts, {
      width: sw,
      seed: nextSeed(),
      taperIn,
      taperOut,
      tone,
      jitter: 0.14,
      step: 1.05,
      smooth: false,
      heavyLand: true,
      cuts,
      continuous: true,
    });
  };

  const g1 = buildGesture(haurSegs, 3.2, 5.2, 1.07);
  const g3 = buildGesture(yaSegs, 2.0, 12.0, 1.06);

  // schedule each gesture at natural writing speed (~310-370 px/s) with realistic brief pen-lift breaths
  const strokes: Stroke[] = [];
  const steps: StrokeTiming[] = [];
  let cursor = delay;

  const pushGesture = (chunks: Stroke[], speedPxPerSec: number, pauseAfter: number) => {
    const totalLen = chunks.reduce((s, c) => s + c.length, 0);
    const totalDur = Math.max(180, (totalLen / speedPxPerSec) * 1000);
    for (const chunk of chunks) {
      const [a, b] = chunk.span ?? [0, 1];
      strokes.push(chunk);
      steps.push({ at: Math.round(cursor + totalDur * a), dur: Math.max(40, Math.round(totalDur * (b - a))) });
    }
    cursor += totalDur + pauseAfter;
  };

  pushGesture(g1, 300, 64 + Math.round(r() * 30));
  pushGesture(g3, 305, 0);

  const box = bboxOfStrokes(strokes, 8);
  const duration = steps.reduce((m, s) => Math.max(m, s.at + s.dur), 0);

  return { strokes, steps, box, duration };
}
