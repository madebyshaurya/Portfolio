// From the scene's light to the picture, like a camera would make it:
// - the exposure is already in the HDR buffer (materials apply it, so night
//   values stay well inside half-float range); here: white balance
// - bloom only for what is really bright (lamps, the sun's disc, glints):
//   a soft-threshold prefilter, then a 13-tap downsample chain and a tent
//   upsample (the usual "physically based" bloom), mixed in gently
// - a filmic curve applied hue-preserving (to the brightest channel, the
//   colour's ratios kept), rolling into the per-channel curve only in the
//   highlights so the sun, lamps and glints still go to white; plain ACES
//   per channel turned a clear blue sky milky. Then saturation and an S-curve
// - the lens: a wide-open lens slightly off the bridge, the old footer's dreamy defocus. A thin-lens circle
//   of confusion, A * |1/s - 1/d| px, never below a floor (nothing is quite sharp; by day the bridge is
//   nearly so, at night the whole frame is soft), clamped for the scrub at the lens's feet. At half the
//   scene's resolution:
//   1. prepass: the scene and its signed CoC (+ behind the focus); each light (a pixel far brighter than
//      the ring around it: a lamp, a window, a glint, a star) is lifted out of the picture
//   2. gather: the rest, as scatter-as-gather: each sample counts where its own disc reaches, weighted
//      by its energy density (1/CoC^2), so in-focus things stay put and the far field fills in behind them;
//      what is behind the centre reaches only as far as the centre's own blur (hidden by it when in focus,
//      seen through it when it is a blurred near cable). The samples spread over the widest disc that can
//      reach the pixel (a 12 px tile max), then a 3 x 3 tent smooths their grain. Off-axis: a cat's eye
//   3. scatter: the lifted lights, each drawn as its own disc (a point sprite) with the lens's brighter
//      rim, lemon-shaped toward the edges, its energy spread over the disc and lifted a little (a defocused
//      lamp reads as a soft coin of light, not a faint smudge). Every step is smooth: a light fades into its
//      disc and its lift as it brightens or blurs, so a glint or a car's lamp never pops between frames
//   4. a short shutter: the soft layer is mixed with the last frames' (a third of it, moved with the gaze), as
//      a film camera's 1/24 s exposure would, so a glint that lives one frame is a soft wink, not a flash
//   The composite takes the soft layer where the CoC is over ~1.5 px (or where a nearer blur covers the
//   pixel), a small 13-tap disc below that; the soft layer's red and blue a hair apart toward the edges
// - accommodation: while the pointer rests on the picture the focus eases to what is under it (the
//   nearest depth there, itself eased over ~0.1 s, so crossing a cable does not snap the whole frame):
//   point at the scrub and the bridge melts, as an eye or a lens would
// - the glow (bloom) is taken from the soft layer, so it wraps the discs rather than a sharp point in them
// - a gentle vignette, film grain about a CSS pixel in size, a faint matte in the blacks, dithering
// - rain: no streaks; a faint veil of lit drops (the haze and the rain
//   shafts in the sky do the rest)
// - the pixel look: the frame is rendered small, then each pixel is snapped
//   to the site's dusk palette with ordered dithering
// Without float render targets the HDR buffer holds x/(1+x); it is decoded here.

import * as THREE from "three";
import { fullscreenTriangle } from "./sky";

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const DEC = /* glsl */ `
vec3 dec(vec3 y) {
  vec3 v = uEnc > 0.5 ? y / max(vec3(1e-3), 1.0 - y) : y;
  // a stray NaN/Inf pixel would spread through the whole bloom chain: drop it here
  return vec3(v.x < 6e4 ? max(v.x, 0.0) : 0.0, v.y < 6e4 ? max(v.y, 0.0) : 0.0, v.z < 6e4 ? max(v.z, 0.0) : 0.0);
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

// the lens (see the top), shared by the prepass and the composite
const LENS = /* glsl */ `
uniform sampler2D uDepth;   // the main pass's logarithmic depth
uniform vec4 uDof;          // x: A (main px m), y: 1 / the resting focus (1/m), z: pointer focus 0..1, w: log2(far + 1)
uniform vec3 uLens;         // x: the least blur (main px), y: the most (main px), z: main px to this buffer's px
uniform vec2 uFocusUv;
uniform vec2 uMainTexel;
float ggDist(float z) { return exp2(z * uDof.w) - 1.0; }
// 1 / the distance under the pointer: the nearest of five taps around it
float focusTarget() {
  float hz = texture(uDepth, uFocusUv).r;
  hz = min(hz, texture(uDepth, uFocusUv + vec2(6.0, 0.0) * uMainTexel).r);
  hz = min(hz, texture(uDepth, uFocusUv - vec2(6.0, 0.0) * uMainTexel).r);
  hz = min(hz, texture(uDepth, uFocusUv + vec2(0.0, 6.0) * uMainTexel).r);
  hz = min(hz, texture(uDepth, uFocusUv - vec2(0.0, 6.0) * uMainTexel).r);
  return 1.0 / max(ggDist(hz), 2.0);
}
// 1 / the focus distance: the resting focus, eased toward the pointer's
#ifdef GG_FOCUS_TEX
uniform sampler2D uFocus;   // r: the pointer's focusTarget(), eased over frames (a 1 x 1 target)
float focusInv() { return mix(uDof.y, texelFetch(uFocus, ivec2(0), 0).r, uDof.z); }
#else
float focusInv() { return mix(uDof.y, focusTarget(), uDof.z); }
#endif
// the signed circle of confusion (radius) in this buffer's px: + behind the focus, - in front of it
float signedCoc(vec2 uv, float invS) {
  float d = ggDist(texture(uDepth, uv).r);
  return clamp(uDof.x * (invS - 1.0 / max(d, 0.5)), -uLens.y, uLens.y) * uLens.z;
}
`;

// 1. half resolution: the scene with its lights lifted out (and lifted), and the signed CoC; the lights
// themselves into a second target
const BOKEH_PRE = /* glsl */ `
uniform sampler2D uHdr;
uniform float uEnc;
uniform vec2 uHl;           // a light: brighter than x (HDR), fully from y
uniform float uLift;        // how much brighter a light is drawn (a defocused lamp is a coin, not a smudge)
varying vec2 vUv;
layout(location = 0) out vec4 oKeep;   // rgb: the scene without its lights, a: signed CoC (px)
layout(location = 1) out vec4 oLight;  // rgb: the lights (energy per px), a: their CoC (px)
${DEC}
${LENS}
vec3 at(vec2 o) { return dec(texture(uHdr, vUv + o * uMainTexel).rgb); }
float mx3(vec3 v) { return max(v.r, max(v.g, v.b)); }
void main() {
  // a tent over 4 x 4 main-pass pixels (four bilinear taps): a glint gliding from one pixel to the next fades
  // across the half-resolution pixels instead of jumping between them; the energy is kept
  vec3 c = 0.25 * (at(vec2(-0.75, -0.75)) + at(vec2(0.75, -0.75)) + at(vec2(-0.75, 0.75)) + at(vec2(0.75, 0.75)));
  float coc = signedCoc(vUv, focusInv());
  float r = max(abs(coc), uLens.x * uLens.z);
  // the ring around it, 4 main px out
  vec3 ring = (at(vec2(4.0, 0.0)) + at(vec2(-4.0, 0.0)) + at(vec2(0.0, 4.0)) + at(vec2(0.0, -4.0))
    + at(vec2(2.8, 2.8)) + at(vec2(-2.8, 2.8)) + at(vec2(2.8, -2.8)) + at(vec2(-2.8, -2.8))) * 0.125;
  // what is a light is judged on the plain 2 x 2 mean (bilinear at the four pixels' corner), as the
  // thresholds were tuned; the tent only carries the energy
  float l = mx3(at(vec2(0.0))), lr = mx3(ring);
  // a light, not a bright sky or a sunlit face: far brighter than its ring
  float g = smoothstep(uHl.x, uHl.y, l) * smoothstep(2.5, 6.0, l / max(lr, 1e-4));
  vec3 e = max(c - ring, 0.0);
  // its lift follows how much of a light it is, wherever it is drawn; it becomes its own disc as it blurs
  // past ~1.3 px. Both fade in, so nothing pops when a glint brightens or the focus moves
  float L = 1.0 + (uLift - 1.0) * g;
  vec3 lit = e * (g * smoothstep(1.1, 1.6, r) * L);
  if (mx3(lit) < 2e-3) lit = vec3(0.0);
  oKeep = vec4(c + e * (L - 1.0) - lit, coc);
  oLight = vec4(lit, r);
}
`;

// 2. half resolution: the gather (see the top)
const BOKEH_GATHER = /* glsl */ `
uniform sampler2D uSrc;     // rgb: the scene without its lights, a: signed CoC (px)
uniform sampler2D uTile;    // r: the largest |CoC| in each 12 x 12 px tile
uniform vec2 uTileN;
uniform vec2 uTexel;
uniform vec4 uG;            // x: the largest CoC (px), y: samples per px^2 of the widest disc here, z: the least CoC (px), w: cat's eye
uniform float uAspect;
varying vec2 vUv;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec4 c0 = texture(uSrc, vUv);
  float cs = max(abs(c0.a), uG.z);
  float tot = 1.0 / (cs * cs);
  vec3 acc = c0.rgb * tot;
  float near = 0.0;
  vec2 cat = (vUv - 0.5) * vec2(uAspect, 1.0) * (2.0 / max(uAspect, 1.0)) * uG.w;
  float rot = ign(gl_FragCoord.xy) * 6.2831853;
  // the widest disc that can reach here (this tile's and its neighbours' largest): the samples spread over
  // just that, so they are dense where the blur is small
  ivec2 tc = ivec2(gl_FragCoord.xy) / 12;
  float R = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) R = max(R, texelFetch(uTile, clamp(tc + ivec2(x, y), ivec2(0), ivec2(uTileN) - 1), 0).r);
  }
  R = clamp(R, uG.z, uG.x);
  float n = clamp(floor(R * R * uG.y), 12.0, 128.0);
  for (int i = 0; i < 128; i++) {
    if (float(i) >= n) break;
    float fi = float(i) + 0.5;
    float r = sqrt(fi / n) * R;
    float a = fi * 2.3999632 + rot;
    vec2 dir = vec2(cos(a), sin(a));
    vec4 s = texture(uSrc, vUv + dir * r * uTexel);
    float ss = max(abs(s.a), uG.z);
    // behind the centre: it reaches only as far as the centre's own blur, as if it had it. In focus, the centre
    // hides it; blurred (a near cable, the scrub), the centre is half see-through and this fills in behind
    if (s.a > c0.a) ss = cs;
    // where this pixel sits in the sample's disc (in disc radii); off-axis the disc is a lemon
    vec2 u = -dir * (r / ss);
    float q = max(length(u), length(u - cat));
    float m = clamp((1.0 - q) * ss + 0.5, 0.0, 1.0);
    if (m <= 0.0) continue;
    float w = m / (ss * ss);
    acc += s.rgb * w;
    tot += w;
    if (s.a < c0.a && ss > cs + 1.0) near += w;
  }
  // a: how much of this pixel a nearer blur covers (the composite then takes this layer even where in focus)
  gl_FragColor = vec4(acc / tot, near / tot);
}
`;

// the largest |CoC| in each 12 x 12 tile of the prepass
const BOKEH_TILE = /* glsl */ `
uniform sampler2D uSrc;
uniform vec2 uSize;
void main() {
  ivec2 o = ivec2(gl_FragCoord.xy) * 12, lim = ivec2(uSize) - 1;
  float m = 0.0;
  for (int y = 0; y < 12; y++) {
    for (int x = 0; x < 12; x++) m = max(m, abs(texelFetch(uSrc, min(o + ivec2(x, y), lim), 0).a));
  }
  gl_FragColor = vec4(m, 0.0, 0.0, 1.0);
}
`;

// the gather's grain, smoothed: four bilinear taps at the corners, a 3 x 3 tent
const TENT = /* glsl */ `
uniform sampler2D uSrc;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec2 t = uTexel * 0.5;
  gl_FragColor = 0.25 * (texture(uSrc, vUv - t) + texture(uSrc, vUv + t) + texture(uSrc, vUv + vec2(t.x, -t.y)) + texture(uSrc, vUv + vec2(-t.x, t.y)));
}
`;

// 3. half resolution: each lifted light as its own disc (one point per pixel; most are culled)
const BOKEH_SCATTER_VERT = /* glsl */ `
uniform sampler2D uLight;   // rgb: each lifted light (energy per px), a: its CoC (px)
uniform vec2 uSize;         // this buffer (px)
uniform vec2 uS;            // x: cat's eye, y: aspect
uniform float uRim;
varying vec3 vCol;
varying vec2 vCat;
varying float vR;
void main() {
  float id = float(gl_VertexID);
  vec2 px = vec2(mod(id, uSize.x), floor(id / uSize.x));
  vec4 p = texelFetch(uLight, ivec2(px), 0);
  if (max(p.r, max(p.g, p.b)) <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vec2 uv = (px + 0.5) / uSize;
  float r = p.a;
  vR = r;
  vCat = (uv - 0.5) * vec2(uS.y, 1.0) * (2.0 / max(uS.y, 1.0)) * uS.x;
  // its energy (one pixel's) spread over the disc: the rim's extra light taken back out of the middle, and
  // toward the edges the lemon's smaller area (two unit circles |cat| apart) given back
  float lc = min(length(vCat), 1.9);
  float lemon = (2.0 * acos(0.5 * lc) - 0.5 * lc * sqrt(4.0 - lc * lc)) / 3.14159265;
  vCol = p.rgb / (3.14159265 * r * r * (1.0 + 0.425 * uRim) * lemon);
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 2.0 * r + 2.0;
}
`;

const BOKEH_SCATTER_FRAG = /* glsl */ `
uniform float uRim;
varying vec3 vCol;
varying vec2 vCat;
varying float vR;
void main() {
  vec2 u = (gl_PointCoord * 2.0 - 1.0) * ((vR + 1.0) / vR);
  u.y = -u.y;
  float q = max(length(u), length(u - vCat));
  float m = clamp((1.0 - q) * vR + 0.5, 0.0, 1.0);
  if (m <= 0.0) discard;
  // a real lens's disc is brightest at its rim (spherical aberration), a little rainbow there too
  float rim = smoothstep(0.5, 1.0, q);
  vec3 tint = vec3(1.0 + 0.06 * rim, 1.0, 1.0 - 0.05 * rim);
  gl_FragColor = vec4(vCol * tint * m * (1.0 + uRim * rim), 0.0);
}
`;

// 4. half resolution: the shutter. This frame's soft layer mixed with the last frames' (moved with the gaze),
// in a compressed space (x / (1 + x)) so one bright glint cannot smear the dark around it
const SHUTTER = /* glsl */ `
uniform sampler2D uCur;
uniform sampler2D uHist;
uniform vec2 uShift;        // where this pixel's light was in the last frame (uv)
uniform float uK;           // this frame's weight (1: no history)
varying vec2 vUv;
vec3 cmp(vec3 c) { return c / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 unc(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); }
void main() {
  vec4 cur = texture(uCur, vUv);
  vec2 hu = vUv + uShift;
  if (uK >= 1.0 || hu.x < 0.0 || hu.y < 0.0 || hu.x > 1.0 || hu.y > 1.0) {
    gl_FragColor = cur;
    return;
  }
  vec4 h = texture(uHist, hu);
  gl_FragColor = vec4(unc(mix(cmp(h.rgb), cmp(cur.rgb), uK)), mix(h.a, cur.a, uK));
}
`;

// the pointer's focus, eased over frames into a 1 x 1 target
const FOCUS = /* glsl */ `
uniform sampler2D uPrev;
uniform float uK;
${LENS}
void main() {
  gl_FragColor = vec4(mix(texelFetch(uPrev, ivec2(0), 0).r, focusTarget(), uK), 0.0, 0.0, 1.0);
}
`;

const PREFILTER = /* glsl */ `
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uEnc;
uniform float uThreshold;
varying vec2 vUv;
${DEC}
vec3 pick(vec2 uv) {
  vec3 c = dec(texture(uSrc, uv).rgb);
  float l = max(c.r, max(c.g, c.b));
  float knee = uThreshold * 0.5;
  float soft = clamp(l - uThreshold + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee + 1e-4);
  float w = max(soft, l - uThreshold) / max(l, 1e-4);
  // keep fireflies (single bright texels) from flashing
  return c * w / (1.0 + l * 0.02);
}
void main() {
  vec2 o = uTexel * 0.5;
  vec3 c = pick(vUv + vec2(-o.x, -o.y)) + pick(vUv + vec2(o.x, -o.y)) + pick(vUv + vec2(-o.x, o.y)) + pick(vUv + vec2(o.x, o.y));
  gl_FragColor = vec4(c * 0.25, 1.0);
}
`;

const DOWN = /* glsl */ `
uniform sampler2D uSrc;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec2 t = uTexel;
  vec3 a = texture(uSrc, vUv + t * vec2(-2.0, -2.0)).rgb;
  vec3 b = texture(uSrc, vUv + t * vec2(0.0, -2.0)).rgb;
  vec3 c = texture(uSrc, vUv + t * vec2(2.0, -2.0)).rgb;
  vec3 d = texture(uSrc, vUv + t * vec2(-2.0, 0.0)).rgb;
  vec3 e = texture(uSrc, vUv).rgb;
  vec3 f = texture(uSrc, vUv + t * vec2(2.0, 0.0)).rgb;
  vec3 g = texture(uSrc, vUv + t * vec2(-2.0, 2.0)).rgb;
  vec3 h = texture(uSrc, vUv + t * vec2(0.0, 2.0)).rgb;
  vec3 i = texture(uSrc, vUv + t * vec2(2.0, 2.0)).rgb;
  vec3 j = texture(uSrc, vUv + t * vec2(-1.0, -1.0)).rgb;
  vec3 k = texture(uSrc, vUv + t * vec2(1.0, -1.0)).rgb;
  vec3 l = texture(uSrc, vUv + t * vec2(-1.0, 1.0)).rgb;
  vec3 m = texture(uSrc, vUv + t * vec2(1.0, 1.0)).rgb;
  vec3 o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  gl_FragColor = vec4(o, 1.0);
}
`;

const UP = /* glsl */ `
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uWeight;
varying vec2 vUv;
void main() {
  vec2 t = uTexel;
  vec3 s = texture(uSrc, vUv).rgb * 4.0;
  s += (texture(uSrc, vUv + vec2(t.x, 0.0)).rgb + texture(uSrc, vUv - vec2(t.x, 0.0)).rgb + texture(uSrc, vUv + vec2(0.0, t.y)).rgb + texture(uSrc, vUv - vec2(0.0, t.y)).rgb) * 2.0;
  s += texture(uSrc, vUv + t).rgb + texture(uSrc, vUv - t).rgb + texture(uSrc, vUv + vec2(t.x, -t.y)).rgb + texture(uSrc, vUv + vec2(-t.x, t.y)).rgb;
  gl_FragColor = vec4(s / 16.0 * uWeight, 1.0);
}
`;

const COMPOSITE = /* glsl */ `
uniform sampler2D uHdr;
uniform sampler2D uBloom;
uniform sampler2D uBokeh;   // the soft layer (half resolution), a: how much a nearer blur covers
uniform float uBokehOn;
uniform float uCA;          // lateral colour at the frame's edge (uv)
uniform vec2 uTexel;
uniform float uEnc;
uniform float uBloomK;
uniform float uGrainPx;
uniform float uLift;
uniform vec3 uWB;
uniform float uSat;
uniform float uContrast;
uniform float uSharp;
uniform float uGrain;
uniform float uVig;
uniform float uFrame;
uniform float uRain;
uniform float uTime;
uniform float uAspect;
uniform float uPixel;
uniform vec3 uPal[32];
uniform int uPalN;
varying vec2 vUv;

${DEC}
${LENS}
// a filmic shoulder (Narkowicz's ACES fit) on one value
float filmic(float x) {
  x *= 0.6;
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
vec3 filmic3(vec3 x) { return vec3(filmic(x.r), filmic(x.g), filmic(x.b)); }
vec3 tonemap(vec3 x) {
  float m = max(max(x.r, x.g), x.b);
  float tm = filmic(m);
  // path to white (AgX-like): as a colour nears the shoulder its weaker channels catch up, geometrically,
  // so the middle channel leads (sodium-lit or low-sun orange goes gold, then white) and no bright face
  // stays a flat neon of one hue
  float k = smoothstep(0.45, 1.0, tm);
  x += k * 0.45 * (sqrt(max(x, 0.0) * m) - x);
  vec3 hue = x * (tm / max(m, 1e-6));
  // highlights take the per-channel path to white
  return mix(hue, filmic3(x), smoothstep(0.6, 1.0, tm));
}
// saturation that cannot clip: a channel may fall to 40 % of its value, never to 0 (a deep orange keeps
// its green and blue instead of posterizing), and colours already saturated gain less
vec3 saturate3(vec3 c, float s) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  float chroma = (mx - mn) / max(mx, 1e-4);
  float se = s > 1.0 ? mix(s, 1.0 + (s - 1.0) * 0.35, smoothstep(0.55, 0.95, chroma)) : s;
  return clamp(max(mix(vec3(l), c, se), c * 0.4), 0.0, 1.0);
}
vec3 look(vec3 hdr) {
  vec3 c = tonemap(hdr * uWB);
  c = saturate3(c, uSat);
  // vibrance: pale colours (a hazy blue sky, the bay) gain more than the saturated paint
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  c = saturate3(c, 1.0 + 0.22 * (1.0 - (mx - mn) / max(mx, 1e-4)));
  // a gentle S around the middle
  c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);
  return c;
}
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float bayer4(vec2 p) {
  ivec2 q = ivec2(mod(p, 4.0));
  int i = q.x + q.y * 4;
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(m[i]) + 0.5) / 16.0;
}

// Catmull-Rom bicubic in 9 bilinear taps (the scene upscaled to the canvas stays sharp, no bilinear mush)
vec3 bicubic(vec2 uv) {
  vec2 size = 1.0 / uTexel;
  vec2 p = uv * size - 0.5;
  vec2 tc = floor(p) + 0.5;
  vec2 f = p - floor(p);
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 o12 = w2 / w12;
  vec2 t0 = (tc - 1.0) * uTexel, t3 = (tc + 2.0) * uTexel, t12 = (tc + o12) * uTexel;
  vec3 r = (texture(uHdr, vec2(t0.x, t0.y)).rgb * w0.x + texture(uHdr, vec2(t12.x, t0.y)).rgb * w12.x + texture(uHdr, vec2(t3.x, t0.y)).rgb * w3.x) * w0.y
         + (texture(uHdr, vec2(t0.x, t12.y)).rgb * w0.x + texture(uHdr, vec2(t12.x, t12.y)).rgb * w12.x + texture(uHdr, vec2(t3.x, t12.y)).rgb * w3.x) * w12.y
         + (texture(uHdr, vec2(t0.x, t3.y)).rgb * w0.x + texture(uHdr, vec2(t12.x, t3.y)).rgb * w12.x + texture(uHdr, vec2(t3.x, t3.y)).rgb * w3.x) * w3.y;
  return max(r, vec3(0.0));
}
void main() {
  // how many canvas pixels each scene pixel covers: above ~1.05 the scene is upscaled here
  float upscale = uTexel.x / max(abs(dFdx(vUv.x)), 1e-7);
  vec3 hdr;
  float sharpK = 1.0;
  if (uDof.x > 0.0) {
    float r = max(abs(signedCoc(vUv, focusInv())), uLens.x);
    float k = 0.0;
    vec3 soft = vec3(0.0);
    if (uBokehOn > 0.5) {
      // the soft layer, its red and blue a hair apart toward the edges (lateral colour)
      vec2 ca = (vUv - 0.5) * uCA;
      vec4 bk = texture(uBokeh, vUv);
      soft = vec3(texture(uBokeh, vUv + ca).r, bk.g, texture(uBokeh, vUv - ca).b);
      k = max(smoothstep(1.4, 3.0, r), smoothstep(0.02, 0.2, bk.a));
    }
    if (k < 1.0) {
      vec3 sh = dec(upscale > 1.05 ? bicubic(vUv) : texture(uHdr, vUv).rgb);
      float rs = min(r, uBokehOn > 0.5 ? 3.0 : 2.5);
      if (rs > 0.35) {
        vec3 acc = sh;
        float rot = ign(gl_FragCoord.xy) * 6.2831853;
        for (int i = 0; i < 12; i++) {
          float fi = float(i) + 0.5;
          float a = fi * 2.3999632 + rot;
          acc += dec(texture(uHdr, vUv + vec2(cos(a), sin(a)) * sqrt(fi / 12.0) * rs * uTexel).rgb);
        }
        sh = mix(sh, acc / 13.0, smoothstep(0.35, 0.7, rs));
      }
      hdr = mix(sh, soft, k);
    } else {
      hdr = soft;
    }
    sharpK = 1.0 - smoothstep(0.3, 1.0, r);
  } else {
    hdr = dec(upscale > 1.05 ? bicubic(vUv) : texture(uHdr, vUv).rgb);
  }
  hdr += texture(uBloom, vUv).rgb * uBloomK;
  vec3 c = look(hdr);
  if (uSharp * sharpK > 0.0) {
    vec3 n = look(dec(texture(uHdr, vUv + vec2(0.0, uTexel.y)).rgb));
    vec3 s = look(dec(texture(uHdr, vUv - vec2(0.0, uTexel.y)).rgb));
    vec3 e = look(dec(texture(uHdr, vUv + vec2(uTexel.x, 0.0)).rgb));
    vec3 w = look(dec(texture(uHdr, vUv - vec2(uTexel.x, 0.0)).rgb));
    // contrast-adaptive sharpening (AMD CAS): strong on soft fine detail, nothing on flat areas,
    // and held back where an edge is already at full contrast, so there are no halos
    vec3 mn = min(c, min(min(n, s), min(e, w)));
    vec3 mx = max(c, max(max(n, s), max(e, w)));
    vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
    float k = clamp(uSharp * 1.7 + 0.12 * smoothstep(1.05, 1.6, upscale), 0.0, 1.0) * sharpK;
    vec3 wgt = amp * (-1.0 / mix(8.0, 5.0, k));
    c = clamp((c + (n + s + e + w) * wgt) / (1.0 + 4.0 * wgt), 0.0, 1.0);
  }
  // rain: no streaks (a photograph at a normal shutter speed shows none); the air between the lens and
  // the bridge is full of lit drops, a veil that lifts the shadows and flattens the frame a little
  if (uRain > 0.0) {
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(c, vec3(l * 0.6 + 0.16), 0.1 * uRain);
  }
  // vignette
  vec2 d = (vUv - 0.5) * vec2(uAspect, 1.0) / max(uAspect, 1.0);
  c *= 1.0 - uVig * smoothstep(0.15, 0.9, dot(d, d) * 2.0);

  // a faint matte: film's blacks are never quite black, and lean cool
  c = c * (1.0 - uLift) + uLift * vec3(0.78, 0.9, 1.25) * 0.5;

  vec3 o = toSrgb(c);
  if (uPixel > 0.5) {
    vec3 lin = c;
    float th = bayer4(gl_FragCoord.xy) - 0.5;
    vec3 q = clamp(o + th * 0.09, 0.0, 1.0);
    float best = 1e9;
    vec3 pick = q;
    for (int i = 0; i < 32; i++) {
      if (i >= uPalN) break;
      vec3 p = uPal[i];
      vec3 dd = (q - p) * vec3(0.9, 1.2, 0.7);
      float dist = dot(dd, dd);
      if (dist < best) { best = dist; pick = p; }
    }
    gl_FragColor = vec4(pick, 1.0);
    return;
  }
  // grain: luminance noise, strongest in the mid-tones, changing a dozen times a second
  vec2 gp = floor(gl_FragCoord.xy / uGrainPx);
  float g = hash(gp + uFrame * 17.31) + hash(gp * 1.37 + uFrame * 3.7) - 1.0;
  float lum = dot(o, vec3(0.299, 0.587, 0.114));
  o += g * uGrain * (0.35 + lum * (1.0 - lum) * 2.4);
  o += (hash(gl_FragCoord.xy + 0.5) - 0.5) / 255.0;
  gl_FragColor = vec4(o, 1.0);
}
`;

export type PostParams = {
  bloom: number;
  threshold: number;
  wb: [number, number, number];
  saturation: number;
  contrast: number;
  sharpen: number;
  grain: number;
  /** the grain's cell: canvas px per CSS px */
  grainPx?: number;
  vignette: number;
  rain: number;
  time: number;
  frame: number;
  /** the lens (see the top): the main pass's depth texture, A (main px m), the resting focus (m), the least and
   * the most blur (main px), how far the focus has moved to the pointer (0..1), the pointer (uv), the far plane,
   * how much it is night (0..1: the lights' lift) */
  dof?: { depth: THREE.Texture; a: number; rest: number; floor: number; max: number; on: number; uv: [number, number]; far: number; night?: number };
  /** how far the view turned since the last frame: where the middle of the frame was then, minus 0.5 (uv) */
  shift?: [number, number];
};

export type Post = {
  resize: (srcW: number, srcH: number) => void;
  render: (renderer: THREE.WebGLRenderer, src: THREE.Texture, p: PostParams) => void;
  /** compile every pass's shader off the main thread (KHR_parallel_shader_compile) before the first render */
  compile: (renderer: THREE.WebGLRenderer) => Promise<unknown>;
  dispose: () => void;
};

const LEVELS = 6;
// a light: from 1 (HDR; ~0.67 on screen) up, fully from 3; lifted 2.6x at night, ~1.4x by day (the glitter
// on the water stays a soft shimmer)
const HL: [number, number] = [1, 3];
const HL_LIFT = 2.6;
const DAY_LIFT = 0.25;
// the shutter: this frame's share of the soft layer (2 / 3, ~1.5 frames of exposure)
const SHUTTER_K = 2 / 3;
const RIM = 1.1;
const CAT = 0.32;

export function createPost(opts: { floatOK: boolean; enc: boolean; pixel: boolean; palette: string[] }): Post {
  const type = opts.floatOK ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const mkRT = () =>
    new THREE.WebGLRenderTarget(2, 2, { type, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
  const levels = Array.from({ length: LEVELS }, mkRT);
  // the soft layer needs float targets (HDR, a signed CoC); without them the composite's small disc does it all
  const bokehOK = opts.floatOK && !opts.pixel;
  // the prepass writes two targets: the scene without its lights, and the lights
  const preRT = new THREE.WebGLRenderTarget(2, 2, { type, count: 2, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
  const gatherRT = mkRT(), bokehRT = mkRT();
  // the shutter's history (ping-pong) and the eased focus (two 1 x 1 targets)
  const hist = [mkRT(), mkRT()];
  const mk1 = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  const focusRT = bokehOK ? [mk1(), mk1()] : [];
  let hi = 0, fi = 0, histOK = false, focusOK = false, lastT = -1;
  const tileRT = new THREE.WebGLRenderTarget(2, 2, { type, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  let tw = 1, th = 1;
  const mk = (frag: string, uniforms: Record<string, THREE.IUniform>, blending: THREE.Blending = THREE.NoBlending) =>
    new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false, blending });
  const pre = mk(PREFILTER, { uSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uEnc: { value: opts.enc ? 1 : 0 }, uThreshold: { value: 1.2 } });
  const down = mk(DOWN, { uSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
  const up = mk(UP, { uSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uWeight: { value: 1 } }, THREE.AdditiveBlending);
  // the lens's uniforms, shared by the prepass and the composite
  const lens = {
    uDepth: { value: null as THREE.Texture | null },
    uDof: { value: new THREE.Vector4(0, 0, 0, 1) },
    uFocusUv: { value: new THREE.Vector2(0.5, 0.5) },
    uMainTexel: { value: new THREE.Vector2() },
    uFocus: { value: null as THREE.Texture | null },
  };
  // the eased focus is read from its target where there is one (float targets), else straight from the depth
  const focusDefs: Record<string, string> = bokehOK ? { GG_FOCUS_TEX: "" } : {};
  const bPre = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERT,
    fragmentShader: BOKEH_PRE,
    defines: focusDefs,
    uniforms: { ...lens, uHdr: { value: null }, uEnc: { value: opts.enc ? 1 : 0 }, uHl: { value: new THREE.Vector2(...HL) }, uLift: { value: HL_LIFT }, uLens: { value: new THREE.Vector3() } },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });
  const bShutter = mk(SHUTTER, { uCur: { value: bokehRT.texture }, uHist: { value: null }, uShift: { value: new THREE.Vector2() }, uK: { value: 1 } });
  const bFocus = mk(FOCUS, { ...lens, uPrev: { value: null }, uK: { value: 1 }, uLens: { value: new THREE.Vector3(0, 0, 1) } });
  const bTile = mk(BOKEH_TILE, { uSrc: { value: preRT.texture }, uSize: { value: new THREE.Vector2() } });
  const bGather = mk(BOKEH_GATHER, { uSrc: { value: preRT.texture }, uTile: { value: tileRT.texture }, uTileN: { value: new THREE.Vector2(1, 1) }, uTexel: { value: new THREE.Vector2() }, uG: { value: new THREE.Vector4() }, uAspect: { value: 1 } });
  const bTent = mk(TENT, { uSrc: { value: gatherRT.texture }, uTexel: { value: new THREE.Vector2() } });
  const bScatter = new THREE.ShaderMaterial({
    vertexShader: BOKEH_SCATTER_VERT,
    fragmentShader: BOKEH_SCATTER_FRAG,
    uniforms: { uLight: { value: preRT.textures[1] }, uSize: { value: new THREE.Vector2() }, uS: { value: new THREE.Vector2(CAT, 1) }, uRim: { value: RIM } },
    depthTest: false,
    depthWrite: false,
    transparent: true,
    // add the discs' light, keep the gather's alpha (the near-blur cover)
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });
  // one point per half-resolution pixel, placed in the vertex shader (no attributes)
  const pointsGeo = new THREE.BufferGeometry();
  const points = new THREE.Points(pointsGeo, bScatter);
  points.frustumCulled = false;
  const pointsScene = new THREE.Scene();
  pointsScene.add(points);
  // the palette in display (sRGB) values, as the dither compares them
  const pal = opts.palette.slice(0, 32).map((h) => {
    const n = parseInt(h.slice(1), 16);
    return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  });
  while (pal.length < 32) pal.push(new THREE.Vector3());
  const comp = mk(COMPOSITE, {
    ...lens,
    uHdr: { value: null },
    uBloom: { value: null },
    uBokeh: { value: bokehRT.texture },
    uBokehOn: { value: 0 },
    uCA: { value: 0.0012 },
    uLens: { value: new THREE.Vector3(0, 0, 1) },
    uTexel: { value: new THREE.Vector2() },
    uEnc: { value: opts.enc ? 1 : 0 },
    uBloomK: { value: 0.05 },
    uWB: { value: new THREE.Vector3(1, 1, 1) },
    uSat: { value: 1.08 },
    uContrast: { value: 0.12 },
    uSharp: { value: 0 },
    uGrain: { value: 0.012 },
    uGrainPx: { value: 1 },
    uLift: { value: opts.pixel ? 0 : 0.016 },
    uVig: { value: 0.18 },
    uFrame: { value: 0 },
    uRain: { value: 0 },
    uTime: { value: 0 },
    uAspect: { value: 1 },
    uPixel: { value: opts.pixel ? 1 : 0 },
    uPal: { value: pal },
    uPalN: { value: Math.min(32, opts.palette.length) },
  });
  comp.defines = { ...focusDefs };
  const tri = fullscreenTriangle(pre);
  const scene = new THREE.Scene();
  scene.add(tri);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  let sw = 2, sh = 2, hw = 2, hh = 2;
  // the glow's widest level: a sixth on big, dense canvases, so lamps and glints glow as wide as before
  let active = 5;
  const draw = (renderer: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) => {
    tri.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(scene, cam);
  };
  return {
    compile(renderer) {
      const all = new THREE.Scene();
      for (const m of [pre, down, up, comp, bPre, bTile, bGather, bTent, bShutter, bFocus]) all.add(new THREE.Mesh(tri.geometry, m));
      const pts = new THREE.Points(pointsGeo, bScatter);
      pts.frustumCulled = false;
      all.add(pts);
      return renderer.compileAsync(all, cam);
    },
    resize(w, h) {
      sw = w;
      sh = h;
      let lw = Math.max(2, Math.round(w / 2)), lh = Math.max(2, Math.round(h / 2));
      hw = lw;
      hh = lh;
      for (const l of levels) {
        l.setSize(lw, lh);
        lw = Math.max(2, Math.round(lw / 2));
        lh = Math.max(2, Math.round(lh / 2));
      }
      if (bokehOK) {
        preRT.setSize(hw, hh);
        gatherRT.setSize(hw, hh);
        bokehRT.setSize(hw, hh);
        for (const t of hist) t.setSize(hw, hh);
        histOK = false;
        tw = Math.ceil(hw / 12);
        th = Math.ceil(hh / 12);
        tileRT.setSize(tw, th);
        pointsGeo.setDrawRange(0, hw * hh);
      }
      comp.uniforms.uAspect.value = w / Math.max(1, h);
      active = w > 2000 ? 6 : 5;
    },
    render(renderer, src, p) {
      const u = comp.uniforms;
      lens.uMainTexel.value.set(1 / sw, 1 / sh);
      let bokehOn = false;
      let soft: THREE.Texture = bokehRT.texture;
      // the frames' spacing (s): anything but a normal step (the first frame, a still frame, a return to the
      // tab) starts the shutter and the eased focus afresh
      const dt = p.time - lastT;
      lastT = p.time;
      const fresh = !(dt > 0 && dt < 0.25);
      if (p.dof && !opts.pixel) {
        lens.uDepth.value = p.dof.depth;
        lens.uDof.value.set(p.dof.a, 1 / p.dof.rest, p.dof.on, Math.log2(p.dof.far + 1));
        lens.uFocusUv.value.set(...p.dof.uv);
        u.uLens.value.set(p.dof.floor, p.dof.max, 1);
        if (bokehOK) {
          // the pointer's focus eases (~0.12 s) instead of snapping as it crosses a cable or a tower's edge
          bFocus.uniforms.uPrev.value = focusRT[fi].texture;
          bFocus.uniforms.uK.value = fresh || !focusOK ? 1 : 1 - Math.exp(-dt / 0.12);
          draw(renderer, bFocus, focusRT[fi ^ 1]);
          fi ^= 1;
          focusOK = true;
          lens.uFocus.value = focusRT[fi].texture;
        }
        // the soft layer, at half resolution
        const k = hw / sw, maxR = p.dof.max * k;
        if (bokehOK && maxR >= 1.5) {
          bokehOn = true;
          bPre.uniforms.uHdr.value = src;
          bPre.uniforms.uLens.value.set(p.dof.floor, p.dof.max, k);
          bPre.uniforms.uLift.value = 1 + (HL_LIFT - 1) * Math.max(p.dof.night ?? 1, DAY_LIFT);
          draw(renderer, bPre, preRT);
          bTile.uniforms.uSize.value.set(hw, hh);
          draw(renderer, bTile, tileRT);
          const g = bGather.uniforms;
          // 2.2 samples per px^2 of the widest disc's radius (0.7 per px^2 of its area), 12..128
          g.uG.value.set(maxR, 2.2, p.dof.floor * k, CAT);
          g.uTileN.value.set(tw, th);
          g.uTexel.value.set(1 / hw, 1 / hh);
          g.uAspect.value = sw / Math.max(1, sh);
          draw(renderer, bGather, gatherRT);
          bTent.uniforms.uTexel.value.set(1 / hw, 1 / hh);
          draw(renderer, bTent, bokehRT);
          const sc = bScatter.uniforms;
          sc.uSize.value.set(hw, hh);
          sc.uS.value.set(CAT, sw / Math.max(1, sh));
          renderer.autoClear = false;
          renderer.setRenderTarget(bokehRT);
          renderer.render(pointsScene, cam);
          // the shutter
          const su = bShutter.uniforms;
          su.uHist.value = hist[hi].texture;
          su.uShift.value.set(p.shift?.[0] ?? 0, p.shift?.[1] ?? 0);
          su.uK.value = fresh || !histOK ? 1 : SHUTTER_K;
          draw(renderer, bShutter, hist[hi ^ 1]);
          hi ^= 1;
          histOK = true;
          soft = hist[hi].texture;
        } else {
          histOK = false;
        }
      } else {
        lens.uDof.value.x = 0;
        histOK = false;
      }
      // the glow: from the soft layer when there is one (it wraps the discs), else from the scene
      const bloomOn = p.bloom > 0 && opts.floatOK;
      if (bloomOn) {
        pre.uniforms.uSrc.value = bokehOn ? soft : src;
        pre.uniforms.uEnc.value = bokehOn ? 0 : opts.enc ? 1 : 0;
        pre.uniforms.uTexel.value.set(1 / (bokehOn ? hw : sw), 1 / (bokehOn ? hh : sh));
        pre.uniforms.uThreshold.value = p.threshold;
        draw(renderer, pre, levels[0]);
        for (let i = 1; i < active; i++) {
          down.uniforms.uSrc.value = levels[i - 1].texture;
          down.uniforms.uTexel.value.set(1 / levels[i - 1].width, 1 / levels[i - 1].height);
          draw(renderer, down, levels[i]);
        }
        renderer.autoClear = false;
        for (let i = active - 1; i > 0; i--) {
          up.uniforms.uSrc.value = levels[i].texture;
          up.uniforms.uTexel.value.set(1 / levels[i].width, 1 / levels[i].height);
          up.uniforms.uWeight.value = 0.85;
          draw(renderer, up, levels[i - 1]);
        }
      }
      u.uBokehOn.value = bokehOn ? 1 : 0;
      u.uBokeh.value = soft;
      u.uHdr.value = src;
      u.uBloom.value = levels[0].texture;
      u.uTexel.value.set(1 / sw, 1 / sh);
      u.uBloomK.value = bloomOn ? p.bloom : 0;
      u.uWB.value.set(...p.wb);
      u.uSat.value = p.saturation;
      u.uContrast.value = p.contrast;
      if (!opts.pixel) u.uSharp.value = p.sharpen;
      u.uGrain.value = opts.pixel ? 0 : p.grain;
      u.uGrainPx.value = Math.max(1, Math.round(p.grainPx ?? 1));
      u.uVig.value = opts.pixel ? p.vignette * 0.5 : p.vignette;
      u.uFrame.value = p.frame;
      u.uRain.value = opts.pixel ? 0 : p.rain;
      u.uTime.value = p.time;
      draw(renderer, comp, null);
    },
    dispose() {
      for (const l of [...levels, preRT, gatherRT, bokehRT, tileRT, ...hist, ...focusRT]) l.dispose();
      for (const m of [pre, down, up, comp, bPre, bTile, bGather, bTent, bScatter, bShutter, bFocus]) m.dispose();
      tri.geometry.dispose();
      pointsGeo.dispose();
    },
  };
}
