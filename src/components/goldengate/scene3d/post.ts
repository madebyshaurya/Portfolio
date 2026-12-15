// From the scene's light to the picture, like a phone camera would make it:
// - the exposure is already in the HDR buffer (materials apply it, so night
//   values stay well inside half-float range); here: white balance
// - bloom only for what is really bright (lamps, the sun's disc, glints):
//   a soft-threshold prefilter, then a 13-tap downsample chain and a tent
//   upsample (the usual "physically based" bloom), mixed in gently
// - a filmic curve applied hue-preserving (to the brightest channel, the
//   colour's ratios kept), rolling into the per-channel curve only in the
//   highlights so the sun, lamps and glints still go to white; plain ACES
//   per channel turned a clear blue sky milky. Then the phone's saturation
//   and S-curve, then contrast-adaptive sharpening (phones sharpen; it lifts fine detail
//   without halos, and leaves flat sky and water alone)
// - upscaling: when the scene is drawn smaller than the canvas (big screens), a Catmull-Rom
//   bicubic, not bilinear, so the wires and truss stay crisp
// - accommodation: the lens focused like a phone's, on the bridge (hyperfocal: all of it sharp, the scrub
//   at the lens's feet a pixel soft at most); while the pointer rests on the picture the focus eases to
//   what is under it (the nearest depth there), a thin-lens circle of confusion A * |1/s - 1/d| px,
//   so pointing at the near scrub softens the far bridge by about a pixel. A few taps, only where soft
// - a gentle vignette, fine luminance grain, dithering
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

const PREFILTER = /* glsl */ `
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uEnc;
uniform float uThreshold;
varying vec2 vUv;
vec3 dec(vec3 y) {
  vec3 v = uEnc > 0.5 ? y / max(vec3(1e-3), 1.0 - y) : y;
  // a stray NaN/Inf pixel would spread through the whole bloom chain: drop it here
  return vec3(v.x < 6e4 ? max(v.x, 0.0) : 0.0, v.y < 6e4 ? max(v.y, 0.0) : 0.0, v.z < 6e4 ? max(v.z, 0.0) : 0.0);
}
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
uniform sampler2D uDepth;   // the main pass's logarithmic depth
uniform vec4 uDof;          // x: A (px m), y: 1 / the resting focus (1/m), z: pointer focus 0..1, w: log2(far + 1)
uniform vec2 uFocusUv;
uniform vec2 uTexel;
uniform float uEnc;
uniform float uBloomK;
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

vec3 dec(vec3 y) {
  vec3 v = uEnc > 0.5 ? y / max(vec3(1e-3), 1.0 - y) : y;
  // a stray NaN/Inf pixel would spread through the whole bloom chain: drop it here
  return vec3(v.x < 6e4 ? max(v.x, 0.0) : 0.0, v.y < 6e4 ? max(v.y, 0.0) : 0.0, v.z < 6e4 ? max(v.z, 0.0) : 0.0);
}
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

float ggDist(float z) { return exp2(z * uDof.w) - 1.0; }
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
  vec3 hdr = dec(upscale > 1.05 ? bicubic(vUv) : texture(uHdr, vUv).rgb);
  float sharpK = 1.0;
  if (uDof.x > 0.0) {
    float d = ggDist(texture(uDepth, vUv).r);
    // what the pointer rests on: the nearest of five taps around it
    float hz = texture(uDepth, uFocusUv).r;
    hz = min(hz, texture(uDepth, uFocusUv + vec2(6.0, 0.0) * uTexel).r);
    hz = min(hz, texture(uDepth, uFocusUv - vec2(6.0, 0.0) * uTexel).r);
    hz = min(hz, texture(uDepth, uFocusUv + vec2(0.0, 6.0) * uTexel).r);
    hz = min(hz, texture(uDepth, uFocusUv - vec2(0.0, 6.0) * uTexel).r);
    float invS = mix(uDof.y, 1.0 / max(ggDist(hz), 2.0), uDof.z);
    float coc = min(uDof.x * abs(invS - 1.0 / max(d, 0.5)), 2.5);
    if (coc > 0.3) {
      vec3 acc = hdr;
      for (int i = 0; i < 8; i++) {
        float a = float(i) * 2.39996;
        vec2 o = vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 8.0) * coc * uTexel;
        acc += dec(texture(uHdr, vUv + o).rgb);
      }
      hdr = mix(hdr, acc / 9.0, smoothstep(0.3, 0.6, coc));
      sharpK = 1.0 - smoothstep(0.3, 1.0, coc);
    }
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
  float g = hash(gl_FragCoord.xy + uFrame * 17.31) + hash(gl_FragCoord.xy * 1.37 + uFrame * 3.7) - 1.0;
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
  vignette: number;
  rain: number;
  time: number;
  frame: number;
  /** the lens's focus (see the top): the main pass's depth texture, A (px m), the resting focus (m), how far
   * the focus has moved to the pointer (0..1), the pointer (uv), the camera's far plane */
  dof?: { depth: THREE.Texture; a: number; rest: number; on: number; uv: [number, number]; far: number };
};

export type Post = {
  resize: (srcW: number, srcH: number) => void;
  render: (renderer: THREE.WebGLRenderer, src: THREE.Texture, p: PostParams) => void;
  /** compile every pass's shader off the main thread (KHR_parallel_shader_compile) before the first render */
  compile: (renderer: THREE.WebGLRenderer) => Promise<unknown>;
  dispose: () => void;
};

const LEVELS = 6;

export function createPost(opts: { floatOK: boolean; enc: boolean; pixel: boolean; palette: string[] }): Post {
  const type = opts.floatOK ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const mkRT = () =>
    new THREE.WebGLRenderTarget(2, 2, { type, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
  const levels = Array.from({ length: LEVELS }, mkRT);
  const mk = (frag: string, uniforms: Record<string, THREE.IUniform>, blending: THREE.Blending = THREE.NoBlending) =>
    new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false, blending });
  const pre = mk(PREFILTER, { uSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uEnc: { value: opts.enc ? 1 : 0 }, uThreshold: { value: 1.2 } });
  const down = mk(DOWN, { uSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
  const up = mk(UP, { uSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uWeight: { value: 1 } }, THREE.AdditiveBlending);
  // the palette in display (sRGB) values, as the dither compares them
  const pal = opts.palette.slice(0, 32).map((h) => {
    const n = parseInt(h.slice(1), 16);
    return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  });
  while (pal.length < 32) pal.push(new THREE.Vector3());
  const comp = mk(COMPOSITE, {
    uHdr: { value: null },
    uBloom: { value: null },
    uTexel: { value: new THREE.Vector2() },
    uEnc: { value: opts.enc ? 1 : 0 },
    uBloomK: { value: 0.05 },
    uWB: { value: new THREE.Vector3(1, 1, 1) },
    uSat: { value: 1.08 },
    uContrast: { value: 0.12 },
    uSharp: { value: opts.pixel ? 0 : 0.35 },
    uGrain: { value: 0.012 },
    uVig: { value: 0.18 },
    uFrame: { value: 0 },
    uRain: { value: 0 },
    uTime: { value: 0 },
    uAspect: { value: 1 },
    uPixel: { value: opts.pixel ? 1 : 0 },
    uDepth: { value: null },
    uDof: { value: new THREE.Vector4(0, 0, 0, 1) },
    uFocusUv: { value: new THREE.Vector2(0.5, 0.5) },
    uPal: { value: pal },
    uPalN: { value: Math.min(32, opts.palette.length) },
  });
  const tri = fullscreenTriangle(pre);
  const scene = new THREE.Scene();
  scene.add(tri);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  let sw = 2, sh = 2;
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
      for (const m of [pre, down, up, comp]) all.add(new THREE.Mesh(tri.geometry, m));
      return renderer.compileAsync(all, cam);
    },
    resize(w, h) {
      sw = w;
      sh = h;
      let lw = Math.max(2, Math.round(w / 2)), lh = Math.max(2, Math.round(h / 2));
      for (const l of levels) {
        l.setSize(lw, lh);
        lw = Math.max(2, Math.round(lw / 2));
        lh = Math.max(2, Math.round(lh / 2));
      }
      comp.uniforms.uAspect.value = w / Math.max(1, h);
      active = w > 2000 ? 6 : 5;
    },
    render(renderer, src, p) {
      const bloomOn = p.bloom > 0 && opts.floatOK;
      if (bloomOn) {
        pre.uniforms.uSrc.value = src;
        pre.uniforms.uTexel.value.set(1 / sw, 1 / sh);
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
      const u = comp.uniforms;
      u.uHdr.value = src;
      u.uBloom.value = levels[0].texture;
      u.uTexel.value.set(1 / sw, 1 / sh);
      u.uBloomK.value = bloomOn ? p.bloom : 0;
      u.uWB.value.set(...p.wb);
      u.uSat.value = p.saturation;
      u.uContrast.value = p.contrast;
      if (!opts.pixel) u.uSharp.value = p.sharpen;
      u.uGrain.value = opts.pixel ? 0 : p.grain;
      u.uVig.value = opts.pixel ? p.vignette * 0.5 : p.vignette;
      u.uFrame.value = p.frame;
      u.uRain.value = opts.pixel ? 0 : p.rain;
      u.uTime.value = p.time;
      if (p.dof && !opts.pixel) {
        u.uDepth.value = p.dof.depth;
        u.uDof.value.set(p.dof.a, 1 / p.dof.rest, p.dof.on, Math.log2(p.dof.far + 1));
        u.uFocusUv.value.set(...p.dof.uv);
      } else {
        u.uDof.value.x = 0;
      }
      draw(renderer, comp, null);
    },
    dispose() {
      for (const l of levels) l.dispose();
      for (const m of [pre, down, up, comp]) m.dispose();
      tri.geometry.dispose();
    },
  };
}
