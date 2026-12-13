// Single-scattering sky (Nishita 1993; coefficients after Bruneton 2017),
// the same model as the GPU sky table in shaders.ts, run on the CPU for the
// handful of numbers the scene needs every so often: the colour of direct
// sun and moon light at the bridge, the sky's ambient light, the exposure a
// phone would pick, and the colours of the CSS fallback.
//
// Units: radiance relative to the Sun's irradiance at the top of the
// atmosphere (Sun = 1 per channel), per steradian. Channels are 680, 550 and
// 440 nm, close enough to sRGB's red, green and blue primaries.

import type { Vec3 } from "./astro";

export const ATMOS = {
  earth: 6360e3,
  top: 6460e3, // 100 km: deep twilight is lit from up there
  rayleigh: [5.802e-6, 13.558e-6, 33.1e-6] as Vec3,
  rayleighH: 8000,
  // coastal haze: clear Pacific marine air over the Golden Gate, letting high
  // sky hold clean cerulean while low coastal mist softens the bay horizon
  mie: 1.55e-5,
  mieExt: 1.55e-5 / 0.9,
  mieH: 1200,
  mieG: 0.76,
  // ozone: absorbs orange-red, keeps twilight's zenith blue
  ozone: [0.65e-6, 1.881e-6, 0.085e-6] as Vec3,
  ozoneC: 25e3,
  ozoneW: 15e3,
};

/** the Moon's irradiance relative to the Sun's: full Moon is about 2.2e-6 */
export function moonIrradiance(illum: number, phaseAngleDeg: number) {
  // magnitude law (Allen): m = -12.73 + 0.026|i| + 4e-9 i^4, Sun -26.74
  const i = Math.abs(phaseAngleDeg);
  const m = -12.73 + 0.026 * i + 4e-9 * i ** 4;
  return illum > 0.001 ? 10 ** (-0.4 * (m + 26.74)) : 0;
}

function densities(h: number): Vec3 {
  return [
    Math.exp(-h / ATMOS.rayleighH),
    Math.exp(-h / ATMOS.mieH),
    Math.max(0, 1 - Math.abs(h - ATMOS.ozoneC) / ATMOS.ozoneW),
  ];
}

function extinction(d: Vec3, out: number[]) {
  for (let c = 0; c < 3; c++) out[c] = ATMOS.rayleigh[c] * d[0] + ATMOS.mieExt * d[1] + ATMOS.ozone[c] * d[2];
}

/** distance along a ray from radius-vector p (m, Earth-centred) in direction d to the sphere of radius R; -1 if none */
function sphere(p: Vec3, d: Vec3, R: number) {
  const b = p[0] * d[0] + p[1] * d[1] + p[2] * d[2];
  const c = p[0] * p[0] + p[1] * p[1] + p[2] * p[2] - R * R;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const s = Math.sqrt(disc);
  if (-b - s > 0) return -b - s;
  if (-b + s > 0) return -b + s;
  return -1;
}

/** transmittance from a point at height h along direction with sine of elevation mu, to space; 0 if the Earth is in the way */
export function transmittance(h: number, dir: Vec3, steps = 12): Vec3 {
  const p: Vec3 = [0, 0, ATMOS.earth + h];
  const hitEarth = sphere(p, dir, ATMOS.earth);
  if (hitEarth > 0) {
    // a ray that grazes below the horizon still passes through air above it;
    // treat the solid Earth as opaque
    return [0, 0, 0];
  }
  const len = sphere(p, dir, ATMOS.top);
  const od = [0, 0, 0];
  const ext = [0, 0, 0];
  let prev = 0;
  for (let i = 0; i < steps; i++) {
    const u = (i + 0.5) / steps;
    const t = len * u * u;
    const dt = len * ((i + 1) / steps) ** 2 - prev;
    prev = len * ((i + 1) / steps) ** 2;
    const q: Vec3 = [p[0] + dir[0] * t, p[1] + dir[1] * t, p[2] + dir[2] * t];
    const hh = Math.hypot(q[0], q[1], q[2]) - ATMOS.earth;
    extinction(densities(hh), ext);
    for (let c = 0; c < 3; c++) od[c] += ext[c] * dt;
  }
  return [Math.exp(-od[0]), Math.exp(-od[1]), Math.exp(-od[2])];
}

/** how fast the multiple-scattering term fades with the local sun cosine */
export const MS_K = 14;

const rayleighPhase = (mu: number) => (3 / (16 * Math.PI)) * (1 + mu * mu);
function miePhase(mu: number) {
  const g = ATMOS.mieG;
  // Cornette-Shanks
  return (3 / (8 * Math.PI)) * ((1 - g * g) * (1 + mu * mu)) / ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5));
}

/** sky radiance from the camera at height h along view direction v, lit by a source in direction s with irradiance e */
export function skyRadiance(h: number, v: Vec3, s: Vec3, e: Vec3, steps = 16, lightSteps = 8, ms: Vec3 = [0, 0, 0]): Vec3 {
  const p: Vec3 = [0, 0, ATMOS.earth + h];
  let len = sphere(p, v, ATMOS.top);
  const ground = sphere(p, v, ATMOS.earth);
  if (ground > 0) len = ground;
  if (len <= 0) return [0, 0, 0];
  const mu = v[0] * s[0] + v[1] * s[1] + v[2] * s[2];
  const pr = rayleighPhase(mu), pm = miePhase(mu);
  const sum = [0, 0, 0];
  const od = [0, 0, 0];
  const ext = [0, 0, 0];
  let prev = 0;
  for (let i = 0; i < steps; i++) {
    const t1 = len * ((i + 1) / steps) ** 2;
    const dt = t1 - prev;
    const t = (prev + t1) / 2;
    prev = t1;
    const q: Vec3 = [p[0] + v[0] * t, p[1] + v[1] * t, p[2] + v[2] * t];
    const r = Math.hypot(q[0], q[1], q[2]);
    const hh = r - ATMOS.earth;
    const d = densities(hh);
    extinction(d, ext);
    const half = [od[0] + ext[0] * dt * 0.5, od[1] + ext[1] * dt * 0.5, od[2] + ext[2] * dt * 0.5];
    for (let c = 0; c < 3; c++) od[c] += ext[c] * dt;
    // multiple scattering, approximated: the air here is lit by the sky's
    // own ambient light, which fades gently along anti-solar rays so the
    // eastern horizon at sunset stays a soft mauve-slate mist, never a black band
    const dMu = (q[0] * s[0] + q[1] * s[1] + q[2] * s[2]) / r - s[2];
    const msW = Math.exp(Math.max(-12, MS_K * Math.min(dMu, 0) * 0.32 + MS_K * Math.max(dMu, 0)));
    const domeFloor = 0.14 * Math.max(0, Math.min(1, (s[2] + 0.14) / 0.16));
    // light from the source down to this point (the source is far away, so its direction is the same everywhere)
    const tl = transmittanceFrom(q, s, lightSteps);
    for (let c = 0; c < 3; c++) {
      const sigS = ATMOS.rayleigh[c] * d[0] + ATMOS.mie * d[1];
      const single = tl ? tl[c] * (ATMOS.rayleigh[c] * d[0] * pr + ATMOS.mie * d[1] * pm) * e[c] : 0;
      sum[c] += Math.exp(-half[c]) * (single + sigS * ms[c] * Math.max(msW, domeFloor) / (4 * Math.PI)) * dt;
    }
  }
  return sum as Vec3;
}

function transmittanceFrom(q: Vec3, s: Vec3, steps: number): Vec3 | null {
  if (sphere(q, s, ATMOS.earth) > 0) return null;
  const len = sphere(q, s, ATMOS.top);
  if (len <= 0) return [1, 1, 1];
  const od = [0, 0, 0];
  const ext = [0, 0, 0];
  let prev = 0;
  for (let i = 0; i < steps; i++) {
    const t1 = len * ((i + 1) / steps) ** 2;
    const dt = t1 - prev;
    const t = (prev + t1) / 2;
    prev = t1;
    const hh = Math.hypot(q[0] + s[0] * t, q[1] + s[1] * t, q[2] + s[2] * t) - ATMOS.earth;
    extinction(densities(hh), ext);
    for (let c = 0; c < 3; c++) od[c] += ext[c] * dt;
  }
  return [Math.exp(-od[0]), Math.exp(-od[1]), Math.exp(-od[2])];
}

// What single scattering misses: in deep twilight the sky is lit mostly by
// light scattered more than once. Measured zenith luminance (cd/m2, after
// Rozenberg's and Patat et al.'s twilight photometry) less what the model
// above gives on its own, by the sun's altitude (deg). Blue: the light has
// crossed the ozone layer's Chappuis band on its long grazing way in.
const TWI_TABLE: [number, number][] = [
  [-1, 0], [-3, 0.6], [-4.5, 2.2], [-6, 1.9], [-7, 0.9], [-8, 0.3], [-9, 0.1], [-10, 0.032], [-11, 0.011], [-12, 0.0045],
  [-14, 0.0012], [-16, 0.0004], [-18, 0.0001], [-19, 0],
];
export const TWI_RGB: Vec3 = [0.76, 0.96, 2.28];
/** the multiple-scattering residual at the zenith (relative radiance) for a sun at altDeg */
export function twilightZenith(altDeg: number) {
  const t = TWI_TABLE;
  if (altDeg >= t[0][0] || altDeg <= t[t.length - 1][0]) return 0;
  let i = 1;
  while (t[i][0] > altDeg) i++;
  const [a0, l0] = t[i - 1], [a1, l1] = t[i];
  const f = (altDeg - a0) / (a1 - a0);
  const cd = l0 > 0 && l1 > 0 ? Math.exp(Math.log(l0) + (Math.log(l1) - Math.log(l0)) * f) : l0 + (l1 - l0) * f;
  return cd * 7.8e-6; // 1 cd/m2 is 1/128000 of the Sun's lux, per sr
}
/** how that residual spreads over the sky: the twilight arch over where the sun went down, a little brighter low all round */
export function twilightShape(v: Vec3, sun: Vec3) {
  const e = Math.asin(Math.max(0, Math.min(1, v[2])));
  const hz = Math.hypot(v[0], v[1]), hs = Math.hypot(sun[0], sun[1]);
  const cg = hz > 1e-6 && hs > 1e-6 ? (v[0] * sun[0] + v[1] * sun[1]) / (hz * hs) : 0;
  return (0.7 + 1.3 * Math.max(0, cg) ** 3 * Math.exp(-e / 0.35) + 0.3 * (1 - e / (Math.PI / 2))) / 0.715;
}

export const luminance = (c: Vec3) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export type SkyState = {
  /** direct sun / moon irradiance at the bridge (relative to the Sun above the air) */
  sunE: Vec3;
  moonE: Vec3;
  /** sky irradiance on an upward surface, and on a vertical one facing the view */
  ambUp: Vec3;
  ambSide: Vec3;
  /** sky radiance at the horizon behind the bridge, used for aerial perspective */
  horizon: Vec3;
  /** what the camera meters on */
  meter: number;
  /** the ambient that feeds the multiple-scattering term (sun-lit and moon-lit parts), for the GPU table */
  msSun: Vec3;
  msMoon: Vec3;
  /** a few sky colours top to bottom for the CSS fallback */
  bands: Vec3[];
};

const dirFrom = (azDeg: number, altDeg: number): Vec3 => {
  const a = (azDeg * Math.PI) / 180, e = (altDeg * Math.PI) / 180;
  return [Math.cos(e) * Math.sin(a), Math.cos(e) * Math.cos(a), Math.sin(e)];
};

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** everything the frame needs from the sky, for a sun and moon direction */
export function skyState(h: number, sun: Vec3, moon: Vec3, moonIrr: number, viewAz: number, nightGlow: Vec3): SkyState {
  const one: Vec3 = [1, 1, 1];
  const mE: Vec3 = [moonIrr, moonIrr * 0.98, moonIrr * 0.93];
  const zero: Vec3 = [0, 0, 0];
  const twi = twilightZenith((Math.asin(sun[2]) * 180) / Math.PI);
  const Lwith = (v: Vec3, ms: Vec3, msMoon: Vec3) => {
    let c = skyRadiance(h, v, sun, one, 12, 6, ms);
    if (moonIrr > 0 && moon[2] > -0.05) c = add(c, skyRadiance(h, v, moon, mE, 12, 6, msMoon));
    if (twi > 0) c = add(c, TWI_RGB, twi * twilightShape(v, sun));
    return add(c, nightGlow);
  };
  // ambient: integrate over the upper hemisphere on a coarse grid; twice,
  // the second time with the first's ambient feeding multiple scattering
  const viewDir = dirFrom(viewAz + 180, 0); // a surface facing back at the camera
  const hemisphere = (L: (v: Vec3) => Vec3) => {
    let up: Vec3 = [0, 0, 0];
    let side: Vec3 = [0, 0, 0];
    const elev = [5, 20, 40, 65];
    const dOm = (2 * Math.PI) / 8;
    for (let i = 0; i < elev.length; i++) {
      const e0 = i === 0 ? 0 : (elev[i - 1] + elev[i]) / 2, e1 = i === elev.length - 1 ? 90 : (elev[i] + elev[i + 1]) / 2;
      const band = Math.sin((e1 * Math.PI) / 180) - Math.sin((e0 * Math.PI) / 180); // solid angle per unit azimuth
      for (let k = 0; k < 8; k++) {
        const v = dirFrom(k * 45 + 22.5, elev[i]);
        const c = L(v);
        const w = band * dOm;
        up = add(up, c, w * v[2]);
        side = add(side, c, w * Math.max(0, v[0] * viewDir[0] + v[1] * viewDir[1] + v[2] * viewDir[2]));
      }
    }
    return { up, side };
  };
  const first = hemisphere((v) => add(skyRadiance(h, v, sun, one, 8, 4), TWI_RGB, twi * twilightShape(v, sun)));
  const firstMoon = moonIrr > 0 && moon[2] > -0.05 ? hemisphere((v) => skyRadiance(h, v, moon, mE, 8, 4)).up : zero;
  const msSun = first.up, msMoon = firstMoon;
  const L = (v: Vec3) => Lwith(v, msSun, msMoon);
  const { up: ambUp, side: ambSide } = hemisphere(L);
  const sunT = sun[2] > -0.1 ? transmittance(h, sun) : ([0, 0, 0] as Vec3);
  const moonT = moon[2] > -0.05 ? transmittance(h, moon) : ([0, 0, 0] as Vec3);
  const horizon = L(dirFrom(viewAz, 1.5));
  const meterDir = L(dirFrom(viewAz, 6));
  const meter = luminance(meterDir) * 0.6 + luminance(ambUp) / Math.PI * 0.4 * 0.25;
  const bands = [L(dirFrom(viewAz, 24)), L(dirFrom(viewAz, 9)), L(dirFrom(viewAz, 2)), horizon];
  return {
    sunE: [sunT[0], sunT[1], sunT[2]],
    moonE: [moonT[0] * mE[0], moonT[1] * mE[1], moonT[2] * mE[2]],
    ambUp,
    ambSide,
    horizon,
    meter,
    msSun,
    msMoon,
    bands,
  };
}
