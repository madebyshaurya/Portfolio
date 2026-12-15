// The vegetation right in front of the overlook and along the Lime Point ridge:
// camera-facing cards, each drawing one clump procedurally with a ragged,
// alpha-blended outline:
// - grass tufts (wild oats, rye): a fan of tapering blades, the odd seed head,
//   green in the rains and straw-gold in the dry months (uGold)
// - coyote brush and sage: ragged mounds of leaf clusters (coyote green, sage,
//   olive), lit like foliage: wrapped sun, light through the rim, sky fill,
//   never below ~15 % of the lit value; sizes vary 0.5-1.5x, grass in patches
// Clumps sit on the DEM surface and are kept only where some of them clears
// the terrain in front of them (a horizon traced per bearing), so the
// silhouette follows the real slope: the ragged brow at the bottom of the
// phone frame, and brush on the Lime Point ridge at the bottom left of the
// desktop frame. Near cards get soft edges, the way a lens focused on the
// bridge renders grass a few metres away. They are sorted far to near once
// (the eye does not move) and drawn last with blending, no depth write.
// Lit by the shared sun, sky and haze; not drawn in the water's mirror pass
// (layer 1).

import * as THREE from "three";
import { ATMOS_GLSL, NOISE_GLSL, type SharedUniforms } from "../atmosphere.glsl";
import { enuToThree, type Vec3 } from "../geo";

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 aClump;   // seed, kind (0 grass .. 1 brush), blur (0 sharp .. 1 soft), distance
varying vec3 vWorld;
varying vec2 vUv;
varying vec4 vClump;
varying vec3 vFace;
uniform float uTime;
void main() {
  vec3 p = position;
  // a breath of wind: the tops sway, the base stays put
  float sway = sin(uTime * (1.3 + aClump.x * 0.8) + aClump.x * 40.0) * 0.035 + sin(uTime * 3.1 + aClump.x * 17.0) * 0.012;
  p.x += sway * uv.y * uv.y * (1.0 - aClump.y * 0.7);
  vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
  vWorld = wp.xyz;
  vUv = uv;
  vClump = aClump;
  // the card's facing (toward the eye, horizontal)
  vFace = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * vec3(0.0, 0.0, 1.0));
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE_GLSL}
${ATMOS_GLSL}
uniform float uGold;
varying vec3 vWorld;
varying vec2 vUv;
varying vec4 vClump;
varying vec3 vFace;
vec3 srgb(vec3 c) { return pow(c, vec3(2.2)); }

// one tapering, curving blade: coverage at uv; base at bx, height bh, lean, bend
float blade(vec2 uv, float bx, float bh, float lean, float bend, float w0, float aa) {
  float t = uv.y / bh;
  if (t > 1.0) return 0.0;
  float x = bx + lean * t * bh + bend * t * t * bh;
  float w = w0 * (1.0 - t * 0.85);
  return 1.0 - smoothstep(w - aa, w + aa, abs(uv.x - x));
}

void main() {
  #include <logdepthbuf_fragment>
  float seed = vClump.x;
  float kind = vClump.y;
  float soft = vClump.z;
  vec2 uv = vUv;
  vec2 fw = fwidth(uv);
  // edge softness: the pixel, widened for the out-of-focus near cards
  float aa = max(fw.x, fw.y * 0.4) * (0.8 + soft * 1.6) + soft * 0.003;
  float a = 0.0;
  vec3 alb;
  float shade = 1.0;   // self-shadowing inside the clump
  float thin = 0.0;    // how much light the leaves pass (blades and the clump's ragged rim)
  vec3 n;
  float gold = uGold;
  float hue = fract(seed * 7.13);
  if (kind < 0.5) {
    // grass tuft: blades fanning from a narrow base, a few with a seed head
    float cov = 0.0, head = 0.0;
    float dry = 0.0;
    int nb = 9 + int(7.0 * fract(seed * 3.7));
    for (int i = 0; i < 16; i++) {
      if (i >= nb) break;
      float fi = float(i);
      vec2 h = ggHash22(vec2(seed * 97.0 + fi, fi * 3.7 + seed));
      float bx = 0.5 + (h.x - 0.5) * 0.5;
      float bh = 0.35 + 0.65 * h.y * (0.6 + 0.4 * fract(seed * 5.1 + fi * 0.37));
      float lean = (bx - 0.5) * 0.9 + (ggHash12(vec2(fi, seed * 13.0)) - 0.5) * 0.35;
      float bend = (h.x - 0.5) * 0.45;
      float c = blade(uv, bx, bh, lean, bend, 0.01 + 0.012 * h.y, aa);
      // a seed head (wild oats) on the odd tall one: a loose drooping spray near the tip
      if (h.y > 0.9 && fract(seed * 11.3 + fi * 0.21) > 0.5) {
        float tipX = bx + lean * bh + bend * bh;
        vec2 d = (uv - vec2(tipX + 0.03 * sign(lean), bh - 0.05)) / vec2(0.04, 0.09);
        float sp = (1.0 - smoothstep(0.6, 1.0, length(d))) * step(0.5, ggNoise(uv * vec2(60.0, 30.0) + fi * 7.0));
        head = max(head, sp);
        c = max(c, sp * 0.8);
      }
      if (c > cov) dry = ggHash12(vec2(fi * 5.3, seed * 31.0));
      cov = max(cov, c);
    }
    a = cov;
    vec3 green = mix(srgb(vec3(0.36, 0.45, 0.22)), srgb(vec3(0.5, 0.54, 0.32)), dry);
    vec3 straw = mix(srgb(vec3(0.6, 0.54, 0.39)), srgb(vec3(0.7, 0.64, 0.48)), dry);
    alb = mix(green, straw, clamp(gold * 1.1 + dry * 0.25 - 0.1, 0.0, 1.0));
    alb = mix(alb, straw * 1.05, head * 0.6);
    // the base of the tuft is in its own shade, the tips in the open
    shade = 0.5 + 0.5 * smoothstep(0.0, 0.45, uv.y);
    thin = 0.7;
    n = normalize(vFace + vec3(0.0, 0.8, 0.0));
  } else {
    // brush: a ragged mound of leaf clusters; coyote brush (dark, glossy green), sage (grey-green),
    // the odd lighter shrub; wide low mounds and taller rounder ones
    float flatn = fract(seed * 3.31);
    vec2 q = vec2((uv.x - 0.5) * 2.0, uv.y);
    float r = length(vec2(q.x, (q.y - 0.3) * mix(1.3, 1.9, flatn)));
    // a flatter, lumpier top than an ellipse: coastal scrub is a ragged, wind-pruned mat, not a ball
    // each octave of the outline fades out (and is skipped) before it would alias, so a small, far
    // clump keeps a soft, lumpy edge instead of stair-steps (and costs less)
    float fwm = max(fw.x, fw.y);
    float lump = mix(ggFbm(uv * vec2(6.5, 4.0) + seed * 17.0, fwm < 0.02 ? 3 : 2), 0.5, smoothstep(0.06, 0.16, fwm));
    float leaves = 0.5, twig = 0.5;
    if (fwm < 0.03) {
      leaves = mix(ggFbm(uv * vec2(34.0, 28.0) + seed * 9.0, fwm < 0.004 ? 3 : fwm < 0.008 ? 2 : 1), 0.5, smoothstep(0.012, 0.03, fwm));
      twig = mix(ggNoise(uv * vec2(90.0, 70.0) + seed * 5.0), 0.5, smoothstep(0.004, 0.011, fwm));
    }
    float edge = 1.0 - r + (lump - 0.5) * 0.8 + (leaves - 0.5) * 0.42 + (twig - 0.5) * 0.22;
    // a soft, broken edge (sprigs and gaps), never a cut-out line
    a = smoothstep(-aa * 3.0 - 0.05, aa * 3.0 + 0.07, edge - 0.1) * smoothstep(-0.02, 0.05, uv.y);
    // never reach the card's border
    a *= smoothstep(0.0, 0.16, uv.x) * smoothstep(1.0, 0.84, uv.x) * smoothstep(1.0, 0.78, uv.y);
    // Battery Spencer's scrub (ref 01-04): olive coyote brush, grey sage, dull olive; never bright green
    vec3 coyote = srgb(vec3(0.34, 0.38, 0.24));
    vec3 sage = srgb(vec3(0.44, 0.47, 0.36));
    vec3 olive = srgb(vec3(0.42, 0.41, 0.28));
    vec3 fresh = srgb(vec3(0.38, 0.43, 0.27));
    vec3 base = hue < 0.45 ? coyote : hue < 0.62 ? sage : hue < 0.88 ? olive : fresh;
    // leaf clusters: lit faces a little lighter, the gaps darker; fine, low contrast
    alb = base * (0.78 + 0.3 * smoothstep(0.25, 0.75, leaves) + 0.12 * (twig - 0.5));
    alb = mix(alb, srgb(vec3(0.55, 0.5, 0.36)), gold * 0.3 * step(0.55, hue));
    // the dome's normal: up and out toward the rim
    vec3 dn = normalize(vec3(q.x * 0.9, 0.55 + q.y * 0.8, 0.55));
    n = normalize(vFace * dn.z + vec3(0.0, dn.y, 0.0) + cross(vec3(0.0, 1.0, 0.0), vFace) * dn.x);
    // inside the mound it is darker, but a clump is never a hole: keep half the light at its foot
    shade = (0.55 + 0.45 * smoothstep(0.0, 0.7, uv.y)) * (0.72 + 0.28 * smoothstep(0.3, 0.7, leaves));
    thin = 0.35 * smoothstep(0.25, 0.0, edge);
  }
  if (a < 0.01) discard;
  // each clump its own shade
  alb *= 0.85 + 0.3 * fract(seed * 13.7);

  vec3 V = normalize(uEye - vWorld);
  // foliage: wrapped diffuse (leaves face every way), sun on the tops
  float ndl = dot(n, uSunDir);
  float wrap = clamp((ndl + 0.45) / 1.45, 0.0, 1.0);
  vec3 direct = (uSunE * wrap + uMoonE * clamp((dot(n, uMoonDir) + 0.45) / 1.45, 0.0, 1.0)) * shade;
  // light through the leaves and blades when the sun is behind them, and a little always
  float backlit = pow(max(dot(-V, uSunDir), 0.0), 3.0);
  direct += uSunE * (0.08 + 0.55 * backlit) * thin * max(uSunDir.y, 0.0);
  vec3 amb = ggAmbient(n) * (0.55 + 0.45 * shade);
  vec3 col = alb / GG_PI * direct + alb * amb;
  // never below ~15 % of the same leaf in full light (a black blob is not a bush)
  vec3 lit = alb / GG_PI * uSunE * max(uSunDir.y, 0.0) + alb * ggAmbient(vec3(0.0, 1.0, 0.0));
  col = max(col, lit * 0.16);
  // a photo of dusty coastal scrub is muted: pull a little of the way to grey (more reads as cut-out felt)
  col = mix(vec3(dot(col, vec3(0.3, 0.55, 0.15))), col, 0.85);
  col = ggAtmos(col, vWorld, ggIgn(gl_FragCoord.xy));
  gl_FragColor = ggOut(col, clamp(a, 0.0, 1.0));
}
`;

const D2R = Math.PI / 180;

/** clumps on the ground in front of the eye; heightAt(x, y) is the ENU ground height */
export function createScrub(
  shared: SharedUniforms,
  heightAt: (x: number, y: number) => number,
  eye: Vec3,
  opts: { fromDeg?: number; toDeg?: number } = {},
): { mesh: THREE.InstancedMesh; uniforms: { uGold: THREE.IUniform<number> } } {
  const from = opts.fromDeg ?? 100, to = opts.toDeg ?? 192;
  let s = 1234567;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const eyeZ = eye[2];

  // the horizon in front of every point: per bearing bin, the running maximum of
  // the terrain's elevation angle (tan) along the range
  const DB = 0.25;
  const nB = Math.ceil((to - from) / DB) + 1;
  const R0 = 1.2, KR = 1.025, R1 = 420;
  const radii: number[] = [];
  for (let r = R0; r < R1; r *= KR) radii.push(r);
  const nRr = radii.length;
  const hor = new Float32Array(nB * nRr);
  // and the land behind it: the highest elevation angle of the ground beyond this range (water does
  // not count), so ridge clumps go only where they break the land's skyline
  const behind = new Float32Array(nB * nRr);
  const tt = new Float32Array(nRr);
  for (let bi = 0; bi < nB; bi++) {
    const b = (from + bi * DB) * D2R;
    const sb = Math.sin(b), cb = Math.cos(b);
    let m = -1e9;
    for (let ri = 0; ri < nRr; ri++) {
      hor[bi * nRr + ri] = m; // what lies in front of this range
      const r = radii[ri];
      const hRaw = heightAt(eye[0] + sb * r, eye[1] + cb * r);
      const t = (Math.max(0, hRaw) - eyeZ) / r;
      tt[ri] = hRaw > 1.5 ? t : -1e9;
      if (t > m) m = t;
    }
    let mb = -1e9;
    for (let ri = nRr - 1; ri >= 0; ri--) {
      behind[bi * nRr + ri] = mb;
      if (tt[ri] > mb) mb = tt[ri];
    }
  }
  const cell = (bDeg: number, r: number) => {
    const bi = Math.max(0, Math.min(nB - 1, Math.round((bDeg - from) / DB)));
    const ri = Math.max(0, Math.min(nRr - 1, Math.floor(Math.log(r / R0) / Math.log(KR))));
    return bi * nRr + ri;
  };
  const horizonAt = (bDeg: number, r: number) => hor[cell(bDeg, r)];
  const behindAt = (bDeg: number, r: number) => behind[cell(bDeg, r)];

  type Clump = { x: number; y: number; g: number; r: number; w: number; h: number; kind: number; seed: number };
  const clumps: Clump[] = [];
  // nothing near pokes into the desktop frame (its bottom edge is ~17 deg down);
  // each near clump gets its own ceiling so the tops make a ragged line
  const tryPlace = (bDeg: number, r: number, kind: number, w: number, h: number, nearSilhouette: boolean, capDeg = 26 + 7.5 * rnd()) => {
    const capTan = Math.tan(Math.max(18.6, capDeg) * D2R);
    const b = bDeg * D2R;
    const x = eye[0] + Math.sin(b) * r, y = eye[1] + Math.cos(b) * r;
    const g = heightAt(x, y);
    if (!(g > 1.5)) return;
    let hh = h;
    // keep near tops below the cap
    const room = eyeZ - r * capTan - g;
    if (r < 40) hh = Math.min(hh, room);
    // within ~12 m a card is too big on the phone for its procedural leaves to hold up: keep those
    // below the phone frame's bottom edge (34.5 deg down at the centre, less in the corners)
    if (r < 12) hh = Math.min(hh, eyeZ - r * Math.tan(36 * D2R) - g);
    if (hh < 0.18) return;
    const H = horizonAt(bDeg, r);
    const topT = (g + hh - eyeZ) / r;
    const groundT = (g - eyeZ) / r;
    if (topT < H) return; // hidden behind the slope in front
    if (nearSilhouette && groundT < H - 0.012) return; // only the ridge's edge
    // on an open face (land rising behind it on screen) a card reads as a cut-out pasted on the slope;
    // the terrain material draws the scrub there. Keep the clumps that break the skyline or the bluff's
    // edge against the water
    if (nearSilhouette && topT < behindAt(bDeg, r) - 0.003) return;
    clumps.push({ x, y, g, r, w, h: hh, kind, seed: rnd() });
  };
  // grass grows in patches between the brush (the Battery Spencer slope is mostly coyote brush and
  // sage mounds): a smooth field over bearing and range picks where
  const patch = (bDeg: number, r: number) =>
    0.5 + 0.3 * Math.sin(bDeg * 0.21 + Math.log(r) * 2.3) + 0.2 * Math.sin(bDeg * 0.57 - Math.log(r) * 4.1 + 1.3);
  const size = () => 0.5 + rnd(); // 0.5 .. 1.5x
  // the brow: brush and grass within ~35 m, their tops a ragged line
  // 26-33 deg down (the bottom tenth of the phone frame)
  for (let k = 0; k < 1500; k++) {
    const r = 1.8 + 33 * Math.pow(rnd(), 1.4);
    const bDeg = from + (to - from) * rnd();
    const brush = r > 2.5 && (r < 6 || rnd() < 0.35 + 0.5 * patch(bDeg, r));
    const s = size();
    if (brush) tryPlace(bDeg, r, 1, (0.9 + 1.4 * rnd()) * s, (0.5 + 0.9 * rnd()) * s, false);
    else if (r > 6 && rnd() < 0.75) tryPlace(bDeg, r, 0, (0.35 + 0.5 * rnd()) * s, (0.3 + 0.55 * rnd()) * s, false);
  }
  // a few tall stalks (wild oats) close by, rising higher into the frame
  for (let k = 0; k < 24; k++) {
    const r = 1.8 + 4 * rnd();
    tryPlace(from + (to - from) * rnd(), r, 0, 0.14 + 0.16 * rnd(), 0.7 + 0.5 * rnd(), false, 19 + 5 * rnd());
  }
  // the Lime Point ridge and the slopes beyond the brow: brush where it breaks the skyline
  for (let k = 0; k < 2400; k++) {
    const r = 35 + 380 * Math.pow(rnd(), 1.3);
    const bDeg = from + (to - from) * rnd();
    const s = size();
    // low, wide, wind-pruned mounds, with dry grass between them breaking the ridge line
    if (rnd() < 0.3) tryPlace(bDeg, r, 0, (0.9 + 0.9 * rnd()) * s, (0.45 + 0.5 * rnd()) * s, true);
    else tryPlace(bDeg, r, 1, (1.9 + 2.6 * rnd()) * s, (0.7 + 1.1 * rnd()) * s, true);
  }
  // far to near, once: the instances draw in this order
  clumps.sort((a, b) => b.r - a.r);

  const n = Math.max(1, clumps.length);
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.translate(0, 0.5, 0);
  const attr = new Float32Array(n * 4);
  const own = { uGold: { value: 0.3 } };
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { ...shared, ...own },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.InstancedMesh(geo, material, n);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  clumps.forEach((c, i) => {
    // sunk a little so the base hides in the ground; facing the eye
    const p = enuToThree(c.x, c.y, c.g - 0.06 - 0.04 * c.h);
    pos.set(p[0], p[1], p[2]);
    const yaw = Math.atan2(eye[0] - c.x, -(eye[1] - c.y));
    q.setFromAxisAngle(up, yaw);
    sc.set(c.w, c.h * 1.04, 1);
    mesh.setMatrixAt(i, m.compose(pos, q, sc));
    attr[i * 4] = c.seed;
    attr[i * 4 + 1] = c.kind;
    // (a phone lens focused on the bridge keeps a few metres sharp: only a hint of softness)
    attr[i * 4 + 2] = Math.max(0, Math.min(0.35, (9 - c.r) / 14));
    attr[i * 4 + 3] = c.r;
  });
  geo.setAttribute("aClump", new THREE.InstancedBufferAttribute(attr, 4));
  mesh.count = clumps.length;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 40;
  mesh.layers.set(1);
  return { mesh, uniforms: own };
}
