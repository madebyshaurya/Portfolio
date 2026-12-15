// Build the San Francisco buildings seen from the Battery Spencer overlook into
// compact binaries: public/gg/city/city-desktop.bin and city-phone.bin.
//
// Source: OpenStreetMap (BBBike "SanFrancisco" extract, GeoPackage, fetched by
// fetch-extract.sh into cache/; public Overpass was down/banned when built).
// Map data (c) OpenStreetMap contributors, ODbL.
// Ground: USGS 3DEP DEM (public domain), ~20 m cells, cache/dem-3dep-20m.tif.
// Heights: OSM height / building:levels; the tallest ~120 SF towers are checked
// against the Wikipedia list (tallest-sf.json) and corrected where OSM is off.
//
// Run: node build.mjs   (Node >= 23; imports geo.ts directly)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { fromArrayBuffer } from "geotiff";
import { openDb, parseGeom, parseTags } from "./gpkg.mjs";
import { lonLatToEnu, CAMERA_PRESETS, curvatureDrop, bearingOf, BRIDGE_AXIS } from "../../../src/components/goldengate/scene3d/geo.ts";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "../../../public/gg/city");
mkdirSync(OUT, { recursive: true });
const EYE = CAMERA_PRESETS.desktop.position; // both presets share the overlook

// ---------- DEM (uncompressed, tiled, sparse F32 GeoTIFF; read by hand) ----------
async function loadDem() {
  const buf = readFileSync(join(here, "cache/dem-3dep-20m.tif"));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const tif = await fromArrayBuffer(ab);
  const im = await tif.getImage();
  const fd = im.fileDirectory;
  const W = im.getWidth(), H = im.getHeight(), tw = im.getTileWidth(), th = im.getTileHeight();
  const [x0, y0, x1, y1] = im.getBoundingBox();
  const data = new Float32Array(W * H).fill(0);
  const tilesX = Math.ceil(W / tw);
  const offs = fd.TileOffsets, counts = fd.TileByteCounts;
  const dv = new DataView(ab);
  const le = buf[0] === 0x49;
  for (let t = 0; t < offs.length; t++) {
    if (!offs[t] || !counts[t]) continue;
    const tx = t % tilesX, ty = Math.floor(t / tilesX);
    for (let j = 0; j < th; j++) for (let i = 0; i < tw; i++) {
      const X = tx * tw + i, Y = ty * th + j;
      if (X >= W || Y >= H) continue;
      const v = dv.getFloat32(offs[t] + (j * tw + i) * 4, le);
      data[Y * W + X] = v > -100 && v < 2000 ? v : 0;
    }
  }
  const sample = (lon, lat) => {
    const fx = ((lon - x0) / (x1 - x0)) * W - 0.5, fy = ((y1 - lat) / (y1 - y0)) * H - 0.5;
    const ix = Math.max(0, Math.min(W - 2, Math.floor(fx))), iy = Math.max(0, Math.min(H - 2, Math.floor(fy)));
    const ax = Math.min(1, Math.max(0, fx - ix)), ay = Math.min(1, Math.max(0, fy - iy));
    const a = data[iy * W + ix], b = data[iy * W + ix + 1], c = data[(iy + 1) * W + ix], d = data[(iy + 1) * W + ix + 1];
    return Math.max(0, (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay);
  };
  // a 2x-downsampled copy for the dev-only lab page (served from cache/, never shipped)
  const lw = W >> 1, lh = H >> 1, lab = Buffer.alloc(8 + 32 + lw * lh * 4);
  lab.writeUInt32LE(lw, 0); lab.writeUInt32LE(lh, 4);
  [x0, y0, x1, y1].forEach((v, i) => lab.writeDoubleLE(v, 8 + i * 8));
  for (let j = 0; j < lh; j++) for (let i = 0; i < lw; i++) lab.writeFloatLE(data[(j * 2) * W + i * 2], 40 + (j * lw + i) * 4);
  writeFileSync(join(here, "cache/dem-lab.bin"), lab);
  return { sample, bbox: [x0, y0, x1, y1] };
}

// ---------- tags ----------
function num(v) {
  if (v == null) return NaN;
  const s = String(v).trim().replace(",", ".");
  const ft = s.match(/^([\d.]+)\s*(ft|')/);
  if (ft) return +ft[1] * 0.3048;
  const m = s.match(/^-?[\d.]+/);
  return m ? +m[0] : NaN;
}
const DEFAULT_H = { house: 8, detached: 8, semidetached_house: 8, terrace: 9, garage: 3, garages: 3, shed: 2.5, roof: 4, carport: 3, hut: 3, residential: 11, apartments: 14, commercial: 12, retail: 7, industrial: 9, warehouse: 9, office: 18, church: 15, school: 10, hospital: 20, hotel: 20, yes: 9 };
function heights(tags, building) {
  let h = num(tags.height);
  const lv = num(tags["building:levels"]);
  if (!(h > 0)) h = lv > 0 ? lv * 3.2 + 1 : DEFAULT_H[building] ?? 9;
  let minH = num(tags.min_height);
  if (!(minH > 0)) { const ml = num(tags["building:min_level"]); minH = ml > 0 ? ml * 3.2 : 0; }
  const levels = lv > 0 ? lv : Math.max(1, Math.round(h / 3.3));
  const shape = tags["roof:shape"] ?? "flat";
  let roof = 0;
  if (/pyramid/.test(shape)) roof = 2; else if (/dome|onion/.test(shape)) roof = 3; else if (/gabled|hipped|gambrel|mansard|saltbox|skillion|half-hipped|round/.test(shape)) roof = 1;
  let roofH = num(tags["roof:height"]);
  if (!(roofH > 0)) roofH = roof === 2 ? Math.min(h - minH, 6) : roof === 3 ? Math.min(h - minH, 8) : roof === 1 ? 2.5 : 0;
  if (roof === 1 && roofH > 6) { roof = 0; roofH = 0; } // skillion/gabled crowns on towers (Salesforce): flat at full height
  return { h, minH: Math.min(minH, h - 1), levels, roof, roofH: Math.min(roofH, h - minH) };
}
// colour hint palette index (city.ts CITY_PALETTE): 0..7 residential pale/pastels, 8..11 office/glass/concrete, 12..15 misc
const PALETTE = [
  [0xee, 0xec, 0xe6], [0xe9, 0xe2, 0xd2], [0xe2, 0xd6, 0xbd], [0xe8, 0xdf, 0xc4], [0xd8, 0xdc, 0xd8], [0xd6, 0xd9, 0xdc], [0xe6, 0xd5, 0xc8], [0xcf, 0xd6, 0xcc],
  [0xb9, 0xc0, 0xc4], [0x8c, 0x99, 0xa3], [0xc8, 0xc4, 0xba], [0x6f, 0x7a, 0x82], [0xb7, 0x8f, 0x76], [0x9e, 0x8e, 0x7c], [0xa9, 0xa9, 0xa4], [0xd9, 0xc7, 0xa4],
];
function hexColour(s) {
  if (!s) return null;
  const m = s.match(/^#?([0-9a-f]{6})$/i);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
  const named = { white: [240, 240, 236], grey: [170, 170, 168], gray: [170, 170, 168], beige: [226, 214, 189], brown: [140, 100, 80], red: [170, 80, 60], yellow: [232, 220, 170], tan: [210, 190, 150], black: [60, 60, 60], blue: [140, 160, 190], silver: [190, 195, 200] };
  return named[s.toLowerCase()] ?? null;
}
const hash = (x, y) => { let h = Math.imul((x * 73856093) ^ (y * 19349663), 2654435761) >>> 0; h ^= h >>> 15; return h; };
function colourIndex(tags, building, h, cx, cy) {
  const c = hexColour(tags["building:colour"]);
  if (c) { let bi = 0, bd = 1e9; PALETTE.forEach((p, i) => { const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2; if (d < bd) { bd = d; bi = i; } }); return bi; }
  const r = hash(Math.round(cx), Math.round(cy));
  const mat = tags["building:material"] ?? "";
  if (/glass/.test(mat)) return 9 + (r % 2) * 2;
  if (/brick/.test(mat)) return 12;
  if (h > 45 || building === "office" || building === "commercial") return [8, 9, 10, 10, 14, 11, 0, 2][r % 8];
  if (/industrial|warehouse/.test(building)) return [13, 14, 15, 10][r % 4];
  return [0, 0, 1, 1, 2, 3, 4, 5, 6, 7, 0, 1, 3, 15, 12, 5][r % 16];
}

// ---------- geometry helpers ----------
const area = (r) => { let a = 0; for (let i = 0, n = r.length; i < n; i++) { const p = r[i], q = r[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
function centroid(r) { let x = 0, y = 0; for (const p of r) { x += p[0]; y += p[1]; } return [x / r.length, y / r.length]; }
function dp(pts, eps) {
  if (pts.length < 3) return pts;
  let md = 0, mi = 0; const a = pts[0], b = pts[pts.length - 1];
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
  for (let i = 1; i < pts.length - 1; i++) { const d = Math.abs((b[0] - a[0]) * (a[1] - pts[i][1]) - (a[0] - pts[i][0]) * (b[1] - a[1])) / L; if (d > md) { md = d; mi = i; } }
  if (md <= eps) return [a, b];
  return [...dp(pts.slice(0, mi + 1), eps).slice(0, -1), ...dp(pts.slice(mi), eps)];
}
function simplifyRing(r, eps) {
  // r open ring (no repeated last point); split at the farthest pair so DP works on a closed ring
  if (r.length <= 4) return r;
  let far = 0, fd = 0; for (let i = 1; i < r.length; i++) { const d = (r[i][0] - r[0][0]) ** 2 + (r[i][1] - r[0][1]) ** 2; if (d > fd) { fd = d; far = i; } }
  const s1 = dp(r.slice(0, far + 1), eps), s2 = dp([...r.slice(far), r[0]], eps);
  const out = [...s1.slice(0, -1), ...s2.slice(0, -1)];
  return out.length >= 3 ? out : r;
}
function hull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
/** minimum-area oriented rectangle of the hull, scaled to the footprint's area: {cx, cy, hl, hw, ang} */
function orientedRect(r, a) {
  const h = hull(r);
  let best = null;
  for (let i = 0; i < h.length; i++) {
    const p = h[i], q = h[(i + 1) % h.length];
    const ang = Math.atan2(q[1] - p[1], q[0] - p[0]);
    const c = Math.cos(ang), s = Math.sin(ang);
    let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    for (const v of h) { const u = v[0] * c + v[1] * s, w = -v[0] * s + v[1] * c; a0 = Math.min(a0, u); a1 = Math.max(a1, u); b0 = Math.min(b0, w); b1 = Math.max(b1, w); }
    const ar = (a1 - a0) * (b1 - b0);
    if (!best || ar < best.ar) { const um = (a0 + a1) / 2, wm = (b0 + b1) / 2; best = { ar, cx: um * c - wm * s, cy: um * s + wm * c, hl: (a1 - a0) / 2, hw: (b1 - b0) / 2, ang }; }
  }
  const k = Math.sqrt(Math.min(1, Math.abs(a) / Math.max(best.ar, 1e-6)));
  return { ...best, hl: best.hl * k, hw: best.hw * k, fill: Math.abs(a) / Math.max(best.ar, 1e-6) };
}
function pip(pt, r) { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { if ((r[i][1] > pt[1]) !== (r[j][1] > pt[1]) && pt[0] < ((r[j][0] - r[i][0]) * (pt[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; } return c; }

// ---------- load ----------
const dem = await loadDem();
const db = openDb(join(here, "cache/bbbike/SanFrancisco-geopackage/SanFrancisco.gpkg"));
const LON0 = -122.535, LON1 = -122.33, LAT0 = 37.70, LAT1 = 37.836;
const items = [];
function add(ring, tags, building, isPart, id, name) {
  if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring = ring.slice(0, -1);
  if (ring.length < 3) return;
  const [lon, lat] = ring[0];
  if (lon < LON0 || lon > LON1 || lat < LAT0 || lat > LAT1) return;
  let enu = ring.map(([lo, la]) => { const e = lonLatToEnu(lo, la); return [e[0], e[1]]; });
  let a = area(enu);
  const hs = heights(tags, building);
  if (Math.abs(a) < 6 && !((hs.h > 40 || hs.minH > 20) && Math.abs(a) > 0.3)) return; // keep slim tall pieces (Sutro Tower legs)
  if (a < 0) { enu = enu.reverse(); a = -a; } // CCW
  items.push({ id, name, ring: enu, ll: ring, area: a, tags, building, isPart, ...hs });
}
for (const r of db.prepare(`select osm_id, osm_way_id, name, building, other_tags, geom from multipolygons where building is not null or other_tags like '%"building:part"%'`).iterate()) {
  const tags = parseTags(r.other_tags);
  const isPart = !r.building && !!tags["building:part"];
  if (r.building && /^(no|construction|demolished|ruins|proposed)$/.test(r.building)) continue;
  for (const poly of parseGeom(r.geom)) add(poly[0], tags, r.building ?? tags["building:part"], isPart, r.osm_way_id ?? "r" + r.osm_id, r.name);
}
for (const r of db.prepare(`select osm_id, name, other_tags, geom from lines where other_tags like '%"building:part"%'`).iterate()) {
  const tags = parseTags(r.other_tags);
  for (const poly of parseGeom(r.geom)) { const ring = poly[0]; if (ring.length >= 4 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]) add(ring, tags, tags["building:part"], true, r.osm_id, r.name); }
}
console.log("loaded", items.length, "footprints in bbox;", items.filter((b) => b.isPart).length, "parts");

// ---------- parts replace their outlines ----------
const G = 200, grid = new Map();
const key = (x, y) => `${Math.floor(x / G)},${Math.floor(y / G)}`;
for (const b of items) { b.c = centroid(b.ring); if (!b.isPart) { const k = key(...b.c); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(b); } }
const near = (x, y) => { const out = []; const gx = Math.floor(x / G), gy = Math.floor(y / G); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) out.push(...(grid.get(`${gx + i},${gy + j}`) ?? [])); return out; };
for (const p of items) if (p.isPart) for (const o of near(...p.c)) if (o.area > p.area * 0.9 && pip(p.c, o.ring)) { (o.parts ??= []).push(p); break; }
let replaced = 0;
for (const o of items) if (o.parts) {
  const pa = o.parts.reduce((s, p) => s + p.area, 0);
  if (o.roof === 2 && o.roofH > 0.5 * o.h) { for (const p of o.parts) p.drop = true; continue; }
  if (pa >= 0.5 * o.area || /tower|communications_tower/.test(o.building)) { o.drop = true; replaced++; } else { o.h = Math.min(o.h, Math.min(...o.parts.map((p) => p.h))); o.roof = 0; o.roofH = 0; }
}
console.log("outlines replaced by parts:", replaced);
// leave the Golden Gate Bridge's own structures (towers, piers, anchorages) to bridge.ts; keep Fort Point
for (const b of items) {
  const dx = b.c[0] - BRIDGE_AXIS.centre[0], dy = b.c[1] - BRIDGE_AXIS.centre[1];
  const s = dx * BRIDGE_AXIS.along[0] + dy * BRIDGE_AXIS.along[1], n = dx * BRIDGE_AXIS.across[0] + dy * BRIDGE_AXIS.across[1];
  if (Math.abs(n) < 45 && s > -1150 && s < 1100 && (b.h > 25 || b.isPart)) b.drop = true;
}
let live = items.filter((b) => !b.drop);

// ---------- cross-check the tallest towers against the public list ----------
const tallest = JSON.parse(readFileSync(join(here, "tallest-sf.json"), "utf8"));
const report = [];
function distToRing(pt, r) {
  if (pip(pt, r)) return 0;
  let best = 1e9;
  for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(a[0] + dx * t - pt[0], a[1] + dy * t - pt[1]));
  }
  return best;
}
const claimed = new Set();
for (const t of tallest) {
  const [tx, ty] = lonLatToEnu(t.lon, t.lat);
  const cands = live
    .filter((b) => !claimed.has(b) && b.area > 300 && Math.abs(b.c[0] - tx) < 200 && Math.abs(b.c[1] - ty) < 200)
    .map((b) => ({ b, d: distToRing([tx, ty], b.ring) }))
    .filter((c) => c.d < 35);
  if (!cands.length) { report.push(`MISSING ${t.rank} ${t.name} ${t.m}`); continue; }
  // already right if any footprint (parts and spires included) within 35 m reaches the listed height
  const anyOk = live.some((b) => Math.abs(b.c[0] - tx) < 200 && Math.abs(b.c[1] - ty) < 200 && Math.abs(b.h - t.m) / t.m <= 0.05 && distToRing([tx, ty], b.ring) < 35);
  if (anyOk) { report.push(`ok  ${t.rank} ${t.name}: a footprint within 35 m has the listed ${t.m}`); continue; }
  if (process.env.DEBUG_TALL && t.name.includes(process.env.DEBUG_TALL)) console.log(cands.map((c) => [c.b.name ?? c.b.id, c.b.h, c.b.area.toFixed(0), c.d.toFixed(0), c.b.isPart]));
  // the tower is the tallest piece within 35 m; if OSM has no real height for it
  // (under 60 % of the listed one), raise the footprint that contains the point instead
  cands.sort((p, q) => q.b.h - p.b.h);
  let { b, d } = cands.filter((c) => c.d <= 8)[0] ?? { b: cands[0].b, d: 99 };
  if (d > 8) { report.push(`skip ${t.rank} ${t.name}: tallest nearby piece is ${cands[0].d.toFixed(0)} m off (${cands[0].b.h.toFixed(1)}), not trusted`); continue; }
  if (b.h < 0.6 * t.m) {
    const inside = cands.filter((c) => c.d === 0 && c.b.area > 600 && c.b.area < 4000).sort((p, q) => q.b.area - p.b.area)[0];
    if (!inside) { report.push(`skip ${t.rank} ${t.name}: no footprint with a plausible height (tallest ${b.h.toFixed(1)})`); continue; }
    ({ b, d } = inside);
  }
  claimed.add(b);
  report.push(`fix ${t.rank} ${t.name}: osm ${b.h.toFixed(1)} -> ${t.m} (${b.name ?? b.id}, ${b.area.toFixed(0)} m2, d ${d.toFixed(0)} m)`);
  b.h = t.m; b.levels = t.floors || b.levels; b.corrected = true;
}
writeFileSync(join(here, "cache/tallest-check.txt"), report.join("\n"));
console.log(report.filter((l) => !l.startsWith("ok")).join("\n"), "\n", report.filter((l) => l.startsWith("ok")).length, "ok");

// ---------- ground, visibility, importance ----------
const eyeZ = EYE[2];
function visible(b) {
  // ray from the eye to the top of the building's centroid, against the bare-earth DEM (+curvature)
  const [cx, cy] = b.c; const D = Math.hypot(cx - EYE[0], cy - EYE[1]);
  const topZ = b.top - curvatureDrop(D);
  for (let s = 60; s < D - 40; s += 18) {
    const t = s / D; const x = EYE[0] + (cx - EYE[0]) * t, y = EYE[1] + (cy - EYE[1]) * t;
    const lz = eyeZ + (topZ - eyeZ) * t;
    const lon = -122.4786 + x / 87936.6, lat = 37.8197 + y / 110574;
    if (dem.sample(lon, lat) - curvatureDrop(s) > lz + 1.5) return false;
  }
  return true;
}
let nVis = 0;
for (const b of live) {
  const g = b.ll.map(([lo, la]) => dem.sample(lo, la));
  const gc = dem.sample(...centroid(b.ll));
  b.ground = gc; b.groundMin = Math.min(gc, ...g);
  b.base = b.minH > 0 ? gc + b.minH : b.groundMin - 0.5;
  b.top = gc + b.h;
  const dx = b.c[0] - EYE[0], dy = b.c[1] - EYE[1];
  b.dist = Math.hypot(dx, dy); b.bearing = bearingOf(dx, dy);
  b.inDesk = b.bearing >= 97 && b.bearing <= 193;
  b.inPhone = b.bearing >= 113 && b.bearing <= 182;
  b.vis = (b.inDesk || b.inPhone) && b.dist > 400 && visible(b);
  if (b.vis) nVis++;
  b.col = colourIndex(b.tags, b.building, b.h, b.c[0], b.c[1]);
}
console.log("in frame and not hidden by terrain:", nVis);

// ---------- encode ----------
// Rect record (most buildings): oriented box, 10 bytes. Poly record (big, tall or
// non-rectangular near ones): explicit footprint. See city.ts for the reader.
function encode(list, pxRad, budget, label) {
  for (const b of list) {
    const wPx = Math.sqrt(b.area) / b.dist / pxRad, hPx = (b.top - b.base) / b.dist / pxRad;
    b.imp = Math.min(wPx, 40) * Math.max(hPx, 0.3) + (b.h > 60 ? 1e6 : 0);
    b.wPx = wPx;
  }
  const cand = list.filter((b) => b.wPx > 0.9 || b.h > 30).sort((a, b) => b.imp - a.imp);
  const rects = [], polys = [];
  let bytes = 32, polyVerts = 0;
  for (const b of cand) {
    const or = orientedRect(b.ring, b.area);
    const big = b.wPx > 14 || b.h > 62 || b.roof === 2 || b.minH > 0 || or.hl > 63 || or.hw > 63 || b.top - b.ground > 62 || b.ground > 300;
    const irregular = or.fill < 0.78 && b.wPx > 5;
    if (big || irregular) {
      const eps = Math.max(0.5, 0.35 * pxRad * b.dist);
      let r = simplifyRing(b.ring, eps);
      if (r.length > 48) r = simplifyRing(b.ring, eps * 3);
      if (r.length > 250) continue;
      const cost = 12 + r.length * 4;
      if (bytes + cost > budget) continue;
      bytes += cost; polyVerts += r.length; polys.push({ b, r });
    } else {
      if (bytes + 10 > budget) break;
      bytes += 10; rects.push({ b, or });
    }
  }
  // sort rects spatially (better gzip, locality)
  rects.sort((p, q) => (Math.floor(p.or.cy / 64) - Math.floor(q.or.cy / 64)) || p.or.cx - q.or.cx);
  const nR = rects.length, nP = polys.length;
  const buf = Buffer.alloc(32 + nR * 10 + nP * 12 + polyVerts * 4);
  let o = 0;
  buf.write("GGC1", 0); o = 4;
  buf.writeUInt32LE(1, o); o += 4; // version
  buf.writeUInt32LE(nR, o); o += 4;
  buf.writeUInt32LE(nP, o); o += 4;
  buf.writeUInt32LE(polyVerts, o); o += 4;
  buf.writeFloatLE(0.5, o); o += 4; // xy quantum (m)
  buf.writeFloatLE(1.2, o); o += 4; // rect ground quantum (m)
  buf.writeFloatLE(0.25, o); o += 4; // rect size/height quantum (m)
  const q = (v, s, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v / s)));
  const attrs = (b) => (b.col & 15) | ((b.roof & 3) << 4) | ((b.tags["building:material"] === "glass" || (b.h > 45 && b.col >= 8 && b.col <= 11)) ? 64 : 0);
  // rects, struct of arrays
  const cols = { cx: [], cy: [], hl: [], hw: [], ang: [], h: [], g: [], at: [] };
  for (const { b, or } of rects) {
    let ang = or.ang; while (ang < 0) ang += Math.PI; while (ang >= Math.PI) ang -= Math.PI;
    cols.cx.push(q(or.cx, 0.5, -32768, 32767)); cols.cy.push(q(or.cy, 0.5, -32768, 32767));
    cols.hl.push(q(or.hl, 0.25, 1, 255)); cols.hw.push(q(or.hw, 0.25, 1, 255));
    cols.ang.push(q(ang, Math.PI / 256, 0, 255));
    cols.h.push(q(b.top - b.ground, 0.25, 4, 255)); cols.g.push(q(b.ground, 1.2, 0, 255)); cols.at.push(attrs(b));
  }
  for (const v of cols.cx) { buf.writeInt16LE(v, o); o += 2; }
  for (const v of cols.cy) { buf.writeInt16LE(v, o); o += 2; }
  for (const k of ["hl", "hw", "ang", "h", "g", "at"]) for (const v of cols[k]) buf[o++] = v;
  // polys: header per poly then all verts
  for (const { b, r } of polys) {
    buf.writeUInt16LE(r.length, o); o += 2;
    buf.writeUInt16LE(q(b.base + 20, 0.1, 0, 65535), o); o += 2; // base z (m above MSL, +20 offset)
    buf.writeUInt16LE(q(b.top + 20, 0.1, 0, 65535), o); o += 2; // top z
    buf.writeUInt16LE(q(b.roofH, 0.1, 0, 65535), o); o += 2;
    buf.writeUInt16LE(q(b.ground + 20, 0.1, 0, 65535), o); o += 2; // ground at centroid (for floor counts)
    buf[o++] = Math.min(255, Math.round(b.levels)); buf[o++] = attrs(b);
  }
  for (const { r } of polys) for (const [x, y] of r) { buf.writeInt16LE(q(x, 0.5, -32768, 32767), o); o += 2; buf.writeInt16LE(q(y, 0.5, -32768, 32767), o); o += 2; }
  writeFileSync(join(OUT, `city-${label}.bin`), buf);
  // the site fetches the gzipped copy (static hosts do not compress application/octet-stream); city.ts
  // inflates it with DecompressionStream, and falls back to the raw .bin
  const gzBuf = gzipSync(buf, { level: 9 });
  writeFileSync(join(OUT, `city-${label}.bin.gz`), gzBuf);
  const gz = gzBuf.length;
  console.log(label, "rects", nR, "polys", nP, "polyVerts", polyVerts, "bytes", buf.length, "gzip", gz, "candidates", cand.length);
  return { nR, nP, bytes: buf.length, gz };
}
const vis = live.filter((b) => b.vis);
// slim tall structures (Sutro Tower's legs and mast, ~3 m wide at 8.4 km) are sub-pixel and would
// shimmer away; fatten them about their centroid to ~0.6 px at 1440 px across 77 deg, as a lens would smear them
for (const b of vis) {
  const need = 0.00056 * b.dist, w = Math.sqrt(b.area);
  if ((b.h > 40 || b.minH > 20) && b.isPart && w < need) {
    const k = need / w;
    b.ring = b.ring.map(([x, y]) => [b.c[0] + (x - b.c[0]) * k, b.c[1] + (y - b.c[1]) * k]);
    b.area *= k * k;
  }
}
// desktop: ~1920 css px over 81 deg at dpr 1.5 -> ~0.0005 rad/px; phone: 390 css over 54 deg at dpr 2, half-res -> ~0.0024
const dRes = encode(vis.filter((b) => b.inDesk), 0.0005, 400 * 1024, "desktop");
const pRes = encode(vis.filter((b) => b.inPhone), 0.0016, 200 * 1024, "phone");
writeFileSync(join(here, "cache/build-summary.json"), JSON.stringify({ footprints: items.length, visible: nVis, desktop: dRes, phone: pRes }, null, 1));
