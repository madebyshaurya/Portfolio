// The bridge's materials, for bridge.ts's slots and wires.
// - paint: International Orange as it photographs (a touch more orange than
//   the district's #C0362C, which reads brick-red under the sun), semi-gloss
//   (GGX), weathered: low-frequency mottling, darker drips down vertical
//   faces, a chalky bloom on the surfaces that face up. All filtered by the
//   pixel footprint, so the far tower does not shimmer.
// - asphalt: grey with the lane lines, the yellow median barrier, and the
//   traffic: cars as small bright and dark bodies moving in six lanes, with
//   headlights toward the camera (northbound, east side) and tail lights
//   going away at night
// - concrete, walkway, dark steel, the deterrent net
// - sun shadow (shared map), sky and ground light, the floodlights that wash
//   up the towers at night (brightest at the roadway and the pier tops,
//   fading toward the crown) and the amber light of the roadway lamps
// - wires: bridge.ts's coverage ribbons (WIRE_VERTEX_GLSL), lit as tubes

import * as THREE from "three";
import { ATMOS_GLSL, NOISE_GLSL, type SharedUniforms } from "../atmosphere.glsl";
import { BRIDGE_AXIS, ROADWAY_PROFILE } from "../geo";
import { CAR_RANGE, LEG_TIERS, PORTAL_STRUTS, WIRE_VERTEX_GLSL, type MeshSlot, type WireKind } from "../bridge";

const SLOT_ID: Record<MeshSlot, number> = { paint: 0, asphalt: 1, concrete: 2, walkway: 3, steelDark: 4, net: 5, cars: 6 };

const lin = (hex: string) => new THREE.Color(hex);
/**
 * albedos (sRGB hex). The paint is International Orange as it photographs (the district's
 * #C0362C, linear about 0.53, 0.04, 0.025, read brick-maroon here): a vermilion with ~2.5x more
 * green than blue (linear 0.60, 0.065, 0.024), so under the blue sky light the shaded faces stay
 * a deep red-orange as in ref/01 and ref/03 instead of going purple. Weathering darkens it (in
 * the shader), never greys it. Concrete is weathered (~0.27).
 */
export const BRIDGE_ALBEDO: Record<MeshSlot, string> = {
  paint: "#cc482b",
  asphalt: "#5c5c5d",
  concrete: "#847e74",
  walkway: "#8a8680",
  steelDark: "#b0402b",
  net: "#8f9597",
  cars: "#808080",
};

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

/** shared lighting for every bridge surface (solid and wire) */
/**
 * The traffic's layout, shared by the car boxes (vertex shader) and the roadway (their contact
 * shadows): lane l (0..5, west to east; 3..5 northbound, toward the camera) is a stream of cells
 * `spacing` apart moving at `speed`; cell c holds a car when its hash is under the traffic level.
 * Returns the car's rear-most s (along the deck), its length, width, height and kind in `dims`.
 */
const TRAFFIC_GLSL = /* glsl */ `
uniform float uTraffic;
// the share of cells that hold a truck or bus (~3 % of vehicles: the bridge carries few)
const float GG_TRUCK = 0.014;
float carLaneC(float lane) { return -9.75 + (lane + 0.5) * 3.25; }
float carDir(float lane) { return lane >= 2.5 ? 1.0 : -1.0; }
float carSpeed(float lane) { return 19.0 + 3.0 * ggHash12(vec2(lane, 3.0)); }
float carSpacing(float lane) { return 17.0 + 7.0 * ggHash12(vec2(lane, 7.0)); }
float carBase(float lane) { return carDir(lane) * carSpeed(lane) * uTime + lane * 37.0; }
// cell c of lane: x = the s of the car's low-s end, y = length, z = width, w = height (all 0: no car)
vec4 carCell(float lane, float c, out float hc, out float offN) {
  hc = ggHash12(vec2(c, lane * 13.0 + 1.0));
  // midday on the bridge is ~1300 vehicles an hour a lane: a car every ~45 m at 20 m/s
  float busy = clamp(0.2 + 0.5 * uTraffic, 0.0, 0.75);
  offN = (ggHash12(vec2(c, lane + 50.0)) - 0.5) * 0.5;
  if (hc > busy) return vec4(0.0);
  bool truck = hc < GG_TRUCK;
  float len = truck ? 11.5 : hc < 0.2 ? 4.9 : 4.5;
  float wid = truck ? 2.55 : 1.85;
  float hgt = truck ? 3.3 : hc < 0.2 ? 1.75 : 1.45;
  return vec4(c * carSpacing(lane) + carBase(lane), len, wid, hgt);
}
// the share of [x - w/2, x + w/2] that lies in [a, b]: a box over a box, exact
float ggBoxCov(float x, float a, float b, float w) {
  return max(min(x + 0.5 * w, b) - max(x - 0.5 * w, a), 0.0) / w;
}
// how much of a pixel's footprint on the road (centre ns = (n across, s along), size fw m) lies under a car
// at height z: the box-filtered area, so a car moving through a footprint metres deep (a grazing view)
// darkens it in proportion instead of switching it on and off. e: the softness at close range (m)
float carInside(vec2 ns, float z, float e, vec2 fw) {
  vec2 w = clamp(fw, vec2(2.0 * e), vec2(6.0, 36.0));
  float l0 = clamp(floor((ns.x - 0.5 * w.x + 9.75) / 3.25), 0.0, 5.0);
  float l1 = clamp(floor((ns.x + 0.5 * w.x + 9.75) / 3.25), 0.0, 5.0);
  float occ = 0.0;
  for (int j = 0; j < 3; j++) {
    float lane = l0 + float(j);
    if (lane > l1) break;
    float sp = carSpacing(lane);
    float c = floor((ns.y + 0.5 * w.y - carBase(lane)) / sp);
    for (int i = 0; i < 3; i++) {
      float hc, offN;
      vec4 d = carCell(lane, c - float(i), hc, offN);
      if (d.y <= 0.0 || z > d.w) continue;
      float nc = carLaneC(lane) + offN;
      occ += ggBoxCov(ns.y, d.x, d.x + d.y, w.y) * ggBoxCov(ns.x, nc - 0.5 * d.z, nc + 0.5 * d.z, w.x);
    }
  }
  return min(occ, 1.0);
}
`;

const ROAD_GLSL = /* glsl */ `
const vec2 GG_ROAD[${ROADWAY_PROFILE.length}] = vec2[${ROADWAY_PROFILE.length}](${ROADWAY_PROFILE.map(([a, b]) => `vec2(${a.toFixed(1)}, ${b.toFixed(2)})`).join(", ")});
float ggRoadZ(float s) {
  if (s <= GG_ROAD[0].x) return GG_ROAD[0].y + (s - GG_ROAD[0].x) * 0.03;
  for (int i = 1; i < ${ROADWAY_PROFILE.length}; i++) {
    if (s <= GG_ROAD[i].x) return mix(GG_ROAD[i - 1].y, GG_ROAD[i].y, (s - GG_ROAD[i - 1].x) / (GG_ROAD[i].x - GG_ROAD[i - 1].x));
  }
  return GG_ROAD[${ROADWAY_PROFILE.length - 1}].y - (s - GG_ROAD[${ROADWAY_PROFILE.length - 1}].x) * 0.03;
}
`;

const TIER_GLSL = LEG_TIERS.map((t) => `  if (y <= ${t.top.toFixed(1)}) return vec2(${t.w.toFixed(2)}, ${t.d.toFixed(2)});`).join("\n") + "\n  return vec2(3.4, 7.4);";

const BRIDGE_LIGHT_GLSL = /* glsl */ `
uniform vec4 uTowers;      // north tower xz, south tower xz (world)
uniform vec3 uFloodE;      // floodlight irradiance on the tower faces at the roadway
uniform float uDeckY;      // roadway height (m)
// the leg's plan (w across, d along) at height y
vec2 towerTier(float y) {
${TIER_GLSL}
}
// the portal strut [bottom, top] at or below height y (1e4: under the lowest strut)
vec2 ggStrut(float y) {
  vec2 s = vec2(1e4);
${PORTAL_STRUTS.map(([b, t]) => `  if (y >= ${b.toFixed(1)}) s = vec2(${b.toFixed(1)}, ${t.toFixed(1)});`).join("\n")}
  return s;
}
// the floodlights (ref/13, ref/14): fixtures on the roadway and on the ledge on top of each portal
// strut (where the legs step back) throw light up the north and south faces of the legs. Each row
// makes a bright warm pool just above it that dies away over ~20 m, so a leg reads as bands that
// are bright at the bottom of each tier and dim under the next strut; the whole tower dims with
// height, the crown has its own fixtures and glows. The struts' faces blaze at their lower edge,
// their undersides and the recesses stay dark. Below the deck the legs are lit from the pier tops.
vec3 floodLight(vec3 wp, vec3 n) {
  if (uFloodE.x <= 0.0) return vec3(0.0);
  vec2 dN = wp.xz - uTowers.xy, dS = wp.xz - uTowers.zw;
  float rN = length(dN), rS = length(dS);
  vec2 d = rN < rS ? dN : dS;
  float r = min(rN, rS);
  float near = smoothstep(26.0, 14.0, r);
  if (near <= 0.0) return vec3(0.0);
  vec2 al = uBridgeAxis.zw;
  float h = wp.y - uDeckY;
  float up;
  if (h > 0.0) {
    vec2 st = ggStrut(wp.y);
    // the source below: the roadway, or the top of the strut under this tier
    float src = uDeckY;
    if (st.x < 1e3) {
      if (st.y <= wp.y) src = st.y;
      else {
        float pt = ggStrut(st.x - 0.5).y;
        if (pt < 1e3) src = pt;
      }
    }
    float dh = max(wp.y - max(src, uDeckY), 0.0);
    float pool = 0.18 + 0.82 * exp(-dh / 16.0);
    up = pool * (0.42 + 0.58 * exp(-h / 70.0)) + 0.6 * smoothstep(${(PORTAL_STRUTS[PORTAL_STRUTS.length - 1][0] - 6).toFixed(1)}, ${PORTAL_STRUTS[PORTAL_STRUTS.length - 1][1].toFixed(1)}, wp.y);
    // the struts' faces (between the legs): lit from their own lower edge, brightest there
    float dc = dot(d, vec2(-al.y, al.x));
    float dn = abs(dc) - ${(BRIDGE_AXIS.cableSpacing / 2).toFixed(2)};
    if (dn < -towerTier(wp.y).x * 0.5 - 0.2 && wp.y <= st.y + 0.3) {
      float fr = clamp((wp.y - st.x) / max(st.y - st.x, 1.0), 0.0, 1.0);
      up = (0.5 + 0.7 * (1.0 - fr) * (1.0 - fr)) * (0.6 + 0.4 * exp(-h / 90.0)) + 0.4 * smoothstep(${(PORTAL_STRUTS[PORTAL_STRUTS.length - 1][0] - 2).toFixed(1)}, ${PORTAL_STRUTS[PORTAL_STRUTS.length - 1][1].toFixed(1)}, wp.y);
    }
  } else {
    up = 0.25 + 0.75 * exp(-(wp.y - 10.0) / 22.0) * step(10.0, wp.y);
  }
  // the fixtures aim up the north and south faces (the face toward the overlook blazes, the east
  // faces stay dark); the outer side faces catch some spill, the faces into the portals and the
  // stepped-back corner cells little; undersides stay dark, the ledges' tops catch the throw
  vec2 out2 = normalize(d + 1e-3);
  float o = max(dot(n.xz, out2), 0.0);
  float ax = abs(dot(n.xz, al));
  float face = (0.03 + 0.97 * ax * ax + 0.08 * o * o * (1.0 - ax)) * (1.0 - 0.92 * max(-n.y, 0.0)) + 0.35 * max(n.y, 0.0);
  return uFloodE * near * up * face;
}
// the floods' spill onto the cables and suspenders within ~150 m of each tower
vec3 floodSpill(vec3 wp) {
  if (uFloodE.x <= 0.0) return vec3(0.0);
  float r = min(length(wp.xz - uTowers.xy), length(wp.xz - uTowers.zw));
  float h = max(wp.y - uDeckY, 0.0);
  return uFloodE * 0.22 * smoothstep(150.0, 12.0, r) * (0.25 + 0.75 * exp(-h / 50.0));
}
// the roadway lamps light the lower suspenders and the cables near the deck from below
// (ref/13: every suspender glows orange for its lower few tens of metres)
vec3 lampSpill(vec3 wp) {
  if (uLampE.x <= 0.0) return vec3(0.0);
  vec2 rel = wp.xz - uBridgeAxis.xy;
  float along = dot(rel, uBridgeAxis.zw);
  float across = abs(rel.x * uBridgeAxis.w - rel.y * uBridgeAxis.z);
  float onDeck = smoothstep(1050.0, 980.0, abs(along));
  float h = wp.y - uDeckY;
  return uLampE * 0.3 * onDeck * smoothstep(19.0, 12.0, across) * exp(-max(h, 0.0) / 22.0) * smoothstep(-6.0, 0.0, h);
}
// the towers' sky light, occluded: the legs' inner faces in the portals see the other leg and the
// struts (about half the sky an outer face sees), the stepped-back cells and the strut faces sit in
// their recesses; an analytic stand-in for ambient occlusion, from the tower plan
float towerAO(vec3 wp, vec3 n) {
  vec2 dN = wp.xz - uTowers.xy, dS = wp.xz - uTowers.zw;
  vec2 d = dot(dN, dN) < dot(dS, dS) ? dN : dS;
  vec2 al = uBridgeAxis.zw;
  vec2 ac = vec2(-al.y, al.x);
  float ds = dot(d, al);
  float dc = dot(d, ac);
  if (abs(ds) > 12.0 || abs(dc) > 21.0 || wp.y < 6.0 || wp.y > 222.0) return 1.0;
  vec2 wd = towerTier(wp.y);
  float sideS = dc < 0.0 ? -1.0 : 1.0;
  float dn = abs(dc) - ${(BRIDGE_AXIS.cableSpacing / 2).toFixed(2)};
  float nA = dot(n.xz, al);
  float nC = dot(n.xz, ac) * sideS;
  if (abs(dn) < wd.x * 0.5 + 0.6 && abs(ds) < wd.y * 0.5 + 0.6) {
    if (nC < -0.7) return 0.4;
    if (abs(nA) > 0.7 && abs(ds) < wd.y * 0.5 - 0.35) return 0.6;
    if (nC > 0.7 && dn < wd.x * 0.5 - 0.3) return 0.6;
    return 1.0;
  }
  if (dn < -wd.x * 0.5) {
    if (n.y < -0.5) return 0.45;
    if (abs(nA) > 0.7) return 0.82;
    return 0.55;
  }
  return 1.0;
}
// box-filtered pulse: share of [0,1) cells covered by [a,b], filtered over width w
float pulseF(float x, float a, float b, float w) {
  w = max(w, 1e-4);
  float x0 = x - 0.5 * w, x1 = x + 0.5 * w;
  float i0 = floor(x0) * (b - a) + clamp(fract(x0), a, b) - a;
  float i1 = floor(x1) * (b - a) + clamp(fract(x1), a, b) - a;
  return (i1 - i0) / w;
}
// sodium/LED light is nearly one colour band: the paint answers gold, not red (but not grey either)
// (a phone's red channel saturates on the floodlit paint first, so it photographs gold-orange, ref/13:
// the paint's answer is pulled toward a gold of its own brightness, never toward grey, which read tan)
vec3 nightAlb(vec3 alb) { return mix(alb, dot(alb, vec3(0.55, 0.4, 0.05)) * vec3(1.0, 0.7, 0.1), 0.45); }
// the roadway lamps: amber pools along the deck
vec3 lampLight(vec3 wp, vec3 n) {
  if (uLampE.x <= 0.0) return vec3(0.0);
  vec2 rel = wp.xz - uBridgeAxis.xy;
  float along = dot(rel, uBridgeAxis.zw);
  float across = abs(rel.x * uBridgeAxis.w - rel.y * uBridgeAxis.z);
  float onDeck = smoothstep(1050.0, 980.0, abs(along));
  float h = wp.y - uDeckY;
  float band = smoothstep(16.0, 8.0, across) * smoothstep(-9.0, -1.0, h) * smoothstep(14.0, 4.0, h);
  float pools = 0.55 + 0.45 * pow(abs(cos(along * 3.14159 / 15.24)), 6.0);
  return uLampE * onDeck * band * pools * (0.4 + 0.6 * max(n.y, 0.0));
}
`;

const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE_GLSL}
${ATMOS_GLSL}
${BRIDGE_LIGHT_GLSL}
${TRAFFIC_GLSL}
uniform vec3 uAlbedo;
uniform float uSlot;
uniform float uRough;
uniform float uOpacity;
uniform float uNightLights;// 0..1 headlights on
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vUv;

void main() {
  #include <logdepthbuf_fragment>
  ggClip(vWorld);
  vec3 n = normalize(vNormal);
  vec3 V = normalize(uEye - vWorld);
  if (!gl_FrontFacing) n = -n;
  float fp = length(fwidth(vWorld));
  vec3 alb = uAlbedo;
  float rough = uRough;
  int slot = int(uSlot + 0.5);
  float carAO = 0.0, carSh = 0.0;

  if (slot == 0 || slot == 4) {
    // weathering, faded before it aliases
    float w1 = 1.0 - smoothstep(2.0, 6.0, fp);
    float w2 = 1.0 - smoothstep(0.4, 1.4, fp);
    float mott = ggNoise(vWorld.xz / 9.0 + vWorld.y / 13.0) * 0.6 + ggNoise(vec2(vWorld.x + vWorld.z, vWorld.y) / 3.0) * 0.4;
    alb *= 1.0 + (mott - 0.5) * 0.16 * w1;
    float vert = 1.0 - abs(n.y);
    float drip = ggNoise(vec2((vWorld.x - vWorld.z) * 1.3, vWorld.y / 22.0));
    alb *= 1.0 - smoothstep(0.55, 0.9, drip) * 0.14 * vert * w2;
    // the cellular legs: a joint between the 3.5 ft cells (a dark seam every 1.07 m) on the
    // tower faces, box-filtered by the footprint so it fades to its mean before it can alias
    vec2 relT = vWorld.xz - uBridgeAxis.xy;
    float tsA = dot(relT, uBridgeAxis.zw), tsC = dot(relT, vec2(-uBridgeAxis.w, uBridgeAxis.z));
    float nearT = step(abs(abs(tsA) - ${(BRIDGE_AXIS.span / 2).toFixed(1)}), 12.0) * step(abs(tsC), 21.0) * step(8.0, vWorld.y);
    if (nearT > 0.5 && abs(n.y) < 0.3) {
      float u = abs(dot(n.xz, uBridgeAxis.zw)) > 0.7 ? tsC : tsA;
      float fu = max(fwidth(u), 1e-3) / 1.07;
      alb *= 1.0 - 0.3 * pulseF(u / 1.07, 0.0, 0.13, fu);
    }
    // weathering darkens up-facing paint a little (chalky, dirty), it does not grey it
    alb *= 1.0 - 0.1 * max(n.y, 0.0);
  } else if (slot == 1) {
    // roadway: lane lines (white dashes), the median barrier (yellow), tyre-darkened lanes
    float nAc = vUv.x, s = vUv.y;
    float wl = 1.0 - smoothstep(0.08, 0.3, fp);
    float laneLine = 0.0;
    for (int k = 1; k < 6; k++) {
      float x = -9.75 + float(k) * 3.25;
      if (k == 3) continue;
      laneLine += step(abs(nAc - x), 0.08) * step(fract(s / 12.2), 0.25);
    }
    alb = mix(alb, vec3(0.6), laneLine * wl * 0.8);
    float med = step(abs(nAc), 0.3);
    alb = mix(alb, vec3(0.55, 0.45, 0.08), med * 0.9);
    float track = 0.5 + 0.5 * cos((nAc + 9.75) / 3.25 * 6.2832 * 2.0);
    alb *= 1.0 - 0.12 * track * w2Dummy(fp);
    // the cars' contact shadows: under each car a soft dark footprint (the sky is blocked), and
    // its sun shadow, short and soft, where the ray to the sun passes through the body
    vec2 ns = vUv;
    // the pixel's footprint on the road: its extent along s, and an across width of the same area
    vec2 gx = dFdx(vUv), gy = dFdy(vUv);
    float fs = max(abs(gx.y) + abs(gy.y), 1e-3);
    vec2 fwr = vec2(abs(gx.x * gy.y - gx.y * gy.x) / fs, fs);
    carAO = carInside(ns, 0.0, 0.45, fwr);
    if (uSunDir.y > 0.02) {
      vec3 Sd = uSunDir / max(uSunDir.y, 0.12);
      vec2 sl = vec2(dot(Sd.xz, vec2(-uBridgeAxis.w, uBridgeAxis.z)), dot(Sd.xz, uBridgeAxis.zw));
      carSh = max(carInside(ns + sl * 0.35, 0.35, 0.3, fwr), carInside(ns + sl * 0.9, 0.9, 0.35, fwr));
    }
  } else if (slot == 2) {
    float m = ggNoise(vWorld.xz / 4.0 + vWorld.y / 5.0);
    alb *= 0.86 + 0.28 * m;
    // the pylons' Art Deco pilasters: recessed vertical channels (~3.2 m pitch, a third of it in
    // shadow) and finer fluting, each box-filtered by the pixel footprint
    float vert = 1.0 - abs(n.y);
    float hcoord = dot(vWorld.xz, normalize(vec2(-n.z, n.x) + 1e-4));
    float fwp = max(fwidth(hcoord), 1e-3);
    float fl = 0.5 + 0.5 * cos(hcoord / 1.2 * 6.2832);
    float fw = fwp / 1.2;
    alb *= 1.0 - 0.14 * fl * vert * (1.0 - smoothstep(0.3, 0.8, fw)) - 0.05 * vert * smoothstep(0.3, 0.8, fw);
    float ch = fract(hcoord / 3.2);
    float fwc = fwp / 3.2;
    float chan = mix(step(0.62, ch) * step(ch, 0.95), 0.33, smoothstep(0.25, 0.7, fwc));
    alb *= 1.0 - 0.38 * chan * vert * step(10.0, vWorld.y);
    // the broad recessed panels between the pilasters (~7 m pitch, the deep third in shadow):
    // these still read from the overlook 2 km off, where the fine channels have averaged out
    float pb = fract(hcoord / 7.0 + 0.2);
    float fwb = fwp / 7.0;
    float pan = mix(smoothstep(0.5, 0.56, pb) * smoothstep(0.9, 0.84, pb), 0.34, smoothstep(0.3, 0.75, fwb));
    alb *= 1.0 - 0.42 * pan * vert * step(6.0, vWorld.y);
    // rain streaks and a darker, damp foot
    float streak = ggNoise(vec2(hcoord * 0.9, vWorld.y / 30.0));
    alb *= 1.0 - 0.12 * smoothstep(0.55, 0.85, streak) * vert * (1.0 - smoothstep(0.5, 1.5, fp));
    alb *= mix(0.7, 1.0, smoothstep(2.0, 14.0, vWorld.y));
  }

  // the roadway and sidewalks sample the shadow map 2.5 m up: at ~1 m a texel the curb barriers'
  // and railings' shadows smear into a band metres wide; the towers' and cables' shadows still land
  // rain: a water film darkens the asphalt and the walk (the pores fill) and turns them into a dim
  // mirror of the sky; wet paint goes a little darker and glossier
  float wetUp = uWet * smoothstep(0.5, 0.9, n.y);
  float wetRoad = (slot == 1 || slot == 3) ? wetUp : 0.0;
  alb *= 1.0 - 0.38 * wetRoad - ((slot == 0 || slot == 4) ? 0.08 * uWet : 0.0);
  float sh = ggShadow(vWorld + vec3(0.0, (slot == 1 || slot == 3) ? 2.5 : 0.0, 0.0), n) * (1.0 - 0.9 * carSh);
  float ao = (slot == 0 || slot == 4) ? towerAO(vWorld, n) : 1.0 - 0.55 * carAO;
  vec3 Ein = uSunE * max(dot(n, uSunDir), 0.0) * sh + uMoonE * max(dot(n, uMoonDir), 0.0);
  vec3 amb = ggAmbient(n);
  if (slot == 1 || slot == 3) {
    // the deck's shade (the towers' and cables' shadows on the roadway): a horizontal surface sees the
    // whole dome, its bright horizon band too, and the sunlit barriers, cars and legs around it, so
    // the tower's shadow on the road is a blue-grey a third of the sunlit asphalt (ref/01), not navy
    float up = max(n.y, 0.0);
    amb += (0.5 * uSkyHor + uSunE * max(uSunDir.y, 0.0) * (0.04 / GG_PI)) * up;
  }
  if (slot == 0 || slot == 4 || slot == 2) {
    // the bounce: a face turned from the sun still sees the sunlit water, headlands and deck below
    // it (warm, ~0.1), and within the towers the paint lights the paint, red on red, so the shade
    // on International Orange stays a deep red-orange (ref/01, ref/03), never a purple-maroon
    float sunUp = max(uSunDir.y, 0.0);
    amb += uSunE * sunUp * ((slot == 2 ? 0.05 : 0.12) / GG_PI) * (0.5 - 0.5 * n.y) * vec3(1.0, 0.88, 0.74);
    if (slot != 2) {
      float rT = min(length(vWorld.xz - uTowers.xy), length(vWorld.xz - uTowers.zw));
      amb += alb * uSunE * sunUp * (0.14 / GG_PI) * (0.35 + 0.65 * smoothstep(34.0, 16.0, rT));
    }
  }
  vec3 col = alb / GG_PI * Ein + alb * amb * ao;
  // semi-gloss specular from the sun
  vec3 H = normalize(uSunDir + V);
  float a2 = rough * rough * rough * rough;
  float NdH = max(dot(n, H), 0.0);
  float d = NdH * NdH * (a2 - 1.0) + 1.0;
  float NdL = max(dot(n, uSunDir), 0.0);
  float F = 0.04 + 0.96 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  col += uSunE * sh * NdL * a2 / (GG_PI * d * d) * F / (4.0 * max(dot(n, V), 0.1) * max(NdL, 0.1)) * 0.6;
  // sky reflection on glossy surfaces at grazing angles
  vec3 R = reflect(-V, n);
  float Fr = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  // (semi-gloss paint blurs the sky: (1 - rough)^2, or it washes every face blue-white)
  col += ggSky(normalize(vec3(R.x, max(R.y, 0.02), R.z))) * Fr * ((1.0 - rough) * (1.0 - rough) * 0.5 + 0.75 * wetRoad + ((slot == 0 || slot == 4) ? 0.12 * uWet : 0.0)) * ao;
  // night: floodlights and lamps
  vec3 albN = nightAlb(alb);
  col += albN / GG_PI * (floodLight(vWorld, n) * (slot == 0 || slot == 4 ? 1.0 : 0.6) + lampLight(vWorld, n));

  col = ggAtmos(col, vWorld, ggIgn(gl_FragCoord.xy));
  gl_FragColor = ggOut(col, uOpacity);
}
`.replace("w2Dummy(fp)", "(1.0 - smoothstep(0.4, 1.4, fp))");

export type BridgeSharedUniforms = {
  uTowers: THREE.IUniform<THREE.Vector4>;
  uFloodE: THREE.IUniform<THREE.Vector3>;
  uDeckY: THREE.IUniform<number>;
  uTraffic: THREE.IUniform<number>;
  uNightLights: THREE.IUniform<number>;
};

export function createBridgeUniforms(towers: { north: [number, number]; south: [number, number] }): BridgeSharedUniforms {
  return {
    uTowers: { value: new THREE.Vector4(towers.north[0], towers.north[1], towers.south[0], towers.south[1]) },
    uFloodE: { value: new THREE.Vector3() },
    uDeckY: { value: 76 },
    uTraffic: { value: 0.55 },
    uNightLights: { value: 0 },
  };
}

// ---- the cars ----------------------------------------------------------------------

const CAR_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
${NOISE_GLSL}
uniform float uTime;
uniform vec4 uBridgeAxis;
${TRAFFIC_GLSL}
${ROAD_GLSL}
attribute vec3 aCorner;   // along 0..1, across -0.5..0.5, up 0..1
attribute vec3 aCar;      // lane, slot, part (0 body, 1 cabin)
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vPaint;
varying vec3 vLocal;      // part, up 0..1 in the part, across -0.5..0.5
varying float vLights;    // +1 headlights on the +s face, -1 tail lights there
void main() {
  float lane = aCar.x;
  float sp = carSpacing(lane);
  float c = floor((${CAR_RANGE.s0.toFixed(1)} - carBase(lane)) / sp) + aCar.y;
  float hc, offN;
  vec4 d = carCell(lane, c, hc, offN);
  float part = aCar.z;
  bool truck = hc < GG_TRUCK;
  if (d.y <= 0.0 || d.x > ${CAR_RANGE.s1.toFixed(1)} || (truck && part > 0.5)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float dir = carDir(lane);
  // body: the full length, 0.28 m to 0.82 m up; cabin: the middle half, toward the rear
  vec2 a = vec2(0.0, 1.0);
  vec2 z = truck ? vec2(0.35, d.w) : vec2(0.28, 0.82);
  float w = d.z;
  if (part > 0.5) {
    a = dir > 0.0 ? vec2(0.2, 0.7) : vec2(0.3, 0.8);
    z = vec2(0.82, d.w);
    w *= 0.86;
  }
  float s = d.x + d.y * mix(a.x, a.y, aCorner.x);
  float n = carLaneC(lane) + offN + aCorner.y * w;
  float y = ggRoadZ(s) + mix(z.x, z.y, aCorner.z);
  vec2 al = uBridgeAxis.zw;
  vec2 ac = vec2(-al.y, al.x);
  vec3 wp = vec3(uBridgeAxis.x + al.x * s + ac.x * n, y, uBridgeAxis.y + al.y * s + ac.y * n);
  vWorld = wp;
  vNormal = vec3(al.x * normal.x + ac.x * normal.y, normal.z, al.y * normal.x + ac.y * normal.y);
  // paint from the US fleet's colours: white, black, grey, silver, blue, red, beige/brown, a few
  // brighter ones (white and silver ~35 %, the rest dark or coloured, as on the deck in ref/01)
  float pc = ggHash12(vec2(c * 1.7, lane + 9.0));
  vec3 paint = pc < 0.21 ? vec3(0.68) : pc < 0.42 ? vec3(0.022) : pc < 0.58 ? vec3(0.12, 0.125, 0.13) : pc < 0.71 ? vec3(0.36, 0.37, 0.38)
    : pc < 0.81 ? vec3(0.02, 0.045, 0.15) : pc < 0.89 ? vec3(0.34, 0.02, 0.02) : pc < 0.95 ? vec3(0.26, 0.2, 0.13) : vec3(0.05, 0.16, 0.3);
  // trucks and buses: white boxes, grey, a few dark
  if (truck) paint = pc < 0.4 ? vec3(0.7) : pc < 0.75 ? vec3(0.34, 0.34, 0.33) : vec3(0.06, 0.07, 0.08);
  vPaint = paint;
  vLocal = vec3(part + (truck ? 2.0 : 0.0), aCorner.z, aCorner.y);
  vLights = dir;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const CAR_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE_GLSL}
${ATMOS_GLSL}
${BRIDGE_LIGHT_GLSL}
uniform float uNightLights;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vPaint;
varying vec3 vLocal;
varying float vLights;
void main() {
  #include <logdepthbuf_fragment>
  ggClip(vWorld);
  vec3 n = normalize(vNormal);
  vec3 V = normalize(uEye - vWorld);
  float part = vLocal.x;
  vec3 alb = vPaint;
  float gloss = 0.6;
  // the cabin's sides, front and back are glass: dark, and a mirror for the sky
  bool glassF = part > 0.5 && part < 1.5 && abs(n.y) < 0.5 && vLocal.y > 0.12;
  if (glassF) { alb = vec3(0.02, 0.022, 0.025); gloss = 1.0; }
  // (the shadow map is ~1 m a texel: sampled 2 m up, the barriers' smeared shadows miss the cars)
  float sh = ggShadow(vWorld + vec3(0.0, 2.0, 0.0), n);
  vec3 Ein = uSunE * max(dot(n, uSunDir), 0.0) * sh + uMoonE * max(dot(n, uMoonDir), 0.0);
  // the sides see the road and the barriers below them, the sky above: grey, never navy
  vec3 amb = ggAmbient(n) * (n.y > 0.5 ? 1.0 : 0.8);
  vec3 col = alb / GG_PI * Ein + alb * amb;
  // clear coat / glass: the sky reflected with Fresnel (seen from the overlook the roofs are at
  // grazing angles; a car's curved panels spread the reflection, so it is weaker than a mirror's)
  vec3 R = reflect(-V, n);
  float F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  // the overlook sees the roofs at a grazing angle, but a roof is curved and a car's paint is not a
  // mirror: the sky's Fresnel reflection is capped, or every dark car reads silver-white
  float Fc = min(F, 0.22);
  col += ggSky(normalize(vec3(R.x, max(R.y, 0.02), R.z))) * Fc * gloss * 0.3;
  vec3 H = normalize(uSunDir + V);
  col += uSunE * sh * pow(max(dot(n, H), 0.0), 120.0) * F * gloss * 3.0;
  col += alb / GG_PI * (lampLight(vWorld, n) + floodLight(vWorld, n) * 0.5);
  // night: the faces toward +s (the camera's way) carry headlights (northbound) or tail lights;
  // each lamp is a few tens of cm, so its radiance is high enough to survive a pixel's averaging
  if (uNightLights > 0.0 && dot(n.xz, uBridgeAxis.zw) > 0.7 && (part < 0.5 || part > 1.5)) {
    float lamp = smoothstep(0.17, 0.08, abs(abs(vLocal.z) - 0.36)) * step(part > 1.5 ? 0.04 : 0.3, vLocal.y) * step(vLocal.y, part > 1.5 ? 0.2 : 0.85);
    // a face a pixel or two across: the lamps' mean over the face, so they cannot fall between samples
    lamp = mix(lamp, 0.26, smoothstep(0.12, 0.45, fwidth(vLocal.z)));
    col += (vLights > 0.0 ? vec3(1.0, 0.93, 0.8) * 2.4e-2 : vec3(1.0, 0.04, 0.02) * 1.1e-2) * lamp * uNightLights;
  }
  col = ggAtmos(col, vWorld, ggIgn(gl_FragCoord.xy));
  gl_FragColor = ggOut(col, 1.0);
}
`;

function createCarMaterial(shared: SharedUniforms, bridgeU: BridgeSharedUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: CAR_VERT,
    fragmentShader: CAR_FRAG,
    uniforms: { ...shared, ...bridgeU },
  });
}

export function createBridgeMaterial(slot: MeshSlot, shared: SharedUniforms, bridgeU: BridgeSharedUniforms): THREE.ShaderMaterial {
  if (slot === "cars") return createCarMaterial(shared, bridgeU);
  const net = slot === "net";
  return new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: {
      ...shared,
      ...bridgeU,
      uAlbedo: { value: lin(BRIDGE_ALBEDO[slot]) },
      uSlot: { value: SLOT_ID[slot] },
      uRough: { value: slot === "paint" || slot === "steelDark" ? 0.55 : slot === "asphalt" ? 0.85 : 0.8 },
      uOpacity: { value: net ? 0.3 : 1 },
    },
    side: THREE.DoubleSide,
    transparent: net,
    depthWrite: !net,
  });
}

// ---- wires -----------------------------------------------------------------------

const WIRE_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE_GLSL}
${ATMOS_GLSL}
${BRIDGE_LIGHT_GLSL}
uniform vec3 uColor;
uniform float uOpacity;
uniform float uWireKind;   // 0 main cable, 1 suspender, 2 other
varying float vSide;
varying float vCoverage;
varying float vHalfPx;
varying float vAlpha;
varying float vU;
varying vec3 vSideW;
varying vec3 vWorldPos;
void main() {
  #include <logdepthbuf_fragment>
  ggClip(vWorldPos);
  float s = clamp(vSide, -1.0, 1.0);
  vec3 V = normalize(uEye - vWorldPos);
  // a round section: the normal turns from the side vector to the view vector
  vec3 N = normalize(vSideW * s + V * sqrt(max(0.0, 1.0 - s * s)));
  // the wire's axis as seen (perpendicular to the view ray and the ribbon's width)
  vec3 T = normalize(cross(vSideW, V) + 1e-5);
  float sh = ggShadow(vWorldPos, N);
  float shS = mix(sh, 1.0, 0.25);
  // a wire under ~3 px is the average of its visible half: the cylinder's lit fraction
  // (1/4 (sin phi + (pi - phi) cos phi), phi between light and view across the axis), so a
  // sub-pixel suspender keeps the brightness of the whole rope instead of one facing normal
  float avg = smoothstep(3.0, 1.2, vHalfPx * 2.0);
  vec3 Ls = uSunDir - T * dot(uSunDir, T);
  vec3 Vp = normalize(V - T * dot(V, T) + 1e-5);
  float ls = length(Ls);
  float cphi = clamp(dot(Ls / max(ls, 1e-4), Vp), -1.0, 1.0);
  float phi = acos(cphi);
  float cyl = ls * 0.25 * (sin(phi) + (GG_PI - phi) * cphi);
  vec3 sunLit = uSunE * mix(max(dot(N, uSunDir), 0.0), cyl, avg) * shS;
  vec3 Nm = normalize(Vp + vec3(0.0, 0.45, 0.0));
  vec3 Na = normalize(mix(N, Nm, avg));
  vec3 Ein = sunLit + uMoonE * max(dot(Na, uMoonDir), 0.0);
  vec3 col = uColor / GG_PI * Ein + uColor * ggAmbient(Na);
  vec3 H = normalize(uSunDir + V);
  col += uSunE * 0.04 * pow(max(dot(N, H), 0.0), 30.0) * sh;
  if (uWireKind < 0.5) {
    // the main cable: semi-gloss paint over a smooth wrapped surface, a bright sunlit top edge
    float topSide = s * sign(dot(vSideW, vec3(0.0, 1.0, 0.0)));
    float top = mix(smoothstep(0.15, 0.85, topSide), 0.3, avg);
    col += uSunE * sh * max(dot(vec3(0.0, 1.0, 0.0), uSunDir), 0.0) * uColor * 0.22 * top;
    vec3 R = reflect(-V, N);
    float Fr = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
    col += ggSky(normalize(vec3(R.x, max(R.y, 0.02), R.z))) * (0.05 + Fr) * 0.35 * top;
    col += uSunE * sh * 0.08 * pow(max(dot(N, H), 0.0), 60.0);
  }
  vec3 albN = nightAlb(uColor);
  col += albN / GG_PI * (floodLight(vWorldPos, Na) * 0.9 + lampLight(vWorldPos, Na) + floodSpill(vWorldPos) + lampSpill(vWorldPos));
  col = ggAtmos(col, vWorldPos, ggIgn(gl_FragCoord.xy));
  float edge = clamp((1.0 - abs(vSide)) * vHalfPx + 0.5, 0.0, 1.0);
  // coverage reads a little stronger than linear: a 0.5 px rope still shows as a crisp line in a photo
  float cov = uWireKind < 1.5 ? pow(vCoverage, 0.7) : vCoverage;
  vec4 o = ggOut(col, uOpacity * vAlpha * cov * edge);
  gl_FragColor = o;
}
`;

const WIRE_COLOR: Record<WireKind, string> = {
  cable: "#cc472d",
  suspender: "#cc472d",
  truss: "#bc412b",
  bracing: "#ad3c29",
  rail: "#c0432d",
  post: "#c0432d",
  lamp: "#5a5552",
};

export function createWireMaterialFor(kind: WireKind, shared: SharedUniforms, bridgeU: BridgeSharedUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: WIRE_VERTEX_GLSL.replace("uniform float uViewportHeight;", "uniform float uViewportH;").replace("uViewportHeight)", "uViewportH)"),
    fragmentShader: WIRE_FRAG,
    uniforms: {
      ...shared,
      ...bridgeU,
      uColor: { value: lin(WIRE_COLOR[kind]) },
      uOpacity: { value: 1 },
      uMinPx: { value: kind === "suspender" ? 1.1 : 1.4 },
      uWireKind: { value: kind === "cable" ? 0 : kind === "suspender" ? 1 : 2 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}
