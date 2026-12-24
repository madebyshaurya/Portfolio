// The sky over the Golden Gate: a single-scattering atmosphere (Rayleigh, Mie,
// ozone, an isotropic multiple-scattering term) driven by the real sun and
// moon (../astro.ts).
//
// - JS side (`atmosphere`): the same model, coarse, for what the scene's
//   lighting needs once every few seconds: the sun's and the moon's light at
//   the overlook after the air, and the sky's light on up-facing and vertical
//   surfaces.
// - GPU side: two small sky-view tables (azimuth x elevation, radiance per unit
//   of light above the air, one for the sun and one for the moon), re-rendered
//   when the light moves; ATMOS_GLSL's ggSky() reads them.
// - The dome: the tables, the sun's disc with limb darkening, the moon's disc
//   with its phase and maria, a cloud slab (cumulus to stratus, marched
//   through its thickness: lit tops, flat grey bases, blue gaps) and a cirrus
//   veil that follow the weather's cloud cover, rain shafts, and Karl over
//   everything when the marine layer is deep. Drawn last among opaques at the
//   far plane.
// - Twilight: the light that feeds multiple scattering leans toward the sun
//   once it is near or below the horizon, so the anti-solar side keeps the
//   Earth's shadow cool and the Belt of Venus pale, as in photographs.
// - Stars and planets: points that only show where the dome's clouds leave
//   clear sky (they are weighted by 1 - destination alpha).
//
// Units: the sun above the air gives an irradiance of 1. A white Lambert
// surface under a high sun is then ~0.3, the clear zenith ~0.05.

import * as THREE from "three";
import type { Point, Vec3 as AVec3 } from "../astro";
import { ATMOS_GLSL, NOISE_GLSL, type SharedUniforms } from "./atmosphere.glsl";

const RE = 6360e3;
const RA = 6460e3;
const OZONE: [number, number, number] = [0.65e-6, 1.881e-6, 0.085e-6];
export const BETA_R: [number, number, number] = [5.802e-6, 13.558e-6, 33.1e-6];
/** skylight that feeds multiple scattering is itself Rayleigh-blue */
const MS_TINT = BETA_R.map((b) => Math.pow(b / BETA_R[1], 0.25)) as [number, number, number];
/** the sun's colour above the air (a 5800 K disc through the eye's primaries) */
export const SUN_TOP: [number, number, number] = [1.0, 0.97, 0.92];
export const SKY_LUT = { w: 192, h: 96 } as const;

export type AirParams = {
  /** Mie scattering coefficient at sea level, 1/m */
  betaM: number;
  /** Mie scale height, m */
  hm: number;
  /** Mie asymmetry */
  g: number;
  /** multiple-scattering strength */
  ms: number;
};

type V3 = [number, number, number];

// ---- the JS model -----------------------------------------------------------------

function exitDist(oy: number, rdx: number, rdy: number, rdz: number, R: number, ox = 0, oz = 0) {
  const b = ox * rdx + oy * rdy + oz * rdz;
  const c = ox * ox + oy * oy + oz * oz - R * R;
  const d = b * b - c;
  if (d < 0) return -1;
  return -b + Math.sqrt(d);
}
function groundHit(ox: number, oy: number, oz: number, rdx: number, rdy: number, rdz: number) {
  const b = ox * rdx + oy * rdy + oz * rdz;
  const c = ox * ox + oy * oy + oz * oz - RE * RE;
  const d = b * b - c;
  if (d < 0) return -1;
  const t = -b - Math.sqrt(d);
  return t > 0 ? t : -1;
}

/** transmittance from a point (centre-of-earth frame, y up) toward a direction, to space.
 * wide: a camera channel is a band, not one wavelength; at long air masses its least-scattered end
 * carries the light, so the Rayleigh part is averaged over the band (x0.8, x1.2) */
function transToSpace(px: number, py: number, pz: number, l: V3, air: AirParams, steps = 10, wide = false): V3 {
  if (groundHit(px, py, pz, l[0], l[1], l[2]) > 0) return [0, 0, 0];
  const tm = exitDist(py, l[0], l[1], l[2], RA, px, pz);
  if (tm <= 0) return [1, 1, 1];
  const dt = tm / steps;
  let r = 0, m = 0, o = 0;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) * dt;
    const x = px + l[0] * t, y = py + l[1] * t, z = pz + l[2] * t;
    const h = Math.hypot(x, y, z) - RE;
    r += Math.exp(-h / 8000) * dt;
    m += Math.exp(-h / air.hm) * dt;
    o += Math.max(0, 1 - Math.abs(h - 25000) / 15000) * dt;
  }
  return [0, 1, 2].map((i) => {
    const rest = Math.exp(-(air.betaM * 1.11 * m + OZONE[i] * o));
    const odR = BETA_R[i] * r;
    return rest * (wide ? 0.5 * (Math.exp(-0.8 * odR) + Math.exp(-1.2 * odR)) : Math.exp(-odR));
  }) as V3;
}

/** the light of a source above the air arriving at height h (per unit irradiance), sharp earth shadow */
export function transmittanceAt(h: number, dir: V3, air: AirParams): V3 {
  return transToSpace(0, RE + h, 0, dir, air, 24, true);
}

/** sky radiance per unit source irradiance toward view (unit, y up), light toward l */
function skyRadiance(h: number, view: V3, l: V3, air: AirParams, steps = 14): V3 {
  const oy = RE + h;
  let tmax = exitDist(oy, view[0], view[1], view[2], RA);
  const tg = groundHit(0, oy, 0, view[0], view[1], view[2]);
  if (tg > 0) tmax = tg;
  const mu = view[0] * l[0] + view[1] * l[1] + view[2] * l[2];
  const pr = (3 / (16 * Math.PI)) * (1 + mu * mu);
  const g = air.g;
  const pm = (3 / (8 * Math.PI)) * ((1 - g * g) * (1 + mu * mu)) / ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5));
  const soft = norm3([l[0], l[1] + 0.07, l[2]]);
  const msW = twilightMsWeight(mu, l[1]);
  const msTint = twilightMsTint(mu, l[1]);
  const L: V3 = [0, 0, 0];
  const T: V3 = [1, 1, 1];
  for (let i = 0; i < steps; i++) {
    const a = i / steps, b = (i + 1) / steps;
    const t = tmax * ((a + b) / 2) ** 2;
    const dt = tmax * (b * b - a * a);
    const px = view[0] * t, py = oy + view[1] * t, pz = view[2] * t;
    const hh = Math.hypot(px, py, pz) - RE;
    const dR = Math.exp(-hh / 8000), dM = Math.exp(-hh / air.hm), dO = Math.max(0, 1 - Math.abs(hh - 25000) / 15000);
    const tl = transToSpace(px, py, pz, l, air, 6);
    const ts0 = transToSpace(px, py, pz, soft, air, 4);
    const rr = Math.hypot(px, py, pz);
    const up = (dh: number) => transToSpace(px * (1 + dh / rr), py * (1 + dh / rr), pz * (1 + dh / rr), l, air, 4);
    const t5 = up(5000), t16 = up(16000), t35 = up(35000);
    const ts = [0, 1, 2].map((c) => 0.25 * (ts0[c] + t5[c] + t16[c] + t35[c]) * MS_TINT[c]);
    for (let c = 0; c < 3; c++) {
      const ext = BETA_R[c] * dR + air.betaM * 1.11 * dM + OZONE[c] * dO;
      const s = (BETA_R[c] * dR * pr + air.betaM * dM * pm) * tl[c] + (BETA_R[c] * dR + air.betaM * dM * 0.25) * air.ms * msW * msTint[c] * ts[c];
      const st = Math.exp(-ext * dt);
      L[c] += (T[c] * s * (1 - st)) / Math.max(ext, 1e-14);
      T[c] *= st;
    }
  }
  return L;
}
/** twilight: multiple scattering's light comes from the bright sky toward the sun once the sun is low,
 * so weight it by the angle from the sun (same as the GPU table) */
function twilightMsWeight(mu: number, sunY: number) {
  const t = Math.max(0, Math.min(1, (0.1 - sunY) / 0.13));
  const tw = t * t * (3 - 2 * t);
  const side = 0.5 + 0.5 * mu;
  return 1 + tw * (0.45 + 1.35 * side * side - 1);
}
const TWI_TINT: V3 = [0.3, 0.75, 2.2];
const BELT_TINT: V3 = [0.75, 0.68, 1.5];
function twilightMsTint(mu: number, sunY: number): V3 {
  const t = Math.max(0, Math.min(1, (0.1 - sunY) / 0.13));
  const tw = t * t * (3 - 2 * t);
  const s2 = (0.5 + 0.5 * mu) ** 2;
  return [0, 1, 2].map((i) => 1 + tw * (TWI_TINT[i] + (1 - TWI_TINT[i]) * s2 - 1)) as V3;
}
const norm3 = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

export type SkyLight = {
  /** light at the eye from a unit source (transmittance) */
  trans: V3;
  /** sky radiance-equivalent on an up-facing white surface (E/pi), per unit source */
  up: V3;
  /** sky part for a vertical surface, averaged over azimuth (E/pi), per unit source */
  vert: V3;
  /** mean radiance of the horizon band (elev 0..6 deg), per unit source */
  horizon: V3;
};

/** what one source (sun or moon, direction in three world: y up) does to the light at height h */
export function skyLight(h: number, l: V3, air: AirParams): SkyLight {
  const up: V3 = [0, 0, 0];
  const vert: V3 = [0, 0, 0];
  const horizon: V3 = [0, 0, 0];
  const els = [4, 12, 24, 40, 60, 80];
  const nAz = 10;
  let wUp = 0, wV = 0, nH = 0;
  for (const eDeg of els) {
    const e = (eDeg * Math.PI) / 180;
    // the band's solid angle weight: cos(e) de, de spacing irregular but fine for this
    for (let k = 0; k < nAz; k++) {
      const az = ((k + 0.5) / nAz) * 2 * Math.PI;
      const v: V3 = [Math.cos(e) * Math.sin(az), Math.sin(e), -Math.cos(e) * Math.cos(az)];
      const L = skyRadiance(h, v, l, air);
      const wu = Math.sin(e) * Math.cos(e);
      const wv = Math.cos(e) * Math.cos(e);
      for (let c = 0; c < 3; c++) {
        up[c] += L[c] * wu;
        vert[c] += L[c] * wv;
        if (eDeg <= 12) horizon[c] += L[c];
      }
      wUp += Math.cos(e);
      wV += Math.cos(e);
      if (eDeg <= 12) nH++;
    }
  }
  // E_up = int L cos(theta) dw over the hemisphere; mean(L cos) * 2pi, then / pi
  for (let c = 0; c < 3; c++) {
    up[c] = ((up[c] / wUp) * 2 * Math.PI) / Math.PI;
    // a vertical wall sees half the sky; its cosine-weighted mean is ~1/pi of 2pi * mean L * 0.5
    vert[c] = ((vert[c] / wV) * Math.PI) / Math.PI;
    horizon[c] /= nH;
  }
  return { trans: transmittanceAt(h, l, air), up, vert, horizon };
}

// ---- GPU: the sky-view tables ------------------------------------------------------

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const LUT_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uLight;
uniform float uEyeH;
uniform vec3 uBetaR;
uniform float uBetaMs;
uniform float uHM;
uniform float uG;
uniform float uMs;
varying vec2 vUv;
const float RE = ${RE.toFixed(1)};
const float RA = ${RA.toFixed(1)};
const vec3 OZ = vec3(${OZONE.map((x) => x.toExponential(4)).join(", ")});
const float PI = 3.14159265;
const vec3 MS_TINT = vec3(${MS_TINT.map((x) => x.toFixed(4)).join(", ")});
float exitD(vec3 ro, vec3 rd, float R) {
  float b = dot(ro, rd), c = dot(ro, ro) - R * R, d = b * b - c;
  return d < 0.0 ? -1.0 : -b + sqrt(d);
}
float groundD(vec3 ro, vec3 rd) {
  float b = dot(ro, rd), c = dot(ro, ro) - RE * RE, d = b * b - c;
  if (d < 0.0) return -1.0;
  float t = -b - sqrt(d);
  return t > 0.0 ? t : -1.0;
}
vec3 trans(vec3 p, vec3 l) {
  if (groundD(p, l) > 0.0) return vec3(0.0);
  float tm = exitD(p, l, RA);
  float dt = tm / 8.0;
  vec3 od = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float h = length(p + l * ((float(i) + 0.5) * dt)) - RE;
    od += (uBetaR * exp(-h / 8000.0) + vec3(uBetaMs * 1.11 * exp(-h / uHM)) + OZ * max(0.0, 1.0 - abs(h - 25000.0) / 15000.0)) * dt;
  }
  return exp(-od);
}
void main() {
  float az = vUv.x * 2.0 * PI;
  float e = -0.06 + (PI * 0.5 + 0.06) * vUv.y * vUv.y;
  vec3 rd = vec3(cos(e) * sin(az), sin(e), -cos(e) * cos(az));
  vec3 ro = vec3(0.0, RE + uEyeH, 0.0);
  float tmax = exitD(ro, rd, RA);
  float tg = groundD(ro, rd);
  if (tg > 0.0) tmax = tg;
  float mu = dot(rd, uLight);
  float pr = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float g = uG;
  float pm = 3.0 / (8.0 * PI) * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  vec3 soft = normalize(uLight + vec3(0.0, 0.07, 0.0));
  // twilight: multiple scattering leans toward the sun (see twilightMsWeight)
  float tw = smoothstep(0.1, -0.03, uLight.y);
  float side = 0.5 + 0.5 * mu;
  float msW = mix(1.0, 0.45 + 1.35 * side * side, tw);
  // ...and away from the sun it is the blue twilight sky's own light (ozone-filtered), not the red sun:
  // the Earth's shadow stays blue-grey under a pale Belt of Venus
  // the Earth's shadow (blue-grey) rises with the sun's depression; the Belt of Venus (pale pink) sits on it
  float eDeg = e * 57.2958, dep = clamp(-uLight.y * 57.2958, 0.0, 8.0);
  float belt = smoothstep(0.5 * dep, 0.5 * dep + 2.5, eDeg) * (1.0 - smoothstep(dep + 3.0, dep + 10.0, eDeg));
  vec3 anti = mix(vec3(${TWI_TINT.join(", ")}), vec3(${BELT_TINT.join(", ")}), belt);
  vec3 msTint = mix(vec3(1.0), mix(anti, vec3(1.0), side * side), tw);
  vec3 L = vec3(0.0), T = vec3(1.0);
  const int N = 28;
  for (int i = 0; i < N; i++) {
    float a = float(i) / float(N), b = float(i + 1) / float(N);
    float t = tmax * 0.25 * (a + b) * (a + b);
    float dt = tmax * (b * b - a * a);
    vec3 p = ro + rd * t;
    float h = length(p) - RE;
    float dR = exp(-h / 8000.0), dM = exp(-h / uHM), dO = max(0.0, 1.0 - abs(h - 25000.0) / 15000.0);
    vec3 ext = uBetaR * dR + vec3(uBetaMs * 1.11 * dM) + OZ * dO;
    vec3 up = p / length(p);
    vec3 msIn = (0.25 * trans(p, soft) + 0.25 * trans(p + up * 5000.0, uLight) + 0.25 * trans(p + up * 16000.0, uLight) + 0.25 * trans(p + up * 35000.0, uLight)) * MS_TINT;
    vec3 S = (uBetaR * dR * pr + vec3(uBetaMs * dM * pm)) * trans(p, uLight)
           + (uBetaR * dR + vec3(uBetaMs * dM * 0.25)) * uMs * msW * msTint * msIn;
    vec3 st = exp(-ext * dt);
    L += T * S * (1.0 - st) / max(ext, vec3(1e-14));
    T *= st;
  }
  gl_FragColor = vec4(L / (1.0 + L), 1.0);
}
`;

// The shared noise tile (256 x 256, RGBA8, tileable, mipmapped), rendered once: the fog's billows and holes
// and the clouds read it with filtered lookups instead of hashing noise per pixel per step.
//   r: warped billows (3 octaves, period 16)       g: coverage fbm (4 octaves, period 8)
//   b: Perlin-Worley (3 Worley octaves + value)    a: fine fbm (3 octaves, period 32)
const NOISE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
float h21(vec2 p, float s) {
  vec3 p3 = fract(vec3(p.xyx + s * 17.13) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float tn(vec2 p, float P, float s) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = h21(mod(i, P), s), b = h21(mod(i + vec2(1.0, 0.0), P), s);
  float c = h21(mod(i + vec2(0.0, 1.0), P), s), d = h21(mod(i + vec2(1.0, 1.0), P), s);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float wor(vec2 p, float P, float s) {
  vec2 i = floor(p), f = fract(p);
  float m = 9.0;
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y));
      vec2 c = mod(i + o, P);
      vec2 d = o + vec2(h21(c, s), h21(c, s + 3.7)) - f;
      m = min(m, dot(d, d));
    }
  return 1.0 - clamp(sqrt(m), 0.0, 1.0);
}
void main() {
  vec2 uv = vUv;
  vec2 q = uv * 16.0;
  q += (vec2(tn(uv * 8.0, 8.0, 1.0), tn(uv * 8.0, 8.0, 2.0)) - 0.5) * 1.4;
  float r = tn(q, 16.0, 3.0) * 0.55 + tn(q * 2.0, 32.0, 4.0) * 0.3 + tn(q * 4.0, 64.0, 5.0) * 0.15;
  vec2 p = uv * 8.0;
  float g = tn(p, 8.0, 6.0) * 0.5 + tn(p * 2.0, 16.0, 7.0) * 0.25 + tn(p * 4.0, 32.0, 8.0) * 0.15 + tn(p * 8.0, 64.0, 9.0) * 0.1;
  float w = wor(uv * 12.0, 12.0, 10.0) * 0.6 + wor(uv * 24.0, 24.0, 11.0) * 0.28 + wor(uv * 48.0, 48.0, 12.0) * 0.12;
  float b = clamp(w * 0.75 + tn(uv * 24.0, 24.0, 13.0) * 0.25, 0.0, 1.0);
  float a = tn(uv * 32.0, 32.0, 14.0) * 0.6 + tn(uv * 64.0, 64.0, 15.0) * 0.28 + tn(uv * 128.0, 128.0, 16.0) * 0.12;
  gl_FragColor = vec4(r, g, b, a);
}
`;

export type SkyLuts = {
  sun: THREE.WebGLRenderTarget;
  moon: THREE.WebGLRenderTarget;
  /** the shared noise tile (rendered on the first update) */
  noise: THREE.WebGLRenderTarget;
  /** re-render both tables (directions in three world) */
  update: (renderer: THREE.WebGLRenderer, sunDir: THREE.Vector3, moonDir: THREE.Vector3, eyeH: number, air: AirParams) => void;
  /** compile the tables' shader off the main thread (KHR_parallel_shader_compile) before the first update */
  compile: (renderer: THREE.WebGLRenderer) => Promise<unknown>;
  dispose: () => void;
};

export function createSkyLuts(floatOK: boolean): SkyLuts {
  const mk = () =>
    new THREE.WebGLRenderTarget(SKY_LUT.w, SKY_LUT.h, {
      type: floatOK ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      generateMipmaps: false,
    });
  const sun = mk();
  const moon = mk();
  const noise = new THREE.WebGLRenderTarget(256, 256, {
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    generateMipmaps: true,
  });
  let noiseDone = false;
  const noiseMat = new THREE.ShaderMaterial({ vertexShader: FULLSCREEN_VERT, fragmentShader: NOISE_FRAG, depthTest: false, depthWrite: false });
  const noiseScene = new THREE.Scene();
  const noiseTri = fullscreenTriangle(noiseMat);
  noiseScene.add(noiseTri);
  const mat = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: LUT_FRAG,
    uniforms: {
      uLight: { value: new THREE.Vector3(0, 1, 0) },
      uEyeH: { value: 143 },
      uBetaR: { value: new THREE.Vector3(...BETA_R) },
      uBetaMs: { value: 1e-4 },
      uHM: { value: 900 },
      uG: { value: 0.76 },
      uMs: { value: 0.1 },
    },
    depthTest: false,
    depthWrite: false,
  });
  const scene = new THREE.Scene();
  const tri = fullscreenTriangle(mat);
  scene.add(tri);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  return {
    sun,
    moon,
    noise,
    update(renderer, sunDir, moonDir, eyeH, air) {
      const prev = renderer.getRenderTarget();
      if (!noiseDone) {
        noiseDone = true;
        renderer.setRenderTarget(noise);
        renderer.render(noiseScene, cam);
      }
      mat.uniforms.uEyeH.value = eyeH;
      mat.uniforms.uBetaMs.value = air.betaM;
      mat.uniforms.uHM.value = air.hm;
      mat.uniforms.uG.value = air.g;
      mat.uniforms.uMs.value = air.ms;
      mat.uniforms.uLight.value.copy(sunDir);
      renderer.setRenderTarget(sun);
      renderer.render(scene, cam);
      mat.uniforms.uLight.value.copy(moonDir);
      renderer.setRenderTarget(moon);
      renderer.render(scene, cam);
      renderer.setRenderTarget(prev);
    },
    compile: (renderer) => Promise.all([renderer.compileAsync(scene, cam), renderer.compileAsync(noiseScene, cam)]),
    dispose() {
      sun.dispose();
      moon.dispose();
      noise.dispose();
      mat.dispose();
      noiseMat.dispose();
      tri.geometry.dispose();
      noiseTri.geometry.dispose();
    },
  };
}

/** a clip-space triangle covering the screen */
export function fullscreenTriangle(mat: THREE.Material): THREE.Mesh {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const m = new THREE.Mesh(g, mat);
  m.frustumCulled = false;
  return m;
}

// ---- the dome -------------------------------------------------------------------------

export type SkyDomeUniforms = {
  uSunDisc: THREE.IUniform<THREE.Vector3>;
  uMoonDisc: THREE.IUniform<THREE.Vector3>;
  uClouds: THREE.IUniform<THREE.Vector4>;
  uCloudWind: THREE.IUniform<THREE.Vector4>;
  /** how far the clouds have drifted (m, world xz), integrated a frame at a time (renderer) */
  uCloudDrift: THREE.IUniform<THREE.Vector2>;
  uCloudLit: THREE.IUniform<THREE.Vector3>;
  uCloudAmb: THREE.IUniform<THREE.Vector3>;
  uMoonGlow: THREE.IUniform<number>;
};

const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vec4 clip = vec4(position.xy, 1.0, 1.0);
  mat4 inv = inverse(projectionMatrix * mat4(mat3(viewMatrix)));
  vec4 w = inv * clip;
  vDir = w.xyz / w.w;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

const DOME_FRAG = /* glsl */ `
${NOISE_GLSL}
${ATMOS_GLSL}
uniform vec3 uSunDisc;
uniform vec3 uMoonDisc;
uniform vec4 uClouds;     // x cumulus/stratus cover, y cirrus amount, z slab base (m), w storm darkness
uniform vec4 uCloudWind;  // xy drift (m/s, world xz), z seed
uniform vec2 uCloudDrift; // how far they have drifted (m): uCloudWind.xy integrated, so a new wind never jumps them
uniform vec3 uCloudLit;   // sun light on the cloud tops
uniform vec3 uCloudAmb;   // sky + city light on the clouds
uniform float uMoonGlow;
varying vec3 vDir;

float hg(float c, float g) { return (1.0 - g * g) / (4.0 * GG_PI * pow(1.0 + g * g - 2.0 * g * c, 1.5)); }

// Loose cumulus only (cu, 0..1): each number gives way to the deck's own as the cover closes, so an overcast
// is untouched. A photographed cumulus has no outline: its rim is thin and the sky shows through it
const float CU_SIG = 0.012;                         // 1/m, how solid it looks (its light keeps SIG)
const vec2 CU_TOP = vec2(0.10, 0.45);               // how deep the domed top thins out: base, per column height
const float CU_RIM = 0.6;                           // the column height at which it is fully there in plan
const float CU_STOP = 0.06;                         // the sky left showing through where the march may stop
const float CU_BASE = 0.2;                          // how softly the flat base firms up (a deck: 0.04)
const float CU_LEAN = 850.0;                        // m the tops lean downwind: upright, the columns had square sides
const vec3 CU_NIGHT = vec3(1.19, 0.95, 0.78);       // by night a little lighter than the navy, hardly warm

// The slab's columns from the shared noise tile: how far up the slab (0..1) the cloud standing at xz
// reaches; 0 is clear air. Coverage (g, ~9 km tile) gates where cloud is; Perlin-Worley (b, ~2.6 km) gives
// the cauliflower domes; a little fine fbm (a) roughens the rims only (strong, it read as crinkled paper).
// Below ~0.15 cover there is no cumulus at all (a clear day shows only cirrus); at high cover the columns
// merge into a lumpy deck. t is the lookup's footprint distance (stretched at grazing angles).
float ggCloudCol(vec2 xz, float t) {
  float cov = uClouds.x;
  vec2 uv = xz / 9000.0 + uCloudWind.z;
  float c = ggNT(uv, ggLod(t, 35.0)).g;
  float th = mix(0.78, 0.18, cov);
  float base = (c - th) / max(1.0 - th, 0.05);
  // (the smaller noises are read only where they can matter: b adds at most 0.45 x its weight and a at most
  // 0.1, so most of the blue is settled by the first read; and a does nothing past n = 0.5)
  float n = base * 1.6, wb = 0.9 - 0.5 * cov;
  if (n + 0.45 * wb < -0.1) return 0.0;
  n += (ggNT(xz / 2600.0 + uCloudWind.z * 1.7, ggLod(t, 10.0)).b - 0.55) * wb;
  if (n < -0.1) return 0.0;
  if (n < 0.5) n -= (ggNT(xz / 1100.0 - uCloudWind.z, ggLod(t, 4.3)).a - 0.45) * 0.22 * (1.0 - smoothstep(0.1, 0.5, n));
  return clamp(n * (1.2 + 0.6 * cov), 0.0, 1.0) * smoothstep(0.1, 0.2, cov);
}
// int_0^x clamp(s, 0, 1) ds
float ggRampInt(float x) { x = max(x, 0.0); return x < 1.0 ? 0.5 * x * x : x - 0.5; }
// the mean over s in 0..1 of clamp(x(s), 0, 1), x running linearly x0..x1
float ggRampMean(float x0, float x1) {
  float dx = x1 - x0;
  return abs(dx) < 1e-4 ? clamp(0.5 * (x0 + x1), 0.0, 1.0) : (ggRampInt(x1) - ggRampInt(x0)) / dx;
}
// The mean density (0..1) over one step whose height fraction in the slab runs h0..h1 while the column's
// top (the heightfield, fetched at the step's two ends) runs c0..c1: a flat base that firms up over e0
// (crisp but never a stair-step), a domed top that thins over e1. Both the height and the column are linear
// along the step and the ramps are integrated exactly, so the result is continuous from pixel to pixel: no
// bisection edges, no jitter grain, and no stacked slices (one column sample per step drew each step's
// height range as a flat pancake: contour lines, wood grain on a deck). Thin columns (a cloud's rim in
// plan) stay translucent, loose cumulus (cu) the most.
float ggColDens(float h0, float h1, float c0, float c1, float cu) {
  float col = 0.5 * (c0 + c1);
  float e0 = mix(0.04, CU_BASE, cu), e1 = mix(0.03 + 0.22 * col, CU_TOP.x + CU_TOP.y * col, cu);
  float m = ggRampMean(h0 / e0, h1 / e0) + ggRampMean((c0 - h0) / e1, (c1 - h1) / e1) - 1.0;
  return max(m, 0.0) * smoothstep(0.02, mix(0.3, CU_RIM, cu), col);
}
// A full overcast seen from below: no columns to march (a deck has no gaps onto the sky). One even, bright
// grey (ggDeckRad: a phone exposes the land, so the deck goes pale, as in ref/20 and ref/24), darker under a
// storm, with only broad, faint variation: one band-limited fetch at ~20 km, faded out toward the horizon,
// where any texture on a plane compresses into horizontal streaks. Haze applied. Cost: 1 fetch per pixel
// (the march it replaces under an overcast, rain or a storm took up to 17 x 3).
vec4 ggDeckSlab(vec3 dir, float b, vec2 drift) {
  float yd = max(dir.y, 0.01);
  float tB = max((b - uEye.y) / yd, 0.0);
  vec2 q = uEye.xz + dir.xz * tB - drift;
  float an = 1.0 / clamp(yd * 1.3, 0.04, 1.0);
  float n = ggNT(q / 20000.0 + 0.61, ggLod(tB * an * 2.0, 80.0)).g;
  float k = 1.0 + (0.4 + 0.3 * uClouds.w) * (n - 0.48) * smoothstep(0.05, 0.4, yd);
  vec3 Lc = ggNightCloud(ggDeckRad(dir), dir) * k * (1.0 - 0.3 * uClouds.w * smoothstep(0.05, 0.5, yd));
  vec3 T = ggTransmittance(uEye + dir * min(tB, 40000.0));
  vec3 hz = ggSky(normalize(vec3(dir.x, max(dir.y, 0.012), dir.z)));
  return vec4(Lc * T + hz * (1.0 - T), 0.0);
}
// (radiance, transmittance) of the cloud slab along dir, haze applied. The clouds are a heightfield (flat
// bases, domed tops) marched in 16 fixed steps; each step integrates the density over its height range
// and lights it from the heightfield itself: the cloud mass above a point toward the sun gives the sun's
// light there (lit tops, shaded flanks), the height in the column gives the sky's (bright tops, grey flat
// bases). Cost: <= 16 x 3 filtered fetches, steps outside the slab skipped (the old relief march with
// bisection and exit walk took ~27 x 4). One more fetch per ray than steps: the column at both ends of each.
vec4 ggCloudSlab(vec3 dir, float cs) {
  float base = uClouds.z;
  float thick = 250.0 + 650.0 * uClouds.x;
  float yd = max(dir.y, 0.01);
  float lo = base - 160.0, hi = base + 160.0 + thick;
  float tIn = (lo - uEye.y) / yd;
  float len = min((hi - lo) / yd, 9000.0);
  // a pixel's footprint on the layer stretches by 1/sin(elevation) along the view: band-limit the
  // heightfield for it, or grazing rows alias into streaks and holes (at 1/(2.5 sin) the dome tops still
  // showed as stacked horizontal stripes ~4 px apart: a ray skimming the tops met a new bump every row)
  float an = 1.0 / clamp(yd * 1.3, 0.04, 1.0);
  const int N = 16;
  float dt = len / float(N);
  const float SIG = 0.02;
  float phase = 0.55 + 2.6 * hg(cs, 0.6) + 0.4 * hg(cs, -0.25);
  float sunY = max(uSunDir.y, 0.05);
  vec2 drift = uCloudDrift;
  // the slab's slow wander (+-150 m over ~24 km): one lookup per ray
  vec2 xzM = (uEye + dir * (tIn + 0.5 * len)).xz - drift;
  float b = base + 300.0 * (ggNT(xzM / 24000.0 + 0.3, 0.0).a - 0.5);
  // a deck's underside is mottled (stratocumulus cells, darker where it is thicker); one band-limited
  // lookup where the ray meets the base (stretched at grazing angles: no wood grain toward the horizon)
  // (an overcast is a deck whatever the slab's own cover: its gaps show the layer above, not sky)
  float deckK = max(smoothstep(0.55, 0.95, uClouds.x), smoothstep(0.15, 0.6, uOvercast));
  // a full overcast (cloudy, rain, a storm): the even deck, no march
  float deckA = smoothstep(0.86, 0.98, deckK);
  if (deckA >= 1.0) return ggDeckSlab(dir, b, drift);
  float cu = 1.0 - deckK;
  float sigSeen = mix(SIG, CU_SIG, cu);
  vec2 lean = uCloudWind.xy * (cu * CU_LEAN / max(length(uCloudWind.xy), 4.0));
  float tB = max((b - uEye.y) / yd, 0.0);
  vec2 mq = uEye.xz + dir.xz * tB - drift;
  float mott = deckK > 0.0 ? ggNT(mq / 14000.0 + 0.61, ggLod(tB * an, 55.0)).g * 0.6 + ggNT(mq / 4200.0 + 0.27, ggLod(tB * an, 16.0)).b * 0.4 : 0.48;
  float mottK = mix(1.0, clamp(1.0 + 0.95 * (mott - 0.48), 0.7, 1.3), deckK);
  // (and in a deck a column's sunny flank is shaded by its neighbours: no white flakes in the gaps)
  float sunK = (1.0 - 0.85 * uOvercast) * (1.0 - 0.6 * uClouds.w) * (1.0 - 0.85 * deckK);
  // the shade of a cumulus base: a neutral grey with only a little of the sky's blue
  // (at night the deck is lit from below by the city: dark, warm, brightest over San Francisco. Loose clouds
  // in that light, no brighter than the sky behind them, read as brown stains: theirs is paler)
  vec3 ambN = ggNightCloud(mix(vec3(dot(uCloudAmb, vec3(0.2126, 0.7152, 0.0722))), uCloudAmb, 0.3), dir, mix(GG_NIGHT_DECK, CU_NIGHT, cu));
  vec3 Lc = vec3(0.0);
  float Tc = 1.0;
  // the steps sit at fixed heights, so a cloud's outline was the union of 16 level slices (stair-stepped,
  // smeared sideways); an offset of the grid breaks that up (the inside is integrated exactly and does not
  // depend on it). Per pixel it was a dither on every rim (IGN: hatching; white noise: a coarse
  // salt-and-pepper fringe at footer size); none at all left wood-grain bands across the clouds. Smooth
  // value noise at ~1-2.5 px, at 70 % of a step: a soft, fine grain on the rims only. Cost: 2 value noises
  vec2 fcJ = gl_FragCoord.xy;
  float jit = 0.5 + 0.7 * clamp(2.2 * (ggNoise(fcJ / 2.5) * 0.65 + ggNoise(fcJ / 1.3 + 17.0) * 0.35 - 0.5), -0.5, 0.5);
  tIn += (jit - 0.5) * dt;
  float hA = (uEye.y + dir.y * tIn - b) / thick;
  float dhs = dir.y * dt / thick;
  // the column at the current step's start (< 0: not fetched yet); each step fetches only its far end
  float cA = -1.0;
  for (int i = 0; i < N; i++) {
    float h0 = hA + float(i) * dhs, h1 = h0 + dhs;
    // (above every column or under the base: nothing to fetch)
    if (min(h0, h1) > 1.0 || max(h0, h1) < 0.0) { cA = -1.0; continue; }
    float t0 = tIn + float(i) * dt, t1 = t0 + dt;
    if (cA < 0.0) cA = ggCloudCol(uEye.xz + dir.xz * t0 - drift - lean * clamp(h0, 0.0, 1.0), t0 * an);
    float cB = ggCloudCol(uEye.xz + dir.xz * t1 - drift - lean * clamp(h1, 0.0, 1.0), t1 * an);
    float dens = ggColDens(h0, h1, cA, cB, cu);
    float g0 = cA - h0, g1 = cB - h1;
    cA = cB;
    if (dens < 1e-3) continue;
    // light it where the ray is seen to enter the cloud within the step (a step is near opaque): through
    // the base or the flank, then about a mean free path in. Lit at the step's middle, every step's light
    // jumped as the first opaque step changed from one pixel row to the next: contour stripes on the
    // cumulus, wood grain on a deck
    float sE = max(clamp(-h0 / max(h1 - h0, 1e-6), 0.0, 1.0), g0 > 0.0 ? 0.0 : clamp(g0 / min(g0 - g1, -1e-6), 0.0, 1.0));
    float sX = (g0 > 0.0 && g1 < 0.0) ? g0 / (g0 - g1) : 1.0;
    float sV = clamp(min(0.5 * (sE + max(sX, sE)), sE + 0.6 / (SIG * dt)), 0.0, 1.0);
    float col = mix(g0 + h0, g1 + h1, sV);
    float hm = clamp(mix(h0, h1, sV), 0.0, col);
    float hRel = hm / max(col, 0.05);
    // the sun down through the cloud above (or in through the side when low), with a multiple-scattering tail
    float above = (col - hm) * thick;
    float odS = SIG * 0.4 * min(above / sunY, 350.0 + 700.0 * col);
    float sunT = exp(-odS) + 0.3 * exp(-odS * 0.08);
    float powder = 1.0 - 0.45 * (1.0 - max(cs, 0.0)) * exp(-above * SIG * 1.5);
    vec3 amb = ambN * mix(mix(0.55, 1.12 - 0.5 * uClouds.w, hRel), 0.5 + 0.15 * hRel, deckK) * (1.0 - 0.45 * uClouds.w * (1.0 - hRel)) * mottK;
    // sunlit tops near white (a cumulus top facing the sun outshines a level white surface)
    vec3 lit = uCloudLit * phase * 1.8 * sunT * powder * sunK + amb;
    float a = 1.0 - exp(-sigSeen * dens * dt);
    Lc += Tc * a * lit;
    Tc *= 1.0 - a;
    // (thin cumulus take longer to get here, so they may stop with a little more sky left)
    if (Tc < mix(0.02, CU_STOP, cu)) break;
  }
  // a deck has no holes onto bright sky: where the heightfield leaves a gap at high cover, the layer
  // above it fills in at the deck's own shade
  float fill = deckK * 0.97;
  if (Tc > 1.0 - fill) {
    float add = Tc - (1.0 - fill);
    Lc += add * ambN * 0.8 * mottK;
    Tc -= add;
  }
  // the last few degrees: many kilometres of cloud field overlap in each pixel, so the layer reads as
  // its mean (a hazy, even band of cloud) rather than single domes, which there alias into streaks
  float far = (1.0 - smoothstep(0.015, 0.12, yd)) * smoothstep(0.1, 0.2, uClouds.x) * 0.8;
  float Tfar = 1.0 - 0.92 * smoothstep(0.1, 0.65, uClouds.x);
  vec3 hz = ggSky(normalize(vec3(dir.x, max(dir.y, 0.012), dir.z)));
  vec3 Lfar = mix(hz * 1.08, ambN * 0.9 + uCloudLit * phase * 0.5 * sunK, 0.3) * (1.0 - Tfar);
  Lc = mix(Lc, Lfar, far);
  Tc = mix(Tc, Tfar, far);
  if (Tc > 0.999) return vec4(0.0, 0.0, 0.0, 1.0);
  // haze between the eye and the slab: far clouds melt into the horizon
  vec3 wp = uEye + dir * (tIn + 0.25 * len);
  vec3 T = ggTransmittance(wp);
  Lc = Lc * T + hz * (1.0 - T) * (1.0 - Tc);
  vec4 res = vec4(Lc, Tc);
  return deckA > 0.0 ? mix(res, ggDeckSlab(dir, b, drift), deckA) : res;
}

void main() {
  vec3 dir = normalize(vDir);
  // the sky as the haze sees it: overcast greys the clear table toward the deck's own light, so no
  // clear-sky horizon glows under a storm
  vec3 L = ggSky(dir);
  float alpha = 0.0;

  // the sun's disc (0.2675 deg), limb darkened
  float cs = dot(dir, uSunDir);
  float rS = 0.00467;
  float dS = acos(clamp(cs, -1.0, 1.0)) / rS;
  vec3 disc = vec3(0.0);
  if (dS < 1.0) {
    float mu = sqrt(1.0 - dS * dS);
    vec3 limb = pow(vec3(mu), vec3(0.42, 0.5, 0.62));
    disc = uSunDisc / (GG_PI * rS * rS) * limb * (1.0 - smoothstep(0.96, 1.0, dS));
  }
  // the moon's disc (0.26 deg) with its phase: a sphere lit from the sun's direction
  float cm = dot(dir, uMoonDir);
  float rM = 0.00454;
  if (cm > cos(rM * 1.05)) {
    vec3 up = abs(uMoonDir.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 bx = normalize(cross(up, uMoonDir));
    vec3 by = cross(uMoonDir, bx);
    vec2 q = vec2(dot(dir, bx), dot(dir, by)) / rM;
    float r2 = dot(q, q);
    if (r2 < 1.0) {
      vec3 n = normalize(bx * q.x + by * q.y - uMoonDir * sqrt(1.0 - r2));
      float lit = max(dot(n, uSunDir), 0.0);
      float maria = 0.72 + 0.28 * smoothstep(0.35, 0.65, ggFbm(q * 2.3 + 4.0, 4));
      float edge = 1.0 - smoothstep(0.92, 1.0, sqrt(r2));
      disc += uMoonDisc * lit * maria * edge / (GG_PI * rM * rM) * 0.25;
    }
  }
  // a little forward glow around the moon in haze
  L += uMoonE * uMoonGlow * exp((cm - 1.0) * 900.0);

  if (dir.y > 0.0) {
    // rain shafts: darker veils hanging from the base near the horizon (same columns as the haze's)
    if (uWet > 0.01) {
      float veil = uWet * ggShaft(dir) * smoothstep(0.1, 0.0, dir.y);
      L = mix(L, L * vec3(0.8, 0.82, 0.86), veil);
    }
    // the cloud slab (not from inside a deep fog bank: the bank's own glow is all the sky there is, and
    // a lit dome seen through it would read as white flakes)
    float inFog = ggFogInside();
    if (uClouds.x > 0.1 && inFog < 0.99) {
      vec4 c = mix(ggCloudSlab(dir, cs), vec4(0.0, 0.0, 0.0, 1.0), inFog);
      L = L * c.a + c.rgb;
      alpha = 1.0 - c.a;
    }
    // cirrus: long streaks at 8 km
    if (uClouds.y > 0.003) {
      float far = smoothstep(90000.0, 20000.0, (uClouds.z - uEye.y) / max(dir.y, 0.01));
      float tc = (8500.0 - uEye.y) / max(dir.y, 0.01);
      vec2 pc = uEye.xz + dir.xz * tc - uCloudDrift * 3.0;
      vec2 qc = mat2(0.94, 0.34, -0.34, 0.94) * pc / vec2(9000.0, 2600.0);
      float nc = ggNoise(qc + uCloudWind.z * 3.0) * 0.6 + ggNoise(qc * vec2(3.1, 5.3)) * 0.3 + ggNoise(qc * vec2(7.0, 13.0)) * 0.1 * far;
      float ac = smoothstep(0.55, 0.95, nc) * uClouds.y * smoothstep(150000.0, 30000.0, tc) * (1.0 - alpha);
      vec3 litc = uCloudLit * (0.5 + 2.0 * hg(cs, 0.7)) + uCloudAmb * 0.9;
      L = mix(L, litc, ac * 0.55);
      alpha = max(alpha, ac * 0.55);
    }
  }
  // (not in the mirror: the water's glitter carries the sun's and moon's reflection, normalised; the disc
  // there was a second, clamped copy of it that the water's coarse mips turned into blinking squares)
  L += disc * (1.0 - alpha) * (1.0 - uMirror);

  // the marine layer, when it is deep enough to be in front of the sky
  vec4 f = ggFog(uEye + dir * 30000.0, ggIgn(gl_FragCoord.xy));
  L = L * f.a + f.rgb;
  alpha = 1.0 - (1.0 - alpha) * f.a;

  gl_FragColor = ggOut(L, alpha);
}
`;

export function createSkyDome(shared: SharedUniforms): { mesh: THREE.Mesh; uniforms: SkyDomeUniforms } {
  const own: SkyDomeUniforms = {
    uSunDisc: { value: new THREE.Vector3() },
    uMoonDisc: { value: new THREE.Vector3() },
    uClouds: { value: new THREE.Vector4(0, 0.2, 1800, 0) },
    uCloudWind: { value: new THREE.Vector4(6, 2, 0, 0) },
    uCloudDrift: { value: new THREE.Vector2() },
    uCloudLit: { value: new THREE.Vector3(1, 1, 1) },
    uCloudAmb: { value: new THREE.Vector3(0.2, 0.2, 0.2) },
    uMoonGlow: { value: 0.002 },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: DOME_VERT,
    fragmentShader: DOME_FRAG,
    uniforms: { ...shared, ...own },
    depthWrite: false,
    depthTest: true,
    depthFunc: THREE.LessEqualDepth,
  });
  const mesh = fullscreenTriangle(mat);
  mesh.renderOrder = 10;
  return { mesh, uniforms: own };
}

// ---- stars and planets ---------------------------------------------------------------

const STAR_VERT = /* glsl */ `
attribute vec4 aStar; // rgb colour x irradiance, w seed
uniform vec3 uEyeS;
uniform float uPxSolid;
uniform float uSize;
uniform float uTimeS;
uniform float uExposureS;
varying vec3 vCol;
void main() {
  vec3 dir = normalize(position);
  vec4 wp = vec4(uEyeS + dir * 60000.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  gl_Position.z = 0.0;
  // extinction rises toward the horizon (air mass)
  float am = 1.0 / max(dir.y + 0.15 * pow(max(dir.y + 0.035, 0.0) + 0.02, -1.25) * 0.02, 0.03);
  float ext = exp(-0.28 * min(am, 30.0));
  float tw = 1.0 + 0.35 * sin(uTimeS * (7.0 + aStar.w * 9.0) + aStar.w * 60.0) * smoothstep(0.5, 0.05, dir.y);
  float area = uSize * uSize * 0.9;
  vCol = aStar.rgb * ext * tw / (uPxSolid * area) * uExposureS;
  gl_PointSize = uSize;
}
`;
const STAR_FRAG = /* glsl */ `
uniform float uEncS;
varying vec3 vCol;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  float k = exp(-r2 * 3.2);
  vec3 col = vCol * k;
  if (uEncS > 0.5) col = col / (1.0 + col);
  gl_FragColor = vec4(col, 0.0);
}
`;

export type StarField = {
  points: THREE.Points;
  /** rebuild positions/brightness for an instant; ENU dirs converted to three world */
  set: (pts: Point[], toThree: (v: AVec3) => [number, number, number]) => void;
  uniforms: Record<string, THREE.IUniform>;
};

const FULL_MOON_E = 2.5e-6;
/** a magnitude's irradiance in scene units (the sun above the air is 1) */
export const magToE = (mag: number) => FULL_MOON_E * Math.pow(10, -0.4 * (mag + 12.7));

export function createStarField(max = 260): StarField {
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array(max * 3);
  const star = new Float32Array(max * 4);
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aStar", new THREE.BufferAttribute(star, 4));
  g.setDrawRange(0, 0);
  const uniforms: Record<string, THREE.IUniform> = {
    uEyeS: { value: new THREE.Vector3() },
    uPxSolid: { value: 1e-6 },
    uSize: { value: 2.2 },
    uTimeS: { value: 0 },
    uExposureS: { value: 1 },
    uEncS: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: STAR_VERT,
    fragmentShader: STAR_FRAG,
    uniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneMinusDstAlphaFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });
  const points = new THREE.Points(g, mat);
  points.frustumCulled = false;
  points.renderOrder = 11;
  return {
    points,
    uniforms,
    set(pts, toThree) {
      let n = 0;
      for (const p of pts) {
        if (n >= max) break;
        if (p.dir[2] < -0.01) continue;
        const t = toThree(p.dir);
        pos.set(t, n * 3);
        const e = magToE(p.mag);
        star.set([p.color[0] * e, p.color[1] * e, p.color[2] * e, (n * 0.6180339) % 1], n * 4);
        n++;
      }
      g.setDrawRange(0, n);
      (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (g.attributes.aStar as THREE.BufferAttribute).needsUpdate = true;
    },
  };
}
