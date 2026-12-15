// The lights: what is on, how bright, and the point lights themselves.
//
// - nightLevels(): from the sun's altitude and the hour, how strongly the
//   roadway lamps, the tower floodlights, the city's windows and street light
//   and the sky's light dome are on. All in scene units (see sky.ts: the sun
//   above the air is 1), calibrated so a phone's night exposure (~1.5e3) puts
//   the floodlit towers at mid-tone and the lamps into bloom.
// - createLightSprites(): every point light as a camera-facing sprite: the
//   bridge's 338 roadway lamps (~3000 K amber), the aviation reds on the tower
//   tops and the cable lanterns (blinking), the floodlight fixtures, the
//   navigation lights under mid-span; the Bay Bridge's lamps and the white Bay
//   Lights; Sutro Tower's reds, Salesforce's and Transamerica's beacons,
//   Alcatraz's light. Each is a point whose energy falls as 1/d^2, spread over
//   the lens's point spread (a ~0.6 px gaussian core and a faint scatter halo),
//   so near lamps are small saturated cores and far ones faint points, never
//   a fixed-size star; only the few closest lamps get thin aperture spikes
//   (6 % of their light), the red obstruction lights a soft glow. Haze dims
//   them, Karl swells them into halos. They are drawn in the reflection pass
//   too, where the lamp heads face the water and lay its gold column.

import * as THREE from "three";
import { ATMOS_GLSL, CURVE_VERTEX_GLSL, NOISE_GLSL, type SharedUniforms } from "./atmosphere.glsl";
import type { BridgeLight } from "./bridge";
import { enuToThree, LANDMARKS, type Vec3 } from "./geo";

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export type NightLevels = {
  /** 0 day .. 1 night: when the lamps come on (they switch on around sunset) */
  lamps: number;
  /** roadway lamp light on the deck (irradiance) */
  lampE: [number, number, number];
  /** floodlight irradiance on the tower faces at the roadway */
  floodE: [number, number, number];
  /** share of windows lit */
  lit: number;
  /** a lit window's radiance */
  winE: [number, number, number];
  /** street light on lower facades */
  streetE: [number, number, number];
  /** the city's light dome (radiance near the horizon) */
  glow: [number, number, number];
  /** the night sky's own airglow (deep navy) */
  airglow: [number, number, number];
  /** sprite multipliers per kind: road, aviation, fixtures, city */
  kinds: [number, number, number, number];
};

export function nightLevels(sunAlt: number, hour: number, cloud: number, fog: number): NightLevels {
  // the bridge's lamps and floods come on a little before sunset and stay on until after sunrise
  const lamps = smooth(1.5, -4, sunAlt);
  const dark = smooth(0, -10, sunAlt);
  // a phone at blue hour exposes for the sky, ~5x brighter than at night: the floods must still
  // read as the brightest thing in the frame (ref/10), so their exposed level is held up through twilight
  const blue = 1 + 3 * smooth(1, -3, sunAlt) * (1 - smooth(-5, -11, sunAlt));
  // windows: evening peak, fewer after midnight, a few before dawn
  const h = hour;
  const evening = h >= 15 ? smooth(15, 18.5, h) * (1 - 0.45 * smooth(22, 24.5, h)) : 0.55 * (1 - smooth(1, 5, h)) + 0.25 * smooth(5, 7, h) * (1 - smooth(8, 9, h));
  const lit = Math.max(0.12, evening) * smooth(6, -4, sunAlt);
  const k = 1;
  return {
    lamps,
    lampE: [7.8e-3 * lamps * k * blue, 4.6e-3 * lamps * k * blue, 1.7e-3 * lamps * k * blue],
    // the tower floods: warm-white LED, a little more green than the sodium-amber roadway lamps
    floodE: [8.2e-3 * lamps * blue, 6.6e-3 * lamps * blue, 0.9e-3 * lamps * blue],
    lit,
    winE: [0.45e-3 * dark, 0.41e-3 * dark, 0.36e-3 * dark],
    streetE: [2.6e-4 * dark, 1.7e-4 * dark, 0.8e-4 * dark],
    glow: [3.6e-5 * dark * (1 + 1.5 * cloud + 2 * fog), 2.6e-5 * dark * (1 + 1.5 * cloud + 2 * fog), 1.7e-5 * dark * (1 + 1.2 * cloud + 1.5 * fog)],
    airglow: [2.2e-6 * dark, 5.0e-6 * dark, 1.9e-5 * dark],
    kinds: [lamps * Math.sqrt(blue), smooth(6, -1, sunAlt), lamps, smooth(2, -6, sunAlt)],
  };
}

const KIND = { road: 0, aviation: 1, fixture: 2, city: 3 } as const;

type Sprite = { p: Vec3; col: [number, number, number]; size: number; blink: [number, number]; kind: number };

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
${CURVE_VERTEX_GLSL}
${NOISE_GLSL}
${ATMOS_GLSL.replace("discard;", "{}")}
attribute vec4 aCol;     // rgb intensity, w kind
attribute vec4 aShape;   // x: physical size (m), y: blink period (s, 0 steady), z: phase, w: seed
${/uniform float uViewportH;/.test(ATMOS_GLSL) ? "" : "uniform float uViewportH;"}
uniform vec4 uKinds;
uniform float uFogHalo;
varying vec3 vE;         // the light's whole energy as summed pixel values (exposed)
varying float vSig;      // core sigma (px)
varying float vHaloR;    // halo radius (px) and its share of the energy
varying float vHaloF;
varying float vStar;     // diffraction spikes' share of the energy
varying float vStarL;    // spike length (px)
varying float vHalfQ;    // half the point's size (px)
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  wp.y -= ggDropV(wp.xyz, uEye);
  vec4 vp = viewMatrix * wp;
  gl_Position = projectionMatrix * vp;
  float depth = max(-vp.z, 1.0);
  float pxAng = 2.0 / (projectionMatrix[1][1] * uViewportH);
  float pxWorld = depth * pxAng;
  int kind = int(aCol.w + 0.5);
  float on = kind == 0 ? uKinds.x : kind == 1 ? uKinds.y : kind == 2 ? uKinds.z : uKinds.w;
  if (aShape.y > 0.0) {
    float ph = fract(uTime / aShape.y + aShape.z);
    on *= smoothstep(0.0, 0.08, ph) * smoothstep(0.55, 0.42, ph);
  }
  // a faint flicker for the far city/bay lights (seeing)
  on *= 1.0 + 0.12 * sin(uTime * (5.0 + aShape.w * 7.0) + aShape.w * 40.0) * step(2.5, aCol.w);
  vec3 T = ggTransmittance(wp.xyz);
  vec4 f = ggFog(wp.xyz, 0.5);
  float halo = 1.0 - f.a;
  // energy falls as 1/d^2; what the fog scatters out of the beam comes back as a wide halo
  vec3 E = aCol.rgb * on / (depth * depth) * T * (f.a + 0.35 * halo) / (pxAng * pxAng) * uExposure;
  bool mirror = uMirror > 0.5;
  // (the city's clusters were tuned with a wider tail; keep their look)
  if (kind == 3) E *= 0.8;
  float sig, haloR, haloF, star = 0.0;
  if (kind == 3) {
    // the far city: clusters, a little wider than a pixel; they swell less in fog (fill cost)
    sig = max(0.24 * aShape.x / pxWorld, 0.42) * (1.0 + halo * uFogHalo * 0.35);
    haloR = 3.0 * sig;
    haloF = 0.25 * halo;
  } else {
    // the bridge's own lights are sub-pixel sources: what is seen is the lens's point spread
    // (a ~0.6 px core) and a little scatter; the post bloom does the rest
    sig = max(0.62, 0.3 * aShape.x / pxWorld) * (1.0 + halo * uFogHalo * 0.6);
    // the red obstruction lights read as a soft glow (their dome lenses scatter), the lamps as points
    haloR = kind == 1 ? 2.6 : 3.0;
    haloF = kind == 1 ? 0.3 : 0.07;
    haloR *= 1.0 + halo * uFogHalo * 0.5;
    haloF = mix(haloF, 0.6, halo);
    // (in the reflection pass they stay as they are: water.ts lays the lamp rows' gold column itself)
    // aperture spikes only on the few closest lamps, a few per cent of their light
    float peak0 = max(E.r, max(E.g, E.b)) / (6.2832 * sig * sig);
    if (kind == 0 && !mirror) star = 0.06 * smoothstep(420.0, 330.0, depth) * smoothstep(1.0, 3.0, peak0) * (1.0 - halo);
  }
  float peak = max(E.r, max(E.g, E.b)) / (6.2832 * sig * sig);
  float starL = clamp(3.0 + 2.0 * log2(1.0 + peak), 4.0, 12.0);
  vE = E;
  vSig = sig;
  vHaloR = haloR;
  vHaloF = haloF;
  vStar = star;
  vStarL = starL;
  float halfQ = max(3.0 * sig, haloF > 0.0 ? 2.6 * haloR : 0.0);
  if (star > 0.0) halfQ = max(halfQ, starL);
  halfQ = min(halfQ + 0.5, 32.0);
  vHalfQ = halfQ;
  // a light too dim to see costs nothing
  float total = max(E.r, max(E.g, E.b));
  if (on <= 0.0 || total < (kind == 3 ? 0.004 : 0.003)) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  gl_PointSize = 2.0 * halfQ;
  #include <logdepthbuf_vertex>
}
`;

const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uEnc;
varying vec3 vE;
varying float vSig;
varying float vHaloR;
varying float vHaloF;
varying float vStar;
varying float vStarL;
varying float vHalfQ;
void main() {
  #include <logdepthbuf_fragment>
  // pixels from the centre
  vec2 p = (gl_PointCoord * 2.0 - 1.0) * vHalfQ;
  float r2 = dot(p, p);
  float s2 = vSig * vSig;
  // energy-normalised: a gaussian core, an exponential scatter halo
  float k = (1.0 - vHaloF) * exp(-r2 / (2.0 * s2)) / (6.2832 * s2);
  float r = sqrt(r2);
  k += vHaloF * exp(-r / vHaloR) / (6.2832 * vHaloR * vHaloR);
  k *= 1.0 - smoothstep(vHalfQ - 1.5, vHalfQ, r);
  if (vStar > 0.0) {
    // six thin spikes (three lines), fading along their length; their share of the energy
    float st = 0.0;
    for (int i = 0; i < 3; i++) {
      float a = 0.2618 + float(i) * 1.0472;
      vec2 d = vec2(cos(a), sin(a));
      float along = abs(dot(p, d));
      float across = abs(dot(p, vec2(-d.y, d.x)));
      st += exp(-across * across * 2.0) * pow(max(1.0 - along / vStarL, 0.0), 2.0);
    }
    // each line integrates to ~ (2 L / 3) * sqrt(pi / 2)
    k += vStar * st / (3.0 * 0.8355 * vStarL);
  }
  vec3 col = vE * k;
  if (uEnc > 0.5) col = col / (1.0 + col);
  gl_FragColor = vec4(col, 0.0);
}
`;

export type LightSprites = { points: THREE.Points; uniforms: { uKinds: THREE.IUniform<THREE.Vector4>; uFogHalo: THREE.IUniform<number> } };

export function createLightSprites(
  shared: SharedUniforms,
  bridge: BridgeLight[],
  bay: { aviation: Vec3[]; bayLights: Float32Array; roadway: Float32Array } | null,
  /** the city's street lights from city.ts cityStreetLights: x, y, z, colour hint (0 2700 K .. 1 4000 K) */
  street: Float32Array | null = null,
): LightSprites {
  const list: Sprite[] = [];
  const I_LAMP = 0.06;
  // The bridge's own lights are point sources whose whole energy falls as 1/d^2 (the shader
  // spreads it over the lens's point spread), calibrated against ref/13 at a phone's night
  // exposure: the lamps by the north tower a small saturated amber core, those past mid-span
  // faint amber points. The roadway heads are shielded LEDs aimed down (~3000 K): from above
  // they show little of their light (the deck glow carries it).
  const I_ROAD = 0.75e-3;
  const ROAD_HEAD: [number, number, number] = [1, 0.7, 0.4];
  for (const l of bridge) {
    const t = l.position;
    switch (l.kind) {
      case "roadway":
        list.push({ p: t, col: [ROAD_HEAD[0] * I_ROAD * l.intensity, ROAD_HEAD[1] * I_ROAD * l.intensity, ROAD_HEAD[2] * I_ROAD * l.intensity], size: 0.45, blink: [0, 0], kind: KIND.road });
        break;
      case "aviation":
      case "cableLantern": {
        // red LED obstruction lights: a soft red glow, the tower tops brighter than the cable lanterns
        const I = l.kind === "aviation" ? 1.6e-3 : 0.7e-3;
        list.push({ p: t, col: [I, I * 0.04, I * 0.03], size: 0.7, blink: l.blink ? [l.blink.period, l.blink.phase] : [0, 0], kind: KIND.aviation });
        break;
      }
      case "flood":
        list.push({ p: t, col: [0.8e-3, 0.55e-3, 0.3e-3], size: 0.6, blink: [0, 0], kind: KIND.fixture });
        break;
      case "navigation":
        list.push({ p: t, col: [1.2e-3 * l.color[0], 1.2e-3 * l.color[1], 1.2e-3 * l.color[2]], size: 0.4, blink: [0, 0], kind: KIND.fixture });
        break;
    }
  }
  // the far lights are bigger sources (clusters, strings) than they look
  const city = (p: Vec3, col: [number, number, number], size: number, blink: [number, number] = [0, 0]) => list.push({ p, col, size, blink, kind: KIND.city });
  if (bay) {
    for (const a of bay.aviation) city(a, [I_LAMP * 30, I_LAMP * 1.2, I_LAMP * 0.8], 3, [2.0, Math.random()]);
    for (let i = 0; i < bay.roadway.length; i += 3) city([bay.roadway[i], bay.roadway[i + 1], bay.roadway[i + 2]], [I_LAMP * 9, I_LAMP * 6.5, I_LAMP * 3.6], 2.2);
    for (let i = 0; i < bay.bayLights.length; i += 3) city([bay.bayLights[i], bay.bayLights[i + 1], bay.bayLights[i + 2]], [I_LAMP * 1.6, I_LAMP * 1.7, I_LAMP * 1.85], 2.5);
  }
  // street lights: one sprite stands for the few lamps of a block face, so it is brighter than one lamp
  if (street) {
    for (let i = 0; i + 3 < street.length; i += 4) {
      const w = street[i + 3];
      const c: [number, number, number] = w < 0.75 ? [1, 0.66, 0.34] : [1, 0.86, 0.68];
      const I = I_LAMP * (2.5 + 3 * ((i * 0.37) % 1));
      city([street[i], street[i + 1], street[i + 2]], [c[0] * I, c[1] * I, c[2] * I], 1.5);
    }
  }
  const L = LANDMARKS;
  const top = (k: keyof typeof LANDMARKS, dz = 0): Vec3 => [L[k].enu[0], L[k].enu[1], L[k].top + dz];
  // Sutro Tower: red beacons on the three masts and down the legs
  for (const [dx, dy, dz] of [[-8, 0, 0], [6, 7, 0], [6, -7, 0], [0, 0, -110], [0, 0, -200]] as const) {
    const p = top("sutroTower", dz);
    city([p[0] + dx, p[1] + dy, p[2]], [I_LAMP * 60, I_LAMP * 2.4, I_LAMP * 1.6], 3, [2.4, (dx + dy + dz) * 0.013]);
  }
  city(top("salesforceTower", 2), [I_LAMP * 70, I_LAMP * 3, I_LAMP * 2], 3, [2.0, 0.3]);
  city(top("transamericaPyramid", 2), [I_LAMP * 60, I_LAMP * 2.5, I_LAMP * 1.6], 3, [2.0, 0.7]);
  city(top("alcatraz", -6), [I_LAMP * 50, I_LAMP * 46, I_LAMP * 38], 3, [5.0, 0.1]);
  // Coit Tower: the fluted column floodlit warm white from its base, a short vertical streak
  for (let k = 0; k < 5; k++) city(top("coitTower", -6 - k * 11), [I_LAMP * 22 * (1 - 0.1 * k), I_LAMP * 19 * (1 - 0.1 * k), I_LAMP * 14 * (1 - 0.1 * k)], 6);
  // Salesforce Tower's crown (an LED screen, mostly white) and Transamerica's lit spire
  for (const dz of [-6, -16, -26]) city(top("salesforceTower", dz), [I_LAMP * 30, I_LAMP * 31, I_LAMP * 34], 10);
  for (const dz of [-20, -45]) city(top("transamericaPyramid", dz), [I_LAMP * 14, I_LAMP * 13, I_LAMP * 11], 4);

  const n = list.length;
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 4);
  const shape = new Float32Array(n * 4);
  list.forEach((s, i) => {
    pos.set(enuToThree(s.p[0], s.p[1], s.p[2]), i * 3);
    col.set([s.col[0], s.col[1], s.col[2], s.kind], i * 4);
    shape.set([s.size, s.blink[0], s.blink[1], (i * 0.618034) % 1], i * 4);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aCol", new THREE.BufferAttribute(col, 4));
  g.setAttribute("aShape", new THREE.BufferAttribute(shape, 4));
  g.computeBoundingSphere();
  const own = { uKinds: { value: new THREE.Vector4() }, uFogHalo: { value: 6 } };
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { ...shared, ...own },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    // ONE, ONE: the shader writes alpha 0 so the frame's alpha stays untouched; without the
    // premultiplied flag three blends with SRC_ALPHA and every sprite would vanish
    premultipliedAlpha: true,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(g, mat);
  points.frustumCulled = false;
  points.renderOrder = 30;
  return { points, uniforms: own };
}

/** the sprite shaders, for life.ts's moving lights (ships, aircraft): the same lens and fog model */
export { VERT as SPRITE_VERT, FRAG as SPRITE_FRAG, KIND as SPRITE_KIND };
