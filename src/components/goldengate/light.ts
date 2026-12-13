// What the light is like at the Golden Gate at a given instant, without any
// GL: the sun and the moon, the fog, the sky's light on the scene, and the
// exposure a phone would pick. The renderer feeds it to the shaders; the
// server uses it for the CSS picture that shows before (or without) WebGL.

import { moonPosition, sunPosition, type MoonPos, type SunPos, type Vec3 } from "./astro";
import { luminance, moonIrradiance, skyState, type SkyState } from "./sky";
import { CAM_Z, VIEW_AZ } from "./world";

export type Clock = { at: number; speed: number };

/** the clock: now, or ?at=<ISO datetime> and ?speed=<x> from the URL (0 holds the instant) */
export function readClock(): Clock {
  let at = Date.now(), speed = 1;
  try {
    const q = new URLSearchParams(window.location.search);
    const a = q.get("at");
    if (a) {
      const t = Date.parse(a);
      if (Number.isFinite(t)) at = t;
    }
    const sp = q.get("speed");
    const s = sp === null ? NaN : Number(sp);
    if (Number.isFinite(s) && s >= 0) speed = s;
  } catch {
    /* no URL */
  }
  return { at, speed };
}

export const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const sfFormat =
  typeof Intl !== "undefined"
    ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "numeric", weekday: "short", hourCycle: "h23" })
    : null;

/** the hour (0..24) and the weekday in San Francisco */
export function sfLocal(ms: number) {
  if (!sfFormat) {
    const d = new Date(ms - 8 * 3600e3);
    return { hour: d.getUTCHours() + d.getUTCMinutes() / 60, weekend: d.getUTCDay() % 6 === 0 };
  }
  const parts = sfFormat.formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  const wd = get("weekday");
  return { hour: (Number(get("hour")) % 24) + Number(get("minute")) / 60, weekend: wd === "Sat" || wd === "Sun" };
}

export const dayOfYear = (ms: number) => {
  const d = new Date(ms);
  return (ms - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000;
};

/** Karl, San Francisco's advection fog, 0..1: a summer thing (the Central
 * Valley heats, the Pacific's marine layer is drawn in through the Gate),
 * thickest from evening through the night, burnt back by early afternoon,
 * rare from November to March. A smooth day-to-day weather wobble on top,
 * so not every July evening is the same. */
export function fogAmount(ms: number) {
  const doy = dayOfYear(ms);
  const h = sfLocal(ms).hour;
  // the season: peaks late July (day ~205); rare in winter
  const season = 0.06 + 0.94 * Math.max(0, Math.cos(((doy - 205) / 365) * 2 * Math.PI)) ** 1.4;
  // the day: burns off late morning, stays back through the sunny afternoon,
  // rolls back in around dusk and peaks overnight
  let diurnal: number;
  if (h >= 9.5 && h < 13.5) diurnal = 1 - 0.85 * ((h - 9.5) / 4);
  else if (h >= 13.5 && h < 18.5) diurnal = 0.15;
  else if (h >= 18.5 && h < 23) diurnal = 0.15 + 0.85 * ((h - 18.5) / 4.5);
  else diurnal = 1;
  // the weather: value noise over ~2.5-day spells
  const day = ms / 86400000 / 2.5;
  const n = (k: number) => {
    const x = Math.sin(k * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const i = Math.floor(day), f = day - i;
  const sm = f * f * (3 - 2 * f);
  const weather = n(i) * (1 - sm) + n(i + 1) * sm;
  return Math.max(0, Math.min(1, season * diurnal * (0.45 + 0.85 * weather)));
}

/** how green (0) or golden (1) the headlands' grass is: winter/spring rains keep it green Dec-Apr, curing to dry golden straw Jun-Oct */
export function grassGold(ms: number) {
  const doy = dayOfYear(ms);
  const c = Math.cos(((doy - 222) / 365) * 2 * Math.PI);
  return smooth(-0.6, 0.45, c);
}

export type Conditions = {
  ms: number;
  sun: SunPos;
  moon: MoonPos;
  /** the Moon's irradiance relative to the Sun's, above the air */
  mIrr: number;
  fog: number;
  /** 0 by day, 1 once the city's lights are all on */
  dark: number;
  /** the city's skyglow (radiance, relative) */
  glow: Vec3;
  st: SkyState;
  /** the exposure: scene radiance x k is what the sensor records */
  k: number;
  /** the camera's white balance: per-channel gains that take the edge off the sky's cast */
  wb: Vec3;
  local: { hour: number; weekend: boolean };
  gold: number;
};

/** everything the light of an instant decides */
export function conditions(ms: number): Conditions {
  const sun = sunPosition(ms);
  const moon = moonPosition(ms);
  const local = sfLocal(ms);
  const fog = fogAmount(ms);
  const dark = smooth(2, -8, sun.alt);
  // the night sky over a lit city, brighter and warmer under fog. Light
  // pollution: a bright urban zenith is 17-18 mag/arcsec2 (0.007-0.017
  // cd/m2), the sky low over the city several times that: ~0.04 cd/m2 low
  // over Oakland and San Francisco on a clear night
  const glowK = 3e-7 * dark * (1 + 1.5 * fog);
  const glow: Vec3 = [glowK, glowK * 0.78, glowK * 0.6];
  const phaseAngle = (Math.acos(Math.max(-1, Math.min(1, 2 * moon.illum - 1))) * 180) / Math.PI;
  const mIrr = moonIrradiance(moon.illum, phaseAngle);
  const st = skyState(CAM_Z, sun.dir, moon.dir, mIrr, VIEW_AZ, glow);
  // what a phone meters: the sky in view, plus the city's lights once they're
  // on (at night it exposes for the lights, as night modes do, so they keep
  // their colour); it only partly adapts (k ~ meter^-0.9), so night still
  // reads as night. Once the sky is fully dark the lights are most of what it
  // sees, a band of overlapping discs, and it keeps that band from clipping.
  const deep = smooth(-7, -15, sun.alt);
  // when the sun stands behind the camera (afternoon / golden hour), the sunlit
  // bridge and hills are much brighter than the shadowed eastern sky; fold a
  // small share of that direct front-lit bounce into the meter so a camera
  // stops down naturally instead of clipping the sunlit bridge
  const vRad = (VIEW_AZ * Math.PI) / 180;
  const frontSun = Math.max(0, -(Math.sin(vRad) * sun.dir[0] + Math.cos(vRad) * sun.dir[1])) * Math.max(0, sun.dir[2] + 0.05);
  const meter = 0.48 * luminance(st.bands[0]) + 0.52 * luminance(st.bands[1]) + 0.072 * luminance(st.sunE) * frontSun + dark * 0.5e-6 + deep * 1.4e-5;
  const k = 0.72 * Math.pow(Math.max(meter, 1e-9), -0.9);
  // auto white balance, partial (a grey world taken a third of the way, on
  // both axes, amber-blue and green-magenta): it pulls the sky some of the
  // way to neutral, so dusk stays blue and sunset warm, just less so, and a
  // golden-hour sky whose raw colour leans green doesn't come out mint
  const ref: Vec3 = [0, 1, 2].map((i) => 0.5 * (st.bands[1][i] + st.horizon[i])) as Vec3;
  const lw = luminance(ref);
  let wb: Vec3 = [0, 1, 2].map((i) => Math.max(0.75, Math.min(1.35, Math.pow(lw / Math.max(ref[i], 1e-14), 0.3)))) as Vec3;
  const norm = lw / Math.max(luminance([ref[0] * wb[0], ref[1] * wb[1], ref[2] * wb[2]]), 1e-14);
  wb = [wb[0] * norm, wb[1] * norm, wb[2] * norm];
  return { ms, sun, moon, mIrr, fog, dark, glow, st, k, wb, local, gold: grassGold(ms) };
}

/** a radiance through the same exposure, white balance and tone curve as the composite shader, as CSS */
export function cssColor(c: Vec3, k: number, wb: Vec3 = [1, 1, 1]) {
  const tm = (x: number, g: number) => {
    x *= k * g;
    const y = Math.max(0, Math.min(1, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)));
    const s = y <= 0.0031308 ? y * 12.92 : 1.055 * Math.pow(y, 1 / 2.4) - 0.055;
    return Math.round(Math.max(0, Math.min(1, s * 0.95 + 0.03)) * 255);
  };
  return `rgb(${tm(c[0], wb[0])} ${tm(c[1], wb[1])} ${tm(c[2], wb[2])})`;
}
