/**
 * Shared live-weather contract, WMO parser, timezone formatters, and
 * single-flight client fetcher for San Francisco (Golden Gate) and Hamilton
 * (dappled leaf light).
 *
 * Preview any weather condition via URL query params:
 *   ?wx=clear | partly-cloudy | cloudy | fog | drizzle | rain | storm | snow
 *   ?wind=24   (optional wind speed override in mph)
 */

export type WeatherKind =
  | "clear"
  | "partly-cloudy"
  | "cloudy"
  | "fog"
  | "drizzle"
  | "rain"
  | "storm"
  | "snow";

export type PlaceWeather = {
  kind: WeatherKind;
  /** quiet lowercase condition text, e.g. "partly cloudy", "coastal fog", "light rain" */
  label: string;
  /** WMO weather interpretation code */
  code: number;
  tempF: number;
  tempC: number;
  /** 0..100 */
  humidity: number;
  /** 0..1 */
  cloudCover: number;
  /** 0..1 advection / mist density */
  fog: number;
  /** 0..1 precipitation intensity (drizzle/rain/storm) */
  rain: number;
  /** 0..1 snowfall intensity */
  snow: number;
  /** 0..1 thunderstorm intensity */
  storm: number;
  windMph: number;
  windKmh: number;
  gustMph: number;
  /** meteorological "from" bearing, 0..360 deg */
  windDeg: number;
  /** lowercase compass sector, e.g. "wnw" */
  windDir: string;
  visibilityMi: number;
  isDay: boolean;
  /** true when backed by live Open-Meteo data; false on synthetic fallback or ?wx= preview */
  live: boolean;
};

export type LiveWeatherBundle = {
  sf: PlaceWeather;
  hamilton: PlaceWeather;
  fetchedAt: number;
};

const COMPASS = ["n", "nne", "ne", "ene", "e", "ese", "se", "sse", "s", "ssw", "sw", "wsw", "w", "wnw", "nw", "nnw"] as const;

export function compassDir(deg: number): string {
  const n = ((deg % 360) + 360) % 360;
  return COMPASS[Math.round(n / 22.5) % 16] ?? "w";
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

export function fToC(f: number): number {
  return Math.round(((f - 32) * 5) / 9);
}

/**
 * Maps Open-Meteo current observations into our normalized PlaceWeather model.
 */
export function buildPlaceWeather(input: {
  code: number;
  tempF: number;
  humidity: number;
  cloudCoverPct: number;
  precipMm: number;
  rainMm: number;
  snowCm: number;
  windMph: number;
  gustMph: number;
  windDeg: number;
  visibilityM: number;
  isDay: boolean;
  live: boolean;
  coastal?: boolean;
}): PlaceWeather {
  const code = Math.round(input.code);
  const cloudCover = clamp01(input.cloudCoverPct / 100);
  const visMi = Math.max(0.1, input.visibilityM / 1609.344);
  const tempF = Math.round(input.tempF);
  const tempC = fToC(input.tempF);
  const windMph = Math.max(0, Math.round(input.windMph));
  const gustMph = Math.max(windMph, Math.round(input.gustMph));
  const windKmh = Math.round(input.windMph * 1.609344);
  const windDeg = ((input.windDeg % 360) + 360) % 360;

  let kind: WeatherKind = "clear";
  let label = input.isDay ? "clear" : "clear night";
  let fog = clamp01((6.5 - visMi) / 6.0) * 0.72;
  let rain = 0;
  let snow = 0;
  let storm = 0;

  if (code === 95 || code === 96 || code === 99) {
    kind = "storm";
    label = "thunderstorm";
    storm = code === 95 ? 0.75 : 1.0;
    rain = Math.max(0.75, clamp01(input.rainMm / 6 + 0.45));
    fog = Math.max(fog, 0.35);
  } else if ((code >= 71 && code <= 77) || code === 85 || code === 86 || input.snowCm > 0.05) {
    kind = "snow";
    label = code === 75 || code === 86 || input.snowCm > 1.5 ? "heavy snow" : code === 71 || code === 77 ? "light snow" : "snow";
    snow = code === 75 || code === 86 ? 0.95 : code === 73 ? 0.68 : Math.max(0.45, clamp01(input.snowCm / 1.4));
    fog = Math.max(fog, 0.25 + snow * 0.22);
  } else if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) {
    kind = "rain";
    const heavy = code === 65 || code === 82 || input.rainMm > 5;
    const light = code === 61 || code === 80;
    label = heavy ? "heavy rain" : light ? "light rain" : "rain";
    rain = heavy ? 0.95 : light ? 0.45 : Math.max(0.65, clamp01(input.rainMm / 5));
    fog = Math.max(fog, 0.22 + rain * 0.24);
  } else if (code >= 51 && code <= 57) {
    kind = "drizzle";
    label = code >= 55 ? "drizzle" : "light drizzle";
    rain = code >= 55 ? 0.36 : 0.24;
    fog = Math.max(fog, 0.26);
  } else if (code === 45 || code === 48 || visMi < 1.5) {
    kind = "fog";
    label = input.coastal ? "coastal fog" : "fog";
    fog = Math.max(0.76, clamp01((2.5 - visMi) / 2.2));
  } else if (code === 3 || cloudCover >= 0.82) {
    kind = "cloudy";
    label = "overcast";
    fog = Math.max(fog, input.coastal ? 0.14 : 0.06);
  } else if (code === 1 || code === 2 || cloudCover >= 0.28) {
    kind = "partly-cloudy";
    label = code === 1 && cloudCover < 0.45 ? "mostly clear" : "partly cloudy";
  } else {
    kind = "clear";
    label = input.isDay ? "clear" : "clear night";
  }

  return {
    kind,
    label,
    code,
    tempF,
    tempC,
    humidity: Math.round(clamp01(input.humidity / 100) * 100),
    cloudCover: kind === "cloudy" || kind === "rain" || kind === "storm" ? Math.max(cloudCover, 0.82) : kind === "snow" ? Math.max(cloudCover, 0.78) : cloudCover,
    fog: clamp01(fog),
    rain: clamp01(rain),
    snow: clamp01(snow),
    storm: clamp01(storm),
    windMph,
    windKmh,
    gustMph,
    windDeg,
    windDir: compassDir(windDeg),
    visibilityMi: Math.round(visMi * 10) / 10,
    isDay: input.isDay,
    live: input.live,
  };
}

/**
 * A calm guess for the season, to light the scenes by until (or without) a live
 * report. Never shown as a reading. It follows the date, so a static page and a
 * browser can disagree on it: keep it out of anything rendered on the server.
 */
export function fallbackWeather(place: "sf" | "hamilton", ms = Date.now()): PlaceWeather {
  const month = new Date(ms).getUTCMonth(); // 0..11
  const summer = Math.cos(((month - 6.5) / 12) * 2 * Math.PI) * 0.5 + 0.5;
  if (place === "sf") {
    const tempF = Math.round(54 + summer * 12);
    return buildPlaceWeather({
      code: summer > 0.65 ? 2 : 1,
      tempF,
      humidity: 72,
      cloudCoverPct: summer > 0.65 ? 45 : 22,
      precipMm: 0,
      rainMm: 0,
      snowCm: 0,
      windMph: 11,
      gustMph: 16,
      windDeg: 290,
      visibilityM: 16000,
      isDay: true,
      live: false,
      coastal: true,
    });
  }
  const tempF = Math.round(30 + summer * 46);
  return buildPlaceWeather({
    code: 1,
    tempF,
    humidity: 64,
    cloudCoverPct: 24,
    precipMm: 0,
    rainMm: 0,
    snowCm: 0,
    windMph: 8,
    gustMph: 12,
    windDeg: 250,
    visibilityM: 16000,
    isDay: true,
    live: false,
    coastal: false,
  });
}

/**
 * URL preview override (?wx=clear|partly-cloudy|cloudy|fog|drizzle|rain|storm|snow
 * and optional ?wind=<mph>), returning null when no override is set.
 */
export function readWeatherOverride(place: "sf" | "hamilton"): PlaceWeather | null {
  if (typeof window === "undefined") return null;
  try {
    const q = new URLSearchParams(window.location.search);
    const rawWx = q.get("wx")?.trim().toLowerCase();
    const rawWind = q.get("wind");
    if (!rawWx && rawWind === null) return null;

    const windNum = rawWind !== null ? Number(rawWind) : NaN;
    const coastal = place === "sf";
    const presetMap: Record<string, Parameters<typeof buildPlaceWeather>[0]> = {
      clear: { code: 0, tempF: coastal ? 63 : 66, humidity: 58, cloudCoverPct: 6, precipMm: 0, rainMm: 0, snowCm: 0, windMph: 8, gustMph: 12, windDeg: 285, visibilityM: 20000, isDay: true, live: false, coastal },
      "partly-cloudy": { code: 2, tempF: coastal ? 59 : 54, humidity: 68, cloudCoverPct: 48, precipMm: 0, rainMm: 0, snowCm: 0, windMph: 12, gustMph: 17, windDeg: 290, visibilityM: 16000, isDay: true, live: false, coastal },
      cloudy: { code: 3, tempF: coastal ? 56 : 46, humidity: 78, cloudCoverPct: 92, precipMm: 0, rainMm: 0, snowCm: 0, windMph: 14, gustMph: 20, windDeg: 275, visibilityM: 12000, isDay: true, live: false, coastal },
      fog: { code: 45, tempF: coastal ? 54 : 42, humidity: 94, cloudCoverPct: 86, precipMm: 0, rainMm: 0, snowCm: 0, windMph: 10, gustMph: 14, windDeg: 280, visibilityM: 900, isDay: true, live: false, coastal },
      drizzle: { code: 53, tempF: coastal ? 53 : 44, humidity: 90, cloudCoverPct: 92, precipMm: 0.6, rainMm: 0.6, snowCm: 0, windMph: 13, gustMph: 18, windDeg: 255, visibilityM: 6500, isDay: true, live: false, coastal },
      rain: { code: 63, tempF: coastal ? 52 : 43, humidity: 92, cloudCoverPct: 96, precipMm: 4.2, rainMm: 4.2, snowCm: 0, windMph: 18, gustMph: 27, windDeg: 235, visibilityM: 4800, isDay: true, live: false, coastal },
      storm: { code: 95, tempF: coastal ? 51 : 48, humidity: 95, cloudCoverPct: 100, precipMm: 8.5, rainMm: 8.5, snowCm: 0, windMph: 28, gustMph: 41, windDeg: 220, visibilityM: 3200, isDay: true, live: false, coastal },
      snow: { code: 73, tempF: coastal ? 33 : 27, humidity: 88, cloudCoverPct: 94, precipMm: 2.0, rainMm: 0, snowCm: 1.4, windMph: 12, gustMph: 18, windDeg: 310, visibilityM: 3600, isDay: true, live: false, coastal },
    };

    const chosen = presetMap[rawWx ?? "partly-cloudy"];
    if (!chosen) return null;
    const windMph = Number.isFinite(windNum) && windNum >= 0 ? windNum : chosen.windMph;
    return buildPlaceWeather({ ...chosen, windMph, gustMph: Math.max(windMph, chosen.gustMph) });
  } catch {
    return null;
  }
}

/** Exact local time string in a fixed IANA timezone, e.g. "12:04 pm" (never the visitor's timezone) */
export function formatTimeInZone(ms: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).formatToParts(new Date(ms));
    const h = parts.find((p) => p.type === "hour")?.value ?? "12";
    const m = parts.find((p) => p.type === "minute")?.value ?? "00";
    const ap = (parts.find((p) => p.type === "dayPeriod")?.value ?? "pm").toLowerCase();
    return `${h}:${m} ${ap}`;
  } catch {
    return "";
  }
}

export const formatSfTime = (ms: number) => formatTimeInZone(ms, "America/Los_Angeles");
export const formatHamiltonTime = (ms: number) => formatTimeInZone(ms, "America/Toronto");

// ---------------------------------------------------------------------------
// Single-flight client fetcher (one network request shared by every component)

let inflight: Promise<LiveWeatherBundle> | null = null;
/** the last live report. A failure is never kept, so the next call asks again */
let cached: LiveWeatherBundle | null = null;
const CLIENT_TTL_MS = 10 * 60 * 1000;
/** past this a report no longer describes now and is not called live (the CDN drops one at 30 minutes: api/weather) */
const LIVE_MAX_AGE_MS = 40 * 60 * 1000;
/** a little longer than the route gives Open-Meteo, so a hung connection still gets an answer */
const CLIENT_TIMEOUT_MS = 8000;

const isCurrent = (b: LiveWeatherBundle) => Date.now() - b.fetchedAt < LIVE_MAX_AGE_MS;

const seasonalBundle = (): LiveWeatherBundle => ({
  sf: fallbackWeather("sf"),
  hamilton: fallbackWeather("hamilton"),
  fetchedAt: Date.now(),
});

/** Always answers: a report from the last 40 minutes, or the season's guess with `live: false` */
export function fetchLiveWeather(): Promise<LiveWeatherBundle> {
  if (typeof window === "undefined") return Promise.resolve(seasonalBundle());
  if (cached && Date.now() - cached.fetchedAt < CLIENT_TTL_MS) {
    return Promise.resolve(cached);
  }
  if (inflight) return inflight;

  // (no-store: `cached` is the browser's copy, and its HTTP cache could hand back an older one)
  inflight = fetch("/api/weather", { cache: "no-store", signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS) })
    .then(async (res) => {
      if (!res.ok) throw new Error(`weather ${res.status}`);
      const data = (await res.json()) as LiveWeatherBundle;
      if (!data?.sf || !data?.hamilton) throw new Error("malformed weather");
      // timed on this browser's clock from here on (the server's stamp, read by a clock that is off, looked
      // hours old or not yet written); the CDN says how long it has held its copy
      const heldMs = (Number(res.headers.get("age")) || 0) * 1000;
      const report = { ...data, fetchedAt: Date.now() - heldMs };
      if (!isCurrent(report)) throw new Error("stale weather");
      cached = report;
      return report;
    })
    .catch(() => (cached && isCurrent(cached) ? cached : seasonalBundle()))
    .finally(() => {
      inflight = null;
    });

  return inflight;
}
