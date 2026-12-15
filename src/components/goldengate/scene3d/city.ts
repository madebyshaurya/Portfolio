// San Francisco as seen from the Battery Spencer overlook: the buildings
// (OpenStreetMap footprints and heights, extruded) and the Bay Bridge west span.
//
// Data: public/gg/city/city-desktop.bin (~400 KB) and city-phone.bin (~200 KB),
// built by web/scripts/gg-data/city/build.mjs from the OSM extract plus the
// USGS 3DEP DEM for ground heights. Map data (c) OpenStreetMap contributors,
// ODbL. Only buildings inside the cameras' bearings (97..193 deg desktop,
// 113..182 phone) that the bare-earth terrain does not hide from the overlook
// are kept, ranked by how big they look, until the byte budget is spent.
//
// Coordinates: ENU metres from geo.ts, converted to three.js with enuToThree
// and nowhere else. Heights are metres above mean sea level.
//
// Vertex attributes of the city geometry (for materials/city.ts):
//   position   vec3  three.js world metres
//   normal     vec3  flat face normal (Int8, normalised)
//   aFacade    vec3  x: metres along this wall from its left corner (seen from outside)
//                    y: metres above the building's ground (negative a metre or so at the sunk base)
//                    z: this wall's length in metres (0 on roofs)
//                    Window grid: column = floor(x / bayWidth), row = floor(y / floorHeight),
//                    floorHeight = aBuilding.x / aBuilding.y.
//   aBuilding  vec4  x: height above ground (m), y: floor count, z: seed in [0, 1) plus the
//                    tree cover 0..3 as the integer part (fract = seed, floor = cover),
//                    w: packed attributes: colour index (w mod 16, into CITY_PALETTE),
//                       roof type (floor(w / 16) mod 4, see ROOF), glass curtain wall (w >= 64)
// Roofs have normal.y close to 1 (pyramid and dome faces are tilted).

import * as THREE from "three";
import { BRIDGE_AXIS, CAMERA_PRESETS, curvatureDrop, enuToThree, lonLatToEnu, type Vec3 } from "./geo";

/** colour hints (sRGB), indexed by the low 4 bits of the packed attributes. 0..7 SF pastel/white stucco, 8..11 office concrete/glass, 12..15 brick, tan, grey, sand */
export const CITY_PALETTE = [
  "#eeece6", "#e9e2d2", "#e2d6bd", "#e8dfc4", "#d8dcd8", "#d6d9dc", "#e6d5c8", "#cfd6cc",
  "#b9c0c4", "#8c99a3", "#c8c4ba", "#6f7a82", "#b78f76", "#9e8e7c", "#a9a9a4", "#d9c7a4",
] as const;

/** roof types in the packed attributes. Pitched roofs are drawn flat (sub-pixel at 3+ km) but flagged */
export const ROOF = { flat: 0, pitched: 1, pyramid: 2, dome: 3 } as const;

export type CityVariant = "desktop" | "phone";

/** which data file to load for a footer of this CSS size: phone for narrow or portrait footers */
export function cityVariantFor(widthPx: number, heightPx: number): CityVariant {
  return widthPx < 700 || widthPx / Math.max(1, heightPx) < 1.3 ? "phone" : "desktop";
}

export const CITY_URL: Record<CityVariant, string> = {
  desktop: "/gg/city/city-desktop.bin",
  phone: "/gg/city/city-phone.bin",
};

/** decoded buildings, all in ENU metres */
export type CityData = {
  variant: CityVariant;
  /** oriented boxes: the bulk of the small and mid-size buildings */
  rects: {
    count: number;
    cx: Float32Array;
    cy: Float32Array;
    halfLength: Float32Array;
    halfWidth: Float32Array;
    /** radians, counter-clockwise from east, of the long axis */
    angle: Float32Array;
    /** ground at the centroid (m above MSL) */
    ground: Float32Array;
    /** height above ground (m) */
    height: Float32Array;
    attrs: Uint8Array;
  };
  /** explicit footprints: towers, big, near or irregular buildings, OSM building parts */
  polys: {
    count: number;
    /** start of each polygon in verts (in vertices, not floats); length count + 1 */
    start: Uint32Array;
    /** x, y pairs, counter-clockwise seen from above */
    verts: Float32Array;
    /** bottom of the walls (m above MSL); above the ground for parts with min_height */
    base: Float32Array;
    /** top of the building including any pyramid/dome roof (m above MSL) */
    top: Float32Array;
    roofHeight: Float32Array;
    ground: Float32Array;
    levels: Uint8Array;
    attrs: Uint8Array;
  };
};

const MAGIC = 0x31434747; // "GGC1" little-endian

/** parse a city-*.bin buffer */
export function parseCity(buf: ArrayBuffer, variant: CityVariant): CityData {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error("city: bad magic");
  const nR = dv.getUint32(8, true);
  const nP = dv.getUint32(12, true);
  const nPV = dv.getUint32(16, true);
  const xyQ = dv.getFloat32(20, true);
  const gQ = dv.getFloat32(24, true);
  const sQ = dv.getFloat32(28, true);
  let o = 32;
  const rects: CityData["rects"] = {
    count: nR,
    cx: new Float32Array(nR),
    cy: new Float32Array(nR),
    halfLength: new Float32Array(nR),
    halfWidth: new Float32Array(nR),
    angle: new Float32Array(nR),
    ground: new Float32Array(nR),
    height: new Float32Array(nR),
    attrs: new Uint8Array(nR),
  };
  for (let i = 0; i < nR; i++) rects.cx[i] = dv.getInt16(o + i * 2, true) * xyQ;
  o += nR * 2;
  for (let i = 0; i < nR; i++) rects.cy[i] = dv.getInt16(o + i * 2, true) * xyQ;
  o += nR * 2;
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < nR; i++) rects.halfLength[i] = bytes[o + i] * sQ;
  o += nR;
  for (let i = 0; i < nR; i++) rects.halfWidth[i] = bytes[o + i] * sQ;
  o += nR;
  for (let i = 0; i < nR; i++) rects.angle[i] = (bytes[o + i] * Math.PI) / 256;
  o += nR;
  for (let i = 0; i < nR; i++) rects.height[i] = bytes[o + i] * sQ;
  o += nR;
  for (let i = 0; i < nR; i++) rects.ground[i] = bytes[o + i] * gQ;
  o += nR;
  rects.attrs.set(bytes.subarray(o, o + nR));
  o += nR;
  const polys: CityData["polys"] = {
    count: nP,
    start: new Uint32Array(nP + 1),
    verts: new Float32Array(nPV * 2),
    base: new Float32Array(nP),
    top: new Float32Array(nP),
    roofHeight: new Float32Array(nP),
    ground: new Float32Array(nP),
    levels: new Uint8Array(nP),
    attrs: new Uint8Array(nP),
  };
  let acc = 0;
  for (let i = 0; i < nP; i++) {
    polys.start[i] = acc;
    acc += dv.getUint16(o, true);
    polys.base[i] = dv.getUint16(o + 2, true) * 0.1 - 20;
    polys.top[i] = dv.getUint16(o + 4, true) * 0.1 - 20;
    polys.roofHeight[i] = dv.getUint16(o + 6, true) * 0.1;
    polys.ground[i] = dv.getUint16(o + 8, true) * 0.1 - 20;
    polys.levels[i] = bytes[o + 10];
    polys.attrs[i] = bytes[o + 11];
    o += 12;
  }
  polys.start[nP] = acc;
  if (acc !== nPV) throw new Error("city: vertex count mismatch");
  for (let i = 0; i < nPV * 2; i++) polys.verts[i] = dv.getInt16(o + i * 2, true) * xyQ;
  return { variant, rects, polys };
}

/** fetch and parse the buildings for a variant */
export async function loadCity(variant: CityVariant, opts: { signal?: AbortSignal; baseUrl?: string } = {}): Promise<CityData> {
  const url = (opts.baseUrl ?? "") + CITY_URL[variant];
  // the gzipped copy (static hosts serve .bin uncompressed: 400 KB against ~270 KB), inflated here; a host
  // that already decoded it (Content-Encoding) hands back the raw bytes, so check the gzip magic
  if (typeof DecompressionStream !== "undefined") {
    const gz = await fetch(url + ".gz", { signal: opts.signal }).catch(() => null);
    if (gz?.ok) {
      let buf = await gz.arrayBuffer();
      const m = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
      if (m[0] === 0x1f && m[1] === 0x8b) buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
      return parseCity(buf, variant);
    }
  }
  const res = await fetch(url, { signal: opts.signal });
  if (!res.ok) throw new Error(`city: HTTP ${res.status}`);
  return parseCity(await res.arrayBuffer(), variant);
}

export type CityGeometryOptions = {
  /**
   * ENU eye position. Walls facing away from it and roofs above it are left
   * out (the camera never leaves the overlook, so they are never seen): about
   * half the triangles. Default: the overlook eye from geo.ts. Pass null to
   * keep every face.
   */
  viewFrom?: Vec3 | null;
  /**
   * Bake the Earth-curvature drop (geo.ts curvatureDrop) relative to this ENU
   * point into the vertex heights. Default null: leave it to the shared
   * atmosphere vertex chunk, which applies it to every layer.
   */
  curvatureFrom?: Vec3 | null;
  /** time slice (ms) between yields for buildCityGeometryAsync; default 6 */
  sliceMs?: number;
};

const hash01 = (x: number, y: number) => {
  let h = Math.imul(Math.round(x * 2) * 73856093 ^ Math.round(y * 2) * 19349663, 2654435761) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519) >>> 0;
  h ^= h >>> 13;
  return (h >>> 8) / 16777216;
};

type Footprint = {
  xy: number[]; // x0, y0, x1, y1, ... counter-clockwise
  base: number;
  wallTop: number;
  top: number;
  ground: number;
  floors: number;
  attrs: number;
  roof: number;
  seed: number;
  /** tree cover around a low building, 0..3, from how sparse its neighbourhood is */
  cover: number;
};

/**
 * Which buildings to draw (rects first, then polys). Left out: the OSM
 * footprints of the bridge's own pylons and anchorage housings (bridge.ts
 * models them; Fort Point, 30 m east of the axis, stays), and lone sheds on
 * open hillside (fewer than 4 buildings in the 210 m square around them),
 * which read as stray boxes from the overlook.
 */
function keepMask(data: CityData): { keep: Uint8Array; cover: Uint8Array } {
  const r = data.rects;
  const p = data.polys;
  const n = r.count + p.count;
  const cx = new Float32Array(n);
  const cy = new Float32Array(n);
  const h = new Float32Array(n);
  for (let i = 0; i < r.count; i++) {
    cx[i] = r.cx[i];
    cy[i] = r.cy[i];
    h[i] = r.height[i];
  }
  for (let i = 0; i < p.count; i++) {
    const a = p.start[i];
    const b = p.start[i + 1];
    let x = 0;
    let y = 0;
    for (let k = a; k < b; k++) {
      x += p.verts[k * 2];
      y += p.verts[k * 2 + 1];
    }
    const m = Math.max(1, b - a);
    cx[r.count + i] = x / m;
    cy[r.count + i] = y / m;
    h[r.count + i] = p.top[i] - p.ground[i];
  }
  const CELL = 70;
  const key = (gx: number, gy: number) => (gx + 4000) * 8192 + (gy + 4000);
  const grid = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const k = key(Math.floor(cx[i] / CELL), Math.floor(cy[i] / CELL));
    grid.set(k, (grid.get(k) ?? 0) + 1);
  }
  const A = BRIDGE_AXIS;
  const keep = new Uint8Array(n);
  const cover = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const dx = cx[i] - A.centre[0];
    const dy = cy[i] - A.centre[1];
    const s = dx * A.along[0] + dy * A.along[1];
    const across = dx * A.across[0] + dy * A.across[1];
    if (Math.abs(across) < 28 && Math.abs(s) > 900 && Math.abs(s) < 1250) continue;
    const gx = Math.floor(cx[i] / CELL);
    const gy = Math.floor(cy[i] / CELL);
    let c = 0;
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) c += grid.get(key(gx + ox, gy + oy)) ?? 0;
    if (c < 4 && h[i] < 25) continue;
    keep[i] = 1;
    // houses in sparse streets stand among trees (the Presidio, Sea Cliff): their lower walls are hidden
    cover[i] = h[i] > 25 ? 0 : c < 18 ? 3 : c < 40 ? 2 : c < 80 ? 1 : 0;
  }
  return { keep, cover };
}

/** visit every kept building's footprint; shared by the counting and filling passes */
function* footprints(data: CityData, mask: { keep: Uint8Array; cover: Uint8Array }): Generator<Footprint> {
  const { keep, cover } = mask;
  const r = data.rects;
  const xy = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < r.count; i++) {
    if (!keep[i]) continue;
    const c = Math.cos(r.angle[i]);
    const s = Math.sin(r.angle[i]);
    const L = r.halfLength[i];
    const W = r.halfWidth[i];
    const cx = r.cx[i];
    const cy = r.cy[i];
    // CCW: (-L,-W) (L,-W) (L,W) (-L,W) in the box frame
    xy[0] = cx - L * c + W * s; xy[1] = cy - L * s - W * c;
    xy[2] = cx + L * c + W * s; xy[3] = cy + L * s - W * c;
    xy[4] = cx + L * c - W * s; xy[5] = cy + L * s + W * c;
    xy[6] = cx - L * c - W * s; xy[7] = cy - L * s + W * c;
    const h = r.height[i];
    const top = r.ground[i] + h;
    yield {
      xy,
      base: r.ground[i] - 1.5,
      wallTop: top,
      top,
      ground: r.ground[i],
      floors: Math.max(1, Math.round(h / 3.2)),
      attrs: r.attrs[i],
      roof: (r.attrs[i] >> 4) & 3,
      seed: hash01(cx, cy),
      cover: cover[i],
    };
  }
  const p = data.polys;
  for (let i = 0; i < p.count; i++) {
    if (!keep[r.count + i]) continue;
    const a = p.start[i];
    const b = p.start[i + 1];
    const pts = Array.from(p.verts.subarray(a * 2, b * 2));
    const roof = (p.attrs[i] >> 4) & 3;
    const rh = roof === ROOF.pyramid || roof === ROOF.dome ? p.roofHeight[i] : roof === ROOF.pitched ? p.roofHeight[i] * 0.5 : 0;
    const top = p.top[i];
    yield {
      xy: pts,
      base: p.base[i] - (p.base[i] - p.ground[i] < 1 ? 1.5 : 0),
      wallTop: Math.max(p.base[i] + 0.5, top - rh),
      top: roof === ROOF.pitched ? top - rh : top,
      ground: p.ground[i],
      floors: Math.max(1, p.levels[i] || Math.round((top - p.ground[i]) / 3.3)),
      attrs: p.attrs[i],
      roof,
      seed: hash01(pts[0], pts[1]),
      cover: cover[r.count + i],
    };
  }
}

type Sink = {
  quad(ax: number, ay: number, bx: number, by: number, zb: number, zt: number, f: Footprint, nx: number, ny: number, len: number): void;
  tri(a: Vec3, b: Vec3, c: Vec3, f: Footprint): void;
};

const tmpContour: THREE.Vector2[] = [];

function emit(f: Footprint, eye: Vec3 | null, sink: Sink) {
  const xy = f.xy;
  const n = xy.length / 2;
  // walls
  for (let i = 0; i < n; i++) {
    const ax = xy[i * 2];
    const ay = xy[i * 2 + 1];
    const j = (i + 1) % n;
    const bx = xy[j * 2];
    const by = xy[j * 2 + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 0.05) continue;
    const nx = dy / len;
    const ny = -dx / len;
    if (eye && nx * (eye[0] - (ax + bx) / 2) + ny * (eye[1] - (ay + by) / 2) <= 0) continue;
    sink.quad(ax, ay, bx, by, f.base, f.wallTop, f, nx, ny, len);
  }
  // roof
  if (eye && f.wallTop > eye[2] + 1 && f.top > eye[2] + 1) return;
  if (f.roof === ROOF.pyramid || f.roof === ROOF.dome) {
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < n; i++) {
      cx += xy[i * 2];
      cy += xy[i * 2 + 1];
    }
    const apex: Vec3 = [cx / n, cy / n, f.top];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a: Vec3 = [xy[i * 2], xy[i * 2 + 1], f.wallTop];
      const b: Vec3 = [xy[j * 2], xy[j * 2 + 1], f.wallTop];
      if (eye) {
        // face normal = (b - a) x (apex - a); keep faces turned toward the eye
        const ux = b[0] - a[0], uy = b[1] - a[1];
        const vx = apex[0] - a[0], vy = apex[1] - a[1], vz = apex[2] - a[2];
        const fnx = uy * vz, fny = -ux * vz, fnz = ux * vy - uy * vx;
        if (fnx * (eye[0] - a[0]) + fny * (eye[1] - a[1]) + fnz * (eye[2] - a[2]) <= 0) continue;
      }
      sink.tri(a, b, apex, f);
    }
    return;
  }
  if (n === 4) {
    const z = f.top;
    sink.tri([xy[0], xy[1], z], [xy[2], xy[3], z], [xy[4], xy[5], z], f);
    sink.tri([xy[0], xy[1], z], [xy[4], xy[5], z], [xy[6], xy[7], z], f);
    return;
  }
  tmpContour.length = 0;
  for (let i = 0; i < n; i++) tmpContour.push(new THREE.Vector2(xy[i * 2], xy[i * 2 + 1]));
  const faces = THREE.ShapeUtils.triangulateShape(tmpContour, []);
  const z = f.top;
  for (const [i0, i1, i2] of faces) {
    const a = tmpContour[i0], b = tmpContour[i1], c = tmpContour[i2];
    const ccw = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;
    if (ccw) sink.tri([a.x, a.y, z], [b.x, b.y, z], [c.x, c.y, z], f);
    else sink.tri([a.x, a.y, z], [c.x, c.y, z], [b.x, b.y, z], f);
  }
}

class Writer implements Sink {
  pos: Float32Array;
  nrm: Int8Array;
  fac: Float32Array;
  bld: Float32Array;
  idx: Uint32Array;
  v = 0;
  i = 0;
  constructor(nv: number, ni: number, private curv: Vec3 | null) {
    this.pos = new Float32Array(nv * 3);
    this.nrm = new Int8Array(nv * 3);
    this.fac = new Float32Array(nv * 3);
    this.bld = new Float32Array(nv * 4);
    this.idx = new Uint32Array(ni);
  }
  private vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, h: number, len: number, f: Footprint) {
    const k = this.v++;
    let zz = z;
    if (this.curv) zz -= curvatureDrop(Math.hypot(x - this.curv[0], y - this.curv[1]));
    const t = enuToThree(x, y, zz);
    this.pos[k * 3] = t[0];
    this.pos[k * 3 + 1] = t[1];
    this.pos[k * 3 + 2] = t[2];
    const tn = enuToThree(nx, ny, nz);
    this.nrm[k * 3] = Math.round(tn[0] * 127);
    this.nrm[k * 3 + 1] = Math.round(tn[1] * 127);
    this.nrm[k * 3 + 2] = Math.round(tn[2] * 127);
    this.fac[k * 3] = u;
    this.fac[k * 3 + 1] = h;
    this.fac[k * 3 + 2] = len;
    this.bld[k * 4] = f.top - f.ground;
    this.bld[k * 4 + 1] = f.floors;
    this.bld[k * 4 + 2] = f.seed + f.cover;
    this.bld[k * 4 + 3] = f.attrs;
    return k;
  }
  quad(ax: number, ay: number, bx: number, by: number, zb: number, zt: number, f: Footprint, nx: number, ny: number, len: number) {
    const g = f.ground;
    const a0 = this.vert(ax, ay, zb, nx, ny, 0, 0, zb - g, len, f);
    const b0 = this.vert(bx, by, zb, nx, ny, 0, len, zb - g, len, f);
    const b1 = this.vert(bx, by, zt, nx, ny, 0, len, zt - g, len, f);
    const a1 = this.vert(ax, ay, zt, nx, ny, 0, 0, zt - g, len, f);
    const I = this.idx;
    I[this.i++] = a0; I[this.i++] = b0; I[this.i++] = b1;
    I[this.i++] = a0; I[this.i++] = b1; I[this.i++] = a1;
  }
  tri(a: Vec3, b: Vec3, c: Vec3, f: Footprint) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const g = f.ground;
    const I = this.idx;
    I[this.i++] = this.vert(a[0], a[1], a[2], nx, ny, nz, 0, a[2] - g, 0, f);
    I[this.i++] = this.vert(b[0], b[1], b[2], nx, ny, nz, 0, b[2] - g, 0, f);
    I[this.i++] = this.vert(c[0], c[1], c[2], nx, ny, nz, 0, c[2] - g, 0, f);
  }
  geometry() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(this.nrm, 3, true));
    geo.setAttribute("aFacade", new THREE.BufferAttribute(this.fac, 3));
    geo.setAttribute("aBuilding", new THREE.BufferAttribute(this.bld, 4));
    geo.setIndex(new THREE.BufferAttribute(this.idx, 1));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}

class Counter implements Sink {
  v = 0;
  i = 0;
  quad() {
    this.v += 4;
    this.i += 6;
  }
  tri() {
    this.v += 3;
    this.i += 3;
  }
}

const OVERLOOK_EYE: Vec3 = CAMERA_PRESETS.desktop.position;

function* build(data: CityData, opts: CityGeometryOptions): Generator<void, THREE.BufferGeometry> {
  const eye = opts.viewFrom === undefined ? OVERLOOK_EYE : opts.viewFrom;
  const counter = new Counter();
  const keep = keepMask(data);
  let k = 0;
  for (const f of footprints(data, keep)) {
    emit(f, eye, counter);
    if (++k % 4000 === 0) yield;
  }
  const w = new Writer(counter.v, counter.i, opts.curvatureFrom ?? null);
  k = 0;
  for (const f of footprints(data, keep)) {
    emit(f, eye, w);
    if (++k % 1500 === 0) yield;
  }
  const geo = w.geometry();
  geo.userData = { kind: "city", variant: data.variant, buildings: data.rects.count + data.polys.count, curvatureBaked: !!opts.curvatureFrom };
  return geo;
}

/** merged, indexed geometry of every building (synchronous; ~30-80 ms for the desktop set) */
export function buildCityGeometry(data: CityData, opts: CityGeometryOptions = {}): THREE.BufferGeometry {
  const it = build(data, opts);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/** the same, built in slices of sliceMs so it never blocks scrolling */
export async function buildCityGeometryAsync(data: CityData, opts: CityGeometryOptions = {}): Promise<THREE.BufferGeometry> {
  const it = build(data, opts);
  const slice = opts.sliceMs ?? 6;
  for (;;) {
    const t0 = performance.now();
    for (;;) {
      const r = it.next();
      if (r.done) return r.value;
      if (performance.now() - t0 > slice) break;
    }
    await new Promise<void>((res) => setTimeout(res, 0));
  }
}

/**
 * The city's street lights for night.ts, as x, y, z (ENU) and a colour hint w
 * (below 0.75: 2700-3000 K, the rest 4000 K LED). One for about every fourth
 * low building, in the street on the side toward the overlook, 7 m up: from
 * 3-9 km the street grid is hidden but its lamps are not, and a photo of the
 * city at night is mostly these points. Deterministic (hashed per building).
 */
export function cityStreetLights(data: CityData, eye: Vec3 = OVERLOOK_EYE): Float32Array {
  const { keep } = keepMask(data);
  const r = data.rects;
  const out: number[] = [];
  for (let i = 0; i < r.count; i++) {
    if (!keep[i] || r.height[i] > 40) continue;
    if (hash01(r.cx[i] * 1.37 + 11, r.cy[i] * 0.71 - 5) > 0.26) continue;
    const dx = eye[0] - r.cx[i];
    const dy = eye[1] - r.cy[i];
    const d = Math.hypot(dx, dy) || 1;
    const off = Math.max(r.halfLength[i], r.halfWidth[i]) * 0.7 + 6;
    out.push(r.cx[i] + (dx / d) * off, r.cy[i] + (dy / d) * off, r.ground[i] + 7, hash01(r.cy[i] + 3, r.cx[i] - 7));
  }
  return new Float32Array(out);
}

// ---- the Bay Bridge west span --------------------------------------------------
//
// Two back-to-back suspension bridges (main spans 704 m, side spans 353 m)
// meeting at the concrete Center Anchorage (pier W4), 9.7 km from the overlook
// at bearings 104..118 deg: the left edge of the desktop frame, behind the
// skyline. Positions: OSM ways 432712476..79 (towers W2, W3, W5, W6, height
// 160 m), 236374789 (Center Anchorage, 67 m), 1136339258/9 (piers W1, W7).
// Deck heights and cable sag are approximate (+-10 m, about a pixel at this
// distance). Paint: aluminium grey ("#9aa3a8" works). At night the north-side
// suspenders carry The Bay Lights (white LED strings).

const BB = {
  w1: [37.78637, -122.390542],
  w2: [37.790764, -122.385856],
  w3: [37.7956, -122.380677],
  w4: [37.798119, -122.377877],
  w5: [37.8008, -122.375112],
  w6: [37.805635, -122.369929],
  w7: [37.808179, -122.367179],
} as const;
const bbEnu = (k: keyof typeof BB) => lonLatToEnu(BB[k][1], BB[k][0]);

export type BayBridge = {
  /** towers, portal struts, the Center Anchorage and the deck truss; position + normal, plus aPart (0 steel tower, 1 concrete, 2 deck truss) */
  solid: THREE.BufferGeometry;
  /** main cables and suspenders as line segments (three.js coords): draw with THREE.LineSegments, they are sub-pixel thin */
  cables: THREE.BufferGeometry;
  /** ENU points for night.ts */
  lights: {
    /** red aviation lights on the four tower tops */
    aviation: Vec3[];
    /** The Bay Lights: points along the north-side suspenders, x y z triples */
    bayLights: Float32Array;
    /** roadway lamps along both edges of the upper deck, x y z triples */
    roadway: Float32Array;
  };
};

/** build the Bay Bridge west span (ENU positions from OSM, converted with enuToThree) */
export function buildBayBridge(opts: { curvatureFrom?: Vec3 | null } = {}): BayBridge {
  const P = { w1: bbEnu("w1"), w2: bbEnu("w2"), w3: bbEnu("w3"), w4: bbEnu("w4"), w5: bbEnu("w5"), w6: bbEnu("w6"), w7: bbEnu("w7") };
  const ax0 = P.w1, ax1 = P.w7;
  const len = Math.hypot(ax1[0] - ax0[0], ax1[1] - ax0[1]);
  const along: [number, number] = [(ax1[0] - ax0[0]) / len, (ax1[1] - ax0[1]) / len];
  const across: [number, number] = [along[1], -along[0]]; // to the right of SF->YBI, i.e. south-east side
  const sOf = (p: Vec3) => (p[0] - ax0[0]) * along[0] + (p[1] - ax0[1]) * along[1];
  const S = { w1: 0, w2: sOf(P.w2), w3: sOf(P.w3), w4: sOf(P.w4), w5: sOf(P.w5), w6: sOf(P.w6), w7: len };
  const at = (s: number, n: number, z: number): Vec3 => [ax0[0] + along[0] * s + across[0] * n, ax0[1] + along[1] * s + across[1] * n, z];
  // upper-deck top: rises from the SF side, crowned over each main span (approximate)
  const deckZ = (s: number) => {
    const knots: [number, number][] = [[S.w1 - 200, 40], [S.w1, 52], [S.w2, 64], [(S.w2 + S.w3) / 2, 70], [S.w3, 65], [S.w4, 64], [S.w5, 65], [(S.w5 + S.w6) / 2, 70], [S.w6, 64], [S.w7, 58], [S.w7 + 150, 55]];
    if (s <= knots[0][0]) return knots[0][1];
    for (let i = 1; i < knots.length; i++) if (s <= knots[i][0]) return knots[i - 1][1] + ((knots[i][1] - knots[i - 1][1]) * (s - knots[i - 1][0])) / (knots[i][0] - knots[i - 1][0]);
    return knots[knots.length - 1][1];
  };
  const TOWER = 160;
  const HALF = 10.5; // cable planes ~21 m apart
  const TRUSS = 9.5; // double-deck truss depth

  const pos: number[] = [];
  const nrm: number[] = [];
  const part: number[] = [];
  const curv = opts.curvatureFrom ?? null;
  const put = (p: Vec3, n: Vec3, k: number) => {
    const z = curv ? p[2] - curvatureDrop(Math.hypot(p[0] - curv[0], p[1] - curv[1])) : p[2];
    pos.push(...enuToThree(p[0], p[1], z));
    nrm.push(...enuToThree(n[0], n[1], n[2]));
    part.push(k);
  };
  // an oriented box from s0..s1 along, n0..n1 across, z0..z1 (all 6 faces, two triangles each)
  const box = (s0: number, s1: number, n0: number, n1: number, z0: number, z1: number, k: number) => {
    const c = (s: number, n: number, z: number) => at(s, n, z);
    const A: Vec3 = [along[0], along[1], 0], N: Vec3 = [across[0], across[1], 0];
    const faces: [Vec3, Vec3, Vec3, Vec3, Vec3][] = [
      [c(s0, n1, z0), c(s1, n1, z0), c(s1, n1, z1), c(s0, n1, z1), N],
      [c(s1, n0, z0), c(s0, n0, z0), c(s0, n0, z1), c(s1, n0, z1), [-N[0], -N[1], 0]],
      [c(s1, n1, z0), c(s1, n0, z0), c(s1, n0, z1), c(s1, n1, z1), A],
      [c(s0, n0, z0), c(s0, n1, z0), c(s0, n1, z1), c(s0, n0, z1), [-A[0], -A[1], 0]],
      [c(s0, n1, z1), c(s1, n1, z1), c(s1, n0, z1), c(s0, n0, z1), [0, 0, 1]],
      [c(s0, n0, z0), c(s1, n0, z0), c(s1, n1, z0), c(s0, n1, z0), [0, 0, -1]],
    ];
    for (const [a, b, cc, d, n] of faces) {
      put(a, n, k); put(b, n, k); put(cc, n, k);
      put(a, n, k); put(cc, n, k); put(d, n, k);
    }
  };
  const towerAt = (s: number) => {
    for (const side of [-1, 1]) box(s - 3, s + 3, side * HALF - 2.5, side * HALF + 2.5, 0, TOWER, 0);
    // pier caisson at the waterline
    box(s - 12, s + 12, -HALF - 8, HALF + 8, -2, 8, 1);
    // cross struts: one under the deck, two above, one at the top (the real towers carry X-bracing)
    for (const z of [deckZ(s) - TRUSS - 4, 104, 132, TOWER - 6]) box(s - 2, s + 2, -HALF, HALF, z, z + 5, 0);
  };
  for (const k of ["w2", "w3", "w5", "w6"] as const) towerAt(S[k]);
  // Center Anchorage (W4): concrete, 67 m, wider than the deck
  box(S.w4 - 30, S.w4 + 30, -16, 16, -2, 67, 1);
  // W1 and W7 piers
  box(S.w1 - 6, S.w1 + 6, -HALF - 2, HALF + 2, 0, deckZ(S.w1) - TRUSS, 1);
  box(S.w7 - 6, S.w7 + 6, -HALF - 2, HALF + 2, 0, deckZ(S.w7) - TRUSS, 1);
  // deck truss in 40 m pieces following the profile
  for (let s = S.w1 - 200; s < S.w7 + 150; s += 40) {
    const z = deckZ(s + 20);
    box(s, s + 40.5, -HALF, HALF, z - TRUSS, z, 2);
  }
  const solid = new THREE.BufferGeometry();
  solid.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  solid.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  solid.setAttribute("aPart", new THREE.Float32BufferAttribute(part, 1));
  solid.computeBoundingSphere();
  solid.userData = { kind: "bay-bridge", curvatureBaked: !!curv };

  // cables: parabolic main spans between tower tops; straight-ish backstays to the anchorage and the piers
  const crest = TOWER - 3;
  const cableZ = (s: number): number => {
    const para = (a: number, b: number, za: number, zb: number, low: number) => {
      const t = (s - a) / (b - a);
      const chord = za + (zb - za) * t;
      return chord - 4 * (Math.min(za, zb) - low) * t * (1 - t);
    };
    if (s <= S.w2) return para(S.w1 - 150, S.w2, 45, crest, 40);
    if (s <= S.w3) return para(S.w2, S.w3, crest, crest, deckZ((S.w2 + S.w3) / 2) + 2);
    if (s <= S.w4) return para(S.w3, S.w4, crest, 60, 55);
    if (s <= S.w5) return para(S.w4, S.w5, 60, crest, 55);
    if (s <= S.w6) return para(S.w5, S.w6, crest, crest, deckZ((S.w5 + S.w6) / 2) + 2);
    return para(S.w6, S.w7 + 100, crest, 50, 45);
  };
  const lines: number[] = [];
  const seg = (a: Vec3, b: Vec3) => {
    for (const p of [a, b]) {
      const z = curv ? p[2] - curvatureDrop(Math.hypot(p[0] - curv[0], p[1] - curv[1])) : p[2];
      lines.push(...enuToThree(p[0], p[1], z));
    }
  };
  const bay: number[] = [];
  const road: number[] = [];
  const s0 = S.w1 - 150, s1 = S.w7 + 100;
  for (const side of [-1, 1]) {
    for (let s = s0; s < s1; s += 12) seg(at(s, side * HALF, cableZ(s)), at(Math.min(s + 12, s1), side * HALF, cableZ(Math.min(s + 12, s1))));
    // suspenders every 15.2 m where the cable is above the deck
    for (let s = S.w1; s <= S.w7; s += 15.24) {
      const zc = cableZ(s), zd = deckZ(s);
      if (zc - zd < 2) continue;
      if (Math.abs(s - S.w4) < 32) continue;
      seg(at(s, side * HALF, zd), at(s, side * HALF, zc));
      if (side === -1) for (let z = zd + 2; z < zc; z += 6) bay.push(...at(s, side * HALF - 0.3, z));
    }
  }
  for (let s = S.w1 - 150; s < S.w7 + 100; s += 30) for (const side of [-1, 1]) road.push(...at(s, side * (HALF - 0.5), deckZ(s) + 9));
  const cables = new THREE.BufferGeometry();
  cables.setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
  cables.computeBoundingSphere();
  cables.userData = { kind: "bay-bridge-cables", curvatureBaked: !!curv };
  const aviation: Vec3[] = [];
  for (const k of ["w2", "w3", "w5", "w6"] as const) aviation.push(at(S[k], 0, TOWER + 1.5));
  return { solid, cables, lights: { aviation, bayLights: new Float32Array(bay), roadway: new Float32Array(road) } };
}
