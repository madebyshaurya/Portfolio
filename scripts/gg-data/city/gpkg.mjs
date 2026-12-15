// Minimal GeoPackage reader for the BBBike OSM extract (node:sqlite, no deps).
import { DatabaseSync } from "node:sqlite";

/** parse an hstore-ish other_tags string: "k"=>"v","k2"=>"v2" */
export function parseTags(s) {
  const out = {};
  if (!s) return out;
  const re = /"((?:[^"\\]|\\.)*)"=>"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(s))) out[m[1]] = m[2].replace(/\\"/g, '"');
  return out;
}

/** GPKG geometry blob -> array of polygons, each an array of rings of [lon, lat] (lines become one-ring polygons) */
export function parseGeom(buf) {
  if (!buf) return [];
  const b = Buffer.from(buf);
  const flags = b[3];
  const env = (flags >> 1) & 7;
  const envLen = [0, 32, 48, 48, 64][env] ?? 0;
  let o = 8 + envLen;
  const polys = [];
  const read = () => {
    const le = b[o] === 1;
    o += 1;
    const u32 = () => { const v = le ? b.readUInt32LE(o) : b.readUInt32BE(o); o += 4; return v; };
    const f64 = () => { const v = le ? b.readDoubleLE(o) : b.readDoubleBE(o); o += 8; return v; };
    const type = u32() % 1000;
    const ring = () => { const n = u32(); const r = new Array(n); for (let i = 0; i < n; i++) r[i] = [f64(), f64()]; return r; };
    if (type === 1) { polys.push([[[f64(), f64()]]]); }
    else if (type === 3) { const nr = u32(); const rings = []; for (let i = 0; i < nr; i++) rings.push(ring()); polys.push(rings); }
    else if (type === 6) { const np = u32(); for (let i = 0; i < np; i++) read(); }
    else if (type === 2) { polys.push([ring()]); }
    else if (type === 5) { const nl = u32(); for (let i = 0; i < nl; i++) read(); }
    else throw new Error("wkb type " + type);
  };
  read();
  return polys;
}

export function openDb(path) {
  return new DatabaseSync(path, { readOnly: true });
}
