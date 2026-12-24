import { NextResponse } from "next/server";
import { buildPlaceWeather, type LiveWeatherBundle } from "@/lib/weather";

// Runs for each request, with the CDN as its only cache. As a revalidated static route it
// answered the first visitor after a quiet spell with the last visit's report, days old.
export const dynamic = "force-dynamic";

/** 10 minutes fresh, then at most 20 more while the CDN asks again: never a report over half an hour old */
const CDN_CACHE = "public, max-age=0, s-maxage=600, stale-while-revalidate=1200, stale-if-error=1200";

type OpenMeteoPlace = {
  current?: {
    time?: string;
    temperature_2m?: number;
    relative_humidity_2m?: number;
    is_day?: number;
    precipitation?: number;
    rain?: number;
    showers?: number;
    snowfall?: number;
    weather_code?: number;
    cloud_cover?: number;
    wind_speed_10m?: number;
    wind_direction_10m?: number;
    wind_gusts_10m?: number;
  };
  hourly?: {
    time?: string[];
    visibility?: number[];
  };
};

const OPEN_METEO_URL =
  "https://api.open-meteo.com/v1/forecast" +
  "?latitude=37.8285,43.2557" +
  "&longitude=-122.4988,-79.8711" +
  "&current=temperature_2m,relative_humidity_2m,is_day,precipitation,rain,showers,snowfall,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m" +
  "&hourly=visibility" +
  "&forecast_days=1" +
  "&temperature_unit=fahrenheit" +
  "&wind_speed_unit=mph" +
  "&timezone=America%2FLos_Angeles,America%2FToronto";

function currentVisibilityMeters(entry: OpenMeteoPlace): number {
  const times = entry.hourly?.time;
  const vis = entry.hourly?.visibility;
  const nowStr = entry.current?.time;
  if (!times?.length || !vis?.length) return 16000;
  if (nowStr) {
    const hourPrefix = nowStr.slice(0, 13);
    const idx = times.findIndex((t) => t.startsWith(hourPrefix));
    if (idx >= 0 && typeof vis[idx] === "number" && Number.isFinite(vis[idx])) {
      return vis[idx];
    }
  }
  const first = vis.find((v) => typeof v === "number" && Number.isFinite(v));
  return first ?? 16000;
}

function parseEntry(entry: OpenMeteoPlace | undefined, place: "sf" | "hamilton") {
  const c = entry?.current;
  if (!entry || !c || typeof c.temperature_2m !== "number") {
    throw new Error(`open-meteo: no report for ${place}`);
  }
  return buildPlaceWeather({
    code: c.weather_code ?? 0,
    tempF: c.temperature_2m,
    humidity: c.relative_humidity_2m ?? 65,
    cloudCoverPct: c.cloud_cover ?? 0,
    precipMm: c.precipitation ?? 0,
    rainMm: (c.rain ?? 0) + (c.showers ?? 0),
    snowCm: c.snowfall ?? 0,
    windMph: c.wind_speed_10m ?? 6,
    gustMph: c.wind_gusts_10m ?? c.wind_speed_10m ?? 6,
    windDeg: c.wind_direction_10m ?? 270,
    visibilityM: currentVisibilityMeters(entry),
    isDay: (c.is_day ?? 1) === 1,
    live: true,
    coastal: place === "sf",
  });
}

export async function GET() {
  try {
    const res = await fetch(OPEN_METEO_URL, { cache: "no-store", signal: AbortSignal.timeout(4500) });
    if (!res.ok) throw new Error(`open-meteo ${res.status}`);
    const raw = (await res.json()) as OpenMeteoPlace[];
    const bundle: LiveWeatherBundle = {
      sf: parseEntry(raw[0], "sf"),
      hamilton: parseEntry(raw[1], "hamilton"),
      fetchedAt: Date.now(),
    };
    return NextResponse.json(bundle, { headers: { "Cache-Control": CDN_CACHE } });
  } catch {
    // no numbers rather than made-up ones, and nothing for a cache to keep: the next request tries again
    return NextResponse.json({ error: "weather unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
