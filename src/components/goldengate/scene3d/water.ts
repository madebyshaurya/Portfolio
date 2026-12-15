// The water of the Golden Gate and the bay: one surface at mean sea level,
// a polar mesh around the eye fine enough to carry the Earth's curvature.
//
// The look, from the photographs (REFERENCE.md, ref/01, 03, 04, 13, 24):
// - deep teal-slate, never milky: what you see is mostly the sky reflected by
//   the wave facets that face you (Bruneton, Neyret & Holzschuch 2010). Those
//   facets reflect the sky 10-30 deg up (deep blue), not the pale horizon, and
//   at a lower Fresnel than a flat mirror would. The upwelling of the turbid
//   water (green-teal) shows where the view is steep: close in, under you.
// - the slopes follow the wind: Cox & Munk's mean square slope from the wind
//   speed (and gusts), split between a few rotated, non-commensurate octaves of
//   gradient noise (resolved where the pixel is small enough to see them) and
//   the rest, which is filtered into the roughness (LEAN-style). Far water is
//   smooth in texture but still rough in its light.
// - the reflection is integrated over the unresolved slopes: three nodes of
//   the visible-facet distribution (a Gaussian weighted by the facet's
//   projected area: closed-form mean and spread), each with its own Fresnel,
//   each looking the reflection target up with an anisotropic footprint
//   (tall along the reflected elevation, narrow across). So the bridge's
//   reflection is a vertical smear and its lamps become long gold columns.
// - glitter: the Cox-Munk lobe of the unresolved slopes, broken into discrete
//   twinkling glints whose density follows the lobe (sparse in the tails,
//   dense in the core), mean preserved; no broad satin sheen. Each glint is a
//   soft spot ~1.5 px across, not a hard pixel. Fog between the water and the
//   sun (the bank's depth over the water, toward the sun) dims the lobe, and
//   fog between the water and the eye turns the glints into their mean.
// - the bridge's lights at night (ref/13-16): the two rows of roadway lamps and
//   the floodlit towers as line lights, their Cox-Munk glitter integrated
//   along each line in closed form (the lobe along the line is Gaussian: three
//   probes fit it, an erf clips it to the line's ends). So every lamp's column
//   reaches down the water at full strength, which a blurred lookup of the
//   reflection target (an HDR lamp averaged with dark water) cannot do; the
//   resolved ripples and a dash pattern break the columns into strokes.
// - the tide: long bands of rough and slick water that drift along the strait
//   with the ebb or the flood, and thin broken white rips where currents meet.
// - foam: the surf line at the shore (from the terrain's shore-distance mask),
//   wakes off the tower piers, whitecaps whose coverage follows Monahan &
//   O'Muircheartaigh (1980), W = 3.84e-6 U^3.41, plus wind streaks in a gale.
// - the bridge's shadow from the shared shadow map (darker body, no glitter).

import * as THREE from "three";
import { ATMOS_GLSL, CURVE_VERTEX_GLSL, NOISE_GLSL, type SharedUniforms } from "./atmosphere.glsl";
import { BRIDGE_AXIS, TOWERS, bridgePoint, enuToThree, lonLatToEnu, roadwayZ } from "./geo";
import { TERRAIN_GLSL } from "./terrain";

/** rings x sectors of a disc around the eye, rings spaced geometrically out to `radius` */
export function waterGeometry(eye: [number, number], radius = 70000, rings = 96, sectors = 160): THREE.BufferGeometry {
  const r0 = 2;
  const pos = new Float32Array((rings + 1) * sectors * 3);
  for (let i = 0; i <= rings; i++) {
    const r = r0 * Math.pow(radius / r0, i / rings);
    for (let j = 0; j < sectors; j++) {
      const a = (j / sectors) * Math.PI * 2;
      const k = (i * sectors + j) * 3;
      pos[k] = eye[0] + Math.cos(a) * r;
      pos[k + 1] = 0;
      pos[k + 2] = eye[1] + Math.sin(a) * r;
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < sectors; j++) {
      const a = i * sectors + j, b = i * sectors + ((j + 1) % sectors);
      const c = a + sectors, d = b + sectors;
      idx.push(a, b, c, b, d, c);
    }
  }
  // the hole under the eye
  const centre = pos.length / 3;
  const all = new Float32Array(pos.length + 3);
  all.set(pos);
  all.set([eye[0], 0, eye[1]], pos.length);
  for (let j = 0; j < sectors; j++) idx.push(centre, j, (j + 1) % sectors);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(all, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
${CURVE_VERTEX_GLSL}
uniform vec3 uEye;
varying vec3 vWorld;
varying vec3 vFlat;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vFlat = wp.xyz;
  wp.y -= ggDropV(wp.xyz, uEye);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE_GLSL}
${ATMOS_GLSL}
${TERRAIN_GLSL}
uniform sampler2D uRefl;
uniform mat4 uReflMatrix;
uniform vec2 uReflTexel;
uniform float uReflOn;
uniform vec4 uWind;      // xy: direction the wind blows toward (world xz), z: effective speed m/s (gusts in), w: gustiness 0..1
uniform vec4 uTide;      // xy: current direction (world xz), z: speed m/s, w: phase
uniform vec3 uWaterCol;  // body colour: the upwelling's albedo-equivalent (linear)
uniform vec4 uSea;       // x: mean square slope per axis (Cox-Munk), y: whitecap coverage, z: wind-streak foam 0..1, w: texture gain
uniform vec4 uPiers;     // north pier xz, south pier xz
uniform float uRainW;
uniform float uStorm;
uniform float uDbg;
uniform vec3 uLampPts[4];   // the lamp rows' centre line, south end -> south tower -> north tower -> north end (world)
uniform vec4 uTowerLines[2]; // the towers' lit faces as vertical lines: world x, z, bottom y, top y
uniform vec4 uLightK;        // gains: roadway lamps, tower floods, column breakup, the city's waterfront
uniform vec3 uCityPts[4];    // San Francisco's northern waterfront as a line of lights (world)
uniform vec4 uDrift;     // xy: how far the current has carried the sea (world xz, m, integrated per frame), zw: the strait's axis, flood-ward
uniform vec4 uWindOff;   // xy: how far the wind patches have run (m), zw: the whitecaps (m); integrated per frame
varying vec3 vWorld;
varying vec3 vFlat;

// one octave of ripples: the slope (dh/dx, dh/dz), per-axis rms sig along the wind, faded out by the footprint;
// the variance it no longer shows is what the caller filters into the roughness
vec2 waveOct(vec2 p, float lambda, float ang, float speed, float sig, float stretch, float fp, inout float shown) {
  vec2 dir = vec2(cos(ang) * uWind.x - sin(ang) * uWind.y, sin(ang) * uWind.x + cos(ang) * uWind.y);
  vec2 nrm = vec2(-dir.y, dir.x);
  vec2 q = vec2(dot(p, dir) - uTime * speed, dot(p, nrm) * stretch) / lambda;
  vec3 n = ggNoiseD(q);
  // (gone before the pixel reaches half a wavelength: near-Nyquist ripples drew 1 px striations, brushed
  // metal, under the span)
  float w = 1.0 - smoothstep(0.2 * lambda, 0.62 * lambda, fp);
  shown += sig * sig * w * w;
  // 1.96: the gradient noise's derivative has an rms of 0.51 per axis
  vec2 d = n.yz * (1.96 * sig * w);
  return d.x * dir + d.y * stretch * nrm;
}

// the reflection target, looked up by direction (as if everything reflected were far away)
vec2 reflUv(vec3 d) {
  vec4 c = uReflMatrix * vec4(d, 0.0);
  return c.xy / max(c.w, 1e-4);
}
vec3 reflFetch(vec3 R, vec2 uv, vec2 gx, vec2 gy) {
  vec3 sky = ggSky(R);
  if (uReflOn < 0.5) return sky;
  float inside = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  float m = smoothstep(0.0, 0.03, inside);
  if (m <= 0.0) return sky;
  vec3 t = textureGrad(uRefl, clamp(uv, 0.0, 1.0), gx, gy).rgb;
  if (uEnc > 0.5) t = t / max(vec3(1e-3), 1.0 - t);
  t /= max(uExposure, 1e-12);
  return mix(sky, t, m);
}

float schlick(float c) {
  float x = 1.0 - clamp(c, 0.0, 1.0);
  float x2 = x * x;
  return 0.02 + 0.98 * x2 * x2 * x;
}

// Cox-Munk glitter of a light (direction L, irradiance E) on facets around N with per-axis slope variance s2;
// returns the mean radiance and, in lobe, the lobe's shape 0..1 (for the glint density)
vec3 glitter(vec3 L, vec3 E, vec3 N, vec3 V, float s2, out float lobe) {
  lobe = 0.0;
  if (dot(N, L) <= 0.0) return vec3(0.0);
  vec3 H = normalize(L + V);
  float c = max(dot(N, H), 0.05);
  float c2 = c * c;
  float t2 = (1.0 - c2) / c2;
  lobe = exp(-t2 / (2.0 * s2));
  float p = lobe / (2.0 * GG_PI * s2);
  float F = schlick(dot(H, V));
  // the masking of grazing facets, roughly: the 1/cos of the view is held off by the slope spread
  float nv = max(dot(N, V), 0.0) + 0.6 * sqrt(s2);
  return E * (F * p / (4.0 * nv * c2 * c2));
}

// (tanh overflows to NaN on some GPUs past |x| ~ 40: clamp first; erf(3) = 0.99998)
float ggErf(float x) {
  x = clamp(x, -3.0, 3.0);
  return tanh(x * (1.1283792 + 0.1009 * x * x));
}
// the Cox-Munk exponent tan^2(beta) / (2 s2) for a light at Q, seen from P along V, facets around N
float lobeExpAt(vec3 Q, vec3 P, vec3 V, vec3 N, float s2) {
  vec3 H = normalize(normalize(Q - P) + V);
  float c = max(dot(H, N), 0.05);
  float c2 = c * c;
  return (1.0 - c2) / (c2 * 2.0 * s2);
}
// the mean glitter radiance of a line light from A to B (intensity Ipm per metre of line toward the water)
// at the water point P: the lobe along the line is fitted by a Gaussian from three probes around the point
// nearest the mirror ray, then integrated in closed form between the line's ends
// (tPk: where on the line, 0..1, the lobe peaks: lumpy lines modulate by it)
vec3 lineGlitter(vec3 P, vec3 V, vec3 N, vec3 Rf, float s2, vec3 A, vec3 B, vec3 Ipm, float fogK, out float tPk) {
  vec3 D = B - A;
  float len = length(D);
  vec3 w0 = A - P;
  float a = dot(D, D), b = dot(D, Rf), d = dot(D, w0), e = dot(Rf, w0);
  float t0 = clamp((b * e - d) / max(a - b * b, 1e-5 * a), 0.0, 1.0);
  tPk = t0;
  float r0 = length(A + D * t0 - P);
  // probe spacing: about the lobe's width along the line (a fraction of the line, never tiny: the fit
  // must not live on float noise)
  float dt = clamp(r0 * sqrt(s2) / len, 0.004, 0.2);
  float gm = lobeExpAt(A + D * (t0 - dt), P, V, N, s2);
  float g0 = lobeExpAt(A + D * t0, P, V, N, s2);
  float gp = lobeExpAt(A + D * (t0 + dt), P, V, N, s2);
  float glo = min(g0, min(gm, gp));
  if (glo > 20.0) return vec3(0.0);
  // the parabola through the probes; where it is flat or bends the wrong way (far out on the line) the
  // lobe is taken as no narrower than the probes and its floor no lower than half the lowest probe
  float g1 = 0.5 * (gp - gm);
  float g2 = max(0.5 * (gp + gm) - g0, 0.02 + 0.05 * abs(g1));
  float tm = clamp(-g1 / (2.0 * g2), -3.0, 3.0);
  float gmin = max(g0 + g1 * tm + g2 * tm * tm, 0.5 * glo);
  if (gmin > 18.0) return vec3(0.0);
  float sq = sqrt(g2);
  float ta = (0.0 - t0) / dt - tm, tb = (1.0 - t0) / dt - tm;
  // integral of exp(-g) over the line, in metres
  float integ = exp(-gmin) * 0.886227 / sq * max(ggErf(sq * tb) - ggErf(sq * ta), 0.0) * dt * len;
  tPk = clamp(t0 + tm * dt, 0.0, 1.0);
  vec3 Q = A + D * tPk;
  vec3 toQ = Q - P;
  float r2 = dot(toQ, toQ);
  vec3 L = toQ * inversesqrt(r2);
  if (L.y <= 0.0) return vec3(0.0);
  vec3 H = normalize(L + V);
  float c = max(dot(H, N), 0.05);
  float F = schlick(dot(H, V));
  float nv = max(dot(N, V), 0.0) + 0.6 * sqrt(s2);
  return Ipm * (integ / r2) * F / (2.0 * GG_PI * s2) / (4.0 * nv * c * c * c * c) * exp(-fogK * sqrt(r2));
}

// the glint field at this pixel, mean 1. Each 3x3-px cell carries two generations of glints half a life
// apart: a glint swells and fades over its life (sin^2) while the other generation's envelope is the rest
// (cos^2), so the two always sum to 1 and the mean holds at every instant, yet no glint switches on or off
// between two frames (a hard re-roll 7 times a second replaced a third to a half of the cells every frame,
// and the lens drew each newcomer as a whole bokeh disc: the glitter blinked). A glint's presence fades in
// as the lobe's chance d rises past its roll (whole below 0.5 d, none above 1.5 d: still ~d per cell), so
// a wave group sliding over a cell dims its glints instead of switching them. A soft spot (sigma 0.65 px)
// in the cell's middle; a facet catches the disc's centre or only its rim, so the brightness is
// heavy-tailed (u^3: a few blaze, most are faint). The 2x2 cells nearest the pixel are summed, so no spot
// is ever cut square by its cell's edge.
// Cost: 4 x (1 hash + 1 sin) + 8 x (1 hash; where present 2 hashes + 1 exp), only where the lobe asks.
const float GLINT_HZ = 1.25; // each glint lives 0.8 s: ~19 frames at 24 a second, ~10 at 12
float glintField(float d, float salt) {
  vec2 c0 = floor(gl_FragCoord.xy / 3.0 - 0.5);
  float inv = 1.0 / max(d, 1e-4);
  float sum = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 c = c0 + vec2(mod(float(i), 2.0), floor(float(i) * 0.5));
    float ph = uTime * GLINT_HZ + ggHash12(c + 0.31 + salt);
    float e = sin(3.14159265 * fract(ph));
    e *= e; // generation 0: sin^2 of its life; generation 1, half a life later: 1 - e = cos^2
    for (int k = 0; k < 2; k++) {
      float gen = floor(ph + 0.5 * float(k)); // changes only where its own envelope is 0
      vec2 seed = c * 1.13 + vec2(mod(gen, 251.0) * 7.31 + salt + 61.7 * float(k), 3.7);
      float pres = clamp(1.5 - ggHash12(seed) * inv, 0.0, 1.0);
      if (pres > 0.0) {
        vec2 dd = gl_FragCoord.xy - (c * 3.0 + 1.5 + (ggHash22(seed + 5.1) - 0.5) * 1.8);
        float b = ggHash12(seed + 9.7);
        sum += (k == 0 ? e : 1.0 - e) * pres * b * b * b * exp(-dot(dd, dd) * 1.183);
      }
    }
  }
  // the mean: E[pres] = d - max(0, 1.5 d - 1)^2 / (2 d) per cell (the envelopes sum to 1), each 2.655 px^2
  // of spot at E[b^3] = 0.25, over 9 px^2
  float dm = d - 0.5 * inv * pow(max(1.5 * d - 1.0, 0.0), 2.0);
  return sum * (9.0 / (2.655 * 0.25)) / max(dm, 1e-4);
}

void main() {
  #include <logdepthbuf_fragment>
  ggClip(vWorld);
  // (dev: ?ggwater=cost draws a flat colour, to time the rest of the frame without the water)
  if (uDbg > 3.5) {
    gl_FragColor = vec4(0.01, 0.02, 0.03, 1.0);
    return;
  }
  vec2 enu = vec2(vFlat.x, -vFlat.z);
  vec3 toEye = uEye - vWorld;
  float dist = length(toEye);
  vec3 V = toEye / max(dist, 1e-3);
  vec2 xz = vFlat.xz;
  float fp = length(fwidth(xz));

  float shore = ggTerrainShore(enu);

  // ---- the tide: bands of rough and slick water drifting along the strait, strongest in the Gate
  // (the bands live in the strait's fixed frame and ride the drift integrated a frame at a time: uTime x the
  // current's speed jumped by uTime x every change of that speed, metres at each light update, and the
  // whole pattern flipped at slack water)
  vec2 td = uTide.xy;
  vec2 ta = uDrift.zw;
  vec2 tn = vec2(-ta.y, ta.x);
  vec2 tq = vec2(dot(xz, ta), dot(xz, tn));
  float meander = (ggNoise(vec2(tq.x / 2600.0, tq.y / 1900.0) + uTide.w) - 0.5) * 520.0;
  float along = tq.x - dot(uDrift.xy, ta);
  float acr = tq.y + meander;
  float band = ggNoise(vec2(along / 1500.0, acr / 120.0) + uTide.w * 1.3) * 0.62 + ggNoise(vec2(along / 520.0, acr / 42.0) + 3.7) * 0.38;
  float gate = exp(-(tq.y * tq.y) / (1500.0 * 1500.0)) * exp(-(tq.x * tq.x) / (7000.0 * 7000.0));
  float currentK = 0.35 + 0.65 * gate;
  // wind against the tide steepens the chop
  float wot = max(0.0, -dot(uWind.xy, td)) * gate * smoothstep(0.5, 2.0, uTide.z);
  float rough = mix(1.0, mix(0.32, 1.38, smoothstep(0.28, 0.72, band)), 0.85 * currentK) * (1.0 + 0.45 * wot);
  // slick lines: where the eddies converge, the surface film gathers in thin smooth threads a few metres
  // wide that wander with the current and break off (ref/01, 02: faint pale threads across the strait).
  // A gradient noise's zero contour, its distance in metres from value / gradient, seen through a warp
  // that makes it meander (shared with the rips); narrow and faint, antialiased with its coverage kept
  float wA = ggNoise(vec2(along / 640.0, acr / 470.0) + 61.0 + uTide.w);
  float wB = ggNoise(vec2(along / 210.0, acr / 160.0) + 67.0);
  float acrW = acr + (wA - 0.5) * 300.0 + (wB - 0.5) * 90.0;
  float alongW = along + (wB - 0.5) * 140.0;
  vec3 sn = ggNoiseD(vec2(alongW / 720.0, acrW / 190.0) + 23.0 + uTide.w);
  float slD = abs(sn.x) / max(length(sn.yz / vec2(720.0, 190.0)), 1e-6);
  float slPx = max(2.5, 0.6 * fp);
  float slick = (1.0 - smoothstep(0.3 * slPx, slPx, slD)) * (2.5 / slPx);
  slick *= smoothstep(0.45, 0.75, ggNoise(vec2(alongW / 380.0, acrW / 130.0) + 31.0));
  // wind patches: catspaws and lulls a few hundred metres across, running downwind with the gusts
  vec2 wdn = vec2(-uWind.y, uWind.x);
  vec2 wpq = xz - uWindOff.xy;
  float gp = ggNoise(vec2(dot(wpq, uWind.xy) / 700.0, dot(wpq, wdn) / 380.0) + 5.3) * 0.7 + ggNoise(wpq / 170.0 + 9.1) * 0.3;
  float patchA = 0.45 + 0.25 * uWind.w + 0.15 * uStorm;
  rough *= mix(1.0 - patchA, 1.0 + patchA, smoothstep(0.3, 0.7, gp)) * (1.0 - 0.5 * slick);

  // ---- the slopes: rotated, non-commensurate octaves (resolved), the rest filtered into the roughness
  float s2tot = uSea.x * rough;
  float sig = sqrt(s2tot);
  vec2 pc = xz - uDrift.xy; // the whole sea drifts with the current
  float shown = 0.0;
  vec2 s = vec2(0.0);
  float g = uSea.w;
  s += waveOct(pc, 36.0, 0.0, 7.5, sig * 0.2 * g, 0.55, fp, shown);
  s += waveOct(pc + vec2(13.1, 7.7), 15.5, 0.45, 4.9, sig * 0.22 * g, 0.62, fp, shown);
  s += waveOct(pc + vec2(-5.3, 21.9), 6.9, -0.36, 3.3, sig * 0.26 * g, 0.72, fp, shown);
  s += waveOct(pc + vec2(41.7, -3.1), 3.1, 0.8, 2.2, sig * 0.29 * g, 0.82, fp, shown);
  s += waveOct(pc + vec2(-17.3, -29.5), 1.37, -0.62, 1.5, sig * 0.31 * g, 0.92, fp, shown);
  s += waveOct(pc + vec2(8.9, 33.3), 0.61, 0.2, 1.0, sig * 0.32 * g, 1.0, fp, shown);
  // wave groups: the chop comes in patches tens of metres across, steeper and calmer, running with the
  // wind (an even texture reads as brushed metal); the mean square is kept
  // (they run at the group speed of the waves they carry, ~3.5 m/s: at 42 m/s they swept the glitter about)
  float grpA = 0.45 + 1.1 * ggNoise(vec2(dot(pc, uWind.xy) / 70.0 - uTime * 0.05, dot(pc, wdn) / 120.0) + 53.0);
  s *= grpA;
  shown *= grpA * grpA;
  // the Pacific's swell, long and slow, outside the Gate
  float swellK = smoothstep(2000.0, -3000.0, xz.x);
  float shownSwell = 0.0;
  s += waveOct(pc + vec2(31.0, 17.0), 85.0, 0.0, 11.0, 0.018 * swellK, 0.35, fp, shownSwell);
  vec3 N = normalize(vec3(-s.x, 1.0, -s.y));
  float s2u = max(s2tot - shown, 0.15 * s2tot) + 1e-4;
  float su = sqrt(s2u);
  // a pixel sees a small window of the resolved waves, not one facet: the spread of their slope across it
  // (Toksvig; Kaplanyan & Hoffman 2016) widens the sun's and moon's lobes, so a highlight narrower than a
  // pixel no longer blinks as crests cross pixel centres. The lobes are normalised: the same light, spread
  // over the pixel. (1/6 of the squared slope change per pixel: a 2 px box, per axis; never more than the
  // resolved waves hold)
  vec2 sdx = dFdx(s), sdy = dFdy(s);
  float s2g = s2u + min(0.1667 * (dot(sdx, sdx) + dot(sdy, sdy)), shown + shownSwell);

  float sh = ggShadow(vWorld, vec3(0.0, 1.0, 0.0));

  // ---- the sky and the scene reflected, integrated over the facets that face the eye
  vec3 R0 = reflect(-V, N);
  float eps = asin(clamp(dot(V, N), 0.002, 1.0)); // the view's elevation above the resolved facet
  vec3 upP = N - R0 * dot(N, R0);
  upP = dot(upP, upP) > 1e-8 ? normalize(upP) : vec3(0.0, 1.0, 0.0);
  vec3 sideP = normalize(cross(R0, upP));
  // the facets' tilt toward the eye, among the visible ones: a Gaussian weighted by projected area
  float r = eps / su;
  float Phi = 1.0 / (1.0 + exp(-1.702 * r));
  float phi = 0.3989 * exp(-0.5 * r * r);
  float Z = r * Phi + phi;
  float mu = Phi / Z;
  float sd = sqrt(max((r * Phi + 2.0 * phi) / Z - mu * mu, 0.04));
  // footprint of the lookups: texture units per radian of reflected elevation and of azimuth
  vec2 uv0 = reflUv(R0);
  vec2 dU = (reflUv(normalize(R0 + upP * 0.01)) - uv0) * 100.0;
  vec2 dS = (reflUv(normalize(R0 + sideP * 0.01)) - uv0) * 100.0;
  vec2 fw = fwidth(uv0);
  float hs = 4.0 * su * sin(eps + mu * su);
  vec2 gx = vec2(max(length(dS) * hs, fw.x), 0.0);
  // three equal strata of that distribution, each looked up at its middle with a footprint as tall as the
  // stratum (a per-pixel jitter here would break lamp columns into glints, but it turns the night sky's
  // steep city glow into speckle all over the bay)
  vec3 refl = vec3(0.0);
  float Feff = 0.0;
  for (int k = 0; k < 3; k++) {
    float uk = (float(k) + 0.5) / 3.0;
    float c = log(uk / (1.0 - uk)) / 1.702;  // the normal quantile, near enough
    float a = su * (mu + c * sd);            // tilt toward the eye
    float inc = max(eps + a, 0.002);         // the light's grazing angle on that facet
    float F = schlick(sin(inc));
    float e = eps + 2.0 * a;                 // the reflected ray's angle above the resolved facet
    vec3 Rk = normalize(R0 * cos(2.0 * a) + upP * sin(2.0 * a));
    float occ = 1.0;
    if (Rk.y < 0.006 || e < 0.0) {
      // it runs into the next wave: that wave's face shows the low sky, darker
      Rk = normalize(vec3(Rk.x, 0.006, Rk.z));
      occ = 0.55;
    }
    // each lookup blurs its stratum's width in reflected elevation (twice the tilt), held above the horizon
    float wt = min(0.333 / max(0.3989 * exp(-0.5 * c * c), 0.06), 2.5) * sd * su;
    float vs = min(2.0 * wt, max(asin(Rk.y) - 0.004, 0.0) * 0.6);
    vec2 gy = vec2(0.0, max(length(dU) * vs, fw.y));
    // (an occluded ray sees the next wave's face: the low sky's tone, not the skyline's lights)
    vec3 Lk = occ < 1.0 ? ggSky(Rk) : reflFetch(Rk, reflUv(Rk), gx, gy);
    refl += 0.3333 * F * occ * Lk;
    Feff += 0.3333 * F;
  }
  // looking steeply down (under the deck, the near water), the photographs show mostly the turbid body,
  // dark slate green, with only a little of the sky in it (ref/01, 02: (40, 71, 65) under the span against
  // the model's pale blue); far off, at grazing, the sky's reflection stays whole. A storm's water reads
  // darker still: the low ceiling's dark underside in the facets, spray-dulled (ref/24)
  refl *= mix(0.42, 1.0, 1.0 - smoothstep(0.03, 0.3, V.y)) * (1.0 - 0.4 * uStorm);
  // at grazing, rough water's facets tilt toward the eye and mirror the higher, darker sky at a lower
  // Fresnel; slicks mirror the bright low sky: the wind patches and tide bands read as darker and paler
  // stretches of the strait (ref/01, 02, 05)
  refl *= mix(1.0, mix(1.16, 0.84, smoothstep(0.45, 1.55, rough)), 1.0 - smoothstep(0.04, 0.3, V.y));

  // ---- the body: upwelling light from the turbid water, lit by the sun and the sky
  float shallow = smoothstep(-70.0, -4.0, shore);
  float silt = ggNoise(xz / 3100.0 + 17.0);
  vec3 body = uWaterCol * mix(vec3(0.92, 0.94, 1.06), vec3(1.1, 1.06, 0.92), silt);
  body = mix(body, uWaterCol * vec3(1.45, 1.32, 0.88) + vec3(0.003, 0.003, 0.0), shallow * 0.8);
  vec3 Ein = uSunE * max(uSunDir.y, 0.0) * mix(0.3, 1.0, sh) + uMoonE * max(uMoonDir.y, 0.0) + uSkyUp * GG_PI;
  vec3 col = body * Ein / GG_PI * (1.0 - Feff) + refl;

  // ---- the fog between here and the eye (its transmittance turns glints into their mean), and between
  // here and the sun: inside the bank the sun is a diffuse glow at the water, not a disc
  vec4 fogE = ggFog(vWorld, ggIgn(gl_FragCoord.xy));
  float sunVis = 1.0, fogHere = 0.0, fogTopHere = 0.0;
  if (uFog.x > 0.0) {
    // (the bank's mean top and its thinning over the bay, as atmosphere.glsl has them; the lumps and
    // holes do not matter for this)
    fogTopHere = max(uFog.y, 0.0);
    fogHere = uFog.x * (1.0 - uFogFlow.y * smoothstep(-500.0, 6000.0, vWorld.x));
    sunVis = exp(-fogHere * fogTopHere * 0.9 / max(uSunDir.y, 0.04));
  }

  // ---- glitter: the sun's and the moon's, as discrete twinkling glints whose density follows the lobe
  // through cloud the sun is a soft bright patch, not a disc: a broad dull sheen and no glints
  float sunL = dot(uSunE, vec3(0.2126, 0.7152, 0.0722)) * sunVis;
  float clarity = smoothstep(0.15, 0.5, sunL / (sunL + 2.0 * GG_PI * dot(uSkyUp, vec3(0.2126, 0.7152, 0.0722)) + 1e-9));
  float lobeS, lobeM;
  // (under a thick deck the sun's leftover beam is already spread over the deck's own radiance, which the
  // sky draws without a bright patch: only a faint sheen remains)
  vec3 sunG = glitter(uSunDir, uSunE * sunVis, N, V, s2g + 2.2e-5 + 0.03 * (1.0 - clarity), lobeS) * sh * smoothstep(-0.02, 0.03, uSunDir.y) * mix(0.3, 1.0, clarity);
  vec3 moonG = glitter(uMoonDir, uMoonE * sunVis, N, V, s2g + 2.2e-5, lobeM) * step(0.0, uMoonDir.y);
  // the glitter gathers on the faces of the wave groups that tilt toward the light (groups of a hundred
  // metres and of tens, running with the wind), with dark gaps between; where a group is smaller than a
  // pixel, its mean (clus averages 1)
  vec2 gq = vec2(dot(pc, uWind.xy), dot(pc, wdn));
  // (at the group speeds of the 15-36 m waves and of the 3-7 m chop, 3.6 and 1.6 m/s)
  float g1 = ggNoise(vec2(gq.x / 120.0 - uTime * 0.03, gq.y / 200.0) + 41.0);
  float g2 = ggNoise(vec2(gq.x / 26.0 - uTime * 0.06, gq.y / 46.0) + 47.0);
  float grp = 0.5 + (g1 - 0.5) * 1.6 * (1.0 - smoothstep(14.0, 45.0, fp)) + (g2 - 0.5) * 1.2 * (1.0 - smoothstep(3.0, 11.0, fp));
  float clus = 0.06 + 1.88 * smoothstep(0.32, 0.68, grp);
  // a glint is a facet catching the disc. The lobe sets how many there are and, toward its edges, how
  // bright: the chance falls as q^0.6, so the edge's glints are fewer AND dimmer (q^0.4) and the path
  // fades out softly instead of ending in rare blinding fireflies (the mean is kept either way)
  // (far off, a pixel holds many facets and the glints merge into their mean; in fog or rain likewise)
  float sparkK = (1.0 - smoothstep(0.1, 0.35, uRainW)) * (1.0 - smoothstep(60.0, 250.0, fp)) * smoothstep(0.35, 0.75, fogE.a);
  float qS = lobeS * 1.98 * clus, qM = lobeM * 1.98 * clus;
  // (where the lobe wants more than one glint per cell, the excess is a bright sheet: the core of the
  // sun path merges instead of showing the cells' lattice)
  float coreS = 1.0 - smoothstep(0.9, 3.0, qS), coreM = 1.0 - smoothstep(0.9, 3.0, qM);
  float wS = sparkK * clarity * smoothstep(0.002, 0.03, qS) * coreS;
  float wM = sparkK * smoothstep(0.002, 0.03, qM) * coreM * step(uSunDir.y, 0.1);
  float gS = 1.0, gM = 1.0;
  if (wS > 0.0) gS = mix(1.0, glintField(min(1.0, pow(qS, 0.6)), 0.0), wS);
  if (wM > 0.0) gM = mix(1.0, glintField(min(1.0, pow(qM, 0.6)), 17.0), wM);
  if (abs(uDbg - 3.0) > 0.5) col += min(sunG * (clus * gS), vec3(4000.0)) + min(moonG * (clus * gM), vec3(4000.0));

  // ---- the bridge's lights at night: the lamp rows' and the floodlit towers' columns
  if (uLampE.x > 0.0 && uLightK.x + uLightK.y + uLightK.w > 0.0) {
    vec3 P = vec3(vWorld.x, 0.0, vWorld.z);
    vec3 Rf = vec3(-V.x, V.y, -V.z);
    // half the resolved ripples tilt the lobe, the rest widen it: the columns hold together as broken
    // strokes instead of a scatter of blobs (a phone's night mode stacks frames)
    vec3 NL = normalize(vec3(-s.x * 0.5, 1.0, -s.y * 0.5));
    float s2L = s2g + 0.75 * shown * uSea.w * uSea.w + 4e-4;
    // fog between the lights and the water: the bank's density here, over the part of the path inside it
    float fogK = fogHere * clamp(fogTopHere / 85.0, 0.0, 1.0);
    // two rows of shielded heads every 15.24 m, ~7.4 m over the roadway: the intensity that lights the deck
    // to uLampE (E ~ 2 I / (spacing h)) is I ~ uLampE * 56, i.e. 7.4 uLampE per metre of the pair of rows,
    // seen through the heads' warm lenses (night.ts ROAD_HEAD)
    vec3 Ilamp = uLampE * vec3(1.0, 0.8, 0.42) * (7.4 * uLightK.x);
    float tq;
    vec3 lamps = lineGlitter(P, V, NL, Rf, s2L, uLampPts[0], uLampPts[1], Ilamp, fogK, tq)
               + lineGlitter(P, V, NL, Rf, s2L, uLampPts[1], uLampPts[2], Ilamp, fogK, tq)
               + lineGlitter(P, V, NL, Rf, s2L, uLampPts[2], uLampPts[3], Ilamp, fogK, tq);
    // the deck shades the water next to it: a lamp's light clears the deck's edge (and its railing) only
    // where it falls at a shallow enough angle, past ~75 m out for the near row and ~300 m for the far one
    // (whatever the angle along the bridge), so the band starts with a sharp edge parallel to the deck
    // and a dark strip under it (ref/13)
    vec2 relB = xz - uBridgeAxis.xy;
    float xPerp = abs(relB.x * uBridgeAxis.w - relB.y * uBridgeAxis.z);
    lamps *= 0.42 * smoothstep(55.0, 95.0, xPerp) + 0.58 * smoothstep(282.0, 312.0, xPerp);
    // the towers' floodlit faces (night.ts floodE ~ lampE * (1.05, 1.26, 0.65)) in the orange paint,
    // ~20 m of face seen per metre of height, half the deck-level flood on average
    vec3 Iflood = uLampE * vec3(1.05, 1.26, 0.65) * vec3(0.6, 0.22, 0.07) * (20.0 * 0.5 / GG_PI) * uLightK.y;
    for (int i = 0; i < 2; i++) {
      vec4 T = uTowerLines[i];
      lamps += lineGlitter(P, V, NL, Rf, s2L, vec3(T.x, T.z, T.y), vec3(T.x, T.w, T.y), Iflood, fogK, tq);
    }
    // San Francisco's lights along its northern waterfront (Crissy Field to the Ferry Building), 5-9 km
    // off: a faint warm shimmer of long streaks under the skyline (ref/13, 15, 16). The lights come in
    // clusters (piers, the Marina's blocks, the Wharf): the lobe along the line is only tens of metres
    // wide this far out, so modulating by the clusters where it peaks draws one streak per cluster.
    // ~0.012 per metre of shore on average (night.ts: a street-light sprite ~0.25 per block face, thinned
    // by the shielding and the trees), at the deck lamps' on-ness (their blue-hour hold included)
    if (uLightK.w > 0.0) {
      vec3 Icity = (uLampE.x / 7.8e-3) * 0.016 * uLightK.w * vec3(1.0, 0.62, 0.3);
      for (int i = 0; i < 3; i++) {
        vec3 A = i == 0 ? uCityPts[0] : i == 1 ? uCityPts[1] : uCityPts[2];
        vec3 B = i == 0 ? uCityPts[1] : i == 1 ? uCityPts[2] : uCityPts[3];
        vec3 g = lineGlitter(P, V, NL, Rf, s2L, A, B, Icity, fogK, tq);
        float sAlong = (float(i) + tq) * 23.0;
        float cl = smoothstep(0.5, 0.85, ggNoise(vec2(sAlong, 1.7))) * 2.6 + 0.6 * smoothstep(0.4, 0.9, ggNoise(vec2(sAlong * 3.1, 5.3)));
        // (Crissy Field and the Presidio's shore are dark; the Marina, the Wharf and the Embarcadero bright)
        lamps += g * cl * (i == 0 ? smoothstep(0.1, 0.9, tq) : 1.0);
      }
    }
    // the ripples break each column into short horizontal strokes (the crests run across the view)
    vec2 vh = normalize(V.xz + vec2(1e-5));
    float stroke = ggNoise(vec2(dot(pc, vh) / max(2.5, 1.4 * fp), dot(pc, vec2(-vh.y, vh.x)) / max(14.0, 2.0 * fp)) + vec2(uTime * 0.35, 0.0));
    stroke = 0.4 + 1.2 * smoothstep(0.3, 0.7, stroke);
    lamps *= mix(1.0, stroke, uLightK.z);
    col += lamps;
  }

  // ---- foam
  vec2 fq = xz / 6.0 + vec2(uTime * 0.05, 0.0);
  float fn = ggNoise(fq) * 0.6 + ggNoise(fq * 3.1 + 2.0) * 0.4;
  // the surf, seen from above: a thin white wash at the rocks and a few thin broken lines of lace a few
  // metres out that come in with the swell, hugging the shore (never a field of blotches)
  float wash = smoothstep(-2.5, 0.3, shore) * smoothstep(1.5, 0.0, shore);
  float sph = shore * 0.55 + uTime * 0.8 + ggNoise(xz / 45.0) * 5.0;
  float lace = pow(0.5 + 0.5 * sin(sph), 10.0);
  // (where the lines are closer than a couple of pixels: their mean)
  lace = mix(lace, 0.18, smoothstep(0.7, 2.2, fwidth(sph)));
  lace *= smoothstep(-15.0, -2.0, shore) * smoothstep(1.0, -1.0, shore) * smoothstep(0.38, 0.72, fn);
  float foam = wash * (0.45 + 0.4 * fn) + lace * 0.6;
  // the tower piers: a ring of stirred foam at the fender, and downstream in the current the wake's two
  // shear lines opening out with a faint streak between them (thin lines, antialiased, coverage kept)
  for (int i = 0; i < 2; i++) {
    vec2 pp = i == 0 ? uPiers.xy : uPiers.zw;
    vec2 rel = xz - pp;
    float a = dot(rel, td);
    float c = dot(rel, tn);
    float wk = smoothstep(0.0, 25.0, a) * exp(-a / (60.0 + 60.0 * uTide.z));
    float hw = 16.0 + a * 0.1;
    float eW = max(2.5, 0.6 * fp);
    float edge = exp(-pow((abs(c) - hw) / eW, 2.0)) * (2.5 / eW);
    float wake = smoothstep(50.0, 28.0, length(rel)) * 0.7 + wk * (edge * 0.5 + smoothstep(hw, hw * 0.3, abs(c)) * 0.2);
    foam += wake * smoothstep(0.4, 0.72, fn + 0.15 * band) * 0.8;
  }
  // rips: thin broken lines of chop where currents meet (ref/01, 04), wandering with the slicks' warp;
  // a metre or two wide in short pieces, faint, antialiased with the coverage kept
  vec3 rn = ggNoiseD(vec2(alongW / 520.0, acrW / 110.0) + 11.0 + uTide.w);
  float rD = abs(rn.x) / max(length(rn.yz / vec2(520.0, 110.0)), 1e-6);
  float rPx = max(1.5, 0.6 * fp);
  float rip = (1.0 - smoothstep(0.3 * rPx, rPx, rD)) * (1.5 / rPx);
  rip *= smoothstep(0.55, 0.85, ggNoise(vec2(alongW / 120.0, acrW / 40.0) + 4.0)) * smoothstep(0.3, 1.3, uTide.z);
  rip *= mix(smoothstep(0.3, 0.7, fn), 0.5, smoothstep(3.0, 12.0, fp));
  foam += rip * currentK * 0.5;
  // whitecaps: cells along the wind, each cap breaks, leaves a fading trail upwind and is gone in a few
  // seconds; far off, their mean
  float W = uSea.y * (1.0 + 0.8 * wot);
  if (W > 1e-4) {
    vec2 wdir = uWind.xy, wn = vec2(-wdir.y, wdir.x);
    vec2 wq = xz - uWindOff.zw;
    vec2 cq = vec2(dot(wq, wdir) / 16.0, dot(wq, wn) / 9.0);
    vec2 ci = mod(floor(cq), 4096.0), cf = fract(cq) - 0.5;
    float hh = ggHash12(ci + 0.37);
    float cyc = uTime / (4.5 + 3.0 * hh) + hh * 13.0;
    float life = fract(cyc), gen = floor(cyc);
    float present = step(fract(hh * 37.17 + gen * 0.618), W / 0.05);
    vec2 rel = cf - (ggHash22(ci + 7.0 + mod(gen, 97.0)) - 0.5) * 0.4;
    float rad = 0.1 + 0.16 * ggHash12(ci * 1.7 + mod(gen, 89.0));
    float ragged = (fn - 0.5) * 0.18;
    float blob = smoothstep(rad, rad * 0.25, length(rel * vec2(1.0, 1.4)) + ragged);
    float trail = smoothstep(0.02, -0.06, rel.x) * exp(rel.x / (0.08 + 0.4 * life)) * smoothstep(rad * 0.9, 0.0, abs(rel.y) + ragged);
    float cap = present * (blob * pow(1.0 - life, 1.5) * smoothstep(0.0, 0.05, life) + 0.45 * trail * smoothstep(0.0, 0.2, life) * (1.0 - life));
    float far = smoothstep(3.0, 12.0, fp);
    foam += mix(cap * smoothstep(0.25, 0.6, fn + 0.25), W * 0.7, far);
    // a gale draws faint broken streaks of old foam along the wind
    float st = smoothstep(0.66, 0.9, ggNoise(vec2(dot(wq, wdir) / 130.0, dot(wq, wn) / 7.0) + 2.3));
    st *= smoothstep(0.45, 0.8, ggNoise(vec2(dot(wq, wdir) / 26.0, dot(wq, wn) / 5.0)));
    foam += uSea.z * mix(st * 0.3, 0.04, far);
  }
  foam = clamp(foam, 0.0, 1.0) * (1.0 - smoothstep(5000.0, 12000.0, dist) * 0.6);
  vec3 foamCol = 0.75 * (uSunE * max(uSunDir.y, 0.0) * sh + uMoonE * max(uMoonDir.y, 0.0)) / GG_PI + 0.8 * uSkyUp;
  col = mix(col, foamCol, foam * 0.9);

  col = ggAerial(col, vWorld) * fogE.a + fogE.rgb;
  gl_FragColor = ggOut(col, 1.0);
  if (abs(uDbg - 1.0) < 0.5) gl_FragColor = vec4(clamp(shore / 200.0 + 0.5, 0.0, 1.0), foam, Feff * 2.0, 1.0);
}
`;

export type WaterUniforms = {
  uRefl: THREE.IUniform<THREE.Texture | null>;
  uReflMatrix: THREE.IUniform<THREE.Matrix4>;
  uReflTexel: THREE.IUniform<THREE.Vector2>;
  uReflOn: THREE.IUniform<number>;
  uWind: THREE.IUniform<THREE.Vector4>;
  uTide: THREE.IUniform<THREE.Vector4>;
  uWaterCol: THREE.IUniform<THREE.Vector3>;
  uSea: THREE.IUniform<THREE.Vector4>;
  uPiers: THREE.IUniform<THREE.Vector4>;
  uRainW: THREE.IUniform<number>;
  uStorm: THREE.IUniform<number>;
  uDbg: THREE.IUniform<number>;
  uLampPts: THREE.IUniform<THREE.Vector3[]>;
  uTowerLines: THREE.IUniform<THREE.Vector4[]>;
  uLightK: THREE.IUniform<THREE.Vector4>;
  uCityPts: THREE.IUniform<THREE.Vector3[]>;
  uDrift: THREE.IUniform<THREE.Vector4>;
  uWindOff: THREE.IUniform<THREE.Vector4>;
};

/** lamp heads above the roadway (bridge.ts: sidewalk 0.2 + standard 7.6 - 0.4) */
const LAMP_RISE = 7.4;

/** the bridge's lights as lines for the water: the lamp rows' centre line and the towers' lit faces (world) */
function bridgeLightLines(): { lamps: THREE.Vector3[]; towers: THREE.Vector4[]; city: THREE.Vector3[] } {
  const half = BRIDGE_AXIS.span / 2;
  // the lamp rows run from short of the south anchorage to past the north one (bridge.ts light standards)
  const ss = [-(half + BRIDGE_AXIS.sideSpan) - 400, -half, half, half + BRIDGE_AXIS.sideSpan + 250];
  const lamps = ss.map((s) => new THREE.Vector3(...enuToThree(...bridgePoint(s, 0, roadwayZ(s) + LAMP_RISE))));
  // floodlit from the pier tops to near the crown, brightest at the deck
  const towers = [TOWERS.north, TOWERS.south].map((t) => {
    const p = enuToThree(t.enu[0], t.enu[1], 0);
    return new THREE.Vector4(p[0], p[2], 10, 200);
  });
  // San Francisco's northern waterfront: Crissy Field, Fort Mason, Pier 39, the Ferry Building (approximate,
  // +-100 m; the lights stand ~35 m up on average: the shore, then the slopes behind it)
  const city = ([[37.806, -122.465], [37.8075, -122.43], [37.8095, -122.41], [37.7955, -122.3935]] as const).map(
    ([lat, lon]) => new THREE.Vector3(...enuToThree(...lonLatToEnu(lon, lat, 35))),
  );
  return { lamps, towers, city };
}

export function createWater(
  shared: SharedUniforms,
  terrainUniforms: Record<string, THREE.IUniform>,
  eye: [number, number],
  piers: { north: [number, number]; south: [number, number] },
): { mesh: THREE.Mesh; uniforms: WaterUniforms } {
  const lines = bridgeLightLines();
  const own: WaterUniforms = {
    uRefl: { value: null },
    uReflMatrix: { value: new THREE.Matrix4() },
    uReflTexel: { value: new THREE.Vector2(1 / 512, 1 / 256) },
    uReflOn: { value: 0 },
    uWind: { value: new THREE.Vector4(0.9, 0.2, 5, 0) },
    uTide: { value: new THREE.Vector4(-1, 0, 1.2, 0) },
    uWaterCol: { value: new THREE.Vector3(0.011, 0.04, 0.042) },
    uSea: { value: new THREE.Vector4(0.0115, 0.0005, 0, 1) },
    uPiers: { value: new THREE.Vector4(piers.north[0], piers.north[1], piers.south[0], piers.south[1]) },
    uRainW: { value: 0 },
    uStorm: { value: 0 },
    uDbg: { value: 0 },
    uLampPts: { value: lines.lamps },
    uTowerLines: { value: lines.towers },
    uLightK: { value: new THREE.Vector4(1.3, 0.8, 0.6, 1) },
    uCityPts: { value: lines.city },
    // (the strait as in updateWater)
    uDrift: { value: new THREE.Vector4(0, 0, Math.sin((75 * Math.PI) / 180), -Math.cos((75 * Math.PI) / 180)) },
    uWindOff: { value: new THREE.Vector4() },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { ...shared, ...terrainUniforms, ...own },
  });
  const mesh = new THREE.Mesh(waterGeometry(eye), mat);
  mesh.frustumCulled = false;
  return { mesh, uniforms: own };
}

export type WaterConditions = {
  /** the instant (ms since the epoch): the tide */
  ms: number;
  windMph: number;
  gustMph: number;
  /** meteorological "from" bearing, degrees */
  windDeg: number;
  /** 0..1 */
  rain: number;
  /** 0..1 */
  storm: number;
  /** the sun's altitude, degrees: the sea breeze dies after dark and the water lies smoother */
  sunAlt: number;
};

/** what the current and the wind carry, integrated a frame at a time: a speed that changes (the tide's at
 * every light update, the wind's with each report) changes how fast they run from now on, never where they
 * are (uTime x speed jumped by uTime x the change: metres every 8 s for the current, ~2 km at slack) */
export function advanceWater(u: WaterUniforms, dt: number): void {
  const d = u.uDrift.value, o = u.uWindOff.value;
  if (dt < 0) {
    // (the animation clock wrapped: start over with it, as the rest of the water does)
    d.x = d.y = 0;
    o.set(0, 0, 0, 0);
    return;
  }
  dt = Math.min(dt, 0.25); // (a stall or a pause: a quarter second's worth, not the whole gap)
  const t = u.uTide.value, w = u.uWind.value;
  d.x += t.x * t.z * dt;
  d.y += t.y * t.z * dt;
  o.x += w.x * w.z * 0.7 * dt;
  o.y += w.y * w.z * 0.7 * dt;
  o.z += w.x * 3.2 * dt;
  o.w += w.y * 3.2 * dt;
}

/** the sea state of an instant: wind, slopes, whitecaps, the tide through the Gate, the water's colour */
export function updateWater(u: WaterUniforms, c: WaterConditions): void {
  const D2R = Math.PI / 180;
  const wTo = (c.windDeg + 180) * D2R;
  const gust = Math.max(0, c.gustMph - c.windMph);
  // the wind that raises the chop: the mean plus some of the gusts, never dead calm in the Gate
  const U = Math.max(2.5, 0.447 * (c.windMph + 0.35 * gust));
  u.uWind.value.set(Math.sin(wTo), -Math.cos(wTo), U, Math.min(1, gust / 20));
  // the tide: a 12.42 h cycle; the Gate runs ENE-WSW and the flood flows in (toward ENE)
  const tidePh = (c.ms / 3600e3 / 12.42) * 2 * Math.PI + 1.3;
  const ebb = Math.sin(tidePh);
  const strait = 75 * D2R;
  const dirSign = ebb > 0 ? -1 : 1;
  u.uTide.value.set(Math.sin(strait) * dirSign, -Math.cos(strait) * dirSign, 0.4 + 2.0 * Math.abs(ebb), (c.ms / 86400e3) % 10);
  // Cox & Munk (1954), clean surface: mean square slope 0.003 + 5.12e-3 U, half of it per axis; the Gate's
  // tidal chop adds to it, most at full ebb or flood; rain roughens it
  const night = Math.max(0, Math.min(1, (-c.sunAlt - 2) / 8));
  const mss = (0.003 + 5.12e-3 * U + 0.005 + 0.007 * Math.abs(ebb)) * (1 - 0.5 * night * (1 - c.storm));
  const s2 = 0.5 * mss * (1 + 0.35 * c.rain + 0.5 * c.storm);
  // Monahan & O'Muircheartaigh (1980) whitecap coverage, capped
  const W = Math.min(0.07, 3.84e-6 * Math.pow(U, 3.41));
  const streaks = Math.max(0, Math.min(1, (U - 9) / 7));
  let gain = 1;
  let s2x = s2;
  if (process.env.NODE_ENV !== "production" && typeof location !== "undefined") {
    // dev: ?ggwater=flat shows the water as a still mirror (checks the reflection's registration)
    // ?ggwater=noglint drops the glitter
    const m = new URLSearchParams(location.search).get("ggwater");
    if (m === "flat") {
      gain = 0;
      s2x = 2e-5;
    }
    if (m === "noglint") u.uDbg.value = 3;
    // ?ggwater=nolamps / notowers: the night columns of one kind only
    if (m === "nolamps") u.uLightK.value.x = 0;
    if (m === "nonight") u.uLightK.value.set(0, 0, 0, 0);
    if (m === "nocity") u.uLightK.value.w = 0;
    if (m === "cost") u.uDbg.value = 4;
    if (m === "notowers") u.uLightK.value.y = 0;
  }
  u.uSea.value.set(s2x, W, streaks, gain);
  u.uRainW.value = c.rain;
  u.uStorm.value = Math.max(0, Math.min(1, c.storm));
  // the upwelling: turbid slate green; rain and a storm stir silt into it and dim it (greyer, darker)
  const st = Math.min(1, c.rain * 0.6 + c.storm * 0.8);
  // (the bay is green-teal: ref/24 under overcast, where little blue sky is reflected, shows it plainly;
  // under the span on a clear day it is a deep slate green, ref/01, 02)
  const dim = 1 - 0.45 * st;
  u.uWaterCol.value.set((0.012 + 0.006 * st) * dim, (0.058 - 0.01 * st) * dim, (0.047 - 0.013 * st) * dim);
}
