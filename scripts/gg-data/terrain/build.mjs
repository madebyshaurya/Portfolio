// Bakes the terrain assets in public/gg/terrain/ from the raw data in cache/
// (run fetch.mjs first). Deterministic: same cache, same bytes out.
//
// Outputs
// - heights-{desktop,phone}.png: 16-bit grey PNG, a view-optimised height grid
//   in polar coordinates around the fixed eye (columns = compass bearing,
//   rows = log-spaced ground distance), so the sample density follows screen
//   resolution: ~1 m on the hillside below the overlook, ~100 m on the East
//   Bay ridge. Value v -> height (m above NAVD88 ~ MSL) = v * scale + offset.
//   Water cells hold exactly `waterZ` (under the water plane).
// - img-lN-{desktop,phone}.webp: NAIP orthoimagery per level, de-hazed,
//   white-balanced, with the baked terrain shading partly divided out and the
//   deepest shadows lifted, so a renderer can relight it. Water and ground the
//   eye can never see are filled flat or blurred (they cost almost nothing).
// - mask-lN.png: land/water as a signed distance to the shoreline, 8-bit:
//   128 = shore, (v - 128) * metresPerUnit = metres inland (+) / offshore (-).
// - terrain.json: the manifest (grid params, level boxes in ENU, files).
import fs from "node:fs";
import zlib from "node:zlib";
import sharp from "sharp";
import proj4 from "proj4";
import { fromFile } from "geotiff";
import { CACHE, OUT, CAM, LEVELS, levelSize, enuToLonLat, curvatureDrop, BEARING_MIN, BEARING_MAX, R_MIN, R_MAX } from "./config.mjs";

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
fs.mkdirSync(OUT, { recursive: true });
const SCRATCH = process.env.GG_PREVIEW || null; // optional folder for preview images

const D2R = Math.PI / 180;
const UTM = "+proj=utm +zone=10 +datum=NAD83 +units=m +no_defs";

// ---------------------------------------------------------------- DEM sources

/** read the part of a UTM 1 m tile under an ENU box */
async function loadUtmTile(file, box) {
  const img = await (await fromFile(CACHE + file)).getImage();
  const [ox, oy] = img.getOrigin();
  const W = img.getWidth(), H = img.getHeight();
  const corners = [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]].map(([x, y]) => {
    const ll = enuToLonLat(x, y);
    return proj4("EPSG:4326", UTM, [ll.lon, ll.lat]);
  });
  const Es = corners.map((c) => c[0]), Ns = corners.map((c) => c[1]);
  const c0 = Math.max(0, Math.floor(Math.min(...Es) - ox - 20)), c1 = Math.min(W, Math.ceil(Math.max(...Es) - ox + 20));
  const r0 = Math.max(0, Math.floor(oy - Math.max(...Ns) - 20)), r1 = Math.min(H, Math.ceil(oy - Math.min(...Ns) + 20));
  const ras = await img.readRasters({ window: [c0, r0, c1, r1], interleave: true });
  return { data: Float32Array.from(ras), w: c1 - c0, h: r1 - r0, E0: ox + c0 + 0.5, N0: oy - r0 - 0.5 };
}

/** bilinear in a UTM tile at pixel-centre coordinates; NaN when any tap is void */
function sampleUtm(t, E, N) {
  const fx = E - t.E0, fy = t.N0 - N;
  const x = Math.floor(fx), y = Math.floor(fy);
  if (x < 0 || y < 0 || x + 1 >= t.w || y + 1 >= t.h) return NaN;
  const i = y * t.w + x, d = t.data;
  const a = d[i], b = d[i + 1], c = d[i + t.w], e = d[i + t.w + 1];
  if (!(a > -500 && b > -500 && c > -500 && e > -500) || a > 5000 || b > 5000 || c > 5000 || e > 5000) return NaN;
  const u = fx - x, v = fy - y;
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + e * u) * v;
}

function load10(tile) {
  const meta = JSON.parse(fs.readFileSync(CACHE + `dem10m_${tile}.json`, "utf8"));
  const buf = fs.readFileSync(CACHE + `dem10m_${tile}.f32`);
  return { ...meta, data: new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4) };
}
const ten = [load10("n38w123"), load10("n38w122")];
function sample10(lon, lat) {
  const t = lon < -122 ? ten[0] : ten[1];
  const fx = (lon - t.west) / t.dlon - 0.5, fy = (lat - t.north) / t.dlat - 0.5;
  const x = Math.max(0, Math.min(t.w - 2, Math.floor(fx))), y = Math.max(0, Math.min(t.h - 2, Math.floor(fy)));
  const u = Math.min(1, Math.max(0, fx - x)), v = Math.min(1, Math.max(0, fy - y));
  const d = t.data, i = y * t.w + x;
  const g = (k) => (d[k] > -500 ? d[k] : 0);
  return (g(i) * (1 - u) + g(i + 1) * u) * (1 - v) + (g(i + t.w) * (1 - u) + g(i + t.w + 1) * u) * v;
}

// ---------------------------------------------------------------- ENU grids
// G0: 1 m over the l1 box (the Gate, the near hillsides), from the 1 m tiles
// (SF 2024 first, Marin 2018 next, 10 m where neither covers). G1: 10 m over
// the l3 box. Both keep the DEM's own height (NAVD88, which is within ~1 m of
// MSL here; the water surfaces are hydro-flattened at 0 to -1.1 m).

function makeGrid(box, res) {
  const w = Math.round((box[2] - box[0]) / res), h = Math.round((box[3] - box[1]) / res);
  return { box, res, w, h, data: new Float32Array(w * h) };
}

const B0 = LEVELS[1].box;
const G0 = makeGrid(B0, 1);
const SRC0 = new Uint8Array(G0.w * G0.h);
{
  const sf = await loadUtmTile("dem1m_x54y419.tif", B0);
  const marin = await loadUtmTile("dem1m_x54y419_marin.tif", B0);
  log("1 m tiles read", sf.w, sf.h, marin.w, marin.h);
  // UTM of every grid node by bilinear interpolation of an exact 64 m lattice
  const S = 64, lw = Math.ceil(G0.w / S) + 2, lh = Math.ceil(G0.h / S) + 2;
  const LE = new Float64Array(lw * lh), LN = new Float64Array(lw * lh);
  for (let j = 0; j < lh; j++)
    for (let i = 0; i < lw; i++) {
      const ll = enuToLonLat(B0[0] + i * S, B0[3] - j * S);
      const [E, N] = proj4("EPSG:4326", UTM, [ll.lon, ll.lat]);
      LE[j * lw + i] = E;
      LN[j * lw + i] = N;
    }
  for (let r = 0; r < G0.h; r++) {
    const y = B0[3] - (r + 0.5) * G0.res;
    const fj = (r + 0.5) / S, j = Math.floor(fj), v = fj - j;
    for (let c = 0; c < G0.w; c++) {
      const x = B0[0] + (c + 0.5) * G0.res;
      const fi = (c + 0.5) / S, i = Math.floor(fi), u = fi - i;
      const k = j * lw + i;
      const E = (LE[k] * (1 - u) + LE[k + 1] * u) * (1 - v) + (LE[k + lw] * (1 - u) + LE[k + lw + 1] * u) * v;
      const N = (LN[k] * (1 - u) + LN[k + 1] * u) * (1 - v) + (LN[k + lw] * (1 - u) + LN[k + lw + 1] * u) * v;
      let z = sampleUtm(sf, E, N), s = 1;
      if (Number.isNaN(z)) { z = sampleUtm(marin, E, N); s = 2; }
      if (Number.isNaN(z)) { const ll = enuToLonLat(x, y); z = sample10(ll.lon, ll.lat); s = 3; }
      G0.data[r * G0.w + c] = z;
      SRC0[r * G0.w + c] = s;
    }
  }
  // feather the seams where a 1 m source ends: blend toward the 10 m DEM over
  // ~24 m so there is no cliff at the edge of a survey
  const far = new Uint8Array(G0.w * G0.h);
  for (let i = 0; i < far.length; i++) far[i] = SRC0[i] === 3 ? 1 : 0;
  const dist = edt(far, G0.w, G0.h); // distance (px) to the nearest 10 m-only cell
  for (let r = 0; r < G0.h; r++)
    for (let c = 0; c < G0.w; c++) {
      const i = r * G0.w + c;
      if (SRC0[i] === 3) continue;
      const d = dist[i];
      if (d >= 24) continue;
      const ll = enuToLonLat(B0[0] + (c + 0.5), B0[3] - (r + 0.5));
      const t = d / 24;
      G0.data[i] = G0.data[i] * t + sample10(ll.lon, ll.lat) * (1 - t);
    }
  const n = [0, 0, 0, 0];
  for (const s of SRC0) n[s]++;
  log("G0 built", G0.w, G0.h, "sf", n[1], "marin", n[2], "10m", n[3]);
}

const B1 = LEVELS[LEVELS.length - 1].box;
const G1 = makeGrid(B1, 10);
for (let r = 0; r < G1.h; r++) {
  const y = B1[3] - (r + 0.5) * 10;
  for (let c = 0; c < G1.w; c++) {
    const x = B1[0] + (c + 0.5) * 10;
    let z;
    // inside G0: the 10x10 block mean of the 1 m grid, so the two agree
    const c0 = Math.floor((x - 5 - B0[0]) / 1), r0 = Math.floor((B0[3] - (y + 5)) / 1);
    if (c0 >= 0 && r0 >= 0 && c0 + 10 <= G0.w && r0 + 10 <= G0.h) {
      let s = 0;
      for (let j = 0; j < 10; j++) for (let i = 0; i < 10; i++) s += G0.data[(r0 + j) * G0.w + c0 + i];
      z = s / 100;
    } else {
      const ll = enuToLonLat(x, y);
      z = sample10(ll.lon, ll.lat);
    }
    G1.data[r * G1.w + c] = z;
  }
}
log("G1 built", G1.w, G1.h);

/** 2x box-filter mip chain */
function mips(G, levels) {
  const out = [G];
  for (let l = 1; l < levels; l++) {
    const p = out[l - 1];
    const w = Math.floor(p.w / 2), h = Math.floor(p.h / 2);
    const d = new Float32Array(w * h);
    for (let r = 0; r < h; r++)
      for (let c = 0; c < w; c++) {
        const i = 2 * r * p.w + 2 * c;
        d[r * w + c] = (p.data[i] + p.data[i + 1] + p.data[i + p.w] + p.data[i + p.w + 1]) / 4;
      }
    out.push({ box: p.box, res: p.res * 2, w, h, data: d });
  }
  return out;
}
const M0 = mips(G0, 4); // 1, 2, 4, 8 m
const M1 = mips(G1, 6); // 10 .. 320 m

function bilin(G, x, y) {
  const fx = (x - G.box[0]) / G.res - 0.5, fy = (G.box[3] - y) / G.res - 0.5;
  const c = Math.max(0, Math.min(G.w - 2, Math.floor(fx))), r = Math.max(0, Math.min(G.h - 2, Math.floor(fy)));
  const u = Math.min(1, Math.max(0, fx - c)), v = Math.min(1, Math.max(0, fy - r));
  const d = G.data, i = r * G.w + c;
  return (d[i] * (1 - u) + d[i + 1] * u) * (1 - v) + (d[i + G.w] * (1 - u) + d[i + G.w + 1] * u) * v;
}
const inside = (box, x, y, m) => x > box[0] + m && x < box[2] - m && y > box[1] + m && y < box[3] - m;

/** prefiltered DEM height at (x, y) for a footprint of `fp` metres */
function dem(x, y, fp) {
  if (fp < 12 && inside(B0, x, y, 20)) {
    const l = Math.max(0, Math.min(3, Math.floor(Math.log2(Math.max(1, fp / 1.3)))));
    return bilin(M0[l], x, y);
  }
  const l = Math.max(0, Math.min(5, Math.floor(Math.log2(Math.max(1, fp / 13)))));
  return bilin(M1[l], x, y);
}

// ---------------------------------------------------------------- distance transform

/** Euclidean distance (px) from every cell to the nearest cell with mask = 1 (Felzenszwalb) */
function edt(mask, w, h) {
  const INF = 1e20;
  const f = new Float64Array(Math.max(w, h)), d = new Float64Array(Math.max(w, h));
  const v = new Int32Array(Math.max(w, h)), z = new Float64Array(Math.max(w, h) + 1);
  const g = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = mask[i] ? 0 : INF;
  const pass = (n) => {
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
  };
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = g[y * w + x]; pass(h); for (let y = 0; y < h; y++) g[y * w + x] = d[y]; }
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = g[y * w + x]; pass(w); for (let x = 0; x < w; x++) g[y * w + x] = d[x]; }
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = Math.sqrt(g[i]);
  return out;
}

// ---------------------------------------------------------------- the polar height grid

const WATER_Z = -2;
const smoothstepF = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const H_SCALE = 0.02, H_OFFSET = -50; // 2 cm steps, -50 .. 1260 m
const isWater = (z) => z < 0.25;

/** row radii: log-spaced, finer (k1) out to rSplit, coarser (k2) beyond. Mirrored exactly in terrain.ts */
function radii(p) {
  const out = [];
  let r = p.r0;
  while (r < p.rMax) {
    out.push(r);
    r *= Math.exp(r < p.rSplit ? p.k1 : p.k2);
  }
  out.push(p.rMax);
  return out;
}

const VARIANTS = {
  desktop: { dTheta: 0.15, r0: R_MIN, rSplit: 2500, k1: 0.0035, k2: 0.01, rMax: R_MAX },
  phone: { dTheta: 0.3, r0: R_MIN, rSplit: 2500, k1: 0.007, k2: 0.02, rMax: R_MAX },
};

/**
 * The overlook's brow. The eye (geo.ts) stands at the mean of the photographers'
 * geotags, ~12 m behind the edge, where the DEM holds a gentle knoll that hid
 * the tower base and Lime Point behind a level edge 17 deg below the eye. The
 * photographers stand at the railing: cut the knoll back under a cone whose
 * depression angle falls from ~25 deg on the left (the Lime Point ridge side)
 * to ~33 deg on the right, with a ragged edge, and let it relax into the real
 * slope by ~30 m. Only the first ~30 m in front of the eye change.
 */
function carveBrow(H, nT, R, p) {
  const eyeZ = CAM[2];
  for (let j = 0; j < nT; j++) {
    const b = BEARING_MIN + j * p.dTheta;
    const dep = 25 + 8.5 * smoothstepF(120, 165, b) + 1.3 * Math.sin(b * 0.9) + 0.8 * Math.sin(b * 2.3 + 1) + 0.2 * Math.sin(b * 5.1 + 2);
    const t = Math.tan(dep * D2R);
    for (let i = 0; i < R.length; i++) {
      const r = R[i];
      if (r > 48) break;
      const k = i * nT + j;
      if (H[k] === WATER_Z) continue;
      const cap = eyeZ - r * t + Math.max(0, r - 20) ** 2 * 0.14;
      if (H[k] > cap) H[k] = Math.max(0.3, cap);
    }
  }
}

/**
 * Water cells within two cells of land become a low apron (APRON_Z) so the
 * mesh reaches past the shoreline; the material discards what the shore
 * distance field calls water, so the visible coastline follows the smooth
 * field instead of the grid's stair-steps where the mesh crossed the water.
 */
const APRON_Z = 0.4;
function addApron(H, nT, nR) {
  const src = Float32Array.from(H);
  for (let i = 0; i < nR; i++)
    for (let j = 0; j < nT; j++) {
      const k = i * nT + j;
      if (src[k] !== WATER_Z) continue;
      let near = false;
      for (let di = -2; di <= 2 && !near; di++)
        for (let dj = -2; dj <= 2 && !near; dj++) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= nR || jj >= nT) continue;
          if (src[ii * nT + jj] !== WATER_Z) near = true;
        }
      if (near) H[k] = APRON_Z;
    }
}

/** visibility from the eye and from its mirror image under the water plane, dilated */
function viewshed(H, nT, nR, R, dil) {
  const vis = new Uint8Array(nT * nR);
  for (const eyeZ of [CAM[2], -CAM[2]]) {
    for (let j = 0; j < nT; j++) {
      let maxA = -Infinity;
      for (let i = 0; i < nR; i++) {
        const z = Math.max(0, H[i * nT + j]) - curvatureDrop(R[i]);
        const a = (z - eyeZ) / R[i];
        if (a >= maxA - 2e-4) vis[i * nT + j] = 1;
        if (a > maxA) maxA = a;
      }
    }
  }
  // dilate (square) by `dil` cells
  const tmp = new Uint8Array(vis.length), out = new Uint8Array(vis.length);
  for (let i = 0; i < nR; i++)
    for (let j = 0; j < nT; j++) {
      let m = 0;
      for (let d = -dil; d <= dil && !m; d++) { const jj = j + d; if (jj >= 0 && jj < nT && vis[i * nT + jj]) m = 1; }
      tmp[i * nT + j] = m;
    }
  for (let i = 0; i < nR; i++)
    for (let j = 0; j < nT; j++) {
      let m = 0;
      for (let d = -dil; d <= dil && !m; d++) { const ii = i + d; if (ii >= 0 && ii < nR && tmp[ii * nT + j]) m = 1; }
      out[i * nT + j] = m;
    }
  return out;
}

/** 16-bit greyscale PNG with the best filter per row */
function png16(u16, w, h) {
  const stride = w * 2;
  const raw = Buffer.alloc((stride + 1) * h);
  const cur = Buffer.alloc(stride), prev = Buffer.alloc(stride), cand = Buffer.alloc(stride);
  let best = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    prev.set(y ? cur : Buffer.alloc(stride));
    for (let x = 0; x < w; x++) { const v = u16[y * w + x]; cur[2 * x] = v >> 8; cur[2 * x + 1] = v & 255; }
    if (y === 0) prev.fill(0);
    let bestSum = Infinity, bestF = 0;
    for (let f = 0; f < 5; f++) {
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 2 ? cur[i - 2] : 0, b = prev[i], c = i >= 2 ? prev[i - 2] : 0;
        let p;
        if (f === 0) p = 0;
        else if (f === 1) p = a;
        else if (f === 2) p = b;
        else if (f === 3) p = (a + b) >> 1;
        else { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        const o = (cur[i] - p) & 255;
        cand[i] = o;
        sum += o < 128 ? o : 256 - o;
      }
      if (sum < bestSum) { bestSum = sum; bestF = f; best = Buffer.from(cand); }
    }
    raw[y * (stride + 1)] = bestF;
    best.copy(raw, y * (stride + 1) + 1);
    // keep `cur` for the next row's `prev`
  }
  const crc = (buf) => {
    let c = ~0;
    for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
    return ~c >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, cr]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 16; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9, memLevel: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const manifest = {
  version: 2,
  generated: "scripts/gg-data/terrain/build.mjs",
  frame: "geo.ts ENU metres (x east, y north, z up), origin 37.8197 N 122.4786 W",
  eye: CAM,
  heights: {},
  levels: [],
  sources: [
    "USGS 3DEP 1 m DEM, CA_SanFrancisco_B23 (2024) and CA_NoCAL_Wildfires_B5b_2018, tile x54y419",
    "USGS 3DEP 1/3 arc-second DEM, n38w123 and n38w122",
    "USGS NAIP Plus orthoimagery (imagery.nationalmap.gov USGSNAIPPlus)",
  ],
  licence: "US federal data, public domain",
};

// ---------------------------------------------------------------- forest canopy
// The DEM is bare earth, so the Presidio's eucalyptus, cypress and pine (and
// Lincoln Park's) left no trace in the far ridgelines. Find the dark,
// textured canopy in NAIP (NDVI high, dark, rough at the crown scale; lawns
// and scrub are smooth or bright) and
// - give it 22-34 m of height with ~12 m crowns in the polar grid beyond
//   ~1.1 km, so the ridges get a tree line (kept off the bridge's south
//   approach, whose pylons stand on this ground)
// - darken and cool its albedo in the imagery (processLevel)

/**
 * NAIP for a level, on the level's ENU grid (w x h). fetch.mjs exports it with
 * pixels square in degrees over exactly the box (the server will not make
 * metre-square ones: asked to, it silently widened the latitude range by 26 %,
 * which had the imagery up to 10 % of a level's height off the DEM, e.g. the
 * Baker Beach surf painted on the Sea Cliff bluffs). Resample the rows to h.
 */
async function readNaip(L) {
  const { w, h } = levelSize(L);
  const rd = (f, ch) => {
    let img = sharp(CACHE + f);
    img = ch === 4 ? img.ensureAlpha() : img.greyscale();
    // nearest for the alpha so the no-data edge stays hard; the colour gets a proper filter
    return img.resize(w, h, { fit: "fill", kernel: "lanczos3" }).raw().toBuffer();
  };
  const rgba = await rd(`naip_${L.name}_rgb_sq.png`, 4);
  const nir = await rd(`naip_${L.name}_nir_sq.png`, 1);
  // greyscale() can leave 1 channel; ensure the NIR buffer is one byte per pixel
  if (nir.length !== w * h) throw new Error(`NAIP ${L.name}: nir ${nir.length} != ${w * h}`);
  return { rgba, nir };
}

/** forest fraction 0..1 per pixel of a NAIP level */
function forestOf(rgba, nir, w, h, gsd) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const Y = new Float32Array(w * h), Y2 = new Float32Array(w * h), V = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const R = rgba[i * 4], G = rgba[i * 4 + 1], B = rgba[i * 4 + 2], N = nir[i];
    V[i] = rgba[i * 4 + 3] > 0 ? (N - R) / (N + R + 1) : -1;
    Y[i] = 0.2126 * lin(R) + 0.7152 * lin(G) + 0.0722 * lin(B);
    Y2[i] = Y[i] * Y[i];
  }
  const rad = Math.max(1, Math.round(10 / gsd));
  const mY = boxBlur(Y, w, h, rad), mY2 = boxBlur(Y2, w, h, rad), mV = boxBlur(V, w, h, rad);
  const f = new Float32Array(w * h);
  // crown texture only resolves below ~6 m per pixel
  const useCv = gsd <= 6;
  for (let i = 0; i < w * h; i++) {
    const cv = Math.sqrt(Math.max(0, mY2[i] - mY[i] * mY[i])) / Math.max(1e-4, mY[i]);
    f[i] = smoothstepF(0.15, 0.27, mV[i]) * smoothstepF(0.15, 0.1, mY[i]) * (useCv ? smoothstepF(0.12, 0.24, cv) : 0.8);
  }
  return boxBlur(f, w, h, Math.max(1, Math.round(5 / gsd)));
}

/** canopy height grid (m) over the l2 box at 5 m, with box-filtered mips for footprint sampling */
const CANOPY = await (async () => {
  const L = LEVELS[2];
  const { w, h } = levelSize(L);
  const { rgba, nir } = await readNaip(L);
  const f = forestOf(rgba, nir, w, h, L.gsd);
  // crowns: a cellular bump field, one crown per ~12 m cell, jittered, varying height
  const hash = (a, b) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };
  const CELL = 12;
  const g = { box: L.box, res: L.gsd, w, h, data: new Float32Array(w * h) };
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      const k = smoothstepF(0.3, 0.75, f[i]);
      if (k <= 0) continue;
      const x = L.box[0] + (c + 0.5) * L.gsd, y = L.box[3] - (r + 0.5) * L.gsd;
      const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
      let best = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const ix = cx + dx, iy = cy + dy;
          const px = (ix + 0.2 + 0.6 * hash(ix, iy)) * CELL, py = (iy + 0.2 + 0.6 * hash(iy + 7.1, ix - 3.3)) * CELL;
          const rr = (0.55 + 0.35 * hash(ix * 1.7, iy * 2.3)) * CELL;
          const d = Math.hypot(x - px, y - py) / rr;
          if (d < 1) best = Math.max(best, Math.sqrt(1 - d * d) * (0.8 + 0.2 * hash(ix + 2.2, iy + 9.4)));
        }
      g.data[i] = k * (22 + 12 * best);
    }
  log("canopy grid", w, h);
  return mips(g, 5); // 5 .. 80 m
})();

/** canopy height (m) at ENU (x, y) for a footprint fp; 0 outside the l2 box and on the bridge's south approach */
function canopyAt(x, y, fp) {
  const b = LEVELS[2].box;
  if (!inside(b, x, y, 10)) return 0;
  // the bridge axis (geo.ts BRIDGE_AXIS): keep 90 m either side clear south of the south tower
  const across = Math.abs((x - 3.3) * 0.9957 + (y - 6.4) * 0.0925);
  if (y < -500 && y > -2600 && across < 90) return 0;
  const l = Math.max(0, Math.min(4, Math.floor(Math.log2(Math.max(1, fp / 6)))));
  return bilin(CANOPY[l], x, y);
}

let visDesktop = null, gridDesktop = null;
for (const [name, p] of Object.entries(VARIANTS)) {
  const R = radii(p);
  const nR = R.length;
  const nT = Math.round((BEARING_MAX - BEARING_MIN) / p.dTheta) + 1;
  const H = new Float32Array(nT * nR);
  const dth = p.dTheta * D2R;
  for (let i = 0; i < nR; i++) {
    const r = R[i];
    const dr = i + 1 < nR ? R[i + 1] - r : r - R[i - 1];
    const fp = Math.max(r * dth, dr);
    for (let j = 0; j < nT; j++) {
      const b = (BEARING_MIN + j * p.dTheta) * D2R;
      const x = CAM[0] + r * Math.sin(b), y = CAM[1] + r * Math.cos(b);
      // water decided at the finest footprint, so the shoreline does not swell with distance
      const zf = dem(x, y, Math.min(fp, 2));
      const can = r > 1100 && !isWater(zf) ? canopyAt(x, y, fp) * smoothstepF(1100, 1700, r) : 0;
      H[i * nT + j] = isWater(zf) ? WATER_Z : Math.max(0.3, dem(x, y, fp) + can);
    }
  }
  // right under the lens the rows are centimetres apart across: the DEM's 1 m bumps and its 2 cm
  // steps turned the brow's silhouette into a row of thin spikes on the phone. Smooth the first
  // ~50 m along the bearing over ~1.2 m of arc
  for (let i = 0; i < nR && R[i] < 50; i++) {
    const k = Math.max(1, Math.min(60, Math.round(0.6 / (R[i] * dth))));
    const row = H.slice(i * nT, (i + 1) * nT);
    for (let j = 0; j < nT; j++) {
      if (row[j] === WATER_Z) continue;
      let s = 0, m = 0;
      for (let d = -k; d <= k; d++) {
        const jj = j + d;
        if (jj < 0 || jj >= nT || row[jj] === WATER_Z) continue;
        s += row[jj];
        m++;
      }
      H[i * nT + j] = s / m;
    }
  }
  carveBrow(H, nT, R, p);
  addApron(H, nT, nR);
  const vis = viewshed(H, nT, nR, R, 3);
  if (name === "desktop") { visDesktop = vis; gridDesktop = { nT, nR, R, p }; }
  // quantise: fine where seen, coarser where hidden (within 0.5 m beyond 1 km, finer near the eye
  // so the brow below the overlook does not terrace)
  const u16 = new Uint16Array(nT * nR);
  let seen = 0;
  for (let i = 0; i < nR; i++)
    for (let j = 0; j < nT; j++) {
      const k = i * nT + j;
      let z = H[k];
      if (z !== WATER_Z) {
        const q = vis[k] ? (R[i] < 150 ? 0.02 : R[i] < 1000 ? 0.06 : R[i] < 5000 ? 0.2 : 0.5) : Math.min(1, Math.max(0.06, R[i] * 0.001));
        z = Math.round(z / q) * q;
        seen += vis[k];
      }
      u16[k] = Math.max(0, Math.min(65535, Math.round((z - H_OFFSET) / H_SCALE)));
    }
  const file = `heights-${name}.png`;
  const buf = png16(u16, nT, nR);
  fs.writeFileSync(OUT + file, buf);
  manifest.heights[name] = {
    file,
    bytes: buf.length,
    nTheta: nT,
    nR,
    bearingMin: BEARING_MIN,
    bearingMax: BEARING_MAX,
    dTheta: p.dTheta,
    r0: p.r0,
    rSplit: p.rSplit,
    k1: p.k1,
    k2: p.k2,
    rMax: p.rMax,
    scale: H_SCALE,
    offset: H_OFFSET,
    waterZ: WATER_Z,
  };
  log(`heights ${name}: ${nT}x${nR}, ${(buf.length / 1024).toFixed(0)} KB, seen land ${((seen / (nT * nR)) * 100).toFixed(1)}%`);
}

/** is ENU (x, y) seen from the eye (desktop grid, dilated)? */
function seenAt(x, y) {
  const { nT, R, p } = gridDesktop;
  const dx = x - CAM[0], dy = y - CAM[1];
  const r = Math.hypot(dx, dy);
  if (r < R[0]) return true;
  if (r >= R[R.length - 1]) return false;
  let b = (Math.atan2(dx, dy) / D2R + 360) % 360;
  if (b < BEARING_MIN || b > BEARING_MAX) return false;
  const j = Math.round((b - BEARING_MIN) / p.dTheta);
  let lo = 0, hi = R.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (R[m] <= r) lo = m; else hi = m; }
  return visDesktop[lo * nT + j] === 1 || visDesktop[hi * nT + j] === 1;
}

// ---------------------------------------------------------------- imagery

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const toLin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const toSrgb = (l) => { l = Math.max(0, Math.min(1, l)); return 255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055); };
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) LIN[i] = toLin(i);

/** separable box blur, radius rad, in place on a float channel */
function boxBlur(src, w, h, rad) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    const row = y * w;
    for (let x = -rad; x <= rad; x++) s += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = s / (2 * rad + 1);
      s += src[row + Math.min(w - 1, x + rad + 1)] - src[row + Math.max(0, x - rad)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -rad; y <= rad; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / (2 * rad + 1);
      s += tmp[Math.min(h - 1, y + rad + 1) * w + x] - tmp[Math.max(0, y - rad) * w + x];
    }
  }
  return out;
}

// The NAIP sun: fit the image brightness of the l1 hillsides against DEM shading.
// Global colour parameters (haze floor, white balance) come from l2, which holds
// most of the land in view, and are applied to every level so they match.
let SUN = null;
let GLOBAL = null;

async function readLevel(L) {
  const { w, h } = levelSize(L);
  const { rgba, nir } = await readNaip(L);
  const z = new Float32Array(w * h);
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const x = L.box[0] + (c + 0.5) * L.gsd, y = L.box[3] - (r + 0.5) * L.gsd;
      z[r * w + c] = dem(x, y, L.gsd);
    }
  return { w, h, rgba, nir, z };
}

function normalsOf(z, w, h, gsd, smoothPx) {
  const zs = smoothPx > 0 ? boxBlur(z, w, h, smoothPx) : z;
  const nx = new Float32Array(w * h), ny = new Float32Array(w * h), nz = new Float32Array(w * h);
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      const zx = (zs[r * w + Math.min(w - 1, c + 1)] - zs[r * w + Math.max(0, c - 1)]) / (2 * gsd);
      const zy = (zs[Math.max(0, r - 1) * w + c] - zs[Math.min(h - 1, r + 1) * w + c]) / (2 * gsd); // north is up
      const l = Math.hypot(zx, zy, 1);
      nx[i] = -zx / l; ny[i] = -zy / l; nz[i] = 1 / l;
    }
  return { nx, ny, nz };
}

function fitSun(lv, n) {
  let best = null;
  for (let el = 30; el <= 75; el += 5)
    for (let az = 60; az <= 300; az += 10) {
      const s = [Math.sin(az * D2R) * Math.cos(el * D2R), Math.cos(az * D2R) * Math.cos(el * D2R), Math.sin(el * D2R)];
      let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, m = 0;
      for (let i = 0; i < lv.z.length; i += 7) {
        if (lv.z[i] < 5 || lv.rgba[i * 4 + 3] === 0) continue;
        const L = lv.rgba[i * 4] + lv.rgba[i * 4 + 1] + lv.rgba[i * 4 + 2];
        const d = Math.max(0, n.nx[i] * s[0] + n.ny[i] * s[1] + n.nz[i] * s[2]);
        sx += d; sy += L; sxx += d * d; syy += L * L; sxy += d * L; m++;
      }
      const cov = sxy / m - (sx / m) * (sy / m);
      const corr = cov / Math.sqrt((sxx / m - (sx / m) ** 2) * (syy / m - (sy / m) ** 2));
      if (!best || corr > best.corr) best = { az, el, corr, s };
    }
  return best;
}

async function processLevel(L, idx) {
  const lv = await readLevel(L);
  const { w, h, rgba, nir, z } = lv;
  log(`level ${L.name} read ${w}x${h}`);
  // water: hydro-flattened DEM at or below ~0, or no imagery (open ocean)
  let water = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) water[i] = isWater(z[i]) || rgba[i * 4 + 3] === 0 ? 1 : 0;
  // majority filter 5x5 to drop specks (boats, pier pilings, DEM noise)
  {
    const f = new Float32Array(w * h);
    for (let i = 0; i < f.length; i++) f[i] = water[i];
    const m = boxBlur(f, w, h, 2);
    for (let i = 0; i < f.length; i++) water[i] = m[i] > 0.5 ? 1 : 0;
  }
  const land = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) land[i] = 1 - water[i];
  const dToWater = edt(water, w, h), dToLand = edt(land, w, h);
  // the signed distance is smooth, so it is stored at 1/2..1/4 of the imagery
  // resolution; bilinear filtering of a distance field keeps the shoreline sharp
  // encoded as 128 + sign(d) * 127 * sqrt(|d| / maxMetres): centimetres near the
  // shore (foam, the coastline cut), metres far from it
  const ms = L.maskScale, mw = Math.floor(w / ms), mh = Math.floor(h / ms), unit = L.gsd * ms;
  const DMAX = L.maskMax;
  const mask = Buffer.alloc(mw * mh);
  // the signed distance of a pixel mask has the pixels' stair-steps in its zero line (half a pixel,
  // a couple of screen pixels at Baker Beach): smooth it over ~2 pixels first (two box passes ~ a
  // Gaussian), which rounds the steps off and leaves the far field as it was
  let sd = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) sd[i] = water[i] ? -(dToLand[i] - 0.5) * L.gsd : (dToWater[i] - 0.5) * L.gsd;
  sd = boxBlur(boxBlur(sd, w, h, 1), w, h, 1);
  for (let r = 0; r < mh; r++)
    for (let c = 0; c < mw; c++) {
      let d = 0;
      for (let j = 0; j < ms; j++)
        for (let i2 = 0; i2 < ms; i2++) d += sd[(r * ms + j) * w + c * ms + i2];
      d /= ms * ms;
      mask[r * mw + c] = Math.max(1, Math.min(255, Math.round(128 + Math.sign(d) * 127 * Math.sqrt(Math.min(1, Math.abs(d) / DMAX)))));
    }
  const maskFile = `mask-${L.name}.png`;
  const maskBuf = await sharp(mask, { raw: { width: mw, height: mh, channels: 1 } }).png({ compressionLevel: 9, palette: false }).toBuffer();
  fs.writeFileSync(OUT + maskFile, maskBuf);

  // vegetation from NAIP's near infrared (NDVI): 0 bare, roofs, dry grass .. 1 canopy, irrigated lawn
  const veg = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const R8 = rgba[i * 4], N8 = nir[i];
    veg[i] = water[i] ? 0 : smoothstep(0.07, 0.22, (N8 - R8) / (N8 + R8 + 1));
  }
  // the near hillside (l0) is coastal scrub, never forest
  const forest = L.name === "l0" ? new Float32Array(w * h) : forestOf(rgba, nir, w, h, L.gsd);

  // colour: to linear
  const lr = new Float32Array(w * h), lg = new Float32Array(w * h), lb = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) { lr[i] = LIN[rgba[i * 4]]; lg[i] = LIN[rgba[i * 4 + 1]]; lb[i] = LIN[rgba[i * 4 + 2]]; }

  // baked terrain shading: divide part of it out (DEM normals smoothed to ~4 m)
  const n = normalsOf(z, w, h, L.gsd, Math.max(1, Math.round(4 / L.gsd)));
  if (!SUN) { SUN = fitSun(lv, n); log("NAIP sun fit", SUN.az, SUN.el, SUN.corr.toFixed(3)); }
  const s = SUN.s, AMB = 0.35, STRENGTH = 0.75;
  for (let i = 0; i < w * h; i++) {
    if (water[i]) continue;
    const rel = Math.max(0, n.nx[i] * s[0] + n.ny[i] * s[1] + n.nz[i] * s[2]) / s[2];
    const shade = AMB + (1 - AMB) * Math.min(1.6, rel);
    const f = Math.pow(1 / Math.max(0.3, shade), STRENGTH);
    lr[i] *= f; lg[i] *= f; lb[i] *= f;
  }
  // cast shadows (trees, buildings, cliffs): lift pixels well below their surroundings
  {
    const Y = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) Y[i] = 0.2126 * lr[i] + 0.7152 * lg[i] + 0.0722 * lb[i];
    const rad = Math.max(2, Math.round(6 / L.gsd));
    const mean = boxBlur(Y, w, h, rad);
    for (let i = 0; i < w * h; i++) {
      if (water[i]) continue;
      const ratio = Y[i] / Math.max(1e-4, mean[i]);
      const sh = smoothstep(0.75, 0.25, ratio);
      // (a forest canopy's own dark gaps are real: lift them much less)
      const f = 1 + (Math.min(4, mean[i] / Math.max(1e-4, Y[i])) - 1) * 0.45 * sh * (1 - 0.65 * veg[i]);
      lr[i] *= f; lg[i] *= f; lb[i] *= f;
    }
  }
  // global haze floor and white balance (from the first level that sets them: l2)
  if (!GLOBAL) {
    const pick = (arr) => {
      const v = [];
      for (let i = 0; i < w * h; i += 5) if (!water[i] && z[i] > 1) v.push(arr[i]);
      v.sort((a, b) => a - b);
      return { p01: v[Math.floor(v.length * 0.01)], p50: v[Math.floor(v.length * 0.5)] };
    };
    const R = pick(lr), G = pick(lg), B = pick(lb);
    const floor = [R.p01 * 0.85, G.p01 * 0.85, B.p01 * 0.85];
    const med = [R.p50 - floor[0], G.p50 - floor[1], B.p50 - floor[2]];
    // target: neutral-warm land, median linear albedo ~0.13 (coastal scrub, roofs, streets)
    const target = [0.135, 0.13, 0.115];
    GLOBAL = { floor, gain: [target[0] / med[0], target[1] / med[1], target[2] / med[2]] };
    log("colour", JSON.stringify(GLOBAL));
  }
  const { floor, gain } = GLOBAL;
  for (let i = 0; i < w * h; i++) {
    let r = Math.max(0, lr[i] - floor[0]) * gain[0], g = Math.max(0, lg[i] - floor[1]) * gain[1], b = Math.max(0, lb[i] - floor[2]) * gain[2];
    // NAIP greens are punchy from above; pull saturation down a little
    const Yl = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = Yl + (r - Yl) * 0.82; g = Yl + (g - Yl) * 0.82; b = Yl + (b - Yl) * 0.82;
    // the haze floor takes most of the green out of the vegetation: give it back
    // from NDVI, deep blue-green for the dark canopy (eucalyptus, cypress, pine),
    // a yellower green for scrub and lawn, at the same luminance
    const v = veg[i];
    if (v > 0) {
      const dark = smoothstep(0.09, 0.035, Yl);
      const cr = 0.74 - 0.2 * dark, cg = 1.12 + 0.03 * dark, cb = 0.5 + 0.2 * dark;
      const k = v * 0.92;
      r += (Yl * cr - r) * k; g += (Yl * cg - g) * k; b += (Yl * cb - b) * k;
      // canopy reads darker than its sunlit crowns average
      const d = 1 - 0.18 * v * dark;
      r *= d; g *= d; b *= d;
    }
    // forest (eucalyptus, cypress, pine): the dark blue-green band that anchors every photo of the
    // Presidio (ref/01 ~ 0.6x the haze-free NAIP average, cooler)
    const fo = forest[i];
    if (fo > 0) {
      const k = smoothstep(0.2, 0.7, fo);
      const Yf = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r += (Yf * 0.62 - r) * k * 0.7; g += (Yf * 1.12 - g) * k * 0.7; b += (Yf * 0.85 - b) * k * 0.7;
      const dk = 1 - 0.42 * k;
      r *= dk; g *= dk; b *= dk;
    }
    lr[i] = r; lg[i] = g; lb[i] = b;
  }
  // fills: water gets a dark wet-shore grey; ground the eye never sees gets a
  // heavy blur (cheap to encode, harmless if a shadow map or reflection peeks)
  const out = Buffer.alloc(w * h * 3);
  const blurR = Math.max(4, Math.round(40 / L.gsd));
  const br = boxBlur(lr, w, h, blurR), bg = boxBlur(lg, w, h, blurR), bb = boxBlur(lb, w, h, blurR);
  let kept = 0;
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      const x = L.box[0] + (c + 0.5) * L.gsd, y = L.box[3] - (r + 0.5) * L.gsd;
      let R, G, B;
      if (water[i] && dToLand[i] * L.gsd > 6) { R = 0.035; G = 0.042; B = 0.04; }
      else if (!seenAt(x, y)) { R = br[i]; G = bg[i]; B = bb[i]; }
      else { R = lr[i]; G = lg[i]; B = lb[i]; kept++; }
      out[i * 3] = Math.round(toSrgb(R)); out[i * 3 + 1] = Math.round(toSrgb(G)); out[i * 3 + 2] = Math.round(toSrgb(B));
    }
  const files = {};
  // l0 is the hillside right below the overlook, seen at 0.6 m: keep its detail
  const qs = L.name === "l0" ? [86, 82] : [74, 70];
  for (const [variant, scale, q] of [["desktop", 1, qs[0]], ["phone", 0.5, qs[1]]]) {
    const file = `img-${L.name}-${variant}.webp`;
    let img = sharp(out, { raw: { width: w, height: h, channels: 3 } });
    if (scale !== 1) img = img.resize(Math.round(w * scale), Math.round(h * scale), { kernel: "lanczos3" });
    const buf = await img.webp({ quality: q, effort: 6, smartSubsample: true }).toBuffer();
    fs.writeFileSync(OUT + file, buf);
    files[variant] = { file, w: Math.round(w * scale), h: Math.round(h * scale), bytes: buf.length };
  }
  if (SCRATCH) await sharp(out, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 85 }).toFile(`${SCRATCH}/img-${L.name}.jpg`);
  manifest.levels[idx] = {
    name: L.name,
    box: L.box,
    gsd: L.gsd,
    img: files,
    mask: { file: maskFile, w: mw, h: mh, bytes: maskBuf.length, metresPerUnit: unit, encoding: "sqrt", maxMetres: DMAX },
  };
  log(`level ${L.name}: kept ${((kept / (w * h)) * 100).toFixed(1)}%`, JSON.stringify(files), "mask", maskBuf.length);
}

// l2 first: it sets the global colour parameters; l1 is where the sun fit is best
SUN = null;
{
  // the hills of l3 (Marin, the Peninsula, the East Bay) carry the clearest shading
  const lv = await readLevel(LEVELS[3]);
  SUN = fitSun(lv, normalsOf(lv.z, lv.w, lv.h, LEVELS[3].gsd, 1));
  log("NAIP sun fit (l3)", SUN.az, SUN.el, SUN.corr.toFixed(3));
  if (SUN.corr < 0.25) {
    // NAIP is flown near local noon in late spring / summer
    const az = 165, el = 60;
    SUN = { az, el, corr: 0, s: [Math.sin(az * D2R) * Math.cos(el * D2R), Math.cos(az * D2R) * Math.cos(el * D2R), Math.sin(el * D2R)] };
    log("weak fit; using the typical NAIP sun", az, el);
  }
}
for (const idx of [2, 0, 1, 3]) await processLevel(LEVELS[idx], idx);

fs.writeFileSync(OUT + "terrain.json", JSON.stringify(manifest, null, 1));
const total = (v) => manifest.heights[v].bytes + manifest.levels.reduce((s, l) => s + l.img[v].bytes + l.mask.bytes, 0) + fs.statSync(OUT + "terrain.json").size;
log(`total desktop ${(total("desktop") / 1024).toFixed(0)} KB, phone ${(total("phone") / 1024).toFixed(0)} KB`);
