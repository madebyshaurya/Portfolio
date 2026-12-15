// Shared settings for the terrain pipeline: the camera, the view wedge, and the
// imagery / mask levels. Every box is an axis-aligned rectangle in the scene's
// ENU frame (geo.ts), which is linear in lon/lat, so a lon/lat-aligned export
// from the USGS services lands exactly on it.
import { CAMERA_PRESETS, enuToLonLat, curvatureDrop, LANDMARKS, TOWERS } from "../../../src/components/goldengate/scene3d/geo.ts";

export { enuToLonLat, curvatureDrop, LANDMARKS, TOWERS };

export const HERE = new URL(".", import.meta.url).pathname;
export const CACHE = HERE + "cache/";
export const OUT = new URL("../../../public/gg/terrain/", import.meta.url).pathname;

/** both framings stand at the same eye point (geo.ts) */
export const CAM = CAMERA_PRESETS.desktop.position;

/**
 * Bearings covered by the view-optimised height grid. cameraFor() never looks
 * outside 100..188 deg (desktop at its 88 deg cap: 144 +- 44; phone 147.5 +- 27);
 * a few degrees of margin each side for shadows and the reflection pass.
 */
export const BEARING_MIN = 94;
export const BEARING_MAX = 194;
/** nearest and farthest ground distance from the eye (m) */
export const R_MIN = 1.2;
export const R_MAX = 46000;

/**
 * Imagery + land/water levels, finest first. gsd = metres per pixel.
 * box = [west, south, east, north] in ENU metres. maskScale: the land/water
 * distance field is stored at gsd * maskScale, sqrt-encoded out to maskMax m. Each covers the view wedge
 * out to the distance in `reach` (m); a fragment uses the finest level it is in.
 */
export const LEVELS = [
  { name: "l0", reach: 700, gsd: 0.6, maskScale: 2, maskMax: 80, box: [-460, 150, 440, 920] },
  { name: "l1", reach: 3000, gsd: 1.5, maskScale: 2, maskMax: 200, box: [-1010, -2140, 2740, 920] },
  { name: "l2", reach: 12000, gsd: 5, maskScale: 2, maskMax: 400, box: [-3200, -11140, 11740, 940] },
  { name: "l3", reach: 46000, gsd: 20, maskScale: 4, maskMax: 1500, box: [-11900, -45160, 45900, 960] },
];

export function levelSize(L) {
  return { w: Math.round((L.box[2] - L.box[0]) / L.gsd), h: Math.round((L.box[3] - L.box[1]) / L.gsd) };
}

/** lon/lat bbox (minLon, minLat, maxLon, maxLat) of an ENU box */
export function boxLonLat(box) {
  const a = enuToLonLat(box[0], box[1]);
  const b = enuToLonLat(box[2], box[3]);
  return [a.lon, a.lat, b.lon, b.lat];
}

/** rows of a NAIP export over a level's box with pixels square in degrees (fetch.mjs) */
export function naipRows(L) {
  const { w } = levelSize(L);
  const ll = boxLonLat(L.box);
  return Math.round(((ll[3] - ll[1]) / (ll[2] - ll[0])) * w);
}
