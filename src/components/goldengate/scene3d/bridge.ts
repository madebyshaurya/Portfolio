// A procedural model of the Golden Gate Bridge, built from its engineering
// dimensions and checked against photographs from the Battery Spencer overlook
// (lanes/gg8/ref). Everything is placed in the shared ENU frame of geo.ts and
// converted to three.js coordinates once, on output (enuToThree).
//
// Sources: Golden Gate Bridge, Highway and Transportation District, "Design &
// construction statistics" (towers 746 ft above water and 500 ft above the
// roadway, each leg 33 x 54 ft at the base, cable 36 3/8 in, suspender pairs
// every 50 ft, 250 pairs, bridge 90 ft wide, roadway 62 ft between curbs (64 ft
// since the 1980s re-decking), sidewalks 10 ft, side spans 1125 ft); HAER CA-31
// (Library of Congress) for the arrangement of struts, bracing, piers, the
// Fort Point arch and the approaches; Wikipedia. Heights of the portal struts
// and the leg setbacks were measured off the reference photos (ref/02, ref/01)
// against the known tower height above the roadway; they are good to about a
// metre.
//
// What comes out of buildBridge():
// - meshes: one BufferGeometry per material slot (paint, asphalt, concrete,
//   walkway, steelDark, net: the 2024 deterrent net, to be drawn translucent). Positions in three.js world metres, normals, and uv in
//   metres (the roadway's uv is (across, along) so lane lines can be drawn in a
//   shader; DECK has the curb and median offsets).
// - wires: thin parts (cables, suspenders, truss web, bracing, rails, lamp
//   posts and lamp heads) as camera-facing ribbons, one geometry per kind. They
//   must be drawn with a material built on WIRE_VERTEX_GLSL (see
//   createWireMaterial): it widens each ribbon to at least ~1.6 px and lowers
//   its alpha to the true coverage, so a 7 cm suspender 1.5 km away becomes a
//   faint, stable 1.6 px line instead of a dotted, shimmering one.
// - lights: roadway lamps, aviation and cable lanterns, tower floodlights,
//   navigation lights (ENU and three.js positions).
// - sketch: 3D polylines (ENU) of the main outlines for the pencil sketch.
// buildBridge() builds it all at once (~30 ms); buildBridgeSteps() is the same
// build as a generator in slices of under 10 ms, for idle callbacks.
//
// Aliasing strategy, in short: (1) everything thinner than ~1 m is a coverage
// wire; (2) long thin meshes (the deck fascia) get a coverage wire along their
// centre line as a backstop, hidden behind the mesh when it is large and
// showing through where the mesh is sub-pixel; (3) the far (south) tower is
// built without the sub-metre grooves and strut ribs that would only turn into
// moire at 1.5 km; (4) the railing balusters are one wire whose alpha is their
// fill ratio.

import * as THREE from "three";
import { BRIDGE_AXIS, CAMERA_PRESETS, TOWERS, bridgePoint, enuToThree, roadwayZ, type Vec3 } from "./geo";

// ---- the bridge frame ---------------------------------------------------------

/** tower-to-tower distance in the scene frame (1275.7 m; design 1280.2 m) */
const SPAN = BRIDGE_AXIS.span;
const HALF = SPAN / 2;
const SIDE_SPAN = BRIDGE_AXIS.sideSpan;
/** main cable planes and tower leg centres, either side of the axis (m) */
const CABLE_N = BRIDGE_AXIS.cableSpacing / 2;

const AX: Vec3 = [BRIDGE_AXIS.along[0], BRIDGE_AXIS.along[1], 0];
const CX: Vec3 = [BRIDGE_AXIS.across[0], BRIDGE_AXIS.across[1], 0];
const UP: Vec3 = [0, 0, 1];

/** ENU point at (s along toward Marin, n across toward the bay, z above MSL) */
const P = (s: number, n: number, z: number): Vec3 => bridgePoint(s, n, z);
/** ENU direction from bridge-frame components */
const D = (ds: number, dn: number, dz: number): Vec3 => [AX[0] * ds + CX[0] * dn, AX[1] * ds + CX[1] * dn, dz];

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

// ---- dimensions -----------------------------------------------------------------

/** s of the tower centres (north at +SPAN/2) */
export const TOWER_S = { north: HALF, south: -HALF } as const;
/** s of the ends of the suspended side spans (the pylons N1 and S1) */
export const SIDE_END_S = { north: HALF + SIDE_SPAN, south: -(HALF + SIDE_SPAN) } as const;

/**
 * Leg tiers, bottom to top; w is across the bridge, d along it, steps the
 * number of stepped-back corner cells. Each leg is a bundle of 3.5 ft (1.07 m)
 * steel cells: 9 x 15 cells at the base (the 33 x 54 ft base slab) narrowing
 * "by successive omissions of outside cells" to 3 x 7 cells at the top (Chief
 * Engineer's report, 1937). The tiers between were fitted to ref/01, taken
 * from the overlook: the visible run of each leg (north face plus west face)
 * measures 7.4, 8.8, 10.2 and 11.3 m in the four openings, and the leg widens
 * at the top of each portal strut. Plates and casing add ~0.4 m to the cells.
 * Seen from the overlook, each leg shows a 3-cell (3.35 m) central face with
 * the outer cells stepped back at the corners (step = [along, across] per
 * corner cell): the light/dark stripes in ref/01.
 */
export const LEG_TIERS: ReadonlyArray<{ top: number; w: number; d: number; steps: number; step: [number, number] }> = [
  { top: 26, w: 10.1, d: 16.5, steps: 1, step: [1.8, 0.9] },
  { top: 66, w: 8.2, d: 14.4, steps: 2, step: [1.8, 0.9] },
  { top: 122.1, w: 7.4, d: 13.0, steps: 2, step: [1.8, 0.9] },
  { top: 160.5, w: 6.6, d: 12.0, steps: 2, step: [1.8, 0.9] },
  { top: 192.7, w: 5.1, d: 9.4, steps: 1, step: [1.8, 0.85] },
  { top: 221.5, w: 3.4, d: 7.4, steps: 0, step: [0, 0] },
];

/** the four portal struts above the deck [bottom, top] (m above MSL), measured off ref/01 and ref/02 */
export const PORTAL_STRUTS: ReadonlyArray<[number, number]> = [
  [108.4, 122.1],
  [148.7, 160.5],
  [182.2, 192.7],
  [211.5, 221.5],
];

/**
 * Below the deck, "two panels of diagonals" (1937 report): a strut ~10 m under
 * the truss, an X, a strut, and a second X down toward the pier (ref/01 shows
 * the first three; the bluff hides the rest).
 */
export const LOWER_BRACING = { upperStrut: [49.5, 54.5] as [number, number], midStrut: [22.5, 26] as [number, number] };

/** top of the concrete piers (m above MSL) */
export const PIER_TOP = { north: 8, south: 12 } as const;

export const DECK = {
  /** curb to curb half-width (64 ft roadway) */
  roadHalf: 9.75,
  /** outer edge of the sidewalks */
  walkOuter: 13.3,
  /** sidewalk surface above the roadway */
  walkRise: 0.2,
  /** top chord centre below the roadway surface, and truss depth between chord centres */
  topChordDrop: 0.6,
  trussDepth: BRIDGE_AXIS.trussDepth,
  /** outer railing height above the sidewalk */
  railHeight: 1.27,
  /** the deterrent net: below the sidewalk, and its reach out from the truss (20 ft each) */
  netDrop: 6.1,
  netReach: 6.1,
  /** light standards: height above the sidewalk and spacing along each side */
  lampHeight: 7.6,
  lampSpacing: 15.24,
} as const;

/**
 * Suspender ropes are 2 11/16 in (68 mm), four legs per panel point and cable.
 * From the overlook, ref/01 and ref/02 both show each group as a ~0.5 m wide,
 * fully saturated line (lens spread, sharpening, the bands and sockets). The
 * geometry uses this calibrated radius per leg so the coverage matches the
 * photos; a material can scale it back with its opacity.
 */
/**
 * One suspender pair is four 2 11/16 in ropes hanging in a ~0.6 x 1 m cluster. From the
 * overlook they never resolve: they are drawn as one rope whose width (`group`) carries
 * the cluster's combined coverage, ~1 px at the north tower on a 1440 px frame.
 */
export const SUSPENDER_RADIUS = { true: 0.034, visual: 0.08, group: 0.17 } as const;

const zTopChord = (s: number) => roadwayZ(s) - DECK.topChordDrop;
const zBottomChord = (s: number) => zTopChord(s) - DECK.trussDepth;

/** suspender spacing on the main span: 84 panels between the towers, 50 ft in the real bridge */
const MAIN_PANEL = SPAN / 84;
const SIDE_PANEL = BRIDGE_AXIS.suspenderSpacing;

/**
 * the cable lands on the end pylon's top, this far above the roadway (m). In ref/01 the side-span
 * cable meets the deck at pylon S1 a few metres over the railing, and the pylon's top stands only
 * ~5 m over the roadway: the pylons are mostly below the deck, half hidden by the bluff.
 */
export const CABLE_END_RISE = 4;

/**
 * Height of the main cable centre above MSL at s. Main span: a parabola (the
 * shape of a cable under a uniform deck load) from the crest at the saddles to
 * the low point at mid-span, sag 139 m. Side spans: the chord from the saddle
 * down to the top of the end pylon, plus the parabolic sag the same horizontal
 * tension gives under the same load: f_side = f_main * (side / main)^2 = 10 m.
 */
export function cableZ(s: number): number {
  const crest = BRIDGE_AXIS.cableCrest;
  const low = BRIDGE_AXIS.cableLow;
  const a = Math.abs(s);
  if (a <= HALF) {
    const t = s / HALF;
    return low + (crest - low) * t * t;
  }
  const fMain = crest - low;
  const fSide = fMain * (SIDE_SPAN / SPAN) * (SIDE_SPAN / SPAN);
  const sEnd = HALF + SIDE_SPAN;
  const zEnd = roadwayZ(Math.sign(s) * sEnd) + CABLE_END_RISE;
  const u = Math.min(1, (a - HALF) / SIDE_SPAN);
  return crest + (zEnd - crest) * u - 4 * fSide * u * (1 - u);
}
const cableSlope = (s: number) => (cableZ(s + 0.25) - cableZ(s - 0.25)) / 0.5;

// ---- accumulators ---------------------------------------------------------------

export type MeshSlot = "paint" | "asphalt" | "concrete" | "walkway" | "steelDark" | "net" | "cars";
export type WireKind = "cable" | "suspender" | "truss" | "bracing" | "rail" | "post" | "lamp";

class MeshAcc {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  private v(p: Vec3, n: Vec3, u: number, w: number) {
    const q = enuToThree(p[0], p[1], p[2]);
    const m = enuToThree(n[0], n[1], n[2]);
    this.pos.push(q[0], q[1], q[2]);
    this.nor.push(m[0], m[1], m[2]);
    this.uv.push(u, w);
  }
  /** a planar quad a-b-c-d with outward normal nrm (ENU); winding fixed to match */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, nrm: Vec3, uvs?: [number, number, number, number, number, number, number, number]) {
    const base = this.pos.length / 3;
    const t1 = norm(sub(b, a));
    const t2 = cross(nrm, t1);
    const f = (p: Vec3) => [dot(p, t1), dot(p, t2)];
    const uu: number[] = uvs ?? [...f(a), ...f(b), ...f(c), ...f(d)];
    this.v(a, nrm, uu[0], uu[1]);
    this.v(b, nrm, uu[2], uu[3]);
    this.v(c, nrm, uu[4], uu[5]);
    this.v(d, nrm, uu[6], uu[7]);
    const g = cross(sub(b, a), sub(c, a));
    if (dot(g, nrm) >= 0) this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  tri(a: Vec3, b: Vec3, c: Vec3, nrm: Vec3) {
    const base = this.pos.length / 3;
    const t1 = norm(sub(b, a));
    const t2 = cross(nrm, t1);
    for (const p of [a, b, c]) this.v(p, nrm, dot(p, t1), dot(p, t2));
    const g = cross(sub(b, a), sub(c, a));
    if (dot(g, nrm) >= 0) this.idx.push(base, base + 1, base + 2);
    else this.idx.push(base, base + 2, base + 1);
  }
  get triangles() {
    return this.idx.length / 3;
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    return g;
  }
}

class WireAcc {
  pos: number[] = [];
  tan: number[] = [];
  side: number[] = [];
  rad: number[] = [];
  alpha: number[] = [];
  u: number[] = [];
  idx: number[] = [];
  /** a straight piece from p0 to p1 (ENU), radius r; t0/t1 override the end tangents for smooth polylines */
  seg(p0: Vec3, p1: Vec3, r: number, alpha = 1, t0?: Vec3, t1?: Vec3, u0 = 0) {
    const d = sub(p1, p0);
    const l = len(d);
    if (l < 1e-4) return;
    const t = mul(d, 1 / l);
    const base = this.pos.length / 3;
    const ends: Array<[Vec3, Vec3, number]> = [
      [p0, t0 ?? t, u0],
      [p1, t1 ?? t, u0 + l],
    ];
    for (const [p, tt, uu] of ends) {
      const q = enuToThree(p[0], p[1], p[2]);
      const m = enuToThree(tt[0], tt[1], tt[2]);
      for (const sd of [-1, 1]) {
        this.pos.push(q[0], q[1], q[2]);
        this.tan.push(m[0], m[1], m[2]);
        this.side.push(sd);
        this.rad.push(r);
        this.alpha.push(alpha);
        this.u.push(uu);
      }
    }
    this.idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  }
  /** a smooth polyline: shared tangents at the joints so the ribbon has no cracks */
  line(pts: Vec3[], r: number, alpha = 1) {
    let u = 0;
    const tanAt = (i: number) => norm(sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)]));
    for (let i = 0; i + 1 < pts.length; i++) {
      this.seg(pts[i], pts[i + 1], r, alpha, tanAt(i), tanAt(i + 1), u);
      u += len(sub(pts[i + 1], pts[i]));
    }
  }
  get triangles() {
    return this.idx.length / 3;
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("aTangent", new THREE.Float32BufferAttribute(this.tan, 3));
    g.setAttribute("aSide", new THREE.Float32BufferAttribute(this.side, 1));
    g.setAttribute("aRadius", new THREE.Float32BufferAttribute(this.rad, 1));
    g.setAttribute("aAlpha", new THREE.Float32BufferAttribute(this.alpha, 1));
    g.setAttribute("aU", new THREE.Float32BufferAttribute(this.u, 1));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    if (g.boundingSphere) g.boundingSphere.radius += 50; // ribbons widen in the shader
    return g;
  }
}

// ---- primitives ---------------------------------------------------------------

/** a box with orthonormal axes e1, e2, e3 (ENU) and half sizes; skip lists faces to leave out ("-3" = bottom) */
function obox(m: MeshAcc, c: Vec3, e: [Vec3, Vec3, Vec3], h: [number, number, number], skip: string[] = []) {
  const corner = (a: number, b: number, d: number) => add(add(add(c, mul(e[0], a * h[0])), mul(e[1], b * h[1])), mul(e[2], d * h[2]));
  for (let k = 0; k < 3; k++) {
    for (const sg of [-1, 1]) {
      if (skip.includes(`${sg < 0 ? "-" : "+"}${k + 1}`)) continue;
      const pts: Vec3[] = [];
      const quadCorners: Array<[number, number]> = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ];
      for (const [x, y] of quadCorners) {
        const co = [0, 0, 0];
        co[k] = sg;
        co[(k + 1) % 3] = x;
        co[(k + 2) % 3] = y;
        pts.push(corner(co[0], co[1], co[2]));
      }
      m.quad(pts[0], pts[1], pts[2], pts[3], mul(e[k], sg));
    }
  }
}

/** an axis-aligned box in the bridge frame */
function bbox(m: MeshAcc, s0: number, s1: number, n0: number, n1: number, z0: number, z1: number, skip: string[] = ["-3"]) {
  obox(m, P((s0 + s1) / 2, (n0 + n1) / 2, (z0 + z1) / 2), [AX, CX, UP], [Math.abs(s1 - s0) / 2, Math.abs(n1 - n0) / 2, Math.abs(z1 - z0) / 2], skip);
}

/** a beam of rectangular section from p0 to p1 (ENU): w across (perpendicular to the axis and to `up`), h along `up` */
function beam(m: MeshAcc, p0: Vec3, p1: Vec3, w: number, h: number, upHint: Vec3 = UP) {
  const d = sub(p1, p0);
  const l = len(d);
  const e1 = mul(d, 1 / l);
  let e2 = cross(e1, upHint);
  if (len(e2) < 1e-6) e2 = cross(e1, AX);
  e2 = norm(e2);
  const e3 = norm(cross(e2, e1));
  obox(m, mul(add(p0, p1), 0.5), [e1, e2, e3], [l / 2, w / 2, h / 2]);
}

/**
 * Extrude a plan polygon (bridge-frame offsets [ds, dn] from (cs, cn)) between
 * z0 and z1. Side faces flat-shaded; optional top cap.
 */
function prism(m: MeshAcc, cs: number, cn: number, poly: Array<[number, number]>, z0: number, z1: number, top = true) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const pts = area < 0 ? poly.slice().reverse() : poly;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const ds = b[0] - a[0];
    const dn = b[1] - a[1];
    const l = Math.hypot(ds, dn);
    if (l < 1e-5) continue;
    const out = norm(D(dn / l, -ds / l, 0));
    m.quad(P(cs + a[0], cn + a[1], z0), P(cs + b[0], cn + b[1], z0), P(cs + b[0], cn + b[1], z1), P(cs + a[0], cn + a[1], z1), out);
  }
  if (top) {
    const tris = THREE.ShapeUtils.triangulateShape(
      pts.map(([x, y]) => new THREE.Vector2(x, y)),
      [],
    );
    for (const [i, j, k] of tris) m.tri(P(cs + pts[i][0], cn + pts[i][1], z1), P(cs + pts[j][0], cn + pts[j][1], z1), P(cs + pts[k][0], cn + pts[k][1], z1), UP);
  }
}

/** a rectangular frustum: d0 x w0 at z0 to d1 x w1 at z1 (d along, w across), with a top cap */
function frustum(m: MeshAcc, cs: number, cn: number, d0: number, w0: number, d1: number, w1: number, z0: number, z1: number) {
  const c0: Vec3[] = [P(cs + d0 / 2, cn - w0 / 2, z0), P(cs + d0 / 2, cn + w0 / 2, z0), P(cs - d0 / 2, cn + w0 / 2, z0), P(cs - d0 / 2, cn - w0 / 2, z0)];
  const c1: Vec3[] = [P(cs + d1 / 2, cn - w1 / 2, z1), P(cs + d1 / 2, cn + w1 / 2, z1), P(cs - d1 / 2, cn + w1 / 2, z1), P(cs - d1 / 2, cn - w1 / 2, z1)];
  const centre = P(cs, cn, (z0 + z1) / 2);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const nrm = norm(cross(sub(c0[j], c0[i]), sub(c1[i], c0[i])));
    const mid = mul(add(add(c0[i], c0[j]), add(c1[i], c1[j])), 0.25);
    const out = dot(nrm, sub(mid, centre)) < 0 ? mul(nrm, -1) : nrm;
    m.quad(c0[i], c0[j], c1[j], c1[i], out);
  }
  m.quad(c1[0], c1[1], c1[2], c1[3], UP);
}

/**
 * Plan of a tower leg (or pylon): a d x w rectangle (d along, w across) whose
 * corners step back cell by cell (the omitted outside cells), and optionally a
 * recessed centre panel on each face (the fluted crown). From the overlook the
 * steps make the thin alternating light and shadow stripes of ref/01.
 */
function legPlan(d: number, w: number, steps: number, flutes: boolean, step: [number, number] = [1.2, 0.6]): Array<[number, number]> {
  const hd = d / 2;
  const hw = w / 2;
  const r = 0.3;
  const corners: Array<[number, number]> = [
    [hd, -hw],
    [hd, hw],
    [-hd, hw],
    [-hd, -hw],
  ];
  const out: Array<[number, number]> = [];
  for (let i = 0; i < 4; i++) {
    const K = corners[i];
    const prev = corners[(i + 3) % 4];
    const next = corners[(i + 1) % 4];
    const din = norm2(K[0] - prev[0], K[1] - prev[1]);
    const dout = norm2(next[0] - K[0], next[1] - K[1]);
    // a staircase of `steps` corner cells: back along the incoming face, then in, alternately
    const alongS = Math.abs(din[0]) > 0.5;
    const wIn = alongS ? step[0] : step[1]; // step size along din
    const sOut = alongS ? step[1] : step[0]; // step size along dout
    let q: [number, number] = [K[0] - din[0] * wIn * steps, K[1] - din[1] * wIn * steps];
    out.push(q);
    for (let k = 0; k < steps; k++) {
      q = [q[0] + dout[0] * sOut, q[1] + dout[1] * sOut];
      out.push(q);
      q = [q[0] + din[0] * wIn, q[1] + din[1] * wIn];
      out.push(q);
    }
    if (steps === 0) out.push([K[0], K[1]]);
    if (flutes) {
      // recessed centre panel on the face from K to next (the fluted crown of the legs)
      const c = Math.max(sOut * steps, 0.6);
      const A0: [number, number] = [K[0] + dout[0] * c, K[1] + dout[1] * c];
      const B0: [number, number] = [next[0] - dout[0] * c, next[1] - dout[1] * c];
      const inward: [number, number] = [-dout[1], dout[0]];
      for (const [t, deep] of [
        [0.28, false],
        [0.28, true],
        [0.72, true],
        [0.72, false],
      ] as Array<[number, boolean]>) {
        const x = A0[0] + (B0[0] - A0[0]) * t + (deep ? inward[0] * r : 0);
        const y = A0[1] + (B0[1] - A0[1]) * t + (deep ? inward[1] * r : 0);
        out.push([x, y]);
      }
    }
  }
  return out;
}
const norm2 = (x: number, y: number): [number, number] => {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
};

// ---- lights and sketch -----------------------------------------------------------

export type BridgeLightKind = "roadway" | "aviation" | "cableLantern" | "flood" | "navigation";

export type BridgeLight = {
  kind: BridgeLightKind;
  /** ENU metres */
  position: Vec3;
  /** three.js world */
  three: Vec3;
  /** for floodlights: unit aim direction, ENU */
  direction?: Vec3;
  /** for floodlights: cone half-angle (rad) */
  spread?: number;
  /** linear RGB, roughly normalised */
  color: [number, number, number];
  /** relative intensity within its kind (1 = typical) */
  intensity: number;
  /** aviation lights blink; others are steady */
  blink?: { period: number; phase: number };
};

export type SketchKind = "tower" | "strut" | "bracing" | "cable" | "deck" | "truss" | "suspender" | "pier" | "approach";

export type SketchLine = {
  kind: SketchKind;
  /** ENU metres; project with geo.projectEnu */
  points: Vec3[];
  /** stroke weight hint, 0..1 */
  weight: number;
  /** drawing order for the self-drawing sketch: lower first */
  order: number;
};

const SODIUM: [number, number, number] = [1, 0.62, 0.28];
const AV_RED: [number, number, number] = [1, 0.05, 0.03];
const FLOOD: [number, number, number] = [1, 0.7, 0.38];

// ---- build --------------------------------------------------------------------

export type BridgeBuildOptions = {
  /** ENU position of the viewer; parts far from it are built with less detail. Default: the desktop camera. */
  viewer?: Vec3;
  /** ground height (m above MSL) under the approach bents and pylons; default: carry them to 3 m below sea level and let the terrain hide them */
  groundZ?: (x: number, y: number) => number;
  /** light standard spacing along each side (m), default 15.24 */
  lampSpacing?: number;
};

export type BridgeModel = {
  meshes: Record<MeshSlot, THREE.BufferGeometry>;
  wires: Record<WireKind, THREE.BufferGeometry>;
  lights: BridgeLight[];
  sketch: SketchLine[];
  /** triangles per slot (a wire segment is 2), and the main-thread time spent building */
  stats: { triangles: Record<string, number>; total: number; buildMs: number };
};

/** Build the whole bridge at once (about 30 ms on an M-series Mac). */
export function buildBridge(opts: BridgeBuildOptions = {}): BridgeModel {
  const steps = buildBridgeSteps(opts);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * The same build in slices of a few milliseconds each, so it can run across
 * idle callbacks or frames without blocking scrolling: call next() until done;
 * each yield names the part just finished.
 */
export function* buildBridgeSteps(opts: BridgeBuildOptions = {}): Generator<string, BridgeModel, void> {
  const now = () => (typeof performance !== "undefined" ? performance.now() : 0);
  let busy = 0;
  let mark = now();
  const slice = (name: string) => {
    busy += now() - mark;
    return name;
  };
  const viewer = opts.viewer ?? CAMERA_PRESETS.desktop.position;
  const ground = (s: number, n: number) => {
    const p = P(s, n, 0);
    return opts.groundZ ? opts.groundZ(p[0], p[1]) : -3;
  };
  const lampSpacing = opts.lampSpacing ?? DECK.lampSpacing;

  const M: Record<Exclude<MeshSlot, "cars">, MeshAcc> = { paint: new MeshAcc(), asphalt: new MeshAcc(), concrete: new MeshAcc(), walkway: new MeshAcc(), steelDark: new MeshAcc(), net: new MeshAcc() };
  const W: Record<WireKind, WireAcc> = {
    cable: new WireAcc(),
    suspender: new WireAcc(),
    truss: new WireAcc(),
    bracing: new WireAcc(),
    rail: new WireAcc(),
    post: new WireAcc(),
    lamp: new WireAcc(),
  };
  const lights: BridgeLight[] = [];
  const sketch: SketchLine[] = [];
  const light = (l: Omit<BridgeLight, "three">) => lights.push({ ...l, three: enuToThree(l.position[0], l.position[1], l.position[2]) });

  // ---- towers ----
  for (const which of ["north", "south"] as const) {
    const ts = TOWER_S[which];
    const centre = P(ts, 0, 120);
    const far = len(sub(centre, viewer)) > 900;
    const detail = !far;
    const pierTop = PIER_TOP[which];
    const road = TOWERS[which].roadway;

    const tierAt = (z: number) => LEG_TIERS.find((t) => z <= t.top) ?? LEG_TIERS[LEG_TIERS.length - 1];

    for (const side of [-1, 1]) {
      const cn = side * CABLE_N;
      let z0: number = pierTop;
      const outline: Vec3[][] = [[], [], [], []];
      for (const tier of LEG_TIERS) {
        const top = tier === LEG_TIERS[LEG_TIERS.length - 1];
        prism(M.paint, ts, cn, legPlan(tier.d, tier.w, detail ? tier.steps : 0, detail && top, tier.step), z0, tier.top, true);
        // a thin cornice at each setback: the photos show a crisp lit ledge
        if (tier.top < 221) bbox(M.paint, ts - tier.d / 2 - 0.15, ts + tier.d / 2 + 0.15, cn - tier.w / 2 - 0.15, cn + tier.w / 2 + 0.15, tier.top - 0.7, tier.top);
        const cs: Array<[number, number]> = [
          [tier.d / 2, tier.w / 2],
          [tier.d / 2, -tier.w / 2],
          [-tier.d / 2, -tier.w / 2],
          [-tier.d / 2, tier.w / 2],
        ];
        cs.forEach(([a, b], k) => {
          outline[k].push(P(ts + a, cn + b, z0), P(ts + a, cn + b, tier.top));
        });
        z0 = tier.top;
      }
      for (const o of outline) sketch.push({ kind: "tower", points: o, weight: 1, order: 0 });
      // the crown: a cornice, the domed housing over the cable saddle, the lantern pedestal
      const topTier = LEG_TIERS[LEG_TIERS.length - 1];
      bbox(M.paint, ts - topTier.d / 2 - 0.3, ts + topTier.d / 2 + 0.3, cn - topTier.w / 2 - 0.3, cn + topTier.w / 2 + 0.3, 221.5, 222.4);
      frustum(M.paint, ts, cn, topTier.d + 0.2, topTier.w + 0.2, topTier.d * 0.62, topTier.w * 0.5, 222.4, 225.4);
      frustum(M.paint, ts, cn, topTier.d * 0.62, topTier.w * 0.5, topTier.d * 0.3, topTier.w * 0.3, 225.4, 226.3);
      bbox(M.paint, ts - 0.45, ts + 0.45, cn - 0.45, cn + 0.45, 226.3, 227.2);
      // steady red obstruction lights on the tower tops (ref/13 and ref/14 show them lit in every frame)
      light({ kind: "aviation", position: P(ts, cn, 227.9), color: AV_RED, intensity: 1 });
      // floodlights: at the roadway either side of the leg, and at the pier, aimed up the faces
      for (const f of [-1, 1]) {
        const legAtRoad = tierAt(road + 2);
        light({ kind: "flood", position: P(ts + f * (legAtRoad.d / 2 + 5), cn, road + 1.2), direction: norm(D(-f * 0.07, 0, 1)), spread: 0.32, color: FLOOD, intensity: 1 });
        light({ kind: "flood", position: P(ts + f * (LEG_TIERS[0].d / 2 + 6), cn, pierTop + 1), direction: norm(D(-f * 0.1, 0, 1)), spread: 0.3, color: FLOOD, intensity: 0.7 });
      }
      light({ kind: "flood", position: P(ts, cn + side * (tierAt(road + 2).w / 2 + 6), road + 1.2), direction: norm(D(0, -side * 0.07, 1)), spread: 0.32, color: FLOOD, intensity: 0.8 });
    }

    // portal struts above the deck, with the deco ribbing and stepped corners
    for (const [zb, zt] of PORTAL_STRUTS) {
      const tier = tierAt((zb + zt) / 2);
      const inner = CABLE_N - tier.w / 2;
      const depth = tier.d - 2 * Math.max(1.2, tier.step[0] * tier.steps);
      bbox(M.paint, ts - depth / 2, ts + depth / 2, -inner - 0.4, inner + 0.4, zb, zt, []);
      // sketch on the north faces, the ones the Marin overlooks see
      sketch.push({ kind: "strut", points: [P(ts + depth / 2, -inner, zb), P(ts + depth / 2, inner, zb)], weight: 0.8, order: 1 });
      sketch.push({ kind: "strut", points: [P(ts + depth / 2, -inner, zt), P(ts + depth / 2, inner, zt)], weight: 0.8, order: 1 });
      // a cornice band along the bottom edge, both faces
      for (const f of [-1, 1]) {
        const sf = ts + f * (depth / 2);
        bbox(M.paint, Math.min(sf, sf + f * 0.3), Math.max(sf, sf + f * 0.3), -inner, inner, zb, zb + 0.7, []);
        bbox(M.paint, Math.min(sf, sf + f * 0.25), Math.max(sf, sf + f * 0.25), -inner, inner, zt - 0.6, zt, []);
        if (detail) {
          // vertical ribs across the face
          const ribs = Math.floor((2 * inner - 2) / 1.5);
          for (let i = 0; i < ribs; i++) {
            const n = -inner + 1 + (i + 0.5) * ((2 * inner - 2) / ribs);
            bbox(M.paint, Math.min(sf, sf + f * 0.3), Math.max(sf, sf + f * 0.3), n - 0.22, n + 0.22, zb + 1.3, zt - 1.1, []);
          }
        }
      }
      // the openings have rounded corners (ref/01): a concave fillet under the strut (the
      // top corners of the opening below) and over it (the bottom corners of the opening above),
      // built as thin slices; the far tower gets fewer slices
      const fillet = (nIn: number, sd: number, zEdge: number, dir: number, R: number) => {
        const N = detail ? 7 : 3;
        for (let k = 0; k < N; k++) {
          const h0 = (k * R) / N;
          const h1 = ((k + 1) * R) / N;
          const hm = (h0 + h1) / 2;
          const w = R - Math.sqrt(Math.max(0, R * R - (R - hm) * (R - hm)));
          if (w < 0.05) continue;
          const z0 = dir < 0 ? zEdge - h1 : zEdge + h0;
          const z1 = dir < 0 ? zEdge - h0 : zEdge + h1;
          bbox(M.paint, ts - depth / 2, ts + depth / 2, Math.min(nIn, nIn - sd * w), Math.max(nIn, nIn - sd * w), z0, z1, []);
        }
      };
      for (const sd of [-1, 1]) {
        const nIn = sd * inner;
        fillet(nIn, sd, zb, -1, 3.2);
        if (zt < 220) fillet(nIn, sd, zt, 1, 2.4);
      }
    }

    // below the deck: a strut ~10 m under the truss, an X, a strut, a second X toward the pier
    {
      const tier1 = LEG_TIERS[1];
      const tier0 = LEG_TIERS[0];
      const inner1 = CABLE_N - tier1.w / 2;
      const inner0 = CABLE_N - tier0.w / 2;
      const [u0, u1] = LOWER_BRACING.upperStrut;
      const [m0, m1] = LOWER_BRACING.midStrut;
      const dep = tier1.d - 3;
      bbox(M.paint, ts - dep / 2, ts + dep / 2, -inner1 - 0.4, inner1 + 0.4, u0, u1, []);
      bbox(M.paint, ts - dep / 2, ts + dep / 2, -inner0 - 0.4, inner0 + 0.4, m0, m1, []);
      const xs: Array<[number, number, number, number]> = [[u0, inner1, m1, inner0]];
      if (m0 - pierTop > 9) {
        xs.push([m0, inner0, pierTop + 2.5, inner0]);
        bbox(M.paint, ts - dep / 2, ts + dep / 2, -inner0 - 0.4, inner0 + 0.4, pierTop, pierTop + 2.5, []);
      }
      for (const [zt, nt, zb, nb] of xs) {
        for (const f of [-1, 1]) {
          // an X in each face plane of the tower
          const sf = ts + f * (dep / 2 - 1.2);
          beam(M.paint, P(sf, -nt, zt), P(sf, nb, zb), 2.4, 2.2, AX);
          beam(M.paint, P(sf, nt, zt), P(sf, -nb, zb), 2.4, 2.2, AX);
        }
        const sf = ts + dep / 2;
        sketch.push({ kind: "bracing", points: [P(sf, -nt, zt), P(sf, nb, zb)], weight: 0.6, order: 2 });
        sketch.push({ kind: "bracing", points: [P(sf, nt, zt), P(sf, -nb, zb)], weight: 0.6, order: 2 });
      }
    }

    // the pier, and at the south tower the fender ring around it
    if (which === "north") {
      prism(M.concrete, ts, 0, roundedRect(26, 44, 3, 4), -6, pierTop, true);
      sketch.push({ kind: "pier", points: roundedRect(26, 44, 3, 4).map(([a, b]) => P(ts + a, b, pierTop)).concat([P(ts + 13, -19, pierTop)]), weight: 0.5, order: 3 });
    } else {
      prism(M.concrete, ts, 0, roundedRect(30, 48, 4, 4), -6, pierTop, true);
      fender(M.concrete, ts);
      const ring = superEllipse(23.6, 45.7, 3.2, 48).map(([a, b]) => P(ts + a, b, 4.5));
      sketch.push({ kind: "pier", points: [...ring, ring[0]], weight: 0.5, order: 3 });
    }
    yield slice(`tower.${which}`);
    mark = now();
  }

  // ---- main cables, cable bands and suspenders ----
  const sNorthEnd = SIDE_END_S.north;
  const sSouthEnd = SIDE_END_S.south;
  for (const side of [-1, 1]) {
    const n = side * CABLE_N;
    // sampled every 4 m, every 1 m near the saddles, with a vertex exactly on each saddle (the kink)
    const ss: number[] = [];
    for (let s = sSouthEnd; s < sNorthEnd - 0.5; ) {
      ss.push(s);
      const toSaddle = Math.min(Math.abs(s - HALF), Math.abs(s + HALF));
      s += toSaddle < 16 ? 1 : 4;
    }
    ss.push(sNorthEnd, HALF, -HALF);
    ss.sort((a, b) => a - b);
    const pts: Vec3[] = ss.filter((s, i) => i === 0 || s - ss[i - 1] > 0.3).map((s) => P(s, n, cableZ(s)));
    W.cable.line(pts, BRIDGE_AXIS.cableDiameter / 2);
    sketch.push({ kind: "cable", points: pts.filter((_, i) => i % 3 === 0 || i === pts.length - 1), weight: 0.9, order: 4 });
    // into the anchorages past the end pylons
    for (const [sEnd, sAnch] of [
      [sNorthEnd, sNorthEnd + 75],
      [sSouthEnd, sSouthEnd - 150],
    ] as Array<[number, number]>) {
      W.cable.seg(P(sEnd, n, cableZ(sEnd)), P(sAnch, n, roadwayZ(sAnch) - 12), BRIDGE_AXIS.cableDiameter / 2);
    }

    const hangers: number[] = [];
    for (let k = 1; k < 84; k++) hangers.push(-HALF + k * MAIN_PANEL);
    for (let k = 1; k <= 21; k++) hangers.push(HALF + k * SIDE_PANEL, -HALF - k * SIDE_PANEL);
    for (const s of hangers) {
      const zc = cableZ(s);
      const tdir = norm(D(1, 0, cableSlope(s)));
      // the cable band: a short, slightly fatter sleeve on the cable
      W.cable.seg(sub(P(s, n, zc), mul(tdir, 0.8)), add(P(s, n, zc), mul(tdir, 0.8)), 0.56);
      // the suspender pair: two 2 11/16 in ropes looped over the band, so four legs
      // hang either side of the cable; together they read as one ~0.35 m line (ref/02)
      const zBottom = zTopChord(s) + 0.3;
      W.suspender.seg(P(s, n, zc - 0.45), P(s, n, zBottom), SUSPENDER_RADIUS.group);
      sketch.push({ kind: "suspender", points: [P(s, n, zc), P(s, n, zBottom)], weight: 0.35, order: 6 });
    }
    // cable lanterns (red outline lights): mid-span, quarter points, near the saddles and over the side spans
    for (const s of [0, -HALF / 2, HALF / 2, -HALF + 60, HALF - 60, -HALF - SIDE_SPAN / 2, HALF + SIDE_SPAN / 2]) {
      light({ kind: "cableLantern", position: P(s, n, cableZ(s) + 0.9), color: AV_RED, intensity: 0.6 });
    }
  }

  yield slice("cables");
  mark = now();

  // ---- the suspended deck: main span and both side spans ----
  const deckRanges: Array<[number, number]> = [
    [-HALF + LEG_TIERS[2].d / 2 + 0.2, HALF - LEG_TIERS[2].d / 2 - 0.2],
    [HALF + LEG_TIERS[2].d / 2 + 0.2, sNorthEnd],
    [sSouthEnd, -HALF - LEG_TIERS[2].d / 2 - 0.2],
  ];
  for (const [sa, sb] of deckRanges) {
    buildTrussDeck(M, W, sketch, sa, sb);
    yield slice("truss");
    mark = now();
  }

  // the roadway, curbs, median and sidewalks run continuously from end to end
  const sRoadSouth = sSouthEnd - 430;
  const sRoadNorth = sNorthEnd + 280;
  band(M.asphalt, M.paint, sRoadSouth, sRoadNorth, -DECK.roadHalf, DECK.roadHalf, (s) => roadwayZ(s), (s) => roadwayZ(s) - 0.35, true);
  band(M.walkway, M.walkway, sRoadSouth, sRoadNorth, -0.3, 0.3, (s) => roadwayZ(s) + 0.81, (s) => roadwayZ(s), false);
  for (const side of [-1, 1]) {
    // traffic barrier at the curb
    band(M.paint, M.paint, sRoadSouth, sRoadNorth, side * DECK.roadHalf - 0.15, side * DECK.roadHalf + 0.15, (s) => roadwayZ(s) + 0.85, (s) => roadwayZ(s), false);
    sketch.push({ kind: "deck", points: sampleLine(sRoadSouth, sRoadNorth, 30, (s) => P(s, side * DECK.roadHalf, roadwayZ(s) + 0.2)), weight: 0.6, order: 5 });
    // sidewalks: interrupted at the tower legs, where they swing round the outside
    for (const which of ["north", "south"] as const) {
      const ts = TOWER_S[which];
      const tier = LEG_TIERS[2];
      const nOut = side * (CABLE_N + tier.w / 2);
      const s0 = ts - tier.d / 2 - 2.5;
      const s1 = ts + tier.d / 2 + 2.5;
      const nEdge = nOut + side * 3.2;
      const nWalk = side * (DECK.roadHalf + 0.15);
      const zr = roadwayZ(ts);
      bbox(M.walkway, s0, s1, Math.min(nOut, nEdge), Math.max(nOut, nEdge), zr - 0.5, zr + DECK.walkRise, ["-3"]);
      bbox(M.paint, s0, s1, Math.min(nOut, nEdge), Math.max(nOut, nEdge), zr - 1.6, zr - 0.5, ["+3"]);
      // the connectors from the sidewalk out to the bypass, either side of the leg
      for (const [c0, c1] of [
        [s0, ts - tier.d / 2],
        [ts + tier.d / 2, s1],
      ]) {
        bbox(M.walkway, c0, c1, Math.min(nWalk, nOut), Math.max(nWalk, nOut), zr - 0.5, zr + DECK.walkRise, ["-3"]);
        bbox(M.paint, c0, c1, Math.min(nWalk, nOut), Math.max(nWalk, nOut), zr - 1.6, zr - 0.5, ["+3"]);
      }
      W.rail.seg(P(s0, nEdge, zr + 1.4), P(s1, nEdge, zr + 1.4), 0.06);
      W.rail.seg(P(s0, nEdge, zr + 0.75), P(s1, nEdge, zr + 0.75), 0.53, 0.55);
    }
    const walkRanges: Array<[number, number]> = [
      [sRoadSouth, -HALF - LEG_TIERS[2].d / 2],
      [-HALF + LEG_TIERS[2].d / 2, HALF - LEG_TIERS[2].d / 2],
      [HALF + LEG_TIERS[2].d / 2, sRoadNorth],
    ];
    for (const [sa, sb] of walkRanges) {
      const n0 = side * DECK.roadHalf + side * 0.15;
      const n1 = side * DECK.walkOuter;
      band(M.walkway, M.paint, sa, sb, Math.min(n0, n1), Math.max(n0, n1), (s) => roadwayZ(s) + DECK.walkRise, (s) => roadwayZ(s) - 0.3, true);
      // the outer railing: a top rail, and the balusters as one wire whose alpha is their
      // fill ratio as seen from the overlook (~35 % face-on, denser at the oblique angle)
      const railN = side * (DECK.walkOuter + 0.25);
      W.rail.line(sampleLine(sa, sb, 7.6, (s) => P(s, railN, roadwayZ(s) + DECK.walkRise + DECK.railHeight)), 0.06);
      W.rail.line(sampleLine(sa, sb, 7.6, (s) => P(s, railN, roadwayZ(s) + DECK.walkRise + DECK.railHeight / 2)), DECK.railHeight / 2, 0.55);
    }
  }

  yield slice("roadway");
  mark = now();

  // light standards: fluted posts on the curb barrier with the arm bent over the roadway
  {
    const ranges: Array<[number, number]> = [[sSouthEnd - 400, sNorthEnd + 250]];
    for (const [sa, sb] of ranges) {
      for (let s = sa + lampSpacing / 2; s < sb; s += lampSpacing) {
        if (Math.abs(Math.abs(s) - HALF) < LEG_TIERS[2].d / 2 + 3) continue;
        for (const side of [-1, 1]) {
          const nPost = side * (DECK.roadHalf + 0.35);
          const zb = roadwayZ(s) + DECK.walkRise;
          const zt = zb + DECK.lampHeight;
          W.post.seg(P(s, nPost, zb), P(s, nPost, zt - 0.6), 0.13);
          const arm1 = P(s, nPost - side * 0.5, zt);
          const arm2 = P(s, nPost - side * 1.4, zt + 0.05);
          W.post.seg(P(s, nPost, zt - 0.6), arm1, 0.09);
          W.post.seg(arm1, arm2, 0.08);
          W.lamp.seg(P(s, nPost - side * 1.25, zt - 0.12), P(s, nPost - side * 1.9, zt - 0.12), 0.2);
          light({ kind: "roadway", position: P(s, nPost - side * 1.55, zt - 0.4), color: SODIUM, intensity: 1 });
        }
      }
    }
  }

  // navigation lights under mid-span: green on the channel centreline, white either side
  light({ kind: "navigation", position: P(0, 0, zBottomChord(0) - 0.6), color: [0.1, 1, 0.3], intensity: 0.8 });
  for (const side of [-1, 1]) light({ kind: "navigation", position: P(0, side * CABLE_N, zBottomChord(0) - 0.6), color: [1, 0.95, 0.85], intensity: 0.5 });

  // ---- the ends: pylons, the Fort Point arch, anchorages and approach viaducts ----
  buildEnds(M, W, sketch, ground);
  yield slice("ends");
  mark = now();

  const meshes = {} as Record<MeshSlot, THREE.BufferGeometry>;
  const wires = {} as Record<WireKind, THREE.BufferGeometry>;
  const triangles: Record<string, number> = {};
  let total = 0;
  for (const k of Object.keys(M) as Array<Exclude<MeshSlot, "cars">>) {
    meshes[k] = M[k].geometry();
    triangles[`mesh.${k}`] = M[k].triangles;
    total += M[k].triangles;
  }
  meshes.cars = buildCarSlots();
  triangles["mesh.cars"] = (meshes.cars.index?.count ?? 0) / 3;
  total += triangles["mesh.cars"];
  for (const k of Object.keys(W) as WireKind[]) {
    wires[k] = W[k].geometry();
    triangles[`wire.${k}`] = W[k].triangles;
    total += W[k].triangles;
  }
  slice("geometry");
  return { meshes, wires, lights, sketch, stats: { triangles, total, buildMs: busy } };
}

// ---- traffic ----------------------------------------------------------------------

/**
 * The cars are real boxes (a body and a cabin; trucks and buses one tall box), animated in the
 * vertex shader (materials/bridge.ts): six lanes, each a stream of cells moving at the lane's
 * speed; a cell holds a car or not by a hash, the same hash the roadway shader uses for the
 * cars' contact shadows. Each slot here is one cell position along its lane; the shader picks
 * which cell it shows. Positions are all one point (the shadow-map pass draws them as nothing).
 */
export const CAR_RANGE = { s0: -(HALF + SIDE_SPAN) - 430, s1: HALF + SIDE_SPAN + 280, minSpacing: 17 } as const;

function buildCarSlots(): THREE.BufferGeometry {
  const perLane = Math.ceil((CAR_RANGE.s1 - CAR_RANGE.s0) / CAR_RANGE.minSpacing) + 1;
  // two boxes per car (body, cabin), five faces each (no bottom), four corners per face
  const faces: Array<{ n: Vec3; c: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], c: [[0, -0.5, 1], [1, -0.5, 1], [1, 0.5, 1], [0, 0.5, 1]] },
    { n: [1, 0, 0], c: [[1, -0.5, 0], [1, 0.5, 0], [1, 0.5, 1], [1, -0.5, 1]] },
    { n: [-1, 0, 0], c: [[0, 0.5, 0], [0, -0.5, 0], [0, -0.5, 1], [0, 0.5, 1]] },
    { n: [0, 1, 0], c: [[1, 0.5, 0], [0, 0.5, 0], [0, 0.5, 1], [1, 0.5, 1]] },
    { n: [0, -1, 0], c: [[0, -0.5, 0], [1, -0.5, 0], [1, -0.5, 1], [0, -0.5, 1]] },
  ];
  const nCars = 6 * perLane;
  const nv = nCars * 2 * faces.length * 4;
  const pos = new Float32Array(nv * 3);
  const nor = new Float32Array(nv * 3);
  const corner = new Float32Array(nv * 3);
  const car = new Float32Array(nv * 3);
  const idx = new Uint32Array(nCars * 2 * faces.length * 6);
  const anchor = enuToThree(...P(0, 0, roadwayZ(0)));
  let v = 0;
  let t = 0;
  for (let lane = 0; lane < 6; lane++) {
    for (let k = 0; k < perLane; k++) {
      for (let part = 0; part < 2; part++) {
        for (const f of faces) {
          const b = v;
          for (const c of f.c) {
            pos.set(anchor, v * 3);
            nor.set(f.n, v * 3);
            corner.set(c, v * 3);
            car.set([lane, k, part], v * 3);
            v++;
          }
          idx.set([b, b + 1, b + 2, b, b + 2, b + 3], t);
          t += 6;
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setAttribute("aCorner", new THREE.BufferAttribute(corner, 3));
  g.setAttribute("aCar", new THREE.BufferAttribute(car, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(...anchor), 1500);
  return g;
}

// ---- deck pieces ---------------------------------------------------------------

function sampleLine(sa: number, sb: number, step: number, f: (s: number) => Vec3): Vec3[] {
  const n = Math.max(1, Math.ceil((sb - sa) / step));
  const out: Vec3[] = [];
  for (let i = 0; i <= n; i++) out.push(f(sa + ((sb - sa) * i) / n));
  return out;
}

/**
 * A band along the deck from sa to sb between n0 and n1, following the
 * roadway profile: top surface into `topAcc` (uv = (n, s) in metres), the
 * sides and underside into `restAcc`.
 */
function band(topAcc: MeshAcc, restAcc: MeshAcc, sa: number, sb: number, n0: number, n1: number, zt: (s: number) => number, zb: (s: number) => number, underside: boolean, step = 15) {
  const n = Math.max(1, Math.ceil((sb - sa) / step));
  for (let i = 0; i < n; i++) {
    const a = sa + ((sb - sa) * i) / n;
    const b = sa + ((sb - sa) * (i + 1)) / n;
    topAcc.quad(P(a, n0, zt(a)), P(b, n0, zt(b)), P(b, n1, zt(b)), P(a, n1, zt(a)), UP, [n0, a, n0, b, n1, b, n1, a]);
    if (underside) restAcc.quad(P(a, n0, zb(a)), P(b, n0, zb(b)), P(b, n1, zb(b)), P(a, n1, zb(a)), mul(UP, -1));
    restAcc.quad(P(a, n0, zb(a)), P(b, n0, zb(b)), P(b, n0, zt(b)), P(a, n0, zt(a)), mul(CX, -1));
    restAcc.quad(P(a, n1, zb(a)), P(b, n1, zb(b)), P(b, n1, zt(b)), P(a, n1, zt(a)), CX);
  }
}

/**
 * The stiffening trusses (Warren with verticals, 7.6 m deep, panel points at
 * the suspenders and half-way between), the floor beams, the bottom lateral
 * bracing, and the fascia of the top chord that reads as the red edge of the
 * deck.
 */
function buildTrussDeck(M: Record<Exclude<MeshSlot, "cars">, MeshAcc>, W: Record<WireKind, WireAcc>, sketch: SketchLine[], sa: number, sb: number) {
  const main = sa < 0 && sb > 0;
  const panel = main ? MAIN_PANEL : SIDE_PANEL;
  // half-panel nodes aligned with the suspenders (main span: from -HALF; side spans: from the tower)
  const origin = main ? -HALF : sa > 0 ? HALF : -HALF;
  const half = panel / 2;
  const kStart = Math.ceil((sa - origin) / half);
  const kEnd = Math.floor((sb - origin) / half);
  const nodes: number[] = [sa];
  for (let k = kStart; k <= kEnd; k++) {
    const s = origin + k * half;
    if (s > sa + 0.5 && s < sb - 0.5) nodes.push(s);
  }
  nodes.push(sb);
  const onPanel = (s: number) => {
    const x = (s - origin) / panel;
    return Math.abs(x - Math.round(x)) < 1e-3;
  };

  for (const side of [-1, 1]) {
    const n = side * CABLE_N;
    // top chord + fascia: a solid band (mesh) with a coverage wire as an anti-aliasing backstop
    band(M.paint, M.paint, sa, sb, n - 0.45, n + 0.45, (s) => zTopChord(s) + 0.55, (s) => zTopChord(s) - 0.75, true, 7.6);
    W.truss.line(sampleLine(sa, sb, 7.6, (s) => P(s, n, zTopChord(s) - 0.1)), 0.62);
    // bottom chord
    W.truss.line(sampleLine(sa, sb, 7.6, (s) => P(s, n, zBottomChord(s))), 0.45);
    // web: verticals at every node, diagonals alternating (Warren)
    const zig: Vec3[] = [];
    nodes.forEach((s, i) => {
      W.truss.seg(P(s, n, zBottomChord(s)), P(s, n, zTopChord(s) - 0.6), 0.32);
      zig.push(P(s, n, i % 2 === 0 ? zBottomChord(s) : zTopChord(s) - 0.6));
      if (i + 1 < nodes.length) {
        const s2 = nodes[i + 1];
        const up = i % 2 === 0;
        W.truss.seg(P(s, n, up ? zBottomChord(s) : zTopChord(s) - 0.6), P(s2, n, up ? zTopChord(s2) - 0.6 : zBottomChord(s2)), 0.38);
      }
    });
    sketch.push({ kind: "truss", points: zig, weight: 0.45, order: 7 });
    sketch.push({ kind: "deck", points: sampleLine(sa, sb, 30, (s) => P(s, n, zTopChord(s) + 0.55)), weight: 0.9, order: 5 });
    sketch.push({ kind: "deck", points: sampleLine(sa, sb, 30, (s) => P(s, n, zBottomChord(s))), weight: 0.6, order: 5 });
  }
  // floor beams at the suspender panel points, and the lateral bracing between the bottom chords
  for (let i = 0; i < nodes.length; i++) {
    const s = nodes[i];
    const atPanel = onPanel(s) || i === 0 || i === nodes.length - 1;
    if (!atPanel) continue;
    bbox(M.steelDark, s - 0.4, s + 0.4, -CABLE_N, CABLE_N, zBottomChord(s) - 0.4, zBottomChord(s) + 0.5, []);
    bbox(M.steelDark, s - 0.35, s + 0.35, -CABLE_N, CABLE_N, roadwayZ(s) - 1.9, roadwayZ(s) - 0.35, ["+3"]);
    // a light diagonal web in each floor truss, seen from below
    W.bracing.seg(P(s, -CABLE_N, zBottomChord(s)), P(s, 0, roadwayZ(s) - 1.9), 0.18);
    W.bracing.seg(P(s, CABLE_N, zBottomChord(s)), P(s, 0, roadwayZ(s) - 1.9), 0.18);
  }
  const panels = nodes.filter((s, i) => onPanel(s) || i === 0 || i === nodes.length - 1);
  for (let i = 0; i + 1 < panels.length; i++) {
    const a = panels[i];
    const b = panels[i + 1];
    W.bracing.seg(P(a, -CABLE_N, zBottomChord(a)), P(b, CABLE_N, zBottomChord(b)), 0.2);
    W.bracing.seg(P(a, CABLE_N, zBottomChord(a)), P(b, -CABLE_N, zBottomChord(b)), 0.2);
  }
  // the suicide-deterrent net (complete January 2024): marine-grade stainless mesh 20 ft
  // below the sidewalks, reaching 20 ft out over the water, on outrigger arms at each
  // panel point. The mesh is one translucent surface (slot "net", alpha ~0.3 in the material).
  for (const side of [-1, 1]) {
    const nIn = side * (CABLE_N + 0.5);
    const nOut = side * (CABLE_N + 0.5 + DECK.netReach);
    const zIn = (s: number) => roadwayZ(s) + DECK.walkRise - DECK.netDrop;
    const zOut = (s: number) => zIn(s) - 0.6;
    const n = Math.max(1, Math.ceil((sb - sa) / 15));
    for (let i = 0; i < n; i++) {
      const a = sa + ((sb - sa) * i) / n;
      const b = sa + ((sb - sa) * (i + 1)) / n;
      M.net.quad(P(a, nIn, zIn(a)), P(b, nIn, zIn(b)), P(b, nOut, zOut(b)), P(a, nOut, zOut(a)), UP, [nIn, a, nIn, b, nOut, b, nOut, a]);
    }
    W.bracing.line(sampleLine(sa, sb, 7.6, (s) => P(s, nOut, zOut(s))), 0.1);
    for (const s of panels) {
      if (s <= sa + 0.5 || s >= sb - 0.5) continue;
      W.bracing.seg(P(s, side * CABLE_N, zIn(s) + 0.3), P(s, nOut, zOut(s)), 0.14);
    }
  }

  // stringers under the roadway
  for (const nn of [-6.5, 0, 6.5]) band(M.steelDark, M.steelDark, sa, sb, nn - 0.25, nn + 0.25, (s) => roadwayZ(s) - 0.35, (s) => roadwayZ(s) - 1.9, true, 15);
}

// ---- piers ---------------------------------------------------------------------

/** a d x w rectangle (d along, w across) with rounded corners of radius r */
function roundedRect(d: number, w: number, r: number, seg: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const cs: Array<[number, number, number]> = [
    [d / 2 - r, w / 2 - r, 0],
    [-d / 2 + r, w / 2 - r, Math.PI / 2],
    [-d / 2 + r, -w / 2 + r, Math.PI],
    [d / 2 - r, -w / 2 + r, (3 * Math.PI) / 2],
  ];
  for (const [x, y, a0] of cs) for (let i = 0; i <= seg; i++) {
    const a = a0 + (i / seg) * (Math.PI / 2);
    out.push([x + r * Math.cos(a), y + r * Math.sin(a)]);
  }
  return out;
}

/** |x/a|^p + |y/b|^p = 1, counter-clockwise */
function superEllipse(a: number, b: number, p: number, n: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    out.push([a * Math.sign(c) * Math.pow(Math.abs(c), 2 / p), b * Math.sign(s) * Math.pow(Math.abs(s), 2 / p)]);
  }
  return out;
}

/**
 * The south tower's fender: a concrete ring 155 x 300 ft around the pier,
 * long across the bridge, its wall about 4.5 m above the water.
 */
function fender(m: MeshAcc, ts: number) {
  const outer = superEllipse(23.6, 45.7, 3.2, 64);
  const inner = superEllipse(23.6 - 4.5, 45.7 - 4.5, 3.2, 64);
  const zTop = 4.5;
  const zBot = -4;
  const k = outer.length;
  for (let i = 0; i < k; i++) {
    const j = (i + 1) % k;
    const o0 = outer[i];
    const o1 = outer[j];
    const i0 = inner[i];
    const i1 = inner[j];
    const on = norm(D(o1[1] - o0[1], -(o1[0] - o0[0]), 0));
    m.quad(P(ts + o0[0], o0[1], zBot), P(ts + o1[0], o1[1], zBot), P(ts + o1[0], o1[1], zTop), P(ts + o0[0], o0[1], zTop), on);
    m.quad(P(ts + i0[0], i0[1], zBot), P(ts + i1[0], i1[1], zBot), P(ts + i1[0], i1[1], zTop), P(ts + i0[0], i0[1], zTop), mul(on, -1));
    m.quad(P(ts + o0[0], o0[1], zTop), P(ts + o1[0], o1[1], zTop), P(ts + i1[0], i1[1], zTop), P(ts + i0[0], i0[1], zTop), UP);
  }
  // the water inside the fender sits a little lower and calmer; that is the water module's job
}

// ---- the ends --------------------------------------------------------------------

/**
 * San Francisco end, from the north: pylon S1 at the end of the side span,
 * the steel arch over Fort Point (about 98 m), pylon S2, the south anchorage
 * housing, then the approach viaduct on steel bents toward the toll plaza.
 * Marin end: pylon N1, the anchorage block under the roadway, and the viaduct
 * up the bluff. The pylons are the stepped, fluted concrete Art Deco blocks
 * of the photos; the roadway passes between their halves.
 */
function buildEnds(M: Record<Exclude<MeshSlot, "cars">, MeshAcc>, W: Record<WireKind, WireAcc>, sketch: SketchLine[], ground: (s: number, n: number) => number) {
  const pylon = (sc: number, along: number) => {
    const road = roadwayZ(sc);
    const top = road + CABLE_END_RISE + 1.5;
    for (const side of [-1, 1]) {
      const nc = side * 15.5;
      const g = Math.min(ground(sc, nc), road - 20);
      prism(M.concrete, sc, nc, legPlan(along, 10.5, 2, true), g, top - 2.5, true);
      prism(M.concrete, sc, nc, legPlan(along - 2, 8.5, 1, false), top - 2.5, top, true);
      const pts: Vec3[] = [P(sc - along / 2, nc - 5.25, road - 25), P(sc - along / 2, nc - 5.25, top), P(sc - along / 2, nc + 5.25, top), P(sc - along / 2, nc + 5.25, road - 25)];
      sketch.push({ kind: "approach", points: pts, weight: 0.6, order: 8 });
    }
    // the cross wall under the girders, between the halves
    bbox(M.concrete, sc - along / 2 + 2, sc + along / 2 - 2, -10.5, 10.5, road - 9, road - 3, []);
    // the halves are one mass in the photos (ref/01): a curtain wall between them, set back 1.6 m
    // from the faces (its shadow line splits the block into two pilasters), down to the ground
    const gw = Math.min(ground(sc, 0), road - 20);
    bbox(M.concrete, sc - along / 2 + 1.6, sc + along / 2 - 1.6, -10.5, 10.5, gw, road - 9, []);
  };

  // --- south ---
  const sS1 = SIDE_END_S.south - 7;
  const archA = SIDE_END_S.south - 14; // north springing (south face of S1)
  const archB = archA - 97.5; // south springing (north face of S2)
  const sS2 = archB - 7;
  pylon(sS1, 14);
  pylon(sS2, 14);
  // the Fort Point arch: two parabolic box ribs with spandrel posts to the deck girders
  const springZ = 9;
  const crownZ = roadwayZ((archA + archB) / 2) - 4.2;
  // fuller at the haunches than a parabola, like the arch truss in the photos
  const archZ = (s: number) => {
    const u = Math.min(1, Math.abs((s - (archA + archB) / 2) / ((archA - archB) / 2)));
    return springZ + (crownZ - springZ) * Math.pow(1 - Math.pow(u, 2.4), 0.8);
  };
  for (const side of [-1, 1]) {
    const n = side * 9;
    const seg = 28;
    const pts: Vec3[] = [];
    for (let i = 0; i <= seg; i++) {
      const s = archB + ((archA - archB) * i) / seg;
      pts.push(P(s, n, archZ(s)));
    }
    for (let i = 0; i < seg; i++) beam(M.paint, pts[i], pts[i + 1], 1.6, 3.0, CX);
    sketch.push({ kind: "approach", points: pts, weight: 0.8, order: 8 });
    // the arch is a truss: an upper chord 5 m above the rib, laced to it with a Warren web
    const upper: Vec3[] = [];
    for (let i = 0; i <= seg; i++) {
      const s = archB + ((archA - archB) * i) / seg;
      upper.push(P(s, n, Math.min(archZ(s) + 5, roadwayZ(s) - 2.8)));
    }
    W.truss.line(upper, 0.55);
    for (let i = 0; i < seg; i++) W.truss.seg(i % 2 === 0 ? pts[i] : upper[i], i % 2 === 0 ? upper[i + 1] : pts[i + 1], 0.3);
    for (let s = archB + 6.5; s < archA - 3; s += 6.5) {
      const zArch = archZ(s) + 1.5;
      const zDeck = roadwayZ(s) - 2.6;
      if (zDeck - zArch > 0.5) W.truss.seg(P(s, n, zArch), P(s, n, zDeck), 0.35);
    }
    // deck girder over the arch and the whole south approach
    band(M.paint, M.paint, SIDE_END_S.south - 430, archA, n - 0.5, n + 0.5, (s) => roadwayZ(s) - 0.35, (s) => roadwayZ(s) - 2.8, true, 10);
  }
  for (let i = 1; i < 14; i++) {
    const s = archB + (i / 14) * (archA - archB);
    W.bracing.seg(P(s, -9, archZ(s)), P(s + (archA - archB) / 14, 9, archZ(s + (archA - archB) / 14)), 0.25);
  }
  // south anchorage housing, then the approach on steel bents
  const anchS = sS2 - 7 - 40;
  bbox(M.concrete, anchS - 40, anchS + 40, -24, 24, Math.min(ground(anchS, 0), 0), roadwayZ(anchS) - 3, ["-3"]);
  sketch.push({ kind: "approach", points: [P(anchS - 40, -24, roadwayZ(anchS) - 3), P(anchS + 40, -24, roadwayZ(anchS) - 3)], weight: 0.5, order: 8 });
  for (let s = anchS - 40 - 36; s > SIDE_END_S.south - 430; s -= 36) bent(M, s, ground);

  // --- north ---
  const sN1 = SIDE_END_S.north + 7;
  pylon(sN1, 14);
  const anchN = sN1 + 7 + 36;
  bbox(M.concrete, anchN - 36, anchN + 36, -24, 24, Math.min(ground(anchN, 0), 20), roadwayZ(anchN) - 3, ["-3"]);
  for (const side of [-1, 1]) band(M.paint, M.paint, sN1 + 7, SIDE_END_S.north + 280, side * 9 - 0.5, side * 9 + 0.5, (s) => roadwayZ(s) - 0.35, (s) => roadwayZ(s) - 2.8, true, 10);
  for (let s = anchN + 36 + 30; s < SIDE_END_S.north + 280; s += 36) bent(M, s, ground);
}

/** a steel approach bent: two columns, cross struts every 15 m, a cap beam under the girders */
function bent(M: Record<Exclude<MeshSlot, "cars">, MeshAcc>, s: number, ground: (s: number, n: number) => number) {
  const top = roadwayZ(s) - 2.8;
  for (const side of [-1, 1]) {
    const n = side * 9;
    const g = Math.min(ground(s, n), top - 2);
    bbox(M.paint, s - 0.7, s + 0.7, n - 0.7, n + 0.7, g, top, ["-3"]);
  }
  bbox(M.paint, s - 0.8, s + 0.8, -10, 10, top - 1.2, top, []);
  const g = Math.min(ground(s, 0), top - 2);
  for (let z = top - 15; z > g + 4; z -= 15) bbox(M.paint, s - 0.4, s + 0.4, -9, 9, z - 0.6, z, []);
}

// ---- the wire material ---------------------------------------------------------

/**
 * Vertex shader for wire ribbons. Each wire vertex sits on the centre line; the
 * shader moves it sideways, perpendicular to the wire and to the view ray, by
 * max(radius, uMinPx/2 pixels) and passes the coverage radius/halfWidth as
 * alpha. Varyings for the fragment stage: vSide (-1..1 across the ribbon),
 * vCoverage, vHalfPx, vSideW (world unit vector across the ribbon),
 * vWorldPos, vAlpha (per-wire density, e.g. railing balusters) and vU (metres
 * along the wire). Works with or without a logarithmic depth buffer.
 */
export const WIRE_VERTEX_GLSL = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 aTangent;
attribute float aSide;
attribute float aRadius;
attribute float aAlpha;
attribute float aU;
uniform float uViewportHeight;
uniform float uMinPx;
varying float vSide;
varying float vCoverage;
varying float vHalfPx;
varying float vAlpha;
varying float vU;
varying vec3 vSideW;
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 t = normalize(mat3(modelMatrix) * aTangent);
  vec3 toCam = cameraPosition - wp.xyz;
  vec3 sw = cross(t, toCam);
  float sl = length(sw);
  sw = sl > 1e-6 ? sw / sl : vec3(0.0, 1.0, 0.0);
  float depth = max(-(viewMatrix * wp).z, 1e-3);
  float pxWorld = depth * 2.0 / (projectionMatrix[1][1] * uViewportHeight);
  float halfW = max(aRadius, 0.5 * uMinPx * pxWorld);
  vCoverage = aRadius / halfW;
  vHalfPx = halfW / pxWorld;
  wp.xyz += sw * aSide * halfW;
  vSide = aSide;
  vSideW = sw;
  vWorldPos = wp.xyz;
  vAlpha = aAlpha;
  vU = aU;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

/** A simple lit fragment shader for wires: a round cross-section, sun + hemisphere light. */
export const WIRE_FRAGMENT_GLSL = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform float uOpacity;
varying float vSide;
varying float vCoverage;
varying float vHalfPx;
varying float vAlpha;
varying float vU;
varying vec3 vSideW;
varying vec3 vWorldPos;
void main() {
  #include <logdepthbuf_fragment>
  float s = clamp(vSide, -1.0, 1.0);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 N = normalize(vSideW * s + V * sqrt(max(0.0, 1.0 - s * s)));
  float ndl = max(dot(N, uSunDir), 0.0);
  vec3 col = uColor * (uSunColor * ndl + mix(uGroundColor, uSkyColor, 0.5 + 0.5 * N.y));
  vec3 H = normalize(uSunDir + V);
  col += uSunColor * 0.05 * pow(max(dot(N, H), 0.0), 24.0);
  // pixel coverage of the ribbon's edge (the ribbon is at least uMinPx wide)
  float edge = clamp((1.0 - abs(vSide)) * vHalfPx + 0.5, 0.0, 1.0);
  gl_FragColor = vec4(col, uOpacity * vAlpha * vCoverage * edge);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export type WireMaterialOptions = {
  color: THREE.ColorRepresentation;
  /** minimum ribbon width in device pixels (default 1.6) */
  minPx?: number;
  opacity?: number;
};

/**
 * A ready-to-use wire material (simple sun + hemisphere lighting). The scene
 * renderer should update uViewportHeight (device pixels of the render target)
 * and the light uniforms; materials/bridge.ts can replace the fragment shader
 * (aerial perspective, night lamps) and keep WIRE_VERTEX_GLSL.
 */
export function createWireMaterial(o: WireMaterialOptions): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: WIRE_VERTEX_GLSL,
    fragmentShader: WIRE_FRAGMENT_GLSL,
    uniforms: {
      uColor: { value: new THREE.Color(o.color) },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(1, 1, 1) },
      uSkyColor: { value: new THREE.Color(0.3, 0.35, 0.45) },
      uGroundColor: { value: new THREE.Color(0.1, 0.1, 0.1) },
      uOpacity: { value: o.opacity ?? 1 },
      uViewportHeight: { value: 1000 },
      uMinPx: { value: o.minPx ?? 1.6 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/** International Orange as painted (sRGB), and the other slot colours (sRGB) for simple materials */
export const BRIDGE_COLORS = {
  paint: "#c0362c",
  paintShadowed: "#6b2a22",
  asphalt: "#3d3d3f",
  concrete: "#b9b3a7",
  walkway: "#8d8a84",
  steelDark: "#7a2a22",
  net: "#9aa0a2",
  lampGlass: "#fff1d6",
  lampSodium: "#ffb347",
  aviation: "#ff1a0d",
} as const;
