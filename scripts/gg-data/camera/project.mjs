// node project.mjs <outdir>  — prints screen positions of bridge key points and
// landmarks for each footer size, and writes one wireframe SVG per size.
import { writeFileSync, mkdirSync } from "node:fs";
import { cameraFor, projectEnu, TOWERS, BRIDGE_AXIS, bridgePoint, roadwayZ, LANDMARKS, curvatureDrop } from "../../../src/components/goldengate/scene3d/geo.ts";

const out = process.argv[2] || "./out";
mkdirSync(out, { recursive: true });
const SIZES = [["phone-390x488", 390, 488], ["phone-tall-360x600", 360, 600], ["tablet-768x640", 768, 640], ["laptop-1024x576", 1024, 576], ["desktop-1440x576", 1440, 576], ["desktop-1920x680", 1920, 680], ["wide-2560x680", 2560, 680]];
const half = BRIDGE_AXIS.span / 2, side = BRIDGE_AXIS.sideSpan, cs = BRIDGE_AXIS.cableSpacing / 2;
const cableZ = (s) => {
  const a = Math.abs(s);
  if (a <= half) return BRIDGE_AXIS.cableLow + (BRIDGE_AXIS.cableCrest - BRIDGE_AXIS.cableLow) * (s / half) ** 2;
  const t = Math.min(1, (a - half) / side);
  return BRIDGE_AXIS.cableCrest - (BRIDGE_AXIS.cableCrest - 70) * t - 25 * t * (1 - t);
};
const lines = [];
const seg = (pts, cls) => lines.push({ pts, cls });
for (const n of [-cs, cs]) {
  const c = [], r = [], tb = [];
  for (let s = -half - side; s <= half + side + 1; s += 15.24) { c.push(bridgePoint(s, n, cableZ(s))); r.push(bridgePoint(s, n, roadwayZ(s))); tb.push(bridgePoint(s, n, roadwayZ(s) - 7.6)); }
  seg(c, "cable"); seg(r, "deck"); seg(tb, "truss");
  for (let s = -half - side + 15.24; s < half + side; s += 15.24) seg([bridgePoint(s, n, roadwayZ(s)), bridgePoint(s, n, cableZ(s))], "susp");
}
for (const T of [TOWERS.north, TOWERS.south]) {
  const s = (T.enu[0] - BRIDGE_AXIS.centre[0]) * BRIDGE_AXIS.along[0] + (T.enu[1] - BRIDGE_AXIS.centre[1]) * BRIDGE_AXIS.along[1];
  for (const n of [-cs, cs]) seg([bridgePoint(s, n, 0), bridgePoint(s, n, T.top)], "tower");
  for (const z of [T.roadway + 7, 120, 160, 200, 225]) seg([bridgePoint(s, -cs, z), bridgePoint(s, cs, z)], "tower");
}
const pts = {
  "NT top": [...TOWERS.north.enu.slice(0, 2), 227.4], "NT road": [...TOWERS.north.enu.slice(0, 2), TOWERS.north.roadway], "NT base": TOWERS.north.enu,
  "ST top": [...TOWERS.south.enu.slice(0, 2), 227.4], "ST road": [...TOWERS.south.enu.slice(0, 2), TOWERS.south.roadway], "ST base": TOWERS.south.enu,
  "mid deck": bridgePoint(0, 0, roadwayZ(0)), "S anchor": bridgePoint(-half - side, 0, 70), "N anchor": bridgePoint(half + side, 0, 70),
};
const lmk = Object.fromEntries(Object.entries(LANDMARKS).filter(([k]) => !["batterySpencer", "hawkHill", "hawkHillLower", "slackerHill"].includes(k)));
const report = [];
for (const [name, W, H] of SIZES) {
  const cam = cameraFor(W, H);
  const P = (p) => { const q = projectEnu(cam, p); return q.depth > 1 ? [q.u * W, q.v * H] : null; };
  const fmt = (q) => (q.depth > 1 ? `(${(q.u * 100).toFixed(1)}%, ${(q.v * 100).toFixed(1)}%)` : "behind");
  report.push(`\n## ${name}  aspect ${cam.aspect.toFixed(3)}  yaw ${cam.yawDeg.toFixed(2)}  pitch ${cam.pitchDeg.toFixed(2)}  vFov ${cam.vFovDeg.toFixed(2)}  hFov ${cam.hFovDeg.toFixed(2)}  pos [${cam.position.map((v) => v.toFixed(1)).join(", ")}]`);
  for (const [k, p] of Object.entries(pts)) report.push(`  ${k.padEnd(10)} ${fmt(projectEnu(cam, p))}`);
  for (const [k, L] of Object.entries(lmk)) report.push(`  ${k.padEnd(22)} top ${fmt(projectEnu(cam, L.enu))}  dist ${(Math.hypot(L.enu[0] - cam.position[0], L.enu[1] - cam.position[1]) / 1000).toFixed(2)} km`);
  // sea horizon: dip below the horizontal at distance sqrt(2 h R)
  const hd = Math.sqrt(2 * cam.position[2] * 7.32e6);
  const hz = [];
  for (let b = cam.yawDeg - cam.hFovDeg; b <= cam.yawDeg + cam.hFovDeg; b += 1) { const d = [Math.sin(b * Math.PI / 180) * hd, Math.cos(b * Math.PI / 180) * hd]; const q = P([cam.position[0] + d[0], cam.position[1] + d[1], 0]); if (q) hz.push(q); }
  const col = { cable: "#c0362c", deck: "#e07a3a", truss: "#8a3a20", susp: "rgba(192,54,44,0.35)", tower: "#c0362c" };
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Helvetica" font-size="${W < 500 ? 8 : 11}"><rect width="${W}" height="${H}" fill="#0e1620"/>`;
  svg += `<rect y="${H / 2}" width="${W}" height="${H / 2}" fill="#0b1a22"/>`;
  svg += `<polyline points="${hz.map((q) => q.join(",")).join(" ")}" fill="none" stroke="#4a6a80" stroke-dasharray="4 4"/>`;
  for (const g of [1 / 3, 2 / 3]) svg += `<line x1="${W * g}" x2="${W * g}" y1="0" y2="${H}" stroke="#ffffff18"/><line y1="${H * g}" y2="${H * g}" x1="0" x2="${W}" stroke="#ffffff18"/>`;
  for (const l of lines) { const q = l.pts.map(P).filter(Boolean); if (q.length > 1) svg += `<polyline points="${q.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ")}" fill="none" stroke="${col[l.cls]}" stroke-width="${l.cls === "tower" ? 2 : 1}"/>`; }
  for (const [k, L] of Object.entries(lmk)) {
    const a = P([L.enu[0], L.enu[1], L.ground]), b = P(L.enu);
    if (!a || !b || b[0] < -50 || b[0] > W + 50) continue;
    svg += `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#9fd" stroke-width="1.5"/><circle cx="${b[0]}" cy="${b[1]}" r="2" fill="#9fd"/><text x="${b[0] + 3}" y="${b[1] - 4}" fill="#9fd">${k}</text>`;
  }
  svg += `<text x="6" y="${H - 6}" fill="#aaa">${name}  yaw ${cam.yawDeg.toFixed(1)} pitch ${cam.pitchDeg.toFixed(1)} vfov ${cam.vFovDeg.toFixed(1)} hfov ${cam.hFovDeg.toFixed(1)}  (dashed: sea horizon)</text></svg>`;
  writeFileSync(`${out}/camera-${name}.svg`, svg);
}
console.log(report.join("\n"));
writeFileSync(`${out}/camera-projections.txt`, report.join("\n") + "\n");
