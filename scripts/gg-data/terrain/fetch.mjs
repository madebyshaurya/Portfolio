// Downloads the raw data into cache/ (skips anything already there):
// - USGS 3DEP 1 m DEM tiles x54y419 (UTM 10N): CA_SanFrancisco_B23 (2024, SF
//   side and the strait) and CA_NoCAL_Wildfires_B5b_2018 (Marin)
// - USGS 3DEP 1/3 arc-second (~10 m) DEM, windows of n38w123 and n38w122
//   (cloud-optimised GeoTIFFs, read with HTTP range requests)
// - USGS NAIP Plus orthoimagery (RGB and NIR) for every level in config.mjs,
//   exported in EPSG:4326 so it is pixel-aligned with the ENU frame
// All public domain (US federal).
import fs from "node:fs";
import { fromUrl } from "geotiff";
import { CACHE, LEVELS, levelSize, boxLonLat, naipRows } from "./config.mjs";

fs.mkdirSync(CACHE, { recursive: true });
const have = (f) => fs.existsSync(CACHE + f) && fs.statSync(CACHE + f).size > 1000;

async function download(url, file, tries = 4) {
  if (have(file)) return;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${res.status} ${url}`);
      fs.writeFileSync(CACHE + file, Buffer.from(await res.arrayBuffer()));
      console.log("got", file);
      return;
    } catch (e) {
      console.warn("retry", file, e.message);
      await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
    }
  }
  throw new Error("failed " + url);
}

const S3 = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation";
await download(`${S3}/1m/Projects/CA_SanFrancisco_B23/TIFF/USGS_1M_10_x54y419_CA_SanFrancisco_B23.tif`, "dem1m_x54y419.tif");
await download(`${S3}/1m/Projects/CA_NoCAL_Wildfires_B5b_2018/TIFF/USGS_1m_x54y419_CA_NoCAL_Wildfires_B5b_2018.tif`, "dem1m_x54y419_marin.tif");

// 10 m windows: everything the wedge reaches, read by range requests
const l3 = boxLonLat(LEVELS[LEVELS.length - 1].box);
for (const [tile, lonMin, lonMax] of [["n38w123", -123, -122], ["n38w122", -122, -121]]) {
  const file = `dem10m_${tile}.f32`;
  if (have(file)) continue;
  const west = Math.max(lonMin, l3[0] - 0.01), east = Math.min(lonMax, l3[2] + 0.01);
  if (east <= west) continue;
  const south = l3[1] - 0.01, north = l3[3] + 0.01;
  const tiff = await fromUrl(`${S3}/13/TIFF/current/${tile}/USGS_13_${tile}.tif`);
  const img = await tiff.getImage();
  const [ox, oy] = img.getOrigin();
  const [rx, ry] = img.getResolution();
  const c0 = Math.floor((west - ox) / rx), c1 = Math.ceil((east - ox) / rx);
  const r0 = Math.floor((north - oy) / ry), r1 = Math.ceil((south - oy) / ry);
  const ras = await img.readRasters({ window: [c0, r0, c1, r1], interleave: true });
  fs.writeFileSync(CACHE + file, Buffer.from(new Float32Array(ras).buffer));
  const meta = { w: c1 - c0, h: r1 - r0, west: ox + c0 * rx, north: oy + r0 * ry, dlon: rx, dlat: ry, nodata: img.getGDALNoData() };
  fs.writeFileSync(CACHE + file.replace(".f32", ".json"), JSON.stringify(meta));
  console.log("got", file, meta);
}

// NAIP: RGB and NIR per level. The image server only makes pixels that are
// square in the output SR (degrees here); asked for metre-square pixels it
// silently widens the latitude range by ~26 % instead (it reports the extent
// it used with f=json). So ask for degree-square pixels over exactly the
// box: `hq` rows, which build.mjs resamples to the level's `h`.
const NAIP = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage";
for (const L of LEVELS) {
  const { w } = levelSize(L);
  const ll = boxLonLat(L.box);
  const hq = naipRows(L);
  const bb = ll.map((v) => v.toFixed(7)).join(",");
  const q = `bbox=${bb}&bboxSR=4326&imageSR=4326&size=${w},${hq}&format=png&interpolation=RSP_BilinearInterpolation`;
  const meta = await (await fetch(`${NAIP}?${q}&f=json&bandIds=0,1,2`)).json();
  const e = meta.extent;
  const ty = (0.35 * (ll[3] - ll[1])) / hq;
  if (Math.abs(e.ymin - ll[1]) > ty || Math.abs(e.ymax - ll[3]) > ty || Math.abs(e.xmin - ll[0]) > (0.35 * (ll[2] - ll[0])) / w) throw new Error(`NAIP ${L.name}: extent ${JSON.stringify(e)} is not the box ${bb}`);
  await download(`${NAIP}?${q}&f=image&bandIds=0,1,2`, `naip_${L.name}_rgb_sq.png`);
  await download(`${NAIP}?${q}&f=image&bandIds=3`, `naip_${L.name}_nir_sq.png`);
}
console.log("fetch done");
