// The land: USGS imagery (de-hazed, white-balanced, its baked shading partly
// divided out by the terrain pipeline, the forest canopy darkened and given
// crown relief in the heights) relit by the real sun and sky, with
// - the season: the headlands' grass green in the rains (Dec-Apr) and cured
//   to straw by late summer (light.ts grassGold)
// - procedural detail where the imagery runs out of resolution, i.e. near
//   the overlook: coastal scrub (sage, coyote brush), grass, red-ochre chert
//   soil and paths, lichen-grey rock on steep slopes, with a micro-normal so
//   the sun picks out the clumps. Every octave fades out before it would
//   alias, so far hills stay soft under the haze instead of sparkling.
// - right under the lens (the phone frame's bottom), a triplanar soil, rock
//   and low-plant material with fine albedo noise instead of the 0.6 m
//   imagery stretched down the steep brow
// - translucency for vegetation against the sun, the cavity term (aTerrain.z)
// - the bridge's shadow where it falls on Lime Point and Fort Point
// - the coastline: an analytic, pixel-filtered edge on the shore distance
//   field (alpha to coverage over the MSAA samples; the mesh carries a low
//   apron past the shore), so the water's edge is smooth, not the grid's
//   stair-steps; swash and wet sand on the beaches open to the Pacific
// - crown-scale relief on the dark canopy (the Presidio's eucalyptus and
//   cypress) so it self-shadows instead of reading as a smooth drape
// - wet ground in rain; aerial perspective and Karl from the shared chunk
// The Earth's curvature drop is applied here, relative to the eye.

import * as THREE from "three";
import { ATMOS_GLSL, CURVE_VERTEX_GLSL, NOISE_GLSL, type SharedUniforms } from "../atmosphere.glsl";
import { TERRAIN_GLSL } from "../terrain";

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
${CURVE_VERTEX_GLSL}
attribute vec3 aTerrain;
uniform vec3 uEye;
varying vec3 vWorld;
varying vec3 vFlat;
varying vec3 vNormal;
varying vec3 vTer;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vFlat = wp.xyz;
  wp.y -= ggDropV(wp.xyz, uEye);
  vWorld = wp.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vTer = aTerrain;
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
uniform float uGold;      // 0 green .. 1 golden grass
uniform float uDetail;    // 0..1 strength of the near detail
uniform vec3 uCityGlowE;  // artificial light on the ground in the city at night
varying vec3 vWorld;
varying vec3 vFlat;
varying vec3 vNormal;
varying vec3 vTer;

vec3 srgb(vec3 c) { return pow(c, vec3(2.2)); }
// value noise on the three world planes, weighted by the normal (no streaks down steep ground)
float triNoise(vec3 q, vec3 tw, float s) {
  return ggNoise(q.xz / s) * tw.y + ggNoise(q.xy / s + 3.1) * tw.z + ggNoise(q.zy / s + 7.7) * tw.x;
}
// ggTerrainAlbedo with a mip bias (same four fetches): on steep ground near the eye only the imagery's
// low-frequency colour is kept; the aerial photo, taken from above, smears its gully shadows into
// streaks down the fall line there
vec3 ggTerrainAlbedoBias(vec2 p, float b) {
  vec2 u0 = ggLevelUv(uTerrainRect0, p), u1 = ggLevelUv(uTerrainRect1, p);
  vec2 u2 = ggLevelUv(uTerrainRect2, p), u3 = ggLevelUv(uTerrainRect3, p);
  vec3 c = texture(uTerrainImg3, u3, b).rgb;
  c = mix(c, texture(uTerrainImg2, u2, b).rgb, ggLevelWeight(u2));
  c = mix(c, texture(uTerrainImg1, u1, b).rgb, ggLevelWeight(u1));
  c = mix(c, texture(uTerrainImg0, u0, b).rgb, ggLevelWeight(u0));
  return c;
}

void main() {
  #include <logdepthbuf_fragment>
  ggClip(vWorld);
  vec2 enu = vec2(vFlat.x, -vFlat.z);
  vec3 n = normalize(vNormal);
  float dist = length(vWorld - uEye);
  float slope = vTer.x;   // 1 - cos(angle): 30 deg 0.13, 45 deg 0.29, 60 deg 0.5
  float ao = vTer.z;
  // steep ground near the eye (the Lime Point bluff fills a quarter of the phone frame)
  float steepN = smoothstep(0.1, 0.3, slope) * (1.0 - smoothstep(700.0, 1500.0, dist)) * uDetail;

  // ---- the coastline: coverage of the land side of the field's zero line over this pixel
  // (the field is sqrt-encoded and filtered in that encoding, so its square root is what varies
  // linearly across the shoreline: filter that, not the metres, which are flat at the zero line)
  float shore = ggTerrainShore(enu);
  float sv = sign(shore) * sqrt(abs(shore));
  float sw = max(fwidth(sv), 1e-3);
  float cover = smoothstep(-0.5 * sw, 0.5 * sw, sv);
  // (the mirror pass has no MSAA: cut at the half-way line there)
  if (cover < 0.01 || (uMirror > 0.5 && cover < 0.5)) discard;

  vec3 alb = ggTerrainAlbedoBias(enu, steepN * 2.0);

  // vegetation index from the imagery: greenness vs brightness
  float lum = dot(alb, vec3(0.3, 0.55, 0.15));
  float green = clamp((alb.g - max(alb.r, alb.b) * 0.92) / max(lum, 1e-3) * 4.0, 0.0, 1.0);
  // the season: in the dry months the grassland (bright, open) cures to straw; the scrub and trees stay dark green
  float grassy = green * smoothstep(0.06, 0.12, lum);
  // dark canopy (low, green): trees stay dark green through every season
  float canopy = green * smoothstep(0.075, 0.03, lum);
  vec3 straw = vec3(lum * 1.25, lum * 1.05, lum * 0.68);
  alb = mix(alb, straw, grassy * uGold * 0.75);
  // the imagery is flat and hazy; a phone's colour is livelier
  alb = max(mix(vec3(lum), alb, 1.18), vec3(0.0));
  // winter green: a touch more saturated
  alb = mix(alb, alb * vec3(0.92, 1.05, 0.88), grassy * (1.0 - uGold) * 0.3);

  // ---- the beaches and rocks open to the Pacific (west of the bridge): swash, then wet sand
  vec2 rel = vFlat.xz - uBridgeAxis.xy;
  float across = rel.x * uBridgeAxis.w - rel.y * uBridgeAxis.z;   // + west of the axis
  float expo = smoothstep(-250.0, 150.0, across) * smoothstep(-0.5, 1.5, shore) ;
  float fpS = length(fwidth(vFlat.xz));
  if (expo > 0.001 && shore < 40.0) {
    float beach = 1.0 - smoothstep(0.12, 0.4, slope);
    float along = dot(rel, uBridgeAxis.zw);
    // broken white water a few metres up the sand (and against the rock), its edge wandering
    float wob = ggNoise(vec2(along / 23.0, 1.7)) * 0.6 + ggNoise(vec2(along / 7.0, 5.3)) * 0.4;
    float wS = mix(2.5, 9.0, beach) * (0.6 + 0.8 * wob);
    float swash = 1.0 - smoothstep(wS * 0.6, wS + max(fpS, 1.0), shore);
    float br = mix(0.75, ggNoise(vec2(along / 3.5, shore / 2.0) + 9.0), 1.0 - smoothstep(2.0, 6.0, fpS));
    float foam = swash * mix(0.55, 1.0, br) * expo;
    // wet sand: darker, a little glossy-grey, 10-25 m up the beach
    float wet = (1.0 - smoothstep(wS, wS + 18.0 * beach + 2.0, shore)) * beach * expo;
    alb *= 1.0 - 0.35 * wet;
    alb = mix(alb, vec3(0.62, 0.64, 0.64), clamp(foam, 0.0, 1.0));
  }

  // ---- near detail (procedural), faded by the pixel footprint
  float fp = length(fwidth(vFlat));
  vec3 nd = vec3(0.0);
  float detailK = uDetail * (1.0 - smoothstep(250.0, 900.0, dist)) * smoothstep(-2.0, 6.0, shore);
  if (detailK > 0.001) {
    vec2 p = enu;
    // clumps of scrub at 1.5-6 m, grass tussocks at 0.4 m, dirt and rock by slope
    vec3 c1 = ggNoiseD(p / 5.5);
    vec3 c2 = ggNoiseD(p / 1.7 + 11.0);
    vec3 c3 = ggNoiseD(p / 0.45 + 5.0);
    float w1 = 1.0 - smoothstep(1.5, 5.0, fp);
    float w2 = 1.0 - smoothstep(0.7, 2.4, fp);
    float w3 = 1.0 - smoothstep(0.2, 0.7, fp);
    float clump = c1.x * 0.6 * w1 + c2.x * 0.3 * w2 + c3.x * 0.18 * w3;
    float scrub = smoothstep(-0.05, 0.25, clump) * (1.0 - smoothstep(0.55, 0.9, slope));
    float rock = smoothstep(0.5, 0.85, slope + 0.25 * c2.x * w2);
    // bare red-ochre chert soil: paths, slides, the steep face below the battery (ref/01)
    float dirt = smoothstep(0.36, 0.56, c1.x * 0.5 + 0.5 - scrub * 0.3 + 0.12 * c2.x * w2) * (1.0 - scrub) * (0.45 + 0.4 * slope);
    // sage, olive and dark coyote-brush green, patch by patch
    float hue = ggNoise(p / 9.0 + 3.0);
    vec3 scrubCol = mix(srgb(vec3(0.33, 0.37, 0.24)), srgb(vec3(0.47, 0.5, 0.37)), smoothstep(0.35, 0.75, hue));
    scrubCol = mix(scrubCol, srgb(vec3(0.26, 0.33, 0.18)), smoothstep(0.6, 0.9, 1.0 - hue) * 0.7);
    scrubCol *= 0.85 + 0.3 * (0.5 + 0.5 * c3.x * w3);
    vec3 grassCol = mix(srgb(vec3(0.44, 0.5, 0.3)), srgb(vec3(0.6, 0.55, 0.4)), uGold);
    // (a dusty chert brown, not terracotta: the golden-hour sun adds the warmth)
    vec3 dirtCol = srgb(vec3(0.56, 0.45, 0.36));
    vec3 rockCol = srgb(vec3(0.55, 0.52, 0.47)) * (0.8 + 0.3 * c3.x * w3);
    vec3 detail = mix(grassCol, scrubCol, scrub);
    detail = mix(detail, dirtCol, dirt);
    detail = mix(detail, rockCol, rock * 0.8);
    // the imagery is near-black on the steep bluffs it saw in shade (Lime Point under the north tower);
    // real chert and scrub there is a mid-dark olive-brown: lift the darkest toward that, keeping its variation
    float lumA = dot(alb, vec3(0.3, 0.55, 0.15));
    float dark = 1.0 - smoothstep(0.03, 0.085, lumA);
    vec3 bluff = mix(srgb(vec3(0.34, 0.35, 0.25)), srgb(vec3(0.45, 0.36, 0.28)), clamp(rock * 0.6 + dirt * 0.6, 0.0, 1.0));
    alb = mix(alb, bluff * (0.65 + 0.5 * clamp(lumA / 0.085, 0.0, 1.0)), dark * detailK * 0.75);
    // keep the imagery's large-scale colour; take the detail's structure
    float dl = dot(detail, vec3(0.3, 0.55, 0.15));
    // (tussocks and the gaps between them: the hilltops must read as grass, not felt)
    vec3 stc = detail / max(dl, 1e-3) * (0.6 + 0.85 * (clump * 0.5 + 0.5));
    float nearK = detailK * (1.0 - smoothstep(30.0, 320.0, dist));
    alb = mix(alb, alb * stc, detailK * 0.6);
    alb = mix(alb, detail * 0.85, nearK * 0.5);
    // bare paths and slides on the open hilltops (ref/01: the knoll above Lime Point is bare soil)
    alb = mix(alb, dirtCol * (0.8 + 0.3 * (c2.x * w2 * 0.5 + 0.5)), dirt * detailK * 0.6);
    // micro relief: scrub clumps are bumps
    nd = vec3(c1.y * w1 * 0.5 + c2.y * w2 * 0.35 + c3.y * w3 * 0.2, 0.0, -(c1.z * w1 * 0.5 + c2.z * w2 * 0.35 + c3.z * w3 * 0.2)) * detailK;
    // rock outcrops are faceted: some faces turn to the sun even on a slope that faces away from it
    nd += vec3(c2.y * w2 + c1.y * w1 * 0.6, 0.0, -(c2.z * w2 + c1.z * w1 * 0.6)) * rock * detailK * 0.9;
    ao *= mix(1.0, 0.75 + 0.25 * smoothstep(-0.4, 0.4, clump), detailK);
    // steep ground is open to the sky across the strait: the cavity term must not blacken a whole face
    ao = mix(ao, max(ao, 0.72), smoothstep(0.35, 0.7, slope) * detailK);

    // right under the lens (the bottom of the phone frame): soil, chert, lichen-grey rock and low
    // green plants, projected on the three world planes so nothing streaks down the steep brow
    float nearB = detailK * (1.0 - smoothstep(18.0, 70.0, dist));
    if (nearB > 0.001) {
      vec3 an = abs(n);
      vec3 tw = an * an * an * an;
      tw /= tw.x + tw.y + tw.z;
      vec3 q = vFlat;
      float wa = 1.0 - smoothstep(0.02, 0.09, fp);
      float wb = 1.0 - smoothstep(0.2, 0.7, fp);
      float m1 = triNoise(q, tw, 2.6);
      float m2 = triNoise(q, tw, 0.7) * wb + 0.5 * (1.0 - wb);
      float m3 = triNoise(q, tw, 0.16) * wa + 0.5 * (1.0 - wa);
      float m4 = triNoise(q, tw, 0.05) * wa + 0.5 * (1.0 - wa);
      vec3 soil = mix(srgb(vec3(0.5, 0.38, 0.3)), srgb(vec3(0.58, 0.47, 0.37)), m2);
      vec3 stone = srgb(vec3(0.56, 0.55, 0.52)) * (0.75 + 0.4 * m3);
      // low plants (the ref/01 foreground is leafy green with dark gaps), mottled at the scales a
      // grazing view still resolves
      vec3 leafG = mix(srgb(vec3(0.2, 0.29, 0.13)), srgb(vec3(0.36, 0.42, 0.25)), smoothstep(0.25, 0.75, m2));
      vec3 leafD = mix(srgb(vec3(0.46, 0.42, 0.3)), srgb(vec3(0.38, 0.37, 0.27)), m3);
      // (deep shade between the leaf mounds even where the grazing view blurs the fine octaves)
      vec3 plants = mix(leafG, leafD, uGold * 0.6) * (0.5 + 0.65 * smoothstep(0.2, 0.8, m1 * 0.5 + m2 * 0.5));
      float veg = smoothstep(0.3, 0.5, m1 + 0.3 * (m2 - 0.5)) * (1.0 - 0.5 * smoothstep(0.6, 0.95, slope));
      float stones = smoothstep(0.66, 0.82, m2 * 0.65 + m3 * 0.35) * (0.35 + 0.65 * slope) * (1.0 - veg * 0.7);
      vec3 g = mix(soil, plants, veg);
      g = mix(g, stone, stones);
      // pebbles, leaf litter, leaf clusters: the fine grain a lens resolves at a few metres
      g *= 0.72 + 0.32 * m3 + 0.22 * (m4 - 0.5);
      alb = mix(alb, g, nearB * 0.9);
      ao *= mix(1.0, (0.62 + 0.38 * m3) * (1.0 - 0.25 * veg * (1.0 - m2)), nearB);
    }
  }
  // ---- steep faces near the eye (the Lime Point bluff under the north tower): the imagery is only
  // their low-frequency colour (mip-biased above); chert in benches and blocks, scrub where it eases,
  // projected on the two vertical world planes so nothing streaks down the fall line.
  // Cost: 4 value noises, only on steep ground within ~1.5 km
  if (steepN > 0.001) {
    vec3 an = abs(n);
    float sx = an.x * an.x / max(an.x * an.x + an.z * an.z, 1e-4);
    vec3 q = vFlat;
    float kf = 1.0 - smoothstep(0.6, 2.2, fp);
    // benches: wider than tall
    float f1 = mix(ggNoise(q.xy / vec2(5.0, 2.4) + 1.3), ggNoise(q.zy / vec2(5.0, 2.4) + 4.1), sx);
    float f2 = mix(ggNoise(q.xy / vec2(1.5, 0.8) + 7.7), ggNoise(q.zy / vec2(1.5, 0.8) + 2.9), sx);
    f2 = mix(0.5, f2, kf);
    float fv = f1 * 0.5 + f2 * 0.5;
    // more rock the steeper; scrub and grass where it eases
    float rockF = smoothstep(0.3, 0.9, fv + (slope - 0.3) * 0.9);
    vec3 chert = mix(srgb(vec3(0.4, 0.38, 0.34)), srgb(vec3(0.5, 0.49, 0.45)), smoothstep(0.3, 0.7, f2));
    vec3 scr = mix(srgb(vec3(0.28, 0.32, 0.21)), srgb(vec3(0.4, 0.43, 0.3)), smoothstep(0.3, 0.75, f2));
    scr = mix(scr, srgb(vec3(0.5, 0.47, 0.36)), uGold * 0.5);
    vec3 face = mix(scr, chert, rockF * 0.8) * (0.8 + 0.4 * fv);
    // keep the imagery's own large patches, at a fraction of its range
    float lumI = dot(alb, vec3(0.3, 0.55, 0.15));
    face *= clamp(0.72 + 2.5 * lumI, 0.78, 1.2);
    alb = mix(alb, face, steepN * 0.6);
    // bench tops turn to the sky and the sun; the steep face is open to the strait's sky, never black
    nd += vec3(0.0, (f1 - 0.5) * 1.2 + (f2 - 0.5) * 0.6, 0.0) * steepN;
    ao = mix(ao, max(ao, 0.6 + 0.35 * fv), steepN);
  }
  // crowns on the canopy: 6-12 m bumps that catch the sun and shade their gaps
  if (canopy > 0.05 && dist > 400.0) {
    float wc = 1.0 - smoothstep(2.5, 7.0, fp);
    if (wc > 0.001) {
      vec3 cr = ggNoiseD(enu / 7.0 + 31.0);
      vec3 cr2 = ggNoiseD(enu / 3.1 + 7.0);
      float k = canopy * wc;
      nd += vec3(cr.y + cr2.y * 0.5, 0.0, -(cr.z + cr2.z * 0.5)) * 0.9 * k;
      ao *= mix(1.0, 0.55 + 0.45 * smoothstep(-0.5, 0.5, cr.x + cr2.x * 0.4), k);
      alb *= mix(1.0, 0.8 + 0.35 * smoothstep(-0.4, 0.6, cr.x), k);
    }
  }
  vec3 nb = normalize(n + nd * 0.55);
  // a photo of a dusty coastal hillside is muted: near the lens the boosted imagery would turn to clay
  // in the golden-hour sun
  float lumF = dot(alb, vec3(0.3, 0.55, 0.15));
  alb = mix(vec3(lumF), alb, 1.0 - 0.3 * max(detailK, steepN));

  // rain: wet ground darkens (bare soil and rock most, leaves least)
  alb *= 1.0 - uWet * 0.3 * (1.0 - 0.5 * green);

  // ---- light
  float sh = ggShadow(vWorld, n);
  vec3 direct = uSunE * max(dot(nb, uSunDir), 0.0) * sh + uMoonE * max(dot(nb, uMoonDir), 0.0);
  // vegetation passes a little light through and scatters it toward the viewer when backlit
  vec3 V = normalize(uEye - vWorld);
  float back = pow(max(dot(-V, uSunDir), 0.0), 3.0) * green * 0.25;
  direct += uSunE * back * sh * max(uSunDir.y, 0.0);
  vec3 col = alb / GG_PI * direct + alb * ggAmbient(nb) * ao;
  // the city's own light on its streets at night (ground inside the built-up area)
  col += alb * uCityGlowE * smoothstep(-0.5, 0.5, -enu.y - 2500.0) * smoothstep(9000.0, 3000.0, abs(enu.x - 2000.0)) * (1.0 - green);

  col = ggAtmos(col, vWorld, ggIgn(gl_FragCoord.xy));
  gl_FragColor = ggOut(col, cover);
}
`;

export type TerrainMaterialUniforms = {
  uGold: THREE.IUniform<number>;
  uDetail: THREE.IUniform<number>;
  uCityGlowE: THREE.IUniform<THREE.Vector3>;
};

export function createTerrainMaterial(shared: SharedUniforms, terrainUniforms: Record<string, THREE.IUniform>): { material: THREE.ShaderMaterial; uniforms: TerrainMaterialUniforms } {
  const own: TerrainMaterialUniforms = {
    uGold: { value: 0.3 },
    uDetail: { value: 1 },
    uCityGlowE: { value: new THREE.Vector3() },
  };
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { ...shared, ...terrainUniforms, ...own },
    // the coastline's coverage goes to the MSAA samples: an antialiased edge without blending or sorting
    alphaToCoverage: true,
  });
  return { material, uniforms: own };
}
