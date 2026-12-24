// The light every material shares: one set of uniform objects (the renderer
// updates them in place, so every material sees the change) and one GLSL
// chunk with
// - noise (value, gradient with derivatives, fbm)
// - the sky lookup ggSky(dir): the sky-view tables from sky.ts for the sun and
//   the moon, the city's light dome and airglow, greyed by overcast
// - aerial perspective ggAerial(col, wp): Rayleigh + Mie extinction along the
//   ray through an exponential atmosphere, in-scatter toward the horizon sky
//   of the same direction, so far land melts into the sky behind it
// - Karl ggFog(wp): the marine layer, a flat-topped, lumpy bank that pours in
//   through the Gate from the west, marched in a few steps
// - the bridge's sun shadow ggShadow(wp, n)
// - ggOut(col, a): exposure, then (without float targets) a x/(1+x) encode
//
// World space is three.js (x east, y up, z south); ENU = (x, -z, y).
// In the reflection pass uEye is the camera mirrored under the water, so the
// fog march covers exactly the reflected path above the water and the haze
// distance is the full reflected path length.

import * as THREE from "three";
import { EARTH_RADIUS_EFFECTIVE } from "./geo";

export type SharedUniforms = {
  [k: string]: THREE.IUniform;
  uEye: THREE.IUniform<THREE.Vector3>;
  uTime: THREE.IUniform<number>;
  uExposure: THREE.IUniform<number>;
  uEnc: THREE.IUniform<number>;
  uMirror: THREE.IUniform<number>;
  uViewportH: THREE.IUniform<number>;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  uSunE: THREE.IUniform<THREE.Vector3>;
  uSunTop: THREE.IUniform<THREE.Vector3>;
  uMoonDir: THREE.IUniform<THREE.Vector3>;
  uMoonE: THREE.IUniform<THREE.Vector3>;
  uMoonTop: THREE.IUniform<THREE.Vector3>;
  uSkyUp: THREE.IUniform<THREE.Vector3>;
  uSkyHor: THREE.IUniform<THREE.Vector3>;
  uGround: THREE.IUniform<THREE.Vector3>;
  uNight: THREE.IUniform<number>;
  uBetaR: THREE.IUniform<THREE.Vector3>;
  uBetaM: THREE.IUniform<number>;
  uHM: THREE.IUniform<number>;
  uOvercast: THREE.IUniform<number>;
  uOvercastRad: THREE.IUniform<THREE.Vector3>;
  uGlow: THREE.IUniform<THREE.Vector3>;
  uAirglow: THREE.IUniform<THREE.Vector3>;
  uFog: THREE.IUniform<THREE.Vector4>;
  uFogFlow: THREE.IUniform<THREE.Vector4>;
  uFogLit: THREE.IUniform<THREE.Vector3>;
  uFogAmb: THREE.IUniform<THREE.Vector3>;
  uFogGlow: THREE.IUniform<THREE.Vector3>;
  uWet: THREE.IUniform<number>;
  uSkyLutSun: THREE.IUniform<THREE.Texture | null>;
  uSkyLutMoon: THREE.IUniform<THREE.Texture | null>;
  uShadowMap: THREE.IUniform<THREE.Texture | null>;
  uShadowMatrix: THREE.IUniform<THREE.Matrix4>;
  uShadowOn: THREE.IUniform<number>;
  uShadowTexel: THREE.IUniform<number>;
  uBridgeAxis: THREE.IUniform<THREE.Vector4>;
  uLampE: THREE.IUniform<THREE.Vector3>;
  /** a wet day's low cloud ceiling: base (m), density (1/m), ragged depth (m), on 0..1. The renderer keeps
   * it off here and on in the screen-space fog pass (fogpass.ts) and what draws after it */
  uCeil: THREE.IUniform<THREE.Vector4>;
  uCeilRad: THREE.IUniform<THREE.Vector3>;
  /** sky.ts's tileable noise (r billows, g coverage, b Perlin-Worley, a fine), mipmapped; set by the renderer */
  uNoiseTex: THREE.IUniform<THREE.Texture | null>;
};

/** the one set of shared uniforms; spread into every material's uniforms */
export function createSharedUniforms(): SharedUniforms {
  const v3 = (x = 0, y = 0, z = 0) => ({ value: new THREE.Vector3(x, y, z) });
  return {
    uEye: v3(),
    uTime: { value: 0 },
    uExposure: { value: 1 },
    uEnc: { value: 0 },
    uMirror: { value: 0 },
    uViewportH: { value: 600 },
    uSunDir: v3(0, 1, 0),
    uSunE: v3(1, 1, 1),
    uSunTop: v3(1, 1, 1),
    uMoonDir: v3(0, -1, 0),
    uMoonE: v3(),
    uMoonTop: v3(),
    uSkyUp: v3(0.05, 0.07, 0.1),
    uSkyHor: v3(0.08, 0.09, 0.1),
    uGround: v3(0.01, 0.01, 0.01),
    uNight: { value: 0 },
    uBetaR: v3(5.8e-6, 13.6e-6, 33.1e-6),
    uBetaM: { value: 1e-4 },
    uHM: { value: 900 },
    uOvercast: { value: 0 },
    uOvercastRad: v3(0.05, 0.05, 0.05),
    uGlow: v3(),
    uAirglow: v3(),
    // density (1/m), top (m), soft boundary (m), amount 0..1
    uFog: { value: new THREE.Vector4(0, 0, 30, 0) },
    // flow (m/s east), bay thinning 0..1, lump amplitude (m), seed
    uFogFlow: { value: new THREE.Vector4(4, 0.5, 25, 0) },
    uFogLit: v3(1, 1, 1),
    uFogAmb: v3(0.2, 0.2, 0.2),
    uFogGlow: v3(),
    uWet: { value: 0 },
    uSkyLutSun: { value: null },
    uSkyLutMoon: { value: null },
    uShadowMap: { value: null },
    uShadowMatrix: { value: new THREE.Matrix4() },
    uShadowOn: { value: 0 },
    uShadowTexel: { value: 1 / 2048 },
    // bridge axis in world xz: (centre x, centre z, along x, along z)
    uBridgeAxis: { value: new THREE.Vector4(0, 0, 0, -1) },
    uLampE: v3(),
    uCeil: { value: new THREE.Vector4(400, 0, 45, 0) },
    uCeilRad: v3(),
    uNoiseTex: { value: null },
  };
}

/** noise used by every material: value noise, gradient noise with analytic derivatives, fbm */
export const NOISE_GLSL = /* glsl */ `
float ggHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 ggHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float ggHash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
float ggNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = ggHash12(i), b = ggHash12(i + vec2(1.0, 0.0));
  float c = ggHash12(i + vec2(0.0, 1.0)), d = ggHash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
// gradient noise and its derivatives (x: value -1..1, yz: d/dp)
vec3 ggNoiseD(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = ggHash22(i) * 2.0 - 1.0;
  vec2 gb = ggHash22(i + vec2(1.0, 0.0)) * 2.0 - 1.0;
  vec2 gc = ggHash22(i + vec2(0.0, 1.0)) * 2.0 - 1.0;
  vec2 gd = ggHash22(i + vec2(1.0, 1.0)) * 2.0 - 1.0;
  float va = dot(ga, f), vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0)), vd = dot(gd, f - vec2(1.0, 1.0));
  float v = va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd);
  vec2 d = ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd)
         + du * (u.yx * (va - vb - vc + vd) + vec2(vb, vc) - va);
  return vec3(v, d);
}
float ggFbm(vec2 p, int oct) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    s += a * ggNoise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.31;
    a *= 0.5;
  }
  return s;
}
// interleaved gradient noise: a per-pixel dither for marches
float ggIgn(vec2 px) { return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715)))); }
`;

/** the shared chunk: include once per fragment shader, after NOISE_GLSL */
export const ATMOS_GLSL = /* glsl */ `
uniform vec3 uEye;
uniform float uTime;
uniform float uExposure;
uniform float uEnc;
uniform float uMirror;
uniform vec3 uSunDir;
uniform vec3 uSunE;
uniform vec3 uSunTop;
uniform vec3 uMoonDir;
uniform vec3 uMoonE;
uniform vec3 uMoonTop;
uniform vec3 uSkyUp;
uniform vec3 uSkyHor;
uniform vec3 uGround;
uniform float uNight;
uniform vec3 uBetaR;
uniform float uBetaM;
uniform float uHM;
uniform float uOvercast;
uniform vec3 uOvercastRad;
uniform vec3 uGlow;
uniform vec3 uAirglow;
uniform vec4 uFog;
uniform vec4 uFogFlow;
uniform vec3 uFogLit;
uniform vec3 uFogAmb;
uniform vec3 uFogGlow;
uniform float uWet;
uniform sampler2D uSkyLutSun;
uniform sampler2D uSkyLutMoon;
uniform sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
uniform float uShadowOn;
uniform float uShadowTexel;
uniform vec4 uBridgeAxis;
uniform vec3 uLampE;
uniform vec4 uCeil;
uniform vec3 uCeilRad;
uniform sampler2D uNoiseTex;

const float GG_PI = 3.14159265;

// ---- the shared noise tile (sky.ts): filtered lookups instead of per-pixel hash noise. lod from a
// pixel's footprint (~1.4 mrad, desktop to phone) at distance t (m) on texels of texelM (m), so far features
// blur instead of sparkle
float ggLod(float t, float texelM) { return clamp(log2(max(t * 0.0014 / texelM, 1.0)), 0.0, 7.0); }
vec4 ggNT(vec2 uv, float lod) { return textureLod(uNoiseTex, uv, lod); }

float ggCurv(float d) { return d * d / (2.0 * ${EARTH_RADIUS_EFFECTIVE.toFixed(1)}); }

// ---- the sky table: azimuth (bearing) across, elevation (squared) up
vec2 ggSkyUv(vec3 dir) {
  float b = atan(dir.x, -dir.z);
  float u = fract(b / (2.0 * GG_PI));
  float e = asin(clamp(dir.y, -1.0, 1.0));
  float v = sqrt(clamp((e + 0.06) / (GG_PI * 0.5 + 0.06), 0.0, 1.0));
  return vec2(u, v);
}
vec3 ggLut(sampler2D t, vec2 uv) {
  vec3 y = texture(t, uv).rgb;
  return y / max(vec3(1e-4), 1.0 - y);
}
// the city's light dome over San Francisco and airglow: a warm sodium band hugging the horizon toward the
// city (bearings ~100..170 from the overlook, peak ~135), e-folding in ~3 deg, a faint wash above. It only
// wins once the twilight has truly gone (at dusk it read as a brown smog band where the Earth's shadow is)
vec3 ggNightGlow(vec3 dir) {
  float b = atan(dir.x, -dir.z);
  float az = cos(b - 2.36);
  float e = max(dir.y, 0.0);
  float band = 3.0 * exp(-e * 19.0) + 0.05 * exp(-e * 6.0);
  float dome = band * (0.1 + 0.9 * smoothstep(0.35, 0.97, az));
  // (sodium and warm LED: kept orange through the phone's night white balance, which cools everything)
  return uGlow * vec3(1.3, 0.95, 0.55) * dome * smoothstep(0.3, 1.0, uNight) + uAirglow * (0.55 + 0.45 * (1.0 - e));
}
// The photographic sky. A camera renders a clear sky's upper dome as deep azure (its colour matrix all
// but empties the red channel) over a bright, pale band of haze at the horizon; at twilight the zenith
// goes ozone teal-cobalt while the horizon keeps its peach (toward the sun) and the Belt of Venus over the
// Earth's shadow (away). Graded here so the dome, the water's and the paint's reflections all agree;
// the haze reads the horizon (elevation ~0.7 deg), where the grade is nil, so far land keeps the
// physical colour.
vec3 ggSkyGrade(vec3 L, vec3 dir) {
  float el = max(dir.y, 0.0);
  float sy = uSunDir.y;
  float day = smoothstep(-0.01, 0.07, sy);
  float tw = smoothstep(0.05, -0.01, sy) * (1.0 - smoothstep(-0.16, -0.26, sy));
  float cs = dot(dir, uSunDir);
  float nearSun = smoothstep(0.82, 0.985, cs);
  float up = smoothstep(0.015, 0.4, el);
  vec3 g = mix(vec3(1.0), vec3(0.34, 1.0, 1.08), up * day * (1.0 - 0.8 * nearSun));
  g = mix(g, vec3(0.18, 1.2, 0.86), smoothstep(0.04, 0.3, el) * tw * (1.0 - 0.6 * nearSun));
  // the low band: a bright multiple-scattered haze line (photos: ~1.5x the sky a few degrees up), pale blue
  float lowB = exp(-el * 22.0) * day;
  L *= g * (1.0 + 0.55 * lowB);
  float l = dot(L, vec3(0.2126, 0.7152, 0.0722));
  L = mix(L, vec3(l), 0.06 * lowB);
  // twilight, away from the sun: the Earth's shadow, a blue-grey band on the horizon lit by the bright
  // twilight sky (the single-scattering table leaves it a dark brown there)
  float away = smoothstep(0.1, -0.6, dot(normalize(dir.xz + vec2(1e-5)), normalize(uSunDir.xz + vec2(1e-5))));
  float esh = tw * away * (1.0 - smoothstep(0.03, 0.1, el));
  // ...and over it the Belt of Venus, a desaturated pink (the table makes it a brown-orange smog band)
  float belt = tw * away * smoothstep(0.03, 0.07, el) * (1.0 - smoothstep(0.1, 0.22, el));
  L = mix(L, vec3(l) * vec3(2.7, 2.0, 2.3), belt * 0.75);
  return mix(L, vec3(l) * vec3(3.0, 3.5, 5.0), esh * 0.85);
}
// clear sky radiance (scene units) toward dir, without the sun/moon discs and clouds
vec3 ggSkyClear(vec3 dir) {
  vec2 uv = ggSkyUv(dir);
  return ggSkyGrade(uSunTop * ggLut(uSkyLutSun, uv) + uMoonTop * ggLut(uSkyLutMoon, uv), dir) + ggNightGlow(dir);
}
// A cloud's underside at night over San Francisco: lit from below by the city's sodium and warm LED, dark
// away from it and overhead, brightest low over the city (bearing ~135). The day model leaves a neutral mid
// grey there, which read as a daytime overcast. L: what the day model gives; keeps the hue-free part's
// luminance, re-lit by the tint. Used by the overcast sky, the dome's cloud slab (with its own tint for loose
// cumulus) and the wet ceiling
vec3 ggNightCloud(vec3 L, vec3 dir, vec3 tint) {
  float n = smoothstep(0.3, 1.0, uNight);
  if (n <= 0.0) return L;
  float l = dot(L, vec3(0.2126, 0.7152, 0.0722));
  float az = cos(atan(dir.x, -dir.z) - 2.36);
  float e = max(dir.y, 0.0);
  float city = (0.4 + 0.6 * smoothstep(-0.3, 0.9, az)) * (0.5 + 0.65 * exp(-e * 8.0));
  return mix(L, l * tint * city, n);
}
const vec3 GG_NIGHT_DECK = vec3(1.12, 0.665, 0.336);
vec3 ggNightCloud(vec3 L, vec3 dir) { return ggNightCloud(L, dir, GG_NIGHT_DECK); }
// The overcast's underside toward dir, as a phone renders it. By day it exposes for the land and water, so
// a deck goes a bright, pale grey (ref/24's sky ~182/255, ref/20's ~151; at the deck's own mean radiance,
// which the meter and the land's light assume, it read as a dim grey filter at ~120), a little brighter low
// down, where the line of sight runs through more of the lit layer and the lit haze under it. At night the
// deck stays dark (ggNightCloud re-lights it from the city), darker toward the horizon as before.
vec3 ggDeckRad(vec3 dir) {
  float e = clamp(dir.y, 0.0, 1.0);
  float day = 1.0 - smoothstep(0.3, 1.0, uNight);
  float g = mix(0.75 + 0.35 * clamp(e * 3.0, 0.0, 1.0), 1.7 * mix(1.12, 1.0, smoothstep(0.0, 0.4, e)), day);
  return uOvercastRad * g;
}
// the sky as haze sees it: overcast greys it toward the cloud deck's radiance
vec3 ggSky(vec3 dir) {
  vec3 c = ggSkyClear(dir);
  // (under a deck the city's light is already in the deck's radiance, spread by the cloud: only a faint
  // warm band where the lit murk over the city meets the horizon. The clear sky's sharp light dome here,
  // 1.6x, made a bright orange wall of the water and the hills under a grey night sky)
  float e = max(dir.y, 0.0);
  float az = cos(atan(dir.x, -dir.z) - 2.36);
  vec3 o = ggDeckRad(dir)
         + uGlow * vec3(1.3, 0.95, 0.55) * 0.45 * exp(-e * 19.0) * (0.3 + 0.7 * smoothstep(0.35, 0.97, az)) * smoothstep(0.3, 1.0, uNight);
  // in rain the low horizon is the wet ceiling's own murk (ggCeil): far land, the water's horizon and the
  // sky over them meet in one grey instead of a dark band under a pale sky
  o = mix(o, uCeilRad, clamp(uWet * 1.6, 0.0, 1.0) * (1.0 - smoothstep(0.0, 0.2, e)));
  return mix(c, ggNightCloud(o, dir), uOvercast);
}

// ---- aerial perspective
float ggOD(float h0, float h1, float d, float H) {
  float dh = h1 - h0;
  if (abs(dh) < 1.0) return d * exp(-0.5 * (h0 + h1) / H);
  return d * H / dh * (exp(-h0 / H) - exp(-h1 / H));
}
// rain shafts: uneven vertical veils by bearing, 0..1 (noise on the unit circle of bearings: no seam due
// south, which is in the frame). The haze, the ceiling's murk and the dome's veils share them
float ggShaft(vec3 v) {
  vec2 c = normalize(vec2(v.x, -v.z) + vec2(1e-5, 0.0));
  float sh = ggNoise(c * 3.0 + vec2(uTime * 0.003, 3.7)) * 0.65 + ggNoise(c * 8.0 + vec2(-uTime * 0.005, 8.1)) * 0.35;
  return smoothstep(0.35, 0.8, sh);
}
// in rain the far haze comes in those veils, hanging from the cloud base
float ggRainVeil(vec3 v, float dist) {
  if (uWet < 0.01) return 1.0;
  return 1.0 + uWet * smoothstep(1200.0, 7000.0, dist) * (1.6 * ggShaft(v) - 0.25);
}
vec3 ggTransmittance(vec3 wp) {
  vec3 d = wp - uEye;
  float dist = length(d);
  float h0 = abs(uEye.y), h1 = max(wp.y, 0.0);
  float odR = ggOD(h0, h1, dist, 8000.0), odM = ggOD(h0, h1, dist, uHM) * ggRainVeil(d / max(dist, 1e-3), dist);
  return exp(-(uBetaR * odR + vec3(uBetaM * 1.11) * odM));
}
vec3 ggAerial(vec3 col, vec3 wp) {
  vec3 d = wp - uEye;
  float dist = length(d);
  vec3 v = d / max(dist, 1e-3);
  vec3 T = ggTransmittance(wp);
  vec3 hz = ggSky(normalize(vec3(v.x, max(abs(v.y), 0.012), v.z)));
  return col * T + hz * (1.0 - T);
}

// ---- Karl: the marine layer
// The bank's top: two scales of billows from the shared noise tile (r: warped billows), ~190-380 m swells
// and ~20-40 m lumps, drifting east with the flow (the small ones a little faster: they churn). Near the
// bridge the top is held ~5-15 m under the deck, with wisps reaching up around the towers and the truss,
// so the deck rides just over the fog as in the classic photos. Filtered lookups (lod by distance): the
// old per-pixel hash noise cost ~150 noise calls per pixel per object.
const float GG_FOG_TILE = 6080.0;
float ggFogTop(vec2 xz, float t) {
  float drift = uTime * uFogFlow.x;
  vec2 q = (xz - vec2(drift, 0.0)) / GG_FOG_TILE + uFogFlow.w * 0.0625;
  float big = ggNT(q, ggLod(t, 24.0)).r;
  vec2 q2 = (xz - vec2(drift * 1.35, 0.0)) / (GG_FOG_TILE / 9.3) + uFogFlow.w * 0.17 + vec2(0.37, 0.71);
  float fine = ggNT(q2, ggLod(t, 2.6)).r;
  float top = uFog.y + ((big - 0.5) + 0.32 * (fine - 0.5)) * 3.2 * uFogFlow.z;
  // the hold under the deck (only for the low bank, not when the overlook stands inside the fog)
  vec2 rel = xz - uBridgeAxis.xy;
  float across = abs(rel.x * uBridgeAxis.w - rel.y * uBridgeAxis.z);
  float along = dot(rel, uBridgeAxis.zw);
  // (a fog report's deeper bank, top ~110 m, drowns the deck: no hold)
  float hold = smoothstep(480.0, 220.0, across) * smoothstep(1600.0, 1250.0, abs(along)) * (1.0 - smoothstep(92.0, 105.0, uFog.y));
  float cap = 53.0 + 22.0 * fine * fine * smoothstep(200.0, 30.0, across);
  return mix(top, min(top, cap), hold);
}
// how far inside the bank the overlook stands (0: above it, 1: in it)
float ggFogInside() { return smoothstep(uEye.y - 10.0, uEye.y + 30.0, uFog.y); }
float ggFogDensity(vec3 p, float top, float t) {
  // pours in from the Pacific (west, -x), thinning over the bay
  float bay = 1.0 - uFogFlow.y * smoothstep(-500.0, 6000.0, p.x);
  vec2 q = (p.xz - vec2(uTime * uFogFlow.x, 0.0)) / 14400.0 + uFogFlow.w * 0.1;
  float holes = smoothstep(0.18, 0.62, ggNT(q, ggLod(t, 56.0)).g * 1.15 - 0.08 + 0.35 * uFog.w);
  float body = 1.0 - smoothstep(top - uFog.z, top, p.y);
  // seen from above, the bank thins toward the overlook's own shore, so dark water shows near the lens
  float above = smoothstep(uFog.y - 10.0, uFog.y + 30.0, uEye.y);
  float near = 1.0 - above * 0.7 * smoothstep(800.0, 180.0, length(p.xz - uEye.xz));
  // inside a deep bank: drifting thicker and thinner parcels (~60-300 m, +-50 %), denser toward the water,
  // so the tower is crisp in places and swallowed in others and the deck goes before the tower top
  float inside = ggFogInside();
  if (inside > 0.0) {
    // (one fetch: r gives ~250 m parcels, b the ~80 m Perlin-Worley lumps inside them)
    vec4 nz = ggNT((p.xz - vec2(uTime * uFogFlow.x * 1.2, 0.0)) / 4000.0 + vec2(p.y / 300.0, -p.y / 450.0), ggLod(t, 16.0));
    float parcel = clamp(1.0 + 2.4 * (nz.r * 0.65 + nz.b * 0.35 - 0.5), 0.2, 2.0);
    body *= mix(1.0, parcel * (0.65 + 0.75 * exp(-max(p.y, 0.0) / 90.0)), inside);
  }
  return uFog.x * body * bay * holes * near;
}
// returns (in-scattered radiance, transmittance) of the fog between the eye and wp
vec4 ggFog(vec3 wp, float pxSeed) {
  if (uFog.x <= 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
  vec3 ro = uEye;
  vec3 rd = wp - ro;
  float tEnd = length(rd);
  rd /= max(tEnd, 1e-3);
  tEnd = min(tEnd, 40000.0);
  // clip the ray to the fog's slab (0 .. top + lumps)
  float ceilY = uFog.y + 1.6 * uFogFlow.z + 4.0;
  float t0 = 0.0, t1 = tEnd;
  if (abs(rd.y) > 1e-5) {
    float ta = (ceilY - ro.y) / rd.y, tb = (-ro.y) / rd.y;
    t0 = max(t0, min(ta, tb));
    t1 = min(t1, max(ta, tb));
  } else if (ro.y > ceilY) {
    return vec4(0.0, 0.0, 0.0, 1.0);
  }
  if (t1 <= t0) return vec4(0.0, 0.0, 0.0, 1.0);
  // from above, find where the ray first meets the lumpy top (a few steps through the lump zone, then
  // a bisection) and start the march there, so its finest steps fall on the billows
  if (rd.y < -1e-4 && ro.y > ceilY) {
    float tz = min(t1, (uFog.y - 1.6 * uFogFlow.z - uFog.z - ro.y) / rd.y);
    float a0 = t0, a1 = tz;
    bool hit = false;
    for (int k = 1; k <= 6; k++) {
      float tk = t0 + (tz - t0) * float(k) / 6.0;
      vec3 pk = ro + rd * tk;
      if (pk.y < ggFogTop(pk.xz, tk)) { a1 = tk; hit = true; break; }
      a0 = tk;
    }
    if (!hit) return vec4(0.0, 0.0, 0.0, 1.0);
    for (int k = 0; k < 3; k++) {
      float tm = 0.5 * (a0 + a1);
      vec3 pm = ro + rd * tm;
      if (pm.y < ggFogTop(pm.xz, tm)) a1 = tm; else a0 = tm;
    }
    t0 = a0;
  }
  // steps grow with the square of the distance from where the ray enters the bank: fine where the
  // top and the near fog are, coarse far away; the segments tile the whole in-layer path, so the
  // transmittance always falls with distance
  // (inside a deep bank no ray ends early: 8 steps there, 12 for the bank seen from above)
  const int N = 12;
  float inside = ggFogInside();
  int nAct = inside > 0.5 ? 8 : N;
  float fn = float(nAct);
  float span = t1 - t0;
  // (white per-ray jitter, mostly: an ordered dither shows as stripes on a thick bank; no gl_FragCoord,
  // night.ts runs this in a vertex shader)
  float j = fract(pxSeed * 0.25 + ggHash12(rd.xz * 5171.0 + rd.y * 913.0));
  // forward scattering: the bank glows toward the sun
  float cs = dot(rd, uSunDir);
  float ph = 0.75 + 0.25 * min(0.64 / pow(1.36 - 1.2 * cs, 1.5), 6.0);
  float sunY = max(uSunDir.y, 0.05);
  float lh = length(uSunDir.xz);
  vec2 sdir = normalize(uSunDir.xz + vec2(1e-4));
  // the bank's light: its top is a bright cloud top (high albedo, sunlit crests near white); inside a deep
  // bank the light comes down from that sunlit top, a little cool (~6000-6500 K)
  vec3 litK = mix(vec3(1.62, 1.72, 1.86), vec3(1.1, 1.25, 1.55), inside);
  vec3 ambK = mix(vec3(0.82, 1.0, 1.32), vec3(0.85, 1.0, 1.25), inside);
  vec3 L = vec3(0.0);
  float Tr = 1.0;
  for (int i = 0; i < N; i++) {
    if (i >= nAct) break;
    float fa = float(i) / fn, fb = float(i + 1) / fn;
    float ds = span * (fb * fb - fa * fa);
    float fm = (float(i) + j) / fn;
    float tc = t0 + span * fm * fm;
    vec3 p = ro + rd * tc;
    float top = ggFogTop(p.xz, tc);
    float s = ggFogDensity(p, top, tc);
    if (s > 1e-6) {
      float depth = max(top - p.y, 0.0);
      // billows: Lambert on the top's own slope toward the sun. Sun-facing flanks stand bright, the
      // far flanks and troughs fall into the blue sky's light
      float crest = clamp((top - uFog.y) / max(uFogFlow.z, 1.0), -1.0, 1.0);
      float bil = 1.0 + 0.1 * crest;
      float shade = 0.0;
      if (depth < 110.0 && Tr > 0.2 && inside < 0.5) {
        float g = (ggFogTop(p.xz + sdir * 14.0, tc) - top) / 14.0;
        float lam = max(sunY - g * lh, 0.0) / (sqrt(1.0 + g * g) * sunY);
        float w = 1.0 - depth / 110.0;
        bil = mix(bil, clamp(lam, 0.0, 2.4), w);
        shade = w * (1.0 - clamp(lam, 0.0, 1.0));
      }
      vec3 lit = uFogLit * litK * bil * ph * exp(-depth * uFog.x * 0.5)
               + uFogAmb * ambK * (0.6 + 0.4 * exp(-depth * uFog.x * 0.25)) * (1.0 - 0.1 * crest + 0.25 * shade);
      vec2 rel = p.xz - uBridgeAxis.xy;
      float along = dot(rel, uBridgeAxis.zw);
      float across = abs(rel.x * uBridgeAxis.w - rel.y * uBridgeAxis.z);
      float onDeck = smoothstep(1100.0, 900.0, abs(along));
      lit += uFogGlow * onDeck * exp(-across / 38.0) * exp(-abs(p.y - 78.0) / 30.0);
      float a = 1.0 - exp(-s * ds);
      L += Tr * a * lit;
      Tr *= 1.0 - a;
      if (Tr < 0.01) break;
    }
  }
  // by day, a surface inside the bank gets the sun only through the fog above it (diffused, much of it
  // scattered away): dark paint darkens first, then fades into the brighter fog. (Not at night: the lamps
  // and floods are inside, and night.ts's lights call this too.)
  if (Tr < 0.999 && uSunDir.y > -0.05) {
    float dIn = max(ggFogTop(wp.xz, tEnd) - wp.y, 0.0);
    Tr *= mix(1.0, 0.25 + 0.75 * exp(-dIn * uFog.x * 1.6), smoothstep(-0.05, 0.05, uSunDir.y));
  }
  return vec4(L, Tr);
}

// int_0^u smoothstep(0, 1, s) ds
float ggSmoothInt(float u) { u = max(u, 0.0); return u < 1.0 ? u * u * u * (1.0 - 0.5 * u) : u - 0.5; }
// The wet day's low cloud between the eye and wp: (in-scattered radiance, transmittance). Analytic, no march.
// - The cloud: its density rises through a soft zone (~2 ragged depths, from a little under the nominal
//   base) with height, integrated exactly along the straight path. Hills, Sutro Tower and the tower tops go
//   into it gradually and the cloud drapes over the far ridges; the farther of two equal heights is always
//   the more hidden (its path through the zone is longer), so both towers' tops go the same way. The old
//   hard base, wandering +-45 m per ray, took one tower's top and not the other's and cut the far shore
//   along a level line.
// - The rain under it: a murk that thickens with distance, in uneven shafts. It and the cloud both tend to
//   the ceiling's own grey, as does the haze's horizon (ggSky), so the far shore fades into the sky over it.
// - The base's underside is mottled (thicker: darker), a little darker overhead than at the horizon.
// Cost: two filtered fetches and two value noises per half-res fog texel.
vec4 ggCeil(vec3 wp) {
  if (uCeil.w <= 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
  vec3 d = wp - uEye;
  float dl = length(d);
  vec3 dir = d / max(dl, 1e-3);
  float dist = min(dl, 40000.0);
  // where the ray meets the base (or where it ends, if it stays under it), stretched footprint at grazing
  float tB = clamp((uCeil.x - uEye.y) / max(dir.y, 1e-4), 0.0, dist);
  vec2 xzB = uEye.xz + dir.xz * tB - vec2(3.0, 1.0) * uTime;
  float lt = tB / clamp(abs(dir.y) * 1.5, 0.03, 1.0);
  float nb = ggNT(xzB / 6000.0 + 0.43, ggLod(lt, 23.0)).g;
  // (the base's shading: broad only, ~3-12 km, blurred twice the footprint)
  float ns = ggNT(xzB / 24000.0 + 0.71, ggLod(lt * 2.0, 94.0)).g;
  float w = 2.0 * uCeil.z + 60.0;
  float a = uCeil.x - 0.25 * w + (0.5 - nb) * 0.8 * uCeil.z;
  float y0 = uEye.y, y1 = uEye.y + dir.y * dist;
  float dy = y1 - y0;
  float odC = abs(dy) < 0.5 ? dist * smoothstep(a, a + w, 0.5 * (y0 + y1))
                            : dist * w * (ggSmoothInt((y1 - a) / w) - ggSmoothInt((y0 - a) / w)) / dy;
  odC *= uCeil.y;
  float odR = dist * (1.6e-5 + 5.0e-5 * uWet) * (1.0 + uWet * (1.3 * ggShaft(dir) - 0.25));
  float T = exp(-(odC + odR) * uCeil.w);
  // the base's light: a near-even grey (ref/24) with broad, low-contrast variation only, and none toward the
  // horizon, where any texture on a plane compresses into horizontal bands (a 1.9 km Perlin-Worley and a
  // 6 km fbm at +-45 % read as smeared stretched noise across the frame's upper half)
  float mott = 1.0 - (0.5 * (ns - 0.48) + 0.2 * (nb - 0.48)) * smoothstep(0.03, 0.35, dir.y);
  // (heavier overhead, as under a real rain deck: the light comes in from the thinner cloud far off)
  vec3 Rc = uCeilRad * mott * (1.0 - 0.3 * smoothstep(0.0, 0.3, dir.y));
  vec3 Rr = uCeilRad * 1.06;
  vec3 R = (odC * Rc + odR * Rr) / max(odC + odR, 1e-9);
  return vec4(ggNightCloud(R, dir) * (1.0 - T), T);
}

// haze, then fog and the ceiling; pxSeed in 0..1 (dither)
vec3 ggAtmos(vec3 col, vec3 wp, float pxSeed) {
  col = ggAerial(col, wp);
  vec4 f = ggFog(wp, pxSeed);
  vec4 c = ggCeil(wp);
  return (col * c.a + c.rgb) * f.a + f.rgb;
}

// ---- the bridge's sun shadow (hardware PCF, 5 taps)
float ggShadow(vec3 wp, vec3 n) {
  if (uShadowOn < 0.5) return 1.0;
  vec4 lp = uShadowMatrix * vec4(wp + n * 0.35, 1.0);
  vec3 c = lp.xyz / lp.w;
  if (c.x <= 0.0 || c.x >= 1.0 || c.y <= 0.0 || c.y >= 1.0) return 1.0;
  float z = min(c.z, 0.9999) - 0.0004;
  float o = uShadowTexel * 1.2;
  float s = texture(uShadowMap, vec3(c.xy, z));
  s += texture(uShadowMap, vec3(c.xy + vec2(o, o * 0.3), z));
  s += texture(uShadowMap, vec3(c.xy + vec2(-o * 0.3, o), z));
  s += texture(uShadowMap, vec3(c.xy + vec2(-o, -o * 0.3), z));
  s += texture(uShadowMap, vec3(c.xy + vec2(o * 0.3, -o), z));
  return s * 0.2;
}

// in the reflection pass, nothing under the water
void ggClip(vec3 wp) { if (uMirror > 0.5 && wp.y < -0.05) discard; }

vec4 ggOut(vec3 col, float a) {
  col = max(col, vec3(0.0)) * uExposure;
  col = min(col, vec3(30000.0));
  if (uEnc > 0.5) col = col / (1.0 + col);
  return vec4(col, a);
}

// sun + moon direct light for a Lambert surface (shadow applies to the sun)
vec3 ggDirect(vec3 n, float sh) {
  return uSunE * max(dot(n, uSunDir), 0.0) * sh + uMoonE * max(dot(n, uMoonDir), 0.0);
}
// sky and ground light for a surface facing n (irradiance / pi, i.e. radiance of a white Lambert surface)
vec3 ggAmbient(vec3 n) {
  float up = n.y;
  vec3 sky = mix(uSkyHor, uSkyUp, smoothstep(-0.2, 0.9, up));
  return mix(uGround, sky, 0.5 + 0.5 * up);
}
`;

/** a vertex chunk: world position with the Earth's curvature drop relative to the eye */
export const CURVE_VERTEX_GLSL = /* glsl */ `
float ggDropV(vec3 wp, vec3 eye) {
  vec2 d = wp.xz - eye.xz;
  return dot(d, d) / (2.0 * ${EARTH_RADIUS_EFFECTIVE.toFixed(1)});
}
`;
