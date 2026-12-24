// The renderer: raw WebGL2, loaded only when the wall is near the viewport.
//
// 1. Occlusion. Every branch segment (tapered capsule) and leaf (3D quad strip)
//    lives at its true 3D coordinates in the tree. The vertex shader bends the
//    whole hierarchy together in the wind (twig -> tertiary -> secondary ->
//    primary bough, each about its ancestor's 3D pivot so joints never come
//    apart; locust fronds also flex along their rachis), then projects onto
//    the wall along the sun's parallel rays or from the street lamp's position
//    (magnified by D / (D - z)). Each fragment splits smoothly across the four
//    depth channels of one RGBA target by log-depth, composited "over" so one
//    leaf passes ~7-10% (green) and two leaves ~1%, with exact opacity
//    conservation across depth transitions. Then mipmaps. A bird, now and
//    then, is drawn into it too.
//
// 2. Light. For each wall pixel and each depth channel, integrate transmittance
//    over the light source's disc: a Vogel spiral of taps across the sun
//    (limb-darkened) or the lamp's lens, each tap the exact pinhole ray
//    through the canopy. Near leaves stay crisp; farther boughs and crown
//    masses soften into overlapping sun coins. Channels multiply. Add skylight
//    (cool: a bright low patch the near leaves shade softly, the rest dimmed
//    evenly by the crown), ground bounce and foliage green fill; expose,
//    Purkinje per pixel, grade, grain.
//
// 3. Small things. Dust motes drift in front of the wall and glint only where
//    the sun reaches them. At night a car now and then turns in across the
//    road: its two headlights (a second occlusion pass, only while it lasts)
//    sweep across the wall and swing the tree's shadows with them.
//
// The light itself (colour, strength, exposure) comes from sky.ts.

import type { PlaceWeather } from "@/lib/weather";
import { createDayRun } from "./day-run";
import { ATLAS_COLS, ATLAS_ROWS, buildCanopy, CANOPY, drawAtlas, SINUS_V, STRIDE, type Canopy } from "./canopy";
import { CAR_TINT, CLEAR_SKY_WEATHER, GARDEN_GRADE, GLARE, GLASS, LAMP, lampPos, lightAt, MESOPIC, SCOTOPIC_TINT, TONES, WALL_AZ, weatherPlasterTint, type Light, type RGB, type SkyWeather, type Tone, type Vec3 } from "./sky";

export type SceneOptions = {
  tone: Tone;
  /** the instant to light, ms since the epoch (honours ?at= and ?speed=) */
  clock: () => number;
  /** one still frame, no wind */
  still: boolean;
  /** called once the first frame is on the canvas */
  onReady: () => void;
  /** pre-built canopy shared with the pencil sketch so the trees are only grown once */
  canopy?: Canopy;
  /** initial weather (URL override or calm default before live Hamilton weather arrives) */
  weather?: PlaceWeather;
  /** 0 off; 1..4 raw depth channel occlusion; 5..8 blurred channel; 9 transmittance */
  debug?: number;
  /** stage a bird or a car a second after load, and every few seconds after (previews) */
  event?: "bird" | "car";
};

export type Scene = {
  setRunning(on: boolean): void;
  /** the still (reduced-motion) frame: draw it again for the sun's new place */
  redraw(): void;
  /** CSS pixel size of the box */
  resize(w: number, h: number): void;
  /** tactile pointer breeze pulse in normalized box coords (-0.5..0.5) */
  gust(nx: number, ny: number, vx: number, vy: number, radial?: number): void;
  /** smooth live weather target; damps gently over ~1.2 s unless immediate */
  setWeather(weather: PlaceWeather, immediate?: boolean): void;
  /** human eye-focus clarity cursor in wall UV (0..1, ey=0 bottom, ey=1 top) */
  focus(ex: number, ey: number, active: boolean): void;
  /** a hand held on the wall: the day runs while it is down, and eases back to now after */
  hold(on: boolean): void;
  /** return canopy wind pose to the calm sketch pose for 1:1 replay registration */
  resetPose(): void;
  dispose(): void;
};

/** metres of wall across a 16:10 box */
const VIEW = 1.6;
/** the box always shows the same area of wall (a 16:10 box 1.6 x 1.0 m; a
 * wide banner up to 2.1 m across, a phone's upright box 1.13 x 1.41 m) */
const VIEW_AREA = VIEW * VIEW * 0.625;
const VIEW_MAX = 2.1;
/** wall beyond the box covered by the occlusion target, metres (big kernels reach out) */
const MARGIN = 0.45;
/** internal resolution: CSS px times this, capped by pixel count (higher on dense screens: thin twigs) */
const DENSE = typeof window !== "undefined" && window.devicePixelRatio >= 2;
const RES_SCALE = DENSE ? 1.15 : 0.78;
const RES_PIXELS = DENSE ? 840 * 480 : 720 * 420;
const FPS = 24;
/** taps across the light's disc, per depth channel (near .. far) */
const TAPS = [10, 16, 22, 30];
/** the penumbra ellipse's long:short ratio where per-tap anisotropic pre-filtering starts, and is full */
const ANISO_FROM = 2.1;
const ANISO_FULL = 3.0;
/** hardware anisotropy cap (the grazing sun's ellipse reaches ~6.5:1) */
const ANISO = 8;
/** how much of the sky each depth channel could hide from the wall at full cover */
const SKY_HIDE = [0.55, 0.78, 0.72, 0.62];
/** with no direct beam (open shade, dusk), the sky's soft shadow is all there is */
const SKY_HIDE_SHADE = [0.9, 0.95, 0.85, 0.75];
/** the bright patch's angular radius: the horizon band by day, the city's
 * light dome at night; just after sunset the afterglow, lower and tighter */
const SKY_DOME = Math.tan((7.5 * Math.PI) / 180);
const AFTERGLOW = Math.tan((6 * Math.PI) / 180);
/** dust motes in the air in front of the wall */
const MOTES = 48;
/** strip segments along each leaf (fronds bend) */
const LEAF_SEGS = 4;

const WIND_NOISE_GLSL = /* glsl */ `
uniform float u_time;
uniform vec4 u_wind; // ampScale, gustBoost, windDirX, windDirZ
float h11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float vn(float x) { float i = floor(x); float f = fract(x); float u = f * f * (3.0 - 2.0 * f); return mix(h11(i), h11(i + 1.0), u) * 2.0 - 1.0; }
float fbm3(float x) { return 0.57 * vn(x) + 0.29 * vn(x * 2.13 + 17.1) + 0.14 * vn(x * 4.37 + 41.3); }
// relative wind speed at a canopy point. Turbulence advects along Hamilton's
// real wind vector at ~3 m/s so gusts roll naturally across the crown.
float wind(vec3 p) {
  float advect = dot(p.xz, u_wind.zw) / 3.0;
  float t = u_time - advect - p.y * 0.14;
  float swell = 0.5 + 0.5 * fbm3(t * 0.037 + 3.1);
  float g = max(0.0, fbm3(t * 0.15 + 7.3) - 0.1);
  return min((0.28 + 0.5 * swell) * u_wind.x + 3.4 * g * g * u_wind.y, 2.35);
}
`;

const PROJECT_GLSL = /* glsl */ `
uniform vec2 u_proj;       // parallel light: s.xy / s.z, its slope across the wall
uniform vec4 u_point;      // a point light: wall x, y, and D, its distance out from the wall
uniform float u_ptW;       // 0..1: how much of the projection is the point light's
uniform vec4 u_occRect;    // wall rect of the occlusion target: min.xy, size.zw
// project a 3D canopy point onto the wall plane z = 0
vec2 project(vec3 P) {
  float z = max(P.z, 0.06);
  vec2 par = P.xy - z * u_proj;
  float D = u_point.z;
  vec2 pt = u_point.xy + (P.xy - u_point.xy) * D / max(D - z, 0.1 * D);
  return mix(par, pt, u_ptW);
}
// point-light depth fade: geometry behind the lamp cannot cast a lamp shadow
float pointFade(float z) {
  if (u_ptW < 0.01) return 1.0;
  float D = u_point.z;
  float f = 1.0 - smoothstep(D - 2.0, D - 0.85, z);
  return mix(1.0, f, u_ptW);
}
`;

const DISPLACE_GLSL = /* glsl */ `
uniform vec4 u_gust;       // wall x, y, smoothed directional impulse x, y
uniform vec4 u_gustP;      // directional amp, radial click puff amp, ripple radius (m), 0
// localized breeze disturbance evaluated at the element's wall-projected shadow
vec2 gustAt(vec3 p) {
  if (u_gustP.x < 0.001 && u_gustP.y < 0.001) return vec2(0.0);
  vec2 dp = project(p) - u_gust.xy;
  float d = length(dp);
  float fall = exp(-d * d / 0.28);
  vec2 g = u_gust.zw * (u_gustP.x * fall);
  if (u_gustP.y > 0.001) {
    float ring = exp(-pow((d - u_gustP.z) / 0.26, 2.0));
    vec2 outDir = d > 1e-3 ? dp / d : vec2(0.0, 1.0);
    g += outDir * (u_gustP.y * ring);
  }
  return g;
}
// rotate a 3D point about an ancestor pivot: steady bend with wind pressure
// (~w^2) plus oscillation near the member's natural frequency, plus gentle
// out-of-plane sway and optional pointer breeze. Because rotation is purely
// a function of the pivot, child and parent always agree identically at their shared joint.
vec3 rotPivot(vec3 P, vec4 piv, float tq, float f, float amp, float gustGain) {
  if (piv.w == 0.0) return P;
  float w = wind(piv.xyz);
  float osc = fbm3(u_time * f + piv.w * 173.0);
  vec2 g = gustAt(piv.xyz) * gustGain;
  float wLean = (u_wind.z >= 0.0 ? 1.0 : -1.0) * mix(0.65, 1.0, abs(u_wind.z));
  float a = clamp(amp * (tq * 0.65 * wLean * w * w + osc * w) + (g.x * 0.82 - g.y * 0.45), -0.58, 0.58);
  float az = clamp(amp * 0.36 * fbm3(u_time * (f * 0.83) + piv.w * 91.0 + 13.7) * w + (g.y * 0.55 + g.x * 0.28), -0.36, 0.36);
  vec3 d = P - piv.xyz;
  float sa = sin(a), ca = cos(a);
  d.xy = vec2(ca * d.x - sa * d.y, sa * d.x + ca * d.y);
  float sz = sin(az), cz = cos(az);
  d.xz = vec2(cz * d.x - sz * d.z, sz * d.x + cz * d.z);
  return piv.xyz + d;
}
// apply nested 3D rotations from innermost child (twig) out to primary bough
vec3 displace(vec3 P, vec4 p0, vec4 p1, vec4 p2, vec4 p3, vec4 tq) {
  P = rotPivot(P, p3, tq.w, 1.75, 0.13, 0.22);
  P = rotPivot(P, p2, tq.z, 1.05, 0.082, 0.13);
  P = rotPivot(P, p1, tq.y, 0.52, 0.040, 0.055);
  P = rotPivot(P, p0, tq.x, 0.24, 0.014, 0.016);
  return P;
}
`;

const DEPTH_MASK_GLSL = /* glsl */ `
uniform vec4 u_logDepth;   // log(depths) for the four blur channels
uniform vec4 u_depths;
uniform float u_splitVar;  // 0..1: split by the kernels' variance instead of log-z (long grazing kernels)
// where an element between channels i and i+1 sits: by log-z, or so the two
// kernels' blend has the true kernel's variance (~z^2). With a long grazing
// kernel the log split hands a 0.6 m leaf a heavy halo from the 1.35 m channel.
// A leaf (pick >= 0) is near opaque, and split in transmittance even a small
// share still casts a dark halo round a sharp core, which no real leaf does:
// so each leaf takes one channel's kernel (crossfading over a narrow band of
// its own random pick), and the leaves together keep the variance.
float splitT(float lz, float z, float l0, float l1, float d0, float d1, float pick) {
  float t = (lz - l0) / (l1 - l0);
  float tv = clamp((z * z - d0 * d0) / (d1 * d1 - d0 * d0), 0.0, 1.0);
  if (pick >= 0.0) tv = clamp((tv - pick) * 5.0 + 0.5, 0.0, 1.0);
  return mix(t, tv, u_splitVar);
}
// split an element's opacity smoothly between adjacent depth channels
// so (1 - w_i) * (1 - w_{i+1}) == 1 - occ (exact opacity conservation, no seams)
vec4 depthMask(float z, float occ, float minRem, float pick) {
  z = max(z, 0.05);
  float lz = log(z);
  float rem = max(1.0 - occ, minRem);
  if (lz <= u_logDepth.x) return vec4(occ, 0.0, 0.0, 0.0);
  if (lz <= u_logDepth.y) {
    float t = splitT(lz, z, u_logDepth.x, u_logDepth.y, u_depths.x, u_depths.y, pick);
    return vec4(1.0 - pow(rem, 1.0 - t), 1.0 - pow(rem, t), 0.0, 0.0);
  }
  if (lz <= u_logDepth.z) {
    float t = splitT(lz, z, u_logDepth.y, u_logDepth.z, u_depths.y, u_depths.z, pick);
    return vec4(0.0, 1.0 - pow(rem, 1.0 - t), 1.0 - pow(rem, t), 0.0);
  }
  if (lz <= u_logDepth.w) {
    float t = splitT(lz, z, u_logDepth.z, u_logDepth.w, u_depths.z, u_depths.w, pick);
    return vec4(0.0, 0.0, 1.0 - pow(rem, 1.0 - t), 1.0 - pow(rem, t));
  }
  return vec4(0.0, 0.0, 0.0, occ);
}
`;

const TREE_XFORM_GLSL = /* glsl */ `
uniform vec3 u_treePos;   // tree trunk ground base in wall coords
uniform vec4 u_treeX;     // cos(yaw), sin(yaw), mirror (+1 or -1), uniform scale
uniform float u_treeSeed; // wind-phase offset per street placement
// transform a template-local point into world space (rigid yaw/mirror/scale + translate)
vec3 xformPos(vec3 p) {
  vec3 v = vec3(p.x * u_treeX.z, p.y, p.z) * u_treeX.w;
  return u_treePos + vec3(u_treeX.x * v.x + u_treeX.y * v.z, v.y, -u_treeX.y * v.x + u_treeX.x * v.z);
}
vec4 xformPiv(vec4 piv) {
  if (piv.w == 0.0) return piv;
  return vec4(xformPos(piv.xyz), piv.w + u_treeSeed);
}
`;

const LEAF_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner; // x -0.5..0.5 across, y 0..1 along
layout(location = 1) in vec4 a_g0;     // base.xyz (sinus for maple/linden, rachis root for locust), angle
layout(location = 2) in vec4 a_g1;     // length, width, pitch, roll
layout(location = 3) in vec4 a_g2;     // tile, curvature, stiffness, 0
layout(location = 4) in vec4 a_p0;
layout(location = 5) in vec4 a_p1;
layout(location = 6) in vec4 a_p2;
layout(location = 7) in vec4 a_p3;
layout(location = 8) in vec4 a_tq;
${WIND_NOISE_GLSL}
${TREE_XFORM_GLSL}
${PROJECT_GLSL}
${DISPLACE_GLSL}
uniform float u_treeClear; // this placement's crown clearance from the wall (0: unpruned)
out vec2 v_uv;
out float v_z;
out float v_fade;
flat out float v_pick;
void main() {
  float seed = fract(float(gl_InstanceID) * 0.6180339 + u_treeSeed * 0.137);
  v_pick = fract(seed * 41.37 + 0.29);
  vec3 rest = xformPos(a_g0.xyz);
  // pruned shoots end raggedly over the last 0.5 m, never along a plane
  if (rest.z < u_treeClear - 0.5 * fract(seed * 7.13)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float w = wind(rest);
  vec2 lg = gustAt(rest);
  float lgMag = length(lg);
  // flutter about the sinus / petiole tip (vanishes at s=0, W=0 so blade stays locked to 3D petiole);
  // keep roll bounded so broad blades never collapse into edge-on hairline spikes
  float twist = (0.16 * w + 0.36 * lgMag) * fbm3(u_time * 3.1 + seed * 311.0) + 0.20 * lg.x;
  float roll = clamp(a_g1.w + (0.36 * w + 0.42 * lgMag) * fbm3(u_time * 4.3 + seed * 517.0) + 0.16 * lg.y, -0.82, 0.82);
  float ang = a_g0.w + twist;
  // honey locust fronds flex along their rachis as air works them
  float k = a_g2.y + a_g2.z * (0.55 * w + 0.65 * lgMag) * fbm3(u_time * 1.7 + seed * 71.0);
  bool isLocust = a_g2.x >= 2.5 && a_g2.x < 5.5;
  float sPivot = isLocust ? 0.0 : ${SINUS_V.toFixed(7)};
  float s = a_corner.y - sPivot;
  float ks = k * s;
  float along = abs(k) < 1e-3 ? s : sin(ks) / k;
  float across = abs(k) < 1e-3 ? 0.0 : (1.0 - cos(ks)) / k;
  float cp = cos(a_g1.z);
  vec3 u = vec3(cos(ang) * cp, sin(ang) * cp, sin(a_g1.z));
  vec3 v = vec3(-sin(ang) * cos(roll), cos(ang) * cos(roll), sin(roll));
  float L = a_g1.x, W = a_g1.y * a_corner.x;
  vec3 Plocal = a_g0.xyz + u * (L * along - W * sin(ks)) + v * (L * across + W * cos(ks));
  vec3 P = displace(xformPos(Plocal), xformPiv(a_p0), xformPiv(a_p1), xformPiv(a_p2), xformPiv(a_p3), a_tq);
  v_z = max(P.z, 0.06);
  v_fade = pointFade(v_z);
  if (v_fade <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 q = project(P);
  gl_Position = vec4((q - u_occRect.xy) / u_occRect.zw * 2.0 - 1.0, 0.0, 1.0);
  float tile = a_g2.x;
  v_uv = (vec2(mod(tile, ${ATLAS_COLS}.0), floor(tile / ${ATLAS_COLS}.0)) + vec2(a_corner.x + 0.5, a_corner.y)) / vec2(${ATLAS_COLS}.0, ${ATLAS_ROWS}.0);
}
`;

const LEAF_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_atlas;
uniform float u_k; // 1 - a leaf's (green) transmittance
${DEPTH_MASK_GLSL}
in vec2 v_uv;
in float v_z;
in float v_fade;
flat in float v_pick;
out vec4 o;
void main() {
  float a = texture(u_atlas, v_uv).a * v_fade;
  if (a < 0.02) discard;
  o = depthMask(v_z, a * u_k, 0.04, v_pick);
}
`;

const TWIG_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner; // s 0..1 along, t -1..1 across
layout(location = 1) in vec4 a_g0;     // A.xyz, widthA
layout(location = 2) in vec4 a_g1;     // B.xyz, widthB
layout(location = 3) in vec4 a_g2;     // order (0..5), 0, 0, 0
layout(location = 4) in vec4 a_p0;
layout(location = 5) in vec4 a_p1;
layout(location = 6) in vec4 a_p2;
layout(location = 7) in vec4 a_p3;
layout(location = 8) in vec4 a_tq;
${WIND_NOISE_GLSL}
${TREE_XFORM_GLSL}
${PROJECT_GLSL}
${DISPLACE_GLSL}
uniform float u_texel; // metres per occlusion texel
uniform mat2 u_penJ;   // wall-projection Jacobian of the light's angular radius
uniform float u_penD;  // >0 for point light (distance D out from wall), 0 for parallel
uniform float u_treeClear; // placement crown clearance from the wall (prunes overhanging petioles)
out vec2 v_pos;        // wall metres in segment-local coords (along, across)
out float v_z;
out float v_fade;
flat out float v_len;
flat out float v_rA;
flat out float v_rB;
flat out float v_jPerp;
flat out float v_order;
void main() {
  vec3 wA = xformPos(a_g0.xyz);
  vec3 wB = xformPos(a_g1.xyz);
  if (a_g2.x > 4.5 && u_treeClear > 0.0 && max(wA.z, wB.z) < u_treeClear - 0.25) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec4 p0 = xformPiv(a_p0);
  vec4 p1 = xformPiv(a_p1);
  vec4 p2 = xformPiv(a_p2);
  vec4 p3 = xformPiv(a_p3);
  vec3 A = displace(wA, p0, p1, p2, p3, a_tq);
  vec3 B = displace(wB, p0, p1, p2, p3, a_tq);
  float zA = max(A.z, 0.06);
  float zB = max(B.z, 0.06);
  float fA = pointFade(zA);
  float fB = pointFade(zB);
  if (max(fA, fB) <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 qA = project(A);
  vec2 qB = project(B);
  vec2 delta = qB - qA;
  float len = length(delta);
  vec2 d = len > 1e-5 ? delta / len : vec2(1.0, 0.0);
  vec2 n = vec2(-d.y, d.x);
  // under a point light, physical branch thickness magnifies by D / (D - z)
  float D = u_point.z;
  float magA = mix(1.0, D / max(D - zA, 0.1 * D), u_ptW);
  float magB = mix(1.0, D / max(D - zB, 0.1 * D), u_ptW);
  float rA = 0.5 * a_g0.w * u_treeX.w * magA;
  float rB = 0.5 * a_g1.w * u_treeX.w * magB;
  // projected light-disc half-extent perpendicular to this twig segment
  float jPerp = length(vec2(dot(n, u_penJ[0]), dot(n, u_penJ[1])));
  float pA = jPerp * zA / (u_penD > 0.0 ? max(u_penD - zA, 0.5) : 1.0);
  float pB = jPerp * zB / (u_penD > 0.0 ? max(u_penD - zB, 0.5) : 1.0);
  float bPad = clamp(1.35 * max(pA, pB), 0.85 * u_texel, 14.0 * u_texel);
  float pad = max(rA, rB) + bPad + 1.0 * u_texel;
  // expand quad past both caps so rounded joints overlap seamlessly with zero notches
  float along = mix(-pad, len + pad, a_corner.x);
  float across = a_corner.y * pad;
  vec2 q = qA + d * along + n * across;
  v_pos = vec2(along, across);
  v_len = len;
  v_rA = rA;
  v_rB = rB;
  v_jPerp = jPerp;
  v_order = a_g2.x;
  float s = clamp(along / max(len, 1e-5), 0.0, 1.0);
  v_z = mix(zA, zB, s);
  v_fade = mix(fA, fB, s);
  gl_Position = vec4((q - u_occRect.xy) / u_occRect.zw * 2.0 - 1.0, 0.0, 1.0);
}
`;

const TWIG_FS = /* glsl */ `#version 300 es
precision highp float;
uniform float u_texel;
uniform vec4 u_chanOn;
uniform float u_penD;
${DEPTH_MASK_GLSL}
in vec2 v_pos;
in float v_z;
in float v_fade;
flat in float v_len;
flat in float v_rA;
flat in float v_rB;
flat in float v_jPerp;
flat in float v_order;
out vec4 o;

float penAt(float z) {
  return v_jPerp * z / (u_penD > 0.0 ? max(u_penD - z, 0.5) : 1.0);
}

// Analytical 1D convolution of a twig cross-section [-rad, +rad] with a
// limb-darkened disc projection (3/4)(1 - u^2) on [-b, +b]: C1 smooth, exact
// darkness conservation, and contrast fades smoothly as ~rad / b when b > rad.
float twigOcc(float dist, float rad, float b) {
  float u1 = clamp((rad - dist) / b, -1.0, 1.0);
  float u0 = clamp((-rad - dist) / b, -1.0, 1.0);
  float c = 0.25 * ((3.0 * u1 - u1 * u1 * u1) - (3.0 * u0 - u0 * u0 * u0));
  return c * v_fade;
}

// Per-channel pre-blur half-width: supplies any penumbra missing when channel i
// blurs less than this twig's true depth (or is unblurred), without over-blurring
// fine shoots and petioles that the light pass's Vogel disc already convolves.
float chanBlur(float pTrue, float dChan, float chanOn) {
  float pChan = chanOn > 0.5 ? penAt(dChan) : 0.0;
  float pDef = sqrt(max(0.0, pTrue * pTrue - pChan * pChan));
  float bMin = chanOn > 0.5
    ? (v_order > 3.5 ? 0.22 * pTrue : 0.34 * pTrue)
    : (v_order > 3.5 ? 1.05 * pTrue : 1.22 * pTrue);
  return clamp(max(max(0.85 * u_texel, pDef), bMin), 0.85 * u_texel, 14.0 * u_texel);
}

float splitW(float occ, float w) {
  float rem = max(1.0 - occ, 0.003);
  return 1.0 - pow(rem, w);
}

void main() {
  // exact tapered capsule distance: smooth rounded joints at every fork and bend
  float s = clamp(v_pos.x / max(v_len, 1e-5), 0.0, 1.0);
  float rad = mix(v_rA, v_rB, s);
  // keep near/mid shoots and petioles optically continuous right into every leaf blade
  if (v_order > 3.5) {
    float floorR = mix(1.06 * u_texel, 0.58 * u_texel, smoothstep(0.5, 2.8, v_z));
    rad = max(rad, floorR);
  }
  float dist = length(vec2(v_pos.x - s * v_len, v_pos.y));
  float pTrue = penAt(v_z);
  float z = max(v_z, 0.05);
  float lz = log(z);
  vec4 outOcc = vec4(0.0);
  if (lz <= u_logDepth.x) {
    float b0 = chanBlur(pTrue, u_depths.x, u_chanOn.x);
    outOcc.x = twigOcc(dist, rad, b0);
  } else if (lz <= u_logDepth.y) {
    float t = splitT(lz, z, u_logDepth.x, u_logDepth.y, u_depths.x, u_depths.y, -1.0);
    float b0 = chanBlur(pTrue, u_depths.x, u_chanOn.x);
    float b1 = chanBlur(pTrue, u_depths.y, u_chanOn.y);
    outOcc.x = splitW(twigOcc(dist, rad, b0), 1.0 - t);
    outOcc.y = splitW(twigOcc(dist, rad, b1), t);
  } else if (lz <= u_logDepth.z) {
    float t = splitT(lz, z, u_logDepth.y, u_logDepth.z, u_depths.y, u_depths.z, -1.0);
    float b1 = chanBlur(pTrue, u_depths.y, u_chanOn.y);
    float b2 = chanBlur(pTrue, u_depths.z, u_chanOn.z);
    outOcc.y = splitW(twigOcc(dist, rad, b1), 1.0 - t);
    outOcc.z = splitW(twigOcc(dist, rad, b2), t);
  } else if (lz <= u_logDepth.w) {
    float t = splitT(lz, z, u_logDepth.z, u_logDepth.w, u_depths.z, u_depths.w, -1.0);
    float b2 = chanBlur(pTrue, u_depths.z, u_chanOn.z);
    float b3 = chanBlur(pTrue, u_depths.w, u_chanOn.w);
    outOcc.z = splitW(twigOcc(dist, rad, b2), 1.0 - t);
    outOcc.w = splitW(twigOcc(dist, rad, b3), t);
  } else {
    float b3 = chanBlur(pTrue, u_depths.w, u_chanOn.w);
    outOcc.w = twigOcc(dist, rad, b3);
  }
  if (max(max(outOcc.x, outOcc.y), max(outOcc.z, outOcc.w)) <= 0.002) discard;
  o = outOcc;
}
`;

// a bird crossing the sun: its silhouette in the horizontal plane, projected
// along the sun; written into the layer-1 channel with its own penumbra
const BIRD_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner; // -1..1
uniform vec2 u_proj;
uniform vec4 u_occRect;
uniform vec4 u_bird[3];  // x, y, z (out from the wall), heading in the ground plane
uniform vec4 u_birdB[3]; // span, wingbeat phase, edge softness (span units), on
out vec2 v_q;
flat out float v_soft;
flat out float v_flap;
void main() {
  vec4 b = u_bird[gl_InstanceID];
  vec4 c = u_birdB[gl_InstanceID];
  v_q = a_corner * vec2(0.45, 0.62);
  v_soft = c.z;
  v_flap = c.y;
  vec3 f = vec3(cos(b.w), 0.0, sin(b.w));
  vec3 r = vec3(-sin(b.w), 0.0, cos(b.w));
  vec3 P = b.xyz + (f * v_q.x + r * v_q.y) * c.x;
  vec2 w = P.xy - P.z * u_proj;
  gl_Position = c.w < 0.5 ? vec4(2.0, 2.0, 2.0, 1.0) : vec4((w - u_occRect.xy) / u_occRect.zw * 2.0 - 1.0, 0.0, 1.0);
}
`;

const BIRD_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_q;
flat in float v_soft;
flat in float v_flap;
out vec4 o;
void main() {
  float f = v_q.x, r = abs(v_q.y);
  float body = (length(vec2((f + 0.02) / 0.2, r / 0.045)) - 1.0) * 0.045;
  float head = length(vec2(f - 0.19, r)) - 0.034;
  float tail = max(max(-0.34 - f, f + 0.15), r - (0.028 + 0.42 * max(-0.15 - f, 0.0)));
  float ext = 0.5 * (0.42 + 0.58 * abs(cos(v_flap)));
  float u = clamp(r / ext, 0.0, 1.0);
  float chord = mix(0.13, 0.035, u * u);
  float fc = 0.02 - 0.13 * u * u;
  float wing = max(abs(f - fc) - 0.5 * chord, r - ext);
  float d = min(min(body, head), min(tail, wing));
  float a = smoothstep(v_soft, -v_soft, d);
  o = vec4(0.0, a, 0.0, 0.0);
}
`;

const QUAD_VS = /* glsl */ `#version 300 es
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** a Vogel (sunflower) spiral of n points on the unit disc */
function spiral(n: number) {
  const pts: string[] = [];
  for (let k = 0; k < n; k++) {
    const r = Math.sqrt((k + 0.5) / n);
    const a = k * 2.399963229728653;
    pts.push(`vec2(${(r * Math.cos(a)).toFixed(5)}, ${(r * Math.sin(a)).toFixed(5)})`);
  }
  return `const vec2 SP${n}[${n}] = vec2[](${pts.join(", ")});`;
}

const LAYER_FNS = TAPS.map(
  (n, i) => /* glsl */ `
float layer${i}(vec2 uv, mat2 R, vec4 mean, float kScale, float lodDelta) {
  if (u_on[${i}] < 0.5) {
    // 4-tap rotated-grid supersample when the penumbra is sub-2-texel: eliminates diagonal twig stair-steps
    vec2 tx = 0.42 * u_occTexel;
    float s = textureLod(u_occ, uv + vec2(tx.x, 0.35 * tx.y), u_lod[${i}])[${i}]
            + textureLod(u_occ, uv - vec2(tx.x, 0.35 * tx.y), u_lod[${i}])[${i}]
            + textureLod(u_occ, uv + vec2(-0.35 * tx.x, tx.y), u_lod[${i}])[${i}]
            + textureLod(u_occ, uv - vec2(-0.35 * tx.x, tx.y), u_lod[${i}])[${i}];
    return 0.25 * s;
  }
  float effFade = u_fade[${i}] * clamp(kScale, 0.65, 1.0);
  if (effFade > 0.99) return mean[${i}];
  float acc = 0.0, ws = 0.0;
  mat2 Ki = u_K[${i}] * kScale;
  if (u_an[${i}] > 0.5) {
    // grazing light: the disc lands as a long ellipse. Each tap is pre-filtered
    // over its own footprint (hardware anisotropic filtering), fine across the
    // plane of incidence and long along it, so the crisp sides survive.
    vec2 gmaj = u_gMaj[${i}] * kScale;
    vec2 gmin = u_gMin[${i}] * kScale;
    for (int k = 0; k < ${n}; k++) {
      vec2 u = R * SP${n}[k];
      float w = 1.0 - u_limbDark * (1.0 - sqrt(max(0.0, 1.0 - dot(u, u))));
      acc += w * textureGrad(u_occ, uv + Ki * u, gmaj, gmin)[${i}];
      ws += w;
    }
  } else {
    float l = max(0.0, u_lod[${i}] + lodDelta);
    for (int k = 0; k < ${n}; k++) {
      vec2 u = R * SP${n}[k];
      float w = 1.0 - u_limbDark * (1.0 - sqrt(max(0.0, 1.0 - dot(u, u))));
      acc += w * textureLod(u_occ, uv + Ki * u, l)[${i}];
      ws += w;
    }
  }
  return mix(acc / max(ws, 1e-4), mean[${i}], effFade);
}`,
).join("\n");

const LIGHT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_occ;
uniform sampler2D u_occCar;
uniform vec4 u_occRect;
uniform vec2 u_occTexel;
uniform vec4 u_viewRect;
uniform mat2 u_K[4];       // unit disc -> occlusion UV offset, per depth channel
uniform float u_lod[4];
uniform float u_on[4];
uniform float u_fade[4];   // kernel wider than the margin: fade to the channel's mean
uniform float u_an[4];     // 1: pre-filter anisotropically, over u_gMaj x u_gMin (occlusion UV)
uniform vec2 u_gMaj[4];
uniform vec2 u_gMin[4];
uniform vec4 u_layerOn;    // 0 if a channel stands beyond the lamp
uniform float u_key;       // 1 when the sun, glass reflection, or lamp casts shadows
uniform vec4 u_skyHide;
uniform vec2 u_skyR;       // sky kernel radius for channels 0, 1 (occlusion UV, x)
uniform vec2 u_skyLod;
uniform vec2 u_skyFar;     // 0..1: channel 0, 1 so far out that the sky sees only their mean
uniform float u_dome;      // share of the skylight from the bright patch
uniform vec3 u_domeTint;   // its colour against the rest of the sky
uniform float u_meter;     // 0..1: the eye meters on the shaded wall (open shade by day)
uniform float u_limbDark;
uniform vec4 u_glass;      // the sun's reflection: on, facade distance, edge softness (cell units), top (m above the eye)
uniform vec2 u_glassProj;  // its slope across the wall
uniform vec4 u_point;      // the lamp: wall x, y, D; w 1 when it is the key (inverse-square falloff)
uniform vec3 u_direct;
uniform vec3 u_sky;
uniform vec3 u_bounce;
uniform vec3 u_fill;
uniform vec3 u_albedo;
uniform vec3 u_tau;        // a leaf's transmittance
uniform float u_tauG;      // its green, what the occlusion target was written with
uniform vec3 u_glare;
uniform vec3 u_scotTint;
uniform vec3 u_mesopic;    // log10 cd/m^2 where the Purkinje shift starts, ends; its strength
uniform float u_lvScale;   // display-linear -> cd/m^2
uniform vec2 u_grade;      // the garden's grade: strength, and the lit wall's luminance
uniform float u_frame;
uniform int u_debug;
// a passing car
uniform float u_carOn;
uniform vec3 u_carPos;     // wall x, y, D
uniform vec2 u_carHead;    // heading in the ground plane (x, z)
uniform vec3 u_car;        // colour at the peak of the beam
uniform vec4 u_carPair;    // per channel: half the two headlights' shadow offset (occlusion UV, x)
uniform vec4 u_carLod;
// live Hamilton weather & human eye-focus clarity
uniform vec4 u_eye;        // foveal cursor uv.xy (0..1), strength (0..1), 0
uniform vec4 u_wx;         // cloudCover, fog, rain, snow
uniform vec4 u_wxP;        // weather clock (s), windDirX, storm, 0
uniform vec3 u_wxTint;     // luminance-neutral plaster atmospheric mood tint
in vec2 v_uv;
out vec4 o;
${TAPS.map(spiral).join("\n")}

float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
${LAYER_FNS}

// Optical lens caustic of a water bead on the room's windowpane: refracts light
// out of a soft dark annular shadow and focuses it into an organic lower crescent.
float dropLens(vec2 p, float r, float soft) {
  float yN = clamp(p.y / max(r, 1e-4), -1.2, 1.2);
  vec2 q = vec2(p.x * (1.0 + 0.20 * yN), p.y * 0.84);
  float d = length(q) / max(r, 1e-4);
  if (d > 2.4) return 0.0;
  float rim = exp(-pow((d - 0.84) / (0.40 + soft), 2.0));
  float body = smoothstep(1.38 + soft, 0.12, d);
  // curved crescent focus hugging the heavier lower belly (never a bullseye dot)
  vec2 cOff = vec2(0.08 * r, -0.36 * r);
  float dc = length((p - cOff) * vec2(0.82, 1.38)) / max(r * (0.50 + 0.42 * soft), 1e-4);
  float focus = exp(-dc * dc);
  return focus * 0.21 - rim * 0.125 - body * 0.032;
}

float rainCaustic(vec2 wall, float t, float rainAmt, float isNight, float windX) {
  float soft = mix(0.42, 0.13, isNight);
  float acc = 0.0;
  vec2 w = vec2(wall.x - wall.y * clamp(windX * 0.06, -0.08, 0.08), wall.y);

  // sparse slow-gliding window beads with organic stick-slip glass hesitation
  vec2 cs1 = vec2(0.28, 0.36);
  float col = floor(w.x / cs1.x);
  float hCol = h21(vec2(col, 13.7));
  float spd = 0.042 + 0.048 * hCol;
  float rawShift = t * spd + hCol * 19.3;
  float slip = rawShift + 0.13 * sin(rawShift * 6.2831853 + hCol * 11.0);
  float wy = w.y + slip * cs1.y;
  float row0 = floor(wy / cs1.y);
  for (int dr = -1; dr <= 1; dr++) {
    float row = row0 + float(dr);
    vec2 id = vec2(col, row);
    float h0 = h21(id + vec2(3.1, 7.3));
    if (h0 > 0.24 + 0.42 * rainAmt) continue;
    float h1 = h21(id + vec2(19.7, 2.9));
    float h2 = h21(id + vec2(5.4, 31.1));
    float cx = (col + 0.24 + 0.52 * h1 + 0.055 * sin(w.y * 7.5 + h2 * 6.2831853)) * cs1.x;
    float cy = (row + 0.25 + 0.50 * h2) * cs1.y - slip * cs1.y;
    float r = (0.018 + 0.015 * h1) * mix(0.95, 1.16, rainAmt);
    vec2 p = w - vec2(cx, cy);
    acc += dropLens(p, r, soft);
    // one faint off-axis lingering bead where the gliding drop passed
    float trailY = r * (2.1 + 1.1 * h2);
    float trailX = (h1 - 0.5) * r * 0.9;
    acc += 0.32 * dropLens(p - vec2(trailX, trailY), r * 0.48, soft + 0.14);
  }

  // softly defocused clinging window beads (broad bokeh lenses, never pinprick bubbles)
  vec2 cs2 = vec2(0.18, 0.20);
  vec2 g2 = floor(w / cs2);
  for (int dy = -1; dy <= 1; dy++) {
    vec2 id = g2 + vec2(0.0, float(dy));
    float h0 = h21(id + vec2(41.3, 17.9));
    if (h0 > 0.18 + 0.40 * rainAmt) continue;
    float h1 = h21(id + vec2(7.7, 53.1));
    float h2 = h21(id + vec2(29.3, 11.7));
    float cycle = 0.5 + 0.5 * sin(t * (0.20 + 0.26 * h1) + h2 * 6.2831853);
    float creep = mod(t * (0.006 + 0.008 * h2) + h1, 1.0);
    vec2 c = (id + vec2(0.24 + 0.52 * h1, 0.78 - 0.56 * creep)) * cs2;
    float r = (0.013 + 0.011 * h2) * (0.76 + 0.32 * cycle);
    float fade = smoothstep(0.0, 0.20, creep) * (1.0 - smoothstep(0.80, 1.0, creep));
    acc += 0.46 * fade * dropLens(w - c, r, soft + 0.18);
  }

  float gain = mix(0.68, 1.12, isNight) * smoothstep(0.05, 0.65, rainAmt);
  return clamp(acc * gain, -0.22, 0.26);
}

// Ultra-soft out-of-focus snow flurry shadows drifting lazily across the winter wall.
float snowShadow(vec2 wall, float t, float snowAmt, float windX) {
  float acc = 0.0;
  float wx = clamp(windX, -1.0, 1.0);
  {
    vec2 cs = vec2(0.22, 0.24);
    vec2 p = wall + vec2(-t * (0.045 + 0.095 * wx), t * 0.145);
    vec2 g = floor(p / cs);
    for (int dx = -1; dx <= 1; dx++) {
      for (int dy = -1; dy <= 1; dy++) {
        vec2 id = g + vec2(float(dx), float(dy));
        float h0 = h21(id + vec2(11.3, 27.1));
        if (h0 > 0.26 + 0.44 * snowAmt) continue;
        float h1 = h21(id + vec2(53.7, 7.9));
        float h2 = h21(id + vec2(17.1, 83.3));
        float flutter = 0.028 * sin(t * (0.95 + 0.65 * h1) + h2 * 6.2831853);
        vec2 c = (id + vec2(0.2 + 0.6 * h1, 0.2 + 0.6 * h2)) * cs + vec2(flutter, 0.0);
        float r = 0.024 + 0.018 * h2;
        float d2 = dot(p - c, p - c) / (r * r);
        acc += 0.105 * exp(-d2 * 1.40);
      }
    }
  }
  {
    vec2 cs = vec2(0.32, 0.34);
    vec2 p = wall + vec2(-t * (0.025 + 0.065 * wx), t * 0.095);
    vec2 g = floor(p / cs);
    for (int dx = -1; dx <= 1; dx++) {
      for (int dy = -1; dy <= 1; dy++) {
        vec2 id = g + vec2(float(dx), float(dy));
        float h0 = h21(id + vec2(67.9, 13.3));
        if (h0 > 0.28 + 0.42 * snowAmt) continue;
        float h1 = h21(id + vec2(23.1, 41.7));
        float h2 = h21(id + vec2(89.3, 3.7));
        float flutter = 0.036 * sin(t * (0.72 + 0.48 * h1) + h2 * 6.2831853);
        vec2 c = (id + vec2(0.2 + 0.6 * h1, 0.2 + 0.6 * h2)) * cs + vec2(flutter, 0.0);
        float r = 0.044 + 0.024 * h1;
        float d2 = dot(p - c, p - c) / (r * r);
        acc += 0.072 * exp(-d2 * 1.20);
      }
    }
  }
  return clamp(acc * smoothstep(0.05, 0.65, snowAmt), 0.0, 0.22);
}

// the glazed curtain wall across the road: vision glass reflects full, dark-backed
// spandrel glass still reflects from its outer surface (~55%), narrow mullions less
float panes(vec2 wall) {
  vec2 F = wall + u_glass.y * u_glassProj;
  vec2 f = fract(F / vec2(${GLASS.cell[0]}, ${GLASS.cell[1]}) + vec2(0.0, -0.25));
  float e = u_glass.z;
  vec2 m = smoothstep(vec2(0.06, 0.11) - e, vec2(0.06, 0.11) + e, f) * (1.0 - smoothstep(vec2(0.94, 0.89) - e, vec2(0.94, 0.89) + e, f));
  float mull = smoothstep(0.014 - e, 0.014 + e, abs(f.x - 0.5));
  float facade = mix(0.54, 1.0, m.x * m.y) * mix(0.32, 1.0, mull);
  return facade * (1.0 - smoothstep(u_glass.w - 1.5, u_glass.w, F.y));
}

// light through a depth channel: one leaf passes u_tau, two about its square
vec3 pass(float o) { return clamp(1.0 - o * (1.0 - u_tau) / (1.0 - u_tauG), 0.0, 1.0); }

float vn2(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y);
}
vec3 shoulder(vec3 c) { return mix(c, 0.78 + 0.22 * (1.0 - exp(-(c - 0.78) / 0.22)), step(0.78, c)); }
vec3 srgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec2 wall = u_viewRect.xy + v_uv * u_viewRect.zw;
  vec2 uv = (wall - u_occRect.xy) / u_occRect.zw;
  // fixed random turn of the spiral per pixel: no rings, no crawling, no pattern
  float a = h21(gl_FragCoord.xy * 1.37 + 11.0) * 6.2831853;
  mat2 R = mat2(cos(a), sin(a), -sin(a), cos(a));

  // organic wide aspect-corrected foveal focus field (C2 quintic falloff: zero ring edge)
  float eyeFocus = 0.0;
  float kScale = 1.0;
  float lodDelta = 0.0;
  if (u_eye.z > 0.001) {
    float minDim = min(u_viewRect.z, u_viewRect.w);
    vec2 dv = (v_uv - u_eye.xy) * (u_viewRect.zw / minDim);
    float d = length(dv);
    float sf = clamp((d - 0.06) / 0.38, 0.0, 1.0);
    float f = 1.0 - sf * sf * sf * (sf * (sf * 6.0 - 15.0) + 10.0);
    eyeFocus = f * u_eye.z;
    kScale = mix(1.0, mix(1.12, 0.48, f), u_eye.z);
    lodDelta = log2(kScale);
  }

  vec4 mean = textureLod(u_occ, vec2(0.5), 16.0);
  vec4 occ = u_key > 0.5
    ? vec4(
        layer0(uv, R, mean, kScale, lodDelta),
        layer1(uv, R, mean, kScale, lodDelta),
        layer2(uv, R, mean, kScale, lodDelta),
        layer3(uv, R, mean, kScale, lodDelta)
      )
    : vec4(1.0);
  occ *= u_layerOn;
  if (u_debug > 0) {
    vec4 raw = textureLod(u_occ, uv, 0.0);
    float v = u_debug < 5 ? raw[u_debug - 1] : occ[min(u_debug - 5, 3)];
    o = vec4(vec3(1.0 - v), 1.0);
    if (u_debug == 9) o = vec4(pass(occ.x) * pass(occ.y) * pass(occ.z) * pass(occ.w), 1.0);
    return;
  }
  vec3 T = pass(occ.x) * pass(occ.y) * pass(occ.z) * pass(occ.w);
  float fall = 1.0;
  if (u_glass.x > 0.5) fall = panes(wall);
  if (u_point.w > 0.5) {
    vec3 d = vec3(u_point.xy - wall, u_point.z);
    vec3 d0 = u_point.xyz;
    fall = pow(dot(d0, d0) / dot(d, d), 1.5);
  }

  // the sky is a source the size of half the world: a near limb hides a broad
  // soft patch of it, the far crown dims it evenly
  vec2 sky = vec2(0.0);
  for (int k = 0; k < 7; k++) {
    float ang = float(k) * 1.0471976 + 0.4;
    vec2 d = k == 6 ? vec2(0.0) : vec2(cos(ang), sin(ang) * u_occRect.z / u_occRect.w) * 0.75;
    sky.x += textureLod(u_occ, uv + d * u_skyR.x, u_skyLod.x).x;
    sky.y += textureLod(u_occ, uv + d * u_skyR.y, u_skyLod.y).y;
  }
  sky = mix(sky / 7.0, mean.xy, u_skyFar);
  vec4 hd = u_skyHide * vec4(sky, mean.zw);
  vec4 hu = u_skyHide * mean;
  float visD = (1.0 - hd.x) * (1.0 - hd.y) * (1.0 - hd.z) * (1.0 - hd.w);
  float visU = (1.0 - hu.x) * (1.0 - hu.y) * (1.0 - hu.z) * (1.0 - hu.w);
  float skyVis = mix(visU, visD, u_dome);
  float up = v_uv.y;
  float tLum = dot(T, vec3(0.2126, 0.7152, 0.0722));
  // delicate warm translucent sunlit-edge scatter where direct sun grazes maple leaf margins
  float rim = 4.0 * tLum * (1.0 - tLum);
  float ovSun = 1.0 - 0.85 * smoothstep(0.22, 0.94, u_wx.x);
  vec3 sunEdge = u_direct * vec3(1.12, 0.96, 0.54) * (0.045 * rim * rim * fall * (1.0 - u_point.w) * ovSun);
  vec3 skyE = u_sky * ((1.0 - u_dome) * visU + u_dome * visD * u_domeTint);
  vec3 E = u_direct * T * fall + sunEdge + skyE * (1.06 - 0.14 * up) + u_bounce * (1.12 - 0.24 * up) + u_fill * (1.4 - skyVis);
  // in soft light (open shade, a sun too faint against the sky to cast much)
  // the eye settles on the wall as it is, crown and all, not on a sunlit
  // patch: the crown's even dimming lifts back out and the wall reads pale
  if (u_meter > 0.0) {
    const vec3 W = vec3(0.2126, 0.7152, 0.0722);
    vec3 skyC = u_sky * ((1.0 - u_dome) + u_dome * u_domeTint) * 0.99;
    float tm = dot(pass(mean.x) * pass(mean.y) * pass(mean.z) * pass(mean.w), W);
    float bare = dot(u_direct + skyC + u_bounce + u_fill * 0.4, W);
    float seen = dot(u_direct * tm + skyC * visU + u_bounce + u_fill * (1.4 - visU), W);
    E *= mix(1.0, bare / max(seen, 1e-5), u_meter);
  }

  // windowpane raindrop optical caustics (zero cost when dry)
  if (u_wx.z > 0.005) {
    float rc = rainCaustic(wall, u_wxP.x, u_wx.z, u_point.w, u_wxP.y);
    float mask = mix(0.28, 1.0, tLum) * (0.5 + 0.5 * clamp(fall, 0.0, 1.35));
    E *= max(0.72, 1.0 + rc * mask);
  }
  // soft out-of-focus drifting snow flurry shadows (zero cost when not snowing)
  if (u_wx.w > 0.005) {
    float sc = snowShadow(wall, u_wxP.x, u_wx.w, u_wxP.y);
    float mask = mix(0.26, 1.0, tLum);
    E *= 1.0 - sc * mask;
  }

  // a car's headlights: a soft lobe about its heading, the two lamps' shadows across all 4 depth channels
  if (u_carOn > 0.5) {
    vec3 toW = vec3(wall - u_carPos.xy, -u_carPos.z);
    float dist = length(toW);
    vec2 hz = normalize(toW.xz);
    float th = acos(clamp(dot(hz, u_carHead), -1.0, 1.0));
    float lobe = exp(-th * th / 0.06);
    float vert = mix(1.0, 0.35, smoothstep(-0.02, 0.06, toW.y / dist));
    float Ec = lobe * vert * pow(u_carPos.z / dist, 3.0);
    vec3 Tc = vec3(1.0);
    for (int i = 0; i < 4; i++) {
      vec2 off = vec2(u_carPair[i], 0.0);
      float oc = 0.5 * (textureLod(u_occCar, uv + off, u_carLod[i])[i] + textureLod(u_occCar, uv - off, u_carLod[i])[i]);
      Tc *= pass(oc);
    }
    E += u_car * Tc * Ec;
  }

  // tactile matte limewash plaster: broad trowel movement + fine mineral micro-grain,
  // caught most subtly where direct sunlight grazes the wall
  float trowel = 0.030 * (vn2(wall * vec2(7.5, 10.5)) - 0.5)
               + 0.020 * (vn2(wall * 26.0 + 7.0) - 0.5)
               + 0.015 * (vn2(wall * 82.0 + 19.3) - 0.5);
  float plaster = 1.0 + trowel * (0.72 + 0.48 * tLum);
  vec3 c = u_albedo * u_wxTint * plaster * E;

  // whisper-subtle warm optical clarity micro-contrast at the fovea (zero spotlight halo)
  if (eyeFocus > 0.001) {
    float clar = 0.042 * eyeFocus;
    vec3 darkLift = vec3(1.0 - clar * 0.72);
    vec3 lightLift = vec3(1.0 + clar * 0.96, 1.0 + clar * 0.80, 1.0 + clar * 0.45);
    c *= mix(darkLift, lightLift, smoothstep(0.14, 0.86, tLum));
  }

  // lens falloff (cos^4 over a ~35 deg field)
  vec2 vc = (v_uv - 0.5) * vec2(1.0, u_viewRect.w / u_viewRect.z);
  float th = length(vc) * 0.62;
  float cth = cos(th);
  c *= mix(1.0, cth * cth * cth * cth, 0.85);

  // the eye: Purkinje where this bit of wall is dim, veiling glare, soft shoulder
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float lg = log(max(y * u_lvScale, 1e-7)) * 0.4342945;
  float scot = u_mesopic.z * smoothstep(0.0, 1.0, (u_mesopic.x - lg) / (u_mesopic.x - u_mesopic.y));
  c = mix(c, u_scotTint * y, scot);
  vec3 wxGlare = u_glare + vec3(0.014, 0.016, 0.018) * u_wx.y * (1.0 - u_point.w);
  c = shoulder(c * 0.985 + wxGlare);
  if (u_grade.x > 0.0) {
    float Y = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec3 chroma = mix(vec3(${GARDEN_GRADE.dark.join(", ")}), vec3(${GARDEN_GRADE.light.join(", ")}), smoothstep(0.1, 0.9, Y / u_grade.y));
    c = mix(c, chroma * Y, u_grade.x);
  }

  vec3 s = srgb(c);
  float g = h21(gl_FragCoord.xy + vec2(u_frame * 17.0, u_frame * 7.0)) - 0.5;
  s += g * (0.01 + 0.035 * scot) * (0.35 + s * (1.0 - s) * 2.6);
  o = vec4(s, 1.0);
}
`;

// dust motes in sunbeams, or slow out-of-focus snow flurries drifting in the wind
const MOTE_VS = /* glsl */ `#version 300 es
precision highp float;
${WIND_NOISE_GLSL}
uniform sampler2D u_occ;
uniform vec4 u_occRect;
uniform vec4 u_viewRect;
uniform vec2 u_proj;
uniform vec3 u_mote;
uniform float u_px;
uniform float u_nearD;
uniform float u_snow;
uniform vec4 u_gust;
uniform vec4 u_gustP;
out vec3 v_col;
vec3 h3(float n) { return fract(sin(vec3(n * 12.9898, n * 78.233, n * 37.719)) * 43758.5453); }
void main() {
  float id = float(gl_VertexID);
  vec3 h = h3(id + 1.0);
  vec3 h2 = h3(id + 91.0);
  vec2 span = u_viewRect.zw + 0.3;
  float t = u_time;
  float x;
  float y;
  float d;
  if (u_snow > 0.05) {
    float wx = clamp(u_wind.z, -1.0, 1.0);
    x = h.x * span.x + t * (0.032 + 0.068 * h2.x) * (0.35 * sign(wx + 0.001) + 0.85 * wx) + 0.055 * sin(t * (0.75 + 0.55 * h2.z) + id * 4.1);
    y = h.y * span.y - t * (0.072 + 0.078 * h2.y) + 0.025 * fbm3(t * 0.12 + id * 5.3);
    d = 0.18 + 0.78 * h.z;
  } else {
    float wv = wind(vec3(0.0, h.y, 0.4));
    x = h.x * span.x + t * (0.015 + 0.02 * h2.x) * wv + 0.05 * fbm3(t * 0.11 + id * 3.7);
    y = h.y * span.y + t * (0.004 + 0.004 * h2.y) + 0.04 * fbm3(t * 0.09 + id * 5.3);
    d = 0.15 + 0.75 * h.z + 0.05 * fbm3(t * 0.07 + id);
  }
  vec2 p = mod(vec2(x, y), span) - 0.5 * span;
  if (u_gustP.x > 0.001) {
    vec2 dp = p - u_gust.xy;
    p += u_gust.zw * (0.06 * u_gustP.x * exp(-dot(dp, dp) / 0.32));
  }
  vec2 foot = p - d * u_proj;
  vec4 oc = textureLod(u_occ, (foot - u_occRect.xy) / u_occRect.zw, 1.0);
  float T = (d < u_nearD ? 1.0 - oc.x : 1.0) * (1.0 - oc.y) * (1.0 - oc.z) * (1.0 - oc.w);
  if (u_snow > 0.05) {
    v_col = u_mote * mix(0.45, 1.0, T) * (0.45 + 0.55 * h2.x);
    gl_PointSize = (7.0 + 21.0 * d) * u_px / 350.0;
  } else {
    float glint = 0.55 + 0.45 * fbm3(t * (0.7 + h2.z) + id * 13.0);
    v_col = u_mote * T * T * glint * (0.5 + h2.x);
    gl_PointSize = (2.0 + 5.0 * d) * u_px / 350.0;
  }
  gl_Position = vec4(p / (0.5 * u_viewRect.zw), 0.0, 1.0);
}
`;

const MOTE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform float u_snow;
in vec3 v_col;
out vec4 o;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r = dot(q, q);
  if (r > 1.0) discard;
  float a = u_snow > 0.05 ? exp(-r * 2.15) * smoothstep(1.0, 0.05, r) : smoothstep(1.0, 0.55, r);
  o = vec4(v_col * a, 1.0);
}
`;

function compile(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const make = (type: number, src: string) => {
    const s = gl.createShader(type) as WebGLShader;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const p = gl.createProgram() as WebGLProgram;
  const v = make(gl.VERTEX_SHADER, vs);
  const f = make(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = `${gl.getShaderInfoLog(v) ?? ""}\n${gl.getShaderInfoLog(f) ?? ""}\n${gl.getProgramInfoLog(p) ?? ""}`;
    throw new Error(`dappled: shader failed\n${log}`);
  }
  gl.deleteShader(v);
  gl.deleteShader(f);
  return p;
}

/** uniform locations, looked up once */
function locs<T extends string>(gl: WebGL2RenderingContext, p: WebGLProgram, names: readonly T[]) {
  return Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)])) as Record<T, WebGLUniformLocation | null>;
}

const OCC_U = ["u_time", "u_wind", "u_proj", "u_point", "u_ptW", "u_occRect", "u_texel", "u_atlas", "u_k", "u_logDepth", "u_penJ", "u_penD", "u_depths", "u_chanOn", "u_treePos", "u_treeX", "u_treeSeed", "u_treeClear", "u_splitVar", "u_gust", "u_gustP"] as const;
const BIRD_U = ["u_proj", "u_occRect", "u_bird", "u_birdB"] as const;
const LIGHT_U = [
  "u_occ", "u_occCar", "u_occRect", "u_occTexel", "u_viewRect", "u_K", "u_lod", "u_on", "u_fade", "u_an", "u_gMaj", "u_gMin", "u_layerOn", "u_key", "u_skyHide",
  "u_skyR", "u_skyLod", "u_skyFar", "u_dome", "u_domeTint", "u_meter", "u_limbDark", "u_glass", "u_glassProj",
  "u_point", "u_direct", "u_sky", "u_bounce", "u_fill", "u_albedo", "u_tau", "u_tauG", "u_glare", "u_scotTint",
  "u_mesopic", "u_lvScale", "u_grade", "u_frame", "u_debug", "u_carOn", "u_carPos", "u_carHead", "u_car", "u_carPair", "u_carLod",
  "u_eye", "u_wx", "u_wxP", "u_wxTint",
] as const;
const MOTE_U = ["u_time", "u_wind", "u_occ", "u_occRect", "u_viewRect", "u_proj", "u_mote", "u_px", "u_nearD", "u_snow", "u_gust", "u_gustP"] as const;

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const lum = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** a few seeded uniforms for event k of a kind */
function eventRand(kind: number, k: number) {
  let a = (Math.imul(k, 0x9e3779b1) ^ Math.imul(kind + 1, 0x85ebca6b)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Birds: in any 40 s, a 35% chance of one crossing (so one every ~2 min),
 * sometimes two or three together: small birds 3-9 m out from the wall,
 * 5-11 m/s, mostly along it.
 */
function birdSlot(t: number, forced: boolean) {
  const SLOT = forced ? 6 : 40;
  const k = Math.floor(t / SLOT);
  const R = eventRand(1, k);
  if (!forced && R() > 0.35) return null;
  const start = k * SLOT + (forced ? 1 : R() * (SLOT - 4));
  return { start, R: eventRand(11, k) };
}

/** Cars: in any 50 s, a 55% chance of one turning in across the road (one every ~90 s) */
function carSlot(t: number, forced: boolean) {
  const SLOT = forced ? 8 : 50;
  const k = Math.floor(t / SLOT);
  const R = eventRand(2, k);
  if (!forced && R() > 0.55) return null;
  const start = k * SLOT + (forced ? 1 : R() * (SLOT - 6));
  return { start, R: eventRand(22, k) };
}

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Builds the WebGL2 scene across short macrotasks (shader compile -> buffers/atlas)
 * so startup never stalls the pencil sketch or causes a >50 ms long task.
 */
export async function createSceneAsync(
  canvas: HTMLCanvasElement,
  opts: SceneOptions,
  isDead?: () => boolean,
): Promise<Scene | null> {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: "low-power",
  });
  if (!gl || gl.isContextLost()) return null;

  let leafProg: WebGLProgram, twigProg: WebGLProgram, birdProg: WebGLProgram, lightProg: WebGLProgram, moteProg: WebGLProgram;
  try {
    leafProg = compile(gl, LEAF_VS, LEAF_FS);
    twigProg = compile(gl, TWIG_VS, TWIG_FS);
    birdProg = compile(gl, BIRD_VS, BIRD_FS);
    await yieldTask();
    if (isDead?.() || gl.isContextLost()) {
      for (const p of [leafProg, twigProg, birdProg]) gl.deleteProgram(p);
      return null;
    }
    lightProg = compile(gl, QUAD_VS, LIGHT_FS);
    moteProg = compile(gl, MOTE_VS, MOTE_FS);
  } catch (e) {
    console.warn(e);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }
  await yieldTask();
  if (isDead?.() || gl.isContextLost()) {
    for (const p of [leafProg, twigProg, birdProg, lightProg, moteProg]) gl.deleteProgram(p);
    return null;
  }
  return finishScene(canvas, gl, { leafProg, twigProg, birdProg, lightProg, moteProg }, opts);
}

export function createScene(canvas: HTMLCanvasElement, opts: SceneOptions): Scene | null {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: "low-power",
  });
  if (!gl || gl.isContextLost()) return null;

  let leafProg: WebGLProgram, twigProg: WebGLProgram, birdProg: WebGLProgram, lightProg: WebGLProgram, moteProg: WebGLProgram;
  try {
    leafProg = compile(gl, LEAF_VS, LEAF_FS);
    twigProg = compile(gl, TWIG_VS, TWIG_FS);
    birdProg = compile(gl, BIRD_VS, BIRD_FS);
    lightProg = compile(gl, QUAD_VS, LIGHT_FS);
    moteProg = compile(gl, MOTE_VS, MOTE_FS);
  } catch (e) {
    console.warn(e);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }
  return finishScene(canvas, gl, { leafProg, twigProg, birdProg, lightProg, moteProg }, opts);
}

function finishScene(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  progs: { leafProg: WebGLProgram; twigProg: WebGLProgram; birdProg: WebGLProgram; lightProg: WebGLProgram; moteProg: WebGLProgram },
  opts: SceneOptions,
): Scene {
  const { leafProg, twigProg, birdProg, lightProg, moteProg } = progs;
  const uLeaf = locs(gl, leafProg, OCC_U);
  const uTwig = locs(gl, twigProg, OCC_U);
  const uBird = locs(gl, birdProg, BIRD_U);
  const uLight = locs(gl, lightProg, LIGHT_U);
  const uMote = locs(gl, moteProg, MOTE_U);

  const tone = opts.tone;
  const spec = TONES[tone];
  const canopy = opts.canopy ?? buildCanopy(CANOPY[tone]);
  const depths = canopy.depths;
  const depthsArr = new Float32Array(depths);
  const logDepths = new Float32Array(depths.map((d) => Math.log(d)));
  const lamp = lampPos(tone);

  // geometry: one shared VBO per kind, and one tiny VAO per grown tree archetype
  // pointing at its instance range so culling draws any street placement with zero copies
  const instancedTemplates = (corners: number[], data: Float32Array, ranges: { start: number; count: number }[]) => {
    const cb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.STATIC_DRAW);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, ib);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const vaos = ranges.map(({ start, count }) => {
      const vao = gl.createVertexArray() as WebGLVertexArrayObject;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, cb);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, ib);
      const baseOff = start * STRIDE * 4;
      for (let i = 0; i < STRIDE / 4; i++) {
        gl.enableVertexAttribArray(i + 1);
        gl.vertexAttribPointer(i + 1, 4, gl.FLOAT, false, STRIDE * 4, baseOff + i * 16);
        gl.vertexAttribDivisor(i + 1, 1);
      }
      gl.bindVertexArray(null);
      return { vao, count };
    });
    return { vaos, buffers: [cb, ib], verts: corners.length / 2 };
  };
  const leafStrip: number[] = [];
  for (let j = 0; j <= LEAF_SEGS; j++) leafStrip.push(-0.5, j / LEAF_SEGS, 0.5, j / LEAF_SEGS);
  const leaves = instancedTemplates(
    leafStrip,
    canopy.leaves,
    canopy.templates.map((t) => ({ start: t.leafStart, count: t.leafCount })),
  );
  // capsule quad: x in [0, 1] along segment, y in [-1, 1] across radius + AA margin
  const twigs = instancedTemplates(
    [0, -1, 0, 1, 1, -1, 1, 1],
    canopy.twigs,
    canopy.templates.map((t) => ({ start: t.twigStart, count: t.twigCount })),
  );
  const birdVao = gl.createVertexArray() as WebGLVertexArrayObject;
  const birdBuf = gl.createBuffer();
  gl.bindVertexArray(birdVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, birdBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  const quadVao = gl.createVertexArray();

  // leaf silhouettes
  const atlas = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, atlas);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawAtlas());
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  // occlusion targets (sized in resize): the key light's, and a passing car's
  const occ = gl.createTexture();
  const fbo = gl.createFramebuffer();
  const occCar = gl.createTexture();
  const fboCar = gl.createFramebuffer();
  let occW = 0;
  let occH = 0;
  let viewW = VIEW;
  let viewH = VIEW * 0.625;
  const rect = new Float32Array([0, 0, 1, 1]);
  let texel = 1;

  // grazing light's long kernels: without it they keep the isotropic pre-filter
  const anisoExt = gl.getExtension("EXT_texture_filter_anisotropic");
  const anisoMax = anisoExt ? Math.min(ANISO, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) : 1;

  const target = (tex: WebGLTexture | null, fb: WebGLFramebuffer | null, aniso: number) => {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const levels = Math.floor(Math.log2(Math.max(occW, occH))) + 1;
    for (let l = 0, lw = occW, lh = occH; l < levels; l++, lw = Math.max(1, lw >> 1), lh = Math.max(1, lh >> 1)) {
      gl.texImage2D(gl.TEXTURE_2D, l, gl.RGBA8, lw, lh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    if (anisoExt && aniso > 1) gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, aniso);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  // ---- constant uniforms, set once (and again on resize)
  const instances = canopy.instances;
  const visKey = new Uint8Array(instances.length);
  const visCar = new Uint8Array(instances.length);

  // Project each tree crown's bounding sphere and tight quadrant sub-boxes along
  // the light direction onto the wall plane z = 0 and test against the occlusion
  // rect (view + penumbra margin). Recomputed only on sun/resize update (or car sweep).
  const boxHitsRect = (
    min: [number, number, number],
    max: [number, number, number],
    rx0: number,
    ry0: number,
    rx1: number,
    ry1: number,
    px: number,
    py: number,
    lx: number,
    ly: number,
    D: number,
    minD: number,
    w: number,
  ) => {
    if (w < 0.01) {
      const zLo = Math.max(0.06, min[2]);
      const zHi = Math.max(0.06, max[2]);
      const x0 = px >= 0 ? min[0] - zHi * px : min[0] - zLo * px;
      const x1 = px >= 0 ? max[0] - zLo * px : max[0] - zHi * px;
      const y0 = py >= 0 ? min[1] - zHi * py : min[1] - zLo * py;
      const y1 = py >= 0 ? max[1] - zLo * py : max[1] - zHi * py;
      return x1 >= rx0 && x0 <= rx1 && y1 >= ry0 && y0 <= ry1;
    }
    if (w > 0.99 && min[2] >= D - 0.85) return false;
    const zLo = Math.max(0.06, min[2]);
    const zHi = w > 0.99 ? Math.min(max[2], D - 0.85) : Math.max(0.06, max[2]);
    if (zHi < zLo) return false;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let cx = 0; cx < 2; cx++) {
      const x = cx ? max[0] : min[0];
      for (let cy = 0; cy < 2; cy++) {
        const y = cy ? max[1] : min[1];
        for (let cz = 0; cz < 2; cz++) {
          const z = cz ? zHi : zLo;
          const mag = D / Math.max(D - z, minD);
          const qx = (x - z * px) * (1 - w) + (lx + (x - lx) * mag) * w;
          const qy = (y - z * py) * (1 - w) + (ly + (y - ly) * mag) * w;
          if (qx < x0) x0 = qx;
          if (qx > x1) x1 = qx;
          if (qy < y0) y0 = qy;
          if (qy > y1) y1 = qy;
        }
      }
    }
    return x1 >= rx0 && x0 <= rx1 && y1 >= ry0 && y0 <= ry1;
  };

  const cullTrees = (mask: Uint8Array, pr: Float32Array, pt: Float32Array, w: number) => {
    const rx0 = rect[0];
    const ry0 = rect[1];
    const rx1 = rx0 + rect[2];
    const ry1 = ry0 + rect[3];
    const px = pr[0];
    const py = pr[1];
    const lx = pt[0];
    const ly = pt[1];
    const D = pt[2];
    const minD = 0.1 * D;
    const parOnly = w < 0.01;
    const sxSph = Math.hypot(1, px);
    const sySph = Math.hypot(1, py);

    for (let i = 0; i < instances.length; i++) {
      const inst = instances[i];
      if (parOnly) {
        const { center, radius } = inst;
        const cx = center[0] - center[2] * px;
        const cy = center[1] - center[2] * py;
        if (cx + radius * sxSph < rx0 || cx - radius * sxSph > rx1 || cy + radius * sySph < ry0 || cy - radius * sySph > ry1) {
          mask[i] = 0;
          continue;
        }
      }
      let hit = 0;
      for (let q = 0; q < inst.quads.length; q++) {
        const qb = inst.quads[q];
        if (boxHitsRect(qb.min, qb.max, rx0, ry0, rx1, ry1, px, py, lx, ly, D, minD, w)) {
          hit = 1;
          break;
        }
      }
      mask[i] = hit;
    }
  };

  const setStatic = () => {
    for (const [prog, u] of [
      [leafProg, uLeaf],
      [twigProg, uTwig],
    ] as const) {
      gl.useProgram(prog);
      gl.uniform4fv(u.u_occRect, rect);
      gl.uniform1f(u.u_texel, texel);
      gl.uniform1i(u.u_atlas, 0);
      gl.uniform1f(u.u_k, 1 - spec.leaf[1]);
      gl.uniform4fv(u.u_logDepth, logDepths);
      gl.uniform4fv(u.u_depths, depthsArr);
    }
    gl.useProgram(birdProg);
    gl.uniform4fv(uBird.u_occRect, rect);
    gl.useProgram(lightProg);
    gl.uniform1i(uLight.u_occ, 0);
    gl.uniform1i(uLight.u_occCar, 1);
    gl.uniform4fv(uLight.u_occRect, rect);
    gl.uniform2f(uLight.u_occTexel, 1 / occW, 1 / occH);
    gl.uniform4f(uLight.u_viewRect, -viewW / 2, -viewH / 2, viewW, viewH);
    gl.uniform3fv(uLight.u_albedo, spec.albedo);
    gl.uniform3fv(uLight.u_tau, spec.leaf);
    gl.uniform1f(uLight.u_tauG, spec.leaf[1]);
    gl.uniform3fv(uLight.u_glare, GLARE[tone]);
    gl.uniform3fv(uLight.u_scotTint, SCOTOPIC_TINT);
    gl.uniform3fv(uLight.u_mesopic, MESOPIC);
    gl.uniform1i(uLight.u_debug, opts.debug ?? 0);
    gl.useProgram(moteProg);
    gl.uniform1i(uMote.u_occ, 0);
    gl.uniform4fv(uMote.u_occRect, rect);
    gl.uniform4f(uMote.u_viewRect, -viewW / 2, -viewH / 2, viewW, viewH);
    gl.uniform1f(uMote.u_px, canvas.width / viewW);
    gl.uniform1f(uMote.u_nearD, depths[0]);
  };

  const allocate = (w: number, h: number) => {
    canvas.width = w;
    canvas.height = h;
    viewW = Math.min(VIEW_MAX, Math.sqrt((VIEW_AREA * w) / h));
    viewH = (viewW * h) / w;
    const ppm = w / viewW;
    occW = Math.round((viewW + 2 * MARGIN) * ppm);
    occH = Math.round((viewH + 2 * MARGIN) * ppm);
    rect.set([-viewW / 2 - MARGIN, -viewH / 2 - MARGIN, viewW + 2 * MARGIN, viewH + 2 * MARGIN]);
    texel = rect[2] / occW;
    target(occ, fbo, anisoMax);
    target(occCar, fboCar, 1);
    setStatic();
    lightDirty = true;
  };

  // ---- live Hamilton weather state (smoothly damped over ~1.2 s when live data arrives)
  type WxState = {
    cloudCover: number;
    fog: number;
    rain: number;
    snow: number;
    storm: number;
    windAmp: number;
    gustBoost: number;
    phaseSpeed: number;
    windDirX: number;
    windDirZ: number;
  };
  const wxFromPlace = (p?: PlaceWeather): WxState => {
    if (!p) {
      return {
        cloudCover: CLEAR_SKY_WEATHER.cloudCover,
        fog: CLEAR_SKY_WEATHER.fog,
        rain: CLEAR_SKY_WEATHER.rain,
        snow: CLEAR_SKY_WEATHER.snow,
        storm: CLEAR_SKY_WEATHER.storm,
        windAmp: 1.0,
        gustBoost: 1.0,
        phaseSpeed: 1.0,
        windDirX: 0.94,
        windDirZ: -0.34,
      };
    }
    const mph = Math.max(0, p.windMph);
    const gust = Math.max(mph, p.gustMph);
    const gustDelta = Math.max(0, gust - mph);
    // calm 0-5 mph (0.45-0.70x), moderate 6-15 mph (0.70-1.32x), breezy/windy 16-35+ mph (1.32-2.05x)
    const windAmp =
      mph <= 5
        ? 0.45 + (mph / 5) * 0.25
        : mph <= 15
          ? 0.7 + ((mph - 5) / 10) * 0.62
          : Math.min(2.05, 1.32 + Math.min(1, (mph - 15) / 20) * 0.73);
    const phaseSpeed =
      mph <= 5
        ? 0.66 + (mph / 5) * 0.18
        : mph <= 15
          ? 0.84 + ((mph - 5) / 10) * 0.36
          : Math.min(1.56, 1.2 + Math.min(1, (mph - 15) / 20) * 0.36);
    const gustBoost = Math.min(1.85, windAmp * 0.86 + Math.min(0.65, gustDelta * 0.04));
    // meteorological windDeg is "from"; air travels toward windDeg + 180 deg
    const rad = (((p.windDeg + 180) % 360) - WALL_AZ) * (Math.PI / 180);
    return {
      cloudCover: p.cloudCover,
      fog: p.fog,
      rain: p.rain,
      snow: p.snow,
      storm: p.storm,
      windAmp,
      gustBoost,
      phaseSpeed,
      windDirX: -Math.sin(rad),
      windDirZ: Math.cos(rad),
    };
  };
  const wx: WxState = wxFromPlace(opts.weather);
  let wxTarget: WxState = { ...wx };
  let wxTransitioning = false;
  const wxSky: SkyWeather = {
    cloudCover: wx.cloudCover,
    fog: wx.fog,
    rain: wx.rain,
    snow: wx.snow,
    storm: wx.storm,
    cloudBreath: 0,
  };
  let cloudBreath = 0;
  let lastBreathNow = 0;

  // ---- the light, recomputed twice a second (every frame when ?speed is up or the day is run by hand)
  const dayRun = createDayRun(tone);
  let light: Light | null = null;
  let lightClock = -Infinity;
  let lightDirty = true;
  const proj = new Float32Array(2);
  const point = new Float32Array(4);
  let ptW = 0;

  // reusable scratch arrays (zero per-frame heap allocations)
  const K = new Float32Array(16);
  const lod = new Float32Array(4);
  const on = new Float32Array(4);
  const fade = new Float32Array(4);
  const an = new Float32Array(4);
  const gMaj = new Float32Array(8);
  const gMin = new Float32Array(8);
  const layerOn = new Float32Array(4);
  const skyHide = new Float32Array(4);
  const penJ = new Float32Array(4);
  let penD = 0;
  let splitVar = 0;
  const carPenJ = new Float32Array([0.06, 0, 0, 0.06]);
  const allOn = new Float32Array([1, 1, 1, 1]);

  const skyKernel = (tanR: number) => {
    const r0 = depths[0] * tanR;
    const r1 = depths[1] * tanR;
    const cap = MARGIN * 0.9;
    const c0 = Math.min(r0, cap);
    const c1 = Math.min(r1, cap);
    gl.uniform2f(uLight.u_skyR, c0 / rect[2], c1 / rect[2]);
    gl.uniform2f(uLight.u_skyLod, Math.max(0, Math.log2((c0 / texel) * 0.5)), Math.max(0, Math.log2((c1 / texel) * 0.5)));
    gl.uniform2f(uLight.u_skyFar, Math.min(1, Math.max(0, r0 / cap - 1)), Math.min(1, Math.max(0, r1 / cap - 1)));
  };

  const OV_SOFT = [2.15, 2.0, 1.65, 1.3] as const;

  const deriveLight = (L: Light) => {
    const lampKey = L.key === "lamp";
    const s = L.dir;
    proj[0] = s[0] / s[2];
    proj[1] = s[1] / s[2];
    const D = lamp[2];
    point.set([lamp[0], lamp[1], D, lampKey ? 1 : 0]);
    ptW = L.point;

    const k: Vec3 = lampKey ? normalize(lamp) : s;
    const ref: Vec3 = Math.abs(k[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0];
    const e1 = normalize(cross(ref, k));
    const e2 = cross(k, e1);
    const j1x = (e1[0] * k[2] - k[0] * e1[2]) / (k[2] * k[2]);
    const j1y = (e1[1] * k[2] - k[1] * e1[2]) / (k[2] * k[2]);
    const j2x = (e2[0] * k[2] - k[0] * e2[2]) / (k[2] * k[2]);
    const j2y = (e2[1] * k[2] - k[1] * e2[2]) / (k[2] * k[2]);
    const h1 = Math.hypot(j1x, j1y);
    const h2 = Math.hypot(j2x, j2y);
    const hMax = Math.max(h1, h2);
    const lampD = Math.hypot(lamp[0], lamp[1], lamp[2]);
    // the ellipse's own axes on the wall: z tanR / k.z across the plane of
    // incidence, z tanR / k.z^2 along it (j1, j2 above are not its axes)
    const kxy = Math.hypot(k[0], k[1]) || 1;
    const ax = k[0] / kxy;
    const ay = k[1] / kxy;
    const anT = anisoMax > 1 ? smooth(ANISO_FROM, ANISO_FULL, 1 / k[2]) : 0;
    splitVar = smooth(ANISO_FROM, ANISO_FULL, 1 / k[2]);
    // past 84 deg the projection is held at 10:1 (and in the sun's first faint
    // minutes on the wall eased toward the sky, for the sky's soft shadow),
    // but the true penumbra keeps lengthening as 1 / cos^2: those minutes
    // smear the sun's shapes into each channel's mean
    const held = Math.max(1, (k[2] / Math.max(L.graze, 0.01)) ** 2);
    const faint = lampKey ? 0 : 1 - L.cast;

    // overcast widens the solar penumbra into a velvety diffuse sky lobe (never affects the close street lamp)
    const ov = smooth(0.22, 0.94, wx.cloudCover);
    const pc = smooth(0.22, 0.5, wx.cloudCover) * (1 - smooth(0.68, 0.92, wx.cloudCover));
    const snowCrisp = 1 - 0.28 * wx.snow;
    const breathSoft = 1 - 0.1 * pc * cloudBreath;
    // while the day is run by hand the shadows slide a little on every frame:
    // they blur over that much of their path, as in a long exposure (0 otherwise)
    const smear = dayRun.smear;

    for (let i = 0; i < 4; i++) {
      const z = depths[i];
      layerOn[i] = lampKey && z >= D * 0.9 ? 0 : 1;
      const tanR = lampKey ? (LAMP.lensR * D) / (Math.max(D - z, 0.5) * lampD) : Math.tan(L.radius);
      const wxSoft = lampKey
        ? 1
        : (1 + (OV_SOFT[i] - 1) * ov * snowCrisp + 0.18 * pc + (i > 0 ? 0.35 : 0.15) * wx.fog) * breathSoft;
      let kk = z * tanR * wxSoft;
      if (smear > 0) kk = Math.hypot(kk, (z * smear) / hMax);
      const long = kk * hMax;
      const cap = MARGIN * 0.9;
      fade[i] = Math.max(faint, long * held > cap ? Math.min(1, ((long * held) / cap - 1) * 0.8) : 0);
      if (long > cap) kk *= cap / long;
      K[i * 4] = (kk * j1x) / rect[2];
      K[i * 4 + 1] = (kk * j1y) / rect[3];
      K[i * 4 + 2] = (kk * j2x) / rect[2];
      K[i * 4 + 3] = (kk * j2y) / rect[3];
      const a1 = (kk * h1) / texel;
      const a2 = (kk * h2) / texel;
      const rPx = Math.sqrt(a1 * a2);
      const rEff = Math.sqrt(rPx * Math.max(a1, a2));
      on[i] = Math.max(a1, a2) > 2 ? 1 : 0;
      lod[i] = on[i] ? Math.max(0, Math.log2(rEff * Math.sqrt(Math.PI / TAPS[i]) * 0.9)) : Math.max(0, Math.log2(rPx * 1.4));
      // per-tap footprint: the taps' spacing along each axis, from the isotropic
      // footprint (identical to lod) at ANISO_FROM to the true axes at ANISO_FULL
      const iso = 2 ** lod[i];
      const sp = Math.sqrt(Math.PI / TAPS[i]) * 0.9;
      const fMin = Math.max(1, iso + ((kk / k[2] / texel) * sp - iso) * anT);
      const fMaj = Math.max(fMin, iso + ((kk / (k[2] * k[2]) / texel) * sp - iso) * anT);
      an[i] = on[i] && anT > 0 ? 1 : 0;
      gMaj[i * 2] = (fMaj * texel * ax) / rect[2];
      gMaj[i * 2 + 1] = (fMaj * texel * ay) / rect[3];
      gMin[i * 2] = (-fMin * texel * ay) / rect[2];
      gMin[i * 2 + 1] = (fMin * texel * ax) / rect[3];
    }
    const twigSoft = lampKey ? 1 : 1 + 0.55 * ov * snowCrisp + 0.1 * pc;
    const penScale = lampKey ? (LAMP.lensR * D) / lampD : Math.tan(L.radius) * twigSoft;
    penJ[0] = j1x * penScale;
    penJ[1] = j1y * penScale;
    penJ[2] = j2x * penScale;
    penJ[3] = j2y * penScale;
    penD = lampKey ? D : 0;

    gl.useProgram(lightProg);
    gl.uniformMatrix2fv(uLight.u_K, false, K);
    gl.uniform1fv(uLight.u_lod, lod);
    gl.uniform1fv(uLight.u_on, on);
    gl.uniform1fv(uLight.u_fade, fade);
    gl.uniform1fv(uLight.u_an, an);
    gl.uniform2fv(uLight.u_gMaj, gMaj);
    gl.uniform2fv(uLight.u_gMin, gMin);
    gl.uniform4fv(uLight.u_layerOn, layerOn);
    gl.uniform1f(uLight.u_key, L.key === "none" ? 0 : 1);
    const domeR = SKY_DOME + (AFTERGLOW - SKY_DOME) * L.afterglow;
    skyKernel(smear > 0 ? Math.hypot(domeR, smear) : domeR);
    gl.uniform1f(uLight.u_dome, L.dome);
    gl.uniform1f(uLight.u_meter, L.meter);
    for (let i = 0; i < 4; i++) skyHide[i] = SKY_HIDE[i] + (SKY_HIDE_SHADE[i] - SKY_HIDE[i]) * L.shade;
    gl.uniform4fv(uLight.u_skyHide, skyHide);
    gl.uniform3fv(uLight.u_domeTint, L.domeTint);
    const glassKey = L.key === "glass";
    gl.uniform4f(uLight.u_glass, glassKey ? 1 : 0, GLASS.dist, (GLASS.dist * Math.tan(L.radius) * 1.4) / GLASS.cell[0], GLASS.top - canopy.eye);
    gl.uniform2fv(uLight.u_glassProj, L.glassProj);
    gl.uniform1f(uLight.u_limbDark, lampKey ? 0 : L.limbDark * (1 - 0.52 * ov));
    gl.uniform4fv(uLight.u_point, point);
    gl.uniform3fv(uLight.u_direct, L.direct);
    gl.uniform3fv(uLight.u_sky, L.sky);
    gl.uniform3fv(uLight.u_bounce, L.bounce);
    gl.uniform3fv(uLight.u_fill, L.fill);
    gl.uniform1f(uLight.u_lvScale, L.lvScale);
    gl.uniform2f(uLight.u_grade, L.gradeK, L.litY);
    gl.uniform4f(uLight.u_wx, wx.cloudCover, wx.fog, wx.rain, wx.snow);
    gl.uniform3fv(uLight.u_wxTint, weatherPlasterTint(wxSky, L.point));
    gl.useProgram(birdProg);
    gl.uniform2fv(uBird.u_proj, proj);
    gl.useProgram(moteProg);
    gl.uniform2fv(uMote.u_proj, proj);
    if (wx.snow > 0.05) {
      const sm = 0.115 * smooth(0.05, 0.7, wx.snow);
      // (blended by how far the lamp is on, so running the day past dusk never blinks the flakes)
      const day = sm * (1 - L.lampOn);
      const lamp = lampKey ? sm * 0.75 : 0;
      gl.uniform3f(uMote.u_mote, 0.92 * day + L.direct[0] * lamp, 0.96 * day + L.direct[1] * lamp, day + L.direct[2] * lamp);
      gl.uniform1f(uMote.u_snow, wx.snow);
      moteOn = true;
    } else {
      const clearM = 1 - smooth(0.22, 0.72, wx.cloudCover);
      const m = L.key === "sun" ? 0.045 * smooth(0, 0.3, lum(L.direct)) * clearM : 0;
      gl.uniform3f(uMote.u_mote, L.direct[0] * m, L.direct[1] * m, L.direct[2] * m);
      gl.uniform1f(uMote.u_snow, 0);
      moteOn = m > 0.0005;
    }
    cullTrees(visKey, proj, point, ptW);
  };
  let moteOn = false;

  // ---- events: birds by day, cars at night (zero per-frame heap allocations)
  const eventT0 = Date.now() / 1000 - performance.now() / 1000;
  const birdState = new Float32Array(12);
  const birdB = new Float32Array(12);
  const birds = (t: number, L: Light) => {
    birdB.fill(0);
    if (L.key !== "sun" || lum(L.direct) < 0.2 || wx.rain > 0.25 || wx.snow > 0.25 || wx.storm > 0.1) return false;
    let idx = 0;
    for (let back = 0; back < 2; back++) {
      const slot = birdSlot(t - back * (opts.event === "bird" ? 6 : 40), opts.event === "bird");
      if (!slot) continue;
      const R = slot.R;
      const n = R() < 0.6 ? 1 : R() < 0.6 ? 2 : 3;
      const speed = 5 + R() * 6;
      const dirX = R() < 0.5 ? 1 : -1;
      const head = (dirX > 0 ? 0 : Math.PI) + (R() - 0.5) * 1.1;
      const zb = 3 + R() * 6;
      const span = 0.24 + R() * 0.2;
      const yr = R() - 0.5;
      const vx = Math.cos(head) * speed;
      const vz = Math.sin(head) * speed;
      const sx = vx - vz * proj[0];
      const y0 = yr * viewH * 0.8 + zb * proj[1];
      const xStart = -Math.sign(sx) * (rect[2] / 2 + 0.6) + zb * proj[0];
      const dur = Math.abs(sx) < 1 ? 0 : (rect[2] + 1.4) / Math.abs(sx);
      const pen = (zb * Math.tan(L.radius)) / Math.max(L.dir[2], 0.3);
      for (let b = 0; b < 3; b++) {
        const lag = b * (0.12 + R() * 0.2);
        const ox = (R() - 0.5) * 0.8;
        const oy = (R() - 0.5) * 0.5;
        const beat = 3.5 + R() * 2;
        if (b >= n || idx >= 3 || dur <= 0) continue;
        const tt = t - slot.start - lag;
        if (tt < 0 || tt > dur) continue;
        const o = idx * 4;
        birdState[o] = xStart + ox + vx * tt;
        birdState[o + 1] = y0 + oy;
        birdState[o + 2] = zb + vz * tt;
        birdState[o + 3] = head;
        birdB[o] = span;
        birdB[o + 1] = tt * 2 * Math.PI * beat;
        birdB[o + 2] = Math.max(0.02, pen / span);
        birdB[o + 3] = 1;
        idx++;
      }
    }
    return idx > 0;
  };

  const carPos = new Float32Array(3);
  const carHead = new Float32Array(2);
  const carCol = new Float32Array(3);
  const carPair = new Float32Array(4);
  const carLod = new Float32Array(4);
  const carPoint = new Float32Array(4);

  const updateCar = (t: number, L: Light): boolean => {
    if (L.lampOn < 0.5) return false;
    for (let back = 0; back < 2; back++) {
      const slot = carSlot(t - back * (opts.event === "car" ? 8 : 50), opts.event === "car");
      if (!slot) continue;
      const R = slot.R;
      const dur = 3 + R() * 1.5;
      const u = (t - slot.start) / dur;
      if (u < 0 || u > 1) continue;
      const sgn = R() < 0.5 ? 1 : -1;
      const x = sgn * (-6 + 10 * u);
      const D = 21 - 5 * u + R() * 2;
      const toWall = Math.atan2(-x, D);
      const h = toWall + sgn * (-0.8 + 1.6 * smooth(0, 1, u));
      const led = R() < 0.5;
      // (and in or out with the lamp, when the day is run past dusk or dawn with a car on the road)
      const lux = (led ? 6 : 4.5) * smooth(0, 0.12, u) * (1 - smooth(0.85, 1, u)) * smooth(0.5, 1, L.lampOn);
      const tint = led ? CAR_TINT.led : CAR_TINT.halogen;
      const n = lum(tint);
      carPos[0] = x;
      carPos[1] = -1.05;
      carPos[2] = D;
      carHead[0] = Math.sin(h);
      carHead[1] = -Math.cos(h);
      carCol[0] = (tint[0] / n) * lux * L.wb[0];
      carCol[1] = (tint[1] / n) * lux * L.wb[1];
      carCol[2] = (tint[2] / n) * lux * L.wb[2];
      const lat = Math.abs(Math.cos(h));
      for (let i = 0; i < 4; i++) {
        const g = depths[i] / Math.max(D - depths[i], 0.5);
        carPair[i] = (0.75 * lat * g) / rect[2];
        carLod[i] = Math.max(0, Math.log2(((0.06 * g) / texel) * 1.4));
      }
      return true;
    }
    return false;
  };

  // integrate wind phase smoothly from the calm t = 4.0 sketch pose so live speed changes never scrub-jump
  let windPhase = 4.0;
  let wxTime = 14.0;
  let frame = 0;

  // human eye-focus clarity cursor state: eases 0 -> 1 (~380 ms) on hover, 1 -> 0 (~520 ms) on leave
  let eyeTargetX = 0.5;
  let eyeTargetY = 0.5;
  let eyeTargetOn = 0;
  let eyeX = 0.5;
  let eyeY = 0.5;
  let eyeW = 0;

  // tactile pointer breeze state: critically-damped decay back to natural wind over ~1.8 s
  let gustX = 0;
  let gustY = 0;
  let gustDx = 0;
  let gustDy = 0;
  let gustVx = 0;
  let gustVy = 0;
  let gustAmp = 0;
  let gustRadAmp = 0;
  let gustRadR = 0;
  let lastDrawNow = 0;

  const occlusion = (
    fb: WebGLFramebuffer | null,
    time: number,
    pr: Float32Array,
    pt: Float32Array,
    w: number,
    pJ: Float32Array,
    pD: number,
    chOn: Float32Array,
    split: number,
    vis: Uint8Array,
    birdsOn: boolean,
  ) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, occW, occH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    // wood first with MAX blending: overlapping rounded capsule joints never double-darken
    gl.blendEquation(gl.MAX);
    gl.blendFunc(gl.ONE, gl.ONE);
    {
      gl.useProgram(twigProg);
      gl.uniform1f(uTwig.u_time, time);
      gl.uniform4f(uTwig.u_wind, wx.windAmp, wx.gustBoost, wx.windDirX, wx.windDirZ);
      gl.uniform2fv(uTwig.u_proj, pr);
      gl.uniform4fv(uTwig.u_point, pt);
      gl.uniform1f(uTwig.u_ptW, w);
      gl.uniformMatrix2fv(uTwig.u_penJ, false, pJ);
      gl.uniform1f(uTwig.u_penD, pD);
      gl.uniform4fv(uTwig.u_chanOn, chOn);
      gl.uniform1f(uTwig.u_splitVar, split);
      gl.uniform4f(uTwig.u_gust, gustX, gustY, gustDx, gustDy);
      gl.uniform4f(uTwig.u_gustP, gustAmp, gustRadAmp, gustRadR, 0);
      let bound = -1;
      for (let i = 0; i < instances.length; i++) {
        if (!vis[i]) continue;
        const inst = instances[i];
        gl.uniform3f(uTwig.u_treePos, inst.base[0], inst.base[1], inst.base[2]);
        gl.uniform4f(uTwig.u_treeX, inst.cosY, inst.sinY, inst.mirror, inst.scale);
        gl.uniform1f(uTwig.u_treeSeed, inst.seedOff);
        gl.uniform1f(uTwig.u_treeClear, inst.clear);
        if (inst.template !== bound) {
          bound = inst.template;
          gl.bindVertexArray(twigs.vaos[bound].vao);
        }
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, twigs.verts, twigs.vaos[bound].count);
      }
    }
    // leaves second with "over" blending: one leaf passes 1 - k (green), two pass (1 - k)^2
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
    {
      gl.useProgram(leafProg);
      gl.uniform1f(uLeaf.u_time, time);
      gl.uniform4f(uLeaf.u_wind, wx.windAmp, wx.gustBoost, wx.windDirX, wx.windDirZ);
      gl.uniform2fv(uLeaf.u_proj, pr);
      gl.uniform4fv(uLeaf.u_point, pt);
      gl.uniform1f(uLeaf.u_ptW, w);
      gl.uniform1f(uLeaf.u_splitVar, split);
      gl.uniform4f(uLeaf.u_gust, gustX, gustY, gustDx, gustDy);
      gl.uniform4f(uLeaf.u_gustP, gustAmp, gustRadAmp, gustRadR, 0);
      let bound = -1;
      for (let i = 0; i < instances.length; i++) {
        if (!vis[i]) continue;
        const inst = instances[i];
        gl.uniform3f(uLeaf.u_treePos, inst.base[0], inst.base[1], inst.base[2]);
        gl.uniform4f(uLeaf.u_treeX, inst.cosY, inst.sinY, inst.mirror, inst.scale);
        gl.uniform1f(uLeaf.u_treeSeed, inst.seedOff);
        gl.uniform1f(uLeaf.u_treeClear, inst.clear);
        if (inst.template !== bound) {
          bound = inst.template;
          gl.bindVertexArray(leaves.vaos[bound].vao);
        }
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, leaves.verts, leaves.vaos[bound].count);
      }
    }
    if (birdsOn) {
      gl.useProgram(birdProg);
      gl.uniform4fv(uBird.u_bird, birdState);
      gl.uniform4fv(uBird.u_birdB, birdB);
      gl.bindVertexArray(birdVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 3);
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  };

  const draw = (now: number) => {
    const dt = lastDrawNow ? Math.min(0.1, Math.max(0, (now - lastDrawNow) / 1000)) : 0;
    lastDrawNow = now;
    if (!opts.still && running) {
      windPhase = (windPhase + dt * wx.phaseSpeed) % 20000;
      wxTime = (wxTime + dt) % 20000;
    }
    if (!opts.still && wxTransitioning && dt > 0) {
      const k = 1 - Math.exp(-dt / 0.42);
      wx.cloudCover += (wxTarget.cloudCover - wx.cloudCover) * k;
      wx.fog += (wxTarget.fog - wx.fog) * k;
      wx.rain += (wxTarget.rain - wx.rain) * k;
      wx.snow += (wxTarget.snow - wx.snow) * k;
      wx.storm += (wxTarget.storm - wx.storm) * k;
      wx.windAmp += (wxTarget.windAmp - wx.windAmp) * k;
      wx.gustBoost += (wxTarget.gustBoost - wx.gustBoost) * k;
      wx.phaseSpeed += (wxTarget.phaseSpeed - wx.phaseSpeed) * k;
      wx.windDirX += (wxTarget.windDirX - wx.windDirX) * k;
      wx.windDirZ += (wxTarget.windDirZ - wx.windDirZ) * k;
      const dl = Math.hypot(wx.windDirX, wx.windDirZ) || 1;
      wx.windDirX /= dl;
      wx.windDirZ /= dl;
      const err = Math.max(
        Math.abs(wxTarget.cloudCover - wx.cloudCover),
        Math.abs(wxTarget.fog - wx.fog),
        Math.abs(wxTarget.rain - wx.rain),
        Math.abs(wxTarget.snow - wx.snow),
        Math.abs(wxTarget.storm - wx.storm),
        Math.abs(wxTarget.windAmp - wx.windAmp),
        Math.abs(wxTarget.phaseSpeed - wx.phaseSpeed),
      );
      if (err < 0.0015) {
        Object.assign(wx, wxTarget);
        wxTransitioning = false;
      }
      wxSky.cloudCover = wx.cloudCover;
      wxSky.fog = wx.fog;
      wxSky.rain = wx.rain;
      wxSky.snow = wx.snow;
      wxSky.storm = wx.storm;
      light = null;
      lightDirty = true;
    }
    if (!opts.still && running && wx.cloudCover > 0.25 && wx.cloudCover < 0.88) {
      if (now - lastBreathNow >= 180) {
        lastBreathNow = now;
        // ~21-24 s gentle drifting cloud-light breath
        cloudBreath = 0.62 * Math.sin(wxTime * 0.29) + 0.38 * Math.sin(wxTime * 0.18 + 1.9);
        wxSky.cloudBreath = cloudBreath;
        light = null;
        lightDirty = true;
      }
    } else if (cloudBreath !== 0) {
      cloudBreath = 0;
      wxSky.cloudBreath = 0;
      light = null;
      lightDirty = true;
    }
    if (!opts.still && (eyeTargetOn > 0 || eyeW > 0.001) && dt > 0) {
      const tau = eyeTargetOn > eyeW ? 0.145 : 0.195;
      eyeW += (eyeTargetOn - eyeW) * (1 - Math.exp(-dt / tau));
      const pFollow = 1 - Math.exp(-dt * 14.0);
      eyeX += (eyeTargetX - eyeX) * pFollow;
      eyeY += (eyeTargetY - eyeY) * pFollow;
      if (eyeTargetOn === 0 && eyeW < 0.0015) eyeW = 0;
    }
    if (!opts.still && (gustAmp > 0 || gustRadAmp > 0)) {
      const follow = 1 - Math.exp(-dt * 9.5);
      const decay = Math.exp(-dt * 2.15);
      gustDx += (gustVx - gustDx) * follow;
      gustDy += (gustVy - gustDy) * follow;
      gustVx *= decay;
      gustVy *= decay;
      gustAmp *= Math.exp(-dt * 1.95);
      if (gustAmp < 0.002) {
        gustAmp = 0;
        gustDx = 0;
        gustDy = 0;
        gustVx = 0;
        gustVy = 0;
      }
      if (gustRadAmp > 0.002) {
        gustRadR += dt * 0.78;
        gustRadAmp *= Math.exp(-dt * 2.2);
      } else {
        gustRadAmp = 0;
      }
    }
    const c = opts.clock();
    if (dayRun.active) {
      light = dayRun.step(dt, c, wxSky);
      lightClock = c;
      lightDirty = true;
    } else if (!light || Math.abs(c - lightClock) >= 500 || (light.lampOn > 0 && light.lampOn < 1)) {
      light = lightAt(c, tone, wxSky);
      lightClock = c;
      lightDirty = true;
    }
    const L = light;
    if (lightDirty) {
      deriveLight(L);
      lightDirty = false;
    }
    const time = opts.still ? 4.0 : windPhase;
    const evT = eventT0 + now / 1000;
    const birdsOn = !opts.still && birds(evT, L);
    const carActive = !opts.still && updateCar(evT, L);

    // ---- pass 1: occlusion, from the key light (and from a passing car)
    occlusion(fbo, time, proj, point, ptW, penJ, penD, on, splitVar, visKey, birdsOn);
    gl.bindTexture(gl.TEXTURE_2D, occ);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (carActive) {
      carPoint[0] = carPos[0];
      carPoint[1] = carPos[1];
      carPoint[2] = carPos[2];
      carPoint[3] = 0;
      cullTrees(visCar, proj, carPoint, 1.0);
      occlusion(fboCar, time, proj, carPoint, 1.0, carPenJ, carPos[2], allOn, 0, visCar, false);
      gl.bindTexture(gl.TEXTURE_2D, occCar);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // ---- pass 2: light
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(lightProg);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, occCar);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, occ);
    gl.uniform1f(uLight.u_frame, opts.still ? 0 : frame % 997);
    gl.uniform4f(uLight.u_eye, eyeX, eyeY, eyeW, 0);
    gl.uniform4f(uLight.u_wxP, wxTime, wx.windDirX, wx.storm, 0);
    gl.uniform1f(uLight.u_carOn, carActive ? 1 : 0);
    if (carActive) {
      gl.uniform3fv(uLight.u_carPos, carPos);
      gl.uniform2fv(uLight.u_carHead, carHead);
      gl.uniform3fv(uLight.u_car, carCol);
      gl.uniform4fv(uLight.u_carPair, carPair);
      gl.uniform4fv(uLight.u_carLod, carLod);
    }
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // ---- dust in the sunbeams or drifting winter snow flurries
    if (moteOn && !opts.debug) {
      gl.useProgram(moteProg);
      gl.uniform1f(uMote.u_time, wx.snow > 0.05 ? wxTime : time);
      gl.uniform4f(uMote.u_wind, wx.windAmp, wx.gustBoost, wx.windDirX, wx.windDirZ);
      gl.uniform4f(uMote.u_gust, gustX, gustY, gustDx, gustDy);
      gl.uniform4f(uMote.u_gustP, gustAmp, gustRadAmp, gustRadR, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawArrays(gl.POINTS, 0, MOTES);
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);

    frame++;
  };

  // a timer that wakes only when a frame is due: re-arming requestAnimationFrame
  // on every vsync to drop 4 of 5 calls keeps the page's whole frame pipeline
  // ticking at the display's rate (120 Hz on ProMotion) for 24 frames a second
  let timer = 0;
  let next = 0;
  let running = false;
  let ready = false;
  let dirty = true;
  let lost = false;

  const tick = () => {
    timer = 0;
    if (!running || lost) return;
    const now = performance.now();
    next = Math.max(next + 1000 / FPS, now);
    timer = window.setTimeout(tick, next - now);
    if (pendingBox) fitCanvas();
    draw(now);
    if (!ready) {
      ready = true;
      opts.onReady();
    }
  };

  const renderStill = () => {
    if (lost || !occW) return;
    light = null;
    draw(performance.now());
    dirty = false;
    if (!ready) {
      ready = true;
      opts.onReady();
    }
  };

  // sizing a canvas clears it to black, so while the loop runs the new size waits for the
  // next tick and is drawn in the same breath; paused, it is drawn at once
  let pendingBox: [number, number] | null = null;
  const fitCanvas = () => {
    if (!pendingBox) return;
    const [cssW, cssH] = pendingBox;
    pendingBox = null;
    const k = Math.min(RES_SCALE, Math.sqrt(RES_PIXELS / (cssW * cssH)));
    const w = Math.max(64, Math.round(cssW * k));
    const h = Math.max(40, Math.round(cssH * k));
    if (w === canvas.width && h === canvas.height && occW) return;
    allocate(w, h);
    dirty = true;
    if (!running) renderStill();
  };

  const onLost = (e: Event) => {
    e.preventDefault();
    lost = true;
    window.clearTimeout(timer);
    timer = 0;
    running = false;
    canvas.style.opacity = "0";
  };
  canvas.addEventListener("webglcontextlost", onLost);

  return {
    setRunning(on) {
      if (lost) return;
      if (opts.still) {
        if (on && dirty) renderStill();
        return;
      }
      if (on === running) return;
      running = on;
      window.clearTimeout(timer);
      timer = 0;
      if (on) {
        lastDrawNow = 0;
        next = performance.now() - 1000 / FPS;
        tick();
      } else if (pendingBox) {
        fitCanvas();
      }
    },
    redraw() {
      if (opts.still) renderStill();
    },
    resize(cssW, cssH) {
      if (lost || cssW < 2 || cssH < 2) return;
      pendingBox = [cssW, cssH];
      if (!running) fitCanvas();
    },
    gust(nx, ny, vx, vy, radial = 0) {
      if (opts.still || lost || !running) return;
      const wx = nx * viewW;
      const wy = -ny * viewH;
      if (gustAmp < 0.05) {
        gustX = wx;
        gustY = wy;
      } else {
        gustX += (wx - gustX) * 0.45;
        gustY += (wy - gustY) * 0.45;
      }
      const speed = Math.hypot(vx, vy);
      if (speed > 0.001) {
        const cap = Math.min(1.3, speed);
        const s = cap / speed;
        gustVx = Math.max(-1.4, Math.min(1.4, gustVx * 0.55 + vx * s * 0.72));
        gustVy = Math.max(-1.4, Math.min(1.4, gustVy * 0.55 - vy * s * 0.72));
        gustAmp = Math.min(1.25, Math.max(gustAmp, Math.min(1.1, cap * 0.85)));
      }
      if (radial > 0) {
        gustX = wx;
        gustY = wy;
        gustRadAmp = Math.min(1.05, Math.max(gustRadAmp, radial));
        gustRadR = 0.08;
      }
    },
    setWeather(weather, immediate = false) {
      if (lost) return;
      wxTarget = wxFromPlace(weather);
      if (immediate || opts.still || !ready) {
        Object.assign(wx, wxTarget);
        wxSky.cloudCover = wx.cloudCover;
        wxSky.fog = wx.fog;
        wxSky.rain = wx.rain;
        wxSky.snow = wx.snow;
        wxSky.storm = wx.storm;
        wxTransitioning = false;
        light = null;
        lightDirty = true;
        if (opts.still && occW) renderStill();
        return;
      }
      wxTransitioning = true;
    },
    focus(ex, ey, active) {
      if (opts.still || lost) return;
      const cx = Math.min(1, Math.max(0, ex));
      const cy = Math.min(1, Math.max(0, ey));
      if (active) {
        if (eyeW < 0.01) {
          eyeX = cx;
          eyeY = cy;
        }
        eyeTargetX = cx;
        eyeTargetY = cy;
        eyeTargetOn = 1;
      } else {
        eyeTargetOn = 0;
      }
    },
    hold(on) {
      if (opts.still || lost || (on && !running)) return;
      dayRun.hold(on);
    },
    resetPose() {
      windPhase = 4.0;
      gustAmp = 0;
      gustRadAmp = 0;
      gustDx = 0;
      gustDy = 0;
      gustVx = 0;
      gustVy = 0;
      eyeTargetOn = 0;
      eyeW = 0;
      lastDrawNow = 0;
    },
    dispose() {
      window.clearTimeout(timer);
      timer = 0;
      running = false;
      canvas.removeEventListener("webglcontextlost", onLost);
      if (lost) return;
      for (const g of [leaves, twigs]) {
        g.vaos.forEach((v) => gl.deleteVertexArray(v.vao));
        g.buffers.forEach((b) => gl.deleteBuffer(b));
      }
      gl.deleteVertexArray(birdVao);
      gl.deleteBuffer(birdBuf);
      gl.deleteVertexArray(quadVao);
      gl.deleteTexture(atlas);
      gl.deleteTexture(occ);
      gl.deleteTexture(occCar);
      gl.deleteFramebuffer(fbo);
      gl.deleteFramebuffer(fboCar);
      for (const p of [leafProg, twigProg, birdProg, lightProg, moteProg]) gl.deleteProgram(p);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
