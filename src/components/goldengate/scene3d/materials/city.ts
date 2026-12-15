// San Francisco's buildings (city.ts geometry): stucco and concrete in the
// OSM palette, each building its own shade and window share, darker roofs,
// a contact shadow at the foot of every wall, glass towers that reflect the
// sky; and at night only the windows: warm and cool, whole floors and
// buildings dark, offices lit more than houses, more in the evening than
// after midnight, and the crown of Salesforce Tower. The walls themselves go
// dark (albedo times the night's ambient), so the city reads as points.
//
// The city is 3-9 km from the overlook, so a floor is about half a pixel.
// By day every pattern is box-filtered against the pixel footprint (fwidth
// of the facade coordinates) and turns into its mean before it can alias. At
// night the windows are point-sampled on purpose (the camera never moves):
// each pixel shows the one window under it, lit or dark.

import * as THREE from "three";
import { ATMOS_GLSL, CURVE_VERTEX_GLSL, NOISE_GLSL, type SharedUniforms } from "../atmosphere.glsl";
import { CITY_PALETTE } from "../city";

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
${CURVE_VERTEX_GLSL}
attribute vec3 aFacade;
attribute vec4 aBuilding;
uniform vec3 uEye;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vFacade;
varying vec4 vBuilding;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  wp.y -= ggDropV(wp.xyz, uEye);
  vWorld = wp.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vFacade = aFacade;
  vBuilding = aBuilding;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE_GLSL}
${ATMOS_GLSL}
uniform vec3 uPalette[16];
uniform float uLit;        // 0..1 share of windows lit (evening ~0.5, late night ~0.25)
uniform vec3 uWinE;        // a lit window's radiance (scene units)
uniform vec3 uStreetE;     // street light on the lower facades
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vFacade;
varying vec4 vBuilding;

// box-filtered pulse: fraction of [0,1) cells covered by [a,b], filtered over width w
float pulseF(float x, float a, float b, float w) {
  w = max(w, 1e-4);
  float x0 = x - 0.5 * w, x1 = x + 0.5 * w;
  float i0 = floor(x0) * (b - a) + clamp(fract(x0), a, b) - a;
  float i1 = floor(x1) * (b - a) + clamp(fract(x1), a, b) - a;
  return (i1 - i0) / w;
}

void main() {
  #include <logdepthbuf_fragment>
  ggClip(vWorld);
  vec3 n = normalize(vNormal);
  vec3 V = normalize(uEye - vWorld);
  float packed = vBuilding.w;
  int ci = int(mod(packed, 16.0) + 0.5);
  bool glass = packed >= 63.5;
  float H = vBuilding.x;
  float floors = max(vBuilding.y, 1.0);
  float seed = fract(vBuilding.z);
  float cover = floor(vBuilding.z);
  float floorH = H / floors;
  bool roof = n.y > 0.7 || vFacade.z <= 0.0;
  float tall = smoothstep(25.0, 60.0, H);
  // every building its own paint: brightness, warmth and how much of the wall is glass
  float bh1 = ggHash12(vec2(seed * 91.7, 3.3));
  float bh2 = ggHash12(vec2(seed * 37.1, 8.9));
  float bh3 = ggHash12(vec2(seed * 53.9, 1.7));
  // a +-25 % spread building to building, so the field sparkles (ref/01)
  vec3 alb = min(uPalette[ci] * (0.72 + 0.5 * bh1 * bh1 + 0.1 * bh2), vec3(0.9));
  alb *= vec3(1.0 + 0.05 * (bh2 - 0.5), 1.0, 1.0 - 0.08 * (bh2 - 0.5));

  vec3 emit = vec3(0.0);
  float spec = 0.0;
  if (!roof) {
    float bay = glass ? 1.6 : mix(3.2, 1.8, tall);
    vec2 cell = vec2(vFacade.x / bay, vFacade.y / floorH);
    vec2 fw = fwidth(cell);
    // window share in each cell, filtered; sub-pixel it becomes this building's own mean
    float wx = pulseF(cell.x, 0.18, 0.82, fw.x);
    float wy = pulseF(cell.y, 0.22, 0.78, fw.y);
    // x and y fade to their means separately, so the floors still band where a floor is a pixel or more
    float subx = smoothstep(0.35, 0.9, fw.x), suby = smoothstep(0.35, 0.9, fw.y);
    float ws = mix(0.45, 1.4, bh3);
    float win = glass ? 0.85 : clamp(mix(wx, 0.64, subx) * mix(wy, 0.56, suby) * ws, 0.0, 1.0);
    // glass reflects the sky; walls keep their colour
    vec3 R = reflect(-V, n);
    // curtain walls are coated, reflective glass (~20 % face-on); punched windows plain glass
    float F0 = glass ? 0.2 : 0.06;
    float F = F0 + (1.0 - F0) * pow(1.0 - max(dot(n, V), 0.0), 5.0);
    vec3 glassCol = vec3(0.05, 0.06, 0.07);
    alb = mix(alb, glassCol, win * 0.8);
    spec = win * (glass ? 1.0 : 0.6);
    // contact shadow at the foot of every wall, and a darker band of shopfronts
    alb *= mix(0.55, 1.0, smoothstep(-1.0, 4.5, vFacade.y));
    // in sparse, leafy streets the trees hide the lower walls: only roofs and top floors show
    float leaf = 0.0;
    if (cover > 0.5) {
      float th = cover * (2.2 + 3.2 * bh2) + 2.5 * ggNoise(vec2(vFacade.x * 0.2, seed * 40.0));
      leaf = 1.0 - smoothstep(th - 1.5, th + 1.0, vFacade.y);
      alb = mix(alb, vec3(0.04, 0.062, 0.036) * (0.8 + 0.5 * bh3), leaf);
      spec *= 1.0 - leaf;
    }
    vec3 sky = ggSky(normalize(vec3(R.x, max(R.y, 0.02), R.z)));
    emit += sky * F * spec * 0.9;
    // night windows. The camera never moves, so they are point-sampled on purpose:
    // past a kilometre a window is a fraction of a pixel, and each pixel shows the one
    // window under its centre, lit or dark: a field of sharp points (as in a photo), not
    // a lit wall. Offices and towers are lit far more than houses.
    if (uLit > 0.0) {
      vec2 id = floor(cell);
      vec2 f = fract(cell);
      float inWin = glass ? step(0.12, f.x) * step(0.18, f.y) * step(f.y, 0.88) : step(0.18, f.x) * step(f.x, 0.82) * step(0.22, f.y) * step(f.y, 0.78);
      float share = uLit * mix(0.3, 0.8, tall);
      // shopfronts and lobbies on the ground floor
      share = id.y < 0.5 ? mix(share, 0.7, 0.5 * tall + 0.2) : share;
      // some buildings are all dark (offices at night, empty floors)
      float bon = bh1 < 0.22 ? 0.2 : 1.0;
      float on = step(ggHash12(vec2(id.x + seed * 131.0, id.y * 1.7 + seed * 17.0)), share * bon);
      on *= step(ggHash12(vec2(id.y, seed * 977.0)), 0.82 + 0.15 * uLit);
      float hw = ggHash12(vec2(id.x * 0.37 + seed * 59.0, id.y * 3.1));
      // houses: mostly 2700 K, a few cooler; offices: a mix of 3500-4500 K
      vec3 warmT = vec3(1.0, 0.6, 0.3);
      vec3 neutT = vec3(1.0, 0.84, 0.64);
      vec3 coolT = vec3(0.86, 0.92, 1.0);
      float pw = mix(0.72, 0.3, tall), pn = mix(0.22, 0.42, tall);
      vec3 tint = hw < pw ? warmT : hw < pw + pn ? neutT : coolT;
      float level = 0.6 + 1.4 * ggHash12(vec2(id.x * 1.3 + seed * 7.0, id.y + seed * 3.0));
      emit += uWinE * tint * on * inWin * level * 1.7 * (1.0 - leaf);
      // a faint wash from the street lights on the lowest floors (sprites carry the lamps)
      emit += uStreetE * 0.12 * exp(-max(vFacade.y, 0.0) / 5.0) * (0.3 + bh2);
    }
  } else {
    alb = mix(alb * 0.75, vec3(0.2, 0.195, 0.19) * (0.7 + 0.8 * bh2), 0.55);
    if (uLit > 0.0 && H > 300.0) emit += uWinE * vec3(0.9, 0.95, 1.0) * 6.0 * smoothstep(H - 40.0, H, vFacade.y);
  }
  // Salesforce's crown is an LED screen at night
  if (uLit > 0.0 && H > 300.0 && !roof) emit += uWinE * vec3(0.95, 0.97, 1.0) * 3.0 * smoothstep(H - 35.0, H - 25.0, vFacade.y);

  vec3 Ein = uSunE * max(dot(n, uSunDir), 0.0) + uMoonE * max(dot(n, uMoonDir), 0.0);
  // a wall in a street of white stucco sees sunlit pavement, roofs and the sunlit walls across
  // the street below its horizon (albedo ~0.3, not the scrub and water of uGround's ~0.07): the
  // shaded faces of a white city stay bright, a third of the lit ones (ref/01, ref/03)
  vec3 groundC = uGround * mix(4.3, 1.5, uNight);
  vec3 skyA = mix(uSkyHor, uSkyUp, smoothstep(-0.2, 0.9, n.y));
  vec3 amb = mix(groundC, skyA, 0.5 + 0.5 * n.y);
  vec3 col = alb / GG_PI * Ein + alb * amb * (roof ? 1.0 : 0.92);
  vec3 Hs = normalize(uSunDir + V);
  col += uSunE * pow(max(dot(n, Hs), 0.0), 200.0) * spec * 2.0;
  col += emit;
  col = ggAtmos(col, vWorld, ggIgn(gl_FragCoord.xy));
  gl_FragColor = ggOut(col, 1.0);
}
`;

export type CityMaterialUniforms = {
  uLit: THREE.IUniform<number>;
  uWinE: THREE.IUniform<THREE.Vector3>;
  uStreetE: THREE.IUniform<THREE.Vector3>;
};

export function createCityMaterial(shared: SharedUniforms): { material: THREE.ShaderMaterial; uniforms: CityMaterialUniforms } {
  const own: CityMaterialUniforms = {
    uLit: { value: 0 },
    uWinE: { value: new THREE.Vector3() },
    uStreetE: { value: new THREE.Vector3() },
  };
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: {
      ...shared,
      ...own,
      uPalette: { value: CITY_PALETTE.map((h) => new THREE.Color(h)) },
    },
  });
  return { material, uniforms: own };
}

// ---- the Bay Bridge west span (aluminium grey, 9.7 km away) --------------------------

const PLAIN_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
${CURVE_VERTEX_GLSL}
uniform vec3 uEye;
varying vec3 vWorld;
varying vec3 vNormal;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  wp.y -= ggDropV(wp.xyz, uEye);
  vWorld = wp.xyz;
  #ifdef GG_HAS_NORMAL
  vNormal = normalize(mat3(modelMatrix) * normal);
  #else
  vNormal = vec3(0.0, 1.0, 0.0);
  #endif
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const PLAIN_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE_GLSL}
${ATMOS_GLSL}
uniform vec3 uAlbedo;
uniform float uOpacity;
varying vec3 vWorld;
varying vec3 vNormal;
void main() {
  #include <logdepthbuf_fragment>
  ggClip(vWorld);
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  vec3 col = uAlbedo / GG_PI * ggDirect(n, 1.0) + uAlbedo * ggAmbient(n);
  col = ggAtmos(col, vWorld, ggIgn(gl_FragCoord.xy));
  gl_FragColor = ggOut(col, uOpacity);
}
`;

/** a plain lit surface with the shared haze: the Bay Bridge's steel and concrete, its cables (as lines) */
export function createPlainMaterial(shared: SharedUniforms, albedoHex: string, opts: { lines?: boolean; opacity?: number } = {}): THREE.ShaderMaterial {
  const lines = opts.lines ?? false;
  return new THREE.ShaderMaterial({
    vertexShader: PLAIN_VERT,
    fragmentShader: PLAIN_FRAG,
    defines: lines ? {} : { GG_HAS_NORMAL: 1 },
    uniforms: {
      ...shared,
      uAlbedo: { value: new THREE.Color(albedoHex) },
      uOpacity: { value: opts.opacity ?? 1 },
    },
    side: THREE.DoubleSide,
    transparent: lines,
    depthWrite: !lines,
  });
}
