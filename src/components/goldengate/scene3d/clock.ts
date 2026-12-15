// The clock and the weather numbers the 3D scene needs, standing alone so the
// scene never loads the old renderer's world (../light.ts imports ../world.ts,
// which pulls in the old terrain). The same maths as ../light.ts:
// readClock (?at=, ?speed=), the hour in San Francisco, Karl's seasonal and
// daily rhythm, the headlands' grass colour, and the weather record turned
// into dampable numbers.

import type { PlaceWeather } from "@/lib/weather";

export type Clock = { at: number; speed: number };

/** numeric weather the scene damps between reports (same shape as ../light.ts) */
export type WeatherParams = {
  cloudCover: number;
  fog: number;
  rain: number;
  snow: number;
  storm: number;
  windMph: number;
  gustMph: number;
  /** meteorological "from" bearing, 0..360 deg */
  windDeg: number;
  visibilityMi: number;
  /** the marine layer (Karl) alone, 0..1: fog on a fog or clear report, 0 when the low visibility is
   * rain, drizzle, snow, a storm or an overcast (that is haze and a cloud ceiling, not a bank on the water) */
  karl: number;
  /** true only for the synthetic fallback (blends seasonal Karl); false for live data or ?wx= */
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
    karl: w.kind === "fog" || w.kind === "clear" || w.kind === "partly-cloudy" ? w.fog : 0,
    fromFallback,
  };
}

/** now, or ?at=<ISO datetime> and ?speed=<x> from the URL (0 holds the instant) */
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

const dayOfYear = (ms: number) => {
  const d = new Date(ms);
  return (ms - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000;
};

/** Karl, 0..1: a summer thing, thickest from evening through the night, burnt
 * back by early afternoon, rare from November to March, with a smooth
 * day-to-day wobble (identical to ../light.ts fogAmount) */
export function fogAmount(ms: number) {
  const doy = dayOfYear(ms);
  const h = sfLocal(ms).hour;
  const season = 0.06 + 0.94 * Math.max(0, Math.cos(((doy - 205) / 365) * 2 * Math.PI)) ** 1.4;
  let diurnal: number;
  if (h >= 9.5 && h < 13.5) diurnal = 1 - 0.85 * ((h - 9.5) / 4);
  else if (h >= 13.5 && h < 18.5) diurnal = 0.15;
  else if (h >= 18.5 && h < 23) diurnal = 0.15 + 0.85 * ((h - 18.5) / 4.5);
  else diurnal = 1;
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

/** how green (0) or golden (1) the headlands' grass is: green Dec-Apr, straw Jun-Oct */
export function grassGold(ms: number) {
  const doy = dayOfYear(ms);
  const c = Math.cos(((doy - 222) / 365) * 2 * Math.PI);
  return smooth(-0.6, 0.45, c);
}
