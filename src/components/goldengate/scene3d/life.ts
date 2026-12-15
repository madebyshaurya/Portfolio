// What moves in the scene besides the light, water and traffic, ported from
// ../life.ts into real 3D at true scale:
// - a container ship (294 m Panamax: hull with its red boot-top, container
//   stacks tier by tier, the white deckhouse and funnel) on the deep-water
//   route past the city front, under mid-span and out to sea; a bay-cruise
//   boat that runs out under the bridge and back; sailboats tacking east of
//   the bridge by day. Each lays a wake on the water: the bow wave, the
//   hull's foam, the propeller's churn fading into a long pale scar, and the
//   Kelvin wedge's arms at 19.5 degrees
// - brown pelicans in a loose line gliding low over the strait, Western
//   gulls wheeling in the ridge lift off the overlook; on a click by day a
//   gull sails past where the pointer is
// - meteors: the sporadic rate and the active shower (the Geminids peak on
//   14 December), and one on a click at dusk or night; contrails on some
//   days; the landing lights of the arrivals over the East Bay at night
// - rain and snow: what a phone records of the drops and flakes in the first
//   twenty metres (rain: faint streaks whose contrast is the drop's
//   time-averaged coverage of a pixel, visible against the water and the
//   land, invisible against the sky; snow: soft flakes)
// Everything that is scheduled is a pure function of the simulated instant
// (slots and hashes), so ?at= previews repeat; the click events run on real
// time. Per-frame work fills small preallocated buffers.

import * as THREE from "three";
import { enu, julian } from "../astro";
import { ATMOS_GLSL, CURVE_VERTEX_GLSL, NOISE_GLSL, type SharedUniforms } from "./atmosphere.glsl";
import { lonLatToEnu, type Vec3 } from "./geo";
import { SPRITE_FRAG, SPRITE_KIND, SPRITE_VERT } from "./night";

export type LifeEvent = "meteor" | "gull";

/** what the light and the weather allow, set by the renderer whenever it updates the light */
export type LifeConditions = {
  sunAlt: number;
  /** 0..1 */
  rain: number;
  snow: number;
  storm: number;
  /** Karl, 0..1 */
  fog: number;
  /** the overcast, 0..1 */
  overcast: number;
  windMph: number;
  /** meteorological "from" bearing (deg) */
  windDeg: number;
  /** San Francisco hour, 0..24, at the instant `ms` */
  hour: number;
  ms: number;
  weekend: boolean;
};

export type Life = {
  /** ships, boats, birds and the streaks in the sky: drawn in the main and the reflection passes */
  group: THREE.Group;
  /** the wakes on the water: main pass only (layer 1), before the fog */
  wakes: THREE.Mesh;
  /** rain and snow: main pass only, after the fog (the renderer hides it for the reflection) */
  precip: THREE.Group;
  /** moving point lights (ships, aircraft): the renderer draws them with the other light sprites */
  lights: THREE.Points;
  setConditions: (c: LifeConditions) => void;
  /** every frame: the simulated instant (ms), performance.now() (-1 for a still), the main camera */
  update: (ms: number, nowPerf: number, camera: THREE.PerspectiveCamera) => void;
  /** the click: normalised screen position (-1..1), whether it is dusk or night */
  spawn: (nx: number, ny: number, night: boolean, nowPerf: number) => LifeEvent | null;
  dispose: () => void;
};

export type LifeOptions = {
  /** ground height (m above MSL) at an ENU point */
  groundZ: (x: number, y: number) => number;
  /** the light sprites' per-kind levels (night.ts), shared so ship lights come on with the bridge's */
  kinds: THREE.IUniform<THREE.Vector4>;
  fogHalo: THREE.IUniform<number>;
};

const D2R = Math.PI / 180;
const G = 9.81;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** a repeatable random number in [0, 1) for a slot and a channel */
function hash(a: number, b = 0) {
  const x = Math.sin(a * 127.1 + b * 311.7 + 74.7) * 43758.5453;
  return x - Math.floor(x);
}
const srgb = (hex: string): [number, number, number] => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};

// ---- paths on the water ------------------------------------------------------------

type Path = { x: Float64Array; y: Float64Array; s: Float64Array; total: number };
const ll = (lat: number, lon: number): [number, number] => {
  const p = lonLatToEnu(lon, lat);
  return [p[0], p[1]];
};
/** a polyline through lat/lon points, rounded (Chaikin) and resampled every ~20 m */
function makePath(pts: Array<[number, number]>): Path {
  let p = pts.map(([la, lo]) => ll(la, lo));
  for (let it = 0; it < 4; it++) {
    const q: Array<[number, number]> = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1];
      q.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    q.push(p[p.length - 1]);
    p = q;
  }
  const xs: number[] = [], ys: number[] = [], ss: number[] = [];
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    if (i > 0) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    xs.push(p[i][0]);
    ys.push(p[i][1]);
    ss.push(s);
  }
  return { x: Float64Array.from(xs), y: Float64Array.from(ys), s: Float64Array.from(ss), total: s };
}
type Along = { x: number; y: number; dx: number; dy: number };
/** the point at distance d along a path (clamped), and the unit tangent in the direction of increasing d */
function along(p: Path, d: number, out: Along) {
  const n = p.s.length;
  d = Math.max(0, Math.min(p.total, d));
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (p.s[m] <= d) lo = m;
    else hi = m;
  }
  const l = p.s[hi] - p.s[lo] || 1;
  const u = (d - p.s[lo]) / l;
  out.x = p.x[lo] + (p.x[hi] - p.x[lo]) * u;
  out.y = p.y[lo] + (p.y[hi] - p.y[lo]) * u;
  out.dx = (p.x[hi] - p.x[lo]) / l;
  out.dy = (p.y[hi] - p.y[lo]) / l;
  return out;
}

// The deep-water route: from off the Embarcadero past the city front, under mid-span (a little south of
// the centre, over the channel), out past Point Bonita. Written bay to sea.
const SHIP_PATH = makePath([
  [37.8135, -122.368], [37.8105, -122.405], [37.8098, -122.432], [37.8128, -122.459], [37.8172, -122.4752],
  [37.8186, -122.4800], [37.8160, -122.4950], [37.8070, -122.5200], [37.7960, -122.5480], [37.7800, -122.5900],
]);
// A bay cruise (Pier 39): along the city front, out under the south half of the span, a turn off
// Kirby Cove, back in under the north half past Lime Point, home
const CRUISE_PATH = makePath([
  [37.8110, -122.4090], [37.8104, -122.4400], [37.8150, -122.4660], [37.8170, -122.4778], [37.8188, -122.4880],
  [37.8228, -122.4935], [37.8262, -122.4878], [37.8236, -122.4796], [37.8212, -122.4660], [37.8160, -122.4400], [37.8118, -122.4100],
]);
// Sailboats beating to windward in the strait east of the bridge (tracks they tack along)
const SAIL_TRACKS = [
  { a: ll(37.8135, -122.4640), b: ll(37.8205, -122.4505), speed: 2.8, phase: 0.22 },
  { a: ll(37.8180, -122.4720), b: ll(37.8122, -122.4570), speed: 2.4, phase: 0.61 },
  { a: ll(37.8095, -122.4490), b: ll(37.8170, -122.4330), speed: 3.0, phase: 0.42 },
  { a: ll(37.8230, -122.4600), b: ll(37.8160, -122.4440), speed: 2.6, phase: 0.83 },
].map((t) => {
  const dx = t.b[0] - t.a[0], dy = t.b[1] - t.a[1];
  const len = Math.hypot(dx, dy);
  return { ...t, len, ux: dx / len, uy: dy / len };
});

// ---- solid things: a box builder -----------------------------------------------------

/** albedo codes (aAlb.r < 0) the fragment shader paints itself */
const CODE = { hull: -1, container: -2, house: -3, cabin: -4, cruiseHull: -5 } as const;

class Builder {
  pos: number[] = [];
  nor: number[] = [];
  alb: number[] = [];
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, n: Vec3, al: [number, number, number, number]) {
    for (const p of [a, b, c, a, c, d]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0], n[1], n[2]);
      this.alb.push(al[0], al[1], al[2], al[3]);
    }
  }
  tri(a: Vec3, b: Vec3, c: Vec3, al: [number, number, number, number]) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0] / l, n[1] / l, n[2] / l);
      this.alb.push(al[0], al[1], al[2], al[3]);
    }
  }
  /** an axis-aligned box in the vessel's frame (x forward, y up, z starboard), no bottom */
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, al: [number, number, number, number]) {
    this.quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [0, 1, 0], al);
    this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0], al);
    this.quad([x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], [-1, 0, 0], al);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], al);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], al);
  }
  /** a hull: plan half-widths hw(x) from stern to stem, sides from y0 to y1, a deck on top */
  hull(L: number, hw: (x: number) => number, y0: number, y1: (x: number) => number, side: [number, number, number, number], deck: [number, number, number, number], n = 40) {
    const xs: number[] = [];
    for (let i = 0; i <= n; i++) xs.push(-L / 2 + (L * i) / n);
    for (let i = 0; i < n; i++) {
      const xa = xs[i], xb = xs[i + 1];
      const za = hw(xa), zb = hw(xb);
      const ya = y1(xa), yb = y1(xb);
      // starboard (+z) and port: outward normals from the plan's slope
      const dz = zb - za, dx = xb - xa, l = Math.hypot(dx, dz) || 1;
      this.quad([xa, y0, za], [xb, y0, zb], [xb, yb, zb], [xa, ya, za], [-dz / l, 0, dx / l], side);
      this.quad([xb, y0, -zb], [xa, y0, -za], [xa, ya, -za], [xb, yb, -zb], [-dz / l, 0, -dx / l], side);
      this.quad([xa, ya, -za], [xa, ya, za], [xb, yb, zb], [xb, yb, -zb], [0, 1, 0], deck);
    }
    const z0 = hw(xs[0]);
    this.quad([xs[0], y0, -z0], [xs[0], y0, z0], [xs[0], y1(xs[0]), z0], [xs[0], y1(xs[0]), -z0], [-1, 0, 0], side);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("aAlb", new THREE.Float32BufferAttribute(this.alb, 4));
    g.computeBoundingSphere();
    return g;
  }
}

/** the container ship's dimensions (m): a Panamax, the common size at Oakland */
const SHIP = { L: 294, B: 32.3, F: 10.5 };
type LocalLight = { p: Vec3; col: [number, number, number]; size: number; side?: number };

function buildShip(): { geo: THREE.BufferGeometry; lights: LocalLight[] } {
  const { L, B, F } = SHIP;
  const b = new Builder();
  const hw = (x: number) => {
    const u = (x + L / 2) / L; // 0 stern .. 1 stem
    if (u > 0.8) return (B / 2) * Math.sqrt(Math.max(0, 1 - ((u - 0.8) / 0.2) ** 2)) + 0.3;
    if (u < 0.05) return (B / 2) * (0.82 + 0.18 * Math.sqrt(u / 0.05));
    return B / 2;
  };
  // the sheer rises to the forecastle
  const top = (x: number) => F + 2.6 * smooth(0.3 * L, 0.48 * L, x);
  b.hull(L, hw, -1.5, top, [CODE.hull, 0, 0, 0], [0.16, 0.17, 0.15, 0], 48);
  // container stacks: 40 ft bays from just ahead of the deckhouse to the forecastle, 12 rows
  const rows = 12, rowW = 2.5, x0 = -0.3 * L, x1 = 0.34 * L, bay = 12.9;
  let k = 0;
  for (let x = x0; x + bay <= x1; x += bay) {
    const bi = Math.round((x - x0) / bay);
    // tiers on deck: 4-6, lower toward the bow where the line of sight from the bridge must clear
    const ahead = (x - x0) / (x1 - x0);
    const base = 4 + Math.round(2 * hash(bi, 3)) - (ahead > 0.85 ? 2 : ahead > 0.7 ? 1 : 0);
    // the hull narrows under the forward bays: drop the outer rows there
    const half = hw(x + bay) - 0.6;
    for (let r = 0; r < rows; r++) {
      const z0 = -rows * rowW * 0.5 + r * rowW;
      if (Math.abs(z0) > half || Math.abs(z0 + rowW) > half) continue;
      const tiers = Math.max(0, base - (hash(bi * 13 + r, 5) < 0.12 ? 1 + Math.floor(3 * hash(bi, r)) : 0));
      if (tiers === 0) continue;
      const yb = top(x) + 0.4;
      b.box(x + 0.25, x + bay - 0.25, yb, yb + tiers * 2.59, z0 + 0.04, z0 + rowW - 0.04, [CODE.container, 0, (k++ * 0.6180339) % 1, yb]);
    }
  }
  // the deckhouse (white, eight decks of windows), the wheelhouse with its wings, the funnel
  const hx0 = -0.37 * L, hx1 = -0.315 * L;
  b.box(hx0, hx1, F, F + 21, -B / 2 + 1.5, B / 2 - 1.5, [CODE.house, 0, 0.55, F]);
  b.box(hx0 + 4, hx1, F + 21, F + 24.5, -B / 2 - 0.5, B / 2 + 0.5, [CODE.house, 0, 1, F + 21]);
  b.box(-0.42 * L, -0.39 * L, F, F + 27, -4.5, 4.5, [0.55, 0.56, 0.55, 0]);
  b.box(-0.42 * L, -0.39 * L, F + 27, F + 30, -4.5, 4.5, [0.02, 0.02, 0.02, 0]);
  // aft mooring deck, the fore mast
  b.box(-L / 2 + 2, hx0 - 6, F, F + 2.4, -B / 2 + 2, B / 2 - 2, [0.42, 0.4, 0.36, 0]);
  b.box(0.44 * L, 0.44 * L + 1, top(0.44 * L), top(0.44 * L) + 14, -0.5, 0.5, [0.6, 0.55, 0.3, 0]);
  const lights: LocalLight[] = [
    // masthead lights (forward low, aft high), side lights at the bridge wings, stern light
    { p: [0.44 * L, top(0.44 * L) + 14.5, 0], col: [1, 0.95, 0.85], size: 0.4 },
    { p: [hx0 + 6, F + 32, 0], col: [1, 0.95, 0.85], size: 0.4 },
    { p: [hx0 + 6, F + 23.5, B / 2 + 0.6], col: [0.1, 1, 0.45], size: 0.4, side: 1 },
    { p: [hx0 + 6, F + 23.5, -B / 2 - 0.6], col: [1, 0.06, 0.03], size: 0.4, side: -1 },
    { p: [-L / 2 + 1, F + 3, 0], col: [1, 0.95, 0.85], size: 0.4 },
    // deck floods on the house front and the mooring decks (warm, sodium and halogen)
    { p: [hx1 + 0.5, F + 20, -8], col: [1, 0.72, 0.42], size: 1.2 },
    { p: [hx1 + 0.5, F + 20, 8], col: [1, 0.72, 0.42], size: 1.2 },
    { p: [-L / 2 + 6, F + 6, 0], col: [1, 0.85, 0.62], size: 1.2 },
    { p: [0.45 * L, top(0.45 * L) + 5, 0], col: [1, 0.85, 0.62], size: 1.2 },
  ];
  return { geo: b.geometry(), lights };
}

const CRUISE = { L: 38, B: 10 };
function buildCruise(): { geo: THREE.BufferGeometry; lights: LocalLight[] } {
  const { L, B } = CRUISE;
  const b = new Builder();
  const hw = (x: number) => {
    const u = (x + L / 2) / L;
    return u > 0.7 ? (B / 2) * Math.sqrt(Math.max(0, 1 - ((u - 0.7) / 0.3) ** 2)) + 0.15 : B / 2;
  };
  b.hull(L, hw, -1, (x) => 2.6 + 0.6 * smooth(0.25 * L, 0.5 * L, x), [CODE.cruiseHull, 0, 0, 0], [0.5, 0.5, 0.48, 0], 24);
  // two enclosed decks and an open top deck with a small wheelhouse
  b.box(-0.42 * L, 0.3 * L, 2.6, 5.2, -B / 2 + 0.3, B / 2 - 0.3, [CODE.cabin, 0, 0, 2.6]);
  b.box(-0.3 * L, 0.18 * L, 5.2, 7.8, -B / 2 + 0.7, B / 2 - 0.7, [CODE.cabin, 0, 0, 5.2]);
  b.box(0.05 * L, 0.17 * L, 7.8, 10.0, -2, 2, [CODE.cabin, 0, 0, 7.8]);
  b.box(0.1 * L, 0.12 * L, 10, 13, -0.15, 0.15, [0.6, 0.6, 0.6, 0]);
  const lights: LocalLight[] = [
    { p: [0.11 * L, 13.3, 0], col: [1, 0.95, 0.85], size: 0.3 },
    { p: [0.16 * L, 9.6, 2.1], col: [0.1, 1, 0.45], size: 0.3, side: 1 },
    { p: [0.16 * L, 9.6, -2.1], col: [1, 0.06, 0.03], size: 0.3, side: -1 },
    { p: [-L / 2, 3.5, 0], col: [1, 0.95, 0.85], size: 0.3 },
  ];
  return { geo: b.geometry(), lights };
}

/** a ~35 ft sloop: hull, cabin top, mast, the mainsail and the jib (sails to starboard; mirrored for a port tack) */
function buildSloop(): THREE.BufferGeometry {
  const b = new Builder();
  const L = 10.6, B = 3.4;
  const hw = (x: number) => {
    const u = (x + L / 2) / L;
    return u > 0.55 ? (B / 2) * Math.sqrt(Math.max(0, 1 - ((u - 0.55) / 0.45) ** 2)) + 0.05 : (B / 2) * (0.75 + 0.25 * Math.sqrt(u / 0.55));
  };
  b.hull(L, hw, -0.6, () => 1.1, [0.72, 0.72, 0.7, 0], [0.55, 0.54, 0.5, 0], 16);
  b.box(-1.8, 1.4, 1.1, 1.7, -1.0, 1.0, [0.7, 0.7, 0.68, 0]);
  b.box(0.9, 1.05, 1.1, 15.2, -0.07, 0.07, [0.6, 0.6, 0.62, 0]);
  const sail: [number, number, number, number] = [0.82, 0.8, 0.74, 1]; // (w 1: thin, lets light through)
  // mainsail: luff up the mast, foot along the boom eased ~18 degrees to starboard
  const ease = 18 * D2R;
  const boomL = 4.6;
  const clew: Vec3 = [1.0 - boomL * Math.cos(ease), 2.0, boomL * Math.sin(ease)];
  b.tri([1.0, 2.0, 0], clew, [1.0, 14.9, 0], sail);
  // jib: tack at the stem, head high on the mast, clew trimmed in to starboard
  const clewJ: Vec3 = [1.6, 1.5, 1.0];
  b.tri([L / 2 - 0.2, 1.3, 0], clewJ, [1.05, 13.0, 0], sail);
  return b.geometry();
}

// ---- birds ---------------------------------------------------------------------------

type Rgb = [number, number, number];
type Species = { span: number; body: number; chord: number; albedo: Rgb; tip: Rgb; bodyAlb: Rgb; hz: number; a1: number; a2: number; g1: number; g2: number; sweep: number; top?: Rgb; topTip?: Rgb };
// Western gull, brown pelican (the old scene's flight models). A gull overhead shows its white underwing
// and body, the outer wing (the primaries) a dark grey from below (a mid grey all over read as a dark
// paper dart against the sky). Seen from above (from the overlook, over the water) its wings are the
// Western gull's dark slate mantle with black tips around the white body.
const GULL: Species = { span: 1.4, body: 0.58, chord: 0.19, albedo: [0.7, 0.71, 0.73], tip: [0.26, 0.26, 0.28], bodyAlb: [0.84, 0.84, 0.85], hz: 2.8, a1: 0.48, a2: 0.62, g1: 0.14, g2: -0.22, sweep: 0.12, top: [0.2, 0.21, 0.23], topTip: [0.035, 0.035, 0.04] };
const PELICAN: Species = { span: 2.15, body: 0.78, chord: 0.2, albedo: [0.11, 0.1, 0.09], tip: [0.07, 0.065, 0.06], bodyAlb: [0.12, 0.11, 0.1], hz: 1.75, a1: 0.52, a2: 0.68, g1: 0.4, g2: 0.14, sweep: 0.18 };

/** flap phase in a flap-and-glide cycle, or NaN while gliding */
function flapGlide(t: number, hz: number, beats: number, cycle: number) {
  const c = ((t % cycle) + cycle) % cycle;
  return c < beats / hz ? c * hz * 2 * Math.PI : NaN;
}

const MAX_BIRDS = 24;
const BIRD_TRIS = 10;

// ---- meteors -------------------------------------------------------------------------

const SHOWERS = [
  { name: "Quadrantids", m: 1, d: 4, h: 3, zhr: 110, ra: 15.3, dec: 49.5, before: 0.6, after: 0.4 },
  { name: "Lyrids", m: 4, d: 22, h: 12, zhr: 18, ra: 18.07, dec: 34, before: 1.2, after: 1.0 },
  { name: "Eta Aquariids", m: 5, d: 6, h: 6, zhr: 50, ra: 22.53, dec: -1, before: 4, after: 3 },
  { name: "Perseids", m: 8, d: 13, h: 1, zhr: 100, ra: 3.2, dec: 58, before: 3.5, after: 1.5 },
  { name: "Orionids", m: 10, d: 21, h: 12, zhr: 20, ra: 6.33, dec: 16, before: 3, after: 3 },
  { name: "Leonids", m: 11, d: 17, h: 12, zhr: 15, ra: 10.2, dec: 22, before: 1.2, after: 1.2 },
  { name: "Geminids", m: 12, d: 14, h: 7, zhr: 150, ra: 7.47, dec: 32.2, before: 2.2, after: 0.75 },
];
function radiantDir(raH: number, dec: number, ms: number): Vec3 {
  const jd = julian(ms);
  const gmst = (280.46061837 + 360.98564736629 * (jd - 2451545)) % 360;
  const lat = 37.82, lon = -122.48;
  const ha = (gmst + lon - raH * 15) * D2R;
  const sd = Math.sin(dec * D2R), cd = Math.cos(dec * D2R), sl = Math.sin(lat * D2R), cl = Math.cos(lat * D2R);
  const alt = Math.asin(sl * sd + cl * cd * Math.cos(ha));
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * sl - Math.tan(dec * D2R) * cl) + Math.PI;
  return enu(az / D2R, alt / D2R);
}
let showerHour = -1;
let showerNow: { s: (typeof SHOWERS)[number]; act: number } | null = null;
function activeShower(ms: number) {
  const hr = Math.floor(ms / 3600e3);
  if (hr === showerHour) return showerNow;
  showerHour = hr;
  const y = new Date(ms).getUTCFullYear();
  let best: { s: (typeof SHOWERS)[number]; act: number } | null = null;
  for (let dy = -1; dy <= 1; dy++) {
    for (const s of SHOWERS) {
      const days = (ms - Date.UTC(y + dy, s.m - 1, s.d, s.h)) / 86400e3;
      const act = Math.exp(-Math.abs(days) / (days < 0 ? s.before : s.after));
      if (act > 0.02 && (!best || act * s.zhr > best.act * best.s.zhr)) best = { s, act };
    }
  }
  showerNow = best;
  return best;
}
/** Kasten and Young's air mass */
function airmass(sinAlt: number) {
  const alt = Math.asin(Math.max(-0.02, Math.min(1, sinAlt))) / D2R;
  return 1 / (Math.max(sinAlt, -0.02) + 0.50572 * Math.pow(Math.max(alt + 6.07995, 0.1), -1.6364));
}

// arrival streams over the East Bay at night: SFO's from the north and Oakland's (ENU, m)
const at3 = (lat: number, lon: number, z: number): Vec3 => {
  const p = lonLatToEnu(lon, lat, z);
  return [p[0], p[1], z];
};
const ROUTES = [
  { a: at3(37.97, -122.33, 3300), b: at3(37.66, -122.18, 1900), speed: 115, every: 150, p: 0.8 },
  { a: at3(38.02, -122.21, 1700), b: at3(37.76, -122.235, 650), speed: 85, every: 260, p: 0.6 },
  { a: at3(37.66, -122.36, 900), b: at3(37.98, -122.25, 3600), speed: 120, every: 330, p: 0.45 },
].map((r) => {
  const dx = r.b[0] - r.a[0], dy = r.b[1] - r.a[1], dz = r.b[2] - r.a[2];
  const hl = Math.hypot(dx, dy) || 1;
  return { ...r, dur: Math.hypot(dx, dy, dz) / r.speed, hx: dx / hl, hy: dy / hl };
});

// ---- shaders -------------------------------------------------------------------------

const PALETTE = ["#8a3d2e", "#8a3d2e", "#6c2c26", "#2f5b86", "#2f5b86", "#5b8aaa", "#8b8f91", "#8b8f91", "#cfcfc8", "#cfcfc8", "#2f6448", "#b8692f", "#3b4656", "#953a66", "#77583e", "#c0a043"].map(srgb);

const SOLID_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
${CURVE_VERTEX_GLSL}
uniform vec3 uEye;
attribute vec4 aAlb;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec4 vAlb;
varying vec3 vLocal;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  wp.y -= ggDropV(wp.xyz, uEye);
  vWorld = wp.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vAlb = aAlb;
  vLocal = position;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const SOLID_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE_GLSL}
${ATMOS_GLSL}
uniform vec3 uHull;
uniform vec3 uWin;      // a lit window's radiance
uniform float uLitShare;
const vec3 GG_PAL[${PALETTE.length}] = vec3[${PALETTE.length}](${PALETTE.map((c) => `vec3(${c.map((v) => v.toFixed(4)).join(", ")})`).join(", ")});
varying vec3 vWorld;
varying vec3 vNormal;
varying vec4 vAlb;
varying vec3 vLocal;
void main() {
  #include <logdepthbuf_fragment>
  ggClip(vWorld);
  vec3 n = normalize(vNormal);
  vec3 V = normalize(uEye - vWorld);
  // sails and wings are seen from both sides
  if (dot(n, V) < 0.0) n = -n;
  vec3 alb = vAlb.rgb;
  vec3 emit = vec3(0.0);
  float gloss = 0.15;
  bool side = abs(n.y) < 0.5;
  float y = vLocal.y;
  if (vAlb.r < -0.5) {
    int code = int(-vAlb.r + 0.5);
    if (code == 1) {
      // the hull: the red boot-top at the waterline, the paint above, a paler sheer line at the bulwark
      alb = y < 0.9 ? vec3(0.21, 0.035, 0.03) : uHull;
      if (y > 9.9 && y < 10.5 && side) alb = uHull * 1.6 + 0.02;
      gloss = 0.3;
    } else if (code == 2) {
      // a container stack, box by box: each its own company colour, the gaps between tiers dark
      float tz = (y - vAlb.w) / 2.59;
      float tier = floor(tz);
      float hcol = ggHash12(vec2(vAlb.b * 97.0 + floor(vLocal.z / 2.5) * 3.1, tier * 7.7 + floor(vLocal.x / 12.9) * 1.3));
      alb = GG_PAL[int(hcol * ${PALETTE.length}.0) % ${PALETTE.length}];
      alb *= 0.8 + 0.35 * ggHash12(vec2(hcol * 31.0, tier));
      // weathered paint seen through a few km of air: a little greyed
      alb = mix(alb, vec3(dot(alb, vec3(0.33))), 0.3);
      float gap = side ? smoothstep(0.08, 0.0, fract(tz)) * 0.5 : 0.0;
      // corrugation and end doors read as a faint ribbing on the long faces
      alb *= 1.0 - gap;
    } else if (code == 3 || code == 4) {
      // white superstructure with rows of windows; at night a share of them lit
      float floorH = code == 3 ? 2.8 : 2.6;
      float fz = (y - vAlb.w) / floorH;
      float band = code == 3 ? step(0.42, fract(fz)) * step(fract(fz), 0.78) : step(0.3, fract(fz)) * step(fract(fz), 0.82);
      if (code == 3 && vAlb.b < 0.99) band *= step(0.5, fract((vLocal.x + vLocal.z) / 1.7));
      alb = vec3(0.68, 0.68, 0.65);
      if (side && band > 0.5) {
        alb = vec3(0.03, 0.035, 0.04);
        gloss = 1.0;
        float h = ggHash12(vec2(floor(fz) * 3.7 + vAlb.b * 11.0, floor((vLocal.x + vLocal.z) / 3.4)));
        if (h < (code == 4 ? 0.85 : uLitShare)) emit = uWin * (0.6 + 0.8 * h);
      }
    } else if (code == 5) {
      // the cruise boat's hull: white, a navy stripe, dark at the waterline
      alb = y < 0.4 ? vec3(0.05) : (y > 1.5 && y < 2.05) ? vec3(0.03, 0.06, 0.2) : vec3(0.7, 0.7, 0.68);
      gloss = 0.4;
    }
  }
  float sh = ggShadow(vWorld, n);
  vec3 col = alb / GG_PI * ggDirect(n, sh) + alb * ggAmbient(n);
  // a thin surface (sail cloth, a bird's wing; aAlb.w 1) lets through some of the light on its far side:
  // a gull overhead reads pale against the sky, not as a black dart
  if (vAlb.r >= 0.0 && vAlb.w > 0.5) col += alb * (ggDirect(-n, sh) / GG_PI * 0.35 + ggAmbient(-n) * 0.45);
  vec3 R = reflect(-V, n);
  float F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  col += ggSky(normalize(vec3(R.x, max(R.y, 0.02), R.z))) * F * gloss * 0.25;
  col += emit;
  col = ggAtmos(col, vWorld, ggIgn(gl_FragCoord.xy));
  gl_FragColor = ggOut(col, 1.0);
}
`;

const WAKE_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
${CURVE_VERTEX_GLSL}
uniform vec3 uEye;
attribute vec4 aWake;   // x: metres behind the stem, y: metres to starboard, z: beam, w: length
attribute vec4 aWake2;  // x: strength 0..1, y: speed (m/s), z: seed
varying vec3 vWorld;
varying vec4 vW;
varying vec4 vW2;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  wp.y -= ggDropV(wp.xyz, uEye);
  vWorld = wp.xyz;
  vW = aWake;
  vW2 = aWake2;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const WAKE_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE_GLSL}
${ATMOS_GLSL}
varying vec3 vWorld;
varying vec4 vW;
varying vec4 vW2;
void main() {
  #include <logdepthbuf_fragment>
  float k = vW2.x;
  if (k <= 0.0) discard;
  float xb = vW.x, nn = abs(vW.y), B = vW.z, L = vW.w;
  float hb = 0.5 * B;
  float sp = clamp(vW2.y / 7.0, 0.25, 1.4);
  float dist = length(vWorld - uEye);
  // the bow cushion and the foam the hull sheds down its sides, spreading as it runs aft
  float bow = exp(-abs(xb + 0.04 * L) / (0.03 * L + 1.0)) * exp(-nn / (0.35 * B)) * sp;
  float side = 0.0;
  if (xb > -0.05 * L && xb < 1.15 * L) {
    float hh = hb * sqrt(clamp(xb / (0.2 * L), 0.0, 1.0));
    float d = nn - hh;
    float w = 0.04 * B + 0.025 * max(xb, 0.0) * sp;
    side = smoothstep(-0.5, 0.3, d) * exp(-max(d, 0.0) / w) * mix(0.9, 0.3, smoothstep(0.0, L, xb)) * sp;
  }
  // behind the stern: the propeller's churn, white at first, then a long pale scar
  float xs = xb - L;
  float stern = 0.0;
  if (xs > -0.05 * L) {
    float xp = max(xs, 0.0);
    float hw = hb * (0.7 + 2.2 * (1.0 - exp(-xp / (3.0 * L + 60.0))));
    float core = smoothstep(hw, hw * 0.2, nn);
    float churn = exp(-xp / (0.5 * L + 60.0 * sp));
    // (the scar is smoother water more than foam: faint, and broken up farther back)
    float scar = 0.05 * exp(-xp / (3.0 * L + 150.0));
    stern = core * (churn * sp * 0.9 + scar);
  }
  // the Kelvin wedge: breaking crests near the hull, a faint line farther out
  float arm = 0.3535 * max(xb, 0.0) + hb;
  float aw = 0.06 * B + 0.012 * xb + 0.6;
  float kel = exp(-pow((nn - arm) / aw, 2.0)) * exp(-max(xb, 0.0) / (1.6 * L * sp + 30.0)) * 0.16 * sp * smoothstep(0.0, 0.15 * L, xb);
  // foam texture, smoothing to its mean where a pixel spans its cells
  vec2 q = vec2(xb / (0.025 * L + 1.5), vW.y / (0.012 * L + 0.8)) + vW2.z * 17.0;
  float tex = ggNoise(q) * 0.6 + ggNoise(q * 2.7 + 3.1) * 0.4;
  tex = mix(tex, 0.5, smoothstep(600.0, 3000.0, dist));
  float patchy = smoothstep(0.25, 0.75, tex);
  float foam = clamp((side + bow) * (0.55 + 0.9 * tex) + stern * mix(0.45 + 1.1 * tex, 1.6 * patchy, smoothstep(0.0, 2.0 * L, xs)) + kel * (0.4 + 1.2 * tex), 0.0, 0.95) * k;
  if (foam < 0.003) discard;
  vec3 up = vec3(0.0, 1.0, 0.0);
  float sh = ggShadow(vWorld, up);
  vec3 col = 0.75 * (ggDirect(up, sh) / GG_PI + ggAmbient(up));
  col = ggAerial(col, vWorld);
  gl_FragColor = ggOut(col, foam);
}
`;

const SKY_VERT = /* glsl */ `
uniform vec3 uEye;
uniform float uExposure;
attribute vec3 aCol;
attribute float aAcross;
varying vec3 vCol;
varying float vAcross;
void main() {
  vec3 dir = normalize(position);
  gl_Position = projectionMatrix * viewMatrix * vec4(uEye + dir * 60000.0, 1.0);
  gl_Position.z = 0.0;
  vCol = aCol * uExposure;
  vAcross = aAcross;
}
`;
const SKY_FRAG = /* glsl */ `
uniform float uEnc;
varying vec3 vCol;
varying float vAcross;
void main() {
  vec3 c = vCol * exp(-vAcross * vAcross * 2.2);
  if (uEnc > 0.5) c = c / (1.0 + c);
  gl_FragColor = vec4(c, 0.0);
}
`;

// rain and snow: placed in the view's first ~24 m, each drop in its own column falling through it
const PRECIP_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform vec3 uEye;
uniform float uTime;
uniform float uExposure;
uniform float uViewportH;
uniform vec3 uSkyUp;
uniform vec3 uSkyHor;
uniform vec3 uCamF;
uniform vec3 uCamR;
uniform vec2 uTan;
uniform vec4 uP;      // x: amount 0..1, y: shutter (s), z: size scale, w: share of the drops drawn
uniform vec3 uWind;   // the wind (m/s, world)
uniform float uSnow;  // 0 rain (lines), 1 snow (points)
attribute vec4 aSeed;
attribute float aEnd;
varying vec4 vCol;
void main() {
  gl_PointSize = 1.0;
  vCol = vec4(0.0);
  // (snow draws each line's two ends as two flakes: a reshuffled seed for the second)
  vec4 seed = uSnow > 0.5 && aEnd > 0.5 ? fract(aSeed.yzxw * 1.618034 + 0.3713) : aSeed;
  if (seed.w > uP.w) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  // (weighted toward the lens, where a drop or a flake is more than a speck: what a photograph shows)
  float d0 = 1.6, d1 = uSnow > 0.5 ? 16.0 : 22.0;
  float d = d0 + (d1 - d0) * pow(seed.x, uSnow > 0.5 ? 1.6 : 1.7);
  // rain: 0.6-2.6 mm drops at their terminal speed; snow: 4-14 mm flakes at ~1 m/s, swaying (snow at sea level
  // by the Gate falls near 0 C: wet, clumped aggregates, the big soft flakes of a photograph)
  float diam = uSnow > 0.5 ? (4.0 + 10.0 * seed.y * seed.y) : uP.z * (0.6 + 2.0 * seed.y * seed.y);
  float vt = uSnow > 0.5 ? 0.8 + 0.5 * seed.y : clamp(9.65 - 10.3 * exp(-0.6 * diam), 1.0, 9.2);
  vec3 vel = vec3(uWind.x, -vt, uWind.z);
  if (uSnow > 0.5) vel.xz += 0.5 * vec2(sin(uTime * 1.3 + seed.z * 40.0), cos(uTime * 1.1 + seed.y * 30.0));
  float hc = 2.4 * d * uTan.y + 3.0;
  float wc = 2.4 * d * uTan.x + 3.0;
  float fy = fract(seed.z + uTime * vt / hc);
  float wa = dot(uWind, uCamR);
  float ux = fract(fract(seed.y * 13.37 + seed.z * 7.13) + uTime * wa / wc) - 0.5;
  vec3 f = normalize(vec3(uCamF.x, 0.0, uCamF.z));
  vec3 p = uEye + f * d + uCamR * (ux * wc) + vec3(0.0, (0.5 - fy) * hc + uCamF.y * d, 0.0);
  float pxAng = 2.0 / (projectionMatrix[1][1] * uViewportH);
  float px = d * pxAng;
  float sizePx = diam * 1e-3 / px;
  float sp = length(vel);
  float lenPx = sp * uP.y / px;
  // a drop shows the sky around it (a ball lens): about the mean sky radiance, plus the lamps at night
  // (it catches the bright overcast overhead: a flake, lit from above, about as bright as the zenith)
  vec3 rad = uSnow > 0.5 ? uSkyUp * 1.35 + uSkyHor * 0.2 : 0.6 * uSkyUp + 0.5 * uSkyHor;
  float a;
  if (uSnow > 0.5) {
    // a soft flake: its area spread over the drawn disc; the nearest go soft (out of focus)
    float dpx = max(sizePx, 1.6) + max(0.0, 3.0 - d) * 1.4;
    gl_PointSize = dpx;
    a = min(1.0, 2.0 * sizePx * sizePx / (dpx * dpx));
  } else {
    // time-averaged coverage of a pixel by a moving drop: size^2 / streak length (with a little gain: the
    // drops that catch a bright patch of sky)
    a = min(0.3, 24.0 * sizePx * sizePx / max(lenPx, 1.0));
    p -= vel * (uP.y * aEnd * (lenPx < 1.2 ? 1.2 / max(lenPx, 1e-3) : 1.0));
  }
  a *= uP.x * smoothstep(d0, d0 + 1.2, d);
  vCol = vec4(rad * uExposure, a);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  #include <logdepthbuf_vertex>
}
`;
const PRECIP_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uEnc;
uniform float uSnow;
varying vec4 vCol;
void main() {
  #include <logdepthbuf_fragment>
  float a = vCol.a;
  if (uSnow > 0.5) {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    a *= smoothstep(1.0, 0.35, dot(c, c));
  }
  if (a < 0.002) discard;
  vec3 c = vCol.rgb;
  if (uEnc > 0.5) c = c / (1.0 + c);
  gl_FragColor = vec4(c, a);
}
`;

// ---- the life -------------------------------------------------------------------------

type Vessel = {
  mesh: THREE.Mesh;
  L: number;
  B: number;
  lights: LocalLight[];
  /** wake strength 0..1 (0: no vessel) */
  on: number;
  speed: number;
  seed: number;
  /** the stem's travel distance and how to turn it into a point */
  path: Path | null;
  u: number;
  reverse: boolean;
};

export function createLife(shared: SharedUniforms, opts: LifeOptions): Life {
  const group = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];
  const track = <T extends { dispose: () => void }>(x: T) => {
    disposables.push(x);
    return x;
  };
  const dev = process.env.NODE_ENV !== "production" && typeof location !== "undefined";
  // dev: ?gglife=ship:0.45,cruise:0.3,sail,birds,contrail,meteor,plane forces things into view for captures
  const force = new Map<string, number>();
  if (dev) {
    for (const part of (new URLSearchParams(location.search).get("gglife") ?? "").split(",")) {
      const [k, v] = part.split(":");
      if (k) force.set(k, v === undefined ? 0.5 : Number(v));
    }
  }

  // ---- materials
  const solidU = { uHull: { value: new THREE.Vector3(0.02, 0.025, 0.035) }, uWin: { value: new THREE.Vector3() }, uLitShare: { value: 0.3 } };
  const solidMat = track(new THREE.ShaderMaterial({ vertexShader: SOLID_VERT, fragmentShader: SOLID_FRAG, uniforms: { ...shared, ...solidU }, side: THREE.DoubleSide }));

  // ---- vessels
  const ship = buildShip();
  const cruise = buildCruise();
  const sloopGeo = track(buildSloop());
  const mkVessel = (geo: THREE.BufferGeometry, L: number, B: number, lights: LocalLight[], seed: number): Vessel => {
    const mesh = new THREE.Mesh(track(geo), solidMat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.rotation.order = "YXZ";
    group.add(mesh);
    return { mesh, L, B, lights, on: 0, speed: 0, seed, path: null, u: 0, reverse: false };
  };
  const shipV = mkVessel(ship.geo, SHIP.L, SHIP.B, ship.lights, 0.13);
  const cruiseV = mkVessel(cruise.geo, CRUISE.L, CRUISE.B, cruise.lights, 0.57);
  const sails = SAIL_TRACKS.map((_, i) => mkVessel(sloopGeo, 10.6, 3.4, [], 0.31 + i * 0.17));
  const vessels = [shipV, cruiseV, ...sails];

  // ---- wakes: one ribbon per vessel along the water it has crossed
  const WS = 44; // samples along a ribbon
  const nW = vessels.length;
  const wakeGeo = track(new THREE.BufferGeometry());
  const wPos = new Float32Array(nW * WS * 2 * 3);
  const wA = new Float32Array(nW * WS * 2 * 4);
  const wB = new Float32Array(nW * WS * 2 * 4);
  const wIdx: number[] = [];
  for (let v = 0; v < nW; v++) {
    for (let i = 0; i < WS - 1; i++) {
      const a = (v * WS + i) * 2;
      wIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  wakeGeo.setAttribute("position", new THREE.BufferAttribute(wPos, 3).setUsage(THREE.DynamicDrawUsage));
  wakeGeo.setAttribute("aWake", new THREE.BufferAttribute(wA, 4).setUsage(THREE.DynamicDrawUsage));
  wakeGeo.setAttribute("aWake2", new THREE.BufferAttribute(wB, 4).setUsage(THREE.DynamicDrawUsage));
  wakeGeo.setIndex(wIdx);
  wakeGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  const wakeMat = track(
    new THREE.ShaderMaterial({
      vertexShader: WAKE_VERT,
      fragmentShader: WAKE_FRAG,
      uniforms: { ...shared },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    }),
  );
  const wakes = new THREE.Mesh(wakeGeo, wakeMat);
  wakes.frustumCulled = false;
  wakes.layers.set(1);
  wakes.renderOrder = 4;

  // ---- birds: one dynamic mesh
  const birdGeo = track(new THREE.BufferGeometry());
  const bPos = new Float32Array(MAX_BIRDS * BIRD_TRIS * 3 * 3);
  const bNor = new Float32Array(MAX_BIRDS * BIRD_TRIS * 3 * 3);
  const bAlb = new Float32Array(MAX_BIRDS * BIRD_TRIS * 3 * 4);
  birdGeo.setAttribute("position", new THREE.BufferAttribute(bPos, 3).setUsage(THREE.DynamicDrawUsage));
  birdGeo.setAttribute("normal", new THREE.BufferAttribute(bNor, 3).setUsage(THREE.DynamicDrawUsage));
  birdGeo.setAttribute("aAlb", new THREE.BufferAttribute(bAlb, 4).setUsage(THREE.DynamicDrawUsage));
  birdGeo.setDrawRange(0, 0);
  birdGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  const birdMesh = new THREE.Mesh(birdGeo, solidMat);
  birdMesh.frustumCulled = false;
  group.add(birdMesh);
  let nBirdTris = 0;

  // ---- streaks in the sky (meteors, contrails)
  const MAX_SKY_V = 8 * 2 * 24;
  const skyGeo = track(new THREE.BufferGeometry());
  const sPos = new Float32Array(MAX_SKY_V * 3);
  const sCol = new Float32Array(MAX_SKY_V * 3);
  const sAcr = new Float32Array(MAX_SKY_V);
  skyGeo.setAttribute("position", new THREE.BufferAttribute(sPos, 3).setUsage(THREE.DynamicDrawUsage));
  skyGeo.setAttribute("aCol", new THREE.BufferAttribute(sCol, 3).setUsage(THREE.DynamicDrawUsage));
  skyGeo.setAttribute("aAcross", new THREE.BufferAttribute(sAcr, 1).setUsage(THREE.DynamicDrawUsage));
  {
    const idx: number[] = [];
    for (let r = 0; r < 8; r++) for (let i = 0; i < 23; i++) {
      const a = (r * 24 + i) * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    skyGeo.setIndex(idx);
  }
  skyGeo.setDrawRange(0, 0);
  const skyMat = track(
    new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      uniforms: { ...shared },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      // like the stars: only where the frame is still open sky (destination alpha 0)
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneMinusDstAlphaFactor,
      blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    }),
  );
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = 12;
  group.add(skyMesh);
  let nRibbons = 0;

  // ---- moving lights
  const MAX_L = 48;
  const lGeo = track(new THREE.BufferGeometry());
  const lPos = new Float32Array(MAX_L * 3);
  const lCol = new Float32Array(MAX_L * 4);
  const lShape = new Float32Array(MAX_L * 4);
  lGeo.setAttribute("position", new THREE.BufferAttribute(lPos, 3).setUsage(THREE.DynamicDrawUsage));
  lGeo.setAttribute("aCol", new THREE.BufferAttribute(lCol, 4).setUsage(THREE.DynamicDrawUsage));
  lGeo.setAttribute("aShape", new THREE.BufferAttribute(lShape, 4).setUsage(THREE.DynamicDrawUsage));
  lGeo.setDrawRange(0, 0);
  lGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  const lMat = track(
    new THREE.ShaderMaterial({
      vertexShader: SPRITE_VERT,
      fragmentShader: SPRITE_FRAG,
      uniforms: { ...shared, uKinds: opts.kinds, uFogHalo: opts.fogHalo },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      premultipliedAlpha: true,
      blending: THREE.AdditiveBlending,
    }),
  );
  const lights = new THREE.Points(lGeo, lMat);
  lights.frustumCulled = false;
  lights.renderOrder = 31;
  let nLights = 0;
  const pushLight = (x: number, y: number, z: number, r: number, g: number, b: number, size: number, kind: number, blink = 0, phase = 0) => {
    if (nLights >= MAX_L) return;
    lPos.set([x, y, z], nLights * 3);
    lCol.set([r, g, b, kind], nLights * 4);
    lShape.set([size, blink, phase, (nLights * 0.618) % 1], nLights * 4);
    nLights++;
  };

  // ---- rain and snow
  const precip = new THREE.Group();
  const NP = 2600;
  const pGeo = track(new THREE.BufferGeometry());
  const pSeed = new Float32Array(NP * 2 * 4);
  const pEnd = new Float32Array(NP * 2);
  for (let i = 0; i < NP; i++) {
    const s = [hash(i, 1), hash(i, 2), hash(i, 3), hash(i, 4)];
    pSeed.set(s, i * 8);
    pSeed.set(s, i * 8 + 4);
    pEnd[i * 2 + 1] = 1;
  }
  pGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(NP * 2 * 3), 3));
  pGeo.setAttribute("aSeed", new THREE.BufferAttribute(pSeed, 4));
  pGeo.setAttribute("aEnd", new THREE.BufferAttribute(pEnd, 1));
  pGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  const precipU = {
    uCamF: { value: new THREE.Vector3(0, 0, -1) },
    uCamR: { value: new THREE.Vector3(1, 0, 0) },
    uTan: { value: new THREE.Vector2(1, 0.3) },
    uP: { value: new THREE.Vector4(0, 1 / 160, 1, 0) },
    uWind: { value: new THREE.Vector3() },
  };
  const precipMat = (snow: boolean) =>
    track(
      new THREE.ShaderMaterial({
        vertexShader: PRECIP_VERT,
        fragmentShader: PRECIP_FRAG,
        uniforms: { ...shared, ...precipU, uSnow: { value: snow ? 1 : 0 } },
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.SrcAlphaFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor,
        blendDstAlpha: THREE.OneFactor,
      }),
    );
  const rainObj = new THREE.LineSegments(pGeo, precipMat(false));
  const snowGeo = track(pGeo.clone());
  snowGeo.setDrawRange(0, NP * 2);
  const snowObj = new THREE.Points(snowGeo, precipMat(true));
  for (const o of [rainObj, snowObj]) {
    o.frustumCulled = false;
    o.renderOrder = 40;
    o.visible = false;
    o.layers.set(2);
    precip.add(o);
  }

  // ---- conditions
  const cond: LifeConditions = { sunAlt: 30, rain: 0, snow: 0, storm: 0, fog: 0, overcast: 0, windMph: 10, windDeg: 285, hour: 12, ms: 0, weekend: false };
  /** seconds to add to a simulated time (s) for San Francisco's clock */
  let tzOff = 0;

  // ---- click events (real time)
  type UserGull = { on: boolean; t0: number; dur: number; p: Vec3; dir: [number, number]; out: [number, number]; v: number; seed: number };
  const userGulls: UserGull[] = [0, 1].map(() => ({ on: false, t0: 0, dur: 12, p: [0, 0, 0], dir: [1, 0], out: [0, 1], v: 9.5, seed: 0 }));
  let userGullIdx = 0;
  type UserMeteor = { on: boolean; t0: number; dur: number; P: Vec3; V: Vec3; L: number; mag: number };
  const userMeteors: UserMeteor[] = [0, 1].map(() => ({ on: false, t0: 0, dur: 0.9, P: [0, 1, 0], V: [1, 0, 0], L: 0.12, mag: -2.8 }));
  let userMeteorIdx = 0;

  // scratch
  const al: Along = { x: 0, y: 0, dx: 1, dy: 0 };
  const al2: Along = { x: 0, y: 0, dx: 1, dy: 0 };
  const camEnu: Vec3 = [0, 0, 0];
  const fwdEnu: Vec3 = [0, 1, 0];
  const v3 = new THREE.Vector3();
  let lastCam: THREE.PerspectiveCamera | null = null;
  let pxAng = 1e-3;

  // ---- vessels on their paths
  /** place a vessel with its stem at travel distance u (m) along its path */
  const place = (v: Vessel, u: number, heel = 0, mirror = 1) => {
    if (!v.path) return;
    const p = v.path;
    const d = v.reverse ? p.total - u : u;
    along(p, d, al);
    const dx = v.reverse ? -al.dx : al.dx, dy = v.reverse ? -al.dy : al.dy;
    // the hull's centre half a length behind the stem, along the path
    const dc = v.reverse ? d + v.L / 2 : d - v.L / 2;
    along(p, dc, al2);
    v.mesh.position.set(al2.x, 0, -al2.y);
    v.mesh.rotation.set(heel, Math.atan2(dy, dx), 0);
    v.mesh.scale.set(1, 1, mirror);
    v.mesh.visible = true;
    v.u = u;
  };
  const hideAll = () => {
    for (const v of vessels) {
      v.mesh.visible = false;
      v.on = 0;
    }
  };

  const updateVessels = (t: number) => {
    hideAll();
    // the container ship: a slot an hour, 60 % of them, in or out (a dozen big ships a day use the Gate)
    {
      const W = 3600;
      const v = 6.4; // 12.5 knots
      const L = SHIP_PATH.total;
      const fs = force.get("ship");
      let placed = false;
      if (fs !== undefined) {
        shipV.path = SHIP_PATH;
        shipV.reverse = false;
        shipV.speed = v;
        place(shipV, fs * L);
        placed = true;
      } else {
        for (let m = Math.floor(t / W) - 1; m <= Math.floor(t / W) && !placed; m++) {
          if (hash(m, 91) > 0.6) continue;
          const u = (t - (m * W + 900 * hash(m, 92))) * v;
          if (u < 0 || u > L + SHIP.L) continue;
          shipV.path = SHIP_PATH;
          shipV.reverse = hash(m, 93) < 0.5;
          shipV.speed = v;
          const hc = Math.floor(hash(m, 94) * 5);
          const HULLS: [number, number, number][] = [[0.015, 0.018, 0.025], [0.1, 0.022, 0.018], [0.018, 0.045, 0.03], [0.02, 0.035, 0.085], [0.012, 0.012, 0.012]];
          solidU.uHull.value.set(...HULLS[hc]);
          place(shipV, u);
          placed = true;
        }
      }
      if (placed) shipV.on = 1;
    }
    // the bay cruise: on the hour from 10:00 to 18:00, out under the bridge and back in ~40 minutes
    {
      const v = 6.2;
      const L = CRUISE_PATH.total;
      const fc = force.get("cruise");
      const h = ((((t + tzOff) % 86400) + 86400) % 86400) / 3600;
      let u = -1;
      if (fc !== undefined) u = fc * L;
      else if (h >= 10 && h < 19 && cond.storm < 0.3) {
        const sinceSlot = ((h - 10) % 1) * 3600;
        const slotN = Math.floor(h - 10) + Math.floor(t / 86400) * 31;
        if (hash(slotN, 121) < 0.75) u = (sinceSlot - 120) * v;
      }
      if (u >= 0 && u <= L + CRUISE.L) {
        cruiseV.path = CRUISE_PATH;
        cruiseV.reverse = false;
        cruiseV.speed = v;
        place(cruiseV, u);
        cruiseV.on = 0.8;
      }
    }
    // sailboats: by day in sailing weather; more at weekends
    {
      const fsl = force.get("sail");
      const ok = fsl !== undefined || (cond.sunAlt > 1 && cond.rain < 0.15 && cond.storm < 0.1 && cond.windMph < 28 && cond.fog < 0.6);
      const day = Math.floor(t / 86400);
      const n = fsl !== undefined ? SAIL_TRACKS.length : ok ? Math.floor((cond.weekend ? 2.6 : 1.4) + 1.6 * hash(day, 131)) : 0;
      const wTo = (cond.windDeg + 180) * D2R;
      const wx = Math.sin(wTo), wy = Math.cos(wTo);
      for (let i = 0; i < Math.min(n, sails.length); i++) {
        const tr = SAIL_TRACKS[i];
        const s = sails[i];
        const period = (tr.len * 2) / tr.speed;
        const cyc = (((t / period + tr.phase + hash(day, 140 + i)) % 1) + 1) % 1;
        const out = cyc < 0.5;
        const u = out ? cyc * 2 : (1 - cyc) * 2;
        const dx = out ? tr.ux : -tr.ux, dy = out ? tr.uy : -tr.uy;
        const x = tr.a[0] + (tr.b[0] - tr.a[0]) * u, y = tr.a[1] + (tr.b[1] - tr.a[1]) * u;
        // leeward is the side the wind blows toward: sails out to it, the boat heels to it
        const lee = (dy * wx - dx * wy) > 0 ? 1 : -1;
        s.path = null;
        s.mesh.position.set(x, 0, -y);
        s.mesh.rotation.set(lee * (0.16 + 0.06 * clamp01((cond.windMph - 8) / 14)), Math.atan2(dy, dx), 0);
        s.mesh.scale.set(1, 1, lee);
        s.mesh.visible = true;
        s.on = 0.6;
        s.speed = tr.speed;
        // a straight wake: a two-point path from where the tack began to the boat
        const back = Math.min(u * tr.len, 400);
        s.path = { x: Float64Array.of(x - dx * back, x + dx * 6), y: Float64Array.of(y - dy * back, y + dy * 6), s: Float64Array.of(0, back + 6), total: back + 6 };
        s.reverse = false;
        s.u = back + 5.3;
      }
    }
  };

  const writeWakes = () => {
    for (let vi = 0; vi < nW; vi++) {
      const v = vessels[vi];
      const base = vi * WS * 2;
      const p = v.path;
      if (!v.on || !p) {
        for (let k = 0; k < WS * 2; k++) wB[(base + k) * 4] = 0;
        continue;
      }
      const maxBack = Math.max(v.L * 6, 120) + 400 * (v.L > 100 ? 1 : 0);
      for (let i = 0; i < WS; i++) {
        const f = i / (WS - 1);
        const xb = -0.06 * v.L + (maxBack + 0.06 * v.L) * f * f;
        const uu = v.u - xb;
        const valid = uu >= 0 && uu <= p.total;
        const d = v.reverse ? p.total - Math.max(0, Math.min(p.total, uu)) : Math.max(0, Math.min(p.total, uu));
        along(p, d, al);
        const dx = v.reverse ? -al.dx : al.dx, dy = v.reverse ? -al.dy : al.dy;
        // starboard of the heading
        const sx = dy, sy = -dx;
        const half = 0.3535 * Math.max(xb, 0) + v.B * 0.5 + 0.06 * v.L + 4;
        for (let s = 0; s < 2; s++) {
          const n = s === 0 ? -half : half;
          const k = base + i * 2 + s;
          wPos[k * 3] = al.x + sx * n;
          wPos[k * 3 + 1] = 0.12;
          wPos[k * 3 + 2] = -(al.y + sy * n);
          wA[k * 4] = xb;
          wA[k * 4 + 1] = n;
          wA[k * 4 + 2] = v.B;
          wA[k * 4 + 3] = v.L;
          wB[k * 4] = valid ? v.on : 0;
          wB[k * 4 + 1] = v.speed;
          wB[k * 4 + 2] = v.seed;
        }
      }
    }
    for (const k of ["position", "aWake", "aWake2"]) (wakeGeo.getAttribute(k) as THREE.BufferAttribute).needsUpdate = true;
  };

  const vesselLights = () => {
    for (const v of vessels) {
      if (!v.mesh.visible || v.lights.length === 0) continue;
      v.mesh.updateMatrixWorld();
      for (const l of v.lights) {
        v3.set(l.p[0], l.p[1], l.p[2]).applyMatrix4(v.mesh.matrixWorld);
        // side lights show only on their own side (112.5 deg arcs), the rest all round
        let k = 1;
        if (l.side) {
          const toCam = new THREE.Vector3(lastCam ? lastCam.position.x - v3.x : 0, 0, lastCam ? lastCam.position.z - v3.z : 0).normalize();
          const sideDir = new THREE.Vector3(0, 0, l.side).applyQuaternion(v.mesh.quaternion);
          k = smooth(-0.15, 0.1, toCam.dot(sideDir));
        }
        const I = (l.size > 1 ? 0.5e-3 : 0.12e-3) * k;
        if (I > 0) pushLight(v3.x, v3.y, v3.z, l.col[0] * I, l.col[1] * I, l.col[2] * I, l.size, SPRITE_KIND.fixture);
      }
    }
  };

  // ---- aircraft at night (landing lights toward us, strobes)
  const aircraft = (t: number) => {
    for (let ri = 0; ri < ROUTES.length; ri++) {
      const r = ROUTES[ri];
      for (let n = Math.floor((t - r.dur) / r.every); n <= Math.floor(t / r.every); n++) {
        if (hash(n, 60 + ri) > r.p) continue;
        const u = (t - (n * r.every + r.every * 0.6 * hash(n, 70 + ri))) / r.dur;
        if (u < 0 || u > 1) continue;
        const x = lerp(r.a[0], r.b[0], u), y = lerp(r.a[1], r.b[1], u), z = lerp(r.a[2], r.b[2], u);
        const tx = camEnu[0] - x, ty = camEnu[1] - y;
        const tl = Math.hypot(tx, ty) || 1;
        const ahead = Math.max(0, (r.hx * tx + r.hy * ty) / tl);
        const landing = ri < 2 ? 0.02 + 0.3 * ahead ** 6 : 0.004;
        const tt = t + 3.1 * hash(n, 80 + ri);
        const sp = (tt / 1.2) % 1;
        const strobe = sp < 0.04 || (sp > 0.1 && sp < 0.14) ? 0.05 : 0;
        const beacon = (tt * 0.85) % 1 < 0.1 ? 0.012 : 0;
        const I = landing + strobe;
        pushLight(x, z, -y, I + beacon, I * 0.96 + beacon * 0.05, I * 0.9 + beacon * 0.03, 3, SPRITE_KIND.fixture);
      }
    }
  };

  // ---- birds
  const pushTri = (a: Vec3, b: Vec3, c: Vec3, alb: Rgb) => {
    if (nBirdTris >= MAX_BIRDS * BIRD_TRIS) return;
    // ENU in, three out
    const A = [a[0], a[2], -a[1]], B = [b[0], b[2], -b[1]], C = [c[0], c[2], -c[1]];
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    const o = nBirdTris * 3;
    for (let k = 0; k < 3; k++) {
      const P = k === 0 ? A : k === 1 ? B : C;
      bPos[(o + k) * 3] = P[0];
      bPos[(o + k) * 3 + 1] = P[1];
      bPos[(o + k) * 3 + 2] = P[2];
      bNor[(o + k) * 3] = nx;
      bNor[(o + k) * 3 + 1] = ny;
      bNor[(o + k) * 3 + 2] = nz;
      bAlb[(o + k) * 4] = alb[0];
      bAlb[(o + k) * 4 + 1] = alb[1];
      bAlb[(o + k) * 4 + 2] = alb[2];
      bAlb[(o + k) * 4 + 3] = 1;
    }
    nBirdTris++;
  };
  const J: Vec3[] = Array.from({ length: 7 }, (): Vec3 => [0, 0, 0]);
  /** a bird's skeleton (ENU) and its ten triangles, widened to stay at least about a pixel across */
  const bird = (sp: Species, px: number, py: number, pz: number, vx: number, vy: number, vz: number, bank: number, flap: number) => {
    const vl = Math.hypot(vx, vy, vz) || 1;
    const fx = vx / vl, fy = vy / vl, fz = vz / vl;
    const rl = Math.hypot(fy, fx) || 1;
    let rx = fy / rl, ry = -fx / rl, rz = 0;
    let ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
    const cb = Math.cos(bank), sb = Math.sin(bank);
    [rx, ry, rz, ux, uy, uz] = [rx * cb - ux * sb, ry * cb - uy * sb, rz * cb - uz * sb, ux * cb + rx * sb, uy * cb + ry * sb, uz * cb + rz * sb];
    const dist = Math.hypot(px - camEnu[0], py - camEnu[1], pz - camEnu[2]);
    const pxm = dist * pxAng;
    const gliding = Number.isNaN(flap);
    const th1 = gliding ? sp.g1 : sp.g1 + sp.a1 * Math.sin(flap);
    const th2 = gliding ? sp.g2 : th1 + sp.a2 * Math.sin(flap - 0.7) - (th1 - sp.g1) * 0.2;
    const c1 = Math.cos(th1), s1 = Math.sin(th1), c2 = Math.cos(th2), s2 = Math.sin(th2);
    const set = (j: Vec3, x: number, y: number, z: number) => {
      j[0] = x;
      j[1] = y;
      j[2] = z;
    };
    const sh = J[0], hd = J[1], tl = J[2];
    set(sh, px + fx * sp.body * 0.08, py + fy * sp.body * 0.08, pz + fz * sp.body * 0.08);
    set(hd, px + fx * sp.body * 0.55, py + fy * sp.body * 0.55, pz + fz * sp.body * 0.55);
    set(tl, px - fx * sp.body * 0.45, py - fy * sp.body * 0.45, pz - fz * sp.body * 0.45);
    const half = sp.span * 0.5;
    const chord = Math.max(sp.chord, 0.9 * pxm);
    const bw = Math.max(sp.body * 0.085, 0.55 * pxm);
    // which side of the wings the camera sees
    const seeTop = (camEnu[0] - px) * ux + (camEnu[1] - py) * uy + (camEnu[2] - pz) * uz > 0;
    const wAlb = seeTop && sp.top ? sp.top : sp.albedo;
    const tAlb = seeTop && sp.topTip ? sp.topTip : sp.tip;
    for (let si = 0; si < 2; si++) {
      const sd = si === 0 ? -1 : 1;
      const ax = rx * sd * c1 + ux * s1, ay = ry * sd * c1 + uy * s1, az = rz * sd * c1 + uz * s1;
      const w = J[3 + si * 2], tip = J[4 + si * 2];
      const swA = -sp.sweep * half * 0.3, swH = -sp.sweep * half;
      set(w, sh[0] + ax * half * 0.45 + fx * swA, sh[1] + ay * half * 0.45 + fy * swA, sh[2] + az * half * 0.45 + fz * swA);
      const hx = rx * sd * c2 + ux * s2, hy = ry * sd * c2 + uy * s2, hz = rz * sd * c2 + uz * s2;
      set(tip, w[0] + hx * half * 0.55 + fx * swH, w[1] + hy * half * 0.55 + fy * swH, w[2] + hz * half * 0.55 + fz * swH);
      const c = chord * 0.5;
      const A: Vec3 = [sh[0] + fx * c, sh[1] + fy * c, sh[2] + fz * c];
      const B: Vec3 = [sh[0] - fx * c, sh[1] - fy * c, sh[2] - fz * c];
      const C: Vec3 = [w[0] - fx * c * 0.8, w[1] - fy * c * 0.8, w[2] - fz * c * 0.8];
      const D: Vec3 = [w[0] + fx * c * 0.8, w[1] + fy * c * 0.8, w[2] + fz * c * 0.8];
      pushTri(A, B, C, wAlb);
      pushTri(A, C, D, wAlb);
      pushTri(D, C, [tip[0], tip[1], tip[2]], tAlb);
    }
    const bodyA = sp.bodyAlb;
    pushTri([hd[0], hd[1], hd[2]], [sh[0] + rx * bw, sh[1] + ry * bw, sh[2] + rz * bw], [tl[0], tl[1], tl[2]], bodyA);
    pushTri([hd[0], hd[1], hd[2]], [tl[0], tl[1], tl[2]], [sh[0] - rx * bw, sh[1] - ry * bw, sh[2] - rz * bw], bodyA);
    pushTri([hd[0], hd[1], hd[2]], [sh[0] + ux * bw, sh[1] + uy * bw, sh[2] + uz * bw], [tl[0], tl[1], tl[2]], bodyA);
    pushTri([hd[0], hd[1], hd[2]], [tl[0], tl[1], tl[2]], [sh[0] - ux * bw, sh[1] - uy * bw, sh[2] - uz * bw], bodyA);
  };

  const viewAz = () => Math.atan2(fwdEnu[0], fwdEnu[1]);
  const hHalf = () => (lastCam ? Math.atan(Math.tan((lastCam.fov * D2R) / 2) * lastCam.aspect) : 0.6);

  const birds = (t: number, realMs: number) => {
    nBirdTris = 0;
    const fb = force.has("birds");
    if (cond.sunAlt < -5 && !fb) return;
    const calm = fb ? 1 : clamp01(1 - cond.rain * 1.4 - cond.storm * 1.6 - cond.snow * 1.2) * (1 - 0.6 * smooth(0.7, 1, cond.fog));
    const az = viewAz();
    const vx = Math.sin(az), vy = Math.cos(az);
    const ax = vy, ay = -vx; // across the view, to the right
    const tanH = Math.tan(hHalf());
    // brown pelicans in a loose line, gliding a few metres over the strait
    {
      const W = 110;
      const n = Math.floor(t / W);
      if (hash(n, 31) < 0.7 * calm || fb) {
        const tl = t - n * W;
        const count = 3 + Math.floor(5 * hash(n, 32));
        const v = 10 + 2 * hash(n, 33);
        const D = 280 + 420 * hash(n, 34);
        const dir = hash(n, 36) < 0.5 ? 1 : -1;
        const slant = (15 + 25 * hash(n, 42)) * D2R * (hash(n, 43) < 0.5 ? 1 : -1);
        const cs = Math.cos(slant), ss = Math.sin(slant);
        const hx = ax * cs + vx * ss, hy = ay * cs + vy * ss;
        const halfSpan = (D * tanH + 40) / cs;
        const s0 = -halfSpan * 0.8 + (hash(n, 37) - 0.5) * halfSpan * 0.4 + (fb ? halfSpan * 0.55 : 0);
        const echelon = hash(n, 38) < 0.5 ? 1 : -1;
        const beats = 4 + Math.floor(3 * hash(n, 39));
        const cycle = 7 + 4 * hash(n, 41);
        const alt = 2.5 + 6 * hash(n, 35);
        for (let k = 0; k < count; k++) {
          const gap = 4.5 + 2 * hash(n, 40 + k);
          const s = (s0 + v * (fb ? 0 : tl - W * 0.15) - k * gap) * dir;
          const off = k * (2.6 + 1.2 * hash(n, 46 + k)) * echelon;
          const x = camEnu[0] + vx * (D + off) + hx * s;
          const y = camEnu[1] + vy * (D + off) + hy * s;
          const wave = 0.8 * Math.sin(tl * 0.35 + k * 0.95);
          const z = Math.max(alt + wave, opts.groundZ(x, y) + 3);
          const flap = flapGlide(tl - k * 0.65, PELICAN.hz, beats, cycle);
          bird(PELICAN, x, y, z, hx * dir * v, hy * dir * v, 0.25 * Math.cos(tl * 0.35 + k * 0.95), 0.06 * Math.sin(tl * 0.4 + k), flap);
        }
      }
    }
    // Western gulls wheeling in the ridge lift off the headland, 60-160 m out
    for (let i = 0; i < 2; i++) {
      const W = 95 + i * 23;
      const n = Math.floor(t / W + i * 0.37);
      if (hash(n, 11 + i) > 0.6 * calm && !fb) continue;
      const tl = t - (n - i * 0.37) * W;
      const D = 60 + 100 * hash(n, 15 + i);
      const v = 8 + 3 * hash(n, 12 + i);
      const rho = 12 + 16 * hash(n, 13 + i);
      const dirn = hash(n, 14 + i) < 0.5 ? -1 : 1;
      const sideA = (hash(n, 17 + i) < 0.5 ? 1 : -1) * lerp(-0.9, 0.9, tl / W) * hHalf();
      const bx = Math.sin(az + sideA), by = Math.cos(az + sideA);
      const eC = lerp(-7, 3, hash(n, 16 + i)) * D2R;
      const cx = camEnu[0] + bx * D, cy = camEnu[1] + by * D;
      const w = (v / rho) * dirn;
      const ang = w * tl + 6.28 * hash(n, 18 + i);
      const x = cx + rho * Math.cos(ang), y = cy + rho * Math.sin(ang);
      const z = Math.max(camEnu[2] + D * Math.tan(eC) + 3 * Math.sin(tl * 0.31 + i), opts.groundZ(x, y) + 14);
      const bank = Math.atan((v * v) / (G * rho)) * -dirn;
      const flap = flapGlide(tl + 9 * hash(n, 19 + i), GULL.hz, 3 + Math.floor(3 * hash(n, 20 + i)), 5.5 + 6 * hash(n, 21 + i));
      bird(GULL, x, y, z, -rho * w * Math.sin(ang), rho * w * Math.cos(ang), 0.9 * Math.cos(tl * 0.31 + i), bank, flap);
    }
    // the gulls released by a click
    if (realMs >= 0) {
      for (const g of userGulls) {
        if (!g.on) continue;
        const age = (realMs - g.t0) / 1000;
        if (age < 0 || age > g.dur) {
          g.on = false;
          continue;
        }
        const u = age / g.dur;
        const s = g.v * age;
        // an S of a glide that drifts out over the water, a little lift, a turn of the head into the wind
        const drift = 10 * Math.sin(u * Math.PI * 1.3 + g.seed) + 18 * u * u;
        const dDrift = 10 * ((Math.PI * 1.3) / g.dur) * Math.cos(u * Math.PI * 1.3 + g.seed) + (36 * u) / g.dur;
        const lift = 2.5 * Math.sin(u * Math.PI) + 0.8 * Math.sin(age * 0.7 + g.seed);
        const x = g.p[0] + g.dir[0] * s + g.out[0] * drift;
        const y = g.p[1] + g.dir[1] * s + g.out[1] * drift;
        const z = Math.max(g.p[2] + lift, opts.groundZ(x, y) + 6);
        const bank = -0.25 - 0.2 * Math.sin(u * Math.PI * 1.6);
        const flap = flapGlide(age, GULL.hz, 3, 5.2);
        bird(GULL, x, y, z, g.dir[0] * g.v + g.out[0] * dDrift, g.dir[1] * g.v + g.out[1] * dDrift, 0.4 * Math.cos(age * 0.7), bank, flap);
      }
    }
    birdGeo.setDrawRange(0, nBirdTris * 3);
    for (const k of ["position", "normal", "aAlb"]) (birdGeo.getAttribute(k) as THREE.BufferAttribute).needsUpdate = true;
  };

  // ---- ribbons in the sky
  /** a streak along a great circle from direction a to b (ENU unit vectors), width in px, radiance per vertex */
  const ribbon = (a: Vec3, b: Vec3, widthPx: number, rad: (f: number) => [number, number, number]) => {
    if (nRibbons >= 8) return;
    const segs = 23;
    const half = Math.max(widthPx, 1.2) * pxAng;
    for (let i = 0; i <= segs; i++) {
      const f = i / segs;
      // slerp-ish: lerp and normalise (the arcs are short)
      let x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f, z = a[2] + (b[2] - a[2]) * f;
      const l = Math.hypot(x, y, z) || 1;
      x /= l;
      y /= l;
      z /= l;
      // across: perpendicular to the direction and the streak
      const tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2];
      let px = y * tz - z * ty, py = z * tx - x * tz, pz = x * ty - y * tx;
      const pl = Math.hypot(px, py, pz) || 1;
      px /= pl;
      py /= pl;
      pz /= pl;
      const c = rad(f);
      for (let s = 0; s < 2; s++) {
        const sg = s === 0 ? -1 : 1;
        const k = (nRibbons * 24 + i) * 2 + s;
        const ex = x + px * half * sg, ey = y + py * half * sg, ez = z + pz * half * sg;
        sPos[k * 3] = ex;
        sPos[k * 3 + 1] = ez;
        sPos[k * 3 + 2] = -ey;
        sCol[k * 3] = c[0];
        sCol[k * 3 + 1] = c[1];
        sCol[k * 3 + 2] = c[2];
        sAcr[k] = sg;
      }
    }
    nRibbons++;
  };
  const rot = (P: Vec3, V: Vec3, ang: number): Vec3 => {
    const c = Math.cos(ang), s = Math.sin(ang);
    return [P[0] * c + V[0] * s, P[1] * c + V[1] * s, P[2] * c + V[2] * s];
  };
  /** one meteor: centre direction P, unit tangent V, arc length L (rad); u 0..1 through its flight, then the train */
  const drawMeteor = (P: Vec3, V: Vec3, L: number, age: number, dur: number, mag: number, green: boolean, floor = 0) => {
    const u = Math.min(1, age / dur);
    const tailU = Math.max(0, u - 0.32);
    const tEnd = age < dur ? tailU : Math.min(1, tailU + (age - dur) * 0.7);
    const shape = age < dur ? Math.sin(Math.PI * Math.pow(u, 0.72)) : 0.22 * Math.exp(-(age - dur) / 0.25);
    const head = rot(P, V, L * (u - 0.5)), tail = rot(P, V, L * (tEnd - 0.5));
    const E = Math.pow(10, -0.4 * (mag + 26.74)) * shape * Math.exp(-0.25 * Math.min(airmass(head[2]), 30));
    // the head's light spread over the streak a phone frame records (about 1/15 s of flight)
    const lenPx = Math.max(4, (L / dur) * (1 / 15) / pxAng);
    // (x5, like the stars: a phone's night mode stacks frames; `floor`: at least that much brighter than the sky)
    const sky = shared.uSkyHor.value;
    const skyL = 0.2126 * sky.x + 0.7152 * sky.y + 0.0722 * sky.z;
    const peak = Math.max((5 * E) / (pxAng * pxAng * 1.9 * lenPx), floor * skyL * shape);
    const col: [number, number, number] = green ? [0.8, 1, 0.82] : [1, 0.96, 0.88];
    ribbon(tail, head, 1.25, (f) => {
      const k = peak * Math.pow(f, 2.2);
      return [col[0] * k, col[1] * k, col[2] * k];
    });
  };

  const meteors = (ms: number, realMs: number) => {
    const clouds = (1 - 0.95 * cond.overcast) * (1 - smooth(0.6, 0.9, cond.fog) * 0.8);
    if (realMs >= 0) {
      for (const m of userMeteors) {
        if (!m.on) continue;
        const age = (realMs - m.t0) / 1000;
        if (age < 0 || age > m.dur + 0.6) {
          m.on = false;
          continue;
        }
        // brighter against the twilight, so it reads as a quiet streak at dusk too
        const boost = 1 + 4 * (1 - smooth(-3, -9, cond.sunAlt));
        drawMeteor(m.P, m.V, m.L, age, m.dur, m.mag - 2.5 * Math.log10(boost), false, 1.4);
      }
    }
    const dark = smooth(-9, -13, cond.sunAlt) * clouds;
    const fm = force.has("meteor");
    if (dark <= 0 && !fm) return;
    const sh = activeShower(ms);
    const rad = sh ? radiantDir(sh.s.ra, sh.s.dec, ms) : null;
    const showerRate = sh && rad ? ((sh.act * sh.s.zhr) / 150) * Math.max(0, rad[2]) / 30 : 0;
    const SLOT = 12;
    const t = ms / 1000;
    const az = viewAz(), hw = hHalf() / D2R;
    const top = lastCam ? lastCam.fov / 2 + Math.asin(Math.max(-1, Math.min(1, fwdEnu[2]))) / D2R : 15;
    for (let n = Math.floor(t / SLOT) - 1; n <= Math.floor(t / SLOT); n++) {
      const rate = (1 / 420 + showerRate) * Math.max(dark, fm ? 1 : 0);
      if (hash(n, 201) > rate * SLOT * (fm ? 40 : 1)) continue;
      const dur = 0.5 + 1.1 * hash(n, 203);
      const age = fm ? dur * 0.7 : t - (n * SLOT + SLOT * hash(n, 202));
      if (age < 0 || age > dur + 0.9) continue;
      const P = enu(az / D2R + hw * (2 * hash(n, 204) - 1) * 0.9, 1.5 + Math.max(0.5, top - 2) * hash(n, 205));
      const fromShower = !!(rad && hash(n, 206) < showerRate / (showerRate + 1 / 420));
      let V: Vec3;
      if (fromShower && rad) {
        const dp = rad[0] * P[0] + rad[1] * P[1] + rad[2] * P[2];
        V = [P[0] * dp - rad[0], P[1] * dp - rad[1], P[2] * dp - rad[2]];
      } else {
        const a = 2 * Math.PI * hash(n, 207);
        const el = Math.hypot(P[0], P[1]) || 1;
        const ex = -P[1] / el, ey = P[0] / el;
        const ux = -P[2] * ey, uy = P[2] * ex, uz = P[0] * ey - P[1] * ex;
        const ca = Math.cos(a), sa = Math.sin(a) - 0.6;
        V = [ex * ca + ux * sa, ey * ca + uy * sa, uz * sa];
      }
      const vl = Math.hypot(...V) || 1;
      V = [V[0] / vl, V[1] / vl, V[2] / vl];
      const L = (3 + 10 * hash(n, 208)) * D2R;
      const pr = 3;
      const mag = Math.log(Math.pow(pr, -6.5) + hash(n, 209) * (Math.pow(pr, -1.5) - Math.pow(pr, -6.5))) / Math.log(pr);
      drawMeteor(P, V, L, age, dur, fm ? -3 : mag, mag < -4 && hash(n, 210) < 0.5);
    }
  };

  const contrails = (ms: number) => {
    const fc = force.has("contrail");
    if (!fc && (cond.overcast > 0.6 || cond.sunAlt < -4 || cond.rain > 0.05 || cond.fog > 0.75)) return;
    const t = ms / 1000;
    const day = Math.floor(ms / 86400e3);
    const persistent = fc || hash(day, 301) < 0.4;
    const life = persistent ? 700 : 140;
    const SLOT = 420;
    const H = 10500, R = 6371e3 / (1 - 0.13);
    const az = viewAz();
    const sun = shared.uSunDir.value; // three
    const sunE = shared.uSunE.value, skyUp = shared.uSkyUp.value;
    let made = 0;
    for (let n = Math.floor((t - life - 900) / SLOT); n <= Math.floor(t / SLOT) && made < 2; n++) {
      if (hash(n, 302) > (persistent ? 0.6 : 0.35) && !(fc && made === 0)) continue;
      const age = fc ? 700 : t - (n * SLOT + SLOT * hash(n, 303));
      if (age < 0) continue;
      const brg = az + 45 * (hash(n, 304) - 0.5) * D2R;
      const dist = 60000 + 100000 * hash(n, 305);
      const hd = 2 * Math.PI * hash(n, 306);
      const v = 235;
      const cx = camEnu[0] + Math.sin(brg) * dist, cy = camEnu[1] + Math.cos(brg) * dist;
      const sHead = v * (age - 450), sTail = v * (Math.max(0, age - life) - 450);
      if (sHead - sTail < 2000) continue;
      const dirTo = (s: number): Vec3 => {
        const x = cx + Math.sin(hd) * s - camEnu[0], y = cy + Math.cos(hd) * s - camEnu[1];
        const r = Math.hypot(x, y);
        const z = H - (r * r) / (2 * R) - camEnu[2];
        const l = Math.hypot(x, y, z);
        return [x / l, y / l, z / l];
      };
      const a = dirTo(sTail), b = dirTo(sHead);
      const fade = persistent ? clamp01(1.2 - age / (life + 900)) : clamp01(1 - age / (life + 400));
      const tau = (0.035 + 0.06 * hash(n, 307)) * fade * (1 - cond.overcast);
      const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
      const ml = Math.hypot(...mid) || 1;
      // sun light scattered forward by the ice (Henyey-Greenstein 0.75 plus an isotropic part)
      const mu = (mid[0] * sun.x + mid[2] * sun.y - mid[1] * sun.z) / ml;
      const g = 0.75;
      const phase = (0.6 * (1 - g * g)) / (4 * Math.PI * Math.pow(1 + g * g - 2 * g * mu, 1.5)) + 0.4 / (4 * Math.PI);
      // seen through the air near the horizon: dimmed and pinked
      const m = airmass(mid[2] / ml);
      const ext = [Math.exp(-0.04 * m), Math.exp(-0.07 * m), Math.exp(-0.13 * m)];
      const lit = [0, 1, 2].map((i) => (sunE.getComponent(i) * phase + skyUp.getComponent(i) * 0.5) * ext[i] * tau);
      // the trail widens as it spreads; thinner than the drawn ribbon, its light is spread to match
      const wM = 60 + (persistent ? 1.6 : 0.6) * Math.min(age, life);
      const wPx = wM / dist / pxAng;
      const k = Math.min(1, wPx / 2.4);
      ribbon(a, b, Math.max(1.2, wPx * 0.5), (f) => {
        const e = smooth(0, 0.08, f) * (0.55 + 0.45 * f);
        return [lit[0] * k * e, lit[1] * k * e, lit[2] * k * e];
      });
      made++;
    }
  };

  const updatePrecip = (camera: THREE.PerspectiveCamera) => {
    const rain = cond.rain, snow = cond.snow;
    const fr = force.get("rain");
    const r = fr !== undefined ? fr : rain;
    rainObj.visible = r > 0.05 && snow < 0.3;
    snowObj.visible = snow > 0.05;
    if (!rainObj.visible && !snowObj.visible) return;
    camera.getWorldDirection(precipU.uCamF.value);
    precipU.uCamR.value.set(1, 0, 0).applyQuaternion(camera.quaternion);
    const th = Math.tan((camera.fov * D2R) / 2);
    precipU.uTan.value.set(th * camera.aspect, th);
    const wTo = (cond.windDeg + 180) * D2R;
    const ws = cond.windMph * 0.447 * 0.6;
    precipU.uWind.value.set(Math.sin(wTo) * ws, 0, -Math.cos(wTo) * ws);
    const night = smooth(2, -6, cond.sunAlt);
    // a phone in rain shoots at ~1/160 s by day, slower toward night (and the streaks lengthen). At night
    // the drops by the lens have no lamp near them (the bridge's are 300 m off): only the sky's dim glow,
    // so they all but vanish; at full length they read as scratches across the frame
    const shutter = lerp(1 / 160, 1 / 60, night);
    // drizzle's drops are a few tenths of a millimetre: all but invisible one by one
    const size = r < 0.4 ? 0.45 : 0.8 + 0.5 * clamp01((r - 0.5) / 0.4);
    precipU.uP.value.set(snowObj.visible ? clamp01(snow * 1.2) : clamp01(r * 1.1) * (1 - 0.6 * night), shutter, size, snowObj.visible ? 0.25 + 0.75 * snow : 0.2 + 0.8 * r);
  };

  return {
    group,
    wakes,
    precip,
    lights,
    setConditions(c) {
      Object.assign(cond, c);
      // (c.hour has a minute's resolution: rounded to the quarter hour, the offset no longer slips back up to
      // 60 s at every light update, which made the bay cruise jump back ~50 m every 8 s and leap each minute)
      tzOff = Math.round((c.hour * 3600 - ((((c.ms / 1000) % 86400) + 86400) % 86400)) / 900) * 900;
      const dark = smooth(0, -10, c.sunAlt);
      solidU.uWin.value.set(0.42e-3 * dark, 0.36e-3 * dark, 0.26e-3 * dark);
      solidU.uLitShare.value = 0.35;
    },
    update(ms, nowPerf, camera) {
      lastCam = camera;
      camEnu[0] = camera.position.x;
      camEnu[1] = -camera.position.z;
      camEnu[2] = camera.position.y;
      camera.getWorldDirection(v3);
      fwdEnu[0] = v3.x;
      fwdEnu[1] = -v3.z;
      fwdEnu[2] = v3.y;
      pxAng = (2 * Math.tan((camera.fov * D2R) / 2)) / Math.max(16, shared.uViewportH.value);
      const t = ms / 1000;
      nLights = 0;
      nRibbons = 0;
      updateVessels(t);
      writeWakes();
      vesselLights();
      if (cond.sunAlt < 4 || force.has("plane")) aircraft(t);
      birds(t, nowPerf);
      meteors(ms, nowPerf);
      if (cond.sunAlt > -4 || force.has("contrail")) contrails(ms);
      skyGeo.setDrawRange(0, nRibbons * 23 * 6);
      for (const k of ["position", "aCol", "aAcross"]) (skyGeo.getAttribute(k) as THREE.BufferAttribute).needsUpdate = true;
      lGeo.setDrawRange(0, nLights);
      for (const k of ["position", "aCol", "aShape"]) (lGeo.getAttribute(k) as THREE.BufferAttribute).needsUpdate = true;
      updatePrecip(camera);
    },
    spawn(nx, ny, night, nowPerf) {
      const cam = lastCam;
      if (!cam) return null;
      const ray = new THREE.Vector3(nx, ny, 0.5).unproject(cam).sub(cam.position).normalize();
      const r: Vec3 = [ray.x, -ray.z, ray.y];
      const seed = ((nowPerf * 0.0137 + nx * 7.3 + ny * 11.1) % 1000 + 1000) % 1000;
      if (night) {
        // a shooting star near where the pointer is, in the sky above it if the click was on the land
        const m = userMeteors[userMeteorIdx++ % userMeteors.length];
        const az = Math.atan2(r[0], r[1]);
        const topEl = cam.fov / 2 + Math.asin(Math.max(-1, Math.min(1, fwdEnu[2]))) / D2R;
        const el = Math.min(Math.max(Math.asin(r[2]) / D2R, 3 + 3 * hash(seed, 6)), topEl - 2);
        const P = enu(az / D2R, Math.max(el, 2));
        const e2 = Math.hypot(P[0], P[1]) || 1;
        const ex = -P[1] / e2, ey = P[0] / e2;
        const ux = -P[2] * ey, uy = P[2] * ex, uz = P[0] * ey - P[1] * ex;
        const side = nx > 0.25 ? -1 : nx < -0.25 ? 1 : hash(seed, 1) < 0.5 ? 1 : -1;
        const slope = -(0.4 + 0.3 * hash(seed, 2));
        let V: Vec3 = [ex * side + ux * slope, ey * side + uy * slope, uz * slope];
        const vl = Math.hypot(...V) || 1;
        V = [V[0] / vl, V[1] / vl, V[2] / vl];
        Object.assign(m, { on: true, t0: nowPerf, dur: 0.75 + 0.25 * hash(seed, 3), P, V, L: (6 + 3 * hash(seed, 4)) * D2R, mag: -2.6 - 0.8 * hash(seed, 5) });
        return "meteor";
      }
      // a Western gull, released 60-90 m out along the line of the pointer, flying at its own
      // 8.5-11 m/s obliquely across and away (40 degrees off the view's cross direction, so its wings
      // show at ~2/3 of their 1.4 m span, a dozen pixels, instead of edge-on), seen from above: dark
      // mantle, white body. It crosses half the frame in ~6 s while it recedes. Kept out of the top
      // of the frame, and if the line meets the hillside the line is raised until it clears it
      // (never pulled in close to the lens)
      const g = userGulls[userGullIdx++ % userGulls.length];
      const D = 60 + 30 * hash(seed, 1);
      let gy = Math.min(ny, 0.4);
      let rg: Vec3 = r;
      for (let k = 0; k < 10; k++) {
        const gr = new THREE.Vector3(nx, gy, 0.5).unproject(cam).sub(cam.position).normalize();
        rg = [gr.x, -gr.z, gr.y];
        // (from 20 m out: the camera stands on the overlook, so the ground just ahead is only a body
        // height below the lens; testing it pushed every gull up to the top of the frame)
        let clear = true;
        for (let s = 20; s <= D; s += 10) {
          if (camEnu[2] + rg[2] * s < opts.groundZ(camEnu[0] + rg[0] * s, camEnu[1] + rg[1] * s) + 3) {
            clear = false;
            break;
          }
        }
        if (clear) break;
        gy = Math.min(gy + 0.1, 0.4);
      }
      const p: Vec3 = [camEnu[0] + rg[0] * D, camEnu[1] + rg[1] * D, camEnu[2] + rg[2] * D];
      p[2] = Math.max(p[2], opts.groundZ(p[0], p[1]) + 12);
      const hl = Math.hypot(rg[0], rg[1]) || 1;
      // across the view, toward the middle of the frame; drifting out, away from the overlook
      const dir = nx <= 0 ? 1 : -1;
      const ca = Math.cos(0.7), sa = Math.sin(0.7);
      const heading: [number, number] = [(rg[1] / hl) * dir * ca + (rg[0] / hl) * sa, (-rg[0] / hl) * dir * ca + (rg[1] / hl) * sa];
      const v = 8.5 + 2.5 * hash(seed, 4);
      Object.assign(g, { on: true, t0: nowPerf, dur: 14 + 4 * hash(seed, 2), p: [p[0] - heading[0] * 5, p[1] - heading[1] * 5, p[2]], dir: heading, out: [rg[0] / hl, rg[1] / hl], v, seed });
      return "gull";
    },
    dispose() {
      for (const d of disposables) d.dispose();
      group.clear();
      precip.clear();
    },
  };
}
