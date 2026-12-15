// Fetch the inputs of build.mjs into cache/ (gitignored). Run once; every file
// is cached and never refetched.
//
// 1. OpenStreetMap buildings: the BBBike "SanFrancisco" extract as a GeoPackage
//    (-122.54..-122.32, 37.54..37.93; ~73 MB zip, refreshed weekly by BBBike).
//    One static download instead of Overpass: on 2026-12-14 overpass-api.de
//    refused this network outright and the public mirrors were down. The
//    GeoPackage keeps every OSM tag (other_tags), so height, building:levels,
//    building:part, min_height and roof:* are all there.
//    Map data (c) OpenStreetMap contributors, ODbL.
// 2. USGS 3DEP DEM (public domain), ~20 m cells over the visible city, F32 GeoTIFF.
import { existsSync, mkdirSync, writeFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const cache = join(here, "cache");
mkdirSync(cache, { recursive: true });
const UA = "gg-data-city-build/1.0 (static site asset build)";

async function download(url, out) {
  if (existsSync(out) && statSync(out).size > 10000) return console.log("cached", out);
  console.log("get", url);
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(out, buf);
  console.log("saved", out, (buf.length / 1e6).toFixed(1), "MB");
}

async function osm() {
  const dir = join(cache, "bbbike");
  mkdirSync(dir, { recursive: true });
  const zip = join(dir, "SanFrancisco.osm.geopackage.zip");
  if (existsSync(join(dir, "SanFrancisco-geopackage/SanFrancisco.gpkg"))) return console.log("cached gpkg");
  await download("https://download.bbbike.org/osm/bbbike/SanFrancisco/SanFrancisco.osm.geopackage.zip", zip);
  execFileSync("unzip", ["-o", "-q", zip, "-d", dir]);
}

async function dem() {
  const out = join(cache, "dem-3dep-20m.tif");
  const W = -122.53, S = 37.70, E = -122.35, N = 37.84;
  const u = new URL("https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage");
  // the server pads the bbox to square pixels in degrees: 0.000225 deg, ~20 x 25 m
  Object.entries({ bbox: `${W},${S},${E},${N}`, bboxSR: 4326, imageSR: 4326, size: "800,782", format: "tiff", pixelType: "F32", noDataInterpretation: "esriNoDataMatchAny", interpolation: "RSP_BilinearInterpolation", f: "image" }).forEach(([k, v]) => u.searchParams.set(k, String(v)));
  await download(u.toString(), out);
}

await dem();
await osm();
