"use client";

// The sheet of cotton drawing paper every pencil stroke shares. Synthesised
// once per visit as a seamlessly tileable 320x320 heightfield (160 CSS px
// square, so 2x Retina shows true sub-pixel cotton-fibre tooth):
//   - SVG PencilStrokes / PencilHandwriting use the alpha-baked paper tile
//     directly (no feColorMatrix or feDisplacementMap on the hot path);
//   - Canvas drawings (GoldenGateSketch) share the exact same heightfield as
//     three pressure-tiered CanvasPatterns (dry dust, 2B body, 4B-6B core),
//     anchored to the same user-space origin so every stroke catches the same
//     cotton fibres.

import type { Box, Pt } from "./stroke";

/** warm-neutral 2B-4B graphite, never pure black; multiplied into the white page */
export const GRAPHITE_INK = "#343230";

/** tile size in CSS px (rendered at 2x physical resolution for crisp Retina tooth) */
export const PAPER_TILE = 160;
const TEX_SCALE = 2;
const TEX_PX = PAPER_TILE * TEX_SCALE;

export type PencilPreset = "mark" | "link" | "link1x" | "handwriting" | "sketch";

export type LeadStyle = {
  /** faint dry-graphite dust just off the bevelled edge */
  bed: number;
  /** main graphite deposit body */
  body: number;
  /** directional fibrous streaks inside the stroke [light, mid, dark] */
  grain: readonly [number, number, number];
  /** firm pressure core along heavy stretches */
  core: number;
  /** paper-tooth transfer [gain, base, bite]: dep = clamp(A * (gain * H + base) - bite * (1 - H), 0, 1) */
  tooth: readonly [number, number, number];
  /** optional edge displacement along paper bumps in px (0 keeps filter fast and grain-true) */
  wobble: number;
};

/**
 * How the lead interacts with the cotton paper per context, from stroke
 * coverage A and paper height H. With A = 0 the deposit is never above zero,
 * so nothing lands outside a stroke. At the bevel edge and tapered tips (low A),
 * only the tallest paper peaks pick up carbon; inside a firm stroke (high A),
 * soft 2B-4B graphite packs down into the valleys for a velvety dark core.
 */
export const LEAD_PRESETS: Record<PencilPreset, LeadStyle> = {
  mark: {
    bed: 0.11,
    body: 0.56,
    grain: [0.1, 0.17, 0.25],
    core: 0.38,
    tooth: [0.58, 1.04, 0.42],
    wobble: 0,
  },
  // resting and hover link lines on HiDPI: continuous enough to read as one line, still visibly graphite
  link: {
    bed: 0.06,
    body: 0.54,
    grain: [0.08, 0.14, 0.2],
    core: 0.24,
    tooth: [0.48, 1.12, 0.28],
    wobble: 0,
  },
  // 1x screens: barely any tooth so a 1px resting line never breaks into dashes
  link1x: {
    bed: 0,
    body: 0.64,
    grain: [0, 0, 0],
    core: 0,
    tooth: [0.18, 1.0, 0.04],
    wobble: 0,
  },
  // handwriting & signature glyphs: fine tooth speckles the graphite without breaking thin strokes
  handwriting: {
    bed: 0.08,
    body: 0.72,
    grain: [0.1, 0.16, 0.24],
    core: 0.3,
    tooth: [0.52, 1.05, 0.37],
    wobble: 0,
  },
  // architectural sketch: responsive to light 2H horizon lines as well as firm 2B/4B tower strokes
  sketch: {
    bed: 0.1,
    body: 0.56,
    grain: [0.1, 0.16, 0.24],
    core: 0.36,
    tooth: [0.58, 1.04, 0.42],
    wobble: 0,
  },
};

// ---------------------------------------------------------------------------
// procedural seamless fine cold-press cotton-paper heightfield

function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** periodic smooth value noise in [0, 1] with exact integer period (px, py) */
function tileNoise(u: number, v: number, px: number, py: number, seed: number): number {
  const x = u * px;
  const y = v * py;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const ix0 = x0 % px;
  const iy0 = y0 % py;
  const ix1 = ix0 + 1 === px ? 0 : ix0 + 1;
  const iy1 = iy0 + 1 === py ? 0 : iy0 + 1;
  const a = hash2(ix0, iy0, seed);
  const b = hash2(ix1, iy0, seed);
  const c = hash2(ix0, iy1, seed);
  const d = hash2(ix1, iy1, seed);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

export type PaperHeightField = {
  size: number;
  tileCss: number;
  heights: Uint8Array;
};

let cachedField: PaperHeightField | null = null;
let cachedAlphaUrl: string | null = null;
let cachedRgbaUrl: string | null = null;

/**
 * Generates (once) the seamlessly tileable 320x320 cold-press cotton-paper
 * heightfield. All tooth energy lives at genuine paper-fibre scales
 * (~0.5-2.0 CSS px) so narrow strokes read as crisp graphite grain rather than
 * blotchy low-frequency spots.
 */
export function getPaperHeightField(): PaperHeightField {
  if (cachedField) return cachedField;
  const heights = new Uint8Array(TEX_PX * TEX_PX);

  for (let y = 0; y < TEX_PX; y++) {
    const v = y / TEX_PX;
    const row = y * TEX_PX;
    for (let x = 0; x < TEX_PX; x++) {
      const u = x / TEX_PX;

      // fine anisotropic laid cotton weave (~1.6-2.5 CSS px)
      const fiberH = tileNoise(u, v, 64, 96, 11);
      const fiberV = tileNoise(u, v, 96, 64, 23);
      // primary cold-press paper tooth hills (~1.3 CSS px)
      const tooth = tileNoise(u, v, 112, 128, 37);
      // fine fibrous micro-tooth (~0.85 CSS px)
      const fine = tileNoise(u, v, 176, 192, 53);
      // pinpoint paper pores (~0.62 CSS px)
      const pore = tileNoise(u, v, 256, 256, 71);
      // sub-pixel crystalline graphite sparkle (1 physical Retina px)
      const spark = hash2(x, y, 89);

      // narrow micro-pits carved where two fine valleys coincide
      const pit = Math.min(fine, pore);
      const raw =
        0.1 * fiberH +
        0.08 * fiberV +
        0.28 * tooth +
        0.24 * fine +
        0.14 * pore +
        0.09 * pit +
        0.07 * spark;

      const norm = Math.max(0, Math.min(1, (raw - 0.25) / 0.48));
      // slightly rounded cotton plateaus with crisp recessed valleys
      const h = Math.pow(norm, 0.86);
      heights[row + x] = Math.max(0, Math.min(255, Math.round(h * 255)));
    }
  }

  cachedField = { size: TEX_PX, tileCss: PAPER_TILE, heights };
  return cachedField;
}

/** alpha-only paper tooth PNG data URL (R=G=B=0, A=height) for the fast SVG PaperFilter path */
function getPaperAlphaUrl(): string | null {
  if (cachedAlphaUrl) return cachedAlphaUrl;
  if (typeof document === "undefined") return null;
  const field = getPaperHeightField();
  const canvas = document.createElement("canvas");
  canvas.width = field.size;
  canvas.height = field.size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const img = ctx.createImageData(field.size, field.size);
  const d = img.data;
  const h = field.heights;
  for (let i = 0; i < h.length; i++) {
    d[i * 4 + 3] = h[i];
  }
  ctx.putImageData(img, 0, 0);
  cachedAlphaUrl = canvas.toDataURL("image/png");
  return cachedAlphaUrl;
}

/** builds (once) and caches the full RGBA cotton-paper PNG data URL (RG bumps + B height) */
export function getPaperTextureUrl(): string | null {
  if (cachedRgbaUrl) return cachedRgbaUrl;
  if (typeof document === "undefined") return null;
  const field = getPaperHeightField();
  const canvas = document.createElement("canvas");
  canvas.width = field.size;
  canvas.height = field.size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const img = ctx.createImageData(field.size, field.size);
  const d = img.data;
  const h = field.heights;

  for (let y = 0; y < TEX_PX; y++) {
    const v = y / TEX_PX;
    for (let x = 0; x < TEX_PX; x++) {
      const u = x / TEX_PX;
      const bx = 0.35 * tileNoise(u, v, 64, 68, 101) + 0.65 * tileNoise(u, v, 128, 136, 131);
      const by = 0.35 * tileNoise(u, v, 68, 64, 157) + 0.65 * tileNoise(u, v, 136, 128, 191);
      const idx = y * TEX_PX + x;
      const i = idx * 4;
      d[i] = Math.max(0, Math.min(255, Math.round((0.5 + (bx - 0.5) * 1.5) * 255)));
      d[i + 1] = Math.max(0, Math.min(255, Math.round((0.5 + (by - 0.5) * 1.5) * 255)));
      d[i + 2] = h[idx];
      d[i + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  cachedRgbaUrl = canvas.toDataURL("image/png");
  return cachedRgbaUrl;
}

// ---------------------------------------------------------------------------
// shared CanvasPatterns for high-speed Retina graphite drawing

export type PaperPatterns = {
  /** dry-graphite whisper: catches only tall cotton peaks (bevel dust, light 2H strokes) */
  dust: CanvasPattern;
  /** primary 2B graphite transfer: continuous cohesive carbon with crisp microscopic paper pores */
  body: CanvasPattern;
  /** firm 4B-6B graphite core: packs velvety dark carbon deep into the paper valleys */
  core: CanvasPattern;
};

const patternTileCache = new Map<string, [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement]>();

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) || 52,
      parseInt(clean[1] + clean[1], 16) || 50,
      parseInt(clean[2] + clean[2], 16) || 48,
    ];
  }
  const n = parseInt(clean, 16);
  if (Number.isNaN(n)) return [52, 50, 48];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function getPaperTileCanvases(ink: string): [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement] | null {
  const existing = patternTileCache.get(ink);
  if (existing) return existing;
  if (typeof document === "undefined") return null;

  const field = getPaperHeightField();
  const [ir, ig, ib] = parseHex(ink);
  // core shifts subtly warmer-darker like denser 4B-6B carbon buildup
  const coreRgb: [number, number, number] = [
    Math.max(0, Math.round(ir * 0.82)),
    Math.max(0, Math.round(ig * 0.82)),
    Math.max(0, Math.round(ib * 0.8)),
  ];

  const buildTier = (rgb: [number, number, number], mapAlpha: (h: number) => number) => {
    const c = document.createElement("canvas");
    c.width = field.size;
    c.height = field.size;
    const g = c.getContext("2d")!;
    const img = g.createImageData(field.size, field.size);
    const d = img.data;
    const hs = field.heights;
    for (let i = 0; i < hs.length; i++) {
      const h = hs[i] / 255;
      const a = Math.max(0, Math.min(1, mapAlpha(h)));
      const p = i * 4;
      d[p] = rgb[0];
      d[p + 1] = rgb[1];
      d[p + 2] = rgb[2];
      d[p + 3] = Math.round(a * 255);
    }
    g.putImageData(img, 0, 0);
    return c;
  };

  // thresholds match the non-linear transfer dep = A*(gain*H + base) - bite*(1-H) at light, medium, and firm pressure
  const dust = buildTier([ir, ig, ib], (h) => Math.pow(Math.max(0, (h - 0.5) / 0.5), 1.15) * 0.88);
  const body = buildTier([ir, ig, ib], (h) => 0.14 + 0.86 * Math.pow(Math.max(0, (h - 0.18) / 0.82), 0.78));
  const core = buildTier(coreRgb, (h) => 0.44 + 0.56 * Math.pow(Math.max(0, (h - 0.05) / 0.95), 0.65));

  const triple: [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement] = [dust, body, core];
  patternTileCache.set(ink, triple);
  return triple;
}

/**
 * Returns three page-space cotton-paper CanvasPatterns scaled to CSS pixels
 * (so a 2x Retina canvas displays true 1:1 sub-pixel paper grain).
 */
export function getPaperPatterns(ctx: CanvasRenderingContext2D, ink = GRAPHITE_INK): PaperPatterns | null {
  const tiles = getPaperTileCanvases(ink);
  if (!tiles) return null;
  const mat = typeof DOMMatrix !== "undefined" ? new DOMMatrix().scale(1 / TEX_SCALE, 1 / TEX_SCALE) : null;
  const wrap = (c: HTMLCanvasElement) => {
    const p = ctx.createPattern(c, "repeat");
    if (p && mat && typeof p.setTransform === "function") p.setTransform(mat);
    return p;
  };
  const dust = wrap(tiles[0]);
  const body = wrap(tiles[1]);
  const core = wrap(tiles[2]);
  if (!dust || !body || !core) return null;
  return { dust, body, core };
}

// ---------------------------------------------------------------------------
// SVG PaperFilter (used by PencilStrokes, PencilHandwriting, PencilLayer)

export type PaperFilterProps = {
  id: string;
  /** bounding box in the SVG's user space */
  box: Box;
  preset?: PencilPreset;
  /** override tooth [gain, base, bite] where dep = clamp(A * (gain * H + base) - bite * (1 - H), 0, 1) */
  tooth?: readonly [number, number, number];
  /** override displacement wobble in px */
  wobble?: number;
  /** graphite ink colour (default GRAPHITE_INK) */
  ink?: string;
  /** fixed origin in user space so multiple SVGs share identical paper phase */
  paperOrigin?: Pt;
};

/**
 * Page-locked paper-tooth SVG filter. Places one unclipped tile at a multiple
 * of PAPER_TILE from `paperOrigin`, tiles it strictly over `box`, transfers
 * coverage through the fine cotton heightfield, and floods with warm graphite.
 * By default skips feDisplacementMap and feColorMatrix so filter rasterisation
 * stays fast and stroke edges stay sharp against the paper grain.
 */
export function PaperFilter({
  id,
  box,
  preset = "mark",
  tooth,
  wobble,
  ink = GRAPHITE_INK,
  paperOrigin = { x: 0, y: 0 },
}: PaperFilterProps) {
  const style = LEAD_PRESETS[preset];
  const [gain, base, bite] = tooth ?? style.tooth;
  const wob = wobble ?? style.wobble;
  const useWobble = wob > 0.01;
  const url = useWobble ? getPaperTextureUrl() : getPaperAlphaUrl();

  // filter region starts on an exact tile boundary <= box so feImage is never clipped
  const fx = Math.floor((box.x - paperOrigin.x) / PAPER_TILE) * PAPER_TILE + paperOrigin.x;
  const fy = Math.floor((box.y - paperOrigin.y) / PAPER_TILE) * PAPER_TILE + paperOrigin.y;
  const fw = Math.max(PAPER_TILE, box.x + box.w - fx);
  const fh = Math.max(PAPER_TILE, box.y + box.h - fy);

  if (!url) {
    return (
      <filter
        id={id}
        filterUnits="userSpaceOnUse"
        primitiveUnits="userSpaceOnUse"
        x={box.x}
        y={box.y}
        width={box.w}
        height={box.h}
        colorInterpolationFilters="sRGB"
      >
        <feTurbulence type="fractalNoise" baseFrequency="0.85 1.15" numOctaves={2} seed={7} result="hi" />
        <feColorMatrix in="hi" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0" result="tooth" />
        <feComposite in="SourceGraphic" in2="tooth" operator="arithmetic" k1={gain} k2={base} k3={bite} k4={-bite} result="dep" />
        <feFlood floodColor={ink} floodOpacity={1} result="ink" />
        <feComposite in="ink" in2="dep" operator="in" />
      </filter>
    );
  }

  return (
    <filter
      id={id}
      filterUnits="userSpaceOnUse"
      primitiveUnits="userSpaceOnUse"
      x={fx}
      y={fy}
      width={fw}
      height={fh}
      colorInterpolationFilters="sRGB"
    >
      <feImage href={url} x={fx} y={fy} width={PAPER_TILE} height={PAPER_TILE} preserveAspectRatio="none" result="ptile" />
      <feTile in="ptile" x={box.x} y={box.y} width={box.w} height={box.h} result="paper" />
      {useWobble ? (
        <>
          <feDisplacementMap
            in="SourceGraphic"
            in2="paper"
            x={box.x}
            y={box.y}
            width={box.w}
            height={box.h}
            scale={wob}
            xChannelSelector="R"
            yChannelSelector="G"
            result="wob"
          />
          <feColorMatrix
            in="paper"
            x={box.x}
            y={box.y}
            width={box.w}
            height={box.h}
            type="matrix"
            values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0"
            result="tooth"
          />
        </>
      ) : null}
      <feComposite
        in={useWobble ? "wob" : "SourceGraphic"}
        in2={useWobble ? "tooth" : "paper"}
        x={box.x}
        y={box.y}
        width={box.w}
        height={box.h}
        operator="arithmetic"
        k1={gain}
        k2={base}
        k3={bite}
        k4={-bite}
        result="dep"
      />
      <feFlood floodColor={ink} floodOpacity={1} x={box.x} y={box.y} width={box.w} height={box.h} result="ink" />
      <feComposite in="ink" in2="dep" x={box.x} y={box.y} width={box.w} height={box.h} operator="in" />
    </filter>
  );
}
