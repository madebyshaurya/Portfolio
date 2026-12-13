// The place. The camera stands on the summit of Hawk Hill in the Marin
// headlands, 279 m up, 1.75 km west of the north tower, looking east-south-
// east down on the bridge: the north tower near and on the left, the span
// running away to the south tower on the right, San Francisco's lights behind
// it, the East Bay's beyond Alcatraz, the Gate's water below. From here the
// tower tops sit below the far lights and the roadway is a row of its own
// beneath them, as in the photograph this follows.
//
// Local frame: metres, x east, y north, z up from mean sea level, the camera's
// ground at x = y = 0. Sources: tower positions from OpenStreetMap; bridge
// dimensions from the Golden Gate Bridge District; the near terrain from USGS
// 3DEP (terrain.ts); the far shores, hills and islands from the map, simplified.

import { SITE } from "./astro";
import { DEM } from "./terrain";

export const GROUND = 278.8;
export const CAM_Z = GROUND + 1.6;
/** the centre of the view (deg): the towers stand at 100.9 and 131.2, downtown at 116 */
export const VIEW_AZ = 115.5;

const D2R = Math.PI / 180;
const MLAT = 110993; // metres per degree at 37.82 N
const MLON = 88046;
export const ll = (lat: number, lon: number): [number, number] => [(lon - SITE.lon) * MLON, (lat - SITE.lat) * MLAT];
/** how far a point d metres away sits below the camera's horizontal: the Earth's curvature less standard refraction (k = 0.13) */
export const drop = (d: number) => (d * d) / (2 * 7.32e6);
/** the sea horizon's dip below the horizontal (rad) */
export const DIP = Math.sqrt((2 * CAM_Z) / 7.32e6);

// ---- the bridge ----------------------------------------------------------
const SOUTH_TOWER = ll(37.814, -122.4779);
const NORTH_TOWER = ll(37.8255, -122.47924);
const SPAN = Math.hypot(NORTH_TOWER[0] - SOUTH_TOWER[0], NORTH_TOWER[1] - SOUTH_TOWER[1]); // 1281 m; the published main span is 1280
/** along the bridge, toward Marin (bearing 354.7) */
export const AXIS: [number, number] = [(NORTH_TOWER[0] - SOUTH_TOWER[0]) / SPAN, (NORTH_TOWER[1] - SOUTH_TOWER[1]) / SPAN];
/** across the bridge, toward the bay (east) */
export const ACROSS: [number, number] = [AXIS[1], -AXIS[0]];
export const CENTER: [number, number] = [(NORTH_TOWER[0] + SOUTH_TOWER[0]) / 2, (NORTH_TOWER[1] + SOUTH_TOWER[1]) / 2];
/** bearings of the towers from the camera (deg) */
export const TOWER_AZ = { north: Math.atan2(NORTH_TOWER[0], NORTH_TOWER[1]) / D2R, south: Math.atan2(SOUTH_TOWER[0], SOUTH_TOWER[1]) / D2R };
export const TOWER_DIST = { north: Math.hypot(...NORTH_TOWER), south: Math.hypot(...SOUTH_TOWER) };

export const BR = {
  tower: 640, // towers at s = +-640: the 1280 m main span
  anchor: 983, // + 343 m side spans
  south: -1500, // the road meets the ground at the toll plaza
  north: 1180, // and goes into the hill under Vista Point
  half: 13.7, // the main cables are 27.4 m (90 ft) apart
  towerTop: 227, // above the water
  cableTop: 222, // the saddles, a little below the tops
  cableLow: 79, // 143 m of sag, just above the railing at mid-span
  truss: 7.6, // stiffening truss, 25 ft deep
  pier: 13,
  suspender: 15.24, // every 50 ft
};

/** underside of the stiffening truss: 67 m clearance at mid-span, a gentle crown, sloping off to the shores */
export function trussBottom(s: number) {
  const a = Math.abs(s);
  if (a <= BR.tower) return 66 + 2.5 * (1 - (s / BR.tower) ** 2);
  if (a <= BR.anchor) return 66 - 4 * ((a - BR.tower) / (BR.anchor - BR.tower));
  return 62 - (a - BR.anchor) * 0.012;
}
export const roadway = (s: number) => trussBottom(s) + BR.truss;

/** main cable: a parabola over the main span, falling to the anchorages over the side spans */
export function cableZ(s: number) {
  const a = Math.abs(s);
  if (a <= BR.tower) return BR.cableLow + (BR.cableTop - BR.cableLow) * (s / BR.tower) ** 2;
  const t = Math.min(1, (a - BR.tower) / (BR.anchor - BR.tower));
  return BR.cableTop - (BR.cableTop - 68) * t - 22 * t * (1 - t);
}

export const bridgeXY = (s: number, n: number): [number, number] => [
  CENTER[0] + AXIS[0] * s + ACROSS[0] * n,
  CENTER[1] + AXIS[1] * s + ACROSS[1] * n,
];

// ---- framing -------------------------------------------------------------
export type Frame = {
  w: number;
  h: number;
  /** focal length in pixels */
  f: number;
  /** bearing of the optical axis and its tilt above the horizontal (rad) */
  yaw: number;
  pitch: number;
  /** blur circle of a point at infinity: angular diameter (rad) */
  coc: number;
};

/** Like object-cover, but both towers (30 degrees apart) and the span always
 * stay in: a wide strip sees ~57 degrees across, anything narrower than 1.7:1
 * 36. The camera looks down, as a photographer at the overlook does, so the
 * water under the span fills the lower part of the frame: the sea horizon
 * sits a third of the way down a wide strip. */
export function frame(w: number, h: number, cocDeg: number): Frame {
  const aspect = w / h;
  const hfov = Math.min(60, Math.max(36, 21.4 * aspect)) * D2R;
  const f = w / 2 / Math.tan(hfov / 2);
  // where the horizon sits, from the top: higher in landscape (35%), lower in
  // portrait (52%) so the near Hawk Hill ridge drops to the bottom ~12% and
  // open bay water stays a generous hero element without a dark lower third
  const at = aspect < 0.9 ? 0.52 : aspect < 1.2 ? 0.40 : 0.35;
  const pitch = -DIP - Math.atan(((0.5 - at) * h) / f);
  return { w, h, f, yaw: VIEW_AZ * D2R, pitch, coc: cocDeg * D2R };
}

// ---- the land ------------------------------------------------------------
// Coastlines as (lat, lon) rings, simplified from the map.
const SF_RING: [number, number][] = [
  [37.7795, -122.513], [37.788, -122.505], [37.7878, -122.4905], [37.7935, -122.4837], [37.8005, -122.482],
  [37.8062, -122.4788], [37.8107, -122.4770], [37.8074, -122.4712], [37.8050, -122.4635], [37.8042, -122.4545],
  [37.8058, -122.4455], [37.8078, -122.4375], [37.8086, -122.4315], [37.8074, -122.4240], [37.8096, -122.4165],
  [37.8102, -122.4095], [37.8065, -122.4025], [37.8005, -122.3975], [37.7955, -122.3925],
  [37.789, -122.388], [37.78, -122.387], [37.765, -122.385], [37.74, -122.378], [37.68, -122.38], [37.68, -122.52],
];
const EAST_RING: [number, number][] = [
  [38.02, -122.42], [37.98, -122.415], [37.95, -122.412], [37.93, -122.405], [37.905, -122.387], [37.9, -122.36],
  [37.888, -122.325], [37.866, -122.318], [37.842, -122.297], [37.832, -122.3], [37.826, -122.31], [37.812, -122.322],
  [37.797, -122.33], [37.785, -122.315], [37.775, -122.3], [37.76, -122.27], [37.72, -122.22], [37.66, -122.18],
  [37.58, -122.14], [37.46, -122.08], [37.46, -121.75], [38.02, -121.75],
];
// the Marin shore inside the Gate, past where the surveyed terrain ends
const MARIN_RING: [number, number][] = [
  [37.8253, -122.4787], [37.8305, -122.4755], [37.835, -122.4725], [37.8395, -122.4775], [37.8455, -122.4755],
  [37.852, -122.4795], [37.862, -122.4835], [37.875, -122.49], [37.9, -122.5], [37.9, -122.56], [37.825, -122.56],
];
type Isle = { lat: number; lon: number; rx: number; ry: number; rot: number; h: number; lit: number; kind: number };
const ISLES: Isle[] = [
  { lat: 37.8267, lon: -122.423, rx: 280, ry: 95, rot: -34, h: 32, lit: 0.45, kind: 6 }, // Alcatraz (buildings added in panoramaSteps)
  { lat: 37.8609, lon: -122.4326, rx: 1320, ry: 1060, rot: 12, h: 238, lit: 0.02, kind: 4 }, // Angel Island (dark coastal woods)
  { lat: 37.8095, lon: -122.3655, rx: 660, ry: 510, rot: 22, h: 106, lit: 0.25, kind: 4 }, // Yerba Buena
  { lat: 37.8255, lon: -122.3715, rx: 860, ry: 540, rot: 10, h: 6, lit: 0.85, kind: 1 }, // Treasure Island
];

// hills: [lat, lon, height above the local ground (m), radius (m)]
const HILLS: [number, number, number, number][] = [
  // San Francisco: Presidio, Pacific Heights, Russian Hill, Nob Hill, Telegraph Hill, Lone Mtn, Twin Peaks, Mt Sutro, Bernal/Potrero
  [37.7985, -122.467, 86, 860], [37.792, -122.478, 72, 580], [37.7925, -122.438, 92, 760], [37.7905, -122.428, 78, 520],
  [37.8008, -122.4192, 86, 360], [37.8024, -122.4058, 78, 250], [37.7930, -122.4152, 94, 410], [37.7815, -122.452, 92, 430],
  [37.786, -122.447, 50, 560], [37.7685, -122.441, 148, 420], [37.7544, -122.4477, 260, 880], [37.7582, -122.4575, 252, 620],
  [37.7381, -122.4544, 254, 720], [37.7435, -122.415, 118, 420], [37.758, -122.401, 82, 450],
  [37.7835, -122.5, 58, 700], [37.776, -122.475, 34, 1450],
  // East Bay hills: San Pablo Ridge, Wildcat, Grizzly Peak, Claremont, Redwood Peak, Chabot, San Leandro, Hayward
  [37.965, -122.315, 275, 1900], [37.925, -122.29, 340, 1700], [37.897, -122.25, 470, 1550], [37.879, -122.233, 520, 1450],
  [37.857, -122.222, 485, 1450], [37.836, -122.205, 455, 1500], [37.815, -122.188, 480, 1500], [37.795, -122.168, 465, 1550],
  [37.773, -122.148, 410, 1650], [37.748, -122.125, 380, 1800], [37.715, -122.105, 360, 2100], [37.675, -122.075, 390, 2400],
  [37.630, -122.040, 420, 2700], [37.575, -122.005, 460, 3200],
  [37.86, -122.17, 320, 4200], [37.8, -122.12, 330, 4200], [37.72, -122.06, 350, 4800], [37.64, -122.00, 380, 5200],
  // Marin, inside the Gate
  [37.836, -122.487, 190, 900], [37.848, -122.49, 180, 900], [37.865, -122.5, 230, 1200],
];

// downtown & hillside towers: [lat, lon, height (m), halfWidth (m), taper (0 = box, 1 = pyramid), style]
// style: 0 = bright white/limestone, 1 = silver-blue glass, 2 = warm pale concrete/stucco, 3 = dark granite
const TOWERS: [number, number, number, number, number, number][] = [
  // FiDi & SoMa signature skyline
  [37.7898, -122.3969, 326, 26, 0.25, 1], // Salesforce Tower
  [37.7952, -122.4028, 260, 24, 0.94, 0], // Transamerica Pyramid
  [37.7898, -122.3952, 245, 20, 0.16, 1], // 181 Fremont
  [37.7920, -122.4036, 237, 29, 0.04, 3], // 555 California (dark granite)
  [37.7915, -122.3990, 212, 22, 0.10, 2], // 345 California
  [37.7905, -122.3962, 197, 21, 0.0, 1],  // Millennium Tower
  [37.7865, -122.3920, 195, 22, 0.0, 1],  // One Rincon Hill
  [37.7855, -122.3895, 185, 21, 0.0, 1],  // The Harrison
  [37.7870, -122.3935, 182, 22, 0.0, 2],  // 399 Fremont
  [37.7929, -122.3982, 183, 24, 0.08, 1], // 101 California
  [37.7935, -122.3965, 175, 25, 0.0, 2],  // One Embarcadero
  [37.7945, -122.3995, 172, 23, 0.0, 2],  // Embarcadero Center
  [37.7885, -122.4000, 170, 23, 0.0, 1],  // 505 Montgomery / Market
  [37.7928, -122.4012, 166, 21, 0.0, 2],  // 580 California
  [37.7910, -122.4015, 160, 22, 0.0, 1],  // One Bush
  [37.7891, -122.3988, 176, 22, 0.0, 1],  // Park Tower / 250 Howard
  [37.7888, -122.3966, 164, 21, 0.0, 1],  // 535 Mission
  [37.7880, -122.3978, 156, 21, 0.0, 2],  // 555 Mission
  [37.7925, -122.3945, 152, 23, 0.0, 2],  // Embarcadero Four
  [37.7942, -122.3978, 150, 22, 0.0, 2],  // Embarcadero Three
  [37.7895, -122.3920, 144, 21, 0.0, 1],  // Spear Tower
  [37.7908, -122.4048, 148, 22, 0.06, 2], // Russ Building
  [37.7901, -122.4024, 146, 20, 0.0, 3],  // 44 Montgomery
  [37.7873, -122.3994, 142, 20, 0.0, 1],  // 100 First
  [37.7852, -122.3962, 140, 22, 0.0, 2],  // SoMa Folsom
  [37.7845, -122.3935, 138, 21, 0.0, 0],  // Mira Tower
  [37.7960, -122.4005, 132, 20, 0.0, 2],  // Jackson Sq edge
  [37.7894, -122.4062, 136, 21, 0.0, 2],  // Union Square / Sutter
  [37.7872, -122.4038, 134, 22, 0.0, 1],  // Yerba Buena / 3rd St
  [37.7858, -122.4018, 132, 21, 0.0, 2],  // St Regis / Museum
  [37.7944, -122.4042, 128, 20, 0.0, 2],  // Kearny / Chinatown edge
  [37.7918, -122.3932, 126, 22, 0.0, 2],  // Steuart St
  [37.7834, -122.3905, 124, 21, 0.0, 1],  // South Beach
  // FiDi / Market / Civic mid-rise shoulders (gives the stepped urban pyramid of real SF)
  [37.7862, -122.4075, 118, 24, 0.0, 2],  // Powell / Market
  [37.7842, -122.4095, 122, 23, 0.0, 0],  // Mid-Market
  [37.7815, -122.4135, 118, 24, 0.0, 2],  // Civic Center / Trinity
  [37.7785, -122.4175, 128, 22, 0.0, 1],  // Van Ness / NEMA
  [37.7768, -122.4192, 124, 22, 0.0, 1],  // Fox Plaza / One Oak
  [37.7830, -122.4055, 112, 24, 0.0, 2],  // Moscone / Howard
  [37.7972, -122.4018, 108, 20, 0.0, 2],  // North Beach gateway
  [37.7938, -122.4068, 112, 22, 0.0, 2],  // Stockton / Pine
  [37.7885, -122.4092, 110, 23, 0.0, 0],  // Sutter / Mason
  // Telegraph Hill, Nob Hill, Russian Hill, Cathedral Hill & Aquatic Park clusters
  [37.8024, -122.4058, 132, 8, 0.14, 0],  // Coit Tower atop Telegraph Hill
  [37.7924, -122.4105, 168, 22, 0.0, 0],  // Fairmont / Mark Hopkins atop Nob Hill
  [37.7915, -122.4128, 162, 20, 0.0, 2],  // Huntington / Nob Hill
  [37.7936, -122.4138, 152, 20, 0.0, 0],  // Grace Cathedral / California St
  [37.7905, -122.4162, 140, 22, 0.0, 2],  // Nob Hill west slope
  [37.8002, -122.4182, 152, 17, 0.0, 0],  // Royal Towers atop Russian Hill
  [37.8014, -122.4168, 144, 16, 0.0, 0],  // Summit / Bellaire (Russian Hill)
  [37.7988, -122.4202, 128, 18, 0.0, 2],  // Russian Hill west
  [37.7975, -122.4152, 122, 19, 0.0, 2],  // Hyde / Broadway
  [37.8062, -122.4222, 78, 22, 0.0, 0],   // Fontana East (Aquatic Park waterfront)
  [37.8064, -122.4242, 76, 22, 0.0, 0],   // Fontana West (Aquatic Park waterfront)
  [37.7858, -122.4232, 126, 20, 0.0, 0],  // Cathedral Hill / Van Ness
  [37.7842, -122.4255, 118, 20, 0.0, 2],  // St Mary's / Geary
  [37.7895, -122.4225, 112, 20, 0.0, 0],  // Polk / Pacific
  [37.7932, -122.4315, 118, 18, 0.0, 0],  // Pacific Heights high-rises
  [37.7922, -122.4352, 114, 18, 0.0, 2],  // Pacific Heights crest
  [37.7945, -122.4265, 108, 18, 0.0, 0],  // Lafayette Park edge
  // Oakland skyline (subtle distant cluster across the bay)
  [37.8045, -122.2715, 135, 24, 0.0, 1],  // Ordway / Kaiser Center
  [37.8032, -122.2742, 125, 22, 0.0, 2],  // 1111 Broadway / City Center
  [37.8068, -122.2695, 118, 22, 0.0, 2],  // Lake Merritt towers
];

/** materials of the land */
export const MAT = { water: 0, city: 1, downtown: 2, grass: 3, forest: 4, port: 5, rock: 6, marin: 7 } as const;
type V3 = [number, number, number];
// linear albedo, as a city averages from afar (sunlit white/cream stucco, roofs,
// streets, trees, shade); grass is its coastal winter olive-green here
const ALBEDO: V3[] = [
  [0, 0, 0],
  [0.132, 0.130, 0.128], // city: soft coastal SF warm cream/limestone/slate stucco & roofs
  [0.106, 0.114, 0.126], // downtown: atmospheric glass, concrete and stone towers
  [0.022, 0.032, 0.019], // coastal grass (muted Marin/East Bay olive-sage, never muddy or neon)
  [0.014, 0.024, 0.018], // Presidio Monterey cypress & eucalyptus canopy
  [0.095, 0.093, 0.092], // port cranes and yards
  [0.052, 0.042, 0.035], // Franciscan chert, Fort Point & coastal sand/bluffs
  [0.019, 0.027, 0.018], // Marin coastal scrub
];

/** fast deterministic 2D integer hash in [0, 1) */
function hash2(ix: number, iy: number, seed: number) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** smooth value noise in [0, 1] */
function vnoise(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return (
    (hash2(i, j, 0) * (1 - u) + hash2(i + 1, j, 0) * u) * (1 - v) +
    (hash2(i, j + 1, 0) * (1 - u) + hash2(i + 1, j + 1, 0) * u) * v
  );
}
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Grid = { x0: number; y0: number; cell: number; nx: number; ny: number; z: Float32Array; lit: Float32Array; mat: Uint8Array };

/** the far land as a heightfield: 60 m cells over everything east of the camera out to the Oakland/Hayward hills */
function grid(): Grid {
  const cell = 60, x0 = -1000, y0 = -17500, nx = 500, ny = 580;
  const z = new Float32Array(nx * ny);
  const lit = new Float32Array(nx * ny);
  const mat = new Uint8Array(nx * ny);
  const rand = rng(1937);
  // land: scanline fill of each ring
  const fill = (ring: [number, number][], m: number, base: number) => {
    const pts = ring.map(([a, b]) => ll(a, b));
    for (let j = 0; j < ny; j++) {
      const y = y0 + (j + 0.5) * cell;
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
        if ((ay <= y && by > y) || (by <= y && ay > y)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - x0) / cell - 0.5)), i1 = Math.min(nx - 1, Math.floor((xs[k + 1] - x0) / cell - 0.5));
        for (let i = i0; i <= i1; i++) {
          mat[j * nx + i] = m;
          z[j * nx + i] = base;
        }
      }
    }
  };
  fill(SF_RING, MAT.city, 12);
  fill(EAST_RING, MAT.city, 8);
  fill(MARIN_RING, MAT.marin, 15);
  for (const s of ISLES) {
    const [cx, cy] = ll(s.lat, s.lon);
    const c = Math.cos(s.rot * D2R), sn = Math.sin(s.rot * D2R);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * cell, y = y0 + (j + 0.5) * cell;
      const dx = x - cx, dy = y - cy;
      const u = (dx * c - dy * sn) / s.rx, v = (dx * sn + dy * c) / s.ry;
      const e = u * u + v * v;
      if (e < 1) {
        const k = j * nx + i;
        mat[k] = s.kind;
        // subtle organic island ridgeline instead of a perfect ellipsoid
        const rgn = 0.82 + 0.36 * vnoise(x / 360 + 2.3, y / 360 - 1.7);
        z[k] = 3 + s.h * Math.sqrt(1 - e) * (s.h > 45 ? rgn : 1);
        lit[k] = s.lit;
      }
    }
  }
  // hills, with multi-scale ridgeline irregularity so far ranges never read as smooth domes
  for (const [a, b, h, r] of HILLS) {
    const [cx, cy] = ll(a, b);
    const k2 = 1 / (2 * r * r);
    const i0 = Math.max(0, Math.floor((cx - 3 * r - x0) / cell)), i1 = Math.min(nx - 1, Math.ceil((cx + 3 * r - x0) / cell));
    const j0 = Math.max(0, Math.floor((cy - 3 * r - y0) / cell)), j1 = Math.min(ny - 1, Math.ceil((cy + 3 * r - y0) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * nx + i;
      if (!mat[k]) continue;
      const x = x0 + (i + 0.5) * cell, y = y0 + (j + 0.5) * cell;
      const dx = x - cx, dy = y - cy;
      const w = Math.exp(-(dx * dx + dy * dy) * k2);
      const ridge = 0.78 + 0.30 * vnoise(x / 1400 + 1.3, y / 1400 - 2.7) + 0.16 * vnoise(x / 480 - 3.1, y / 480 + 4.2);
      z[k] += h * w * ridge;
    }
  }
  // districts: what covers the ground, and how much light it gives off at night
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    const m = mat[k];
    if (!m || m === MAT.grass || m === MAT.rock || m === MAT.forest || (m === MAT.city && lit[k] > 0)) continue;
    const x = x0 + (i + 0.5) * cell, y = y0 + (j + 0.5) * cell;
    const lat = SITE.lat + y / MLAT, lon = SITE.lon + x / MLON;
    const box = (la0: number, la1: number, lo0: number, lo1: number) => lat > la0 && lat < la1 && lon > lo0 && lon < lo1;
    const jit = 0.6 + 0.8 * rand();
    if (m === MAT.marin) {
      // Sausalito's hillside houses, otherwise the dark headlands
      const sausalito = box(37.845, 37.875, -122.492, -122.476);
      mat[k] = sausalito ? MAT.city : MAT.grass;
      lit[k] = sausalito ? 0.5 * jit : 0;
      if (sausalito) z[k] += 6;
    } else if (lon < -122.385 && lat < 37.82 && lon > -122.52) {
      // San Francisco
      if (box(37.8025, 37.808, -122.476, -122.448)) {
        // Crissy Field beach, dunes and muted coastal marsh (never bright lawn green)
        const beach = lat > 37.8045 || lon < -122.470;
        mat[k] = beach ? MAT.rock : MAT.forest;
        lit[k] = 0.08 * jit;
        z[k] = Math.min(z[k], beach ? 4.5 : 8);
      } else if ((box(37.7865, 37.8125, -122.505, -122.448) && !(lat < 37.791 && lon > -122.456)) || box(37.78, 37.79, -122.513, -122.49)) {
        // the Presidio's dense Monterey cypress and eucalyptus woods, extending north to the Fort Point bluff
        const treeClump = vnoise(x / 180 + 3.1, y / 180 - 2.4);
        mat[k] = MAT.forest;
        lit[k] = 0.03 * jit;
        z[k] += 15 + 14 * treeClump;
      } else if (box(37.7645, 37.7725, -122.511, -122.453) || box(37.777, 37.7875, -122.516, -122.493)) {
        mat[k] = MAT.forest; lit[k] = 0.02; z[k] += 14 + 10 * vnoise(x / 200, y / 200); // Golden Gate Park, Lincoln Park
      } else if (box(37.784, 37.7985, -122.407, -122.386)) {
        mat[k] = MAT.downtown; lit[k] = 2.8 * jit; z[k] += 20 + 68 * rand() ** 2; // Financial District, SoMa
      } else if (box(37.75, 37.762, -122.462, -122.444)) {
        // Twin Peaks and Mount Sutro eucalyptus summit
        mat[k] = lon < -122.451 ? MAT.forest : MAT.grass;
        lit[k] = 0.16;
      } else {
        // Marina, Pacific Heights, Russian Hill, Nob Hill, North Beach, Telegraph Hill, Richmond
        const brightZone = box(37.795, 37.812, -122.446, -122.398);
        lit[k] = (brightZone ? 1.65 : 1.15) * jit;
        z[k] += 8 + 11 * rand();
      }
    } else if (m === MAT.city) {
      // the East Bay: lit urban flats (Berkeley, Emeryville, Oakland, Alameda), forested/chaparral hills above
      if (box(37.792, 37.816, -122.335, -122.29)) {
        mat[k] = MAT.port; lit[k] = 2.2 * jit; z[k] += 12; // Port of Oakland
      } else if (box(37.797, 37.812, -122.278, -122.262)) {
        mat[k] = MAT.downtown; lit[k] = 2.1 * jit; z[k] += 24 + 56 * rand() ** 2; // downtown Oakland
      } else {
        const up = z[k];
        lit[k] = (up < 105 ? 1.05 : up < 250 ? 0.48 : 0.05) * jit;
        if (up > 210) mat[k] = vnoise(x / 600, y / 600) > 0.42 ? MAT.forest : MAT.grass;
        else z[k] += 6 + 6 * rand();
      }
    }
  }
  for (const [a, b] of TOWERS) {
    const [tx, ty] = ll(a, b);
    const i = Math.round((tx - x0) / cell - 0.5), j = Math.round((ty - y0) / cell - 0.5);
    if (i >= 0 && i < nx && j >= 0 && j < ny) {
      // night lighting only; the crisp vertical skyscraper silhouettes are rasterized directly in panoramaSteps()
      lit[j * nx + i] = Math.max(lit[j * nx + i], 3.2);
    }
  }
  return { x0, y0, cell, nx, ny, z, lit, mat };
}

function sampleGrid(g: Grid, x: number, y: number) {
  const fx = (x - g.x0) / g.cell - 0.5, fy = (y - g.y0) / g.cell - 0.5;
  const i = Math.floor(fx), j = Math.floor(fy);
  if (i < 0 || j < 0 || i >= g.nx - 1 || j >= g.ny - 1) return { z: 0, k: -1 };
  const tx = fx - i, ty = fy - j;
  const k = j * g.nx + i;
  const z = (g.z[k] * (1 - tx) + g.z[k + 1] * tx) * (1 - ty) + (g.z[k + g.nx] * (1 - tx) + g.z[k + g.nx + 1] * tx) * ty;
  const kn = (ty < 0.5 ? k : k + g.nx) + (tx < 0.5 ? 0 : 1);
  return { z: g.mat[kn] ? z : 0, k: kn };
}

// ---- the surveyed terrain (USGS 3DEP) along rays from the camera, out to 4.5 km
const R_DEM = DEM.dists[DEM.dists.length - 1];
const DEM_B1 = DEM.b0 + DEM.db * (DEM.nb - 1);
let demHeights: Float32Array | null = null;
function demData() {
  if (!demHeights) {
    const s = atob(DEM.h);
    const nd = DEM.dists.length, nb = DEM.nb;
    const raw = new Float32Array(s.length);
    for (let i = 0; i < s.length; i++) raw[i] = s.charCodeAt(i) * DEM.q;
    // the 1.2 m height quantization produces multi-degree staircase shelves on
    // the steep Hawk Hill slope directly below the camera (r < 220 m); smooth
    // only the non-zero land cells close in, never bleeding land into water
    const out = new Float32Array(raw);
    for (let pass = 0; pass < 5; pass++) {
      const src = pass === 0 ? raw : new Float32Array(out);
      for (let b = 0; b < nb; b++) {
        for (let d = 0; d < 22; d++) {
          const idx = b * nd + d;
          if (src[idx] <= 0) continue;
          let sum = 0, wsum = 0;
          for (let db = -2; db <= 2; db++) {
            const bb = Math.max(0, Math.min(nb - 1, b + db));
            const wb = db === 0 ? 3 : Math.abs(db) === 1 ? 2 : 1;
            for (let dd = -1; dd <= 1; dd++) {
              const di = Math.max(0, Math.min(nd - 1, d + dd));
              const v = src[bb * nd + di];
              if (v <= 0) continue;
              const w = wb * (dd === 0 ? 2 : 1);
              sum += v * w;
              wsum += w;
            }
          }
          if (wsum > 0) out[idx] = sum / wsum;
        }
      }
    }
    demHeights = out;
  }
  return demHeights;
}
function catmullClamped(p0: number, p1: number, p2: number, p3: number, t: number) {
  const t2 = t * t, t3 = t2 * t;
  const v = 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  return Math.max(Math.min(p1, p2), Math.min(Math.max(p1, p2), v));
}
function demHeight(bDeg: number, r: number) {
  const h = demData();
  const ds = DEM.dists, nd = ds.length;
  const fb = (bDeg - DEM.b0) / DEM.db;
  const ib = Math.max(0, Math.min(DEM.nb - 2, Math.floor(fb)));
  const tb = Math.max(0, Math.min(1, fb - ib));
  const at = (b: number, d: number) => h[Math.max(0, Math.min(DEM.nb - 1, b)) * nd + Math.max(0, Math.min(nd - 1, d))];
  if (r <= ds[0]) {
    // between the summit and the first sample, smoothed across bearings
    const z0 = catmullClamped(at(ib - 1, 0), at(ib, 0), at(ib + 1, 0), at(ib + 2, 0), tb);
    return GROUND + (z0 - GROUND) * (r / ds[0]);
  }
  let lo = 0, hi = nd - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ds[mid] <= r) lo = mid;
    else hi = mid;
  }
  // if all four corners are open water, stay strictly 0 (prevents shoreline ringing blobs)
  const h00 = at(ib, lo), h10 = at(ib + 1, lo), h01 = at(ib, hi), h11 = at(ib + 1, hi);
  if (h00 <= 0 && h10 <= 0 && h01 <= 0 && h11 <= 0) return 0;
  const td = Math.max(0, Math.min(1, (r - ds[lo]) / (ds[hi] - ds[lo])));
  const row = (b: number) => catmullClamped(at(b, lo - 1), at(b, lo), at(b, hi), at(b, hi + 1), td);
  const z = catmullClamped(row(ib - 1), row(ib), row(ib + 1), row(ib + 2), tb);
  if (z <= 0.4) return 0;
  // subtle natural coastal ridge/gully relief between survey posts
  const bx = r * Math.sin(bDeg * D2R), by = r * Math.cos(bDeg * D2R);
  const relief = (vnoise(bx / 26, by / 26) - 0.5) * 1.4 * smooth(1.5, 10, z);
  return Math.max(0, z + relief);
}
/** the ground's height anywhere: the survey near the camera, handing over to the map past 4.1 km */
function heightXY(g: Grid, x: number, y: number) {
  const r = Math.hypot(x, y);
  const bd = Math.atan2(x, y) / D2R;
  if (r >= R_DEM || bd < DEM.b0 || bd > DEM_B1) return sampleGrid(g, x, y).z;
  const z = demHeight(bd, r);
  if (r <= R_DEM - 400) return z;
  const t = (r - (R_DEM - 400)) / 400;
  return z * (1 - t) + sampleGrid(g, x, y).z * t;
}
/** the south shore of the strait: north of it the surveyed ground is the headlands' scrub, south of it the map's districts */
const SF_Y = ll(37.8125, SITE.lon)[1];

type Clump = { h: number; crevice: number; gx: number; gy: number; id: number };
const _cl0: Clump = { h: 0, crevice: 0, gx: 0, gy: 0, id: 0.5 };
const _cl1: Clump = { h: 0, crevice: 0, gx: 0, gy: 0, id: 0.5 };
const _cl2: Clump = { h: 0, crevice: 0, gx: 0, gy: 0, id: 0.5 };
const _clOut: Clump = { h: 0, crevice: 0, gx: 0, gy: 0, id: 0.5 };
const _hlOut = { alb: [0, 0, 0] as V3, grass: 0, canopy: 0.5, nrm: [0, 0, 1] as V3 };

/** jittered cellular bush domes: rounded coyote-brush/sagebrush cushions with
 * dark shadowed crevices between clumps and outward XY dome slope for lighting */
function bushLayer(x: number, y: number, scale: number, seed: number, out: Clump) {
  const invS = 1 / scale;
  const u = x * invS, v = y * invS;
  const iu = Math.floor(u), iv = Math.floor(v);
  let best1 = 9, best2 = 9, bdx = 0, bdy = 0, bid = 0.5;
  for (let dy = -1; dy <= 1; dy++) {
    const iy = iv + dy;
    for (let dx = -1; dx <= 1; dx++) {
      const ix = iu + dx;
      const cx = ix + 0.14 + 0.72 * hash2(ix, iy, seed);
      const cy = iy + 0.14 + 0.72 * hash2(ix, iy, seed + 17);
      const px = u - cx, py = v - cy;
      const d2 = px * px + py * py;
      if (d2 < best1) {
        best2 = best1;
        best1 = d2;
        bdx = px;
        bdy = py;
        bid = hash2(ix, iy, seed + 37);
      } else if (d2 < best2) {
        best2 = d2;
      }
    }
  }
  const d1 = Math.sqrt(best1), d2s = Math.sqrt(best2);
  const rB = 0.45 + 0.27 * bid;
  const q = d1 / rB;
  const dome = q < 1 ? 1 - q * q : 0;
  const crevice = smooth(0.02, 0.23, d2s - d1);
  const sDome = Math.sqrt(dome);
  out.h = sDome * (0.26 + 0.74 * crevice);
  out.crevice = crevice;
  const inv = dome > 0.001 ? dome / (rB * (0.42 + sDome)) : 0;
  out.gx = bdx * inv;
  out.gy = bdy * inv;
  out.id = bid;
}

const BUSH_SCALES = [0.78, 2.0, 5.5, 14.5, 36.0] as const;
const BUSH_LOG_RATIO = Math.log(2.65);
/** contrast-preserving irregular coastal scrub field: domain-warped cellular
 * clumps aligned to the near/mid/headland ridges with multiplicative shaggy
 * sub-lobes so bushes read as wind-sheared brush, never uniform round balls */
function scrubField(x: number, y: number, r: number): Clump {
  const sTarget = Math.max(0.78, r * 0.013);
  const oct = Math.max(0, Math.min(2.999, Math.log(sTarget / 0.78) / BUSH_LOG_RATIO));
  const i0 = Math.floor(oct);
  const f = oct - i0;
  // narrow cross-fade in the valleys between ridges so each visible hill sits on one crisp octave
  const sf = smooth(0.22, 0.78, f);
  // warp coordinates at ~0.5x scale to break circular Worley dome symmetry into gnarled scrub
  const sMain = BUSH_SCALES[sf > 0.5 ? i0 + 1 : i0];
  const ws = sMain * 1.35;
  const wa = sMain * 0.52;
  const bx = x + (vnoise(x / ws + 4.1, y / ws - 1.7) - 0.5) * wa;
  const by = y + (vnoise(x / ws - 2.3, y / ws + 5.9) - 0.5) * wa;
  let h: number, cr: number, gx: number, gy: number, id: number;
  if (sf < 0.02) {
    bushLayer(bx, by, BUSH_SCALES[i0], 11 + i0 * 31, _cl0);
    h = _cl0.h; cr = _cl0.crevice; gx = _cl0.gx; gy = _cl0.gy; id = _cl0.id;
  } else if (sf > 0.98) {
    bushLayer(bx, by, BUSH_SCALES[i0 + 1], 11 + (i0 + 1) * 31, _cl1);
    h = _cl1.h; cr = _cl1.crevice; gx = _cl1.gx; gy = _cl1.gy; id = _cl1.id;
  } else {
    bushLayer(bx, by, BUSH_SCALES[i0], 11 + i0 * 31, _cl0);
    bushLayer(bx, by, BUSH_SCALES[i0 + 1], 11 + (i0 + 1) * 31, _cl1);
    h = _cl0.h * (1 - sf) + _cl1.h * sf;
    cr = _cl0.crevice * (1 - sf) + _cl1.crevice * sf;
    gx = _cl0.gx * (1 - sf) + _cl1.gx * sf;
    gy = _cl0.gy * (1 - sf) + _cl1.gy * sf;
    id = _cl0.id * (1 - sf) + _cl1.id * sf;
  }
  // shaggy twig/leaf sub-lobes carve irregular rough crowns without filling dark crevices
  const subScale = sMain * 0.42;
  bushLayer(bx + 3.7, by - 2.3, subScale, 73 + i0 * 19, _cl2);
  const shag = 0.65 + 0.70 * vnoise(x / (sMain * 0.36) + 2.1, y / (sMain * 0.36) - 3.4);
  const lobe = (0.64 + 0.42 * _cl2.h) * (0.78 + 0.22 * shag);
  _clOut.h = Math.max(0, Math.min(1, h * lobe - 0.12 * h * (1 - _cl2.crevice)));
  _clOut.crevice = cr * (0.50 + 0.50 * _cl2.crevice);
  _clOut.gx = gx * 0.85 + _cl2.gx * 0.48 * h;
  _clOut.gy = gy * 0.85 + _cl2.gy * 0.48 * h;
  _clOut.id = id;
  return _clOut;
}

/** subtle erosion gullies and convex spurs across the coastal headlands */
function gullyHeight(x: number, y: number, near: number) {
  const mid = vnoise(x / 30 + 2.3, y / 30 - 4.7) * 2 - 1;
  const broad = vnoise(x / 78 - 5.1, y / 78 + 1.9) * 2 - 1;
  const fine = near > 0.01 ? (vnoise(x / 10.5 + 6.4, y / 10.5 - 2.1) * 2 - 1) * near : 0;
  return 0.52 * mid + 0.34 * broad + 0.38 * fine;
}

/** lightweight ecological scrub density + 3D shrub canopy height above ground (m),
 * so near slopes viewed at grazing angles show real volumetric bush domes instead
 * of foreshortened flat pancakes */
function canopyProfile(x: number, y: number, zDem: number, r: number, nyDem: number) {
  const nearW = 1 - smooth(75, 220, r);
  const warpScale = nearW > 0.5 ? 16 : 54;
  const warpAmp = nearW > 0.5 ? 6.0 : 22;
  const wx = x + (vnoise(x / warpScale + 1.4, y / warpScale - 2.8) - 0.5) * warpAmp;
  const wy = y + (vnoise(x / warpScale - 3.7, y / warpScale + 5.2) - 0.5) * warpAmp;
  const gully = gullyHeight(wx, wy, nearW);
  const cl = scrubField(x, y, r);
  const macroNear = nearW > 0.01 ? 0.50 * vnoise(wx / 12 + 3.2, wy / 12 - 1.7) + 0.50 * vnoise(wx / 4.2 - 2.1, wy / 4.2 + 4.3) : 0;
  const macroFar = nearW < 0.99
    ? 0.44 * vnoise(wx / 72 + 1.9, wy / 72 - 3.4) + 0.36 * vnoise(wx / 24 + 5.1, wy / 24 - 1.8) + 0.20 * vnoise(wx / 9.5 - 4.2, wy / 9.5 + 2.6)
    : 0;
  const macro = macroFar * (1 - nearW) + macroNear * nearW;
  // Hawk Hill's immediate slope is low wind-sheared coyote brush (~65%) matted
  // into irregular thickets with open grass pockets; broader headlands follow gullies
  const eco = macro + 0.12 * nearW - 0.24 * gully + 0.12 * nyDem;
  const thicket = smooth(0.22, 0.60, eco);
  const bush = smooth(0.14, 0.48, cl.h + (thicket - 0.42) * 0.46);
  const scrub = Math.max(0, Math.min(1, 0.24 * thicket + 0.76 * bush * (0.45 + 0.55 * thicket)));
  // wind-pruned low scrub on the exposed Hawk Hill summit, scaling gently up on
  // the mid-ridge and left headland without puffy spheres close to the camera
  const zScale = (0.28 + 2.40 * smooth(110, 1000, r)) * smooth(6, 14, r) * smooth(4, 12, zDem);
  const zBush = zScale * scrub * (0.18 + 0.82 * cl.h);
  return { wx, wy, gully, nearW, scrub, zBush, cl };
}

/** the headlands' cover at a point: mottled dark olive coyote brush & grey-green
 * sagebrush clumps with dark crevices, seasonal grass clearings, localized
 * reddish Franciscan chert / greywacke outcrops, pale dirt trails, and dark wet
 * coastal basalt at the waterline */
function headland(
  x: number,
  y: number,
  z: number,
  zDem: number,
  r: number,
  sx: number,
  sy: number,
  nDem: V3,
  detailed: boolean,
  prof?: ReturnType<typeof canopyProfile>,
) {
  // mirror camera reflections are blurred across water waves and skip cellular bush geometry
  if (!detailed) {
    const macro = 0.55 * vnoise(x / 65, y / 65) + 0.45 * vnoise(x / 20 + 3.1, y / 20 - 1.7);
    const scrub = smooth(0.28, 0.62, macro);
    const wet = 1 - smooth(1.0, 5.8, z);
    const rock = smooth(0.80, 0.55, nDem[2]) * smooth(0.47, 0.72, vnoise(x / 22 + 3.7, y / 22 - 6.1)) * smooth(4.5, 14, z);
    let r0 = 0.019 + (0.011 - 0.019) * scrub;
    let g0 = 0.026 + (0.015 - 0.026) * scrub;
    let b0 = 0.010 + (0.008 - 0.010) * scrub;
    r0 += (0.036 - r0) * rock; g0 += (0.022 - g0) * rock; b0 += (0.015 - b0) * rock;
    r0 += (0.012 - r0) * wet; g0 += (0.012 - g0) * wet; b0 += (0.013 - b0) * wet;
    _hlOut.alb[0] = r0; _hlOut.alb[1] = g0; _hlOut.alb[2] = b0;
    _hlOut.grass = (1 - rock) * (1 - wet) * (1 - scrub * 0.9);
    _hlOut.canopy = 0.55;
    _hlOut.nrm = nDem;
    return _hlOut;
  }

  const p = prof ?? canopyProfile(x, y, zDem, r, nDem[1]);
  const { wx, wy, gully, nearW, scrub, zBush, cl } = p;
  const ge = r < 140 ? 2.5 : 8.5;
  const gxGully = (gullyHeight(wx + ge, wy, nearW) - gully) / ge;
  const gyGully = (gullyHeight(wx, wy + ge, nearW) - gully) / ge;

  // localized fractured Franciscan chert & weathered greywacke rock outcrops
  // (never a continuous pale outline along the shoreline)
  const nz = nDem[2];
  const steep = smooth(0.80, 0.55, nz);
  let rock = 0;
  if (steep > 0.01 || (gully > 0.30 && nz < 0.89 && r > 120 && zDem > 18)) {
    const chertN = 0.55 * vnoise(wx / 24 + 3.7, wy / 24 - 6.1) + 0.45 * vnoise(x / 7.5 - 1.9, y / 7.5 + 4.3);
    const cliffOutcrop = steep * smooth(0.46, 0.70, chertN) * smooth(4.5, 14, zDem);
    const spurOutcrop = smooth(0.30, 0.74, gully) * smooth(0.89, 0.70, nz) * smooth(0.58, 0.78, chertN) * smooth(120, 320, r) * smooth(18, 40, zDem);
    rock = Math.min(1, Math.max(cliffOutcrop, spurOutcrop * 0.85));
  }

  // subtle winding pale dirt trails: one fire-road contour on the left headland
  // (desktop & mobile left) and a faint broken singletrack on the mid-ridge
  let trail = 0;
  if (r > 780 && r < 1560 && x > 0 && y > -320 && zDem > 32 && zDem < 125) {
    const zTrack = 76 + 13 * Math.sin(y / 135 + 0.6) + 11 * (vnoise(x / 95, y / 95) - 0.5);
    const band = 1 - smooth(1.2, 3.2, Math.abs(zDem - zTrack));
    if (band > 0.01) {
      const gaps = smooth(0.28, 0.68, vnoise(x / 42 + 2.1, y / 42 - 3.3));
      trail = band * gaps * (1 - 0.75 * rock) * smooth(0.65, 0.84, nz);
    }
  } else if (r > 400 && r < 540 && zDem > 110 && zDem < 146) {
    const zTrack = 128 + 7 * Math.sin(x / 65 - 0.4) + 6 * (vnoise(x / 48, y / 48) - 0.5);
    const band = 1 - smooth(0.7, 2.0, Math.abs(zDem - zTrack));
    if (band > 0.01) {
      const gaps = smooth(0.34, 0.72, vnoise(x / 24 + 1.3, y / 24 - 2.1));
      trail = band * gaps * (1 - 0.7 * rock) * 0.75;
    }
  }

  // subtle small chert rock patches peeking through exposed dry spots on Hawk Hill too
  if (nearW > 0.3 && zDem > 245) {
    const nearChert = smooth(0.75, 0.90, vnoise(wx / 5.5 + 2.7, wy / 5.5 - 4.1)) * (1 - scrub * 0.85) * nearW;
    rock = Math.min(1, Math.max(rock, nearChert * 0.8));
  }

  // waterline: dark wet coastal basalt/slate anchoring the bluff cleanly into the dark strait
  const wet = 1 - smooth(1.0, 5.8, z);

  // vertical position along a raised 3D shrub's front face (0 = shaded base, 1 = crown)
  const bushFrac = zBush > 0.15 ? Math.max(0, Math.min(1, (z - zDem) / zBush)) : 1;
  const frontShade = 0.46 + 0.54 * smooth(0.0, 0.72, bushFrac);

  // vegetation palette: authentic muted Marin coastal sage, olive coyote brush,
  // dry tawny coastal oat grass, and weathered reddish-tan Franciscan chert bluffs
  const sage = smooth(0.45, 0.88, cl.id);
  const ochre = smooth(0.10, 0.34, cl.id) * (0.45 + 0.55 * vnoise(wx / 18, wy / 18));
  const gapDark = (0.38 + 0.62 * smooth(0.05, 0.56, cl.h * 0.65 + cl.crevice * 0.35)) * frontShade;
  const shrubR = (0.0102 + 0.0072 * sage + 0.0068 * ochre) * gapDark;
  const shrubG = (0.0132 + 0.0078 * sage + 0.0048 * ochre) * gapDark;
  const shrubB = (0.0092 + 0.0076 * sage + 0.0028 * ochre) * gapDark;

  // open hillside grass: rich muted coastal olive-sage, never muddy brown-yellow
  const gTex = 0.76 + 0.44 * vnoise(x / 6.5 + 1.1, y / 6.5 - 2.3);
  const dryPatch = smooth(0.38, 0.80, vnoise(wx / 32 - 1.4, wy / 32 + 2.7));
  const grassR = (0.020 + 0.011 * dryPatch) * gTex;
  const grassG = (0.024 + 0.006 * dryPatch) * gTex;
  const grassB = (0.014 + 0.003 * dryPatch) * gTex;
  let r0 = grassR + (shrubR - grassR) * scrub;
  let g0 = grassG + (shrubG - grassG) * scrub;
  let b0 = grassB + (shrubB - grassB) * scrub;

  // reddish-tan Franciscan chert mottled with weathered coastal greywacke
  if (rock > 0.01) {
    const chertMix = smooth(0.25, 0.72, vnoise(x / 16 - 2.4, y / 16 + 4.8));
    const rockShade = 0.62 + 0.52 * vnoise(x / 5.0 + 3.1, y / 5.0 - 1.7);
    const stoneR = (0.032 + (0.048 - 0.032) * chertMix) * rockShade;
    const stoneG = (0.028 + (0.029 - 0.028) * chertMix) * rockShade;
    const stoneB = (0.024 + (0.020 - 0.024) * chertMix) * rockShade;
    r0 += (stoneR - r0) * rock;
    g0 += (stoneG - g0) * rock;
    b0 += (stoneB - b0) * rock;
  }

  // pale warm Marin sandstone dirt trail
  if (trail > 0.01) {
    const dirtShade = 0.85 + 0.30 * vnoise(x / 3.5, y / 3.5);
    r0 += (0.056 * dirtShade - r0) * trail;
    g0 += (0.044 * dirtShade - g0) * trail;
    b0 += (0.029 * dirtShade - b0) * trail;
  }

  // dark wet coastal rock at the water's edge (no pale shoreline rim)
  if (wet > 0.01) {
    r0 += (0.013 - r0) * wet;
    g0 += (0.013 - g0) * wet;
    b0 += (0.014 - b0) * wet;
  }

  // seasonal grass share: open grass patches turn golden in summer/autumn;
  // scrub clumps, rock outcrops, wet bluffs and dirt trails hold their own hues
  const grass = (1 - rock) * (1 - wet) * (1 - trail * 0.9) * Math.max(0, 1 - scrub * 1.12);

  // canopy elevation (stored in uPA1.a) for cavity AO and directional clump shadows:
  // crevices/shrub bases ~0.06..0.22, flat grass/trail ~0.34..0.44, raised scrub crowns ~0.68..0.98
  const bushCanopy = (0.08 + 0.90 * cl.h) * (0.36 + 0.64 * smooth(0.0, 0.72, bushFrac));
  const openCanopy = 0.36 + 0.08 * (gTex - 0.72);
  let canopy = openCanopy + (bushCanopy - openCanopy) * scrub;
  canopy += (0.42 - canopy) * rock;
  canopy += (0.34 - canopy) * trail;
  canopy += (0.28 - canopy) * wet;

  // 3D normal: DEM slope + erosion gullies + natural coastal chaparral texture
  const bushTilt = scrub * (1 - rock) * (1 - trail) * (1 - wet) * 0.36;
  const frontTilt = scrub * (1 - rock) * (1 - wet) * (1 - bushFrac) * 0.34;
  const gullyTilt = (r < 140 ? 3.2 : 11.0) * (1 - wet * 0.6);
  let rx = 0, ry = 0;
  if (rock > 0.05) {
    const rockTilt = rock * 0.38;
    const rn0 = vnoise(x / 5.5, y / 5.5);
    rx = (vnoise(x / 5.5 + 0.4, y / 5.5) - rn0) * rockTilt * 2.5;
    ry = (vnoise(x / 5.5, y / 5.5 + 0.4) - rn0) * rockTilt * 2.5;
  }
  const nx = nDem[0] + cl.gx * bushTilt - sx * frontTilt - gxGully * gullyTilt + rx;
  const ny = nDem[1] + cl.gy * bushTilt - sy * frontTilt - gyGully * gullyTilt + ry;
  const nzOut = Math.max(0.16, nDem[2] - 0.22 * frontTilt - 0.10 * bushTilt * (1 - cl.h));
  const nl = Math.hypot(nx, ny, nzOut);

  _hlOut.alb[0] = Math.max(0.002, r0);
  _hlOut.alb[1] = Math.max(0.002, g0);
  _hlOut.alb[2] = Math.max(0.002, b0);
  _hlOut.grass = grass;
  _hlOut.canopy = Math.max(0.04, Math.min(1, canopy));
  _hlOut.nrm = [nx / nl, ny / nl, nzOut / nl];
  return _hlOut;
}

// ---- the panorama: every column marched out over the land ------------------
/** horizon-packing exponent for panorama A: concentrates vertical resolution
 * around the horizon (-4..+2.6 deg) where San Francisco, Alcatraz, the Bay
 * Bridge and the East Bay hills sit */
export const PANO_WARP = 0.52;
/** bearings and elevation angles (rad) the two panoramas cover; B is the
 * half-res view of the mirror camera under the water, for reflections */
export const PANO = {
  w: 1800,
  h: 600,
  bw: 900,
  bh: 300,
  b0: 72 * D2R,
  b1: 160 * D2R,
  a: { v0: -34 * D2R, v1: 2.6 * D2R, cz: CAM_Z },
  b: { v0: -1 * D2R, v1: 31 * D2R, cz: -CAM_Z },
};
const panoAV = (e: number) => {
  const s = Math.max(0, Math.min(1, (PANO.a.v1 - e) / (PANO.a.v1 - PANO.a.v0)));
  return 1 - Math.pow(s, PANO_WARP);
};
const panoAE = (v: number) => PANO.a.v1 - (PANO.a.v1 - PANO.a.v0) * Math.pow(Math.max(0, 1 - v), 1 / PANO_WARP);
export const DIST_MAX = 70000;
const encDist = (r: number) => Math.round((Math.log(Math.max(r, 4) / 4) / Math.log(DIST_MAX / 4)) * 255);
const decDist = (e: number) => 4 * Math.exp((e / 255) * Math.log(DIST_MAX / 4));

export type Light = { pos: [number, number, number]; rgb: [number, number, number]; cd: number; kind: number; p1: number; p2: number };
export const KIND = { city: 0, lamp: 1, beacon: 2, sky: 3, car: 4, steady: 5, flash: 6, twinkle: 7, streak: 8, moving: 9, glint: 10 } as const;

export type Panorama = {
  /** per panorama: albedo (sqrt) + coverage; carpet (sqrt), distance (log), grass, warmth; A also the ground's normal */
  a0: Uint8Array;
  a1: Uint8Array;
  a2: Uint8Array;
  b0: Uint8Array;
  b1: Uint8Array;
  lights: Light[];
};

/** March every column of both panoramas outward over the land, filling each
 * texel with the first surface its ray meets (a voxel-space raster), then
 * scatter the city's brighter lights over what the camera can see. */
export function panorama(): Panorama {
  const it = panoramaSteps();
  let r = it.next();
  while (!r.done) r = it.next();
  return r.value;
}

/** the same, in steps, so the renderer can spread the work over several tasks */
export function* panoramaSteps(): Generator<void, Panorama, void> {
  const g = grid();
  yield;
  const { w, h, bw, bh } = PANO;
  const a0 = new Uint8Array(w * h * 4), a1 = new Uint8Array(w * h * 4), a2 = new Uint8Array(w * h * 4);
  const b0 = new Uint8Array(bw * bh * 4), b1 = new Uint8Array(bw * bh * 4);
  const rand = rng(2024);
  const cams = [
    { ...PANO.a, w, h, warped: true, t0: a0, t1: a1, t2: a2 as Uint8Array | null, done: new Uint8Array(h), prevVt: -Infinity, maxVt: -Infinity },
    { ...PANO.b, w: bw, h: bh, warped: false, t0: b0, t1: b1, t2: null as Uint8Array | null, done: new Uint8Array(bh), prevVt: -Infinity, maxVt: -Infinity },
  ];
  const rowOf = (cam: (typeof cams)[number], e: number) =>
    (cam.warped ? panoAV(e) : (e - cam.v0) / (cam.v1 - cam.v0)) * cam.h - 0.5;
  const elevOf = (cam: (typeof cams)[number], k: number) => {
    const v = (k + 0.5) / cam.h;
    return cam.warped ? panoAE(v) : cam.v0 + v * (cam.v1 - cam.v0);
  };
  const DIABLO = ll(37.8817, -121.9142);
  const diabloR = Math.hypot(DIABLO[0], DIABLO[1]), diabloB = Math.atan2(DIABLO[0], DIABLO[1]);
  const MISSION = ll(37.5125, -121.8805);
  const missionR = Math.hypot(MISSION[0], MISSION[1]), missionB = Math.atan2(MISSION[0], MISSION[1]);

  // precompute downtown & hillside skyscraper silhouettes in bearing-distance space
  const skyline = TOWERS.map(([la, lo, ht, hw, taper, style]) => {
    const [tx, ty] = ll(la, lo);
    const r = Math.hypot(tx, ty);
    const gz = sampleGrid(g, tx, ty).z;
    const base = Math.max(10, gz * 0.72);
    // hilltop towers (Nob Hill, Russian Hill, Coit) sit on top of their hill elevation
    const top = la > 37.798 || lo < -122.408 ? Math.max(ht, base + ht * 0.55) : ht;
    return { b: Math.atan2(tx, ty), r, hb: hw / r, base, top, taper, style, shade: 0.78 + 0.38 * rand() };
  }).sort((a, b) => a.r - b.r);

  // Bay Bridge towers: 4 slender twin grey steel suspension towers on the West Span + iconic white SAS East Span tower
  const bbTowers = [
    { pt: ll(37.7918, -122.3828), h: 148, hw: 7.5, white: false },
    { pt: ll(37.7964, -122.3782), h: 148, hw: 7.5, white: false },
    { pt: ll(37.8010, -122.3736), h: 148, hw: 7.5, white: false },
    { pt: ll(37.8056, -122.3690), h: 148, hw: 7.5, white: false },
    { pt: ll(37.8168, -122.3465), h: 154, hw: 8.5, white: true }, // white single-tower SAS East Span
  ].map((t) => {
    const r = Math.hypot(t.pt[0], t.pt[1]);
    return { b: Math.atan2(t.pt[0], t.pt[1]), r, hb: t.hw / r, top: t.h, white: t.white };
  });

  // Alcatraz architectural silhouette (rocky terrace, pale concrete Cellhouse, slender white Lighthouse, water tower)
  const alcXY = ll(37.8267, -122.423);
  const alcR = Math.hypot(alcXY[0], alcXY[1]), alcB = Math.atan2(alcXY[0], alcXY[1]);
  const alcParts = [
    { db: -85 / alcR, hb: 95 / alcR, z0: 14, z1: 35, alb: [0.165, 0.162, 0.155] as V3 }, // main Cellhouse block
    { db: 35 / alcR, hb: 48 / alcR, z0: 12, z1: 28, alb: [0.145, 0.140, 0.132] as V3 },  // barracks / hospital wing
    { db: -12 / alcR, hb: 6.5 / alcR, z0: 30, z1: 58, alb: [0.26, 0.258, 0.252] as V3 }, // white Lighthouse
    { db: -135 / alcR, hb: 12 / alcR, z0: 20, z1: 43, alb: [0.18, 0.182, 0.185] as V3 }, // water tower
  ];

  // Sutro Tower atop Mount Sutro (slender red-and-white tripod broadcast tower)
  const sutroXY = ll(37.7552, -122.4528);
  const sutroR = Math.hypot(sutroXY[0], sutroXY[1]), sutroB = Math.atan2(sutroXY[0], sutroXY[1]);
  const sutroBase = 258, sutroTop = 555;

  // Fort Point weathered brick fort tucked right beneath the south steel arch
  const fpXY = ll(37.8106, -122.4770);
  const fpR = Math.hypot(fpXY[0], fpXY[1]), fpB = Math.atan2(fpXY[0], fpXY[1]);
  const fpHb = 42 / fpR;

  const q = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  const paintSpan = (
    cam: (typeof cams)[number],
    col: number,
    rDist: number,
    z0: number,
    z1: number,
    alb: V3,
    carpetVal: number,
    warmVal: number,
    nrmBytes: [number, number, number],
    allowOver = true,
  ) => {
    const dr = drop(rDist);
    const vs = (z0 - dr - cam.cz) / rDist;
    const vt = (z1 - dr - cam.cz) / rDist;
    const k0 = Math.max(0, Math.ceil(rowOf(cam, Math.atan(vs))));
    const k1 = Math.min(cam.h - 1, Math.floor(rowOf(cam, Math.atan(vt))));
    const dEnc = encDist(rDist);
    const sr = q(Math.sqrt(alb[0])), sg = q(Math.sqrt(alb[1])), sb = q(Math.sqrt(alb[2]));
    const sc = q(Math.sqrt(Math.min(1, carpetVal)));
    for (let k = k0; k <= k1; k++) {
      const i = (k * cam.w + col) * 4;
      if (cam.done[k]) {
        if (!allowOver || decDist(cam.t1[i + 1]) < rDist * 0.96) continue;
      }
      cam.done[k] = 1;
      cam.t0[i] = sr;
      cam.t0[i + 1] = sg;
      cam.t0[i + 2] = sb;
      cam.t0[i + 3] = 255;
      cam.t1[i] = sc;
      cam.t1[i + 1] = dEnc;
      cam.t1[i + 2] = 0;
      cam.t1[i + 3] = warmVal;
      if (cam.t2) {
        cam.t2[i] = nrmBytes[0];
        cam.t2[i + 1] = nrmBytes[1];
        cam.t2[i + 2] = nrmBytes[2];
        cam.t2[i + 3] = 255;
      }
    }
  };

  for (let c = 0; c < w; c++) {
    if ((c & 15) === 15) yield;
    const doB = (c & 1) === 0;
    const colB = c >> 1;
    const b = PANO.b0 + ((c + 0.5) / w) * (PANO.b1 - PANO.b0);
    const sx = Math.sin(b), sy = Math.cos(b);
    cams[0].done.fill(0);
    cams[0].prevVt = -Infinity;
    cams[0].maxVt = -Infinity;
    if (doB) {
      cams[1].done.fill(0);
      cams[1].prevVt = -Infinity;
      cams[1].maxVt = -Infinity;
    }
    const activeCams = doB ? cams : [cams[0]];
    let r = 4;
    let prevR = 4, prevZ = 0;
    while (r < 42000) {
      const step = r < 65 ? 0.45 : r < 340 ? Math.max(2.5, r * 0.012) : r < 600 ? 2.0 : r < 2200 ? Math.max(4.5, r * 0.008) : Math.max(7.5, r * 0.010);
      const x = r * sx, y = r * sy;
      const zDem = heightXY(g, x, y);
      if (zDem > 0.6) {
        const s = sampleGrid(g, x, y);
        const mapped = s.k >= 0 && g.mat[s.k] > 0 && (r >= R_DEM - 200 || y < SF_Y);
        let nrmBase: V3 | null = null;
        const normal = () => {
          if (nrmBase) return nrmBase;
          const e = Math.max(2.5, r * 0.006);
          const dx = (heightXY(g, x + e, y) - heightXY(g, x - e, y)) / (2 * e);
          const dy = (heightXY(g, x, y + e) - heightXY(g, x, y - e)) / (2 * e);
          const l = Math.hypot(dx, dy, 1);
          return (nrmBase = [-dx / l, -dy / l, 1 / l]);
        };
        const dr = drop(r);
        let zCamA = zDem;
        let profA: ReturnType<typeof canopyProfile> | undefined;
        if (!mapped && r < 1850 && zDem > 4) {
          const boundVt = (zDem + 4.5 - dr - cams[0].cz) / r;
          if (boundVt > cams[0].maxVt) {
            profA = canopyProfile(x, y, zDem, r, normal()[1]);
            zCamA = zDem + profA.zBush;
          }
        }
        for (const cam of activeCams) {
          const col = cam.warped ? c : colB;
          const zTop = cam.t2 ? zCamA : zDem;
          const vs = (-dr - cam.cz) / r, vt = (zTop - dr - cam.cz) / r;
          const prevVt = cam.prevVt;
          cam.prevVt = vt;
          if (cam.t2 && vt <= cam.maxVt) continue;
          const k0 = Math.max(0, Math.ceil(rowOf(cam, Math.atan(vs))));
          const k1 = Math.min(cam.h - 1, Math.floor(rowOf(cam, Math.atan(vt))));
          if (cam.t2) cam.maxVt = vt;
          for (let k = k0; k <= k1; k++) {
            if (cam.done[k]) continue;
            cam.done[k] = 1;
            const i = (k * cam.w + col) * 4;
            let alb: V3, grass: number, lit = 0, warm = 90;
            let rk = r;
            let nWrite: V3 | null = null;
            if (mapped) {
              const m = g.mat[s.k];
              if (m === MAT.city || m === MAT.downtown) {
                // atmospheric coastal stucco & street block tone; East Bay flats toned softly beneath hills
                const ebScale = r > 14000 ? 0.68 : 1.0;
                const blk = (0.72 + 0.54 * vnoise(x / 100, y / 100) * (0.76 + 0.48 * rand())) * ebScale;
                const tint = (vnoise(x / 220 + 4.1, y / 220 - 1.9) - 0.5) * 0.10;
                // gentle seawall rim along low SF shoreline without harsh dark step teeth
                const shore = r < 11000 && zDem < 14.5 ? 0.84 : 1.0;
                alb = [ALBEDO[m][0] * blk * (1 + tint) * shore, ALBEDO[m][1] * blk * shore, ALBEDO[m][2] * blk * (1 - tint * 0.8) * shore];
              } else if (m === MAT.forest) {
                // lumpy Monterey cypress / eucalyptus canopy shade (Presidio, GG Park, Angel Island)
                const cpy = 0.50 + 0.96 * vnoise(x / 75 + 2.1, y / 75 - 3.7) * (0.72 + 0.56 * rand());
                alb = [ALBEDO[m][0] * cpy, ALBEDO[m][1] * cpy, ALBEDO[m][2] * cpy];
              } else {
                const jit = 0.78 + 0.44 * vnoise(x / 180, y / 180) * (0.85 + 0.3 * rand());
                alb = [ALBEDO[m][0] * jit, ALBEDO[m][1] * jit, ALBEDO[m][2] * jit];
              }
              grass = m === MAT.grass || m === MAT.marin ? 1 : 0;
              lit = g.lit[s.k];
              if (m === MAT.port || (r > 15000 && rand() < 0.5)) warm = 200;
            } else {
              let xk = x, yk = y, zk = zTop, zDemK = zDem;
              let useProf = cam.t2 ? profA : undefined;
              if (k1 > k0) {
                const ek = elevOf(cam, k);
                const tk = Math.tan(ek);
                const zRay = Math.max(0.4, Math.min(zTop, cam.cz + r * tk + dr));
                if (cam.t2 && profA && profA.zBush > 0.15 && zRay >= zDem) {
                  zk = zRay;
                } else if (prevZ > 0.6 && prevVt > -1e8 && vt > prevVt + 1e-6 && tk > prevVt && tk < vt) {
                  const frac = (tk - prevVt) / (vt - prevVt);
                  rk = prevR + (r - prevR) * frac;
                  xk = rk * sx;
                  yk = rk * sy;
                  zDemK = prevZ + (zDem - prevZ) * frac;
                  zk = zDemK;
                  useProf = undefined;
                } else {
                  zk = zRay;
                  zDemK = Math.min(zDem, zRay);
                }
              }
              const hl = headland(xk, yk, zk, zDemK, rk, sx, sy, normal(), !!cam.t2, useProf);
              alb = hl.alb;
              grass = hl.grass;
              warm = q(hl.canopy);
              nWrite = hl.nrm;
            }
            cam.t0[i] = q(Math.sqrt(alb[0]));
            cam.t0[i + 1] = q(Math.sqrt(alb[1]));
            cam.t0[i + 2] = q(Math.sqrt(alb[2]));
            cam.t0[i + 3] = 255;
            const carpet = lit * (0.5 + 0.5 * rand()) * 0.85;
            cam.t1[i] = q(Math.sqrt(Math.min(1, carpet)));
            cam.t1[i + 1] = encDist(rk);
            cam.t1[i + 2] = q(grass);
            cam.t1[i + 3] = warm;
            if (cam.t2) {
              const n = nWrite ?? normal();
              cam.t2[i] = q(n[0] * 0.5 + 0.5);
              cam.t2[i + 1] = q(n[1] * 0.5 + 0.5);
              cam.t2[i + 2] = q(n[2]);
              cam.t2[i + 3] = 255;
            }
          }
        }
      } else {
        for (const cam of activeCams) cam.prevVt = -Infinity;
      }
      prevR = r;
      prevZ = zDem;
      r += step;
    }

    // Fort Point brick fort right beneath the south steel arch
    if (Math.abs(b - fpB) < fpHb) {
      const fSide = b < fpB ? 1.06 : 0.78;
      for (const cam of activeCams) {
        paintSpan(cam, cam.warped ? c : colB, fpR, 1, 22, [0.095 * fSide, 0.044 * fSide, 0.032 * fSide], 0.02, 110, [42, 138, 52], true);
      }
    }

    // Alcatraz Cellhouse, Lighthouse & water tower
    if (Math.abs(b - alcB) < 220 / alcR) {
      for (const pt of alcParts) {
        if (Math.abs(b - (alcB + pt.db)) <= pt.hb) {
          const sSh = b < alcB + pt.db ? 1.08 : 0.82;
          for (const cam of activeCams) {
            paintSpan(cam, cam.warped ? c : colB, alcR, pt.z0, pt.z1, [pt.alb[0] * sSh, pt.alb[1] * sSh, pt.alb[2] * sSh], 0.12, 90, [48, 135, 62], true);
          }
        }
      }
    }

    // Bay Bridge towers (West Span twin steel + iconic white SAS East Span tower)
    for (const bt of bbTowers) {
      const db = Math.abs(b - bt.b);
      if (db <= bt.hb) {
        const fw = db / bt.hb;
        const topZ = bt.white ? bt.top * (1 - 0.35 * fw) : bt.top;
        const alb: V3 = bt.white ? [0.34, 0.345, 0.355] : [0.145, 0.152, 0.165];
        for (const cam of activeCams) {
          paintSpan(cam, cam.warped ? c : colB, bt.r, 8, topZ, alb, bt.white ? 0.65 : 0.28, 70, [40, 140, 55], true);
        }
      }
    }

    // crisp SF & Oakland skyscrapers and hilltop mid-rises
    for (const tw of skyline) {
      const db = Math.abs(b - tw.b);
      if (db > tw.hb) continue;
      const fracW = db / tw.hb;
      const maxFracH = tw.taper > 0.5
        ? Math.max(0, 1 - fracW * 0.96)
        : tw.taper > 0.1
          ? 0.88 + 0.12 * Math.sqrt(Math.max(0, 1 - fracW * fracW))
          : 1;
      const topZ = tw.base + (tw.top - tw.base) * maxFracH;
      if (topZ <= tw.base + 5) continue;
      const distEnc = encDist(tw.r);
      // crisp sunlit west vs cooler shaded side face across each tower
      const sideShade = b < tw.b ? 1.12 : 0.72;
      const baseAlb: V3 =
        tw.style === 0 ? [0.265, 0.262, 0.256]      // bright white / limestone (Transamerica, Coit, Nob Hill)
        : tw.style === 1 ? [0.148, 0.162, 0.184]    // silver-blue glass (Salesforce, 181 Fremont, Millennium)
        : tw.style === 3 ? [0.068, 0.060, 0.056]    // dark warm granite (555 California)
        : [0.195, 0.190, 0.182];                    // pale concrete / cream stucco
      const nrm: [number, number, number] = b < tw.b ? [24, 152, 42] : [132, 224, 48];
      for (const cam of activeCams) {
        const col = cam.warped ? c : colB;
        const vs = (tw.base - drop(tw.r) - cam.cz) / tw.r;
        const vt = (topZ - drop(tw.r) - cam.cz) / tw.r;
        const k0 = Math.max(0, Math.ceil(rowOf(cam, Math.atan(vs))));
        const k1 = Math.min(cam.h - 1, Math.floor(rowOf(cam, Math.atan(vt))));
        for (let k = k0; k <= k1; k++) {
          const i = (k * cam.w + col) * 4;
          if (cam.done[k] && decDist(cam.t1[i + 1]) < tw.r * 0.96) continue;
          // subtle horizontal floor-band rhythm on taller glass/concrete towers
          const band = 0.86 + 0.14 * Math.sin(k * 2.1 + tw.b * 40);
          const m = tw.shade * sideShade * band;
          cam.done[k] = 1;
          cam.t0[i] = q(Math.sqrt(baseAlb[0] * m));
          cam.t0[i + 1] = q(Math.sqrt(baseAlb[1] * m));
          cam.t0[i + 2] = q(Math.sqrt(baseAlb[2] * m));
          cam.t0[i + 3] = 255;
          cam.t1[i] = q(Math.sqrt(0.45 + 0.50 * rand()));
          cam.t1[i + 1] = distEnc;
          cam.t1[i + 2] = 0;
          cam.t1[i + 3] = 68;
          if (cam.t2) {
            cam.t2[i] = nrm[0];
            cam.t2[i + 1] = nrm[1];
            cam.t2[i + 2] = nrm[2];
            cam.t2[i + 3] = 255;
          }
        }
      }
    }

    // Sutro Tower (iconic slender red-and-white broadcast tripod on Mount Sutro)
    const dbSutro = Math.abs(b - sutroB);
    if (dbSutro < 28 / sutroR) {
      const fS = dbSutro / (28 / sutroR);
      // narrow legs near bottom, waist in middle, 3 prongs at top
      const hitTower = fS < 0.28 || (fS > 0.58 && fS < 0.88);
      if (hitTower) {
        const z1 = fS < 0.28 ? sutroTop : sutroTop - 22;
        for (const cam of activeCams) {
          paintSpan(cam, cam.warped ? c : colB, sutroR, sutroBase, z1, [0.22, 0.14, 0.12], 0.04, 80, [48, 138, 60], true);
        }
      }
    }

    // Multi-layered distant mountain backdrop: Sunol / Las Trampas / Mission Peak ridge (~46 km)
    // and twin-peaked Mount Diablo (~52 km), with organic multi-octave fractal ridgelines
    const bDeg = b / D2R;
    const fNoise =
      0.55 * (vnoise(bDeg * 0.22 + 3.1, 1.4) - 0.5)
      + 0.30 * (vnoise(bDeg * 0.65 - 2.3, 4.7) - 0.5)
      + 0.15 * (vnoise(bDeg * 1.9 + 5.2, 8.1) - 0.5);
    // second range receding behind the Oakland hills and south toward Mission Peak (bearing 115..145)
    const dbM = b - missionB;
    const hMission = 210 + 560 * Math.exp(-((dbM / (6.5 * D2R)) ** 2)) + 290 * Math.exp(-(((b - 118 * D2R) / (11 * D2R)) ** 2)) + 165 * fNoise;
    const rMission = missionR * (0.86 + 0.14 * smooth(112, 138, bDeg));
    for (const cam of activeCams) {
      const col = cam.warped ? c : colB;
      const vt = (hMission - drop(rMission) - cam.cz) / rMission;
      const vs = Math.max(Math.atan((-drop(rMission) - cam.cz) / rMission), cam.cz > 0 ? -DIP : -1);
      const k0 = Math.max(0, Math.ceil(rowOf(cam, vs)));
      const k1 = Math.min(cam.h - 1, Math.floor(rowOf(cam, Math.atan(vt))));
      const dEnc = encDist(rMission);
      for (let k = k0; k <= k1; k++) {
        if (cam.done[k]) continue;
        cam.done[k] = 1;
        const i = (k * cam.w + col) * 4;
        cam.t0.set([48, 56, 46, 255], i);
        cam.t1.set([0, dEnc, 210, 0], i);
        cam.t2?.set([116, 134, 224, 255], i);
      }
    }

    // Mount Diablo (1173 m, 52 km off, twin-peaked organic silhouette over the Berkeley/Oakland hills)
    const dbD = b - diabloB;
    const dNoise = 0.65 * (vnoise(bDeg * 0.45 + 7.2, 2.3) - 0.5) + 0.35 * (vnoise(bDeg * 1.4 - 1.1, 6.4) - 0.5);
    const hD = 190
      + 985 * Math.exp(-((dbD / (2.3 * D2R)) ** 2))
      + 420 * Math.exp(-(((dbD + 1.8 * D2R) / (1.4 * D2R)) ** 2))
      + 310 * Math.exp(-(((dbD + 4.8 * D2R) / (3.1 * D2R)) ** 2))
      + 135 * dNoise;
    for (const cam of activeCams) {
      const col = cam.warped ? c : colB;
      const vt = (hD - drop(diabloR) - cam.cz) / diabloR;
      const vs = Math.max(Math.atan((-drop(diabloR) - cam.cz) / diabloR), cam.cz > 0 ? -DIP : -1);
      const k0 = Math.max(0, Math.ceil(rowOf(cam, vs)));
      const k1 = Math.min(cam.h - 1, Math.floor(rowOf(cam, Math.atan(vt))));
      const dEnc = encDist(diabloR);
      for (let k = k0; k <= k1; k++) {
        if (cam.done[k]) continue;
        const i = (k * cam.w + col) * 4;
        cam.t0.set([52, 60, 50, 255], i);
        cam.t1.set([0, dEnc, 235, 0], i);
        cam.t2?.set([122, 132, 228, 255], i);
      }
    }
  }

  // The city's lights. Most of a district's light is the carpet above (too
  // many, too small, too far to tell apart); each instance here stands for
  // one of the few that stand out: at most one per cell, fewer and brighter
  // far off (where a cell is a speck on screen). Busiest along the shore.
  const lights: Light[] = [];
  const water = (i: number, j: number) => i < 0 || j < 0 || i >= g.nx || j >= g.ny || !g.mat[j * g.nx + i];
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const visible = (x: number, y: number, zl: number, r: number, b: number) => {
    // can the camera see it? the panorama knows what is nearest along that line
    const v = Math.atan((zl - drop(r) - CAM_Z) / r);
    const row = Math.floor(panoAV(v) * PANO.h);
    const col = Math.floor(((b - PANO.b0) / (PANO.b1 - PANO.b0)) * PANO.w);
    if (row >= 0 && row < PANO.h && col >= 0 && col < PANO.w) {
      const t = (row * PANO.w + col) * 4;
      if (a0[t + 3] && decDist(a1[t + 1]) < r * 0.93) return false;
    }
    return true;
  };
  const glintCells: [number, number, number][] = [];
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    if (i === 0 && (j & 15) === 15) yield;
    const k = j * g.nx + i;
    let L = g.lit[k];
    if (L <= 0) continue;
    const cx = g.x0 + (i + 0.5) * g.cell, cy = g.y0 + (j + 0.5) * g.cell;
    const r0 = Math.hypot(cx, cy), b0 = Math.atan2(cx, cy);
    if (b0 < PANO.b0 || b0 > PANO.b1 || r0 < 2500) continue;
    if (g.z[k] > 40 && r0 > 4000) glintCells.push([cx, cy, k]);
    // the waterfront: piers, promenades, the Embarcadero
    if (water(i - 1, j) || water(i + 1, j) || water(i, j - 1) || water(i, j + 1)) L *= 2.1;
    const lambda = Math.min(1, L * 1.35 * Math.pow(7000 / r0, 1.0)) * (r0 > 14000 ? 0.55 : 1);
    if (rand() >= lambda) continue;
    const x = g.x0 + (i + rand()) * g.cell, y = g.y0 + (j + rand()) * g.cell;
    const r = Math.hypot(x, y), b = Math.atan2(x, y);
    const base = r < R_DEM ? Math.max(heightXY(g, x, y), 1) : g.z[k];
    const zl = base + 3 + rand() * (g.mat[k] === MAT.downtown ? Math.max(0, g.z[k] - 20) : 12);
    if (!visible(x, y, zl, r, b)) continue;
    // San Francisco's street lights are LED now (3000-4000 K); sodium lingers
    // on the East Bay's freeways and the port; windows are warm
    const pick = rand();
    const sodium = g.mat[k] === MAT.port ? 0.55 : r > 15000 ? 0.32 : 0.1;
    const accent = pick >= 0.978;
    const rgb: [number, number, number] =
      pick < sodium ? [1, 0.58, 0.26]
      : pick < sodium + 0.32 ? [1, 0.91, 0.76]
      : pick < 0.85 ? [1, 0.74, 0.45]
      : pick < 0.978 ? [0.94, 0.96, 1]
      : pick < 0.992 ? [1, 0.36, 0.22] : [0.68, 0.88, 0.78];
    // brightness: lognormal with a long tail, so lush warm peach/amber/ivory bokeh
    // discs bloom organically above the city glow at blue hour and night
    const nearCap = r < 5500 ? 15 : 88;
    const tail = Math.min(accent ? 16 : nearCap, Math.exp(2.60 * gauss() - 3.22));
    lights.push({ pos: [x, y, zl], rgb, cd: (L * 590 / Math.max(lambda, 0.05)) * tail, kind: KIND.city, p1: rand() * 0.50, p2: 0 });
  }

  // Golden windows: an hour before sunset, west-facing windows up the East
  // Bay's and the city's hills throw the low sun back toward Marin, each a
  // reflected sun (a square metre of glass reflecting 8% of the sun's
  // radiance, 1e4-6e4 cd from here), lit for the minute or two its pane's
  // angle bisects the sun and the camera, then gone as the sun moves on
  for (let n = 0; n < 90 && glintCells.length; n++) {
    const [cx, cy, k] = glintCells[Math.floor(rand() * glintCells.length)];
    const x = cx + (rand() - 0.5) * g.cell, y = cy + (rand() - 0.5) * g.cell;
    const r = Math.hypot(x, y), b = Math.atan2(x, y);
    const zl = g.z[k] + 4 + 6 * rand();
    if (!visible(x, y, zl, r, b)) continue;
    lights.push({ pos: [x, y, zl], rgb: [1, 1, 1], cd: 1e4 * Math.exp(1.8 * rand()), kind: KIND.glint, p1: rand(), p2: 60 + 120 * rand() });
  }

  // ships at anchor off the city and Oakland (anchorages 7 and 8): deck and anchor lights
  for (const [la, lo] of [[37.783, -122.362], [37.774, -122.357], [37.791, -122.351], [37.806, -122.338], [37.766, -122.349]]) {
    const [x, y] = ll(la, lo);
    const n = 2 + Math.floor(rand() * 3);
    for (let q = 0; q < n; q++) {
      const rgb: [number, number, number] = q === 0 ? [1, 0.95, 0.88] : [1, 0.8, 0.58];
      lights.push({ pos: [x + (q - 1) * 70, y + (q - 1) * 25, 12 + 20 * rand()], rgb, cd: 500 + 900 * rand(), kind: KIND.city, p1: 0.05 + 0.2 * rand(), p2: 0 });
    }
  }
  // lit buoys along the deep-water channel and Angel Island's point: green or
  // red, one short flash every few seconds
  for (const [la, lo, g, per] of [[37.8137, -122.452, 0, 4], [37.8215, -122.437, 1, 4], [37.8155, -122.405, 1, 6], [37.8534, -122.4192, 1, 5]]) {
    const [x, y] = ll(la, lo);
    lights.push({ pos: [x, y, 4], rgb: g ? [0.2, 1, 0.5] : [1, 0.1, 0.05], cd: 900, kind: KIND.flash, p1: rand(), p2: per });
  }

  // the Bay Bridge: the west span's roadway and The Bay Lights on its cables, the east span's road
  const bbW0 = ll(37.8095, -122.3655), bbW1 = ll(37.7865, -122.389), bbE1 = ll(37.825, -122.31);
  for (let t = 0; t <= 1; t += 1 / 46) {
    const p: [number, number] = [bbW0[0] + (bbW1[0] - bbW0[0]) * t, bbW0[1] + (bbW1[1] - bbW0[1]) * t];
    lights.push({ pos: [p[0], p[1], 62], rgb: [0.95, 0.95, 1], cd: 2200, kind: KIND.city, p1: 0.2, p2: 0 });
    // the cables' LEDs: a shimmer of white between the deck and the cable
    const cz = 70 + 70 * Math.abs(Math.sin(t * Math.PI * 4));
    lights.push({ pos: [p[0], p[1], cz], rgb: [0.9, 0.93, 1], cd: 900, kind: KIND.twinkle, p1: rand(), p2: 0 });
  }
  for (let t = 0; t <= 1; t += 1 / 30) {
    const p: [number, number] = [bbW0[0] + (bbE1[0] - bbW0[0]) * t, bbW0[1] + (bbE1[1] - bbW0[1]) * t];
    lights.push({ pos: [p[0], p[1], 40 + 20 * Math.sin(t * Math.PI)], rgb: [0.95, 0.93, 0.9], cd: 2600, kind: KIND.city, p1: 0.25, p2: 0 });
  }
  // Alcatraz: its light flashes white every 5 seconds
  const alc = ll(37.8262, -122.4222);
  lights.push({ pos: [alc[0], alc[1], 65], rgb: [1, 0.97, 0.9], cd: 60000, kind: KIND.flash, p1: 0.31, p2: 5 });
  // Salesforce Tower's crown & Bay Bridge SAS East Span illuminated white tower
  // (nestled naturally into the glowing skyline crown, never floating as a lone outlier)
  const sft = ll(37.7898, -122.3969);
  lights.push({ pos: [sft[0], sft[1], 255], rgb: [1, 0.92, 0.80], cd: 10500, kind: KIND.city, p1: 0.10, p2: 0 });
  const sas = ll(37.8168, -122.3465);
  lights.push({ pos: [sas[0], sas[1], 145], rgb: [0.96, 0.97, 1], cd: 13500, kind: KIND.city, p1: 0.14, p2: 0 });
  // Sutro Tower's three red aviation beacons
  for (const off of [-22, 0, 22]) {
    lights.push({ pos: [sutroXY[0] + off, sutroXY[1] + off * 0.4, sutroTop], rgb: [1, 0.08, 0.04], cd: 16000, kind: KIND.beacon, p1: 0.15, p2: 0 });
  }
  return { a0, a1, a2, b0, b1, lights };
}

// ---- the bridge's own lights ------------------------------------------------
export function bridgeLights(): Light[] {
  const out: Light[] = [];
  const rand = rng(2737);
  // roadway lights: luminaires along both kerbs, ~100 ft apart. Organic clustered
  // visibility (cutoff hoods, cable posts, perspective overlap) creates a lyrical
  // constellation of soft overlapping ivory/warm-peach bokeh pearls along the deck
  // at dusk and night rather than an evenly spaced mechanical row of beads
  for (let s = BR.south + 20; s < BR.north - 30; s += 34) {
    for (const n of [-10.6, 10.6]) {
      const [x, y] = bridgeXY(s + (n > 0 ? 17 : 0), n);
      const r1 = rand(), r2 = rand();
      // organic wave-modulated clustering so pearls form soft overlapping pairs with natural quiet gaps
      const cluster = 0.5 + 0.5 * Math.sin(s * 0.011 + 0.8) * Math.cos(s * 0.0047 - 0.5);
      const pearl = r1 > (0.87 - 0.24 * cluster);
      const vary = pearl ? 1.35 + 1.55 * r2 : 0.14 + 0.34 * r2 * r2;
      const rgb: [number, number, number] =
        pearl && r2 > 0.42 ? [0.98, 0.94, 0.88]
        : pearl ? [1, 0.82, 0.64]
        : [1, 0.72, 0.44];
      out.push({ pos: [x, y, roadway(s) + 9.5], rgb, cd: 130 * vary, kind: KIND.lamp, p1: rand() * 0.22, p2: 0 });
    }
  }
  // the tower tops: 360-degree flashing red beacons (since 1980), in step
  for (const s of [-BR.tower, BR.tower]) {
    const [x, y] = bridgeXY(s, 0);
    out.push({ pos: [x, y, BR.towerTop + 2], rgb: [1, 0.06, 0.03], cd: 2200, kind: KIND.beacon, p1: 0, p2: 0 });
  }
  // red outline lights along both main cables (the Bridge District: "the main
  // cables are also marked with red cable outline lights")
  for (const n of [-BR.half, BR.half]) {
    for (let k = 1; k < 10; k++) {
      const s = -BR.tower + (k * 2 * BR.tower) / 10;
      const [x, y] = bridgeXY(s, n);
      out.push({ pos: [x, y, cableZ(s) + 1], rgb: [1, 0.08, 0.03], cd: 120, kind: KIND.steady, p1: 0, p2: 0 });
    }
    for (const s of [-880, -760, 760, 880]) {
      const [x, y] = bridgeXY(s, n);
      out.push({ pos: [x, y, cableZ(s) + 1], rgb: [1, 0.08, 0.03], cd: 120, kind: KIND.steady, p1: 0, p2: 0 });
    }
  }
  // mid-span, under the deck: the channel's lights, green and white
  {
    const [x, y] = bridgeXY(0, 0);
    out.push({ pos: [x, y, trussBottom(0) - 2], rgb: [0.15, 1, 0.4], cd: 160, kind: KIND.steady, p1: 0, p2: 0 });
    const [x2, y2] = bridgeXY(8, -4);
    out.push({ pos: [x2, y2, trussBottom(0) - 3], rgb: [1, 0.97, 0.92], cd: 120, kind: KIND.steady, p1: 0, p2: 0 });
  }
  // the south pier's fender: red
  for (const n of [-34, 34]) {
    const [x, y] = bridgeXY(-BR.tower, n);
    out.push({ pos: [x, y, 9], rgb: [1, 0.08, 0.04], cd: 90, kind: KIND.steady, p1: 0, p2: 0 });
  }
  return out;
}

/** cars: [s0, lane n, speed m/s, direction], plus a seed deciding whether it is on the road at this hour */
export function cars() {
  const rand = rng(1933);
  const out: { s0: number; n: number; speed: number; dir: number; seed: number }[] = [];
  for (const dir of [-1, 1]) {
    for (let i = 0; i < 70; i++) {
      // traffic keeps right: southbound, toward the city, on the west (camera) side
      const lane = [1.8, 5.2, 8.6][i % 3] * (dir < 0 ? -1 : 1);
      out.push({ s0: BR.south + rand() * (BR.north - BR.south), n: lane, speed: 17 + rand() * 8, dir, seed: rand() });
    }
  }
  return out;
}

/** share of the car slots on the road: the bridge's hourly traffic, weekday and weekend */
export function traffic(localHour: number, weekend: boolean) {
  const wk = [0.1, 0.06, 0.05, 0.05, 0.08, 0.2, 0.45, 0.8, 0.9, 0.75, 0.65, 0.65, 0.65, 0.65, 0.7, 0.8, 0.9, 0.95, 0.85, 0.6, 0.45, 0.35, 0.25, 0.15];
  const we = [0.15, 0.1, 0.07, 0.05, 0.05, 0.08, 0.15, 0.25, 0.4, 0.55, 0.7, 0.8, 0.85, 0.85, 0.85, 0.85, 0.8, 0.75, 0.65, 0.5, 0.4, 0.35, 0.28, 0.2];
  const t = weekend ? we : wk;
  const h0 = Math.floor(localHour) % 24, h1 = (h0 + 1) % 24, f = localHour - Math.floor(localHour);
  return t[h0] * (1 - f) + t[h1] * f;
}

/** the camera in bridge coordinates: s along (north +), n across (east +) */
export const CAM_S = -CENTER[0] * AXIS[0] - CENTER[1] * AXIS[1];
export const CAM_N = -CENTER[0] * ACROSS[0] - CENTER[1] * ACROSS[1];
