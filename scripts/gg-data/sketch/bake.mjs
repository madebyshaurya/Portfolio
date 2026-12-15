// Bakes the pencil sketch of the 3D scene into public/gg/sketch/sketch.json: 3D lines in ENU metres,
// already cut to what the overlook eye can see. Both framings (desktop and phone) look from the same
// eye at Battery Spencer, so what is hidden does not depend on the box size: the page only projects
// (src/components/goldengate/scene3d/sketch-lines.ts, through geo.ts cameraFor).
//
//   edges   : the bridge's own feature lines, from bridge.ts's meshes: creases (box edges, setbacks,
//             strut faces, piers, anchorages) and the silhouettes as seen from the eye
//   bridge  : bridge.ts's sketch polylines for what the meshes don't carry (cables, suspenders, the
//             truss lattice, the bracing, the deck chords), cut where the towers or the hills hide them
//   lamps   : the roadway light standards (post and head), near ones only
//   ridges  : the terrain's occluding contours (silhouettes) from the eye
//   coast   : the visible shoreline
//   skyline : the downtown skyline from the OSM buildings, where it clears the hills; plus `towers`,
//             the outline verticals of the tallest buildings
//   boxes   : the city's blocks, each one's visible top outline and outer walls, nearest first and cut
//             where a nearer block (or the skyline, or the bridge) is already drawn
//   hatch   : hachures, short fall-line strokes on the shaded slopes, with a tone
//   water   : sparse current lines on the visible water, east-west like the ebb through the Gate
//   scrub   : materials/scrub.ts's brush clumps for each terrain variant (it places them on the grid the
//             renderer loaded): base, card size, seed and the lowest visible part; outlined at runtime
//
// Visibility: a per-bearing prefix maximum of the terrain's elevation angle (the polar height grid
// from public/gg/terrain) plus an angular depth buffer of the bridge's meshes rasterised from the eye.
// Run: npm run bake  (Node >= 23; no dependencies; ~1 s). npm run preview -- <render.png> <out.png> draws the
// lines over a render screenshot of the same box, to check the registration without a browser.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const ROOT = new URL("../../../", import.meta.url);
const geo = await import("../../../src/components/goldengate/scene3d/geo.ts");
const { buildBridge } = await import("../../../src/components/goldengate/scene3d/bridge.ts");
const { decodePng16 } = await import("../../../src/components/goldengate/scene3d/terrain.ts");
const city = await import("../../../src/components/goldengate/scene3d/city.ts");
const { curvatureDrop, CAMERA_PRESETS } = geo;
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const t0 = performance.now();
const lap = (s) => console.log(`${s}: ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// ---- the eye and the terrain grid
const manifest = JSON.parse(readFileSync(new URL("public/gg/terrain/terrain.json", ROOT), "utf8"));
const hm = manifest.heights.desktop;
const png = readFileSync(new URL("public/gg/terrain/" + hm.file, ROOT));
const dec = await decodePng16(png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength));
const radii = [];
for (let r = hm.r0; r < hm.rMax; r *= Math.exp(r < hm.rSplit ? hm.k1 : hm.k2)) radii.push(r);
radii.push(hm.rMax);
const nT = dec.w, nR = Math.min(dec.h, radii.length);
const H = (i, j) => dec.data[i * nT + j] * hm.scale + hm.offset;
const eye = CAMERA_PRESETS.desktop.position;
if (Math.hypot(CAMERA_PRESETS.phone.position[0] - eye[0], CAMERA_PRESETS.phone.position[1] - eye[1]) > 0.5) throw new Error("the phone eye moved: bake per framing");
const te = manifest.eye ?? eye;
if (Math.hypot(te[0] - eye[0], te[1] - eye[1]) > 2) console.warn("terrain eye differs from the camera eye", te, eye);
const bearing = (j) => hm.bearingMin + j * hm.dTheta;
const enuAt = (b, r, z) => [te[0] + r * Math.sin(b * D2R), te[1] + r * Math.cos(b * D2R), z];
const tanE = (r, z) => (z - curvatureDrop(r) - eye[2]) / r;
const zAt = (i, j) => Math.max(H(i, j), 0);
// prefix maximum of the elevation tangent along each bearing column
const PM = new Float32Array(nT * nR);
const E = new Float32Array(nT * nR);
for (let j = 0; j < nT; j++) {
  let m = -Infinity;
  for (let i = 0; i < nR; i++) {
    const e = tanE(radii[i], zAt(i, j));
    E[j * nR + i] = e;
    if (radii[i] >= 6) m = Math.max(m, e);
    PM[j * nR + i] = m;
  }
}
// index of the last radius below r
const rIndex = (r) => {
  let lo = 0, hi = nR - 1;
  if (r <= radii[0]) return -1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (radii[mid] < r) lo = mid;
    else hi = mid;
  }
  return radii[hi] < r ? hi : lo;
};
/** the hills stand between the eye and p (ENU) */
function terrainHides(p, slack = 0.00035) {
  const dx = p[0] - eye[0], dy = p[1] - eye[1];
  const r = Math.hypot(dx, dy);
  if (r < 8) return false;
  const b = (Math.atan2(dx, dy) * R2D + 360) % 360;
  const j = Math.round((b - hm.bearingMin) / hm.dTheta);
  if (j < 0 || j >= nT) return false;
  const i = rIndex(r * 0.985 - 4);
  if (i < 0) return false;
  return PM[j * nR + i] > tanE(r, p[2]) + slack;
}
lap("terrain");

// ---- the bridge: meshes in the eye's angular depth buffer
const bridge = buildBridge({ viewer: eye });
const RES = 0.025; // deg per cell
const B0 = 95, B1 = 200, EL0 = -45, EL1 = 30;
const NB = Math.ceil((B1 - B0) / RES), NE = Math.ceil((EL1 - EL0) / RES);
const depth = new Float32Array(NB * NE).fill(Infinity);
const sph = (p) => {
  const dx = p[0] - eye[0], dy = p[1] - eye[1], dz = p[2] - eye[2] - curvatureDrop(Math.hypot(p[0] - eye[0], p[1] - eye[1]));
  const hz = Math.hypot(dx, dy);
  return [(Math.atan2(dx, dy) * R2D + 360) % 360, Math.atan2(dz, hz) * R2D, Math.hypot(hz, dz)];
};
const meshTris = (g) => {
  const pos = g.attributes.position.array;
  const idx = g.index ? g.index.array : null;
  const n = idx ? idx.length : pos.length / 3;
  const V = (k) => {
    const v = idx ? idx[k] : k;
    return [pos[3 * v], -pos[3 * v + 2], pos[3 * v + 1]]; // three -> ENU
  };
  const out = [];
  for (let k = 0; k + 2 < n; k += 3) out.push([V(k), V(k + 1), V(k + 2)]);
  return out;
};
function raster(tri) {
  const s = tri.map(sph);
  const [a, b, c] = s;
  const minB = Math.min(a[0], b[0], c[0]), maxB = Math.max(a[0], b[0], c[0]);
  const minE = Math.min(a[1], b[1], c[1]), maxE = Math.max(a[1], b[1], c[1]);
  if (maxB - minB > 60) return;
  const i0 = Math.max(0, Math.floor((minB - B0) / RES)), i1 = Math.min(NB - 1, Math.ceil((maxB - B0) / RES));
  const k0 = Math.max(0, Math.floor((minE - EL0) / RES)), k1 = Math.min(NE - 1, Math.ceil((maxE - EL0) / RES));
  const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  if (Math.abs(det) < 1e-12) return;
  for (let k = k0; k <= k1; k++) {
    const y = EL0 + (k + 0.5) * RES;
    for (let i = i0; i <= i1; i++) {
      const x = B0 + (i + 0.5) * RES;
      const w1 = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / det;
      const w2 = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det;
      const w0 = 1 - w1 - w2;
      const eps = -0.02;
      if (w0 < eps || w1 < eps || w2 < eps) continue;
      const d = w0 * a[2] + w1 * b[2] + w2 * c[2];
      const o = k * NB + i;
      if (d < depth[o]) depth[o] = d;
    }
  }
}
for (const slot of ["paint", "asphalt", "concrete", "walkway", "steelDark"]) for (const t of meshTris(bridge.meshes[slot])) raster(t);
lap("bridge depth");
/** the bridge stands between the eye and p */
function bridgeHides(p) {
  const [b, e, d] = sph(p);
  const i = Math.floor((b - B0) / RES), k = Math.floor((e - EL0) / RES);
  if (i < 0 || i >= NB || k < 0 || k >= NE) return false;
  return d > depth[k * NB + i] + 0.9 + 0.006 * d;
}
const hides = (p) => terrainHides(p) || bridgeHides(p);

/** densify a 3D polyline to ~maxDeg of arc per step and split it where it is hidden */
function visibleRuns(pts, maxDeg = 0.04, test = hides, minDeg = 0.12) {
  const runs = [];
  let cur = [];
  let arc = 0;
  const flush = () => {
    if (cur.length >= 2 && arc >= minDeg) runs.push(cur);
    cur = [];
    arc = 0;
  };
  let prevS = null;
  const push = (q, s) => {
    if (test(q)) {
      prevS = null;
      return flush();
    }
    if (prevS) arc += Math.hypot(s[0] - prevS[0], s[1] - prevS[1]);
    prevS = s;
    cur.push(q);
  };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const sa = sph(a), sb = sph(b);
    const n = Math.min(400, Math.max(1, Math.ceil(Math.hypot(sb[0] - sa[0], sb[1] - sa[1]) / maxDeg)));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      push(q, k === 0 ? sa : sph(q));
    }
  }
  const last = pts[pts.length - 1];
  push(last, sph(last));
  flush();
  return runs;
}

/** drop the in-between points of nearly straight stretches (angular tolerance, deg) */
function thin(pts, tol = 0.012) {
  if (pts.length < 3) return pts;
  const s = pts.map(sph);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop();
    let md = 0, mi = -1;
    const [ax, ay] = s[a], [bx, by] = s[b];
    const L = Math.hypot(bx - ax, by - ay) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (ay - s[i][1]) - (ax - s[i][0]) * (by - ay)) / L;
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (md > tol) {
      keep[mi] = 1;
      st.push([a, mi], [mi, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}
const q1 = (v) => Math.round(v * 10) / 10;
// decimetres near the eye, whole metres past 1.5 km (under 0.04 deg either way)
const qp = (p) => (Math.hypot(p[0] - eye[0], p[1] - eye[1]) > 1500 ? p.map(Math.round) : p.map(q1));
const flatP = (pts) => pts.flatMap(qp);
const arcOf = (pts) => {
  let a = 0;
  for (let i = 1; i < pts.length; i++) {
    const s0 = sph(pts[i - 1]), s1 = sph(pts[i]);
    a += Math.hypot(s1[0] - s0[0], s1[1] - s0[1]);
  }
  return a;
};
const distOf = (pts) => {
  const m = pts[pts.length >> 1];
  return Math.round(Math.hypot(m[0] - eye[0], m[1] - eye[1], m[2] - eye[2]));
};

// ---- the bridge's feature edges: creases and silhouettes of the painted steel and the concrete
function featureEdges(g, creaseDeg) {
  const tris = meshTris(g);
  const key = (p) => `${Math.round(p[0] * 50)},${Math.round(p[1] * 50)},${Math.round(p[2] * 50)}`;
  const vid = new Map();
  const verts = [];
  const id = (p) => {
    const k = key(p);
    let v = vid.get(k);
    if (v === undefined) {
      v = verts.length;
      verts.push(p);
      vid.set(k, v);
    }
    return v;
  };
  const edges = new Map();
  for (const t of tris) {
    const ids = t.map(id);
    if (ids[0] === ids[1] || ids[1] === ids[2] || ids[0] === ids[2]) continue;
    const u = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]];
    const v = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n);
    if (l < 1e-9) continue;
    const nn = n.map((x) => x / l);
    const c = [(t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3, (t[0][2] + t[1][2] + t[2][2]) / 3];
    const front = (eye[0] - c[0]) * nn[0] + (eye[1] - c[1]) * nn[1] + (eye[2] - c[2]) * nn[2] > 0;
    for (let k = 0; k < 3; k++) {
      const a = ids[k], b = ids[(k + 1) % 3];
      const ek = a < b ? `${a}_${b}` : `${b}_${a}`;
      let e = edges.get(ek);
      if (!e) edges.set(ek, (e = { a: Math.min(a, b), b: Math.max(a, b), f: [] }));
      e.f.push({ n: nn, front });
    }
  }
  const cosC = Math.cos(creaseDeg * D2R);
  const out = [];
  for (const e of edges.values()) {
    let keep = 0;
    if (e.f.length === 1) keep = e.f[0].front ? 0.8 : 0;
    else {
      const anyFront = e.f.some((f) => f.front);
      if (!anyFront) continue;
      if (e.f.some((f) => !f.front)) keep = 1; // silhouette
      else {
        const [f0, f1] = e.f;
        const c = f0.n[0] * f1.n[0] + f0.n[1] * f1.n[1] + f0.n[2] * f1.n[2];
        if (c < cosC) keep = 0.45 + 0.35 * Math.min(1, (cosC - c) / cosC);
      }
    }
    if (keep) out.push([e.a, e.b, keep]);
  }
  // chain edges that continue each other in nearly the same direction
  const adj = new Map();
  out.forEach(([a, b], i) => {
    for (const v of [a, b]) {
      if (!adj.has(v)) adj.set(v, []);
      adj.get(v).push(i);
    }
  });
  const used = new Uint8Array(out.length);
  const dir = (a, b) => {
    const p = verts[a], q = verts[b];
    const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const l = Math.hypot(...d) || 1;
    return d.map((x) => x / l);
  };
  const chains = [];
  let chainK = 0;
  const extend = (chain, end) => {
    for (;;) {
      const v = chain[chain.length - 1];
      const prev = chain[chain.length - 2];
      const d0 = dir(prev, v);
      let best = -1, bc = Math.cos(10 * D2R);
      for (const ei of adj.get(v) ?? []) {
        if (used[ei]) continue;
        const [a, b, k] = out[ei];
        if (Math.abs(k - out[chainK][2]) > 0.3) continue;
        const w = a === v ? b : a;
        const d1 = dir(v, w);
        const c = d0[0] * d1[0] + d0[1] * d1[1] + d0[2] * d1[2];
        if (c > bc) {
          bc = c;
          best = ei;
        }
      }
      if (best < 0) return;
      used[best] = 1;
      const [a, b] = out[best];
      chain.push(a === v ? b : a);
    }
    void end;
  };
  // silhouettes first, so the outline chains are the long ones
  const order = out.map((_, i) => i).sort((p, q) => out[q][2] - out[p][2]);
  for (const i of order) {
    if (used[i]) continue;
    const [a, b, k] = out[i];
    chainK = i;
    used[i] = 1;
    const fwd = [a, b];
    extend(fwd);
    const back = [b, a];
    extend(back);
    const ids = back.reverse().concat(fwd.slice(2));
    chains.push({ k, pts: ids.map((v) => verts[v]) });
  }
  return chains;
}
// a silhouette only outlines when there is something far behind it (sky, water, hills); a rib's or a
// cell's fold has its own steel right behind, and is drawn as lightly as a crease
const depthAt = (b, e) => {
  const i = Math.floor((b - B0) / RES), k = Math.floor((e - EL0) / RES);
  return i < 0 || i >= NB || k < 0 || k >= NE ? Infinity : depth[k * NB + i];
};
function outlines(run) {
  for (const f of [0.25, 0.5, 0.75]) {
    const m = Math.min(run.length - 2, Math.max(0, Math.floor(f * (run.length - 1))));
    const a = sph(run[m]), b = sph(run[m + 1]);
    let tb = b[0] - a[0], te = b[1] - a[1];
    const tl = Math.hypot(tb, te) || 1;
    tb /= tl;
    te /= tl;
    const d = (a[2] + b[2]) / 2;
    for (const sgn of [-1, 1]) {
      const o = 0.09 * sgn;
      if (depthAt((a[0] + b[0]) / 2 - te * o, (a[1] + b[1]) / 2 + tb * o) > d + 3 + 0.01 * d) return true;
    }
  }
  return false;
}
const cand = [];
for (const [slot, crease, w] of [["paint", 40, 1], ["concrete", 40, 0.7]]) {
  for (const ch of featureEdges(bridge.meshes[slot], crease)) {
    for (const run of visibleRuns(ch.pts, 0.03, hides, 0.18)) {
      const k = ch.k === 1 && !outlines(run) ? 0.62 : ch.k;
      cand.push({ kind: "edge", w: w * k, pri: w * k, run });
    }
  }
}

// ---- bridge.ts's own lines for the wires and the deck
const wireKinds = new Set(["cable", "suspender", "truss", "bracing", "deck", "approach"]);
const PRI = { cable: 0.95, deck: 0.7, approach: 0.5, bracing: 0.62, truss: 0.4, suspender: 0.3 };
for (const l of bridge.sketch) {
  if (!wireKinds.has(l.kind)) continue;
  for (const run of visibleRuns(l.points, 0.03, hides, l.kind === "suspender" ? 0.25 : 0.15)) cand.push({ kind: l.kind, w: l.weight, o: l.order, pri: PRI[l.kind], run });
}
// one line per place: walk the candidates strongest first over an angular occupancy grid (0.05 deg,
// ~0.9 px on the desktop footer) and keep only the stretches nobody has drawn yet
const OR = 0.05;
const ONB = Math.ceil((B1 - B0) / OR), ONE = Math.ceil((EL1 - EL0) / OR);
const occ = new Uint8Array(ONB * ONE);
const cellOf = (s) => {
  const i = Math.floor((s[0] - B0) / OR), k = Math.floor((s[1] - EL0) / OR);
  return i < 0 || i >= ONB || k < 0 || k >= ONE ? -1 : k * ONB + i;
};
const taken = (c, rad) => {
  if (c < 0) return false;
  for (let dk = -rad; dk <= rad; dk++) for (let di = -rad; di <= rad; di++) if (occ[c + dk * ONB + di]) return true;
  return false;
};
const edges = [];
const lines = [];
cand.sort((a, b) => b.pri - a.pri);
for (const c of cand) {
  // resample at 0.025 deg
  const S = [];
  for (let i = 0; i < c.run.length - 1; i++) {
    const a = c.run[i], b = c.run[i + 1];
    const sa = sph(a), sb = sph(b);
    const n = Math.max(1, Math.ceil(Math.hypot(sb[0] - sa[0], sb[1] - sa[1]) / 0.025));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      S.push({ q, c: cellOf(sph(q)) });
    }
  }
  const last = c.run[c.run.length - 1];
  S.push({ q: last, c: cellOf(sph(last)) });
  // the cells' own creases (the leg cells, the strut ribs) get more room than the outlines
  const rad = c.kind === "edge" && c.w < 0.9 ? 2 : 1;
  const free = S.map((s) => !taken(s.c, rad));
  const subs = [];
  let cur = [];
  const flush = () => {
    if (cur.length >= 2 && cur.length * 0.025 >= (c.kind === "suspender" ? 0.25 : 0.15)) subs.push(cur);
    cur = [];
  };
  S.forEach((s, i) => (free[i] ? cur.push(s) : flush()));
  flush();
  for (const sub of subs) {
    for (const s of sub) if (s.c >= 0) occ[s.c] = 1;
    const pts = thin(sub.map((s) => s.q), 0.004);
    const d = distOf(pts);
    if (c.kind === "edge") edges.push({ w: Math.round(c.w * 100) / 100, d, p: flatP(pts) });
    else lines.push({ k: c.kind, w: c.w, o: c.o, d, p: flatP(pts) });
  }
}
lap(`edges ${edges.length}`);
// the light standards: a post up from the sidewalk to a short davit arm, only where they read (< 900 m)
const lamps = [];
for (const L of bridge.lights) {
  if (L.kind !== "roadway") continue;
  const p = L.position;
  const r = Math.hypot(p[0] - eye[0], p[1] - eye[1]);
  if (r > 900) continue;
  const foot = [p[0], p[1], p[2] - 7.4];
  const run = visibleRuns([foot, p], 0.03, hides, 0.15);
  for (const rr of run) lamps.push(...flatP([rr[0], rr[rr.length - 1]]));
}
lap(`lines ${lines.length}, lamps ${lamps.length / 6}`);

// ---- terrain: silhouettes and coast crossings per column
const cols = [];
for (let j = 0; j < nT; j++) {
  const sil = [], coast = [];
  let M = -Infinity;
  for (let i = 0; i < nR; i++) {
    const r = radii[i];
    if (r < 6) continue;
    const e = E[j * nR + i];
    const vis = e >= M;
    if (i > 0 && vis && radii[i - 1] >= 6) {
      const land = zAt(i, j) > 0.6, landPrev = zAt(i - 1, j) > 0.6;
      if (land !== landPrev && r > 40) coast.push([r, 0]);
    }
    if (vis) M = e;
    if (vis && i + 1 < nR && E[j * nR + i + 1] < e) {
      let k = i + 1;
      let lo = e;
      while (k < nR && E[j * nR + k] < e) {
        lo = Math.min(lo, E[j * nR + k]);
        k++;
      }
      const hiddenTo = k < nR ? radii[k] : Infinity;
      if ((hiddenTo / r > 1.25 && e - lo > 0.0012) || (k >= nR && r > 30)) sil.push([r, e, zAt(i, j)]);
    }
  }
  cols.push({ b: bearing(j), sil, coast });
}
function chain(get, tolR, tolE) {
  const out = [];
  let open = [];
  for (let j = 0; j < cols.length; j++) {
    const pts = get(cols[j]);
    const used = new Set();
    const next = [];
    for (const c of open) {
      const [r0, e0] = c.last;
      let best = -1, bd = Infinity;
      pts.forEach((p, k) => {
        if (used.has(k)) return;
        const dr = Math.abs(Math.log(p[0] / r0));
        const de = Math.abs(p[1] - e0);
        if (dr < tolR && de < tolE) {
          const d = dr / tolR + de / tolE;
          if (d < bd) {
            bd = d;
            best = k;
          }
        }
      });
      if (best >= 0) {
        used.add(best);
        c.pts.push(enuAt(cols[j].b, pts[best][0], pts[best][2]));
        c.last = pts[best];
        next.push(c);
      } else out.push(c);
    }
    pts.forEach((p, k) => {
      if (!used.has(k)) next.push({ pts: [enuAt(cols[j].b, p[0], p[2])], last: p });
    });
    open = next;
  }
  return out.concat(open).map((c) => c.pts);
}
const onGround = (p) => bridgeHides(p);
const ridges = [];
for (const c of chain((c) => c.sil, 0.12, 0.006)) {
  if (c.length < 5) continue;
  for (const run of visibleRuns(c, 0.08, onGround, 0.3)) ridges.push({ d: distOf(run), p: flatP(thin(run, 0.01)) });
}
const coast = [];
for (const c of chain((c) => c.coast.map(([r]) => [r, tanE(r, 0), 0]), 0.08, 0.004)) {
  if (c.length < 6) continue;
  for (const run of visibleRuns(c, 0.08, onGround, 0.3)) coast.push({ d: distOf(run), p: flatP(thin(run, 0.008)) });
}
lap(`ridges ${ridges.length}, coast ${coast.length}`);

// ---- hachures on the shaded slopes: a low sun from the south-west, as a draughtsman lights a view
const sun = (() => {
  const az = 215 * D2R, alt = 32 * D2R;
  return [Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt)];
})();
let seed = 1937;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const hatch = [];
{
  const dB = 0.3, dE = 0.26;
  for (let b = hm.bearingMin + 0.2; b < hm.bearingMin + (nT - 1) * hm.dTheta - 0.2; b += dB) {
    // along each bearing, the visible ground, one hachure per dE of elevation angle
    const j = Math.round((b - hm.bearingMin) / hm.dTheta);
    let lastE = -Infinity;
    let M = -Infinity;
    for (let i = 1; i < nR - 1; i++) {
      const r = radii[i];
      if (r < 12) continue;
      const e = E[j * nR + i];
      const vis = e >= M;
      if (vis) M = e;
      if (!vis || r > 26000) continue;
      const z = zAt(i, j);
      if (z < 1.5) continue;
      const eDeg = Math.atan(e) * R2D;
      if (eDeg - lastE < dE * (0.75 + 0.5 * rnd())) continue;
      // normal from the polar neighbours
      const bb = b + (rnd() - 0.5) * dB * 0.8;
      const p = enuAt(bb, r, z);
      const jl = Math.max(0, j - 1), jr = Math.min(nT - 1, j + 1);
      const pl = enuAt(bearing(jl), r, zAt(i, jl)), pr = enuAt(bearing(jr), r, zAt(i, jr));
      const pn = enuAt(b, radii[i + 1], zAt(i + 1, j)), pf = enuAt(b, radii[i - 1], zAt(i - 1, j));
      const u = [pr[0] - pl[0], pr[1] - pl[1], pr[2] - pl[2]];
      const v = [pn[0] - pf[0], pn[1] - pf[1], pn[2] - pf[2]];
      let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (n[2] < 0) n = n.map((x) => -x);
      const nl = Math.hypot(...n) || 1;
      n = n.map((x) => x / nl);
      const lit = Math.max(0, n[0] * sun[0] + n[1] * sun[1] + n[2] * sun[2]);
      const slope = Math.sqrt(Math.max(0, 1 - n[2] * n[2]));
      const shade = Math.min(1, Math.max(0, (0.78 - lit) / 0.7)) * (0.35 + 0.65 * Math.min(1, slope * 2.2));
      lastE = eDeg;
      if (rnd() > shade * 1.25) continue;
      // fall line: steepest descent, horizontal part along -grad, scaled to ~0.55 deg of arc
      let g = [n[0], n[1]];
      const gl = Math.hypot(g[0], g[1]);
      if (gl < 0.04) g = [Math.sin((b + 90) * D2R), Math.cos((b + 90) * D2R)];
      else g = [g[0] / gl, g[1] / gl];
      const dz = -(gl / Math.max(0.2, n[2]));
      const L = r * 0.0095 * (0.7 + 0.6 * rnd());
      let q = [p[0] + g[0] * L, p[1] + g[1] * L, p[2] + Math.max(-L * 3, dz * L)];
      const sp = sph(p), sq = sph(q);
      const arc = Math.hypot(sq[0] - sp[0], sq[1] - sp[1]);
      const want = 0.32 + 0.3 * rnd();
      if (arc > 1e-6) {
        const k = want / arc;
        q = [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k];
      }
      if (hides(p) || hides(q)) continue;
      hatch.push(...qp(p), ...qp(q), Math.round(shade * 100));
    }
  }
}
lap(`hatch ${hatch.length / 7}`);

// ---- water: sparse current lines, east-west at sea level, where the water is in view
const water = [];
{
  for (let n = 0; n < 9000 && water.length < 300 * 7; n++) {
    const b = hm.bearingMin + rnd() * (nT - 1) * hm.dTheta;
    const r = Math.exp(Math.log(60) + rnd() * (Math.log(9000) - Math.log(60)));
    const p = enuAt(b, r, 0);
    const j = Math.round((b - hm.bearingMin) / hm.dTheta);
    const i = rIndex(r);
    if (i < 1 || zAt(i, j) > 0.3 || zAt(i + 1, j) > 0.3) continue;
    if (hides(p)) continue;
    const L = r * (0.025 + 0.035 * rnd());
    const a = [p[0] - L / 2, p[1], 0], c = [p[0] + L / 2, p[1], 0];
    if (hides(a) || hides(c)) continue;
    water.push(...qp(a), ...qp(c), Math.round(rnd() * 100));
  }
}
lap(`water ${water.length / 7}`);

// ---- the downtown skyline: the buildings' angular tops over a fine bearing grid, where they clear the hills
const buf = readFileSync(new URL("public/gg/city/city-desktop.bin", ROOT));
const cd = city.parseCity(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "desktop");
const SB0 = 100, SB1 = 190, SDB = 0.03;
const NS = Math.round((SB1 - SB0) / SDB);
const sky = Array.from({ length: NS }, () => ({ e: -Infinity, r: 0, z: 0 }));
const blds = [];
const addBox = (x, y, rad, top) => {
  const dx = x - eye[0], dy = y - eye[1];
  const r = Math.hypot(dx, dy);
  if (r < 1500 || r > 20000) return;
  const b = (Math.atan2(dx, dy) * R2D + 360) % 360;
  const half = Math.atan(rad / r) * R2D;
  const e = tanE(r, top);
  blds.push({ b, half, r, top, e });
  for (let k = Math.max(0, Math.floor((b - half - SB0) / SDB)); k <= Math.min(NS - 1, Math.ceil((b + half - SB0) / SDB)); k++) {
    if (e > sky[k].e) sky[k] = { e, r, z: top };
  }
};
for (let i = 0; i < cd.rects.count; i++) {
  if (cd.rects.height[i] < 22) continue;
  addBox(cd.rects.cx[i], cd.rects.cy[i], Math.min(cd.rects.halfLength[i], cd.rects.halfWidth[i]) * 1.2, cd.rects.ground[i] + cd.rects.height[i]);
}
for (let i = 0; i < cd.polys.count; i++) {
  const a = cd.polys.start[i], b = cd.polys.start[i + 1];
  if (cd.polys.top[i] - cd.polys.ground[i] < 22) continue;
  let cx = 0, cy = 0, n = 0;
  for (let v = a; v < b; v++) {
    cx += cd.polys.verts[2 * v];
    cy += cd.polys.verts[2 * v + 1];
    n++;
  }
  cx /= n;
  cy /= n;
  let rad = 0;
  for (let v = a; v < b; v++) rad = Math.max(rad, Math.hypot(cd.polys.verts[2 * v] - cx, cd.polys.verts[2 * v + 1] - cy));
  addBox(cx, cy, rad * 0.8, cd.polys.top[i]);
}
const hillTanAt = (b, r) => {
  const j = Math.round((b - hm.bearingMin) / hm.dTheta);
  if (j < 0 || j >= nT) return -Infinity;
  const i = rIndex(r * 0.985 - 4);
  return i < 0 ? -Infinity : PM[j * nR + i];
};
const skyline = [];
let run = [];
for (let k = 0; k < NS; k++) {
  const s = sky[k];
  const b = SB0 + (k + 0.5) * SDB;
  const ok = s.e > -Infinity && s.e > hillTanAt(b, s.r) + 0.0004 && !bridgeHides(enuAt(b, s.r, s.z));
  if (ok) run.push([b, s.r, s.e, s.z]);
  if ((!ok || k === NS - 1) && run.length) {
    if (run.length >= 3) {
      const pts = [];
      for (let i = 0; i < run.length; i++) {
        if (i > 0 && Math.abs(run[i][2] - run[i - 1][2]) > 1e-6) pts.push([run[i][0], run[i - 1][1], run[i - 1][2], run[i - 1][3]]);
        pts.push(run[i]);
      }
      const s2 = pts.filter((p, i) => i === 0 || i === pts.length - 1 || !(Math.abs(p[2] - pts[i - 1][2]) < 1e-7 && Math.abs(p[2] - pts[i + 1][2]) < 1e-7));
      skyline.push({ d: Math.round(run[run.length >> 1][1]), p: flatP(s2.map(([b2, r2, , z2]) => enuAt(b2, r2, z2))) });
    }
    run = [];
  }
}
// the tallest towers' sides: verticals from the top down to where the hills (or the bridge) take them
const towers = [];
{
  const tall = blds.filter((t) => t.top > 70).sort((a, b) => b.top - a.top);
  const taken = [];
  for (const t of tall) {
    if (taken.some((u) => Math.abs(u - t.b) < 0.12)) continue;
    taken.push(t.b);
    for (const side of [-1, 1]) {
      const bb = t.b + side * t.half;
      const top = enuAt(bb, t.r, t.top);
      const foot = enuAt(bb, t.r, Math.max(0, t.top - 140));
      for (const rr of visibleRuns([top, foot], 0.02, hides, 0.12)) towers.push({ d: Math.round(t.r), p: flatP([rr[0], rr[rr.length - 1]]) });
    }
    if (taken.length >= 40) break;
  }
}
lap(`skyline ${skyline.length}, towers ${towers.length}`);

// ---- the city's blocks: each building's visible top outline (the far corner to the near corner to the
// other far corner) and its two outer walls a little way down, nearest first; a far block is drawn
// only where nothing nearer (or the skyline, or the bridge) already is: a cheap hidden-line pass
const markLine = (flat) => {
  for (let i = 0; i + 5 < flat.length; i += 3) {
    const a = sph(flat.slice(i, i + 3)), b = sph(flat.slice(i + 3, i + 6));
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.025));
    for (let k = 0; k <= n; k++) {
      const c = cellOf([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
      if (c >= 0) occ[c] = 1;
    }
  }
};
for (const l of skyline) markLine(l.p);
for (const l of towers) markLine(l.p);
const boxes = [];
{
  const list = [];
  const add = (corners, ground, top) => {
    let cx = 0, cy = 0;
    for (const [x, y] of corners) {
      cx += x;
      cy += y;
    }
    cx /= corners.length;
    cy /= corners.length;
    const r = Math.hypot(cx - eye[0], cy - eye[1]);
    if (r < 1800 || r > 13000) return;
    // the angular size has to be worth a pencil: 0.12 deg (~2 px on the desktop footer)
    const hgt = top - ground;
    if (Math.atan(hgt / r) * R2D < 0.16) return;
    const bOf = ([x, y]) => (Math.atan2(x - eye[0], y - eye[1]) * R2D + 360) % 360;
    let lo = corners[0], hi = corners[0], nearest = corners[0];
    for (const c of corners) {
      if (bOf(c) < bOf(lo)) lo = c;
      if (bOf(c) > bOf(hi)) hi = c;
      if (Math.hypot(c[0] - eye[0], c[1] - eye[1]) < Math.hypot(nearest[0] - eye[0], nearest[1] - eye[1])) nearest = c;
    }
    if (bOf(hi) - bOf(lo) < 0.1) return;
    const down = Math.max(ground, top - Math.min(30, hgt));
    const pts = [[lo[0], lo[1], down], [lo[0], lo[1], top]];
    if (nearest !== lo && nearest !== hi) pts.push([nearest[0], nearest[1], top]);
    pts.push([hi[0], hi[1], top], [hi[0], hi[1], down]);
    list.push({ r, pts });
  };
  const R = cd.rects;
  for (let i = 0; i < R.count; i++) {
    if (R.height[i] < 10) continue;
    const c = Math.cos(R.angle[i]), sn = Math.sin(R.angle[i]);
    const L = R.halfLength[i], W = R.halfWidth[i];
    const corners = [
      [R.cx[i] + c * L - sn * W, R.cy[i] + sn * L + c * W],
      [R.cx[i] - c * L - sn * W, R.cy[i] - sn * L + c * W],
      [R.cx[i] - c * L + sn * W, R.cy[i] - sn * L - c * W],
      [R.cx[i] + c * L + sn * W, R.cy[i] + sn * L - c * W],
    ];
    add(corners, R.ground[i], R.ground[i] + R.height[i]);
  }
  const Pp = cd.polys;
  for (let i = 0; i < Pp.count; i++) {
    if (Pp.top[i] - Pp.ground[i] < 10) continue;
    const corners = [];
    for (let v = Pp.start[i]; v < Pp.start[i + 1]; v++) corners.push([Pp.verts[2 * v], Pp.verts[2 * v + 1]]);
    if (corners.length >= 3) add(corners, Pp.ground[i], Pp.top[i]);
  }
  list.sort((a, b) => a.r - b.r);
  for (const bx of list) {
    for (const run of visibleRuns(bx.pts, 0.02, hides, 0.08)) {
      // only the stretches no nearer block has claimed
      const S = [];
      for (let i = 0; i < run.length - 1; i++) {
        const a = run[i], b = run[i + 1];
        const sa = sph(a), sb = sph(b);
        const n = Math.max(1, Math.ceil(Math.hypot(sb[0] - sa[0], sb[1] - sa[1]) / 0.025));
        for (let k = 0; k < n; k++) {
          const t = k / n;
          const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
          S.push({ q, c: cellOf(sph(q)) });
        }
      }
      const last = run[run.length - 1];
      S.push({ q: last, c: cellOf(sph(last)) });
      const free = S.map((x) => !taken(x.c, 1));
      let cur = [];
      const out = [];
      const flush = () => {
        if (cur.length >= 3) out.push(cur);
        cur = [];
      };
      S.forEach((x, i) => (free[i] ? cur.push(x) : flush()));
      flush();
      for (const sub of out) {
        for (const x of sub) if (x.c >= 0) occ[x.c] = 1;
        boxes.push({ d: Math.round(bx.r), p: flatP(thin(sub.map((x) => x.q), 0.004)) });
      }
    }
  }
}
lap(`boxes ${boxes.length}`);

// ---- the brush on the brow and the Lime Point ridge: materials/scrub.ts places it from the terrain the
// renderer loaded (the desktop or the phone grid), so bake it for both with the same height sampler
const { createScrub } = await import("../../../src/components/goldengate/scene3d/materials/scrub.ts");
function heightSampler(meta, data) {
  const rr = [];
  for (let r = meta.r0; r < meta.rMax; r *= Math.exp(r < meta.rSplit ? meta.k1 : meta.k2)) rr.push(r);
  rr.push(meta.rMax);
  const nT2 = data.w, nR2 = Math.min(data.h, rr.length);
  const hts = new Float32Array(nT2 * nR2);
  for (let i = 0; i < nT2 * nR2; i++) hts[i] = data.data[i] * meta.scale + meta.offset;
  const rowOf = (r) => {
    let lo = 0, hi = nR2 - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (rr[m] <= r) lo = m;
      else hi = m;
    }
    return lo + Math.min(1, Math.max(0, (r - rr[lo]) / (rr[hi] - rr[lo])));
  };
  // terrain.ts loadTerrain's sampleHeight, verbatim in behaviour
  return (x, y) => {
    const dx = x - te[0], dy = y - te[1];
    const r = Math.hypot(dx, dy);
    if (r > rr[nR2 - 1]) return 0;
    const b = (Math.atan2(dx, dy) / D2R + 360) % 360;
    const fj = (b - meta.bearingMin) / meta.dTheta;
    if (fj < 0 || fj > nT2 - 1) return r < rr[0] ? hts[Math.round((nT2 - 1) / 2)] : 0;
    const fi = r < rr[0] ? 0 : rowOf(r);
    const i = Math.min(nR2 - 2, Math.floor(fi));
    const j = Math.min(nT2 - 2, Math.floor(fj));
    const u = fj - j, v = fi - i, k = i * nT2 + j;
    return (hts[k] * (1 - u) + hts[k + 1] * u) * (1 - v) + (hts[k + nT2] * (1 - u) + hts[k + nT2 + 1] * u) * v;
  };
}
const scrub = {};
for (const variant of ["desktop", "phone"]) {
  const meta = manifest.heights[variant];
  const pv = readFileSync(new URL("public/gg/terrain/" + meta.file, ROOT));
  const dv = variant === "desktop" ? dec : await decodePng16(pv.buffer.slice(pv.byteOffset, pv.byteOffset + pv.byteLength));
  const heightAt = heightSampler(meta, dv);
  const { mesh } = createScrub({}, heightAt, eye);
  const attr = mesh.geometry.getAttribute("aClump");
  const arr = mesh.instanceMatrix.array;
  const list = [];
  for (let i = 0; i < mesh.count; i++) {
    if (attr.getY(i) < 0.5) continue; // brush only: the grass tufts are a blur of blades
    const e = arr.subarray(i * 16, i * 16 + 16);
    // column-major: x axis scale = |col0|, y axis scale = |col1|, translation = col3
    const w = Math.hypot(e[0], e[1], e[2]);
    const hh = Math.hypot(e[4], e[5], e[6]);
    const base = [e[12], -e[14], e[13]]; // three -> ENU
    const r = Math.hypot(base[0] - eye[0], base[1] - eye[1]);
    // the lowest visible part of the card: the ground in front hides what is under its horizon
    const bDeg = (Math.atan2(base[0] - eye[0], base[1] - eye[1]) * R2D + 360) % 360;
    let H = -Infinity;
    for (let rr = 1.2; rr < r * 0.97; rr *= 1.025) {
      const t = (Math.max(0, heightAt(eye[0] + Math.sin(bDeg * D2R) * rr, eye[1] + Math.cos(bDeg * D2R) * rr)) - eye[2]) / rr;
      if (t > H) H = t;
    }
    const v0 = Math.min(1, Math.max(0, (H * r + eye[2] - base[2]) / hh));
    if (v0 > 0.85) continue;
    list.push(...base.map(q1), Math.round(w * 100) / 100, Math.round(hh * 100) / 100, Math.round(attr.getX(i) * 1000) / 1000, Math.round(v0 * 100) / 100);
  }
  scrub[variant] = list;
}
lap(`scrub ${scrub.desktop.length / 7} / ${scrub.phone.length / 7}`);

const out = {
  v: 2,
  generated: "scripts/gg-data/sketch/bake.mjs",
  eye: eye.map(q1),
  edges,
  lines,
  lamps,
  ridges,
  coast,
  skyline,
  towers,
  boxes,
  hatch,
  water,
  scrub,
};
mkdirSync(new URL("public/gg/sketch/", ROOT), { recursive: true });
const file = new URL("public/gg/sketch/sketch.json", ROOT);
writeFileSync(file, JSON.stringify(out));
const n = (a) => a.reduce((s, l) => s + l.p.length / 3, 0);
console.log(
  `edges ${edges.length}/${n(edges)} pts, lines ${lines.length}/${n(lines)}, lamps ${lamps.length / 6}, ridges ${ridges.length}/${n(ridges)}, coast ${coast.length}/${n(coast)}, skyline ${skyline.length}/${n(skyline)}, towers ${towers.length}, boxes ${boxes.length}/${n(boxes)}, hatch ${hatch.length / 7}, water ${water.length / 7}; ${(JSON.stringify(out).length / 1024).toFixed(0)} KB`,
);
