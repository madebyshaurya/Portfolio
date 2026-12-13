// What moves through the view besides the light: birds, sailboats, aircraft,
// a ship, ferries, meteors and contrails. Everything here is a pure function of
// the simulated instant, so ?at= previews are repeatable and ?speed= just works:
// each kind of event lives in time slots, and a hash of the slot decides
// whether it happens and how.
//
// Per-frame entry points (birds, sailboats, movingLights, meteors) reuse module
// pools so the 24 Hz render loop allocates nothing on the JS heap.
//
// Coordinates are the scene's: metres, x east, y north, z up from mean sea
// level, the camera's ground at the origin (world.ts).

import { enu, julian, type Vec3 } from "./astro";
import { ATMOS, transmittance } from "./sky";
import { CAM_Z, VIEW_AZ, drop, ll } from "./world";

const D2R = Math.PI / 180;
const G = 9.81;
/** where the lens is focused (m): on the Golden Gate Bridge (~2 km out), so
 * the bridge stays crisp and architectural, the Marin brush at the camera's
 * feet softens into foreground defocus, and distant city lights at 7-20 km
 * open into natural background bokeh at dusk and night */
export const FOCUS = 2000;

/** a repeatable random number in [0, 1) for a slot and a channel */
export function hash(a: number, b = 0) {
  const x = Math.sin(a * 127.1 + b * 311.7 + 74.7) * 43758.5453;
  return x - Math.floor(x);
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

// ---- birds ------------------------------------------------------------------

export type Bird = {
  /** joints: shoulder, head, tail, left wrist, left tip, right wrist, right tip */
  joints: Vec3[];
  /** body and wing half-thickness (m), as seen: the wing's chord times how open its plane is to the camera */
  body: number;
  wing: number;
  /** linear albedo */
  albedo: number;
  span: number;
};

type Species = {
  span: number; // m
  body: number; // body length, m
  chord: number; // wing chord, m
  albedo: number;
  /** wingbeat (Hz), arm and hand amplitudes (rad) */
  hz: number;
  a1: number;
  a2: number;
  /** gliding dihedral of arm and hand (rad): a gull's shallow M, a pelican's drooped tips */
  g1: number;
  g2: number;
  sweep: number;
};
// Western gull, brown pelican, Canada goose, red-tailed hawk
const GULL: Species = { span: 1.4, body: 0.58, chord: 0.19, albedo: 0.28, hz: 2.8, a1: 0.48, a2: 0.62, g1: 0.14, g2: -0.22, sweep: 0.12 };
const PELICAN: Species = { span: 2.15, body: 0.78, chord: 0.20, albedo: 0.09, hz: 1.75, a1: 0.52, a2: 0.68, g1: 0.40, g2: 0.14, sweep: 0.18 };
const GOOSE: Species = { span: 1.6, body: 0.92, chord: 0.22, albedo: 0.08, hz: 3.0, a1: 0.48, a2: 0.58, g1: 0.02, g2: -0.05, sweep: 0.08 };
const HAWK: Species = { span: 1.25, body: 0.55, chord: 0.31, albedo: 0.12, hz: 3.4, a1: 0.36, a2: 0.44, g1: 0.07, g2: 0.02, sweep: 0.05 };

const MAX_BIRDS_POOL = 24;
const _birdPool: Bird[] = Array.from({ length: MAX_BIRDS_POOL }, () => ({
  joints: Array.from({ length: 7 }, (): Vec3 => [0, 0, 0]),
  body: 0,
  wing: 0,
  albedo: 0,
  span: 0,
}));
const _birdsOut: Bird[] = [];

/** write a bird's skeleton into the next pooled slot (zero heap allocations) */
function emitPose(sp: Species, px: number, py: number, pz: number, vx: number, vy: number, vz: number, bank: number, flap: number) {
  const idx = _birdsOut.length;
  if (idx >= MAX_BIRDS_POOL) return;
  const b = _birdPool[idx];
  const vl = Math.hypot(vx, vy, vz) || 1;
  const fwx = vx / vl, fwy = vy / vl, fwz = vz / vl;
  // level right = norm(cross(fw, [0, 0, 1])) = norm([fwy, -fwx, 0])
  const rl = Math.hypot(fwy, fwx) || 1;
  let rtx = fwy / rl, rty = -fwx / rl, rtz = 0;
  // up = cross(rt, fw)
  let upx = rty * fwz - rtz * fwy;
  let upy = rtz * fwx - rtx * fwz;
  let upz = rtx * fwy - rty * fwx;
  const cb = Math.cos(bank), sb = Math.sin(bank);
  const nrtx = rtx * cb - upx * sb, nrty = rty * cb - upy * sb, nrtz = rtz * cb - upz * sb;
  const nupx = upx * cb + rtx * sb, nupy = upy * cb + rty * sb, nupz = upz * cb + rtz * sb;
  rtx = nrtx; rty = nrty; rtz = nrtz;
  upx = nupx; upy = nupy; upz = nupz;

  const gliding = Number.isNaN(flap);
  const th1 = gliding ? sp.g1 : sp.g1 + sp.a1 * Math.sin(flap);
  const th2 = gliding ? sp.g2 : th1 + sp.a2 * Math.sin(flap - 0.7) - (th1 - sp.g1) * 0.2;
  const c1 = Math.cos(th1), s1 = Math.sin(th1);
  const c2 = Math.cos(th2), s2 = Math.sin(th2);

  const j = b.joints;
  const shx = px + fwx * (sp.body * 0.08);
  const shy = py + fwy * (sp.body * 0.08);
  const shz = pz + fwz * (sp.body * 0.08);
  j[0][0] = shx; j[0][1] = shy; j[0][2] = shz;
  const dip = sp === PELICAN ? -0.04 : 0;
  j[1][0] = px + fwx * (sp.body * 0.55) + upx * dip;
  j[1][1] = py + fwy * (sp.body * 0.55) + upy * dip;
  j[1][2] = pz + fwz * (sp.body * 0.55) + upz * dip;
  j[2][0] = px - fwx * (sp.body * 0.45);
  j[2][1] = py - fwy * (sp.body * 0.45);
  j[2][2] = pz - fwz * (sp.body * 0.45);

  const half = sp.span * 0.5;
  const swArm = -sp.sweep * half * 0.3;
  const swHand = -sp.sweep * half;
  for (let si = 0; si < 2; si++) {
    const side = si === 0 ? -1 : 1;
    const armx = rtx * (side * c1) + upx * s1;
    const army = rty * (side * c1) + upy * s1;
    const armz = rtz * (side * c1) + upz * s1;
    const wx = shx + armx * (half * 0.45) + fwx * swArm;
    const wy = shy + army * (half * 0.45) + fwy * swArm;
    const wz = shz + armz * (half * 0.45) + fwz * swArm;
    const wIdx = 3 + si * 2;
    j[wIdx][0] = wx; j[wIdx][1] = wy; j[wIdx][2] = wz;
    const handx = rtx * (side * c2) + upx * s2;
    const handy = rty * (side * c2) + upy * s2;
    const handz = rtz * (side * c2) + upz * s2;
    j[wIdx + 1][0] = wx + handx * (half * 0.55) + fwx * swHand;
    j[wIdx + 1][1] = wy + handy * (half * 0.55) + fwy * swHand;
    j[wIdx + 1][2] = wz + handz * (half * 0.55) + fwz * swHand;
  }

  const tcx = -px, tcy = -py, tcz = CAM_Z - pz;
  const tcl = Math.hypot(tcx, tcy, tcz) || 1;
  const open = Math.abs((upx * tcx + upy * tcy + upz * tcz) / tcl);
  b.body = sp.body * 0.085;
  b.wing = Math.max(sp.chord * 0.48 * open, sp.chord * 0.12);
  b.albedo = sp.albedo;
  b.span = sp.span;
  _birdsOut.push(b);
}

/** flap phase in a flap-and-glide cycle, or NaN while gliding: `beats` wingbeats, then a glide, every `cycle` seconds */
function flapGlide(t: number, hz: number, beats: number, cycle: number) {
  const c = ((t % cycle) + cycle) % cycle;
  return c < beats / hz ? c * hz * 2 * Math.PI : NaN;
}

/** View extents for placing things: centre azimuth, half-width, the top's and the bottom's elevation (deg) */
export type View = { az: number; halfW: number; top: number; bottom?: number };

// Interactive quiet coastal gulls (fixed 2-slot ring buffer, zero per-frame allocation)
type UserGull = {
  active: boolean;
  startMs: number;
  dur: number;
  az: number;
  halfW: number;
  D: number;
  z0: number;
  dir: number;
  s0: number;
  v: number;
  seed: number;
};
const _userGulls: UserGull[] = Array.from({ length: 2 }, () => ({
  active: false, startMs: 0, dur: 12, az: VIEW_AZ, halfW: 25, D: 110, z0: CAM_Z, dir: 1, s0: 0, v: 9.5, seed: 0,
}));
let _userGullIdx = 0;

/** gently release a wheeling Western gull into the coastal breeze near normalized pointer coords (nx, ny in -1..1) */
export function spawnGull(nowMs: number, nx: number, ny: number, view: View) {
  const g = _userGulls[_userGullIdx++ % _userGulls.length];
  const seed = ((nowMs * 0.0137 + nx * 7.3 + ny * 11.1) % 1000 + 1000) % 1000;
  const dir = nx <= 0 ? 1 : -1;
  const D = 95 + 38 * hash(seed, 1);
  const tanHalf = Math.tan(view.halfW * D2R);
  const bottom = view.bottom ?? -6;
  const eMin = Math.max(bottom + 4.5, -1.5);
  const eMax = Math.max(eMin + 1.5, view.top - 2.0);
  const eTarget = lerp(eMin, eMax, clamp01(0.55 + 0.35 * ny));
  const targetS = clamp01(nx * 0.5 + 0.5) * 2 - 1;
  g.active = true;
  g.startMs = nowMs;
  g.dur = 11.5 + 3.0 * hash(seed, 2);
  g.az = view.az;
  g.halfW = view.halfW;
  g.D = D;
  g.z0 = CAM_Z + D * Math.tan(eTarget * D2R);
  g.dir = dir;
  // start just upwind of the tapped longitude so the gull enters serenely within ~0.3s
  g.s0 = targetS * D * tanHalf - dir * (16 + 10 * hash(seed, 3));
  g.v = 9.0 + 2.2 * hash(seed, 4);
  g.seed = seed;
}

/** The birds in the air at second t (sim time); none at night or in heavy storms. */
export function birds(t: number, sunAlt: number, view: View, realMs = -1, rain = 0, storm = 0): Bird[] {
  _birdsOut.length = 0;
  if (sunAlt < -5.5) return _birdsOut;
  const bottom = view.bottom ?? -6;
  const vx = Math.sin(view.az * D2R), vy = Math.cos(view.az * D2R);
  const acrossX = vy, acrossY = -vx;
  const tanHalf = Math.tan(view.halfW * D2R);
  const weatherCalm = clamp01(1 - rain * 0.85 - storm * 1.2);
  const active = (sunAlt < 14 ? 1 : 0.78) * weatherCalm;

  // Brown pelicans gliding in a loose undulating echelon low over the bay
  // narrows — slow wingbeats passing down the line followed by bowed-wing glides
  {
    const W = 96;
    const n = Math.floor(t / W);
    if (hash(n, 31) < 0.65 * active) {
      const tl = t - n * W;
      const count = 3 + Math.floor(3 * hash(n, 32));
      const v = 9.5 + 2.0 * hash(n, 33);
      const D = 200 + 130 * hash(n, 34);
      // glide gracefully over the bay water or gently above the bridge cables
      const e = lerp(-3.6, Math.min(2.0, view.top - 2.8), hash(n, 35));
      const z = CAM_Z + D * Math.tan(Math.max(e, bottom + 2.8) * D2R);
      const dir = hash(n, 36) < 0.5 ? 1 : -1;
      // oblique 3D crossing angle so the flock shows perspective depth and winged silhouette
      const slant = (22 + 22 * hash(n, 42)) * D2R * (hash(n, 43) < 0.5 ? 1 : -1);
      const cs = Math.cos(slant), ss = Math.sin(slant);
      const hx = acrossX * cs + vx * ss, hy = acrossY * cs + vy * ss;
      const halfSpan = (D * tanHalf + 24) / cs;
      const s0 = -halfSpan * 0.72 + (hash(n, 37) - 0.5) * halfSpan * 0.45;
      const echelonSign = hash(n, 38) < 0.5 ? 1 : -1;
      const bankSign = hash(n, 44) < 0.5 ? 1 : -1;
      const climbSlope = (hash(n, 45) - 0.5) * 1.1;
      const beats = 4 + Math.floor(3 * hash(n, 39));
      const cycle = 7 + 4 * hash(n, 41);
      for (let k = 0; k < count; k++) {
        const gap = 5.4 + 2.4 * hash(n, 40 + k);
        const s = (s0 + v * (tl - W * 0.25) - k * gap) * dir;
        const off = k * (3.2 + 1.4 * hash(n, 46 + k)) * echelonSign + (k % 2 ? 1.6 : -1.2);
        const px = vx * (D + off) + hx * s;
        const py = vy * (D + off) + hy * s;
        const wave = 1.35 * Math.sin(tl * 0.35 + k * 0.95) + (hash(n, 48 + k) - 0.5) * 1.4;
        const pz = z + wave - k * (0.55 + climbSlope);
        const flap = flapGlide(tl - k * 0.65, PELICAN.hz, beats, cycle);
        const bank = bankSign * (0.42 + 0.18 * Math.sin(tl * 0.45 + k * 0.9));
        emitPose(PELICAN, px, py, pz, hx * dir * v, hy * dir * v, 0.35 * Math.cos(tl * 0.35 + k * 0.95), bank, flap);
      }
    }
  }

  // Western gulls wheeling in the ridge lift off Hawk Hill, 80-155 m out
  for (let i = 0; i < 2; i++) {
    const W = 95 + i * 23;
    const n = Math.floor(t / W + i * 0.37);
    if (hash(n, 11 + i) > 0.55 * active) continue;
    const tl = t - (n - i * 0.37) * W;
    const D = 80 + 75 * hash(n, 15 + i);
    const v = 8 + 3 * hash(n, 12 + i);
    const rho = 10 + 14 * hash(n, 13 + i);
    const dirn = hash(n, 14 + i) < 0.5 ? -1 : 1;
    const side = (hash(n, 17 + i) < 0.5 ? 1 : -1) * lerp(-1.15, 1.15, tl / W);
    const azB = (view.az + side * view.halfW) * D2R;
    const bx = Math.sin(azB), by = Math.cos(azB);
    const eC = lerp(0.5, Math.max(1.5, view.top - 2.5), hash(n, 16 + i));
    const cz = CAM_Z + D * Math.tan(eC * D2R);
    const w = (v / rho) * dirn;
    const ang = w * tl + 6.28 * hash(n, 18 + i);
    const px = bx * D + rho * Math.cos(ang);
    const py = by * D + rho * Math.sin(ang);
    const pz = cz + 3 * Math.sin(tl * 0.31 + i);
    const bank = Math.atan((v * v) / (G * rho)) * -dirn;
    const flap = flapGlide(tl + 9 * hash(n, 19 + i), GULL.hz, 3 + Math.floor(3 * hash(n, 20 + i)), 5.5 + 6 * hash(n, 21 + i));
    emitPose(GULL, px, py, pz, -rho * w * Math.sin(ang), rho * w * Math.cos(ang), 0.9 * Math.cos(tl * 0.31 + i), bank, flap);
  }

  // Occasional distant skein of geese high over the bay
  {
    const W = 400;
    const n = Math.floor(t / W);
    if (hash(n, 51) < 0.32) {
      const tl = t - n * W;
      const count = 5 + Math.floor(5 * hash(n, 52));
      const v = 16 + 3 * hash(n, 53);
      const D = 180 + 160 * hash(n, 54);
      const e = lerp(2.0, Math.max(2.5, view.top - 1.5), hash(n, 55));
      const z = CAM_Z + D * Math.tan(e * D2R);
      const dir = hash(n, 56) < 0.5 ? 1 : -1;
      const s0 = -(D * tanHalf + 60) - 60 * hash(n, 57);
      for (let k = 0; k < count; k++) {
        const arm = k === 0 ? 0 : Math.ceil(k / 2), side = k % 2 ? 1 : -1;
        const back = arm * 5.5, lat = arm * 3.6 * side;
        const s = (s0 + v * tl - back) * dir;
        emitPose(GOOSE, vx * (D + lat) + acrossX * s, vy * (D + lat) + acrossY * s, z - arm * 0.4, acrossX * dir * v, acrossY * dir * v, 0, 0, (tl + k * 0.17) * GOOSE.hz * 2 * Math.PI);
      }
    }
  }

  // By day, now and then, a red-tailed hawk kiting on the westerly off Hawk Hill
  if (sunAlt > 0) {
    const W = 210;
    const n = Math.floor(t / W);
    if (hash(n, 71) < 0.35) {
      const tl = t - n * W;
      const D = 65 + 55 * hash(n, 72);
      const e = lerp(bottom + 4.5, 1.5, hash(n, 73));
      const dir = hash(n, 74) < 0.5 ? 1 : -1;
      const s = (-(D * tanHalf + 4) + 0.75 * tl) * dir;
      const flap = flapGlide(tl + 5 * hash(n, 75), HAWK.hz, 4, 6 + 5 * hash(n, 76));
      emitPose(HAWK, vx * D + acrossX * s, vy * D + acrossY * s, CAM_Z + D * Math.tan(e * D2R) + 0.8 * Math.sin(tl * 0.7), -8.5, 1.5, 0.4 * Math.cos(tl * 0.7), 0.1 * Math.sin(tl * 1.3), flap);
    }
  }

  // Interactive click-released Western gulls wheeling gently into the coastal breeze
  if (realMs >= 0 && sunAlt >= -2.5) {
    for (let i = 0; i < _userGulls.length; i++) {
      const g = _userGulls[i];
      if (!g.active) continue;
      const age = (realMs - g.startMs) / 1000;
      if (age < 0 || age > g.dur) {
        g.active = false;
        continue;
      }
      const u = age / g.dur;
      const s = g.s0 + g.dir * g.v * age;
      // gentle S-curve thermal drift toward the bay and subtle climb
      const depthDrift = 14 * Math.sin(u * Math.PI * 1.35 + g.seed);
      const lift = 3.2 * Math.sin(u * Math.PI) + 0.9 * Math.sin(age * 0.7 + g.seed);
      const dDepthDt = 14 * (Math.PI * 1.35 / g.dur) * Math.cos(u * Math.PI * 1.35 + g.seed);
      const dzDt = 3.2 * (Math.PI / g.dur) * Math.cos(u * Math.PI) + 0.63 * Math.cos(age * 0.7 + g.seed);
      const px = vx * (g.D + depthDrift) + acrossX * s;
      const py = vy * (g.D + depthDrift) + acrossY * s;
      const pz = g.z0 + lift;
      const bvx = vx * dDepthDt + acrossX * (g.dir * g.v);
      const bvy = vy * dDepthDt + acrossY * (g.dir * g.v);
      const bank = -g.dir * (0.24 + 0.22 * Math.sin(u * Math.PI * 1.6));
      const flap = flapGlide(age, GULL.hz, 3, 5.2);
      emitPose(GULL, px, py, pz, bvx, bvy, dzDt, bank, flap);
    }
  }
  return _birdsOut;
}

// ---- daytime sailboats on the bay -------------------------------------------

export type Sailboat = { x: number; y: number; dx: number; dy: number; h: number };
const SAIL_TRACKS = [
  // mid-channel tacking east of the bridge toward Alcatraz & Marina
  { a: ll(37.8125, -122.463), b: ll(37.8225, -122.444), speed: 2.9, h: 12.5, phase: 0.22 },
  // closer to the Gate narrows, tacking gently northwest-southeast
  { a: ll(37.8195, -122.473), b: ll(37.8135, -122.456), speed: 2.4, h: 11.2, phase: 0.61 },
  // outer bay off Crissy Field / Marina
  { a: ll(37.8105, -122.445), b: ll(37.8185, -122.426), speed: 3.1, h: 13.5, phase: 0.42 },
].map((tr) => {
  const dx = tr.b[0] - tr.a[0], dy = tr.b[1] - tr.a[1];
  const len = Math.hypot(dx, dy);
  return { ...tr, len, ux: dx / len, uy: dy / len };
});
const _sailPool: Sailboat[] = SAIL_TRACKS.map(() => ({ x: 0, y: 0, dx: 1, dy: 0, h: 12 }));
const _sailsOut: Sailboat[] = [];

/** 2-3 tiny crisp sailboats with subtle V-wakes gliding across the bay by day (none in rainstorms or gales) */
export function sailboats(t: number, sunAlt: number, rain = 0, storm = 0, windMph = 10): Sailboat[] {
  _sailsOut.length = 0;
  if (sunAlt < 0.5 || rain > 0.45 || storm > 0.25 || windMph > 26) return _sailsOut;
  for (let i = 0; i < SAIL_TRACKS.length; i++) {
    const tr = SAIL_TRACKS[i];
    // back-and-forth slow tack along the channel, deterministic from sim time
    const period = (tr.len * 2) / tr.speed;
    const cyc = (((t / period + tr.phase) % 1) + 1) % 1;
    const out = cyc < 0.5;
    const u = out ? cyc * 2 : (1 - cyc) * 2;
    const sb = _sailPool[i];
    sb.x = tr.a[0] + (tr.b[0] - tr.a[0]) * u;
    sb.y = tr.a[1] + (tr.b[1] - tr.a[1]) * u;
    sb.dx = out ? tr.ux : -tr.ux;
    sb.dy = out ? tr.uy : -tr.uy;
    sb.h = tr.h;
    _sailsOut.push(sb);
  }
  return _sailsOut;
}

// ---- lights that move: aircraft, ships, ferries ---------------------------------

/** a point light for the bokeh pass: world position, colour x candela */
export type MovingLight = { pos: Vec3; rgb: Vec3 };

const at = (lat: number, lon: number, z: number): Vec3 => {
  const [x, y] = ll(lat, lon);
  return [x, y, z];
};

const MAX_MOVING_POOL = 48;
const _movingPool: MovingLight[] = Array.from({ length: MAX_MOVING_POOL }, () => ({
  pos: [0, 0, 0],
  rgb: [0, 0, 0],
}));
const _movingOut: MovingLight[] = [];
function emitLight(px: number, py: number, pz: number, r: number, g: number, b: number) {
  const idx = _movingOut.length;
  if (idx >= MAX_MOVING_POOL) return;
  const m = _movingPool[idx];
  m.pos[0] = px; m.pos[1] = py; m.pos[2] = pz;
  m.rgb[0] = r; m.rgb[1] = g; m.rgb[2] = b;
  _movingOut.push(m);
}

// Arrival streams seen over the East Bay: SFO's arrivals from the north and Oakland's
const ROUTES = [
  { a: at(37.97, -122.33, 3300), b: at(37.66, -122.18, 1900), speed: 115, every: 150, p: 0.8 },
  { a: at(38.02, -122.21, 1700), b: at(37.76, -122.235, 650), speed: 85, every: 260, p: 0.6 },
  { a: at(37.66, -122.36, 900), b: at(37.98, -122.25, 3600), speed: 120, every: 330, p: 0.45 },
].map((r) => {
  const dx = r.b[0] - r.a[0], dy = r.b[1] - r.a[1], dz = r.b[2] - r.a[2];
  const len = Math.hypot(dx, dy, dz);
  const hl = Math.hypot(dx, dy) || 1;
  return { ...r, dur: len / r.speed, hx: dx / hl, hy: dy / hl };
});

function aircraft(t: number) {
  for (let ri = 0; ri < ROUTES.length; ri++) {
    const r = ROUTES[ri];
    const n0 = Math.floor((t - r.dur) / r.every);
    const n1 = Math.floor(t / r.every);
    for (let n = n0; n <= n1; n++) {
      if (hash(n, 60 + ri) > r.p) continue;
      const t0 = n * r.every + r.every * 0.6 * hash(n, 70 + ri);
      const u = (t - t0) / r.dur;
      if (u < 0 || u > 1) continue;
      const px = lerp(r.a[0], r.b[0], u), py = lerp(r.a[1], r.b[1], u), pz = lerp(r.a[2], r.b[2], u);
      const tcx = -px, tcy = -py, tcz = CAM_Z - pz;
      const tcl = Math.hypot(tcx, tcy, tcz) || 1;
      const ux = tcx / tcl, uy = tcy / tcl;
      // rightSide = cross([hx, hy, 0], [0, 0, 1]) = [hy, -hx, 0]
      const starboardToUs = r.hy * ux - r.hx * uy > 0;
      const tt = t + 3.1 * hash(n, 80 + ri);
      const beacon = (tt * 0.85) % 1 < 0.1 ? 1 : 0;
      const sp = (tt / 1.2) % 1;
      const strobe = sp < 0.04 || (sp > 0.1 && sp < 0.14) ? 1 : 0;
      const ahead = Math.max(0, r.hx * ux + r.hy * uy);
      const landing = ri < 2 ? 4000 + 60000 * ahead ** 6 : 0;
      const navR = starboardToUs ? 15 : 150;
      const navG = starboardToUs ? 150 : 12;
      const navB = starboardToUs ? 67.5 : 6;
      const cr = navR + (landing + 800) + 400 * beacon + 3600 * strobe;
      const cg = navG + (landing + 800) * 0.95 + 24 * beacon + 3800 * strobe;
      const cb = navB + (landing + 800) * 0.88 + 12 * beacon + 4000 * strobe;
      emitLight(px, py, pz, cr, cg, cb);
    }
  }
}

// Precomputed path helper (zero per-frame allocations)
type PolyPath = { pts: Vec3[]; segLen: number[]; total: number };
function makePath(pts: Vec3[]): PolyPath {
  const segLen: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    segLen.push(l);
    total += l;
  }
  return { pts, segLen, total };
}
const _alongOut = { x: 0, y: 0, dx: 1, dy: 0 };
function alongPath(path: PolyPath, d: number) {
  let rem = d;
  for (let i = 0; i < path.segLen.length; i++) {
    const l = path.segLen[i];
    if (rem <= l || i === path.segLen.length - 1) {
      const a = path.pts[i], b = path.pts[i + 1];
      const u = Math.max(0, Math.min(1, rem / l));
      _alongOut.x = a[0] + (b[0] - a[0]) * u;
      _alongOut.y = a[1] + (b[1] - a[1]) * u;
      _alongOut.dx = (b[0] - a[0]) / l;
      _alongOut.dy = (b[1] - a[1]) / l;
      return _alongOut;
    }
    rem -= l;
  }
  _alongOut.x = path.pts[0][0]; _alongOut.y = path.pts[0][1];
  _alongOut.dx = 1; _alongOut.dy = 0;
  return _alongOut;
}

// The deep-water route out of the bay: past Alcatraz, off Crissy Field, under mid-span, out past Point Bonita.
const SHIP_PATH = makePath([at(37.8125, -122.395, 0), at(37.8118, -122.445, 0), at(37.818, -122.4785, 0), at(37.8075, -122.514, 0), at(37.785, -122.565, 0)]);

/** a container ship's state: centre, heading (unit, in the direction of travel), or null */
export type Ship = { c: Vec3; dir: [number, number] };
export const SHIP = { half: 145, beam: 20, hull: 12, stack: 29, house: 44 };
const _shipObj: Ship = { c: [0, 0, 0], dir: [1, 0] };

export function ship(t: number): Ship | null {
  const W = 3000; // a slot every 50 minutes
  const n = Math.floor(t / W);
  for (let step = 0; step < 2; step++) {
    const m = n - 1 + step;
    if (hash(m, 91) > 0.65) continue;
    const L = SHIP_PATH.total;
    const v = 6.2; // 12 knots
    const t0 = m * W + 900 * hash(m, 92);
    const d = (t - t0) * v;
    if (d < 0 || d > L) continue;
    const outbound = hash(m, 93) < 0.5;
    const al = alongPath(SHIP_PATH, outbound ? d : L - d);
    _shipObj.c[0] = al.x; _shipObj.c[1] = al.y; _shipObj.c[2] = 0;
    _shipObj.dir[0] = outbound ? al.dx : -al.dx;
    _shipObj.dir[1] = outbound ? al.dy : -al.dy;
    return _shipObj;
  }
  return null;
}

function shipLights(s: Ship) {
  const dx = s.dir[0], dy = s.dir[1];
  const rx = dy, ry = -dx;
  const cx = s.c[0], cy = s.c[1];
  const cl = Math.hypot(cx, cy) || 1;
  const tcx = -cx / cl, tcy = -cy / cl;
  const facing = dx * tcx + dy * tcy;
  const mast = 115 * clamp01(facing + 0.4);
  emitLight(cx + dx * 105, cy + dy * 105, 38, mast, mast, mast * 0.95);
  emitLight(cx - dx * 92, cy - dy * 92, 51, mast, mast, mast * 0.95);
  const stbd = rx * tcx + ry * tcy > 0;
  const side = stbd ? 17 : -17;
  emitLight(cx - dx * 96 + rx * side, cy - dy * 96 + ry * side, 41, stbd ? 12 : 155, stbd ? 135 : 10, stbd ? 58 : 6);
  const stern = 85 * clamp01(-facing + 0.3);
  emitLight(cx - dx * 145, cy - dy * 145, 15, stern, stern, stern * 0.95);
  emitLight(cx - dx * 96, cy - dy * 96, 36, 480, 350, 210);
  emitLight(cx - dx * 100 + rx * 7, cy - dy * 100 + ry * 7, 29, 280, 200, 120);
}

// Ferries: Larkspur's and Sausalito's runs to the Ferry Building pass behind Alcatraz
const FERRY_PATH = makePath([at(37.7955, -122.3915, 0), at(37.812, -122.405, 0), at(37.835, -122.435, 0), at(37.856, -122.468, 0)]);
function ferries(t: number) {
  const W = 1500;
  const L = FERRY_PATH.total;
  const v = 13; // 25 knots
  const n0 = Math.floor((t - L / v) / W), n1 = Math.floor(t / W);
  for (let n = n0; n <= n1; n++) {
    if (hash(n, 101) > 0.8) continue;
    const t0 = n * W + 400 * hash(n, 102);
    const d = (t - t0) * v;
    if (d < 0 || d > L) continue;
    const back = hash(n, 103) < 0.5;
    const al = alongPath(FERRY_PATH, back ? L - d : d);
    emitLight(al.x, al.y, 6, 860, 720, 520);
    emitLight(al.x + 18, al.y, 10, 55, 55, 55);
  }
}

const _movingRes = { lights: _movingOut, ship: null as Ship | null };
export function movingLights(t: number): { lights: MovingLight[]; ship: Ship | null } {
  _movingOut.length = 0;
  aircraft(t);
  const s = ship(t);
  if (s) shipLights(s);
  ferries(t);
  _movingRes.ship = s;
  return _movingRes;
}

// ---- meteors ------------------------------------------------------------------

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

let _cachedShowerHour = -1;
let _cachedShower: { s: (typeof SHOWERS)[number]; act: number } | null = null;
function activeShower(ms: number) {
  const hr = Math.floor(ms / 3600e3);
  if (hr === _cachedShowerHour) return _cachedShower;
  _cachedShowerHour = hr;
  const y = new Date(ms).getUTCFullYear();
  let best: { s: (typeof SHOWERS)[number]; act: number } | null = null;
  for (let dy = -1; dy <= 1; dy++) {
    const yy = y + dy;
    for (let i = 0; i < SHOWERS.length; i++) {
      const s = SHOWERS[i];
      const peak = Date.UTC(yy, s.m - 1, s.d, s.h);
      const days = (ms - peak) / 86400e3;
      const act = Math.exp(-Math.abs(days) / (days < 0 ? s.before : s.after));
      if (act > 0.02 && (!best || act * s.zhr > best.act * best.s.zhr)) best = { s, act };
    }
  }
  _cachedShower = best;
  return best;
}

export type Meteor = { tail: Vec3; head: Vec3; rgb: Vec3 };
const MAX_METEOR_POOL = 6;
const _meteorPool: Meteor[] = Array.from({ length: MAX_METEOR_POOL }, () => ({
  tail: [0, 0, 0],
  head: [0, 0, 0],
  rgb: [0, 0, 0],
}));
const _meteorsOut: Meteor[] = [];

// Interactive click-launched shooting stars (fixed 2-slot ring buffer, zero per-frame allocation)
type UserMeteor = {
  active: boolean;
  startMs: number;
  dur: number;
  P: Vec3;
  V: Vec3;
  L: number;
  mag: number;
};
const _userMeteors: UserMeteor[] = Array.from({ length: 2 }, () => ({
  active: false, startMs: 0, dur: 0.9, P: [0, 1, 0], V: [1, 0, 0], L: 0.12, mag: -2.5,
}));
let _userMeteorIdx = 0;

/** launch a delicate shooting star arcing across the upper dusk/night sky near normalized pointer coords (nx, ny in -1..1) */
export function spawnMeteor(nowMs: number, nx: number, ny: number, view: View) {
  const um = _userMeteors[_userMeteorIdx++ % _userMeteors.length];
  const seed = ((nowMs * 0.0193 + nx * 13.7 + ny * 5.9) % 1000 + 1000) % 1000;
  const az = view.az + Math.max(-0.78, Math.min(0.78, nx)) * view.halfW;
  const altLo = Math.min(3.4, Math.max(1.8, view.top * 0.42));
  const altHi = Math.max(altLo + 1.2, view.top - 1.4);
  const alt = lerp(altLo, altHi, clamp01(0.45 + 0.45 * Math.max(ny, -0.1)));
  const P = enu(az, alt);
  const el = Math.hypot(P[0], P[1]) || 1;
  const ex = -P[1] / el, ey = P[0] / el;
  const ux = -P[2] * ey, uy = P[2] * ex, uz = P[0] * ey - P[1] * ex;
  // graceful oblique downward arc leaning away from the edge
  const dirSign = nx > 0.25 ? -1 : nx < -0.25 ? 1 : hash(seed, 1) < 0.5 ? 1 : -1;
  const slope = -(0.46 + 0.28 * hash(seed, 2));
  let vx = ex * dirSign + ux * slope;
  let vy = ey * dirSign + uy * slope;
  let vz = uz * slope;
  const vl = Math.hypot(vx, vy, vz) || 1;
  vx /= vl; vy /= vl; vz /= vl;
  um.active = true;
  um.startMs = nowMs;
  um.dur = 0.78 + 0.24 * hash(seed, 3);
  um.P[0] = P[0]; um.P[1] = P[1]; um.P[2] = P[2];
  um.V[0] = vx; um.V[1] = vy; um.V[2] = vz;
  um.L = (6.2 + 3.2 * hash(seed, 4)) * D2R;
  um.mag = -2.8 - 0.8 * hash(seed, 5);
}

export function meteors(ms: number, sunAlt: number, fog: number, view: View, realMs = -1): Meteor[] {
  _meteorsOut.length = 0;
  // interactive dusk/night shooting stars work even in early twilight (sunAlt < -2 deg)
  if (realMs >= 0 && sunAlt < -2.0) {
    const duskGain = clamp01((-2.0 - sunAlt) / 3.5);
    for (let i = 0; i < _userMeteors.length; i++) {
      const um = _userMeteors[i];
      if (!um.active || _meteorsOut.length >= MAX_METEOR_POOL) continue;
      const age = (realMs - um.startMs) / 1000;
      const train = 0.52;
      if (age < 0 || age > um.dur + train) {
        um.active = false;
        continue;
      }
      const u = Math.min(1, age / um.dur);
      const tailU = Math.max(0, u - 0.34);
      const tEnd = age < um.dur ? tailU : Math.min(1, tailU + (age - um.dur) * 0.72);
      const shape = age < um.dur ? Math.sin(Math.PI * Math.pow(u, 0.72)) : 0.26 * Math.exp(-(age - um.dur) / 0.22);
      const cu = Math.cos(um.L * (u - 0.5)), su = Math.sin(um.L * (u - 0.5));
      const ct = Math.cos(um.L * (tEnd - 0.5)), st2 = Math.sin(um.L * (tEnd - 0.5));
      const m = _meteorPool[_meteorsOut.length];
      m.head[0] = um.P[0] * cu + um.V[0] * su; m.head[1] = um.P[1] * cu + um.V[1] * su; m.head[2] = um.P[2] * cu + um.V[2] * su;
      m.tail[0] = um.P[0] * ct + um.V[0] * st2; m.tail[1] = um.P[1] * ct + um.V[1] * st2; m.tail[2] = um.P[2] * ct + um.V[2] * st2;
      // scale gently against brighter twilight sky so it reads as a whisper, never a laser
      const twilightBoost = 1 + 4.5 * (1 - clamp01((-7.5 - sunAlt) / 4.5));
      const e = Math.pow(10, -0.4 * (um.mag + 26.74)) * shape * duskGain * twilightBoost * airTransmit(m.head[2]);
      m.rgb[0] = 1.0 * e;
      m.rgb[1] = 0.96 * e;
      m.rgb[2] = 0.88 * e;
      _meteorsOut.push(m);
    }
  }
  const dark = clamp01((-9 - sunAlt) / 4) * (1 - clamp01((fog - 0.6) / 0.3));
  if (dark <= 0) return _meteorsOut;
  const sh = activeShower(ms);
  const rad = sh ? radiantDir(sh.s.ra, sh.s.dec, ms) : null;
  const showerRate = sh && rad ? ((sh.act * sh.s.zhr) / 150) * Math.max(0, rad[2]) / 30 : 0;
  const sporadic = 1 / 420;
  const SLOT = 12;
  const t = ms / 1000;
  const n0 = Math.floor(t / SLOT) - 1, n1 = Math.floor(t / SLOT);
  for (let n = n0; n <= n1; n++) {
    if (_meteorsOut.length >= MAX_METEOR_POOL) break;
    const rate = (sporadic + showerRate) * dark;
    if (hash(n, 201) > rate * SLOT) continue;
    const t0 = n * SLOT + SLOT * hash(n, 202);
    const dur = 0.5 + 1.1 * hash(n, 203);
    const train = 0.9;
    const age = t - t0;
    if (age < 0 || age > dur + train) continue;
    const az = view.az + view.halfW * (2 * hash(n, 204) - 1) * 0.95;
    const alt = 1.2 + Math.max(0.5, view.top - 1.7) * hash(n, 205);
    const P = enu(az, alt);
    const fromShower = !!(rad && hash(n, 206) < showerRate / (showerRate + sporadic));
    let vx: number, vy: number, vz: number;
    if (fromShower && rad) {
      const dp = rad[0] * P[0] + rad[1] * P[1] + rad[2] * P[2];
      vx = P[0] * dp - rad[0]; vy = P[1] * dp - rad[1]; vz = P[2] * dp - rad[2];
    } else {
      const a = 2 * Math.PI * hash(n, 207);
      // east = norm(cross([0,0,1], P)) = norm([-P[1], P[0], 0])
      const el = Math.hypot(P[0], P[1]) || 1;
      const ex = -P[1] / el, ey = P[0] / el;
      // upT = cross(P, east)
      const ux = -P[2] * ey, uy = P[2] * ex, uz = P[0] * ey - P[1] * ex;
      const ca = Math.cos(a), sa = Math.sin(a) - 0.6;
      vx = ex * ca + ux * sa; vy = ey * ca + uy * sa; vz = uz * sa;
    }
    const vl = Math.hypot(vx, vy, vz) || 1;
    vx /= vl; vy /= vl; vz /= vl;
    const sep = rad && fromShower ? Math.acos(Math.max(-1, Math.min(1, rad[0] * P[0] + rad[1] * P[1] + rad[2] * P[2]))) : 1;
    const L = (3 + 10 * hash(n, 208)) * D2R * (0.35 + 0.65 * Math.sin(sep));
    const u = Math.min(1, age / dur);
    const tailU = Math.max(0, u - 0.3);
    const tEnd = age < dur ? tailU : Math.min(1, tailU + (age - dur) * 0.6);
    const pr = fromShower && sh?.s.name === "Geminids" ? 2.6 : 3;
    const mag = Math.log(Math.pow(pr, -6.5) + hash(n, 209) * (Math.pow(pr, -1.5) - Math.pow(pr, -6.5))) / Math.log(pr);
    const shape = age < dur ? Math.sin(Math.PI * Math.pow(u, 0.75)) : 0.25 * Math.exp(-(age - dur) / 0.3) * (mag < -4 ? 1 : 0.3);
    const cu = Math.cos(L * (u - 0.5)), su = Math.sin(L * (u - 0.5));
    const ct = Math.cos(L * (tEnd - 0.5)), st2 = Math.sin(L * (tEnd - 0.5));
    const m = _meteorPool[_meteorsOut.length];
    m.head[0] = P[0] * cu + vx * su; m.head[1] = P[1] * cu + vy * su; m.head[2] = P[2] * cu + vz * su;
    m.tail[0] = P[0] * ct + vx * st2; m.tail[1] = P[1] * ct + vy * st2; m.tail[2] = P[2] * ct + vz * st2;
    const e = Math.pow(10, -0.4 * (mag + 26.74)) * shape * airTransmit(m.head[2]);
    const green = mag < -4 && hash(n, 210) < 0.5;
    m.rgb[0] = (green ? 0.8 : 1) * e;
    m.rgb[1] = (green ? 1 : 0.96) * e;
    m.rgb[2] = (green ? 0.82 : 0.86) * e;
    _meteorsOut.push(m);
  }
  return _meteorsOut;
}

const TAU = [0, 1, 2].map((c) => ATMOS.rayleigh[c] * ATMOS.rayleighH + ATMOS.mieExt * ATMOS.mieH + ATMOS.ozone[c] * ATMOS.ozoneW);
/** Kasten and Young's air mass */
export function airmass(sinAlt: number) {
  const alt = Math.asin(Math.max(-0.02, Math.min(1, sinAlt))) / D2R;
  return 1 / (Math.max(sinAlt, -0.02) + 0.50572 * Math.pow(Math.max(alt + 6.07995, 0.1), -1.6364));
}
function airTransmit(sinAlt: number) {
  return Math.exp(-TAU[1] * airmass(sinAlt));
}

// ---- contrails ------------------------------------------------------------------

export type Contrail = { a: Vec3; b: Vec3; wa: number; wb: number; rgb: Vec3; tau: number };
const add3 = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm3 = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

export function contrails(ms: number, sun: Vec3, sunE0: Vec3, ambUp: Vec3, fog: number, cloudCover = 0): Contrail[] {
  if (cloudCover > 0.78) return [];
  const t = ms / 1000;
  const day = Math.floor(ms / 86400e3);
  const persistent = hash(day, 301) < 0.45;
  const life = persistent ? 1500 : 140;
  const SLOT = 420;
  const out: Contrail[] = [];
  const H = 10500, R = 6360e3;
  for (let n = Math.floor((t - life - 900) / SLOT); n <= Math.floor(t / SLOT) && out.length < 3; n++) {
    if (hash(n, 302) > (persistent ? 0.6 : 0.35)) continue;
    const t0 = n * SLOT + SLOT * hash(n, 303);
    const age = t - t0;
    if (age < 0) continue;
    const brg = (VIEW_AZ + 50 * (hash(n, 304) - 0.5)) * D2R;
    const dist = 70000 + 110000 * hash(n, 305);
    const hd = 2 * Math.PI * hash(n, 306);
    const v = 235;
    const cx = Math.sin(brg) * dist, cy = Math.cos(brg) * dist;
    const P = (s: number): Vec3 => [cx + Math.sin(hd) * s, cy + Math.cos(hd) * s, H];
    const sHead = v * (age - 450);
    const sTail = v * (Math.max(0, age - life) - 450);
    if (sHead - sTail < 2000) continue;
    const dirTo = (p: Vec3): Vec3 => {
      const r = Math.hypot(p[0], p[1]);
      return norm3([p[0], p[1], p[2] - drop(r) * 1.13 - CAM_Z]);
    };
    const a = dirTo(P(sTail)), b = dirTo(P(sHead));
    const width = (ageAt: number, p: Vec3) => (60 + (persistent ? 1.6 : 0.6) * ageAt) / Math.hypot(p[0], p[1]);
    const ageTail = Math.min(age, life), wa = width(ageTail, P(sTail)), wb = width(20, P(sHead));
    const fade = persistent ? clamp01(1.2 - age / (life + 900)) : clamp01(1 - age / (life + 400));
    const mid = P(0.5 * (sHead + sTail));
    const up = norm3([mid[0], mid[1], R + mid[2]]);
    const sinLocal = dot3(up, sun);
    const T = sinLocal > -0.06 ? transmittance(H, [Math.sqrt(Math.max(0, 1 - sinLocal * sinLocal)), 0, sinLocal], 8) : ([0, 0, 0] as Vec3);
    const view = dirTo(mid);
    const mu = dot3(view, sun);
    const phase = (0.6 * (1 - 0.64)) / (4 * Math.PI * Math.pow(1 + 0.64 - 1.6 * mu, 1.5)) + 0.4 / (4 * Math.PI);
    let rgb: Vec3 = [T[0] * sunE0[0] * phase, T[1] * sunE0[1] * phase, T[2] * sunE0[2] * phase];
    rgb = add3(rgb, ambUp, 0.25 / Math.PI);
    const m = airmass(view[2]);
    rgb = [rgb[0] * Math.exp(-TAU[0] * m * 0.35), rgb[1] * Math.exp(-TAU[1] * m * 0.35), rgb[2] * Math.exp(-TAU[2] * m * 0.35)];
    const cloudFade = 1 - clamp01((cloudCover - 0.35) / 0.43);
    out.push({ a, b, wa, wb, rgb, tau: (0.12 + 0.22 * hash(n, 307)) * fade * (1 - fog * 0.5) * cloudFade });
  }
  return out;
}
