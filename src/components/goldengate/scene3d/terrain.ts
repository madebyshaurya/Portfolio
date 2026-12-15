// Real terrain for the 3D Golden Gate scene: USGS 3DEP elevation and USGS NAIP
// imagery, baked by scripts/gg-data/terrain/build.mjs into public/gg/terrain/.
//
// Heights come as a view-optimised grid around the fixed eye (geo.ts
// CAMERA_PRESETS, both framings share it): columns are compass bearings
// 94..194 deg, rows are log-spaced ground distances 1.2 m .. 46 km. Sample
// density therefore follows screen resolution: ~0.3 m on the hillside below the
// overlook, ~25 m at downtown, ~100 m on the East Bay ridge. The mesh is that
// grid, with cells the eye (or its mirror image under the water plane, for the
// reflection pass) can never see dropped, so there are no LOD seams and no
// skirts are needed except along the far edge.
//
// Imagery and the land/water field come as four nested ENU-aligned levels
// (0.6, 1.5, 5, 20 m per pixel); a fragment uses the finest level it is in
// (TERRAIN_GLSL). Heights are NAVD88 (within ~1 m of MSL here); water cells
// sit at `waterZ` (-2 m), under the water plane.
//
// Usage:
//   const data = await loadTerrain({ variant: pickTerrainVariant(w, dpr) });
//   const geometry = await buildTerrainGeometry(data);      // sliced, yields to the page
//   const tex = createTerrainTextures(data);
//   const uniforms = terrainUniforms(tex);                  // + TERRAIN_GLSL in your shader
//   data.sampleHeight(x, y)                                 // ENU metres -> ground height
import * as THREE from "three";
import { CAMERA_PRESETS, EARTH_RADIUS_EFFECTIVE, curvatureDrop, type Vec3 } from "./geo";

export type TerrainVariant = "desktop" | "phone";

type HeightsMeta = {
  file: string;
  bytes: number;
  nTheta: number;
  nR: number;
  bearingMin: number;
  bearingMax: number;
  dTheta: number;
  r0: number;
  rSplit: number;
  k1: number;
  k2: number;
  rMax: number;
  scale: number;
  offset: number;
  waterZ: number;
};

type LevelMeta = {
  name: string;
  /** [west, south, east, north] ENU metres */
  box: [number, number, number, number];
  gsd: number;
  img: Record<TerrainVariant, { file: string; w: number; h: number; bytes: number }>;
  /** signed shore distance, 8-bit: 128 + sign(d) * 127 * sqrt(|d| / maxMetres) */
  mask: { file: string; w: number; h: number; bytes: number; metresPerUnit: number; encoding?: "sqrt"; maxMetres?: number };
};

export type TerrainManifest = {
  version: number;
  eye: Vec3;
  heights: Record<TerrainVariant, HeightsMeta>;
  levels: LevelMeta[];
  sources: string[];
  licence: string;
};

export type TerrainLevel = {
  name: string;
  box: [number, number, number, number];
  gsd: number;
  image: ImageBitmap;
  mask: ImageBitmap;
  /** metres per mask texel */
  maskMetresPerUnit: number;
  /** the shore distance saturates here (m); sqrt encoding (see LevelMeta.mask) */
  maskMaxMetres: number;
};

export type TerrainData = {
  manifest: TerrainManifest;
  variant: TerrainVariant;
  /** eye position the grid is centred on (ENU) */
  eye: Vec3;
  nTheta: number;
  nR: number;
  bearingMin: number;
  dTheta: number;
  /** ground distance of every row (m) */
  radii: Float64Array;
  /** heights, row-major: heights[row * nTheta + col] (m) */
  heights: Float32Array;
  waterZ: number;
  levels: TerrainLevel[];
  /**
   * Ground height (m) at ENU (x, y), bilinear in the grid. Over water it
   * returns waterZ (-2): use Math.max(0, h) for things that float. Outside the
   * covered wedge (behind the camera, past 46 km) it returns 0.
   */
  sampleHeight: (x: number, y: number) => number;
  /** whether (x, y) lies inside the height grid */
  covers: (x: number, y: number) => boolean;
};

const D2R = Math.PI / 180;

/** phones and small DPR-1 screens take the half-resolution set (~0.6 MB instead of ~1.2 MB) */
export function pickTerrainVariant(cssWidth: number, dpr = 1): TerrainVariant {
  return cssWidth * Math.min(dpr, 2) < 1100 || cssWidth < 700 ? "phone" : "desktop";
}

/** the row radii, exactly as build.mjs makes them */
function makeRadii(h: HeightsMeta): Float64Array {
  const out: number[] = [];
  let r = h.r0;
  while (r < h.rMax) {
    out.push(r);
    r *= Math.exp(r < h.rSplit ? h.k1 : h.k2);
  }
  out.push(h.rMax);
  return Float64Array.from(out);
}

// ---- PNG, 16-bit greyscale (browsers only hand 8 bits to canvas) ---------------

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** decode a non-interlaced 16-bit greyscale PNG to its samples */
export async function decodePng16(buf: ArrayBuffer): Promise<{ w: number; h: number; data: Uint16Array }> {
  const b = new Uint8Array(buf);
  const dv = new DataView(buf);
  let p = 8;
  let w = 0;
  let h = 0;
  const idat: Uint8Array[] = [];
  while (p < b.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (type === "IHDR") {
      w = dv.getUint32(p + 8);
      h = dv.getUint32(p + 12);
      if (b[p + 16] !== 16 || b[p + 17] !== 0 || b[p + 20] !== 0) throw new Error("terrain: expected a 16-bit grey PNG");
    } else if (type === "IDAT") idat.push(b.subarray(p + 8, p + 8 + len));
    else if (type === "IEND") break;
    p += 12 + len;
  }
  let total = 0;
  for (const c of idat) total += c.length;
  const z = new Uint8Array(total);
  let o = 0;
  for (const c of idat) {
    z.set(c, o);
    o += c.length;
  }
  const raw = await inflate(z);
  const stride = w * 2;
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    const prev = row - stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= 2 ? px[row + i - 2] : 0;
      const up = y > 0 ? px[prev + i] : 0;
      const c = y > 0 && i >= 2 ? px[prev + i - 2] : 0;
      let v: number;
      if (f === 0) v = x;
      else if (f === 1) v = x + a;
      else if (f === 2) v = x + up;
      else if (f === 3) v = x + ((a + up) >> 1);
      else {
        const pp = a + up - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - up);
        const pc = Math.abs(pp - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c);
      }
      px[row + i] = v & 255;
    }
  }
  const data = new Uint16Array(w * h);
  for (let i = 0; i < w * h; i++) data[i] = (px[2 * i] << 8) | px[2 * i + 1];
  return { w, h, data };
}

async function bitmap(url: string, signal?: AbortSignal): Promise<ImageBitmap> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`terrain: ${res.status} ${url}`);
  return createImageBitmap(await res.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
}

/**
 * The ground under the lens, rebuilt. The baked brow (build.mjs carveBrow) is a cone through the eye with a
 * wobbling depression angle: seen exactly edge-on, so the phone frame's bottom showed a row of smeared
 * sawtooth spikes. Here the first BROW_R metres of every bearing become a smooth slope falling away from
 * the overlook: its depression angle eases from ~50 deg at the photographer's feet to the real terrain's at
 * BROW_R (taken from the DEM there and smoothed over ~6 deg of bearing), so it joins the real hillside
 * without a step and faces the eye instead of lying along the line of sight. Where the real slope drops
 * steeper than the phone frame's bottom (bearings past ~140, toward the tower and the water) the near
 * ground falls out of frame and the shore below shows; on the left it is the foot of the Lime Point ridge.
 * Runs once on load (~0.2 M multiply-adds).
 */
const BROW_R = 44;
const BROW_BLEND = 58;
function reshapeBrow(h: Float32Array, radii: Float64Array, nT: number, nR: number, hm: HeightsMeta, eye: Vec3) {
  const eyeZ = eye[2];
  let iB = 0;
  while (iB < nR - 1 && radii[iB] < BROW_R) iB++;
  // the real terrain's depression angle at BROW_R, per bearing (steepest of a few rows, ignoring water)
  const dep = new Float64Array(nT);
  for (let j = 0; j < nT; j++) {
    let t = -Infinity;
    for (let i = iB; i < Math.min(nR, iB + 6); i++) {
      const z = h[i * nT + j];
      if (z <= hm.waterZ) continue;
      t = Math.max(t, (eyeZ - z) / radii[i]);
    }
    dep[j] = Number.isFinite(t) ? Math.atan(t) : 50 * D2R;
  }
  // smooth across bearings (two box passes, ~6 deg wide) so the brow line has no teeth
  const k = Math.max(1, Math.round(3 / hm.dTheta));
  for (let pass = 0; pass < 2; pass++) {
    const src = Float64Array.from(dep);
    for (let j = 0; j < nT; j++) {
      let s = 0, m = 0;
      for (let d = -k; d <= k; d++) {
        const jj = j + d;
        if (jj < 0 || jj >= nT) continue;
        s += src[jj];
        m++;
      }
      dep[j] = s / m;
    }
  }
  const th0 = 50 * D2R;
  const L = Math.log(BROW_R / radii[0]);
  for (let i = 0; i < nR && radii[i] < BROW_BLEND; i++) {
    const r = radii[i];
    const u = Math.min(1, Math.log(r / radii[0]) / L);
    // eased: steep at the feet, settling onto the real slope's angle
    const e = 1 - (1 - u) * (1 - u);
    const w = r <= BROW_R ? 1 : 1 - (r - BROW_R) / (BROW_BLEND - BROW_R);
    const ws = w * w * (3 - 2 * w);
    for (let j = 0; j < nT; j++) {
      const q = i * nT + j;
      if (h[q] <= hm.waterZ) continue;
      const th = th0 + (dep[j] - th0) * e;
      const z = Math.max(0.3, eyeZ - r * Math.tan(th));
      h[q] = h[q] * (1 - ws) + z * ws;
    }
  }
}

/** fetch and decode everything (heights, imagery and land/water for each level) */
export async function loadTerrain(opts: { variant?: TerrainVariant; base?: string; signal?: AbortSignal } = {}): Promise<TerrainData> {
  const base = opts.base ?? "/gg/terrain/";
  const variant = opts.variant ?? "desktop";
  const signal = opts.signal;
  const manifest = (await (await fetch(base + "terrain.json", { signal })).json()) as TerrainManifest;
  const hm = manifest.heights[variant];
  const [png, levels] = await Promise.all([
    fetch(base + hm.file, { signal }).then((r) => r.arrayBuffer()),
    Promise.all(
      manifest.levels.map(async (l) => ({
        name: l.name,
        box: l.box,
        gsd: l.gsd,
        image: await bitmap(base + l.img[variant].file, signal),
        mask: await bitmap(base + l.mask.file, signal),
        maskMetresPerUnit: l.mask.metresPerUnit,
        maskMaxMetres: l.mask.maxMetres ?? 127 * 127 * l.mask.metresPerUnit,
      })),
    ),
  ]);
  const dec = await decodePng16(png);
  const radii = makeRadii(hm);
  const nT = dec.w;
  const nR = Math.min(dec.h, radii.length);
  const heights = new Float32Array(nT * nR);
  for (let i = 0; i < nT * nR; i++) heights[i] = dec.data[i] * hm.scale + hm.offset;
  const eye = manifest.eye ?? CAMERA_PRESETS.desktop.position;
  reshapeBrow(heights, radii, nT, nR, hm, eye);

  const rowOf = (r: number) => {
    let lo = 0;
    let hi = nR - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (radii[m] <= r) lo = m;
      else hi = m;
    }
    return lo + Math.min(1, Math.max(0, (r - radii[lo]) / (radii[hi] - radii[lo])));
  };
  const covers = (x: number, y: number) => {
    const dx = x - eye[0];
    const dy = y - eye[1];
    const r = Math.hypot(dx, dy);
    if (r > radii[nR - 1]) return false;
    if (r < radii[0]) return true;
    const b = (Math.atan2(dx, dy) / D2R + 360) % 360;
    return b >= hm.bearingMin && b <= hm.bearingMin + (nT - 1) * hm.dTheta;
  };
  const sampleHeight = (x: number, y: number) => {
    const dx = x - eye[0];
    const dy = y - eye[1];
    const r = Math.hypot(dx, dy);
    if (r > radii[nR - 1]) return 0;
    const b = (Math.atan2(dx, dy) / D2R + 360) % 360;
    const fj = (b - hm.bearingMin) / hm.dTheta;
    if (fj < 0 || fj > nT - 1) return r < radii[0] ? heights[Math.round((nT - 1) / 2)] : 0;
    const fi = r < radii[0] ? 0 : rowOf(r);
    const i = Math.min(nR - 2, Math.floor(fi));
    const j = Math.min(nT - 2, Math.floor(fj));
    const u = fj - j;
    const v = fi - i;
    const k = i * nT + j;
    return (heights[k] * (1 - u) + heights[k + 1] * u) * (1 - v) + (heights[k + nT] * (1 - u) + heights[k + nT + 1] * u) * v;
  };
  return {
    manifest,
    variant,
    eye,
    nTheta: nT,
    nR,
    bearingMin: hm.bearingMin,
    dTheta: hm.dTheta,
    radii,
    heights,
    waterZ: hm.waterZ,
    levels,
    sampleHeight,
    covers,
  };
}

// ---- geometry -----------------------------------------------------------------

const idle = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Per-cell visibility from the eye and from its mirror image below the water
 * plane (what the reflection pass sees), dilated by `dilate` cells.
 */
export function terrainVisibility(data: TerrainData, dilate = 3): Uint8Array {
  const { nTheta: nT, nR, radii, heights, eye } = data;
  const vis = new Uint8Array(nT * nR);
  for (const ez of [eye[2], -eye[2]]) {
    for (let j = 0; j < nT; j++) {
      let maxA = -Infinity;
      for (let i = 0; i < nR; i++) {
        const z = Math.max(0, heights[i * nT + j]) - curvatureDrop(radii[i]);
        const a = (z - ez) / radii[i];
        if (a >= maxA - 2e-4) vis[i * nT + j] = 1;
        if (a > maxA) maxA = a;
      }
    }
  }
  if (dilate <= 0) return vis;
  const tmp = new Uint8Array(vis.length);
  const out = new Uint8Array(vis.length);
  for (let i = 0; i < nR; i++)
    for (let j = 0; j < nT; j++) {
      let m = 0;
      for (let d = -dilate; d <= dilate && !m; d++) {
        const jj = j + d;
        if (jj >= 0 && jj < nT && vis[i * nT + jj]) m = 1;
      }
      tmp[i * nT + j] = m;
    }
  for (let i = 0; i < nR; i++)
    for (let j = 0; j < nT; j++) {
      let m = 0;
      for (let d = -dilate; d <= dilate && !m; d++) {
        const ii = i + d;
        if (ii >= 0 && ii < nR && tmp[ii * nT + j]) m = 1;
      }
      out[i * nT + j] = m;
    }
  return out;
}

export type TerrainGeometryOptions = {
  /** drop cells neither the eye nor the reflection can see (default true) */
  cull?: boolean;
  /** cells of margin kept around what is seen (default 3) */
  dilate?: number;
  /** keep cells entirely under water (default false) */
  keepUnderwater?: boolean;
  /** depth of the skirt hung from the far edge, m (default 400) */
  skirt?: number;
  /**
   * Whether any framing the footer can take (or its reflection) sees this ENU point. Cells nearer the eye
   * than `inViewWithin` with no corner in view are dropped: the polar grid is centimetres fine at the
   * photographer's feet, and two thirds of the desktop mesh (~450k triangles) lay there, out of frame
   */
  inView?: (x: number, y: number, z: number) => boolean;
  /** m from the eye within which `inView` is asked (default 400) */
  inViewWithin?: number;
};

/**
 * The terrain mesh, in three.js world coordinates (enuToThree). Attributes:
 * - position, normal
 * - aTerrain (vec3): slope (0 flat .. 1 vertical), curvature (-1 hollow ..
 *   +1 ridge, at the local grid scale), ao (0.45..1, a cavity term from the
 *   curvature for crevices the DEM resolves)
 * Built in slices that yield to the page between them.
 */
export async function buildTerrainGeometry(data: TerrainData, opts: TerrainGeometryOptions = {}): Promise<THREE.BufferGeometry> {
  const { nTheta: nT, nR, radii, heights, eye, waterZ } = data;
  const cull = opts.cull ?? true;
  const keepUnder = opts.keepUnderwater ?? false;
  const skirt = opts.skirt ?? 400;
  const vis = cull ? terrainVisibility(data, opts.dilate ?? 3) : null;
  await idle();
  const sinT = new Float64Array(nT);
  const cosT = new Float64Array(nT);
  for (let j = 0; j < nT; j++) {
    const b = (data.bearingMin + j * data.dTheta) * D2R;
    sinT[j] = Math.sin(b);
    cosT[j] = Math.cos(b);
  }
  const H = (i: number, j: number) => heights[Math.max(0, Math.min(nR - 1, i)) * nT + Math.max(0, Math.min(nT - 1, j))];
  const ex = (i: number, j: number) => eye[0] + radii[Math.max(0, Math.min(nR - 1, i))] * sinT[Math.max(0, Math.min(nT - 1, j))];
  const ey = (i: number, j: number) => eye[1] + radii[Math.max(0, Math.min(nR - 1, i))] * cosT[Math.max(0, Math.min(nT - 1, j))];
  // rows near enough to ask inView about, and its answer per vertex (0 not asked, 1 seen, 2 not)
  const inView = opts.inView;
  let viewRows = 0;
  if (inView) while (viewRows < nR && radii[viewRows] < (opts.inViewWithin ?? 400)) viewRows++;
  const seenAt = new Uint8Array(viewRows * nT);
  const seen = (k: number) => {
    let f = seenAt[k];
    if (!f) seenAt[k] = f = inView!(ex(Math.floor(k / nT), k % nT), ey(Math.floor(k / nT), k % nT), heights[k]) ? 1 : 2;
    return f === 1;
  };

  // which cells to keep, and which vertices they use
  const keepCell = new Uint8Array((nR - 1) * (nT - 1));
  const used = new Int32Array(nT * nR).fill(-1);
  let nCells = 0;
  for (let i = 0; i < nR - 1; i++) {
    if (i < viewRows && i % 128 === 127) await idle();
    for (let j = 0; j < nT - 1; j++) {
      const a = i * nT + j;
      const b = a + 1;
      const c = a + nT;
      const d = c + 1;
      if (vis && !(vis[a] || vis[b] || vis[c] || vis[d])) continue;
      if (!keepUnder && heights[a] <= waterZ && heights[b] <= waterZ && heights[c] <= waterZ && heights[d] <= waterZ) continue;
      if (i + 1 < viewRows && !(seen(a) || seen(b) || seen(c) || seen(d))) continue;
      keepCell[i * (nT - 1) + j] = 1;
      nCells++;
      used[a] = used[b] = used[c] = used[d] = 0;
    }
  }
  // skirt: the far row of kept cells gets a curtain down to hide the edge
  const lastRow = nR - 1;
  let nVerts = 0;
  for (let k = 0; k < used.length; k++) if (used[k] === 0) used[k] = nVerts++;
  let nSkirt = 0;
  for (let j = 0; j < nT; j++) if (used[lastRow * nT + j] >= 0) nSkirt++;
  const total = nVerts + nSkirt;

  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const ter = new Float32Array(total * 3);

  for (let i = 0; i < nR; i++) {
    if (i % 96 === 95) await idle();
    for (let j = 0; j < nT; j++) {
      const v = used[i * nT + j];
      if (v < 0) continue;
      const x = ex(i, j);
      const y = ey(i, j);
      const z = heights[i * nT + j];
      pos[v * 3] = x;
      pos[v * 3 + 1] = z;
      pos[v * 3 + 2] = -y;
      // normal from the neighbours in ENU: along the row (bearing) and along the
      // column (range), over a baseline of at least ~0.8 m so the 2 cm height
      // quantum does not turn into slope noise near the eye
      const rr = radii[i];
      const sj = Math.max(1, Math.min(24, Math.ceil(0.8 / (rr * data.dTheta * D2R))));
      const kr = i + 1 < nR ? radii[i + 1] / rr - 1 : 0.01;
      const si = Math.max(1, Math.min(24, Math.ceil(0.8 / (rr * kr))));
      const ax = ex(i, j + sj) - ex(i, j - sj);
      const ay = ey(i, j + sj) - ey(i, j - sj);
      const az = H(i, j + sj) - H(i, j - sj);
      const bx = ex(i + si, j) - ex(i - si, j);
      const by = ey(i + si, j) - ey(i - si, j);
      const bz = H(i + si, j) - H(i - si, j);
      // n = b x a points up (range outward x bearing clockwise)
      let nx = by * az - bz * ay;
      let ny = bz * ax - bx * az;
      let nz = bx * ay - by * ax;
      if (nz < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      nor[v * 3] = nx;
      nor[v * 3 + 1] = nz;
      nor[v * 3 + 2] = -ny;
      // curvature: height against the mean of the ring two cells out, over the local spacing
      const sp = Math.max(0.3, Math.hypot(ax, ay), Math.hypot(bx, by));
      const ring = (H(i - 2 * si, j) + H(i + 2 * si, j) + H(i, j - 2 * sj) + H(i, j + 2 * sj)) / 4;
      const curv = Math.max(-1, Math.min(1, ((z - ring) / sp) * 4));
      ter[v * 3] = 1 - nz;
      ter[v * 3 + 1] = curv;
      ter[v * 3 + 2] = Math.max(0.45, Math.min(1, 1 + Math.min(0, curv) * 0.55));
    }
  }
  let s = nVerts;
  const skirtIndex = new Int32Array(nT).fill(-1);
  for (let j = 0; j < nT; j++) {
    const v = used[lastRow * nT + j];
    if (v < 0) continue;
    pos[s * 3] = pos[v * 3];
    pos[s * 3 + 1] = pos[v * 3 + 1] - skirt;
    pos[s * 3 + 2] = pos[v * 3 + 2];
    nor[s * 3] = nor[v * 3];
    nor[s * 3 + 1] = nor[v * 3 + 1];
    nor[s * 3 + 2] = nor[v * 3 + 2];
    ter[s * 3] = ter[v * 3];
    ter[s * 3 + 1] = 0;
    ter[s * 3 + 2] = 0.6;
    skirtIndex[j] = s++;
  }
  await idle();

  const index = total > 65535 ? new Uint32Array(nCells * 6 + nT * 6) : new Uint16Array(nCells * 6 + nT * 6);
  let n = 0;
  // winding: counter-clockwise seen from above in three.js (y up); the skirt faces the eye
  for (let i = 0; i < nR - 1; i++)
    for (let j = 0; j < nT - 1; j++) {
      if (!keepCell[i * (nT - 1) + j]) continue;
      const a = used[i * nT + j];
      const b = used[i * nT + j + 1];
      const c = used[(i + 1) * nT + j];
      const d = used[(i + 1) * nT + j + 1];
      // split along the shorter diagonal in height for cleaner ridgelines
      const k = i * nT + j;
      if (Math.abs(heights[k] - heights[k + nT + 1]) <= Math.abs(heights[k + 1] - heights[k + nT])) {
        index[n++] = a; index[n++] = b; index[n++] = d;
        index[n++] = a; index[n++] = d; index[n++] = c;
      } else {
        index[n++] = a; index[n++] = b; index[n++] = c;
        index[n++] = b; index[n++] = d; index[n++] = c;
      }
    }
  for (let j = 0; j < nT - 1; j++) {
    const a = used[lastRow * nT + j];
    const b = used[lastRow * nT + j + 1];
    const sa = skirtIndex[j];
    const sb = skirtIndex[j + 1];
    if (a < 0 || b < 0 || sa < 0 || sb < 0) continue;
    index[n++] = a; index[n++] = sa; index[n++] = b;
    index[n++] = b; index[n++] = sa; index[n++] = sb;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setAttribute("aTerrain", new THREE.BufferAttribute(ter, 3));
  g.setIndex(new THREE.BufferAttribute(index.subarray(0, n), 1));
  g.computeBoundingSphere();
  return g;
}

// ---- textures and shader chunk ---------------------------------------------------

export type TerrainTextures = {
  images: THREE.Texture[];
  masks: THREE.Texture[];
  levels: TerrainLevel[];
  dispose: () => void;
};

/** GPU textures for every level. Imagery is sRGB (sampled as linear), masks are data. */
export function createTerrainTextures(data: TerrainData, anisotropy = 8): TerrainTextures {
  const mk = (src: ImageBitmap, srgb: boolean) => {
    const t = new THREE.Texture(src as unknown as HTMLImageElement);
    t.flipY = false;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = anisotropy;
    t.needsUpdate = true;
    return t;
  };
  const images = data.levels.map((l) => mk(l.image, true));
  const masks = data.levels.map((l) => mk(l.mask, false));
  return {
    images,
    masks,
    levels: data.levels,
    dispose: () => {
      for (const t of images) t.dispose();
      for (const t of masks) t.dispose();
    },
  };
}

/**
 * Uniforms for TERRAIN_GLSL: uTerrainImg0..3, uTerrainMask0..3 and
 * uTerrainRect0..3 = (west, north, width, height) in ENU metres, uTerrainMaskUnit
 * = the shore distance's range (maxMetres) per level.
 */
export function terrainUniforms(tex: TerrainTextures): Record<string, THREE.IUniform> {
  const u: Record<string, THREE.IUniform> = {};
  tex.levels.forEach((l, i) => {
    u[`uTerrainImg${i}`] = { value: tex.images[i] };
    u[`uTerrainMask${i}`] = { value: tex.masks[i] };
    u[`uTerrainRect${i}`] = { value: new THREE.Vector4(l.box[0], l.box[3], l.box[2] - l.box[0], l.box[3] - l.box[1]) };
  });
  u.uTerrainMaskUnit = { value: new THREE.Vector4(...tex.levels.map((l) => l.maskMaxMetres)) };
  return u;
}

/**
 * GLSL (WebGL2) for a terrain material. All functions take an ENU position in
 * metres (three.js world: enu = vec2(world.x, -world.z)).
 * - ggTerrainAlbedo(enu): linear albedo, the finest imagery level that covers
 *   the point, cross-faded over the outer 3 % of each level.
 * - ggTerrainShore(enu): signed distance to the shoreline in metres (+ land,
 *   - water), from the same levels; for foam, wet sand and the water's edge.
 * - ggCurvatureDrop(d): Earth curvature less refraction (geo.ts), metres.
 */
export const TERRAIN_GLSL = /* glsl */ `
uniform sampler2D uTerrainImg0;
uniform sampler2D uTerrainImg1;
uniform sampler2D uTerrainImg2;
uniform sampler2D uTerrainImg3;
uniform sampler2D uTerrainMask0;
uniform sampler2D uTerrainMask1;
uniform sampler2D uTerrainMask2;
uniform sampler2D uTerrainMask3;
uniform vec4 uTerrainRect0;
uniform vec4 uTerrainRect1;
uniform vec4 uTerrainRect2;
uniform vec4 uTerrainRect3;
uniform vec4 uTerrainMaskUnit;

vec2 ggLevelUv(vec4 r, vec2 p) { return vec2((p.x - r.x) / r.z, (r.y - p.y) / r.w); }
float ggLevelWeight(vec2 uv) {
  vec2 e = smoothstep(vec2(0.0), vec2(0.03), uv) * smoothstep(vec2(0.0), vec2(0.03), 1.0 - uv);
  return e.x * e.y;
}
// the shore distance's sqrt encoding (build.mjs): 128 + sign(d) * 127 * sqrt(|d| / max)
float ggShoreDec(float t, float m) { float v = t * 255.0 - 128.0; return sign(v) * v * v * (m / 16129.0); }
vec3 ggTerrainAlbedo(vec2 p) {
  vec2 u0 = ggLevelUv(uTerrainRect0, p), u1 = ggLevelUv(uTerrainRect1, p);
  vec2 u2 = ggLevelUv(uTerrainRect2, p), u3 = ggLevelUv(uTerrainRect3, p);
  vec3 c = texture(uTerrainImg3, u3).rgb;
  c = mix(c, texture(uTerrainImg2, u2).rgb, ggLevelWeight(u2));
  c = mix(c, texture(uTerrainImg1, u1).rgb, ggLevelWeight(u1));
  c = mix(c, texture(uTerrainImg0, u0).rgb, ggLevelWeight(u0));
  return c;
}
float ggTerrainShore(vec2 p) {
  vec2 u0 = ggLevelUv(uTerrainRect0, p), u1 = ggLevelUv(uTerrainRect1, p);
  vec2 u2 = ggLevelUv(uTerrainRect2, p), u3 = ggLevelUv(uTerrainRect3, p);
  float d = ggShoreDec(texture(uTerrainMask3, u3).r, uTerrainMaskUnit.w);
  d = mix(d, ggShoreDec(texture(uTerrainMask2, u2).r, uTerrainMaskUnit.z), ggLevelWeight(u2));
  d = mix(d, ggShoreDec(texture(uTerrainMask1, u1).r, uTerrainMaskUnit.y), ggLevelWeight(u1));
  d = mix(d, ggShoreDec(texture(uTerrainMask0, u0).r, uTerrainMaskUnit.x), ggLevelWeight(u0));
  return d;
}
float ggCurvatureDrop(float d) { return d * d / (2.0 * ${EARTH_RADIUS_EFFECTIVE.toFixed(1)}); }
`;

// ---- a plain lit material (the lab page, and a fallback) -------------------------

export type TerrainPreviewOptions = {
  /** direction toward the sun, three.js world */
  sunDir: THREE.Vector3;
  sunColor?: THREE.Color;
  skyColor?: THREE.Color;
  hazeColor?: THREE.Color;
  /** e-folding distance of the haze (m) */
  hazeDistance?: number;
};

/**
 * Lambert sun + hemisphere sky, the cavity AO, the curvature drop and a simple
 * exponential haze. Not the production material (materials/terrain.ts); it is
 * here to check alignment and the imagery.
 */
export function createTerrainPreviewMaterial(tex: TerrainTextures, o: TerrainPreviewOptions): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...terrainUniforms(tex),
      uSunDir: { value: o.sunDir.clone().normalize() },
      uSunColor: { value: o.sunColor ?? new THREE.Color(1.0, 0.96, 0.9).multiplyScalar(3.2) },
      uSkyColor: { value: o.skyColor ?? new THREE.Color(0.45, 0.6, 0.85).multiplyScalar(0.9) },
      uHazeColor: { value: o.hazeColor ?? new THREE.Color(0.62, 0.72, 0.85) },
      uHazeDist: { value: o.hazeDistance ?? 30000 },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute vec3 aTerrain;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec3 vTer;
      float dropOf(float d) { return d * d / (2.0 * ${EARTH_RADIUS_EFFECTIVE.toFixed(1)}); }
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        wp.y -= dropOf(length(wp.xz - cameraPosition.xz));
        vNormal = normal;
        vTer = aTerrain;
        gl_Position = projectionMatrix * viewMatrix * wp;
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      ${TERRAIN_GLSL}
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uHazeColor;
      uniform float uHazeDist;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec3 vTer;
      void main() {
        #include <logdepthbuf_fragment>
        vec2 enu = vec2(vWorld.x, -vWorld.z);
        vec3 albedo = ggTerrainAlbedo(enu);
        vec3 n = normalize(vNormal);
        float sun = max(dot(n, uSunDir), 0.0);
        float sky = 0.5 + 0.5 * n.y;
        vec3 col = albedo * (uSunColor * sun + uSkyColor * sky * vTer.z);
        float d = length(vWorld - cameraPosition);
        float f = 1.0 - exp(-d / uHazeDist);
        col = mix(col, uHazeColor, f * 0.7);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
