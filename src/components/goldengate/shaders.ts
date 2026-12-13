// GLSL for the Golden Gate. Five programs, in the order a frame runs them:
//   SKY:       single-scattering sky (Rayleigh, Mie, ozone) into a small
//              bearing x elevation table, redone every few seconds
//   SCENE:     the sharp picture, small: sky (and contrails), water (with
//              the land, the bridge and a passing ship mirrored in it, and
//              the ship's wake), the far land, the bridge, the fog, the
//              brush at the photographer's feet
//   BLUR:      the lens: each pixel gathers its aperture-shaped circle of
//              confusion from the sharp picture (cat's eye toward the edges)
//   BIRDS:     the birds, over the blurred picture at its resolution, each
//              softened by its own circle of confusion
//   BOKEH:     every point light as its own aperture-shaped disc (a meteor
//              as a streak), and its glitter on the water, added on top
//   COMPOSITE: lens and film: colour fringe, bloom, halation, vignette, tone,
//              grain; or,
//              for the pixel look, a palette and a Bayer matrix
// All radiance is relative to the Sun's irradiance above the air, times the
// exposure the camera picked.

import { ATMOS, MS_K } from "./sky";
import { FOCUS, SHIP } from "./life";
import { BR, DIST_MAX, PANO_WARP } from "./world";

const f = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);
const v3 = (a: readonly number[]) => `vec3(${a.map((x) => x.toExponential(4)).join(", ")})`;

export const VERT_FULL = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const ATMO = /* glsl */ `
#define PI 3.14159265
const float R_E = ${f(ATMOS.earth)};
const float R_A = ${f(ATMOS.top)};
const vec3 B_R = ${v3(ATMOS.rayleigh)};
const float H_R = ${f(ATMOS.rayleighH)};
const float B_M = ${ATMOS.mie.toExponential(4)};
const float B_ME = ${ATMOS.mieExt.toExponential(4)};
const float H_M = ${f(ATMOS.mieH)};
const float G_M = ${f(ATMOS.mieG)};
const vec3 B_O = ${v3(ATMOS.ozone)};
const float O_C = ${f(ATMOS.ozoneC)};
const float O_W = ${f(ATMOS.ozoneW)};
const float MSK = ${f(MS_K)};

vec3 dens(float h) { return vec3(exp(-h / H_R), exp(-h / H_M), max(0.0, 1.0 - abs(h - O_C) / O_W)); }
vec3 ext(vec3 d) { return B_R * d.x + B_ME * d.y + B_O * d.z; }
float sphere(vec3 p, vec3 d, float R) {
  float b = dot(p, d);
  float c = dot(p, p) - R * R;
  float disc = b * b - c;
  if (disc < 0.0) return -1.0;
  float s = sqrt(disc);
  if (-b - s > 0.0) return -b - s;
  if (-b + s > 0.0) return -b + s;
  return -1.0;
}
vec3 transTo(vec3 q, vec3 s) {
  if (sphere(q, s, R_E) > 0.0) return vec3(0.0);
  float len = sphere(q, s, R_A);
  if (len <= 0.0) return vec3(1.0);
  vec3 od = vec3(0.0);
  float prev = 0.0;
  for (int i = 0; i < 6; i++) {
    float u = float(i + 1) / 6.0;
    float t1 = len * u * u;
    float dt = t1 - prev;
    float t = 0.5 * (prev + t1);
    prev = t1;
    od += ext(dens(length(q + s * t) - R_E)) * dt;
  }
  return exp(-od);
}
float phaseR(float mu) { return 3.0 / (16.0 * PI) * (1.0 + mu * mu); }
float phaseM(float mu) {
  float g = G_M;
  return 3.0 / (8.0 * PI) * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
}
`;

export const SKY_FRAG = /* glsl */ `#version 300 es
precision highp float;
${ATMO}
uniform vec2 uSize;
uniform float uCamH;
uniform vec3 uSunDir, uMoonDir, uSunE, uMoonE, uMsSun, uMsMoon, uGlow;
uniform vec3 uTwi;   // the multiple-scattering residual at the zenith (see sky.ts)
uniform vec4 uWeather; // cloudCover, rain, snow, storm
out vec4 oColor;

float twilightShape(vec3 v, vec3 s) {
  float e = asin(clamp(v.z, 0.0, 1.0));
  float hz = length(v.xy), hs = length(s.xy);
  float cg = hz > 1e-6 && hs > 1e-6 ? dot(v.xy, s.xy) / (hz * hs) : 0.0;
  return (0.7 + 1.3 * pow(max(cg, 0.0), 3.0) * exp(-e / 0.35) + 0.3 * (1.0 - e / (0.5 * PI))) / 0.715;
}

vec3 scatter(vec3 v, vec3 s, vec3 e, vec3 ms) {
  vec3 p = vec3(0.0, 0.0, R_E + uCamH);
  float len = sphere(p, v, R_A);
  if (len <= 0.0) return vec3(0.0);
  float mu = dot(v, s);
  float pr = phaseR(mu), pm = phaseM(mu);
  vec3 sum = vec3(0.0), od = vec3(0.0);
  float prev = 0.0;
  for (int i = 0; i < 14; i++) {
    float u = float(i + 1) / 14.0;
    float t1 = len * u * u;
    float dt = t1 - prev;
    float t = 0.5 * (prev + t1);
    prev = t1;
    vec3 q = p + v * t;
    float r = length(q);
    vec3 d = dens(r - R_E);
    vec3 ex = ext(d);
    vec3 half_ = od + ex * dt * 0.5;
    od += ex * dt;
    // multiple scattering, approximated: the air is also lit by the sky's own
    // light, fading gently along anti-solar rays so the eastern horizon at
    // sunset holds a soft mauve-slate mist instead of collapsing into a dark band
    float dMu = dot(q, s) / r - s.z;
    float msW = exp(max(-12.0, MSK * min(dMu, 0.0) * 0.32 + MSK * max(dMu, 0.0)));
    float domeFloor = 0.14 * smoothstep(-0.14, 0.02, s.z);
    vec3 tl = transTo(q, s);
    vec3 sigS = B_R * d.x + B_M * d.y;
    vec3 single = tl * (B_R * d.x * pr + B_M * d.y * pm) * e;
    sum += exp(-half_) * (single + sigS * ms * max(msW, domeFloor) / (4.0 * PI)) * dt;
  }
  return sum;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  float b = uv.x * 2.0 * PI;
  // floor minimum elevation slightly above horizontal so the horizon texel
  // never traces an unphysical 1000 km black extinction chord at sunset
  float e = max(uv.y * uv.y * 0.5 * PI, 0.004);
  vec3 v = vec3(cos(e) * sin(b), cos(e) * cos(b), sin(e));
  vec3 c = scatter(v, uSunDir, uSunE, uMsSun);
  if (uMoonE.g > 0.0) c += scatter(v, uMoonDir, uMoonE, uMsMoon);
  c += uTwi * twilightShape(v, uSunDir);
  // subtle cool periwinkle-azure high-altitude ozone lift when the sun is low,
  // giving sunset & sunrise skies a natural peach-horizon-to-lavender-zenith gradient
  float lowSun = smoothstep(-0.04, 0.05, uSunDir.z) * smoothstep(0.24, 0.06, uSunDir.z);
  float highDome = smoothstep(0.05, 0.30, e);
  c *= mix(vec3(1.0), vec3(0.90, 0.95, 1.18), lowSun * highDome * 0.75);
  // the cities' glow on the night sky: warm amber-mauve low over SF and Oakland,
  // transitioning rapidly into velvety deep midnight indigo-navy overhead
  float toward = 0.5 + 0.5 * cos(b - 1.75);
  vec3 tint = mix(vec3(1.06, 0.72, 0.54), vec3(0.20, 0.44, 1.56), smoothstep(0.012, 0.18, e));
  c += uGlow.g * tint * (0.28 + 0.72 * toward * toward) * (0.42 + 0.58 * exp(-e / 0.10));
  // overcast Pacific stratus veiling: keeps aerial perspective and horizon haze
  // seamlessly locked to the cloud deck across overcast, rain, storm, and snow
  float ov = smoothstep(0.42, 0.96, uWeather.x);
  if (ov > 0.001) {
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float dayF = smoothstep(-0.08, 0.08, uSunDir.z);
    float wet = clamp(uWeather.y + uWeather.w * 0.7, 0.0, 1.0);
    vec3 dayOver = mix(vec3(0.90, 0.94, 1.02), vec3(0.68, 0.78, 0.94), wet);
    dayOver = mix(dayOver, vec3(0.84, 0.90, 0.98), uWeather.z * 0.75);
    float elevGrad = mix(1.06, 0.68, smoothstep(0.02, 0.42, e));
    float stormDrop = 1.0 - 0.34 * uWeather.y - 0.30 * uWeather.w - 0.12 * uWeather.z;
    vec3 nightOver = mix(vec3(1.12, 0.84, 0.68), vec3(0.56, 0.68, 0.98), smoothstep(0.02, 0.26, e)) * (0.82 + 0.35 * toward);
    vec3 target = lum * mix(nightOver, dayOver * elevGrad * max(0.32, stormDrop), dayF);
    c = mix(c, target, ov * mix(0.62, 0.84, dayF));
  }
  oColor = vec4(c, 1.0);
}`;

// ---- shared ------------------------------------------------------------------
const COMMON = /* glsl */ `
#define PI 3.14159265
const float FOCUS = ${f(FOCUS)};
// a thin lens's blur for something d metres away, as a share of its blur at
// infinity: sharp on the bridge (~FOCUS), softly defocused on the far city
// and hills, lush foreground defocus on the Marin brush a few metres away
float blurK(float d) { return clamp(abs(1.0 - FOCUS / max(d, 2.0)), 0.0, 2.6); }
uniform vec4 uCam;    // yaw, pitch (rad), focal length (px of this target), camera height (m)
uniform vec2 uRes;    // this target's size
uniform float uT;     // animation clock (s)
uniform vec4 uFog;    // amount, top (m), reach (m east of the bridge), extinction (1/m)
uniform vec2 uWind;   // m/s
uniform vec4 uBr;     // bridge centre (x, y), axis (x, y)
uniform vec2 uCamBr;  // the camera in bridge coordinates (s, n)
uniform vec4 uBrush;  // the brush's mean top (rad), the view's yaw and half-width (rad)

vec3 camFw() { return vec3(sin(uCam.x) * cos(uCam.y), cos(uCam.x) * cos(uCam.y), sin(uCam.y)); }
vec3 camRt() { return vec3(cos(uCam.x), -sin(uCam.x), 0.0); }
vec3 rayAt(vec2 px) {
  vec3 fw = camFw(), rt = camRt(), up = cross(rt, fw);
  vec2 q = (px - 0.5 * uRes) / uCam.z;
  return normalize(fw + rt * q.x + up * q.y);
}
/** a direction to this target's pixels; z < 0 when behind the camera */
vec3 project(vec3 d) {
  vec3 fw = camFw(), rt = camRt(), up = cross(rt, fw);
  float z = dot(d, fw);
  return vec3(0.5 * uRes + uCam.z * vec2(dot(d, rt), dot(d, up)) / max(z, 1e-4), z);
}

float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
float noise2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), u.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), u.x), u.y);
  float b = mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), u.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), u.x), u.y);
  return mix(a, b, u.z);
}
float fbm2(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * noise2(p); p = p * 2.03 + 17.1; a *= 0.5; } return s / 0.9375; }
float fbm3(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { s += a * noise3(p); p = p * 2.07 + 11.3; a *= 0.5; } return s / 0.875; }

// Karl: the marine layer poured east through the Gate from the Pacific,
// behind the camera. A dense bank with a lumpy, billowy top rolling along on
// the wind, deepest in the strait, breaking into ragged wisps over the bay;
// the camera's ridge stands above it, so the towers rise out of its pillows.
float fogTop(vec2 q) {
  return uFog.y * (0.48 + 0.72 * fbm2(q / 680.0) + 0.34 * noise2(q / 220.0 + 4.1));
}
float fogDensity(vec3 p, out float topOut) {
  topOut = 0.0;
  if (uFog.w <= 0.0) return 0.0;
  vec2 q = p.xy - uWind * uT;
  float top = fogTop(q);
  topOut = top;
  float vert = 1.0 - smoothstep(top - 18.0, top + 6.0, p.z);
  if (vert <= 0.0) return 0.0;
  float east = dot(p.xy - uBr.xy, vec2(uBr.w, -uBr.z));
  float edgeNoise = (fbm2(q / 750.0 + 9.2) - 0.5) * 1800.0;
  float reach = 1.0 - smoothstep(uFog.z - 800.0, uFog.z + 2400.0, east + edgeNoise);
  if (reach <= 0.0) return 0.0;
  float n = fbm3(vec3(q / 420.0, p.z / 60.0 + uT * 0.004));
  float body = smoothstep(0.46 - uFog.x * 0.38, 0.78 - uFog.x * 0.30, n + 0.1);
  float clear = smoothstep(140.0, 680.0, length(p.xy));
  return uFog.w * vert * reach * body * clear;
}
float fogDensity(vec3 p) {
  float topOut;
  return fogDensity(p, topOut);
}

// Marin coastal coyote brush and sage on the left shoulder of Hawk Hill's
// summit, dropping down out of frame toward the right so the strait's water
// opens cleanly across the lower frame (matching real Hawk Hill framing)
float brushTop(float b) {
  float bd = degrees(b);
  float x = (b - uBrush.y) / uBrush.z;
  float slope = mix(3.6, -4.4, smoothstep(-1.05, 0.35, x));
  float e = degrees(uBrush.x) + slope
    + 1.35 * (fbm2(vec2(bd * 0.14, 3.1)) - 0.5)
    + 0.38 * (noise2(vec2(bd * 0.52, 5.4)) - 0.5);
  return radians(e);
}
// how much of a direction the brush hides: a few metres off, its edge is
// softly defocused even before the lens pass
float brushCover(float b, float e) {
  return clamp((brushTop(b) - e) / radians(1.7) + 0.5, 0.0, 1.0);
}
`;

// sampled by the scene (for both panoramas) and by the sprites (occlusion)
const PANO_DECL = /* glsl */ `
uniform sampler2D uPA0, uPA1, uPA2, uPB0, uPB1;
uniform vec2 uPanoB;   // bearing range (rad)
uniform vec4 uPanoV;   // elevation ranges (rad): A v0, v1; B v0, v1
const float DMAX = ${f(DIST_MAX)};
const float PANO_WARP = ${f(PANO_WARP)};
float panoDist(float enc) { return 4.0 * exp(enc * log(DMAX / 4.0)); }
vec2 panoUV(float b, float e, bool mirror) {
  float u = (b - uPanoB.x) / (uPanoB.y - uPanoB.x);
  if (mirror) return vec2(u, (e - uPanoV.z) / (uPanoV.w - uPanoV.z));
  if (e < uPanoV.x || e > uPanoV.y) return vec2(u, -1.0);
  float s = clamp((uPanoV.y - e) / (uPanoV.y - uPanoV.x), 0.0, 1.0);
  return vec2(u, 1.0 - pow(s, PANO_WARP));
}
`;

export const SCENE_FRAG = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${PANO_DECL}
uniform sampler2D uSky;
uniform vec3 uSunDir, uMoonDir;
uniform vec3 uSunE, uMoonE;       // direct light at the bridge
uniform float uSunVis;            // what of the sun the Marin hills leave the bridge
uniform vec3 uAmbUp, uAmbSide;    // sky light on an upward and on a west-facing surface
uniform vec4 uNight;              // city lights, tower floods, roadway lamps, car lights
uniform vec3 uFlood, uLampRoad, uLampFog, uFloodFog, uCityFog;
uniform vec3 uExt;                // extinction near the ground (1/m)
uniform float uGold;              // the grass: 0 winter green, 1 summer gold
uniform float uCarpet;            // the city's unresolved lights, radiance at full density
uniform vec4 uCtrA[3], uCtrB[3], uCtrC[3]; // contrails: ends (direction, angular half-width); colour, depth
uniform int uCtrs;
uniform vec4 uShip;               // a ship: centre (x, y), heading (x, y)
uniform float uShipOn;
uniform vec4 uSail[3];            // sailboats: (x, y, heading rad, mast height m)
uniform int uSails;
uniform vec4 uWeather;            // cloudCover, rain, snow, storm
uniform vec4 uWindMeta;           // windNorm, windScreenX, lightning, 0
out vec4 oColor;

const vec3 IO = vec3(0.215, 0.039, 0.017); // weathered International Orange painted steel (grounded rust-vermilion, never neon salmon)
const float TOP = ${f(BR.towerTop)};
const float HALF = ${f(BR.half)};
const float S_TOWER = ${f(BR.tower)};
const float S_ANCHOR = ${f(BR.anchor)};
const float S_SOUTH = ${f(BR.south)};
const float S_NORTH = ${f(BR.north)};
const float TRUSS = ${f(BR.truss)};

vec3 skyL(vec3 d) {
  float b = atan(d.x, d.y);
  float e = asin(clamp(d.z, 0.0, 1.0));
  return texture(uSky, vec2(fract(b / (2.0 * PI)), sqrt(e / (0.5 * PI)))).rgb;
}
// horizon-matched atmospheric inscatter so distant hills and bay water dissolve
// seamlessly into the low sky with zero sunset horizon seam
vec3 hazeSky(vec3 d) {
  return mix(skyL(vec3(d.xy, 0.005)), skyL(vec3(d.xy, 0.024)), 0.30);
}

float trussBottom(float s) {
  float a = abs(s);
  if (a <= S_TOWER) return 66.0 + 2.5 * (1.0 - (s / S_TOWER) * (s / S_TOWER));
  if (a <= S_ANCHOR) return 66.0 - 4.0 * ((a - S_TOWER) / (S_ANCHOR - S_TOWER));
  return 62.0 - (a - S_ANCHOR) * 0.012;
}
float cableZ(float s) {
  float a = abs(s);
  if (a <= S_TOWER) return ${f(BR.cableLow)} + ${f(BR.cableTop - BR.cableLow)} * (s / S_TOWER) * (s / S_TOWER);
  float t = min(1.0, (a - S_TOWER) / (S_ANCHOR - S_TOWER));
  return ${f(BR.cableTop)} - ${f(BR.cableTop - 68)} * t - 22.0 * t * (1.0 - t);
}

// what part of a pixel of width fp centred at x the interval [a, b] covers
float cover(float a, float b, float x, float fp) {
  return clamp((min(b, x + 0.5 * fp) - max(a, x - 0.5 * fp)) / fp, 0.0, 1.0);
}

// sunlight, moonlight and skylight on a face of the bridge with normal N
vec3 dayLight(vec3 N) {
  vec3 E = uSunE * uSunVis * max(dot(N, uSunDir), 0.0) + uMoonE * max(dot(N, uMoonDir), 0.0);
  // directional sky fill: west face gets cool open Pacific sky, shadowed side faces stay deeper
  return E + uAmbSide * max(0.0, dot(N.xy, vec2(-1.0, 0.0)) * 0.48 + 0.38) + uAmbUp * 0.16;
}
// the towers' floodlights, at the sidewalks and under the roadway, aimed up the
// towers: how much reaches height z, k the share of the face in their beams
float floodAt(float z, float k) {
  return k * (z > 72.0 ? 1.0 / (1.0 + pow((z - 80.0) / 95.0, 2.0)) : 0.6 / (1.0 + pow((62.0 - z) / 30.0, 2.0)));
}
// The paint under warm floods: reflectance climbs steeply through 590 nm, so
// sodium floodlights read rich warm orange instead of flat red
const vec3 IOF = vec3(0.45, 0.140, 0.026);
vec3 paint(vec3 N, float z, float k) {
  float wet = clamp(uWeather.y * 0.85 + uWeather.w * 0.35, 0.0, 1.0);
  vec3 io = IO * mix(1.0, 0.84, wet);
  vec3 col = (io * dayLight(N) + IOF * uFlood * floodAt(z, k)) / PI;
  // subtle wet rain specular sheen catching the cool overcast sky dome
  col += (uAmbUp * 0.026 + uAmbSide * 0.018) * wet * (0.45 + 0.55 * max(N.z, 0.0)) / PI;
  return col;
}

// the tower legs, seen from the side: 97 steel cells at the base stepping in
// at each Art Deco portal down to 21 cells at the saddle
float legW(float z) {
  return z < 72.0 ? 16.2 : z < 114.0 ? 13.8 : z < 152.0 ? 11.6 : z < 188.0 ? 9.6 : 7.8;
}
float legA(float z) {
  return z < 72.0 ? 9.8 : z < 114.0 ? 8.6 : z < 152.0 ? 7.5 : z < 188.0 ? 6.4 : 5.4;
}

// one vertical leg of tower sT at transverse position nL (east +HALF or west -HALF)
void addTowerLeg(float sT, float nL, vec3 o, float s0, float n0, float ds, float dn, float dz, float px, vec2 ax, vec3 nWest, inout vec4 acc, inout float dist) {
  float r0 = (nL - n0) / dn;
  float z0 = o.z + r0 * dz;
  float A = legA(z0), W = legW(z0);
  float r = (nL - 0.5 * A - n0) / dn; // the west face
  float s = s0 + r * ds;
  float z = o.z + r * dz;
  float fp = r * px;
  float shift = -A * ds / dn;
  float lo = sT - 0.5 * W + min(0.0, shift), hi = sT + 0.5 * W + max(0.0, shift);
  // main shaft + stepped Art Deco finial / cable saddle cap above TOP
  float cz = cover(${f(BR.pier)}, TOP, z, fp) + cover(TOP, TOP + 4.5, z, fp) * cover(sT - 0.34 * W, sT + 0.34 * W, s, fp);
  float cFront = cover(sT - 0.5 * W, sT + 0.5 * W, s, fp) * min(cz, 1.0);
  float cSide = max(cover(lo, hi, s, fp) * min(cz, 1.0) - cFront, 0.0);
  float c = cFront + cSide;
  if (c <= 0.001) return;
  vec3 nSide = vec3(ax * (shift > 0.0 ? 1.0 : -1.0), 0.0);
  // Art Deco cellular vertical flutes, subtle riveted steel weathering & setback shadows
  float rib = 0.88 + 0.12 * cos((s - sT) / max(W * 0.16, 0.5) * PI);
  float weather = 0.94 + 0.11 * noise2(vec2((s - sT) * 0.35, z * 0.14));
  float stepShadow = 1.0
    - 0.28 * exp(-pow((z - 113.0) / 2.2, 2.0))
    - 0.28 * exp(-pow((z - 151.0) / 2.2, 2.0))
    - 0.28 * exp(-pow((z - 187.0) / 2.2, 2.0));
  vec3 colF = paint(nWest, z, 1.0) * rib * weather * stepShadow;
  vec3 colS = 0.60 * paint(nSide, z, 0.58) * weather * stepShadow;
  acc = mix(acc, vec4((colF * cFront + colS * cSide) / c, 1.0), min(c, 1.0));
  dist = r * length(vec2(1.0, dz));
}

// one cable plane (east +HALF or west -HALF): the main catenary cable and its vertical suspender ropes
void addCablePlane(float nP, vec3 o, float s0, float n0, float ds, float dn, float dz, float px, vec2 ac, vec3 nWest, bool withSuspenders, inout vec4 acc, inout float dist) {
  float r = (nP - n0) / dn;
  float s = s0 + r * ds;
  if (abs(s) > S_ANCHOR + 6.0) return;
  float z = o.z + r * dz;
  float fp = r * px;
  float cZ = cableZ(s);
  if (withSuspenders && abs(s) < S_ANCHOR - 8.0 && abs(abs(s) - S_TOWER) > 13.0) {
    float zDeck = trussBottom(s) + TRUSS;
    if (z > zDeck - fp && z < cZ + fp) {
      float sp = ${f(BR.suspender)};
      float dsS = abs(mod(s + 0.5 * sp, sp) - 0.5 * sp);
      // paired steel suspender ropes (~0.34 m visual width), energy-conserved by pixel footprint
      float cS = cover(-0.18, 0.18, dsS, max(fp, 0.36)) * cover(zDeck, cZ, z, fp);
      if (cS > 0.002) {
        vec3 sCol = paint(nWest, z, 0.2 * exp(-pow((abs(s) - S_TOWER) / 90.0, 2.0)));
        acc = mix(acc, vec4(sCol, 1.0), cS * 0.78);
        if (dist == 0.0) dist = r * length(vec2(1.0, dz));
      }
    }
  }
  // main cable: 0.92 m diameter; slope factor keeps steep runs evenly covered
  float sl = abs(cableZ(s + 2.0) - cableZ(s - 2.0)) / 4.0;
  float hw = 0.48 * sqrt(1.0 + sl * sl);
  float c = cover(cZ - hw, cZ + hw, z, fp);
  if (c > 0.002) {
    vec3 N = normalize(vec3(-ac * 0.55, 0.83));
    vec3 col = paint(N, cZ, exp(-pow((abs(s) - S_TOWER) / 95.0, 2.0)));
    acc = mix(acc, vec4(col, 1.0), c);
    dist = r * length(vec2(1.0, dz));
  }
}

// the four Art Deco portal struts above the deck and the three X-braced tiers below it
void addPortals(float sT, vec3 o, float s0, float n0, float ds, float dn, float dz, float px, vec2 ax, vec3 nWest, inout vec4 acc, inout float dist) {
  float rA = (-HALF + 2.5 - n0) / dn, rB = (HALF - 2.5 - n0) / dn;
  float rCl = abs(ds) > 1e-5 ? clamp((sT - s0) / ds, min(rA, rB), max(rA, rB)) : 0.5 * (rA + rB);
  float sCl = s0 + rCl * ds;
  float nCl = n0 + rCl * dn;
  float zCl = o.z + rCl * dz;
  float fp = rCl * px;
  if (abs(sCl - sT) > 12.0 + fp || zCl < ${f(BR.pier)} - fp || zCl > TOP + fp) return;
  vec3 nFace = normalize(vec3(ax * (ds < 0.0 ? 1.0 : -1.0) * 0.75 + nWest.xy * 0.45, 0.0));
  // 4 horizontal Art Deco portal struts above the roadway, stepping slightly slimmer toward the crown
  const vec2 struts[4] = vec2[4](vec2(109.0, 117.5), vec2(147.5, 155.0), vec2(184.5, 191.0), vec2(217.5, 224.0));
  for (int i = 0; i < 4; i++) {
    float zLo = struts[i].x, zHi = struts[i].y;
    float hs = 2.6 - float(i) * 0.25;
    float cs = cover(sT - hs, sT + hs, sCl, fp);
    float cz = cover(zLo, zHi, zCl, fp);
    float c = cs * cz;
    if (c > 0.002) {
      float zf = clamp((zCl - zLo) / (zHi - zLo), 0.0, 1.0);
      // deep recessed soffit shadow on the underside, sunlit top bevel
      float bevel = mix(0.36, 1.04, smoothstep(0.0, 0.38, zf));
      vec3 col = paint(nFace, zCl, 0.90) * bevel;
      acc = mix(acc, vec4(col, 1.0), c);
      dist = rCl * length(vec2(1.0, dz));
    }
  }
  // below-deck bracing (3 tiers of horizontal struts + diagonal X-bracing down to the concrete pier)
  if (zCl > ${f(BR.pier)} - fp && zCl < 66.0 + fp) {
    float cs = cover(sT - 2.2, sT + 2.2, sCl, fp);
    if (cs > 0.002) {
      float cz = cover(15.0, 18.0, zCl, fp) + cover(32.5, 35.5, zCl, fp) + cover(50.0, 53.0, zCl, fp);
      // X-diagonals inside each 17.5 m bay between n = -HALF and +HALF
      float bay = fract((zCl - 15.0) / 17.5);
      float u = nCl / (HALF - 3.0);
      float d1 = abs(u - (2.0 * bay - 1.0)) * (HALF - 3.0);
      float d2 = abs(u + (2.0 * bay - 1.0)) * (HALF - 3.0);
      float cx = cover(-1.1, 1.1, min(d1, d2), max(fp, 0.8)) * cover(15.0, 65.5, zCl, fp);
      float c = cs * clamp(max(cz, cx * 0.85), 0.0, 1.0);
      if (c > 0.002) {
        acc = mix(acc, vec4(paint(nFace, zCl, 0.55) * 0.78, 1.0), c);
        dist = rCl * length(vec2(1.0, dz));
      }
    }
  }
}

// The bridge along a ray from o (the camera, or its mirror image under the
// water), drawn back-to-front with box-filtered coverage. Returns colour (rgb)
// and coverage (a); dist gets the distance to the nearest hit.
vec4 bridge(vec3 o, vec3 d, float px, bool detailed, out float dist) {
  vec2 ax = uBr.zw, ac = vec2(uBr.w, -uBr.z);
  vec2 rel = o.xy - uBr.xy;
  float s0 = dot(rel, ax), n0 = dot(rel, ac);
  float hl = length(d.xy);
  float ds = dot(d.xy, ax) / hl, dn = dot(d.xy, ac) / hl, dz = d.z / hl; // per metre of horizontal travel
  vec4 acc = vec4(0.0);
  dist = 0.0;
  if (dn <= 1e-4) return acc;
  vec3 nWest = vec3(-ac, 0.0);

  // 1. East (far) stiffening truss (skipped in water mirror: wave slopes blur thin horizontal spans away)
  if (detailed) {
    float r = (HALF - n0) / dn;
    float s = s0 + r * ds, z = o.z + r * dz, fp = r * px;
    if (s > S_SOUTH - 40.0 && s < S_NORTH + 40.0) {
      float zb = trussBottom(s);
      float ends = smoothstep(S_SOUTH - 40.0, S_SOUTH + 40.0, s) * smoothstep(S_NORTH + 40.0, S_NORTH - 40.0, s);
      float cT = cover(zb, zb + TRUSS, z, fp) * ends;
      if (cT > 0.002) {
        vec3 col = 0.62 * paint(nWest, zb, 0.2 * exp(-pow((abs(s) - S_TOWER) / 120.0, 2.0)));
        acc = mix(acc, vec4(col, 1.0), cT * 0.75);
        dist = r * length(vec2(1.0, dz));
      }
    }
  }
  // 2. East (far) main cable and suspenders (only in direct view)
  if (detailed) addCablePlane(HALF, o, s0, n0, ds, dn, dz, px, ac, nWest, true, acc, dist);

  // 3. East (far) tower legs, then portal struts spanning across the roadway
  for (int t = 0; t < 2; t++) {
    float sT = t == 0 ? -S_TOWER : S_TOWER;
    addTowerLeg(sT, HALF, o, s0, n0, ds, dn, dz, px, ax, nWest, acc, dist);
    addPortals(sT, o, s0, n0, ds, dn, dz, px, ax, nWest, acc, dist);
  }

  // 4. Top asphalt roadway deck (seen from above looking down from Hawk Hill)
  if (detailed && dz < -1e-4) {
    float rMid = -n0 / dn;
    float sEst = s0 + rMid * ds;
    if (sEst > S_SOUTH - 40.0 && sEst < S_NORTH + 40.0) {
      float zRd = trussBottom(sEst) + TRUSS;
      float rRd = (zRd - o.z) / dz;
      float sRd = s0 + rRd * ds;
      zRd = trussBottom(sRd) + TRUSS;
      rRd = (zRd - o.z) / dz;
      sRd = s0 + rRd * ds;
      float nRd = n0 + rRd * dn;
      float fp = rRd * px;
      float ends = smoothstep(S_SOUTH - 40.0, S_SOUTH + 40.0, sRd) * smoothstep(S_NORTH + 40.0, S_NORTH - 40.0, sRd);
      float cRd = cover(-HALF + 0.6, HALF - 0.6, nRd, max(fp, 0.8)) * ends;
      if (cRd > 0.002 && rRd > 10.0) {
        float wet = clamp(uWeather.y + uWeather.w * 0.4, 0.0, 1.0);
        vec3 roadBase = vec3(0.055, 0.058, 0.064) * mix(1.0, 0.72, wet);
        vec3 roadCol = roadBase * (dayLight(vec3(0.0, 0.0, 1.0)) + uLampRoad * (0.9 + 0.65 * wet)) / PI;
        // wet deck glossy sky & lamp reflection; pale winter frost dust in snow
        roadCol += (uAmbUp * 0.075 + uLampRoad * 0.36) * wet / PI;
        if (uWeather.z > 0.01) {
          vec3 frostCol = vec3(0.22, 0.23, 0.26) * (dayLight(vec3(0.0, 0.0, 1.0)) + uLampRoad * 0.4) / PI;
          roadCol = mix(roadCol, frostCol, clamp(uWeather.z * 0.44, 0.0, 0.48));
        }
        acc = mix(acc, vec4(roadCol, 1.0), cRd);
        dist = rRd * length(vec2(1.0, dz));
      }
    }
  }

  // 5. West (near) stiffening truss, open steel lattice, railing and approach viaduct
  {
    float r = (-HALF - n0) / dn;
    float s = s0 + r * ds, z = o.z + r * dz, fp = r * px;
    if (s > S_SOUTH - 60.0 && s < S_NORTH + 60.0) {
      float zb = trussBottom(s);
      float ends = smoothstep(S_SOUTH - 40.0, S_SOUTH + 40.0, s) * smoothstep(S_NORTH + 40.0, S_NORTH - 40.0, s);
      // weathered concrete anchorage pylons at the ends of the side spans (s = +-983 m)
      if (detailed && abs(abs(s) - S_ANCHOR) < 18.0 + fp) {
        float cP = cover(S_ANCHOR - 15.0, S_ANCHOR + 15.0, abs(s), fp) * cover(-1.0, zb + TRUSS + 5.0, z, fp);
        if (cP > 0.002) {
          float pShade = mix(0.74, 1.02, smoothstep(S_ANCHOR - 14.0, S_ANCHOR + 10.0, abs(s)));
          vec3 pCol = vec3(0.082, 0.079, 0.075) * pShade * dayLight(nWest) / PI;
          acc = mix(acc, vec4(pCol, 1.0), cP);
          dist = r * length(vec2(1.0, dz));
        }
      }
      float fpDeck = detailed ? fp : max(fp, 38.0);
      float cT = cover(zb, zb + TRUSS, z, fpDeck) * ends;
      float cR = detailed ? cover(zb + TRUSS, zb + TRUSS + 1.5, z, fp) * ends : 0.0;
      vec3 truss = 0.84 * paint(nWest, zb, 0.30 * exp(-pow((abs(s) - S_TOWER) / 120.0, 2.0)));
      if (cT > 0.002) {
        // sunlit top chord, darker recessed open diagonal lattice and deep underside shadow
        float topChord = cover(zb + TRUSS - 1.5, zb + TRUSS, z, fp);
        float botChord = cover(zb, zb + 1.3, z, fp);
        float diag = 0.44 + 0.56 * abs(sin(s * 0.42));
        vec3 under = IO * 0.16 * (uAmbUp * 0.12 + uAmbSide * 0.10 + uLampRoad * 0.24) / PI;
        vec3 lattice = mix(under, truss * (0.48 + 0.52 * diag), 0.78);
        vec3 colT = mix(lattice, truss * 1.06, topChord);
        colT = mix(colT, under * 1.15 + truss * 0.32, botChord * (1.0 - topChord));
        acc = mix(acc, vec4(colT, 1.0), cT * (detailed ? 1.0 : 0.22));
        dist = r * length(vec2(1.0, dz));
      }
      if (cR > 0.002) {
        acc = mix(acc, vec4(paint(nWest, zb + TRUSS, 0.0) + uLampRoad * 0.025, 1.0), cR * 0.75);
        dist = r * length(vec2(1.0, dz));
      }
      // south Fort Point steel arch (spanning over the brick fort) and approach viaduct bents
      if (detailed && s < -S_ANCHOR - 8.0 && s > S_SOUTH + 20.0 && z < zb && z > 0.0) {
        float cSub = 0.0;
        if (s > -S_ANCHOR - 108.0) {
          float u = (s + S_ANCHOR + 58.0) / 48.0;
          float archZ = 14.0 + 44.0 * max(0.0, 1.0 - u * u);
          // main steel arch rib + vertical spandrel columns connecting arch up to roadway
          float cArch = cover(archZ - 2.4, archZ + 2.4, z, fp);
          float spandrel = step(archZ, z) * cover(-0.9, 0.9, abs(mod(s + 6.0, 12.0) - 6.0), max(fp, 0.7));
          cSub = max(cArch, spandrel * 0.55);
        } else {
          float db = abs(mod(s + 22.0, 44.0) - 22.0);
          cSub = cover(-1.4, 1.4, db, max(fp, 0.8));
        }
        if (cSub > 0.002) {
          acc = mix(acc, vec4(truss * 0.76, 1.0), cSub * 0.88);
          dist = r * length(vec2(1.0, dz));
        }
      }
    }
  }

  // 6. West (near) main cable and suspenders (direct view only)
  if (detailed) addCablePlane(-HALF, o, s0, n0, ds, dn, dz, px, ac, nWest, true, acc, dist);

  // 7. West (near) tower legs and concrete piers (standing in front of the deck edge)
  for (int t = 0; t < 2; t++) {
    float sT = t == 0 ? -S_TOWER : S_TOWER;
    addTowerLeg(sT, -HALF, o, s0, n0, ds, dn, dz, px, ax, nWest, acc, dist);
    // concrete pier pedestal and (on the south tower) its wide elliptical fender ring
    float r = (-32.0 - n0) / dn;
    float s = s0 + r * ds, z = o.z + r * dz, fp = r * px;
    float cPier = cover(sT - 20.0, sT + 20.0, s, fp) * cover(-1.0, ${f(BR.pier)}, z, fp);
    float cFend = t == 0 ? cover(sT - 42.0, sT + 42.0, s, fp) * cover(-1.0, 8.5, z, fp) : 0.0;
    float c = max(cPier, cFend);
    if (c > 0.002) {
      float wet = 1.0 - smoothstep(0.0, 3.2, z);
      vec3 baseCol = mix(vec3(0.105, 0.102, 0.096), vec3(0.048, 0.048, 0.046), wet);
      vec3 col = baseCol * (dayLight(nWest) + uFlood * floodAt(6.0, 0.8)) / PI;
      acc = mix(acc, vec4(col, 1.0), c);
      dist = r * length(vec2(1.0, dz));
    }
  }
  return acc;
}

// the far land in a panorama, lit
vec4 land(float b, float e, bool mirror, vec3 dir, out float dist) {
  vec2 uv = panoUV(b, e, mirror);
  dist = 1e9;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec4(0.0);
  vec4 t0 = mirror ? texture(uPB0, uv) : texture(uPA0, uv);
  if (t0.a < 0.004) return vec4(0.0);
  vec4 t1 = mirror ? texture(uPB1, uv) : texture(uPA1, uv);
  vec3 alb = t0.rgb * t0.rgb / t0.a / t0.a;
  dist = panoDist(t1.g / t0.a);
  float carpet = t1.r * t1.r / t0.a / t0.a;
  float grassShare = clamp(t1.b / t0.a, 0.0, 1.0);
  float isHeadland = (1.0 - smoothstep(2600.0, 4200.0, dist)) * (1.0 - smoothstep(0.002, 0.02, carpet));
  // seasonal Marin vegetation: coastal winter olive-ochre curing to dry golden straw in summer
  vec3 goldGrass = mix(vec3(0.072, 0.056, 0.028), vec3(0.058, 0.044, 0.018), isHeadland);
  alb = mix(alb, goldGrass, uGold * grassShare * mix(0.68, 0.85, isHeadland));
  alb *= mix(vec3(1.0), vec3(1.06, 0.97, 0.86), uGold * (1.0 - grassShare) * isHeadland);
  // Crisp high-frequency San Francisco & East Bay coastal urban mosaic:
  // sunlit white/cream/pale-grey stucco facades separated by narrow dark street
  // canyons and cypress tree pockets (reads as real dense architecture, never smooth sand)
  float streetLit = 1.0;
  if (!mirror && dist > 3200.0 && dist < 24000.0) {
    vec2 wp = dir.xy * dist;
    if (carpet > 0.05) {
      float urbanW = smoothstep(0.05, 0.16, carpet) * (1.0 - smoothstep(11500.0, 23500.0, dist));
      // SF N-S / E-W residential block grid (~92m x 68m) with narrow dark streets
      vec2 blkF = fract(wp / vec2(92.0, 68.0));
      float road = smoothstep(0.06, 0.14, blkF.x) * smoothstep(0.06, 0.14, 1.0 - blkF.x)
                 * smoothstep(0.08, 0.17, blkF.y) * smoothstep(0.08, 0.17, 1.0 - blkF.y);
      // multi-scale crisp salt-and-pepper architecture: fine 10m Victorian house rows
      // layered over 26m mid-rise blocks (never chunky voxel blocks at the shoreline)
      vec2 fineCell = floor(wp / vec2(10.5, 9.0));
      vec2 midCell = floor(wp / vec2(26.0, 22.0));
      float hf = hash12(fineCell);
      float hm = hash12(midCell + vec2(7.1, 13.7));
      float h1 = mix(hm, hf, 0.65);
      float h2 = hash12(fineCell + vec2(17.3, 41.7));
      // neighborhood park / backyard Monterey cypress pockets (~20% dark green breaks)
      float grove = smoothstep(0.73, 0.87, noise2(wp / 78.0 + 2.7)) * smoothstep(0.40, 0.68, h2);
      // sunlit warm cream/limestone stucco vs muted coastal slate roofs & cypress pockets
      // (soft photographic tonal range so SF reads as a luminous coastal city, never blocky voxels)
      vec3 facade = h1 > 0.60 ? vec3(1.22, 1.20, 1.18)
                  : h1 > 0.28 ? vec3(0.98, 0.97, 0.97)
                  : vec3(0.74, 0.76, 0.79);
      facade *= mix(vec3(1.03, 1.01, 0.97), vec3(0.96, 0.98, 1.03), h2);
      vec3 gapCol = vec3(0.46, 0.49, 0.50);
      vec3 treeCol = vec3(0.24, 0.32, 0.27);
      vec3 mosaic = mix(gapCol, facade, 0.42 + 0.58 * road);
      mosaic = mix(mosaic, treeCol, grove * 0.78);
      float detailFade = 1.0 - smoothstep(8000.0, 17500.0, dist);
      float farSalt = 0.82 + 0.34 * hash12(floor(wp / 42.0));
      vec3 urbanMod = mix(vec3(farSalt), mosaic, detailFade);
      alb *= mix(vec3(1.0), urbanMod, urbanW * 0.68);
      streetLit = mix(1.0, 0.52 + 0.85 * (1.0 - road) + 0.48 * step(0.55, h1) * road, urbanW * 0.68);
    } else if (grassShare < 0.18 && dist < 13000.0) {
      // Presidio, Golden Gate Park & Angel Island Monterey cypress/eucalyptus crowns
      float cpy = 0.42 + 1.05 * noise2(wp / 32.0 + 1.4) * (0.60 + 0.80 * noise2(wp / 14.0 - 3.2));
      float fadeF = 1.0 - smoothstep(7500.0, 13000.0, dist);
      alb *= mix(1.0, cpy, fadeF * 0.78);
    }
  }
  // the ground's slope, from the survey near by and the map far off
  vec3 N = normalize(vec3(-dir.xy * 0.45, 1.0));
  if (!mirror) {
    vec4 t2 = texture(uPA2, uv);
    vec3 n = t2.xyz / max(t2.a, 1e-3);
    N = normalize(vec3(n.xy * 2.0 - 1.0, max(n.z, 0.05)));
  }
  // cavity ambient occlusion and directional clump-cast micro-shadows on Marin headlands
  float canopy = clamp(t1.a / t0.a, 0.0, 1.0);
  float ao = mix(1.0, 0.28 + 0.80 * smoothstep(0.05, 0.84, canopy), isHeadland);
  float sunOcc = 1.0;
  if (!mirror && isHeadland > 0.01 && uSunDir.z > 0.005) {
    float gapShadow = mix(0.28, 1.0, smoothstep(0.08, 0.50, canopy));
    vec3 tB = vec3(cos(b), -sin(b), 0.0);
    vec3 tE = vec3(-sin(b) * sin(e), -cos(b) * sin(e), cos(e));
    vec2 sDir = vec2(dot(uSunDir, tB), dot(uSunDir, tE));
    float sLen = length(sDir);
    float castW = smoothstep(0.06, 0.34, sLen);
    float occ = 0.0;
    if (castW > 0.01) {
      vec2 sAng = sDir / sLen;
      float lowSun = clamp(1.0 / max(uSunDir.z + 0.20, 0.26), 0.85, 3.0);
      float angStep = 0.0032 * lowSun;
      for (int i = 0; i < 2; i++) {
        float stp = angStep * (i == 0 ? 0.6 : 1.35);
        vec2 uvs = panoUV(b + sAng.x * stp, e + sAng.y * stp, false);
        if (uvs.x > 0.0 && uvs.x < 1.0 && uvs.y > 0.0 && uvs.y < 1.0) {
          vec4 a0s = textureLod(uPA0, uvs, 0.0);
          if (a0s.a > 0.5) {
            vec4 a1s = textureLod(uPA1, uvs, 0.0);
            float ds = panoDist(a1s.g / a0s.a);
            if (abs(log(max(ds, 1.0) / max(dist, 1.0))) < 0.24) {
              float hs = clamp(a1s.a / a0s.a, 0.0, 1.0);
              occ = max(occ, clamp((hs - canopy - 0.04) * (1.6 + 0.7 * lowSun), 0.0, 1.0));
            }
          }
        }
      }
      occ *= castW;
    }
    sunOcc = mix(1.0, (1.0 - 0.70 * occ) * gapShadow, isHeadland);
  }
  // the sun on the slope; directional sky fill so shadowed east-facing slopes stay cool
  if (uWeather.y > 0.01) {
    alb *= mix(1.0, 0.85, clamp(uWeather.y, 0.0, 1.0) * (1.0 - 0.35 * smoothstep(0.05, 0.2, carpet)));
  }
  if (uWeather.z > 0.01) {
    // subtle cool pale winter frost on upward-facing Marin ridges, grass & rooftops
    float frostN = 0.65 + 0.35 * fbm2(dir.xy * dist / 160.0 + vec2(3.1, -1.7));
    float frostW = clamp(uWeather.z * 0.58 * smoothstep(0.46, 0.90, N.z) * frostN, 0.0, 0.64);
    vec3 frostAlb = mix(vec3(0.145, 0.155, 0.175), vec3(0.24, 0.26, 0.29), smoothstep(0.02, 0.2, carpet));
    alb = mix(alb, frostAlb, frostW);
  }
  float ndl = max(dot(N, uSunDir), 0.0);
  float westFace = max(0.0, dot(N.xy, vec2(-0.9026, 0.4305)) * 0.5 + 0.5);
  vec3 ambFar = uAmbUp * (0.52 + 0.48 * N.z) + uAmbSide * 0.48 * (1.0 - N.z);
  vec3 ambNear = (uAmbUp * (0.40 + 0.52 * N.z) + uAmbSide * 0.42 * (1.0 - N.z) * westFace) * ao;
  vec3 E = uSunE * ndl * sunOcc + mix(ambFar, ambNear, isHeadland) + uMoonE * max(dot(N, uMoonDir), 0.0) * ao;
  vec3 L = alb * E / PI;
  // the city's small lights, glowing as a lush warm honey-amber bed beneath the blue-hour & night bokeh
  vec3 warm = mix(vec3(1.0, 0.74, 0.44), vec3(1.0, 0.50, 0.18), t1.a / t0.a);
  float blueCarpet = smoothstep(0.15, 0.82, uNight.x) * (1.0 - 0.42 * smoothstep(0.88, 1.0, uNight.x));
  float duskCarpet = 1.0 + 1.85 * blueCarpet;
  L += warm * carpet * streetLit * uCarpet * uNight.x * duskCarpet;
  // Rayleigh + Mie aerial perspective: each receding ridge grows lighter, bluer & softer
  vec3 T = exp(-uExt * dist);
  vec3 hSky = hazeSky(dir);
  L = L * T + hSky * (1.0 - T);
  // delicate coastal marine layer mist hugging the SF waterfront, Presidio foot & East Bay base
  // so distant shoreline and hills merge seamlessly into luminous Pacific atmosphere
  if (!mirror && dist > 2800.0) {
    float zEst = max(0.0, uCam.w + dir.z * dist + (dist * dist) / 14.64e6);
    float wxMist = clamp(uFog.x * 0.38 + uWeather.y * 0.16 + uWeather.z * 0.18 + uWeather.w * 0.14, 0.0, 0.52);
    float mistH = exp(-zEst / mix(78.0, 136.0, smoothstep(5000.0, 22000.0, dist)));
    float mistD = smoothstep(2800.0, 6400.0, dist) * (0.28 + 0.36 * smoothstep(6500.0, 19000.0, dist) + 0.18 * wxMist);
    float mistDrift = 0.78 + 0.28 * fbm2(vec2(b * 6.5 - uT * 0.004 * (0.6 + 0.6 * uWindMeta.x), zEst * 0.012 + 1.9));
    float mistAmt = clamp(mistH * mistD * mistDrift * (1.0 - 0.60 * uNight.x), 0.0, 0.64);
    vec3 mistCol = mix(hSky, skyL(vec3(dir.xy, 0.045)), 0.24);
    L = mix(L, mistCol, mistAmt);
  }
  return vec4(L, t0.a);
}

// ---- a container ship on the deep-water route -------------------------------
const float SHIP_HALF = ${f(SHIP.half)};
const float SHIP_BEAM = ${f(SHIP.beam)};
const float SHIP_HULL = ${f(SHIP.hull)};
float shipTop(float a) {
  if (a > -114.0 && a < -88.0) return ${f(SHIP.house)};
  if (a > -SHIP_HALF + 10.0 && a < SHIP_HALF - 34.0) return ${f(SHIP.stack)} - 4.5 * step(0.68, hash12(vec2(floor(a / 14.0), 3.0)));
  return SHIP_HULL + 3.2 * smoothstep(98.0, SHIP_HALF, a);
}
// sleek dark-hulled container ship with tapered bow, white bridge house & muted weathered containers
vec4 shipHit(vec3 o, vec3 d, float px, out float dist) {
  dist = 1e9;
  if (uShipOn < 0.5) return vec4(0.0);
  vec2 u = uShip.zw, v = vec2(u.y, -u.x);
  vec2 rel = o.xy - uShip.xy;
  vec2 ro = vec2(dot(rel, u), dot(rel, v));
  vec2 rd = vec2(dot(d.xy, u), dot(d.xy, v));
  rd = vec2(abs(rd.x) < 1e-6 ? 1e-6 : rd.x, abs(rd.y) < 1e-6 ? 1e-6 : rd.y);
  vec2 ex = vec2(SHIP_HALF, SHIP_BEAM);
  vec2 ta = (-ex - ro) / rd, tb = (ex - ro) / rd;
  vec2 tmin = min(ta, tb), tmax = max(ta, tb);
  float tn = max(max(tmin.x, tmin.y), 1.0), tf = min(tmax.x, tmax.y);
  if (tf <= tn) return vec4(0.0);
  float best = -1e9, tH = tn, aH = 0.0, zH = 0.0, vH = 0.0;
  for (int k = 0; k < 3; k++) {
    float t = mix(tn, tf, float(k) * 0.5);
    float a = ro.x + rd.x * t, bv = ro.y + rd.y * t, z = o.z + d.z * t;
    // taper the bow cleanly forward of +95 m
    float beamHere = SHIP_BEAM * (1.0 - 0.85 * smoothstep(95.0, SHIP_HALF, a));
    if (abs(bv) > beamHere) continue;
    float m = (shipTop(a) - z) / (t * px);
    if (m > best) { best = m; tH = t; aH = a; zH = z; vH = bv; }
  }
  if (best < -1e8) return vec4(0.0);
  float cov = clamp(best + 0.5, 0.0, 1.0) * clamp(zH / (tH * px) + 0.5, 0.0, 1.0);
  if (cov <= 0.0) return vec4(0.0);
  dist = tH;
  vec3 N = vec3(v * (rd.y > 0.0 ? -1.0 : 1.0), 0.12);
  N = normalize(N);
  vec3 E = uSunE * uSunVis * max(dot(N, uSunDir), 0.0) + uMoonE * max(dot(N, uMoonDir), 0.0) + uAmbSide * 0.55 + uAmbUp * 0.22;
  bool house = aH > -114.0 && aH < -88.0;
  // muted maritime liveries: dark charcoal-navy hull, thin oxide-red boot-top, white house, weathered boxes
  float pick = hash12(vec2(floor(aH / 14.0), floor(zH / 6.5)));
  vec3 box = pick < 0.28 ? vec3(0.18, 0.075, 0.055)
           : pick < 0.52 ? vec3(0.075, 0.115, 0.165)
           : pick < 0.76 ? vec3(0.26, 0.25, 0.23)
           : vec3(0.16, 0.145, 0.11);
  // subtle horizontal tier shadow between container rows
  box *= 0.84 + 0.22 * fract(zH / 3.2);
  vec3 hullCol = zH < 2.8 ? vec3(0.14, 0.038, 0.032) : vec3(0.028, 0.034, 0.046);
  vec3 houseCol = vec3(0.46, 0.47, 0.46) * (0.9 + 0.1 * step(0.0, vH));
  vec3 alb = zH < SHIP_HULL ? hullCol : house ? houseCol : box;
  vec3 L = alb * E / PI;
  if (house && zH > SHIP_HULL) L += uLampRoad * 0.45 * step(0.68, hash12(vec2(floor(aH / 3.0), floor(zH / 2.8))));
  return vec4(L, cov);
}

// ---- tiny crisp daytime sailboats on the bay -------------------------------
vec4 sailHit(vec3 o, vec3 d, float px, out float dist) {
  dist = 1e9;
  if (uSails <= 0 || d.z >= -0.002) return vec4(0.0);
  vec4 best = vec4(0.0);
  for (int i = 0; i < 3; i++) {
    if (i >= uSails) break;
    vec4 sb = uSail[i];
    vec2 toBoat = sb.xy - o.xy;
    float r = dot(toBoat, normalize(d.xy));
    if (r < 250.0 || r > dist) continue;
    vec2 pt = o.xy + normalize(d.xy) * r;
    float lat = length(pt - sb.xy);
    float z = o.z + (r / max(length(d.xy), 1e-4)) * d.z;
    float fp = r * px;
    float mh = sb.w;
    if (lat > mh * 0.55 + fp || z < -fp || z > mh + fp) continue;
    // crisp triangular white sail tapering from boom (z = 2 m) to masthead (z = mh)
    float fracH = clamp((z - 1.8) / max(mh - 1.8, 1.0), 0.0, 1.0);
    float halfW = mh * 0.24 * (1.0 - fracH);
    float cSail = cover(-halfW, halfW, lat, max(fp, 0.5)) * cover(1.8, mh, z, max(fp, 0.5));
    float cHull = cover(-mh * 0.28, mh * 0.28, lat, max(fp, 0.5)) * cover(0.0, 1.9, z, max(fp, 0.5));
    float c = max(cSail, cHull);
    if (c > 0.01) {
      vec3 E = uSunE * uSunVis * 0.65 + uAmbUp * 0.45 + uAmbSide * 0.35;
      vec3 col = mix(vec3(0.08, 0.09, 0.11), vec3(0.58, 0.59, 0.60), cSail / max(c, 1e-4)) * E / PI;
      vec3 T = exp(-uExt * r);
      col = col * T + hazeSky(d) * (1.0 - T);
      best = vec4(col, c);
      dist = r;
    }
  }
  return best;
}

// ---- California marine stratus, coastal cumulus, cirrus & distant sheet lightning ----
vec3 clouds(vec3 C, vec3 d, bool isRefl) {
  if (d.z <= 0.003) return C;
  float cc = uWeather.x;
  float rain = uWeather.y;
  float snow = uWeather.z;
  float storm = uWeather.w;

  // 1. High whisper-thin coastal cirrus (always present on clear & partly-cloudy days)
  float cirrusVis = (1.0 - smoothstep(0.52, 0.88, cc)) * smoothstep(-0.08, 0.03, uSunDir.z) * (1.0 - 0.55 * uFog.x);
  if (cirrusVis > 0.002 && d.z > 0.008) {
    vec2 p = d.xy * (9500.0 / max(d.z, 0.025)) - uWind * (uT * 1.6);
    vec2 q = vec2(p.x * 0.88 + p.y * 0.47, -p.x * 0.47 + p.y * 0.88);
    float n1 = fbm2(q / vec2(26000.0, 5800.0) + vec2(1.7, 3.4));
    float n2 = isRefl ? n1 : fbm2(q / vec2(11000.0, 2900.0) - vec2(4.2, 1.1));
    float wisp = smoothstep(0.54, 0.84, n1 * 0.68 + n2 * 0.32) * smoothstep(0.012, 0.16, d.z) * smoothstep(0.65, 0.18, d.z);
    if (wisp > 0.002) {
      vec3 sunTint = uSunE * max(smoothstep(-0.06, 0.12, uSunDir.z), 0.0) * (0.28 + 0.22 * max(dot(d, uSunDir), 0.0));
      vec3 cloudL = (sunTint + uAmbUp * 0.30 + uAmbSide * 0.12) / PI;
      C = mix(C, cloudL, wisp * 0.29 * cirrusVis);
    }
  }

  // 2. Painterly California marine cumulus / stratocumulus & overcast stratus ceiling
  float deckOn = smoothstep(0.14, 0.34, cc);
  if (deckOn <= 0.002) return C;

  // 3D curved dome projection (~2.2 km cloud base) drifting with live SF wind
  float persp = 2200.0 / (max(d.z, 0.005) + 0.058);
  vec2 drift = uWind * (uT * 2.4);
  vec2 cp = d.xy * persp - drift;
  vec2 wq = cp / 3600.0;
  if (!isRefl) {
    vec2 warp = vec2(fbm2(wq * 0.56 + vec2(1.3, 2.7)), fbm2(wq * 0.56 - vec2(3.1, 1.9))) - 0.5;
    wq += warp * 0.72;
  }
  float nBase = fbm2(wq * 1.18 + vec2(2.4, -1.3));
  float nDet = isRefl ? nBase : fbm2(wq * 2.85 - vec2(4.1, 2.6));
  float field = nBase * 0.66 + nDet * 0.34;

  // coverage mapping: broken sculptural puffs at 0.35..0.65, full rolling stratus deck at 0.85..1.0
  // in pure coastal fog, keep upper sky gentler so sunset glow shines above the marine layer
  float pureFog = smoothstep(0.55, 0.88, uFog.x) * (1.0 - clamp(rain + snow + storm, 0.0, 1.0));
  float effCC = cc * (1.0 - 0.34 * pureFog);
  float ov = smoothstep(0.62, 0.96, effCC);
  float threshLo = mix(0.64, 0.16, clamp((effCC - 0.15) / 0.82, 0.0, 1.0));
  float threshHi = mix(0.86, 0.60, ov);
  float den = smoothstep(threshLo, threshHi, field);
  // keep full ceiling coverage with undulating billow structure in solid overcast / rain / storm / snow
  float cov = mix(den, 0.72 + 0.28 * den, ov) * deckOn;
  float hFade = smoothstep(0.004, mix(0.11, 0.05, ov), d.z);
  cov *= hFade;
  if (cov <= 0.002) return C;

  // directional solar self-shadowing across cloud tops & bellies
  float nSun = isRefl ? nBase : fbm2(wq * 1.18 + vec2(2.4, -1.3) + uSunDir.xy * 0.32);
  float lit = clamp(0.54 + (nBase - nSun) * 3.1 + (nDet - 0.5) * 0.45, 0.0, 1.0);
  float mu = dot(d, uSunDir);
  float dayF = smoothstep(-0.07, 0.06, uSunDir.z);
  float sunsetF = smoothstep(-0.05, 0.03, uSunDir.z) * smoothstep(0.24, 0.05, uSunDir.z);
  float silver = pow(max(mu, 0.0), 5.0) * (1.0 - 0.65 * ov) * (1.0 - smoothstep(0.35, 0.95, den));

  // physical cloud lighting: luminous warm sunlit crowns, cool coastal slate undersides
  vec3 sunC = uSunE * (0.24 + 0.72 * lit + 0.75 * silver) * (1.0 - 0.52 * rain - 0.42 * storm);
  // golden-hour peach/rose underside scatter when the sun is low
  sunC *= mix(vec3(1.0), vec3(1.18, 0.84, 0.68), sunsetF * (0.5 + 0.5 * lit));
  vec3 ambBase = uAmbUp * mix(0.20, 0.50, lit) + uAmbSide * mix(0.08, 0.20, lit);
  vec3 cloudL = (sunC + ambBase + uMoonE * (0.45 + 0.55 * lit)) / PI;

  // cool moody slate cloud bellies under heavy overcast, rain & storm; pale slate-pewter in snow
  float wetDark = clamp(rain * 0.60 + storm * 0.58, 0.0, 0.90);
  float bellyShade = mix(1.0, mix(0.42, 0.98, lit), 0.38 + 0.48 * ov + 0.38 * wetDark);
  vec3 weatherTint = mix(vec3(1.0), vec3(0.76, 0.85, 1.00), wetDark * dayF);
  weatherTint = mix(weatherTint, vec3(0.86, 0.91, 0.98), snow * dayF * 0.75);
  cloudL *= bellyShade * weatherTint * (1.0 - 0.36 * wetDark * dayF - 0.14 * snow * dayF);

  // warm urban SF & East Bay underglow on low clouds after sunset
  float nightF = 1.0 - dayF;
  if (nightF > 0.01) {
    float lowBelt = 0.38 + 0.62 * exp(-d.z / 0.14);
    cloudL += uCityFog * (0.65 + 0.85 * (1.0 - lit)) * lowBelt * (0.65 + 0.65 * ov) * nightF;
  }

  // soft distant sheet-lightning glow pulsing deep inside far East Bay storm clouds
  if (storm > 0.05 && uWindMeta.z > 0.001) {
    float az = atan(d.x, d.y);
    float zone = exp(-pow((az - 2.08) / 0.34, 2.0)) * exp(-pow((d.z - 0.068) / 0.078, 2.0));
    float interior = 0.45 + 0.55 * nDet;
    vec3 flashScale = vec3(0.76, 0.86, 1.0) * (max(dot(uAmbUp, vec3(0.21, 0.72, 0.07)) * 4.2, 0.065));
    cloudL += flashScale * uWindMeta.z * zone * interior * (0.55 + 0.45 * den);
  }

  // keep water cloud reflections richly grounded so partly-cloudy Pacific bay stays deep blue
  if (isRefl) cloudL *= mix(0.62, 0.82, ov);

  // blend gently into horizon haze so cloud deck dissolves seamlessly into the Pacific horizon
  vec3 hSky = hazeSky(d);
  float distFade = exp(-persp * 2.2e-5);
  cloudL = mix(hSky, cloudL, mix(0.45, 1.0, distFade));
  return mix(C, cloudL, clamp(cov * mix(0.82, 0.94, ov) * (isRefl ? 0.72 : 1.0), 0.0, 0.95));
}

vec3 contrails(vec3 C, vec3 d, float pxa) {
  if (d.z <= 0.0) return C;
  for (int i = 0; i < 3; i++) {
    if (i >= uCtrs) break;
    vec3 a = uCtrA[i].xyz, ba = uCtrB[i].xyz - a;
    float h = clamp(dot(d - a, ba) / max(dot(ba, ba), 1e-9), 0.0, 1.0);
    float dist = length(d - normalize(a + ba * h));
    float w = mix(uCtrA[i].w, uCtrB[i].w, h);
    float we = w + 0.7 * pxa;
    float alpha = uCtrC[i].w * sqrt(uCtrB[i].w / max(w, 1e-7)) * (w / we) * exp(-dist * dist / (we * we)) * smoothstep(0.0, 0.04, h);
    C = mix(C, uCtrC[i].rgb, clamp(alpha, 0.0, 1.0));
  }
  return C;
}

vec3 water(vec3 d, float h, float b, float e) {
  float r = h / max(-d.z, 1e-4);
  vec2 wp = d.xy * r;
  // orient waves smoothly between Golden Gate channel ebb and live SF wind direction
  float wLen = length(uWind);
  vec2 wUnit = wLen > 0.4 ? normalize(mix(vec2(0.975, -0.222), uWind / wLen, 0.62)) : vec2(0.975, -0.222);
  vec2 wr = vec2(wp.x * wUnit.x + wp.y * wUnit.y, -wp.x * wUnit.y + wp.y * wUnit.x);
  float wSpd = 0.52 + 0.64 * uWindMeta.x;
  vec2 flowWarp = vec2(fbm2(wr / 1150.0 + 2.1) - 0.5, fbm2(wr / 1150.0 - 3.4) - 0.5) * vec2(260.0, 210.0);
  // sweeping Golden Gate tidal current slicks and wind-ruffled lanes (organic curves, never straight stripes)
  float slickField = fbm2((wr + flowWarp) / vec2(620.0, 220.0) + vec2(uT * 0.005 * wSpd, -uT * 0.0018 * wSpd));
  float calm = smoothstep(0.32, 0.72, slickField) * (1.0 - 0.42 * clamp(uWeather.y + uWeather.w * 0.6, 0.0, 1.0));
  float windChop = 0.62 + 0.62 * uWindMeta.x + 0.26 * uWeather.y + 0.26 * uWeather.w;
  float gust = mix(1.14, 0.62, calm) * windChop;

  // fine foreshortened directional wind micro-ripples (zero blobby foil bumps!)
  float foot = r * r / (h * uCam.z);
  float fade1 = clamp(55.0 / foot - 0.4, 0.0, 1.0);
  float fade2 = clamp(18.0 / foot - 0.4, 0.0, 1.0);
  float fade3 = clamp(6.5 / foot - 0.35, 0.0, 1.0);
  float fade4 = clamp(2.6 / foot - 0.3, 0.0, 1.0);
  vec2 wA = vec2(wr.x * 0.91 + wr.y * 0.41, -wr.x * 0.41 + wr.y * 0.91);
  vec2 wB = vec2(wr.x * 0.95 - wr.y * 0.31, wr.x * 0.31 + wr.y * 0.95);
  vec2 q1 = wr / vec2(52.0, 195.0) + vec2(uT * 0.045, uT * 0.006) * wSpd;
  vec2 q2 = wA / vec2(13.0, 42.0) + vec2(uT * 0.095, -uT * 0.022) * wSpd;
  vec2 q3 = wB / vec2(4.8, 15.0) + vec2(uT * 0.16, uT * 0.035) * wSpd;
  vec2 q4 = wr / vec2(1.9, 6.2) - vec2(uT * 0.24, -uT * 0.05) * wSpd;
  float eps = 0.28;
  vec2 g1 = vec2(noise2(q1 + vec2(eps, 0)) - noise2(q1 - vec2(eps, 0)), noise2(q1 + vec2(0, eps)) - noise2(q1 - vec2(0, eps)));
  vec2 g2 = vec2(noise2(q2 + vec2(eps, 0)) - noise2(q2 - vec2(eps, 0)), noise2(q2 + vec2(0, eps)) - noise2(q2 - vec2(0, eps)));
  vec2 g3 = fade3 > 0.01 ? vec2(noise2(q3 + vec2(eps, 0)) - noise2(q3 - vec2(eps, 0)), noise2(q3 + vec2(0, eps)) - noise2(q3 - vec2(0, eps))) : vec2(0.0);
  vec2 g4 = fade4 > 0.01 ? vec2(noise2(q4 + vec2(eps, 0)) - noise2(q4 - vec2(eps, 0)), noise2(q4 + vec2(0, eps)) - noise2(q4 - vec2(0, eps))) : vec2(0.0);
  vec2 slope = -(g1 * 0.015 * fade1 + g2 * 0.023 * fade2 + g3 * 0.025 * fade3 + g4 * 0.019 * fade4) * gust;

  // grazing self-masking: waves lean subtly toward camera so horizon reflects cleanly
  vec2 fwd = normalize(d.xy);
  slope -= fwd * (0.024 * gust) * smoothstep(0.30, 0.02, -d.z);
  float away = dot(slope, fwd);
  slope += fwd * (min(away, -d.z * 0.65) - away);
  vec3 nrm = normalize(vec3(slope, 1.0));
  vec3 rd = reflect(d, nrm);
  rd.z = max(rd.z, 0.002);
  rd = normalize(rd);

  float cosi = clamp(dot(-d, nrm), 0.0, 1.0);
  // wave-averaged Schlick Fresnel: keeps deep rich Pacific blue-teal in the
  // near/mid channel while brightening smoothly toward the horizon sky
  float F = (0.02 + 0.78 * pow(1.0 - cosi, 4.7)) * mix(0.84, 1.02, calm) * mix(0.86, 1.0, smoothstep(0.02, 0.24, -d.z));
  F = clamp(F * (1.0 + 0.14 * uWeather.y), 0.0, 0.95);

  // mirror of the sky, clouds, land and bridge
  vec3 refl = clouds(skyL(rd), rd, true);
  vec3 rdLand = normalize(reflect(d, normalize(vec3(slope * vec2(0.30, 0.42), 1.0))));
  rdLand.z = max(rdLand.z, 0.002);
  float rb = atan(rdLand.x, rdLand.y), re = asin(rdLand.z);
  float dl;
  float spread = 0.014 * gust;
  vec4 ml0 = land(rb, max(re - spread, 0.001), true, rdLand, dl);
  vec4 ml1 = land(rb, re, true, rdLand, dl);
  vec4 ml2 = land(rb, re + spread, true, rdLand, dl);
  vec4 ml = ml0 * 0.25 + ml1 * 0.5 + ml2 * 0.25;
  refl = mix(refl, ml.rgb, ml.a * 0.72);

  // soft broken bridge tower reflections (diffused across swells so water stays painterly)
  if (rb > 1.50 && rb < 2.55) {
    vec3 rdBr = normalize(reflect(d, normalize(vec3(slope * vec2(0.55, 1.05), 1.0))));
    rdBr.z = max(rdBr.z, 0.002);
    float dbr;
    vec4 mb = bridge(vec3(0.0, 0.0, -h), rdBr, max(4.2 / uCam.z, 0.0062 * gust), false, dbr);
    float rip = 0.68 + 0.32 * noise2(wr / vec2(4.5, 20.0) + vec2(uT * 0.25, 0.0));
    vec3 mbCol = mb.a > 0.001 ? mb.rgb / mb.a : vec3(0.0);
    refl = mix(refl, mbCol, mb.a * rip * mix(0.68, 0.48, clamp(gust - 0.5, 0.0, 1.0)));
  }

  // rich velvety Pacific maritime slate-cerulean water body, opening into
  // luminous painterly coastal teal-cerulean during blue hour (echoing 35mm twilight film)
  float blueHour = smoothstep(0.12, 0.78, uNight.x) * (1.0 - 0.78 * smoothstep(0.90, 1.0, uNight.x));
  vec3 waterAlb = mix(vec3(0.0038, 0.0178, 0.0345), vec3(0.0068, 0.0385, 0.0575), blueHour);
  waterAlb = mix(waterAlb, vec3(0.0024, 0.0108, 0.0195), clamp(uWeather.y * 0.65 + uWeather.w * 0.35, 0.0, 0.80));
  waterAlb = mix(waterAlb, vec3(0.0044, 0.0168, 0.0285), uWeather.z * 0.42);
  vec3 body = waterAlb * mix(0.89, 1.05, calm)
            * (uAmbUp * (0.92 + 0.62 * blueHour) + uSunE * max(uSunDir.z, 0.0) * 0.14 + uAmbSide * (0.18 + 0.32 * blueHour)) / PI;
  // subtle coastal teal reflection harmony on the bay during blue hour
  refl *= mix(vec3(1.0), vec3(0.86, 1.05, 1.08), blueHour * 0.58);

  // shimmering sun & moon glitter path (fine crisp wave sparkles when sun/moon is ahead)
  float m2 = mix(0.018, 0.036, clamp(gust - 0.45, 0.0, 1.0));
  vec3 glit = vec3(0.0);
  for (int k = 0; k < 2; k++) {
    vec3 L = k == 0 ? uSunDir : uMoonDir;
    vec3 E = k == 0 ? uSunE : uMoonE;
    if (L.z <= -0.005) continue;
    vec3 hv = normalize(L - d);
    float c = max(hv.z, 1e-3);
    float t2 = (1.0 - c * c) / (c * c);
    float D = exp(-t2 / m2) / (PI * m2 * c * c * c * c);
    float Fs = 0.02 + 0.98 * pow(1.0 - clamp(dot(L, hv), 0.0, 1.0), 5.0);
    float spark = 0.28 + 1.15 * noise2(wr / vec2(3.6, 8.5) + uT * 0.9) * (0.35 + 0.65 * noise2(wr / vec2(1.8, 4.2) - uT * 0.7));
    glit += E * D * Fs / (4.0 * max(-d.z, 0.02)) * spark;
  }
  vec3 gl3 = glit * 0.36;
  vec3 W = F * refl + (1.0 - F) * body + gl3 / (1.0 + gl3 / 0.72);

  // foam lighting reference (dimmed naturally at night so coastal surf never glows grey)
  vec3 foamCol = 0.58 * (1.0 - 0.78 * uNight.x) * (uAmbUp + uSunE * max(uSunDir.z, 0.0) * 0.85 + uMoonE * max(uMoonDir.z, 0.0)) / PI;

  // subtle scattered Pacific wind whitecaps when winds blow fresh (>18 mph) or in storms
  if (uWindMeta.x > 0.72 && uNight.x < 0.82 && r < 6200.0) {
    float wcAmt = smoothstep(0.72, 1.35, uWindMeta.x) * (1.0 - 0.85 * uNight.x);
    float wcNoise = fbm2(wr / vec2(18.0, 40.0) + vec2(uT * 0.14 * wSpd, -uT * 0.03 * wSpd));
    float wcMask = smoothstep(0.74, 0.90, wcNoise) * smoothstep(200.0, 850.0, r) * (1.0 - smoothstep(2600.0, 6000.0, r));
    W = mix(W, foamCol * 0.74, clamp(wcMask * wcAmt * 0.44, 0.0, 0.42));
  }

  // crisp white breaking surf ONLY hugging near Marin rocky coves, south pier & Fort Point
  if (r < 3600.0 && uNight.x < 0.85) {
    float nearLand = 0.0;
    float daB = 0.0028 * (1800.0 / max(r, 900.0));
    float daE = 0.0020 * (1800.0 / max(r, 900.0));
    vec2 uL = panoUV(b - daB, e, false);
    vec2 uR = panoUV(b + daB, e, false);
    vec2 uU = panoUV(b, e + daE, false);
    if (uL.x > 0.0 && uL.x < 1.0 && uL.y > 0.0 && uL.y < 1.0) {
      vec4 s0 = textureLod(uPA0, uL, 0.0);
      if (s0.a > 0.5 && abs(panoDist(textureLod(uPA1, uL, 0.0).g / s0.a) - r) < 220.0) nearLand = max(nearLand, s0.a);
    }
    if (uR.x > 0.0 && uR.x < 1.0 && uR.y > 0.0 && uR.y < 1.0) {
      vec4 s1 = textureLod(uPA0, uR, 0.0);
      if (s1.a > 0.5 && abs(panoDist(textureLod(uPA1, uR, 0.0).g / s1.a) - r) < 220.0) nearLand = max(nearLand, s1.a);
    }
    if (uU.x > 0.0 && uU.x < 1.0 && uU.y > 0.0 && uU.y < 1.0) {
      vec4 s2 = textureLod(uPA0, uU, 0.0);
      if (s2.a > 0.5 && abs(panoDist(textureLod(uPA1, uU, 0.0).g / s2.a) - r) < 220.0) nearLand = max(nearLand, s2.a);
    }
    // tight subtle surf line at Fort Point & South Pier base
    vec2 fpPos = uBr.xy - uBr.zw * 1030.0;
    vec2 spPos = uBr.xy - uBr.zw * S_TOWER;
    float fpRing = exp(-pow(max(length(wp - fpPos) - 18.0, 0.0) / 10.0, 2.0)) * 0.42;
    float spRing = exp(-pow(max(length(wp - spPos) - 34.0, 0.0) / 10.0, 2.0)) * 0.30;
    float surfMask = max(nearLand * 0.85, max(fpRing, spRing));
    if (surfMask > 0.02) {
      float lace = smoothstep(0.42, 0.84, fbm2(wp / 12.0 - vec2(uT * 0.14, uT * 0.05)));
      W = mix(W, foamCol, clamp(surfMask * lace * 0.62, 0.0, 0.64));
    }
  }

  // delicate crisp V-wakes trailing behind daytime sailboats
  if (uSails > 0) {
    float swFoam = 0.0;
    for (int i = 0; i < 3; i++) {
      if (i >= uSails) break;
      vec4 sb = uSail[i];
      vec2 sh = vec2(cos(sb.z), sin(sb.z));
      vec2 rel = wp - sb.xy;
      float al = dot(rel, sh);
      float ac = abs(dot(rel, vec2(sh.y, -sh.x)));
      float bh = -al;
      if (bh > 2.0 && bh < 210.0) {
        float arm = exp(-pow((ac - 0.28 * bh) / (1.8 + 0.024 * bh), 2.0));
        float ctr = 0.45 * exp(-ac * ac / (3.0 + 0.03 * bh) / (3.0 + 0.03 * bh));
        swFoam = max(swFoam, (arm + ctr) * exp(-bh / 95.0) * smoothstep(2.0, 14.0, bh));
      }
    }
    if (swFoam > 0.01) W = mix(W, foamCol, clamp(swFoam * 0.42, 0.0, 0.48));
  }

  // container ship's frothy bow wave & Kelvin wake
  if (uShipOn > 0.5) {
    vec2 rel = wp - uShip.xy;
    float al = dot(rel, uShip.zw), ac = abs(dot(rel, vec2(uShip.w, -uShip.z)));
    float behind = -al - SHIP_HALF;
    float foam = 0.0;
    if (behind > -2.0 * SHIP_HALF && behind < 1100.0) {
      float bh = max(behind, 0.0), astern = step(0.0, behind);
      float w = 13.0 + 0.13 * bh;
      foam = astern * exp(-ac * ac / (w * w)) * exp(-bh / 240.0) * (0.55 + 0.45 * noise2(wp / 16.0 + uT * 0.05));
      foam += astern * 0.38 * exp(-pow((ac - 0.34 * bh) / (4.5 + 0.038 * bh), 2.0)) * exp(-bh / 360.0) * smoothstep(0.0, 55.0, bh);
      foam += (1.0 - astern) * 0.65 * exp(-pow((ac - SHIP_BEAM - 3.5) / 5.5, 2.0));
    }
    W = mix(W, foamCol, clamp(foam, 0.0, 1.0) * 0.46);
  }

  // seamless aerial haze + low coastal marine mist softening the far bay toward SF
  vec3 Tw = exp(-uExt * min(r, 24000.0) * 0.44);
  vec3 hSky = hazeSky(d);
  W = W * Tw + hSky * (1.0 - Tw);
  float wxMist = clamp(uFog.x * 0.32 + uWeather.y * 0.14 + uWeather.z * 0.16 + uWeather.w * 0.12, 0.0, 0.48);
  float bayMist = smoothstep(3200.0, 9500.0, r) * (0.18 + 0.18 * smoothstep(8500.0, 20000.0, r) + 0.14 * wxMist) * (1.0 - 0.64 * uNight.x);
  W = mix(W, mix(hSky, skyL(vec3(d.xy, 0.045)), 0.24), clamp(bayMist, 0.0, 0.62));
  return W;
}

float hg(float mu, float g) { return (1.0 - g * g) / (4.0 * PI * pow(1.0 + g * g - 2.0 * g * mu, 1.5)); }

// light scattered toward the camera by Karl's luminous billowy marine layer at p
vec3 fogLight(vec3 p, vec3 dn, float localTop) {
  float depth = max(localTop - p.z, 0.0);
  vec2 q = p.xy - uWind * uT;
  float sunTop = fogTop(q + uSunDir.xy * 210.0);
  float ridgeShadow = exp(-max(sunTop - p.z, 0.0) * uFog.w * 1.15);
  float sunVis = exp(-depth * uFog.w * 0.42 / max(uSunDir.z + 0.18, 0.14)) * ridgeShadow;
  float ph = 0.26 / PI + 0.18 * hg(dot(dn, uSunDir), 0.52);
  // high-albedo water droplets multiple-scatter the horizon & dome sky into luminous cream/peach pillows
  float crest = exp(-depth * uFog.w * 0.32);
  vec3 skyBounce = mix(hazeSky(dn) * 0.84, (uAmbUp * 0.56 + uAmbSide * 0.30) / PI, 0.34);
  float dayF = smoothstep(-0.08, 0.04, uSunDir.z);
  vec3 L = skyBounce * mix(0.68, 1.12, crest) * (0.32 + 0.68 * dayF);
  L += (uSunE * uSunVis * max(uSunDir.z + 0.10, 0.0) + uMoonE * 0.8) * ph * sunVis;
  vec2 rel = p.xy - uBr.xy;
  float s = dot(rel, uBr.zw), n = dot(rel, vec2(uBr.w, -uBr.z));
  float dl = length(vec2(n, p.z - 82.0));
  float onDeck = smoothstep(1700.0, 1350.0, abs(s + 160.0));
  L += uLampFog * onDeck / (1.0 + dl * dl / 3600.0);
  float t1 = length(vec3(s - S_TOWER, n, p.z - 110.0)), t2 = length(vec3(s + S_TOWER, n, p.z - 110.0));
  L += uFloodFog * (1.0 / (1.0 + t1 * t1 / 14000.0) + 1.0 / (1.0 + t2 * t2 / 14000.0));
  L += uCityFog * (0.35 + 0.65 * smoothstep(0.0, 6000.0, p.x)) * (0.5 + 0.5 * smoothstep(localTop, 0.0, p.z));
  return L;
}

// softly-defocused organic Marin Headlands coastal sage/coyote brush (isotropic clumps, zero vertical comb streaks)
vec3 brushColor(float b, float e, float bt, vec3 d) {
  float clump = fbm2(vec2(b * 68.0 + 1.3, e * 68.0 - 2.1));
  float leaf = noise2(vec2(b * 165.0 - 3.7, e * 165.0 + 4.2));
  float tex = 0.65 * clump + 0.35 * leaf;
  // muted dark olive-slate, coastal sage coyote brush, and subtle tawny dry tips
  vec3 deepBrush = vec3(0.012, 0.017, 0.015);
  vec3 sageTip = vec3(0.030, 0.035, 0.028);
  vec3 dryOchre = vec3(0.048, 0.039, 0.023);
  vec3 alb = mix(deepBrush, sageTip, smoothstep(0.22, 0.78, tex));
  alb = mix(alb, dryOchre, (0.20 + 0.36 * uGold) * smoothstep(0.44, 0.84, clump));
  // natural sky dome ambient + gentle twilight city skyglow so brush holds soft tonal form
  vec3 E = uAmbUp * (0.48 + 0.25 * tex) + uAmbSide * 0.22
         + uSunE * max(uSunDir.z, 0.0) * (0.18 + 0.26 * tex)
         + uMoonE * max(uMoonDir.z, 0.0) * 0.45;
  E += uSunE * smoothstep(0.032, 0.0, bt - e) * (0.14 + 0.36 * max(0.0, -dot(uSunDir.xy, d.xy)));
  return alb * E / PI;
}

void main() {
  vec2 px = gl_FragCoord.xy;
  vec3 d = rayAt(px);
  float h = uCam.w;
  float b = atan(d.x, d.y), e = asin(d.z);
  float pxa = 1.0 / uCam.z; // a pixel, in radians

  // foreground Hawk Hill brush: early-out when opaque; alpha = 2.4 gives genuine foreground optical defocus
  float bt = brushTop(b);
  float cb = brushCover(b, e);
  if (cb >= 0.999) {
    oColor = vec4(max(brushColor(b, e, bt, d), vec3(0.0)), 2.4);
    return;
  }

  // sample the land first so opaque headlands and hills skip the water pass
  float dL;
  vec4 Lc = land(b, e, false, d, dL);

  // the sea horizon's dip from the camera's height
  float dip = -sqrt(2.0 * h / 7.32e6);
  float wcov = clamp((dip - e) / pxa + 0.5, 0.0, 1.0);
  vec3 C = contrails(clouds(skyL(vec3(d.xy, max(d.z, 0.0))), d, false), d, pxa);
  float dBack = 1e5;
  if (wcov > 0.0) {
    dBack = mix(dBack, h / max(-d.z, 1e-4), wcov);
    if (Lc.a < 0.999) C = mix(C, water(d, h, b, e), wcov);
  }

  // the bridge (sits entirely below camera level and within bearings ~86..146 deg)
  float dB = 1e9;
  vec4 Bc = vec4(0.0);
  if (e < 0.025 && b > 1.50 && b < 2.55) {
    Bc = bridge(vec3(0.0, 0.0, h), d, pxa, true, dB);
    if (Bc.a < 0.001) {
      dB = 1e9;
    } else {
      vec3 Tb = exp(-uExt * dB);
      // bridge() returns premultiplied colour; unpremultiply before atmospheric haze & mix()
      vec3 bRgb = Bc.rgb / Bc.a;
      Bc.rgb = bRgb * Tb + hazeSky(d) * (1.0 - Tb);
    }
  }
  bool landFirst = dL < dB || Bc.a < 0.001;
  float dFar = landFirst ? (Bc.a > 0.001 ? dB : dL) : dL;
  float dNear = landFirst ? (Lc.a > 0.0 ? dL : dB) : dB;
  if (Lc.a <= 0.0 && Bc.a <= 0.001) { dFar = dBack; dNear = dBack; }
  else if (Lc.a <= 0.0) { dFar = dB; dNear = dB; }
  else if (Bc.a <= 0.001) { dFar = dL; dNear = dL; }
  dFar = min(dFar, dBack); dNear = min(dNear, dFar);

  // fog along the ray, in three stretches: before the nearer layer, between, beyond
  vec3 S0 = vec3(0.0), S1 = vec3(0.0), S2 = vec3(0.0);
  float T0 = 1.0, T1 = 1.0, T2 = 1.0;
  if (uFog.w > 0.0) {
    float Dm = min(dBack, 14000.0);
    float zTop = uFog.y * 1.58 + 10.0;
    float Ta = d.z < 0.0 ? max(0.0, (h - zTop) / -d.z) : (h < zTop ? 0.0 : Dm);
    float prev = Ta;
    float jit = hash12(px * 1.37 + 0.5);
    for (int i = 0; i < 16; i++) {
      if (Ta >= Dm || T0 * T1 * T2 < 0.02) break;
      float u = float(i + 1) / 16.0;
      float t1 = mix(Ta, Dm, u);
      float dt = t1 - prev;
      float t = mix(prev, t1, jit);
      prev = t1;
      vec3 p = vec3(0.0, 0.0, h) + d * t;
      float localTop;
      float sig = fogDensity(p, localTop);
      if (sig <= 1e-6) continue;
      vec3 Lf = fogLight(p, d, localTop);
      float a = exp(-sig * dt);
      if (t < dNear) { S0 += T0 * Lf * (1.0 - a); T0 *= a; }
      else if (t < dFar) { S1 += T1 * Lf * (1.0 - a); T1 *= a; }
      else { S2 += T2 * Lf * (1.0 - a); T2 *= a; }
    }
  }
  // passing ship and daytime sailboats, depth-sorted against land and bridge
  float dS = 1e9;
  vec4 Sc = shipHit(vec3(0.0, 0.0, h), d, pxa, dS);
  if (Sc.a > 0.001) {
    vec3 Ts = exp(-uExt * dS);
    Sc.rgb = Sc.rgb * Ts + hazeSky(d) * (1.0 - Ts);
  }
  float dSb = 1e9;
  vec4 Sb = sailHit(vec3(0.0, 0.0, h), d, pxa, dSb);
  if (Sb.a > 0.001 && dSb < dS) { Sc = Sb; dS = dSb; }

  vec4 farL = landFirst ? Bc : Lc, nearL = landFirst ? Lc : Bc;
  float dFL = landFirst ? dB : dL, dNL = landFirst ? dL : dB;
  float kC = blurK(dBack);
  C = C * T2 + S2;
  if (dS > dFL) { C = mix(C, Sc.rgb, Sc.a); kC = mix(kC, blurK(dS), Sc.a); }
  C = mix(C, farL.rgb, farL.a);
  kC = mix(kC, blurK(dFL), farL.a);
  C = C * T1 + S1;
  if (dS <= dFL && dS > dNL) { C = mix(C, Sc.rgb, Sc.a); kC = mix(kC, blurK(dS), Sc.a); }
  C = mix(C, nearL.rgb, nearL.a);
  kC = mix(kC, blurK(dNL), nearL.a);
  if (dS <= dNL) { C = mix(C, Sc.rgb, Sc.a); kC = mix(kC, blurK(dS), Sc.a); }
  C = C * T0 + S0;

  if (cb > 0.0) { C = mix(C, brushColor(b, e, bt, d), cb); kC = mix(kC, 2.4, cb); }
  oColor = vec4(max(C, vec3(0.0)), kC);
}`;

// ---- the lens ---------------------------------------------------------------
export const BLUR_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uScene; // colour, and in alpha how out of focus it is (blurK)
uniform vec2 uRes;     // this target
uniform vec2 uSrc;     // the sharp picture's size
uniform float uR;      // blur circle radius at infinity, px of this target
uniform float uKMin;   // the least blur anything gets, as a share of uR
uniform float uCat;    // how hard the barrel clips the aperture at the corners
uniform vec4 uEye;     // human eye foveal gaze: (uv.x, uv.y, strength 0..1, 0)
out vec4 oColor;
// Interleaved Gradient Noise: blue-noise-like rotation removes low-frequency speckle at large bokeh radii
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 c = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * length(uRes));
  // cat's eye: the lens barrel's shadow, a second disc slid toward the centre
  vec2 off = -c * uCat;
  float rot = ign(gl_FragCoord.xy) * 6.2831853;
  vec4 c0 = textureLod(uScene, uv, 0.0);
  // human eye accommodation on hover: organic foveal clarity where looking, gently softer periphery
  float eyeScale = 1.0;
  if (uEye.z > 0.001) {
    float aspect = uRes.x / max(uRes.y, 1.0);
    float d = length((uv - uEye.xy) * vec2(aspect * 0.78, 1.0));
    float focus = 1.0 - smoothstep(0.05, 0.38, d);
    focus = focus * focus * (3.0 - 2.0 * focus);
    eyeScale = mix(1.0, 0.16, uEye.z * focus) * mix(1.0, 1.16, uEye.z * (1.0 - focus));
  }
  // silky-smooth 36-tap optical Vogel disc gather with soft mip overlap (zero ring stepping)
  float R = uR * max(c0.a, uKMin) * eyeScale;
  float rS = R * uSrc.x / uRes.x;
  const int N = 36;
  float lod = max(0.0, 0.5 * log2(max(3.14159 * rS * rS / float(N), 1e-4)) + 0.35);
  float centerW = mix(0.45, 0.04, smoothstep(0.6, 2.8, R));
  vec3 sum = c0.rgb * centerW;
  float wsum = centerW;
  float spread = max(1.6, 0.30 * R);
  for (int i = 0; i < N; i++) {
    float rr = sqrt((float(i) + 0.5) / float(N));
    float th = float(i) * 2.3999632 + rot;
    vec2 o = vec2(cos(th), sin(th)) * rr;
    float w = 1.0 - smoothstep(0.86, 1.02, length(o - off));
    vec4 t = textureLod(uScene, uv + o * R / uRes, lod);
    // soft optical depth reach prevents harsh halo rings while letting foreground defocus bloom over background
    float reach = uR * max(t.a, uKMin) * eyeScale;
    w *= smoothstep(rr * R - spread, rr * R + spread * 0.55, reach);
    sum += t.rgb * w;
    wsum += w;
  }
  oColor = vec4(sum / wsum, 1.0);
}`;

// ---- birds ----------------------------------------------------------------------
export const BIRD_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform vec4 uBird[70];   // 14 birds x 5: joints (in widths of the frame), half-thicknesses, albedo, extent, blur
uniform int uBirds;
uniform vec3 uBirdE;      // the light on a bird, as exposed radiance per unit of albedo
out vec4 oColor;
// a tapered stroke from a to b (half-widths ra to rb) seen through a blur of radius bl:
// a ramp across its edge, and fainter where it is thinner than the blur
float stroke(vec2 p, vec2 a, vec2 b, float ra, float rb, float bl) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-12), 0.0, 1.0);
  float r = mix(ra, rb, h);
  float w = max(r, bl);
  return clamp((w - length(pa - ba * h)) / (2.0 * bl) + 0.5, 0.0, 1.0) * (r / w);
}
void main() {
  vec2 p = gl_FragCoord.xy / uRes.x;
  float px = 1.0 / uRes.x;
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 14; i++) {
    if (i >= uBirds) break;
    vec4 A = uBird[i * 5], B = uBird[i * 5 + 1], Q = uBird[i * 5 + 2], D = uBird[i * 5 + 3], K = uBird[i * 5 + 4];
    float bl = max(K.z, 0.6 * px);
    if (length(p - A.xy) > K.y + 2.0 * bl) continue;
    float c = stroke(p, A.zw, B.xy, D.z, D.z * 0.55, bl);    // head to tail
    c = max(c, stroke(p, A.xy, B.zw, D.w, D.w * 0.8, bl));    // one arm
    c = max(c, stroke(p, B.zw, Q.xy, D.w * 0.8, D.w * 0.3, bl)); // its hand
    c = max(c, stroke(p, A.xy, Q.zw, D.w, D.w * 0.8, bl));    // the other
    c = max(c, stroke(p, Q.zw, D.xy, D.w * 0.8, D.w * 0.3, bl));
    // far to near, each over the last (premultiplied)
    acc = acc * (1.0 - c) + vec4(K.x * uBirdE, 1.0) * c;
  }
  if (acc.a < 0.002) discard;
  oColor = acc;
}`;

// ---- every light as a disc ----------------------------------------------------
export const BOKEH_VERT = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${PANO_DECL}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aA;  // position (or direction) and kind
layout(location = 2) in vec4 aB;  // colour x candela (or relative irradiance), and a parameter
layout(location = 3) in vec4 aC;  // more parameters
uniform float uReflect;
uniform float uK;
uniform vec4 uNight;    // city lights, obstruction lights, roadway lamps, car lights
uniform float uClock;   // seconds on the real clock (the beacons flash in step with it)
uniform float uTraffic;
uniform vec3 uExt;
uniform float uCoc;      // scene optical blur at infinity, angular diameter (rad)
uniform float uBokehCoc; // point-light bokeh circle at infinity, angular diameter (rad)
uniform float uSoft;     // pinpoint scale for stars & meteors
uniform float uCat;
uniform vec4 uShipBox;  // what a passing ship hides: bearings (rad), top elevation (rad), distance (m)
uniform vec3 uSunDir;
uniform float uGlint;   // how much the low sun's golden windows show (0..1)
uniform vec3 uSunCol;   // the sun's light where it falls on them (relative irradiance)
uniform vec3 uWB;       // the camera's white balance, so a clipped glint stays clipped through it
uniform vec4 uWeather;  // cloudCover, rain, snow, storm
uniform vec4 uEye;      // human eye foveal gaze: (uv.x, uv.y, strength 0..1, 0)
out vec2 vQ;
flat out float vBrush;  // whether the brush can reach this quad at all
flat out float vKind;
out vec3 vCol;
out vec4 vShape;   // cat's-eye offset (in radii), column length (in radii), seed
out float vHalo;
out float vR;
flat out vec4 vMoon; // the Moon: its bright limb's direction on screen, the cosine of its phase angle, its radius (in disc radii)

float roadway(float s) {
  float a = abs(s);
  float tb = a <= ${f(BR.tower)} ? 66.0 + 2.5 * (1.0 - (s / ${f(BR.tower)}) * (s / ${f(BR.tower)}))
    : (a <= ${f(BR.anchor)} ? 66.0 - 4.0 * ((a - ${f(BR.tower)}) / ${f(BR.anchor - BR.tower)}) : 62.0 - (a - ${f(BR.anchor)}) * 0.012);
  return tb + ${f(BR.truss)};
}

void main() {
  float kind = aA.w;
  vec3 P = aA.xyz;
  vec3 I = aB.rgb;
  float on = 1.0;
  float extraR = 0.0;
  bool sky = kind == 3.0 || kind == 8.0;
  float h = uCam.w;
  if (kind == 4.0) {
    // a car: aA = (s0, lane, speed), aC = (direction, seed); white lights ahead, red behind
    float L = ${f(BR.north - BR.south)};
    float s = mod(aA.x - ${f(BR.south)} + aC.x * aA.z * uT, L) + ${f(BR.south)};
    vec2 xy = uBr.xy + uBr.zw * s + vec2(uBr.w, -uBr.z) * aA.y;
    P = vec3(xy, roadway(s) + 0.8);
    vec2 heading = uBr.zw * aC.x;
    float c = dot(heading, normalize(-xy));
    I = vec3(1.0, 0.94, 0.84) * (900.0 * pow(max(c, 0.0), 3.0) + 45.0) + vec3(1.0, 0.04, 0.02) * (22.0 * max(-c, 0.0) + 9.0);
    on = step(aC.y, uTraffic) * smoothstep(${f(BR.south)}, ${f(BR.south + 160)}, s) * smoothstep(${f(BR.north)}, ${f(BR.north - 140)}, s) * uNight.w;
  } else if (kind == 0.0) {
    on = smoothstep(aB.w, aB.w + 0.1, uNight.x);
  } else if (kind == 1.0) {
    on = smoothstep(aB.w, aB.w + 0.1, uNight.z);
  } else if (kind == 2.0) {
    // red beacon, 30 flashes a minute, incandescent: a soft rise and fall
    float ph = fract(uClock / 2.0 + aB.w);
    on = smoothstep(0.0, 0.07, ph) * (1.0 - smoothstep(0.28, 0.42, ph)) * uNight.y;
  } else if (kind == 5.0) {
    on = uNight.y;
  } else if (kind == 6.0) {
    // a lighthouse: one short flash every aC.x seconds
    float ph = fract(uClock / aC.x + aB.w);
    on = smoothstep(0.0, 0.02, ph) * (1.0 - smoothstep(0.05, 0.1, ph)) * uNight.y;
  } else if (kind == 7.0) {
    // The Bay Lights: LEDs on the cables, running in slow patterns
    on = uNight.x * (0.25 + 0.75 * pow(0.5 + 0.5 * sin(uClock * 0.9 + aB.w * 40.0 + sin(uClock * 0.23 + aB.w * 9.0) * 3.0), 2.0));
  } else if (kind == 10.0) {
    // a golden window: west-facing glass throwing warm low sun back across the bay
    float ph = fract(uClock / aC.x + aB.w);
    on = uGlint * smoothstep(0.0, 0.02, ph) * (1.0 - smoothstep(0.045, 0.08, ph));
    I = aB.rgb * uSunCol * vec3(1.0, 0.82, 0.48) * 1900.0;
  } else if (kind == 3.0) {
    extraR = aC.x;
    // cloud cover hides stars & planets and softly veils the sun/moon disc
    if (extraR == 0.0) {
      on *= (1.0 - smoothstep(0.28, 0.84, uWeather.x)) * (1.0 - 0.75 * uFog.x);
    } else {
      on *= mix(1.0, 0.06, smoothstep(0.55, 0.94, uWeather.x));
    }
  }
  vec3 eye = vec3(0.0, 0.0, h);
  vec3 rel = sky ? P : P - eye;
  if (uReflect > 0.5) {
    if (sky && aC.y < 0.5) on = 0.0; // only the sun and the moon leave a path on the water
    rel.z = sky ? -P.z : -P.z - h; // the mirror image under the surface
  }
  float d = sky ? 1e9 : length(rel);
  vec3 dir = normalize(rel);
  vec3 scr = project(dir);
  if (scr.z <= 0.05) on = 0.0;
  float bb = atan(dir.x, dir.y), ee = asin(clamp(dir.z, -1.0, 1.0));
  // hidden behind the land? the panorama knows the nearest thing in that direction
  if (uReflect < 0.5) {
    vec2 uv = panoUV(bb, ee, false);
    if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
      vec4 t0 = textureLod(uPA0, uv, 0.0), t1 = textureLod(uPA1, uv, 0.0);
      if (t0.a > 0.5 && panoDist(t1.g / t0.a) < d * 0.94) on = 0.0;
      if (sky && extraR > 0.0) {
        // the sun or the moon behind a ridge: how much of its disc is clear
        float clear = 0.0;
        for (int k = -2; k <= 2; k++) {
          vec2 u2 = panoUV(bb, ee + float(k) * extraR * 0.45, false);
          clear += 1.0 - textureLod(uPA0, u2, 0.0).a;
        }
        on *= clear / 5.0;
      }
    }
    if (brushCover(bb, ee) > 0.999) on = 0.0;
    if (!sky && kind != 9.0 && uShipBox.w > 0.0 && d > uShipBox.w && bb > uShipBox.x && bb < uShipBox.y && ee < uShipBox.z) on = 0.0;
  }
  // dreamy 35mm optical bokeh hierarchy:
  // - distant SF & East Bay lights bloom into lush overlapping circular film bokeh discs
  // - bridge roadway lamps open gracefully into glowing ivory/warm bokeh pearls along the span
  // - stars & meteors stay delicate pinpoints with soft atmospheric glow
  float kd = sky ? 1.0 : clamp(blurK(d), 0.14, 1.0);
  float dusk = uNight.x;
  float Rr;
  if (uReflect > 0.5) {
    if (sky) {
      extraR = 0.0;
      // soft defocused sparkling water facets in sunrise/moonlight glitter paths
      Rr = min(0.24 * uCoc, 0.0044);
    } else if (kind == 0.0 || kind == 7.0) {
      // softly diffused horizontal shoreline shimmer hugging far SF waterfront
      Rr = 0.72 * uBokehCoc * max(kd, 0.35);
    } else {
      // creamy merged warm wave-shimmer ribbon under bridge lamps
      Rr = 0.84 * uBokehCoc * max(kd, 0.55);
    }
  } else if ((kind == 3.0 && extraR == 0.0) || kind == 8.0) {
    Rr = 0.12 * uCoc * uSoft;
  } else if (kind == 3.0) {
    // Sun & Moon: real disc radius + dreamy optical softness
    Rr = 0.34 * uCoc + extraR;
  } else if (kind == 1.0) {
    // bridge roadway lamps: lush overlapping creamy bokeh pearls along the deck at dusk/night
    float lampVar = 0.82 + 0.34 * fract(aA.x * 0.053 + aA.y * 0.091);
    Rr = mix(0.24, 0.44, dusk) * uBokehCoc * mix(0.64, 0.94, clamp(kd + 0.34, 0.0, 1.0)) * lampVar;
  } else if (kind == 2.0 || kind == 4.0 || kind == 5.0 || kind == 9.0) {
    // cable outline lights, tower beacons, traffic & aircraft: softly defocused pearls matching the scene blur
    Rr = mix(0.22, 0.30, dusk) * uBokehCoc * clamp(kd + 0.36, 0.42, 0.70);
  } else if (kind == 10.0) {
    // low-sun window glints: delicate brief golden sparkles across hillside glass
    Rr = 0.34 * uBokehCoc * max(kd, 0.35);
  } else {
    // distant SF & East Bay city lights: lush overlapping creamy film bokeh discs
    float sizeVar = 0.74 + 0.46 * fract(aA.x * 0.037 + aA.y * 0.071);
    Rr = 0.56 * uBokehCoc * max(kd, 0.36) * sizeVar;
  }
  // human eye accommodation pulls hovered bridge & skyline bokeh closer to crisp focus
  float bokehEyeScale = 1.0;
  if (uEye.z > 0.001 && kind != 8.0 && !(kind == 3.0 && extraR == 0.0)) {
    vec2 bUv = scr.xy / uRes;
    float bAspect = uRes.x / max(uRes.y, 1.0);
    float bD = length((bUv - uEye.xy) * vec2(bAspect * 0.78, 1.0));
    float bFocus = 1.0 - smoothstep(0.05, 0.38, bD);
    bFocus = bFocus * bFocus * (3.0 - 2.0 * bFocus);
    bokehEyeScale = mix(1.0, 0.42, uEye.z * bFocus) * mix(1.0, 1.08, uEye.z * (1.0 - bFocus));
    Rr *= bokehEyeScale;
  }
  float R = max(Rr * uCam.z, 0.90);
  // irradiance here (relative to the Sun's), through the air and the fog
  vec3 E = sky ? I : I / (d * d) / 128000.0 * exp(-uExt * min(d, 40000.0));
  if (kind == 1.0 && uReflect < 0.5) {
    // preserve translucent dreamy luminosity as roadway pearls bloom into large circular bokeh
    E *= 1.0 + 3.4 * dusk;
  }
  if (kind == 3.0 && extraR == 0.0 && uReflect < 0.5) {
    // long-exposure night sensitivity lifts mag 1..4 stars cleanly above sky grain
    float lum = max(E.r, max(E.g, E.b));
    E *= lum > 1e-18 ? 2.8 * pow(max(1e-11 / lum, 1.0), 0.34) : 0.0;
  }
  float tau = 0.0;
  if (!sky && uFog.w > 0.0) {
    vec3 dl = normalize(P - eye);
    float L = min(length(P - eye), 16000.0);
    float zTop = uFog.y * 1.6 + 12.0;
    float Ta = dl.z < 0.0 ? clamp((h - zTop) / -dl.z, 0.0, L) : (h < zTop ? 0.0 : L);
    for (int i = 0; i < 6; i++) {
      float t = mix(Ta, L, (float(i) + 0.5) / 6.0);
      tau += fogDensity(eye + dl * t) * (L - Ta) / 6.0;
    }
    if (uReflect > 0.5) tau *= 1.6;
  }
  float Tf = exp(-tau);
  float halo = 1.0 - Tf;
  // spread over the disc: radiance = irradiance / the disc's solid angle
  vec3 Lpx = E * uK * uCam.z * uCam.z / (PI * R * R) * on;
  if (bokehEyeScale < 1.0) Lpx *= pow(bokehEyeScale, 0.76);
  if (kind == 3.0 && extraR == 0.0 && uReflect < 0.5) {
    float am = 1.0 / max(dir.z + 0.15 * pow(max(degrees(asin(clamp(dir.z, -1.0, 1.0))) + 3.885, 0.1), -1.253), 0.02);
    float sc = min(0.6, 0.07 * pow(am, 0.85));
    float sd = fract(dot(aA.xyz, vec3(91.7, 47.3, 13.1))) * 97.0;
    float split = smoothstep(3.0, 9.0, am);
    vec3 tw = vec3(noise2(vec2(uT * 9.0, sd)), noise2(vec2(uT * 9.0 + 3.3 * split, sd + 5.0)), noise2(vec2(uT * 9.0 + 6.1 * split, sd + 9.0)));
    Lpx *= max(vec3(0.0), 1.0 + sc * (tw * 2.0 - 1.0) * 1.7);
  }
  float stretch = 1.0;
  if (uReflect > 0.5) {
    float graze = clamp(-ee, 0.003, 1.0);
    float F = 0.02 + 0.98 * pow(1.0 - sin(graze), 5.0);
    float halfLen = sky ? 0.24 * uCam.z : (kind == 0.0 || kind == 7.0 ? 0.0085 * uCam.z : 0.032 * uCam.z);
    stretch = max(1.0, halfLen / R);
    Lpx *= F * (sky ? 0.46 : (kind == 0.0 ? 0.32 : 0.62)) / stretch;
    if (sky) {
      vec3 wb = Lpx * uWB;
      Lpx *= min(1.0, 2.8 / max(max(wb.r, max(wb.g, wb.b)), 1e-6));
    } else {
      scr.y -= 0.18 * halfLen;
    }
  }
  float m = max(Lpx.r, max(Lpx.g, Lpx.b));
  vKind = kind;
  if (kind == 8.0) {
    // a meteor: a quad over its streak, coordinates in radii from the tail
    vec3 s2 = project(normalize(aC.xyz));
    vec2 ax = s2.xy - scr.xy;
    float len = length(ax);
    vec2 u = len > 1e-3 ? ax / len : vec2(1.0, 0.0);
    vec2 nn = vec2(-u.y, u.x);
    vCol = min(Lpx, vec3(60000.0));
    vR = R;
    vHalo = 0.0;
    vShape = vec4(0.0, 0.0, len / R, 0.0);
    vMoon = vec4(0.0);
    vBrush = 1.0;
    vQ = vec2(mix(-1.15, len / R + 1.15, aCorner.x * 0.5 + 0.5), aCorner.y * 1.15);
    vec2 o = scr.xy + u * vQ.x * R + nn * vQ.y * R;
    bool off = on <= 0.0 || m < 1e-4 || scr.z <= 0.05 || s2.z <= 0.05;
    gl_Position = off ? vec4(2.0, 2.0, 2.0, 1.0) : vec4(o / uRes * 2.0 - 1.0, 0.0, 1.0);
    return;
  }
  vCol = min(Lpx * Tf, vec3(60000.0));
  vHalo = halo;
  vR = R;
  vMoon = vec4(0.0);
  if (kind == 3.0 && aC.w > 0.5 && uReflect < 0.5) {
    // toward the Sun along the sky, as it falls on the screen: where the lit limb is
    vec3 t = uSunDir - dir * dot(uSunDir, dir);
    vec2 limb = length(t) > 1e-5 ? project(normalize(dir + 0.01 * normalize(t))).xy - scr.xy : vec2(1.0, 0.0);
    vMoon = vec4(length(limb) > 1e-6 ? normalize(limb) : vec2(1.0, 0.0), aC.z, clamp(extraR * uCam.z / R, 0.0, 0.95));
  }
  // cat's eye: off axis, the barrel clips the aperture from the outside
  vec2 c = (scr.xy - 0.5 * uRes) / (0.5 * length(uRes));
  vShape = vec4(-c * uCat, stretch, fract(aA.x * 0.013 + aA.y * 0.029 + aB.w));
  // room for the fog's near glow round the light (and extra horizontal room for silky water reflections)
  float grow = uReflect > 0.5 && kind != 3.0 ? 1.55 : (1.12 + 2.2 * halo);
  // (the sparse outer glints of the Sun's or Moon's path reach past its column)
  vec2 gq = uReflect > 0.5 && kind == 3.0 ? vec2(grow + max(1.0, 0.09 * (stretch - 1.0)), grow * stretch + 0.6) : vec2(grow, grow * stretch);
  vQ = aCorner * gq;
  // the brush, if it can reach the quad at all (its skyline wanders a degree
  // or so either side of brushTop over the quad's width)
  vBrush = ee - gq.y * R / uCam.z > brushTop(bb) + radians(3.2) ? 0.0 : 1.0;
  vec2 o = scr.xy + aCorner * R * gq;
  bool off = on <= 0.0 || m * (Tf + halo) < 1e-4;
  gl_Position = off ? vec4(2.0, 2.0, 2.0, 1.0) : vec4(o / uRes * 2.0 - 1.0, 0.0, 1.0);
}`;

export const BOKEH_FRAG = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
${PANO_DECL}
uniform float uReflect;
in vec2 vQ;
in vec3 vCol;
in vec4 vShape;
in float vHalo;
in float vR;
flat in float vKind;
flat in vec4 vMoon;
flat in float vBrush;
out vec4 oColor;

void main() {
  vec2 q = vQ;
  float e = 1.3 / vR; // a pixel, in radii
  vec3 col;
  float b = 0.0, el = 0.0;
  if (vBrush > 0.5 || uReflect > 0.5) {
    vec3 d = rayAt(gl_FragCoord.xy);
    b = atan(d.x, d.y);
    el = asin(d.z);
  }
  if (vKind == 8.0) {
    // a meteor's streak through the aperture: a stadium, its light weighted
    // toward the head; each point of the streak adds a disc
    float Lr = max(vShape.z, 0.01);
    float hc = sqrt(max(0.0, 1.0 - q.y * q.y));
    float a0 = max(0.0, q.x - hc), a1 = min(Lr, q.x + hc);
    float fr = a1 > a0 ? (a1 * a1 - a0 * a0) / (Lr * Lr) : 0.0;
    col = vCol * fr * (1.0 - smoothstep(1.0 - e, 1.0 + e, abs(q.y)));
    if (vBrush > 0.5) col *= 1.0 - brushCover(b, el);
    oColor = vec4(col, 1.0);
    return;
  }
  if (uReflect > 0.5) {
    float Lh = max(vShape.z - 1.0, 1.0);
    bool sk = vKind == 3.0;
    float sd = vShape.w * 53.0;
    vec2 uv = panoUV(b, el, false);
    float land = (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) ? texture(uPA0, uv).a : 0.0;
    float openWater = (1.0 - land) * step(el, -0.004);
    if (sk) {
      // Sun / Moon soft defocused sparkling bokeh facets on wave crests
      float acc = 0.0;
      float se = max(e, 0.22);
      for (int k = 0; k < 22; k++) {
        float fk = float(k);
        float ph = uT * (1.4 + 1.8 * hash12(vec2(fk, sd))) + hash12(vec2(sd, fk + 0.5));
        float gen = floor(ph), life = fract(ph);
        float h1 = hash12(vec2(gen + fk * 17.0, sd + 3.1)), h2 = hash12(vec2(sd - fk * 7.0, gen + 9.7));
        float h3 = hash12(vec2(gen * 1.7 + sd, fk * 3.3 + 1.9));
        float h4 = hash12(vec2(fk * 5.1 + gen, sd * 0.7 + 4.3)), h5 = hash12(vec2(sd + gen * 2.3, fk + 8.8));
        float ys = h1 + h4 - 1.0;
        vec2 at = q - vec2((h2 + h5 - 1.0) * max(1.2, 0.08 * Lh), ys * abs(ys) * 0.85 * Lh);
        float r = length(vec2(at.x * 0.78, at.y * 1.12));
        float amp = sin(3.14159 * life);
        float a = amp * amp * 1.35 * exp2(-5.0 * h3);
        acc += (1.0 - smoothstep(1.0 - se, 1.0 + se, r)) * a;
      }
      col = vCol * acc * openWater;
    } else {
      // silky painterly horizontally-rippled warm liquid shimmer, windowed strictly to 0 before quad edges
      float halfY = 1.55 * vShape.z;
      float edgeX = 1.0 - smoothstep(0.55, 1.48, abs(q.x));
      float edgeY = 1.0 - smoothstep(0.45 * halfY, 0.96 * halfY, abs(q.y));
      float horiz = exp(-q.x * q.x * 1.45) * edgeX;
      float vert = exp(-q.y * q.y * 2.8 / (halfY * halfY)) * edgeY;
      float wave1 = noise2(vec2(q.y * 0.95 + sd, uT * 0.65 + sd * 0.31));
      float wave2 = noise2(vec2(q.y * 2.40 - uT * 0.90, q.x * 0.28 + sd * 1.7));
      float stria = smoothstep(0.18, 0.84, wave1) * (0.45 + 0.55 * smoothstep(0.14, 0.84, wave2));
      float gleam = pow(smoothstep(0.50, 0.92, wave1 * wave2 * 1.38), 2.0) * 0.68;
      vec3 warmTint = mix(vec3(1.0), vec3(1.0, 0.84, 0.62), 0.42);
      col = vCol * warmTint * horiz * vert * (0.58 * stria + gleam) * openWater;
    }
  } else {
    float r1 = length(q);
    float r2 = length(q - vShape.xy);
    // soft vintage 35mm bokeh edge: dreamy creamy discs that melt gently into the atmosphere
    float hot = smoothstep(3.0, 40.0, max(vCol.r, max(vCol.g, vCol.b)));
    float se = max(e, mix(0.115, 0.21, hot));
    // delicate lateral chromatic fringe: red disc slightly broader than blue
    vec3 rr = r1 / (1.0 + vec3(0.022, 0.0, -0.022) * (1.0 - hot));
    vec3 disc = (vec3(1.0) - smoothstep(vec3(1.0 - se), vec3(1.0 + se), rr)) * (1.0 - smoothstep(1.0 - se, 1.0 + se, r2));
    // creamy translucent vintage-lens bokeh profile (gentle soft luminous rim, never stamped circles)
    disc *= 0.82 + 0.26 * smoothstep(0.46, 0.92, r1) + 0.018 * sin(r1 * 21.0 + vShape.w * 6.0);
    if (vMoon.w > 0.0) {
      // the Moon is not a point: its image is its lit face seen through the
      // aperture (the face convolved with the disc), so the side toward the
      // Sun is brighter and a thin crescent shows as a lopsided disc.
      // Integrated over the face: each point of it counts where the aperture
      // round this pixel takes it in.
      float rm = vMoon.w, rc = 1.0 - rm;
      vec2 ax = vMoon.xy, ay = vec2(-ax.y, ax.x);
      float acc = 0.0;
      for (int k = 0; k < 48; k++) {
        float ra = sqrt((float(k) + 0.5) / 48.0);
        float th = float(k) * 2.39996;
        vec2 u = vec2(cos(th), sin(th)) * ra; // a point of the face, in Moon radii from its centre
        float x = dot(u, ax), y = dot(u, ay);
        float term = -vMoon.z * sqrt(max(0.0, 1.0 - y * y)); // the terminator, an ellipse
        float lit = smoothstep(term - 0.05, term + 0.05, x);
        lit += 2e-4 * (1.0 - lit); // earthshine on the night side
        acc += lit * (1.0 - smoothstep(rc - se, rc + se, length(q - u * rm)));
      }
      float illum = max(0.5 + 0.5 * vMoon.z, 0.01);
      disc = vec3(acc / 48.0 / (illum * rc * rc)) * (1.0 - smoothstep(1.0 - se, 1.0 + se, r2));
    }
    col = vCol * disc;
    // scattered by the fog into a glow round the light: the near part here,
    // a smooth bump that reaches zero, and zero slope, at the quad's edge (no
    // rim to see), with the flux of a Gaussian a third of the quad wide
    float grow = 1.12 + 2.2 * vHalo; // the quad's half-width, as the vertex shader made it
    float x2 = min(r1 * r1 / (grow * grow), 1.0);
    col += vCol * vHalo * 0.6 * 8.0 * (1.0 - x2) * (1.0 - x2) * (1.0 - x2) / (grow * grow);
  }
  // behind the brush
  if (vBrush > 0.5) col *= 1.0 - brushCover(b, el);
  oColor = vec4(col, 1.0);
}`;

// ---- lens and film ------------------------------------------------------------
export const PAL_MAX = 32;
export const COMPOSITE_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uImg;
uniform vec2 uOut;
uniform float uFrame;
uniform float uPixel;
uniform float uGrain;
uniform float uFogGlow; // the fog's wide forward-scattered glow round every light
uniform vec2 uRing;     // three bokeh radii, in uv
uniform vec3 uWB;      // white balance gains
uniform float uLift;   // how much the phone's night mode lifts the dark parts of the frame (0..1)
uniform float uClarity; // and how hard it pushes local contrast there (what stands out from the dark sky: stars, meteors, aircraft)
uniform vec4 uGrade;   // 35mm film grade weights: (goldenWarmth, blueHourMood, nightDepth, halationBoost)
uniform float uT;      // animation clock (s) for rain & snow drift
uniform vec4 uWeather; // cloudCover, rain, snow, storm
uniform vec4 uWindMeta;// windNorm, windScreenX (-1..1), lightning, 0
uniform vec3 uPrecipLit; // exposed linear ambient skylight lighting falling rain & snow
uniform vec3 uPal[${PAL_MAX}];
uniform int uPalN;
out vec4 oColor;

float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

// one depth plane of physical wind-slanted photographic rain streaks (no tiled grid)
float rainPlane(vec2 pr, float sx, float sy, float spd, float w, float density, float seed) {
  vec2 g = vec2(pr.x * sx, (pr.y + uT * spd) * sy);
  float col = floor(g.x);
  g.y += hash12(vec2(col, seed)) * 13.7;
  vec2 id = floor(g);
  vec2 f = fract(g);
  float pick = hash12(id + vec2(seed * 17.3, seed * 9.1));
  if (pick > density) return 0.0;
  float cx = 0.16 + 0.68 * hash12(id + vec2(3.7, 11.9));
  float dx = abs(f.x - cx);
  // keep every slanted streak at least ~1.15 canvas pixels wide (energy-conserved) so mobile never aliases into dots
  float minW = 1.15 * sx / max(uOut.y, 1.0);
  float ew = max(w, minW);
  float body = exp(-pow(dx / ew, 2.0)) * (w / ew);
  float len = 0.28 + 0.56 * hash12(id + vec2(7.3, 2.1));
  float st = (1.0 - len) * hash12(id + vec2(5.1, 14.3));
  float v = (f.y - st) / len;
  float taper = smoothstep(0.0, 0.22, v) * (1.0 - smoothstep(0.28, 1.0, v));
  float lum = 0.42 + 0.58 * hash12(id + vec2(9.9, 4.7));
  return body * taper * lum;
}

// one depth plane of optical bokeh snowflakes (3x3 cell gather so foreground bokeh discs never clip)
float snowPlane(vec2 p, float scale, float spd, float rMin, float rMax, float feather, float density, float sway, float stretch, float seed) {
  vec2 drift = vec2(-uWindMeta.y * 0.22 * spd, spd) * uT;
  vec2 q = (p + drift) * scale;
  vec2 id = floor(q);
  vec2 f = fract(q);
  // subtle 1/24s motion blur elongation along wind-drift fall vector for mid/far flakes
  vec2 fallDir = normalize(vec2(uWindMeta.y * 0.22, -1.0));
  vec2 perpDir = vec2(-fallDir.y, fallDir.x);
  float acc = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 cell = id + vec2(float(i), float(j));
      float h0 = hash12(cell + vec2(seed * 11.3, seed * 7.1));
      if (h0 > density) continue;
      float h1 = hash12(cell + vec2(17.1 + seed, 3.7));
      float h2 = hash12(cell + vec2(5.9, 29.3 + seed));
      float h3 = hash12(cell + vec2(41.2 + seed, 13.5));
      vec2 pos = vec2(float(i) + h1, float(j) + h2);
      pos.x += sin(uT * (0.65 + 0.85 * h3) + h1 * 6.28318) * sway;
      pos.y += cos(uT * (0.45 + 0.55 * h2) + h2 * 6.28318) * sway * 0.32;
      vec2 rel = f - pos;
      float d = length(vec2(dot(rel, perpDir), dot(rel, fallDir) / stretch));
      float r = mix(rMin, rMax, h3 * h3);
      // creamy optical bokeh falloff (feathered edge, never hard polka-dots)
      float disc = 1.0 - smoothstep(r * (1.0 - feather), r * (1.0 + feather), d);
      float softCore = exp(-pow(d / max(r * 0.82, 1e-4), 2.0));
      float shape = mix(softCore, disc * (0.72 + 0.28 * smoothstep(0.30 * r, 0.85 * r, d)), 0.55);
      float h4 = hash12(cell + vec2(63.1, 9.4 + seed));
      float br = 0.22 + 0.78 * h4 * h4;
      acc += shape * br;
    }
  }
  return min(acc, 1.25);
}
vec3 aces(vec3 x) { return clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
// Tone, mostly on luminance, so hues hold (a sunset stays orange-pink
// instead of sliding to yellow as it brightens, as a per-channel curve
// makes it); a colour too saturated to show at its brightness gives up
// saturation rather than hue, and the brightest go white, as a sensor's
// clipped highlights do. A little of the per-channel curve stays, for the
// warmth it gives bright lights.
vec3 tone(vec3 x) {
  float Y = dot(x, vec3(0.2126, 0.7152, 0.0722));
  float Yt = aces(vec3(Y)).r;
  vec3 c = x * (Yt / max(Y, 1e-7));
  float m = max(c.r, max(c.g, c.b));
  if (m > 1.0) {
    float k = (1.0 - Yt) / max(m - Yt, 1e-5);
    c = mix(vec3(Yt), c, k);
  }
  return mix(aces(x), c, 0.52);
}
vec3 toSRGB(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
// a mip level read through a cubic B-spline (four bilinear taps), so the
// bloom round a single bright light (the Moon, the Sun) comes out round,
// not as the mip's squares
vec3 soft(vec2 uv, float lod) {
  int l = int(lod);
  float L = float(l);
  vec2 size = vec2(textureSize(uImg, l));
  vec2 st = uv * size - 0.5;
  vec2 i = floor(st), f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (i - 0.5 + w1 / g0) / size, h1 = (i + 1.5 + w3 / g1) / size;
  return g0.y * (g0.x * textureLod(uImg, h0, L).rgb + g1.x * textureLod(uImg, vec2(h1.x, h0.y), L).rgb)
    + g1.y * (g0.x * textureLod(uImg, vec2(h0.x, h1.y), L).rgb + g1.x * textureLod(uImg, h1, L).rgb);
}
float bayer(vec2 p) {
  ivec2 q = ivec2(mod(p, 4.0));
  int i = q.x + q.y * 4;
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(m[i]) + 0.5) / 16.0;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uOut;
  vec2 c = uv - 0.5;
  float aspect = uOut.x / uOut.y;
  float rr = length(c * vec2(aspect, 1.0)) / length(vec2(aspect, 1.0) * 0.5);
  // lateral colour: red lands a little outward, blue inward
  float ca = 0.004 * rr;
  vec3 col;
  vec3 c0 = texture(uImg, uv).rgb;
  col.r = texture(uImg, 0.5 + c * (1.0 + ca)).r;
  col.g = c0.g;
  col.b = texture(uImg, 0.5 + c * (1.0 - ca)).b;
  // but not round a blown highlight (the Sun): the phone corrects its lateral
  // colour, and past clipping a pixel's shift would draw a hard orange line
  // down one side of it
  col = mix(col, c0, smoothstep(4.0, 40.0, max(max(col.r, col.b), max(c0.r, c0.b))));
  // veiling glare and silky optical bloom: light scattered inside vintage 35mm glass
  vec3 glow = textureLod(uImg, uv, 2.0).rgb * 0.028
            + soft(uv, 3.0) * 0.024
            + soft(uv, 4.0) * (0.014 + 0.45 * uFogGlow)
            + soft(uv, 5.0) * (0.007 + 0.9 * uFogGlow);
  // authentic two-scale 35mm film halation: bright highlights & bokeh scatter through
  // the emulsion and bounce off the film base as a soft warm red-amber bloom
  vec3 hbNear = soft(uv, 2.0) * uWB;
  vec3 hbMid = soft(uv, 3.0) * uWB;
  float hlNear = max(dot(hbNear, vec3(0.32, 0.50, 0.18)) - 0.52, 0.0);
  float hlMid = max(dot(hbMid, vec3(0.32, 0.50, 0.18)) - 0.46, 0.0);
  hlNear = hlNear / (1.0 + hlNear / 4.5);
  hlMid = hlMid / (1.0 + hlMid / 4.5);
  vec3 halation = (vec3(1.0, 0.34, 0.14) * hlNear * 0.068 + vec3(1.0, 0.52, 0.24) * hlMid * 0.052) * uGrade.w;
  vec3 raw = col * uWB;
  col = (col * 0.955 + glow) * uWB + halation;
  // night exposure lift: keeps stars, midnight navy sky and water legible without washing to grey mud
  if (uLift > 0.0) {
    const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
    float Ym = 0.0;
    for (int k = 0; k < 6; k++) {
      float a = float(k) * 1.0472 + 0.26;
      Ym = max(Ym, dot(textureLod(uImg, uv + uRing * vec2(cos(a), sin(a)), 4.0).rgb * uWB, LW));
    }
    float Yc = dot(col, LW), Yr = dot(raw, LW);
    float Yn = dot(textureLod(uImg, uv, 3.0).rgb * uWB, LW);
    float mask = (1.0 - smoothstep(0.02, 0.08, Ym)) * (1.0 - smoothstep(0.006, 0.03, Yc)) * (1.0 - smoothstep(0.008, 0.025, Yn));
    col *= 1.0 + uClarity * uLift * mask * max(Yr - Ym, 0.0) / max(Yc, 1e-6);
    float Y = dot(col, LW);
    col *= 1.0 + uLift * 5.4 * 0.011 / (Y + 0.011);
  }
  // multi-depth physical precipitation rendered in linear HDR space so streaks & bokeh flakes
  // catch ambient cool Pacific light by day and warm bridge/city halation after dusk
  if (uWeather.y > 0.005 || uWeather.z > 0.005) {
    vec2 p = c * vec2(aspect, 1.0);
    vec3 localLight = soft(uv, 3.0) * uWB;
    float nightness = clamp(uGrade.z + 0.55 * uGrade.y, 0.0, 1.0);
    if (uWeather.y > 0.005) {
      float rain = clamp(uWeather.y, 0.0, 1.0);
      float ang = clamp(uWindMeta.y * 0.30, -0.34, 0.34);
      float caR = cos(ang), saR = sin(ang);
      vec2 pr = vec2(p.x * caR + p.y * saR, -p.x * saR + p.y * caR);
      float gustSheet = 0.58 + 0.42 * sin(pr.x * 3.8 + uT * 0.22) * cos(pr.x * 2.1 - pr.y * 1.5);
      float rNear = rainPlane(pr, 28.0, 2.5, 2.35, 0.048, 0.07 + 0.16 * rain, 1.0);
      float rMid = rainPlane(pr + vec2(0.37, 0.19), 74.0, 5.5, 1.78, 0.036, 0.12 + 0.34 * rain, 2.0);
      float rFar = rainPlane(pr - vec2(0.21, 0.43), 146.0, 10.4, 1.20, 0.048, 0.16 + 0.42 * rain, 3.0) * gustSheet;
      // calm daytime streak brightness so streaks stay delicate & translucent; preserve lush night glints
      float dayCalm = mix(0.52, 1.05, nightness);
      float streak = (rNear * 0.095 + rMid * 0.145 + rFar * 0.085) * smoothstep(0.0, 0.72, rain) * dayCalm;
      vec3 rainLight = uPrecipLit * vec3(0.88, 0.93, 1.02) + localLight * mix(0.65, 1.15, nightness);
      col += rainLight * streak;
      // whisper-subtle Pacific rain curtain haze (never washing out wet bridge/hill contrast)
      float curtain = rain * (0.016 + 0.012 * gustSheet) * (1.0 - 0.60 * uGrade.z);
      col = mix(col, uPrecipLit * vec3(0.80, 0.87, 0.96) + col * 0.22, curtain);
    }
    if (uWeather.z > 0.005) {
      float snow = clamp(uWeather.z, 0.0, 1.0);
      // 3 depth planes: dreamy translucent foreground optical bokeh discs, soft wind-drifted mid flakes, delicate far flurries
      float sNear = snowPlane(p, 3.3, 0.14, 0.082, 0.175, 0.56, 0.16 + 0.22 * snow, 0.16, 1.04, 1.0);
      float sMid1 = snowPlane(p + vec2(0.41, -0.23), 7.6, 0.105, 0.042, 0.092, 0.62, 0.14 + 0.24 * snow, 0.22, 1.24, 2.0);
      float sMid2 = snowPlane(p - vec2(0.29, 0.37), 12.2, 0.082, 0.036, 0.076, 0.64, 0.15 + 0.26 * snow, 0.22, 1.20, 3.0);
      float sFar = snowPlane(p + vec2(0.17, 0.61), 19.5, 0.060, 0.028, 0.062, 0.68, 0.18 + 0.30 * snow, 0.20, 1.12, 4.0);
      float flake = (sNear * 0.26 + sMid1 * 0.34 + sMid2 * 0.24 + sFar * 0.20) * smoothstep(0.0, 0.62, snow);
      vec3 snowLight = uPrecipLit * vec3(0.95, 0.98, 1.05) + localLight * mix(0.60, 1.10, nightness);
      col += snowLight * flake;
      // whisper of cold winter mist without washing out dusk bokeh or the bridge
      col = mix(col, uPrecipLit * vec3(0.90, 0.94, 1.02) + col * 0.28, snow * 0.022 * (1.0 - 0.60 * uGrade.z));
    }
  }
  // vignetting: gentle vintage 35mm optical corner falloff
  col *= 1.0 - (aspect < 1.0 ? 0.18 : 0.32) * rr * rr;
  col = tone(col);
  vec3 s = toSRGB(col);
  // 35mm coastal California film colourimetry (Kodak Portra / twilight emulsion):
  // rich clean colour, delicate cool indigo-slate shadow poise, warm rose-gold sunset glow
  float l = dot(s, vec3(0.299, 0.587, 0.114));
  float sat = (1.03 + 0.05 * uGrade.x + 0.06 * uGrade.y + 0.03 * uGrade.z)
            * (1.0 - 0.14 * uWeather.y - 0.10 * uWeather.w - 0.12 * uWeather.z);
  s = mix(vec3(l), s, sat);
  float shW = (1.0 - l) * (1.0 - l);
  float hiW = l * l;
  // cool maritime slate-indigo shadow poise (velvety midnight navy sky/water & rich dusk Marin silhouettes)
  s += vec3(-0.011, -0.002, 0.026) * shW * (0.42 + 0.70 * uGrade.y + 1.15 * uGrade.z);
  // subtle golden-hour peach-rose highlight warmth & blue-hour periwinkle-violet air
  s += vec3(0.016, 0.003, -0.004) * hiW * uGrade.x;
  s += vec3(0.005, -0.001, 0.014) * l * (1.0 - l) * 2.2 * uGrade.y;
  vec3 blackFloor = mix(vec3(0.020, 0.021, 0.024), vec3(0.014, 0.020, 0.038), uGrade.z);
  s = clamp(s * 0.966 + blackFloor, 0.0, 1.0);
  vec2 cell = floor(gl_FragCoord.xy);
  if (uPixel > 0.5) {
    // ordered dither between two palette colours (after Yliluoma): of the
    // pairs that start at one of the three nearest colours, the one whose
    // mix comes closest, charged for the pattern's own contrast, t(1-t)|c2-c1|^2
    // (its variance), so a pale sky is never dotted with black to darken it
    // a shade; a flat colour is a pair with t = 0. The Bayer threshold then
    // picks between the two in proportion.
    vec3 w = vec3(0.9, 1.2, 0.8);
    int n1 = 0, n2 = 0, n3 = 0;
    float d1 = 1e9, d2 = 1e9, d3 = 1e9;
    for (int k = 0; k < ${PAL_MAX}; k++) {
      if (k >= uPalN) break;
      vec3 dd = (s - uPal[k]) * w;
      float q = dot(dd, dd);
      if (q < d1) { d3 = d2; n3 = n2; d2 = d1; n2 = n1; d1 = q; n1 = k; }
      else if (q < d2) { d3 = d2; n3 = n2; d2 = q; n2 = k; }
      else if (q < d3) { d3 = q; n3 = k; }
    }
    vec3 ca = uPal[n1], cb = ca;
    float tb = 0.0, best = d1;
    for (int j = 0; j < 3; j++) {
      int a = j == 0 ? n1 : j == 1 ? n2 : n3;
      vec3 c1 = uPal[a];
      for (int k = 0; k < ${PAL_MAX}; k++) {
        if (k >= uPalN) break;
        if (k == a) continue;
        vec3 seg = (uPal[k] - c1) * w;
        float L2 = max(dot(seg, seg), 1e-6);
        float t = clamp(dot((s - c1) * w, seg) / L2, 0.0, 1.0);
        vec3 dd = (s - c1) * w - seg * t;
        float q = dot(dd, dd) + 0.25 * t * (1.0 - t) * L2;
        if (q < best) { best = q; ca = c1; cb = uPal[k]; tb = t; }
      }
    }
    oColor = vec4(bayer(cell) < tb ? cb : ca, 1.0);
    return;
  }
  // organic 35mm emulsion grain: fine silver halide blended with subtle soft dye-cloud clumping
  float gFine = hash12(cell + uFrame * vec2(37.0, 17.0)) + hash12(cell * 1.37 + uFrame * vec2(11.0, 53.0)) - 1.0;
  vec2 c2 = floor(cell * 0.55);
  float gClump = hash12(c2 + uFrame * vec2(23.0, 41.0)) + hash12(c2 * 1.29 + uFrame * vec2(7.0, 61.0)) - 1.0;
  float g = gFine * 0.68 + gClump * 0.32;
  vec3 gc = vec3(hash12(c2 + uFrame * 3.1 + 7.0), hash12(c2 + uFrame * 5.3 + 3.0), hash12(c2 + uFrame * 2.7 + 9.0)) - 0.5;
  float amp = uGrain * (0.40 + 0.65 * sqrt(max(l, 0.0)) * (1.22 - l));
  s = clamp(s + g * amp + gc * uGrain * 0.24, 0.0, 1.0);
  oColor = vec4(s, 1.0);
}`;
