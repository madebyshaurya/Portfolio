"use client";

// Direct Retina 2D-canvas graphite renderer sharing the exact same
// StrokeGeom + cotton-paper heightfield (paper.tsx) as SVG PencilStrokes.
// Supports both sharp/bevelled 2H-6B pencil strokes (`drawGraphiteStroke`)
// and broad side-of-the-pencil tonal shading sweeps (`drawGraphiteWash`)
// that skim across the cotton paper peaks in hardware-accelerated multiply.

import type { PaperPatterns } from "./paper";
import { rng, type Pt, type Stroke } from "./stroke";

export type CanvasGraphiteOptions = {
  /** fractional reveal progress along arc length in [0, 1] (default 1) */
  progress?: number;
  /** global alpha multiplier (default 1) */
  opacity?: number;
};

export type GraphiteWash = {
  /** closed polygon boundary in CSS px (e.g. a shadowed hillside mass) */
  poly: readonly Pt[];
  /** shading sweep direction (unit vector, or angle in radians) */
  angle: number;
  /** start & end points of the tonal gradient across the mass (light -> dark) */
  from: Pt;
  to: Pt;
  /** peak graphite opacity at the darkest shadow end (0..0.55) */
  density: number;
  /** subtle directional pencil-side stroke grain streaks inside the wash */
  seed: number;
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Renders one graphite Stroke (built with `withGeom: true`) onto `ctx` using
 * page-locked cotton-paper CanvasPatterns. Assumes `ctx` is already scaled to
 * CSS pixels and `globalCompositeOperation` is set (typically "multiply").
 */
export function drawGraphiteStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  patterns: PaperPatterns,
  opts: CanvasGraphiteOptions = {},
): void {
  const g = stroke.geom;
  if (!g || g.n < 2) return;
  const k = clamp01(opts.progress ?? 1);
  if (k <= 0.001) return;
  const opacity = opts.opacity ?? 1;
  if (opacity <= 0.001) return;

  const totalLen = g.cum[g.n - 1] || 1;
  const targetLen = k >= 0.9995 ? totalLen : k * totalLen;

  // locate last complete sample index <= targetLen and optional interpolated tip
  let last = g.n - 1;
  let hasTip = false;
  let tipX = 0;
  let tipY = 0;
  let tipNx = 0;
  let tipNy = 0;
  let tipHp = 0;
  let tipHn = 0;
  let tipBp = 0;
  let tipBn = 0;
  let tipCh = 0;

  if (k < 0.9995) {
    let lo = 0;
    let hi = g.n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (g.cum[mid] <= targetLen) lo = mid;
      else hi = mid;
    }
    last = lo;
    const s0 = g.cum[lo];
    const s1 = g.cum[hi];
    const f = s1 > s0 ? clamp01((targetLen - s0) / (s1 - s0)) : 0;
    if (f > 0.01) {
      hasTip = true;
      tipX = g.x[lo] + (g.x[hi] - g.x[lo]) * f;
      tipY = g.y[lo] + (g.y[hi] - g.y[lo]) * f;
      tipNx = g.nx[lo] + (g.nx[hi] - g.nx[lo]) * f;
      tipNy = g.ny[lo] + (g.ny[hi] - g.ny[lo]) * f;
      const tipPinch = 0.28;
      tipHp = (g.halfPos[lo] + (g.halfPos[hi] - g.halfPos[lo]) * f) * tipPinch;
      tipHn = (g.halfNeg[lo] + (g.halfNeg[hi] - g.halfNeg[lo]) * f) * tipPinch;
      tipBp = (g.bedPos[lo] + (g.bedPos[hi] - g.bedPos[lo]) * f) * tipPinch;
      tipBn = (g.bedNeg[lo] + (g.bedNeg[hi] - g.bedNeg[lo]) * f) * tipPinch;
      tipCh = (g.coreHalf[lo] + (g.coreHalf[hi] - g.coreHalf[lo]) * f) * tipPinch;
    }
    if (last === 0 && !hasTip) return;
  }

  const tone = stroke.tone;
  const fillBand = (
    pos: Float32Array,
    neg: Float32Array,
    tPos: number,
    tNeg: number,
    shift: number,
    pattern: CanvasPattern,
    alpha: number,
  ) => {
    if (alpha <= 0.004) return;
    ctx.beginPath();
    ctx.moveTo(g.x[0] + g.nx[0] * (shift + pos[0]), g.y[0] + g.ny[0] * (shift + pos[0]));
    for (let i = 1; i <= last; i++) {
      ctx.lineTo(g.x[i] + g.nx[i] * (shift + pos[i]), g.y[i] + g.ny[i] * (shift + pos[i]));
    }
    if (hasTip) {
      ctx.lineTo(tipX + tipNx * (shift + tPos), tipY + tipNy * (shift + tPos));
      ctx.lineTo(tipX + tipNx * (shift - tNeg), tipY + tipNy * (shift - tNeg));
    }
    for (let i = last; i >= 0; i--) {
      ctx.lineTo(g.x[i] + g.nx[i] * (shift - neg[i]), g.y[i] + g.ny[i] * (shift - neg[i]));
    }
    ctx.closePath();
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.fillStyle = pattern;
    ctx.fill();
  };

  // 1. Dry-graphite bevel halo: kisses the highest cotton peaks along the trailing edge
  const dustAlpha = Math.min(0.46, 0.24 * tone * opacity);
  fillBand(g.bedPos, g.bedNeg, tipBp, tipBn, 0, patterns.dust, dustAlpha);

  // 2. Main graphite body: cohesive 2B body at scaled opacity so even delicate 2H lines
  //    (horizon, distant hills, fine suspenders) read smoothly with crisp cotton-paper micro-tooth
  const isLight = tone < 0.68;
  if (isLight) {
    // dust catches peaks strongly while a soft body pass keeps the hairline unbroken
    fillBand(g.halfPos, g.halfNeg, tipHp, tipHn, 0, patterns.dust, Math.min(0.76, (0.3 + 0.56 * tone) * opacity));
    fillBand(g.halfPos, g.halfNeg, tipHp, tipHn, 0, patterns.body, Math.min(0.68, (0.24 + 0.62 * tone) * opacity));
  } else {
    fillBand(
      g.halfPos,
      g.halfNeg,
      tipHp,
      tipHn,
      0,
      patterns.body,
      Math.min(0.92, (0.58 + 0.26 * Math.min(1.4, tone)) * opacity),
    );
  }

  // 3. Firm pressure core: velvety 4B-6B carbon keel where the hand pressed harder
  if (tone >= 0.62) {
    let anyCore = false;
    for (let i = 0; i <= last; i++) {
      if (g.coreHalf[i] > 0.08) {
        anyCore = true;
        break;
      }
    }
    if (anyCore) {
      const coreAlpha = Math.min(0.84, (0.28 + 0.34 * Math.min(1.5, tone)) * opacity);
      let ci = 0;
      while (ci < last) {
        while (ci < last && g.coreHalf[ci] < 0.08) ci++;
        let cj = ci;
        while (cj <= last && g.coreHalf[cj] >= 0.08) cj++;
        const end = cj - 1;
        if (end > ci) {
          ctx.beginPath();
          ctx.moveTo(
            g.x[ci] + g.nx[ci] * (g.coreShift + g.coreHalf[ci]),
            g.y[ci] + g.ny[ci] * (g.coreShift + g.coreHalf[ci]),
          );
          for (let i = ci + 1; i <= end; i++) {
            ctx.lineTo(
              g.x[i] + g.nx[i] * (g.coreShift + g.coreHalf[i]),
              g.y[i] + g.ny[i] * (g.coreShift + g.coreHalf[i]),
            );
          }
          if (hasTip && end === last && tipCh > 0.04) {
            ctx.lineTo(tipX + tipNx * (g.coreShift + tipCh), tipY + tipNy * (g.coreShift + tipCh));
            ctx.lineTo(tipX + tipNx * (g.coreShift - tipCh), tipY + tipNy * (g.coreShift - tipCh));
          }
          for (let i = end; i >= ci; i--) {
            ctx.lineTo(
              g.x[i] + g.nx[i] * (g.coreShift - g.coreHalf[i]),
              g.y[i] + g.ny[i] * (g.coreShift - g.coreHalf[i]),
            );
          }
          ctx.closePath();
          ctx.globalAlpha = coreAlpha;
          ctx.fillStyle = patterns.core;
          ctx.fill();
        }
        ci = cj + 1;
      }
    }
  }

  // 4. Longitudinal micro-grooves from the worn lead tip (only on medium/wide strokes)
  if (stroke.width >= 1.35 && tone >= 0.58 && last >= 2) {
    const r = rng(g.seed);
    const streaks = stroke.width >= 2.2 ? 3 : 2;
    ctx.strokeStyle = patterns.core;
    ctx.lineCap = "round";
    for (let s = 0; s < streaks; s++) {
      const u = -0.55 + (1.1 * (s + 0.5)) / streaks + (r() - 0.5) * 0.18;
      ctx.lineWidth = Math.max(0.35, stroke.width * (0.14 + r() * 0.08));
      ctx.globalAlpha = Math.min(0.45, (0.16 + 0.14 * r()) * tone * opacity);
      let i = 0;
      let on = r() < 0.78;
      while (i < last) {
        const runPx = on ? 10 + r() * 28 : 2 + r() * 6;
        let j = i;
        while (j < last && g.cum[j] - g.cum[i] < runPx) j++;
        if (on && j > i) {
          ctx.beginPath();
          const o0 = u >= 0 ? u * g.halfPos[i] : u * g.halfNeg[i];
          ctx.moveTo(g.x[i] + g.nx[i] * o0, g.y[i] + g.ny[i] * o0);
          for (let q = i + 1; q <= j; q++) {
            const o = u >= 0 ? u * g.halfPos[q] : u * g.halfNeg[q];
            ctx.lineTo(g.x[q] + g.nx[q] * o, g.y[q] + g.ny[q] * o);
          }
          ctx.stroke();
        }
        i = j;
        on = !on;
      }
    }
  }
}

/**
 * Broad side-of-a-soft-4B-pencil shading sweep over a closed landscape mass:
 * clips to `wash.poly`, sweeps grainy directional dry-graphite bands across
 * the cotton paper peaks, and scales smoothly by reveal `progress` in [0, 1]
 * so shadowed hillsides gain genuine papery mass instead of hollow outlines.
 */
export function drawGraphiteWash(
  ctx: CanvasRenderingContext2D,
  wash: GraphiteWash,
  patterns: PaperPatterns,
  progress = 1,
): void {
  const k = clamp01(progress);
  if (k <= 0.005 || wash.poly.length < 3 || wash.density <= 0.004) return;

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of wash.poly) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (bw < 2 || bh < 2) return;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(wash.poly[0].x, wash.poly[0].y);
  for (let i = 1; i < wash.poly.length; i++) ctx.lineTo(wash.poly[i].x, wash.poly[i].y);
  ctx.closePath();
  ctx.clip();

  // subtle soft cotton-paper dry-graphite bed shaded by linear gradient across the form
  const gx = wash.to.x - wash.from.x;
  const gy = wash.to.y - wash.from.y;
  const gLen = Math.hypot(gx, gy) || 1;
  const ux = Math.cos(wash.angle);
  const uy = Math.sin(wash.angle);
  const nx = -uy;
  const ny = ux;

  // sweep broad angled side-of-pencil shading strokes across the clipped silhouette
  const r = rng(wash.seed);
  const cx = (x0 + x1) * 0.5;
  const cy = (y0 + y1) * 0.5;
  const diag = Math.hypot(bw, bh);
  const bandStep = Math.max(4.0, Math.min(7.0, diag * 0.014));
  const count = Math.ceil(diag / bandStep) + 2;
  const activeCount = Math.ceil(count * k);

  ctx.lineCap = "round";
  ctx.strokeStyle = patterns.dust;
  for (let i = 0; i < activeCount; i++) {
    const frac = i / Math.max(1, count - 1);
    const sweepGain = i === activeCount - 1 && k < 1 ? clamp01(count * k - i) : 1;
    const off = (frac - 0.5) * diag + (r() - 0.5) * bandStep * 0.7;
    const mx = cx + nx * off;
    const my = cy + ny * off;

    // project band centre onto the shadow gradient vector [from -> to]
    const gradT = clamp01(((mx - wash.from.x) * gx + (my - wash.from.y) * gy) / (gLen * gLen));
    const localDensity = wash.density * (0.22 + 0.78 * gradT) * (0.82 + r() * 0.34) * sweepGain;
    if (localDensity < 0.012) continue;

    const halfRun = diag * (0.36 + r() * 0.24);
    const tilt = (r() - 0.5) * 0.1;
    const sx = ux * Math.cos(tilt) - uy * Math.sin(tilt);
    const sy = ux * Math.sin(tilt) + uy * Math.cos(tilt);
    const bow = (r() - 0.5) * 6;

    ctx.beginPath();
    ctx.moveTo(mx - sx * halfRun, my - sy * halfRun);
    ctx.quadraticCurveTo(mx + nx * bow, my + ny * bow, mx + sx * halfRun, my + sy * halfRun);
    ctx.lineWidth = bandStep * (1.55 + r() * 0.55);
    ctx.globalAlpha = Math.min(0.4, localDensity);
    ctx.stroke();

    // second gentle angled dust pass in the darkest shadow corner builds velvety carbon without stripes
    if (gradT > 0.58) {
      const cAng = wash.angle + 0.42 + (r() - 0.5) * 0.12;
      const csx = Math.cos(cAng);
      const csy = Math.sin(cAng);
      ctx.beginPath();
      ctx.moveTo(mx - csx * halfRun * 0.65, my - csy * halfRun * 0.65);
      ctx.lineTo(mx + csx * halfRun * 0.65, my + csy * halfRun * 0.65);
      ctx.lineWidth = bandStep * 1.45;
      ctx.globalAlpha = Math.min(0.24, localDensity * (gradT - 0.5) * 1.1);
      ctx.stroke();
    }
  }

  ctx.restore();
}
