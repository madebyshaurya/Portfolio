// What the light is like at the Golden Gate at a given instant, without any
// GL: the sun and the moon, the fog, the sky's light on the scene, and the
// exposure a phone would pick. The renderer feeds it to the shaders; the
// server uses it for the CSS picture that shows before (or without) WebGL.

import { moonPosition, sunPosition, type MoonPos, type SunPos, type Vec3 } from "./astro";
import { luminance, moonIrradiance, skyState, type SkyState } from "./sky";
import { CAM_Z, VIEW_AZ } from "./world";
import type { PlaceWeather } from "@/lib/weather";

export type Clock = { at: number; speed: number };

/** numeric weather parameters consumed by lighting and shaders (smoothly dampable) */
export type WeatherParams = {
  /** 0..1 */
  cloudCover: number;
  /** 0..1 live/override advection & mist density */
  fog: number;
  /** 0..1 drizzle/rain/storm precipitation intensity */
  rain: number;
  /** 0..1 snowfall intensity */
  snow: number;
  /** 0..1 thunderstorm intensity */
  storm: number;
  windMph: number;
  gustMph: number;
  /** meteorological "from" bearing, 0..360 deg */
  windDeg: number;
  visibilityMi: number;
  /** true only for synthetic fallback (blends seasonal Karl fog); false for live data or ?wx= overrides */
  fromFallback: boolean;
};

export function weatherParamsFrom(w: PlaceWeather, fromFallback: boolean): WeatherParams {
  return {
    cloudCover: w.cloudCover,
    fog: w.fog,
    rain: w.rain,
    snow: w.snow,
    storm: w.storm,
    windMph: w.windMph,
    gustMph: w.gustMph,
    windDeg: w.windDeg,
    visibilityMi: w.visibilityMi,
    fromFallback,
  };
}

const DEFAULT_WEATHER: WeatherParams = {
  cloudCover: 0.08,
  fog: 0,
  rain: 0,
  snow: 0,
  storm: 0,
  windMph: 11,
  gustMph: 15,
  windDeg: 285,
  visibilityMi: 16,
  fromFallback: true,
};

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
  weather: WeatherParams;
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
export function conditions(ms: number, weatherInput?: WeatherParams): Conditions {
  const weather = weatherInput ?? DEFAULT_WEATHER;
  const sun = sunPosition(ms);
  const moon = moonPosition(ms);
  const local = sfLocal(ms);
  const seasonalFog = fogAmount(ms);
  // live observations & ?wx= overrides drive fog directly; synthetic fallback blends seasonal Karl fog
  const fog = weather.fromFallback
    ? Math.max(weather.fog, seasonalFog * 0.88)
    : Math.max(0, Math.min(1, weather.fog));
  const cloud = Math.max(0, Math.min(1, weather.cloudCover));
  const rain = Math.max(0, Math.min(1, weather.rain));
  const snow = Math.max(0, Math.min(1, weather.snow));
  const storm = Math.max(0, Math.min(1, weather.storm));
  const dark = smooth(2, -8, sun.alt);
  // the night sky over a lit city, brighter and warmer under fog and low stratus
  const glowK = 3e-7 * dark * (1 + 1.5 * fog + 0.9 * cloud + 0.4 * snow);
  const glow: Vec3 = [glowK, glowK * 0.78, glowK * 0.6];
  const phaseAngle = (Math.acos(Math.max(-1, Math.min(1, 2 * moon.illum - 1))) * 180) / Math.PI;
  const mIrr = moonIrradiance(moon.illum, phaseAngle);
  const baseSt = skyState(CAM_Z, sun.dir, moon.dir, mIrr, VIEW_AZ, glow);

  // cloud cover & precipitation reshape direct vs diffuse sky lighting:
  // overcast Pacific stratus blocks harsh solar contrast while scattering a soft
  // neutral silver-slate dome downward onto the bridge and hills.
  // In pure coastal Karl fog (without rain/snow), Hawk Hill (280 m) stands above
  // the low marine layer, so sunlight still kisses the upper sky and fog pillows.
  const pureFog = smooth(0.55, 0.90, fog) * (1 - Math.min(1, rain + snow + storm));
  const effCloud = cloud * (1 - 0.52 * pureFog);
  const ov = smooth(0.32, 0.94, effCloud);
  const directPass = Math.max(
    0.04,
    (1 - 0.86 * ov) * (1 - 0.56 * rain) * (1 - 0.52 * storm) * (1 - 0.45 * snow),
  );
  const moonPass = Math.max(0.06, 1 - 0.84 * ov);
  const sunE: Vec3 = [
    baseSt.sunE[0] * directPass,
    baseSt.sunE[1] * directPass,
    baseSt.sunE[2] * directPass,
  ];
  const moonE: Vec3 = [
    baseSt.moonE[0] * moonPass,
    baseSt.moonE[1] * moonPass,
    baseSt.moonE[2] * moonPass,
  ];

  // diffuse cloud-ceiling bounce: turns blocked direct sun into soft overhead fill
  const sunLift = Math.max(0, sun.dir[2]) * luminance(baseSt.sunE) * ov;
  const domeGain = Math.max(0.08, 0.30 - 0.14 * rain - 0.10 * storm - 0.04 * snow);
  const wetTint = Math.min(1, rain * 0.85 + storm * 0.65);
  const domeTint: Vec3 = [
    0.94 - 0.12 * wetTint,
    0.97 - 0.06 * wetTint,
    1.04 + 0.05 * wetTint,
  ];
  const desat = ov * 0.68;
  const blendDome = (c: Vec3, bounceScale: number): Vec3 => {
    const lum = luminance(c);
    const b = sunLift * domeGain * bounceScale;
    return [
      c[0] * (1 - desat) + lum * domeTint[0] * desat + b * domeTint[0],
      c[1] * (1 - desat) + lum * domeTint[1] * desat + b * domeTint[1],
      c[2] * (1 - desat) + lum * domeTint[2] * desat + b * domeTint[2],
    ];
  };
  const st: SkyState = {
    ...baseSt,
    sunE,
    moonE,
    ambUp: blendDome(baseSt.ambUp, 1.0),
    ambSide: blendDome(baseSt.ambSide, 0.72),
  };

  // what a phone meters: the sky in view, plus the city's lights once they're
  // on (at night it exposes for the lights, as night modes do, so they keep
  // their colour); it only partly adapts (k ~ meter^-0.9), so night still
  // reads as night. Under overcast / storm, the camera stops up only slightly so
  // stormy Pacific weather retains authentic moody density instead of washing white.
  const deep = smooth(-7, -15, sun.alt);
  const vRad = (VIEW_AZ * Math.PI) / 180;
  const frontSun = Math.max(0, -(Math.sin(vRad) * sun.dir[0] + Math.cos(vRad) * sun.dir[1])) * Math.max(0, sun.dir[2] + 0.05);
  const meter =
    0.48 * luminance(st.bands[0]) +
    0.52 * luminance(st.bands[1]) +
    0.072 * luminance(st.sunE) * frontSun +
    dark * 0.5e-6 +
    deep * 1.4e-5;
  const dayW = 1 - dark;
  const moodExp = Math.max(
    0.42,
    1 - dayW * (0.20 * smooth(0.58, 0.98, effCloud) + 0.26 * rain + 0.22 * storm + 0.08 * snow),
  );
  const k = 0.72 * Math.pow(Math.max(meter, 1e-9), -0.9) * moodExp;

  // auto white balance, gentler under clear noon, deep night, and stormy overcast
  // so California cerulean, cool storm slate, and midnight navy stay pure
  const ref: Vec3 = [0, 1, 2].map((i) => 0.5 * (st.bands[1][i] + st.horizon[i])) as Vec3;
  const lw = luminance(ref);
  const coolWeatherCalm = 1 - 0.55 * Math.min(1, rain + storm * 0.8 + snow * 0.5);
  const wbPull = (0.16 + 0.14 * smooth(14, 4, sun.alt) * smooth(-12, -5, sun.alt)) * coolWeatherCalm;
  let wb: Vec3 = [0, 1, 2].map((i) => Math.max(0.76, Math.min(1.34, Math.pow(lw / Math.max(ref[i], 1e-14), wbPull)))) as Vec3;
  const norm = lw / Math.max(luminance([ref[0] * wb[0], ref[1] * wb[1], ref[2] * wb[2]]), 1e-14);
  wb = [wb[0] * norm, wb[1] * norm, wb[2] * norm];
  return { ms, sun, moon, mIrr, fog, weather, dark, glow, st, k, wb, local, gold: grassGold(ms) };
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
