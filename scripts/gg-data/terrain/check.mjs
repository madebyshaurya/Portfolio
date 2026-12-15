// Spot heights straight from the cached DEMs (no grid): node check.mjs
import fs from "node:fs";
import { CACHE } from "./config.mjs";
const m = JSON.parse(fs.readFileSync(CACHE + "dem10m_n38w123.json", "utf8"));
const b = fs.readFileSync(CACHE + "dem10m_n38w123.f32");
const d = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
const at = (lat, lon) => {
  const c = Math.round((lon - m.west) / m.dlon - 0.5), r = Math.round((lat - m.north) / m.dlat - 0.5);
  if (c < 0 || r < 0 || c >= m.w || r >= m.h) return "outside the fetched window";
  let mx = -1e9;
  for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) mx = Math.max(mx, d[(r + j) * m.w + c + i]);
  return `${d[r * m.w + c].toFixed(1)} m (max within 20 m: ${mx.toFixed(1)})`;
};
for (const [n, lat, lon, expect] of [
  ["Alcatraz summit", 37.82665, -122.42295, "~41 (GNIS 41)"],
  ["Battery Spencer overlook", 37.82756, -122.4817, "142 (EPQS)"],
  ["Hawk Hill", 37.828552, -122.498775, "279-281"],
  ["Sutro Tower base", 37.755241, -122.452903, "254"],
  ["Twin Peaks south", 37.7524, -122.4475, "~282 summit"],
  ["Mt Davidson", 37.738264, -122.453304, "283"],
  ["Telegraph Hill (Coit)", 37.802377, -122.405834, "~89"],
  ["Mt Livermore", 37.8611, -122.4333, "240"],
]) console.log(n.padEnd(26), at(lat, lon), " expected", expect);
