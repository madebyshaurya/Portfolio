// Karl and the rain ceiling as one screen-space pass, instead of a march in every material.
//
// The main pass renders without the marine layer (the materials' ggFog returns at once while the shared
// uFog has no density). Then:
// 1. at half resolution, each texel takes the nearest of its 2x2 depths (the main pass's logarithmic
//    depth, turned back into a world position), marches ggFog once along that ray and adds the low
//    cloud ceiling of a wet day (analytic: the straight path through a slab above the cloud base);
//    it stores the exposed in-scattered light and the transmittance
// 2. at full resolution, a depth-aware upsample (bilinear weights times depth agreement, over the four
//    nearest half-res texels) composites it into the HDR target by blending: dst * T + L. A pixel none of
//    the four texels matches marches its own ray; a wire's soft edge also fogs its background share by
//    the depth behind the wire (the resolved colour's alpha carries the wires' coverage)
// A thin near thing (a suspender, a cable) wins its 2x2 block because the block keeps its nearest depth,
// and the far pixels around it find a neighbouring block that saw the far depth.
// 3. the composite draws twice with the multisampled depth test on, at a split depth per edge pixel, so an
//    edge pixel's near samples take the near fog and its far samples the fog behind (COMP_FRAG): no halo
//
// Cost: one march per half-res texel, no overdraw: a few ms less than the per-material march at the
// worst (summer Karl measured 160 ms a frame before), and nothing at all on a clear day. The second
// composite draw discards every pixel that is not at a depth edge (~0.3-0.5 ms in Karl at 1440x576).

import * as THREE from "three";
import { ATMOS_GLSL, NOISE_GLSL, type SharedUniforms } from "./atmosphere.glsl";
import { fullscreenTriangle } from "./sky";

const VERT = /* glsl */ `
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const COMMON = /* glsl */ `
uniform sampler2D uDepth;
uniform vec2 uFullSize;
uniform float uLogFar;
float ggViewW(float d) { return exp2(d * uLogFar) - 1.0; }
float ggBlockMin(ivec2 h) {
  ivec2 b = h * 2;
  ivec2 mx = ivec2(uFullSize) - 1;
  float a = texelFetch(uDepth, min(b, mx), 0).r;
  float c = texelFetch(uDepth, min(b + ivec2(1, 0), mx), 0).r;
  float d = texelFetch(uDepth, min(b + ivec2(0, 1), mx), 0).r;
  float e = texelFetch(uDepth, min(b + ivec2(1, 1), mx), 0).r;
  return min(min(a, c), min(d, e));
}
`;

const HALF_FRAG = /* glsl */ `
${NOISE_GLSL}
${ATMOS_GLSL}
${COMMON}
uniform vec2 uTan;
uniform mat3 uCamRot;
void main() {
  ivec2 h = ivec2(gl_FragCoord.xy);
  float d = ggBlockMin(h);
  vec2 uv = (vec2(h * 2) + 1.0) / uFullSize;
  vec3 rv = uCamRot * vec3((uv * 2.0 - 1.0) * uTan, -1.0);
  float w = ggViewW(d);
  vec3 wp = uEye + rv * w;
  vec4 f = ggFog(wp, ggIgn(gl_FragCoord.xy));
  // the ceiling sits beyond whatever Karl is in front of it
  vec4 c = ggCeil(wp);
  vec3 L = f.rgb + f.a * c.rgb;
  float T = f.a * c.a;
  L *= uExposure;
  if (uEnc > 0.5) L = L / (1.0 + L);
  gl_FragColor = vec4(L, T);
}
`;

const COMP_FRAG = /* glsl */ `
${NOISE_GLSL}
${ATMOS_GLSL}
${COMMON}
uniform sampler2D uFogTex;
uniform sampler2D uColor;
uniform vec2 uHalfSize;
uniform vec2 uTan;
uniform mat3 uCamRot;
// the fog of this full-res pixel's own ray to depth d (the half pass's march, at full resolution)
vec4 fogAt(float d) {
  vec2 uv = gl_FragCoord.xy / uFullSize;
  vec3 rv = uCamRot * vec3((uv * 2.0 - 1.0) * uTan, -1.0);
  vec3 wp = uEye + rv * ggViewW(d);
  vec4 f = ggFog(wp, ggIgn(gl_FragCoord.xy));
  vec4 c = ggCeil(wp);
  vec3 L = (f.rgb + f.a * c.rgb) * uExposure;
  if (uEnc > 0.5) L = L / (1.0 + L);
  return vec4(L, f.a * c.a);
}
// the depth-aware upsample of the half-res fog for depth d, or this pixel's own march where no tap saw d
vec4 fogFor(float d) {
  float w0 = ggViewW(d);
  vec2 hp = gl_FragCoord.xy * 0.5 - 0.5;
  ivec2 h0 = ivec2(floor(hp));
  vec2 fr = hp - floor(hp);
  ivec2 hm = ivec2(uHalfSize) - 1;
  vec4 acc = vec4(0.0);
  float ws = 0.0, best = 1e9;
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k & 1, k >> 1);
    ivec2 h = clamp(h0 + o, ivec2(0), hm);
    float wb = (o.x == 1 ? fr.x : 1.0 - fr.x) * (o.y == 1 ? fr.y : 1.0 - fr.y);
    float rel = abs(ggViewW(ggBlockMin(h)) - w0) / max(w0, 1.0);
    vec4 f = texelFetch(uFogTex, h, 0);
    best = min(best, rel);
    float wt = (wb + 0.02) * exp(-rel * rel * 600.0);
    acc += f * wt;
    ws += wt;
  }
  // none of the four half-res texels saw this depth (a far pixel between two blocks a thin near thing
  // won, a suspender two pixels wide): march this pixel's own ray instead of borrowing the wire's fog
  return (best < 0.07 && ws > 1e-3) ? acc / ws : fogAt(d);
}
float dAt(ivec2 p, ivec2 o) { return texelFetch(uDepth, clamp(p + o, ivec2(0), ivec2(uFullSize) - 1), 0).r; }
// the nearer of cur and d, counting d only when it lies behind wRef (cur starts past 1: none yet)
float behind(float cur, float d, float wRef) { return (d < cur && ggViewW(d) > wRef) ? d : cur; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float d0 = texelFetch(uDepth, p, 0).r;
  // The resolved depth is one sample's, the colour all four samples' mean: at a near edge (the truss, a
  // tower, a suspender against the bank) fogging the whole pixel by that one depth left the far samples'
  // share unfogged, a blue or cyan halo inside Karl. So split the samples: this composite draws twice with
  // the multisampled depth test on, at a split depth between the nearest and farthest depth around the
  // pixel; the depth test is per sample, so the near samples take the near fog and the far ones the fog of
  // the nearest depth around that lies behind the split (not the farthest: through the suspender fan at
  // the south tower the hill behind would take the bank's or the sky's fog)
  float nd[8];
  nd[0] = dAt(p, ivec2(1, 0)); nd[1] = dAt(p, ivec2(-1, 0)); nd[2] = dAt(p, ivec2(0, 1)); nd[3] = dAt(p, ivec2(0, -1));
  float dn = d0, df = d0;
  for (int k = 0; k < 4; k++) {
    dn = min(dn, nd[k]);
    df = max(df, nd[k]);
  }
  float wn = ggViewW(dn), wf = ggViewW(df);
  bool edge = wf > wn * 1.06 + 0.5;
  float splitW = sqrt(wn * wf);
  float split = log2(1.0 + splitW) / uLogFar;
#ifdef FAR_SAMPLES
  // (only the samples behind the split: depth test LESS, split < stored)
  if (!edge) discard;
  gl_FragDepth = split;
  // (the diagonals only where they are needed: the far samples, a wire's soft edge)
  nd[4] = dAt(p, ivec2(1, 1)); nd[5] = dAt(p, ivec2(-1, 1)); nd[6] = dAt(p, ivec2(1, -1)); nd[7] = dAt(p, ivec2(-1, -1));
  float db = behind(2.0, d0, splitW);
  for (int k = 0; k < 8; k++) db = behind(db, nd[k], splitW);
  vec4 f = fogFor(min(db, df));
#else
  // (the samples at or before the split: depth test GEQUAL; a pixel with no edge takes every sample)
  gl_FragDepth = edge ? split : 1.0;
  float dd = edge ? dn : d0;
  vec4 f = fogFor(dd);
  // A wire's soft edge (alpha < 1 here: the wires multiply the target's alpha by 1 - their coverage) is
  // mostly what lies behind it, but carries the wire's near depth in every sample (the wire's quad writes
  // it): fogged by that depth, the background around every suspender read as unfogged blue bars inside
  // Karl. Fog the background share of the pixel by the nearest depth a few pixels around that lies behind.
  float a = texelFetch(uColor, p, 0).a;
  if (a < 0.98 && dd < 1.0) {
    // (the diagonals only where they are needed: the far samples, a wire's soft edge)
    nd[4] = dAt(p, ivec2(1, 1)); nd[5] = dAt(p, ivec2(-1, 1)); nd[6] = dAt(p, ivec2(1, -1)); nd[7] = dAt(p, ivec2(-1, -1));
    float wr = ggViewW(dd) * 1.05;
    float db = 2.0;
    for (int k = 0; k < 8; k++) db = behind(db, nd[k], wr);
    db = behind(db, dAt(p, ivec2(2, 0)), wr);
    db = behind(db, dAt(p, ivec2(-2, 0)), wr);
    db = behind(db, dAt(p, ivec2(3, 0)), wr);
    db = behind(db, dAt(p, ivec2(-3, 0)), wr);
    db = behind(db, dAt(p, ivec2(0, 2)), wr);
    db = behind(db, dAt(p, ivec2(0, -2)), wr);
    if (db <= 1.0) f = mix(f, fogAt(db), clamp(a, 0.0, 1.0));
  }
#endif
  // (without float targets both buffers hold x/(1+x), and dst * T + L there is only near the truth: fine
  // for the few phones on that path)
  gl_FragColor = vec4(f.rgb, clamp(f.a, 0.0, 1.0));
}
`;

export type FogPass = {
  /** the full-res composite (two draws): draw it into the HDR target after the opaque pass (layer `layer`) */
  composite: THREE.Object3D;
  setSize: (w: number, h: number) => void;
  /** march the half-res fog for this camera against the depth of the frame just rendered */
  render: (renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) => void;
  /** the half-res program (the composite compiles with the scene it sits in) */
  compile: (renderer: THREE.WebGLRenderer) => Promise<unknown>;
  dispose: () => void;
};

export function createFogPass(shared: SharedUniforms, karl: THREE.IUniform<THREE.Vector4>, ceil: THREE.IUniform<THREE.Vector4>, depth: THREE.DepthTexture, color: THREE.Texture, floatOK: boolean, layer: number): FogPass {
  const rt = new THREE.WebGLRenderTarget(2, 2, { type: floatOK ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  const common = {
    uDepth: { value: depth },
    uFullSize: { value: new THREE.Vector2(2, 2) },
    uLogFar: { value: Math.log2(90001) },
  };
  const ray = { uTan: { value: new THREE.Vector2(1, 1) }, uCamRot: { value: new THREE.Matrix3() } };
  const half = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: HALF_FRAG,
    uniforms: { ...shared, uFog: karl, ...common, ...ray, uCeil: ceil },
    depthTest: false,
    depthWrite: false,
  });
  const halfScene = new THREE.Scene();
  halfScene.add(fullscreenTriangle(half));
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  // the composite, twice: the near samples of each pixel (and every sample of a pixel with no edge), then
  // the far samples of an edge pixel (see COMP_FRAG); the per-sample depth test does the split
  const compMat = (far: boolean) =>
    new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: COMP_FRAG,
      defines: far ? { FAR_SAMPLES: 1 } : {},
      uniforms: { ...shared, uFog: karl, uCeil: ceil, ...common, ...ray, uFogTex: { value: rt.texture }, uColor: { value: color }, uHalfSize: { value: new THREE.Vector2(1, 1) } },
      depthTest: true,
      depthFunc: far ? THREE.LessDepth : THREE.GreaterEqualDepth,
      depthWrite: false,
      transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.SrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    });
  const comps = [compMat(false), compMat(true)];
  const composite = new THREE.Group();
  comps.forEach((m, i) => {
    const tri = fullscreenTriangle(m);
    tri.renderOrder = -1000 + i;
    tri.layers.set(layer);
    composite.add(tri);
  });
  composite.layers.set(layer);
  const rot = new THREE.Matrix3();
  return {
    composite,
    setSize(w, h) {
      const hw = Math.max(1, Math.ceil(w / 2)), hh = Math.max(1, Math.ceil(h / 2));
      rt.setSize(hw, hh);
      common.uFullSize.value.set(w, h);
      for (const m of comps) m.uniforms.uHalfSize.value.set(hw, hh);
    },
    render(renderer, camera) {
      common.uLogFar.value = Math.log2(camera.far + 1);
      const ty = Math.tan((camera.fov * Math.PI) / 360);
      half.uniforms.uTan.value.set(ty * camera.aspect, ty);
      half.uniforms.uCamRot.value.copy(rot.setFromMatrix4(camera.matrixWorld));
      renderer.setRenderTarget(rt);
      renderer.render(halfScene, ortho);
    },
    compile(renderer) {
      return renderer.compileAsync(halfScene, ortho);
    },
    dispose() {
      rt.dispose();
      half.dispose();
      for (const m of comps) m.dispose();
      halfScene.children.forEach((c) => (c as THREE.Mesh).geometry.dispose());
      composite.children.forEach((c) => (c as THREE.Mesh).geometry.dispose());
    },
  };
}
