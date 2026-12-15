// Dev check: draws public/gg/sketch/sketch.json through geo.ts cameraFor over a render screenshot.
// node --import ./hooks.mjs preview.mjs <render.png> <out.png> [cssW cssH]
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const sharp = createRequire(new URL("../../../package.json", import.meta.url))("sharp");
const geo = await import("../../../src/components/goldengate/scene3d/geo.ts");
const [renderPath, out, cw, ch] = process.argv.slice(2);
const meta = await sharp(renderPath).metadata();
const W = +(cw ?? meta.width), H = +(ch ?? meta.height);
const S = JSON.parse(readFileSync(new URL("../../../public/gg/sketch/sketch.json", import.meta.url), "utf8"));
const cam = geo.cameraFor(W, H);
const P = (x, y, z) => { const s = geo.projectEnu(cam, [x, y, z]); return s.depth > 1 ? `${(s.u * meta.width).toFixed(1)},${(s.v * meta.height).toFixed(1)}` : null; };
const poly = (flat, color, w) => { const pts = []; for (let i = 0; i < flat.length; i += 3) { const p = P(flat[i], flat[i + 1], flat[i + 2]); if (p) pts.push(p); } return pts.length > 1 ? `<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="${w}" stroke-opacity="0.9"/>` : ""; };
let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${meta.width}" height="${meta.height}">`;
if (!process.env.CITY) for (const l of S.edges) svg += poly(l.p, "#ff0000", 0.8);
for (const l of S.lines) svg += poly(l.p, l.k === "suspender" ? "#ff00ff" : "#ff6600", 0.7);
for (let i = 0; i < S.lamps.length; i += 6) svg += poly(S.lamps.slice(i, i + 6), "#00aa00", 0.7);
for (const l of S.ridges) svg += poly(l.p, "#0000ff", 0.9);
for (const l of S.coast) svg += poly(l.p, "#00ccff", 0.8);
for (const l of S.skyline) svg += poly(l.p, "#ffff00", 0.8);
for (const l of S.towers) svg += poly(l.p, "#ffff00", 0.8);
for (const l of S.boxes ?? []) svg += poly(l.p, "#ff0000", 0.6);
for (let i = 0; i < S.hatch.length; i += 7) svg += poly(S.hatch.slice(i, i + 6), `rgba(0,0,0,${S.hatch[i + 6] / 100})`, 0.8);
for (let i = 0; i < S.water.length; i += 7) svg += poly(S.water.slice(i, i + 6), "#004466", 0.6);
svg += "</svg>";
await sharp(renderPath).greyscale().linear(0.5, 128).composite([{ input: Buffer.from(svg) }]).png().toFile(out);
console.log("wrote", out);
