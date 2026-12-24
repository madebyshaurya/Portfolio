// The Golden Gate from the Battery Spencer overlook as a real 3D scene
// (three.js, loaded only with the footer). Same contract as ../renderer.ts:
// createRenderer(canvas, look, clock, onFirstFrame, dead, initialWeather)
// resolves to a Renderer, or null without WebGL2 (the pencil sketch stays).
//
// This file only orchestrates; each part lives in its own module:
//   geo.ts (frame, cameras) · terrain.ts / city.ts / bridge.ts (geometry)
//   atmosphere.glsl.ts (the light every material shares) · sky.ts (sky,
//   sun, moon, clouds, stars) · water.ts · materials/{terrain,bridge,city}.ts
//   night.ts (lamps, floods, windows, light sprites) · post.ts (exposure's
//   end, bloom, tone, grain, the pixel look) · life.ts (what moves)
//
// A frame (24 a second while the visitor interacts, 15 idle, on a timer, only while visible):
//   [every ~8 s of sky time, or while the weather eases] the light: sun,
//   moon, sky tables, exposure, shadow map
//   the reflection pass (every other frame, half resolution, from the eye
//   mirrored under the water) -> the main HDR pass (4x MSAA) -> post
// Building is staged so it never blocks scrolling: fetches in parallel, the
// bridge, terrain and city meshes in slices of a few milliseconds, textures
// uploaded one per task, every shader (scene, sky tables, post) compiled with
// KHR_parallel_shader_compile, then each object drawn once per target, one per
// task, so the driver's pipeline builds never land in one long first frame.
// While running, a fence per frame skips a tick when the GPU is still behind.

import * as THREE from "three";
import { fallbackWeather, type PlaceWeather } from "@/lib/weather";
import { moonPosition, planets, stars, sunPosition, type Vec3 as AVec3 } from "../astro";
import { fogAmount, grassGold, sfLocal, weatherParamsFrom, type Clock, type WeatherParams } from "./clock";
import { DUSK_PALETTE } from "../palette";
import { createSharedUniforms } from "./atmosphere.glsl";
import { buildBridgeSteps, type BridgeModel, type MeshSlot, type WireKind } from "./bridge";
import { buildBayBridge, buildCityGeometryAsync, cityStreetLights, cityVariantFor, loadCity } from "./city";
import { BRIDGE_AXIS, cameraFor, TOWERS, type Vec3 } from "./geo";
import { createLife } from "./life";
import { createBridgeMaterial, createBridgeUniforms, createWireMaterialFor } from "./materials/bridge";
import { createCityMaterial, createPlainMaterial } from "./materials/city";
import { createScrub } from "./materials/scrub";
import { createTerrainMaterial } from "./materials/terrain";
import { createFogPass } from "./fogpass";
import { createLightSprites, nightLevels } from "./night";
import { createPost, type PostParams } from "./post";
import { createSkyDome, createSkyLuts, createStarField, skyLight, SUN_TOP, type AirParams } from "./sky";
import { buildTerrainGeometry, createTerrainTextures, loadTerrain, pickTerrainVariant, terrainUniforms } from "./terrain";
import { advanceWater, createWater, updateWater } from "./water";

export type Look = "paint" | "pixel";

export type Renderer = {
  resize: (w: number, h: number) => void;
  setRunning: (on: boolean) => void;
  setStill: (still: boolean) => void;
  /** smoothly damp live SF weather (~1.2 s) or snap immediately on overrides / reduced motion */
  setWeather: (weather: PlaceWeather, fromFallback: boolean, instant?: boolean) => void;
  /** gentle overlook gaze shift (a little real parallax) from a normalised pointer (-1..1) */
  setPointer: (nx: number, ny: number, active: boolean) => void;
  /** quiet coastal event on click/tap: shooting star at dusk/night, wheeling gull by day */
  triggerEvent: (nx: number, ny: number) => "meteor" | "gull" | null;
  /** free everything; keepContext after a context loss, so the browser can still restore it */
  destroy: (keepContext?: boolean) => void;
};

const FPS = 24;
/** the rate once nothing answers the visitor (see hzNow) */
const IDLE_FPS = 15;
/** the rate after CALM_MS more of that: someone reading the footer, the tab left open on it */
const CALM_FPS = 12;
const CALM_MS = 20_000;
const D2R = Math.PI / 180;
// the lens rests focused just past the north tower (m): it is the softest-but-one thing in the frame
const LENS_REST = 600;
const nextTask = () => new Promise<void>((r) => setTimeout(r, 0));
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerpN = (a: number, b: number, t: number) => a + (b - a) * t;
const lum = (c: ArrayLike<number>) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** ENU direction to three.js world */
const dirThree = (d: AVec3 | Vec3): [number, number, number] => [d[0], d[2], -d[1]];
/** a repeatable number in [0, 1) for the San Francisco calendar day of an instant */
const dayHash = (ms: number) => {
  const x = Math.sin(Math.floor((ms - 8 * 3600e3) / 86400e3) * 91.3 + 17.7) * 43758.5453;
  return x - Math.floor(x);
};

const DEFAULT_WX: WeatherParams = { cloudCover: 0.08, fog: 0, rain: 0, snow: 0, storm: 0, windMph: 11, gustMph: 15, windDeg: 285, visibilityMi: 16, karl: 0, fromFallback: true };

/**
 * Contexts given up, per canvas, lost a few seconds later rather than at once: when the footer's effect
 * re-runs (a dev hot reload, a look change) the next renderer takes the same canvas, and a context we
 * had lost ourselves would leave it with nothing to draw on. A real unmount still frees the GPU soon.
 */
const pendingLose = new WeakMap<HTMLCanvasElement, number>();

/** Build the renderer, or null without WebGL2. `dead` aborts the build. */
export async function createRenderer(
  canvas: HTMLCanvasElement,
  look: Look,
  clock: Clock,
  onFirstFrame: () => void,
  dead: () => boolean,
  initialWeather?: { weather: PlaceWeather; fromFallback: boolean },
): Promise<Renderer | null> {
  const ctx = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    powerPreference: "high-performance",
    preserveDrawingBuffer: false,
  });
  const pend = pendingLose.get(canvas);
  if (pend) {
    clearTimeout(pend);
    pendingLose.delete(canvas);
  }
  // a context lost on this canvas (a GPU reset) cannot host a renderer until the browser restores it
  if (!ctx || ctx.isContextLost()) return null;
  const gl: WebGL2RenderingContext = ctx;
  const lose = () => {
    const ext = gl.getExtension("WEBGL_lose_context");
    if (!ext) return;
    pendingLose.set(
      canvas,
      window.setTimeout(() => {
        pendingLose.delete(canvas);
        if (!gl.isContextLost()) ext.loseContext();
      }, 3000),
    );
  };
  // dev: ?ggdbg=nofloat takes the 8-bit path the phones without float targets take
  const noFloat = process.env.NODE_ENV !== "production" && new URLSearchParams(location.search).get("ggdbg") === "nofloat";
  const floatOK = !noFloat && !!gl.getExtension("EXT_color_buffer_float");
  gl.getExtension("OES_texture_float_linear");
  const enc = !floatOK;

  // (dev: ?ggx=nolog drops the logarithmic depth, only to time what its gl_FragDepth writes cost)
  const noLog = process.env.NODE_ENV !== "production" && (new URLSearchParams(location.search).get("ggx") ?? "").split(",").includes("nolog");
  // (dev: ?ggx=fraglog keeps three's per-fragment log depth, to time the difference)
  vertexLogDepth(!(process.env.NODE_ENV !== "production" && (new URLSearchParams(location.search).get("ggx") ?? "").split(",").includes("fraglog")));
  const renderer = new THREE.WebGLRenderer({ canvas, context: gl, logarithmicDepthBuffer: !noLog, antialias: false, alpha: false });
  // the context may come from a renderer before this one: start from GL's defaults, as three.js assumes
  renderer.resetState();
  renderer.autoClear = false;
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.debug.checkShaderErrors = process.env.NODE_ENV !== "production";
  const abort = () => {
    renderer.dispose();
    lose();
    return null;
  };

  // dev: ?ggdbg=slow also logs each synchronous build step past 12 ms (a task past 50 ms janks scrolling)
  const bt = (() => {
    if (process.env.NODE_ENV === "production" || new URLSearchParams(location.search).get("ggdbg") !== "slow") return (label: string) => void label;
    let t = performance.now();
    return (label: string) => {
      const n = performance.now();
      if (n - t > 12) console.log(`gg slow build: ${label} ${(n - t).toFixed(0)} ms`);
      t = n;
    };
  })();
  const css0 = { w: Math.max(2, canvas.clientWidth), h: Math.max(2, canvas.clientHeight) };
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const spec0 = cameraFor(css0.w, css0.h);
  const eye = spec0.position;
  const eyeThree = new THREE.Vector3(eye[0], eye[2], -eye[1]);

  // ---- data: start every fetch at once
  const tVariant = pickTerrainVariant(css0.w, dpr);
  const cVariant = cityVariantFor(css0.w, css0.h);
  const terrainP = loadTerrain({ variant: tVariant });
  const cityP = loadCity(cVariant).catch((e) => {
    console.warn("goldengate city:", e);
    return null;
  });

  // ---- shared light and the scene
  const shared = createSharedUniforms();
  shared.uEnc.value = enc ? 1 : 0;
  // Karl lives in the screen-space fog pass (fogpass.ts), not in the materials: the shared uFog keeps no
  // density, so every opaque material's ggFog returns at once. The pass reads the real bank from `karl`,
  // and so does whatever draws without depth (the light sprites with their fog halos, the wires' soft
  // edges, the net): the pass would fog those by the depth behind them, so they draw after it, over the
  // fogged picture, with their own fog.
  // layers: 0 everything, 1 the scrub (main camera only), 2 drawn after the fog (and in the reflection),
  // 3 the fog composite, 4 the city (reflected only at night)
  // (the same for a wet day's cloud ceiling, `ceil`)
  const karl = { value: new THREE.Vector4(0, 0, 30, 0) };
  const ceil = { value: new THREE.Vector4(400, 0, 45, 0) };
  const overDraw = (o: THREE.Object3D) => {
    o.layers.set(2);
    const u = ((o as THREE.Mesh).material as THREE.ShaderMaterial).uniforms;
    if (u && "uFog" in u) u.uFog = karl;
    if (u && "uCeil" in u) u.uCeil = ceil;
  };
  const A = BRIDGE_AXIS;
  shared.uBridgeAxis.value.set(A.centre[0], -A.centre[1], A.along[0], -A.along[1]);
  const towerXZ = { north: [TOWERS.north.enu[0], -TOWERS.north.enu[1]] as [number, number], south: [TOWERS.south.enu[0], -TOWERS.south.enu[1]] as [number, number] };
  const bridgeU = createBridgeUniforms(towerXZ);
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = true;
  // what does not move between light updates: drawn into the static layer (see render), not every frame
  const statics = new Set<THREE.Object3D>();
  const disposables: { dispose: () => void }[] = [];
  const track = <T extends { dispose: () => void }>(x: T) => {
    disposables.push(x);
    return x;
  };

  const terrain = await terrainP.catch((e) => {
    console.error("goldengate terrain:", e);
    return null;
  });
  if (!terrain || dead()) return abort();

  // the bridge, in slices
  let bridge: BridgeModel | null = null;
  {
    const it = buildBridgeSteps({ viewer: eye, groundZ: (x, y) => Math.max(terrain.sampleHeight(x, y), -3) });
    let t0 = performance.now();
    for (let r = it.next(); ; r = it.next()) {
      if (r.done) {
        bridge = r.value;
        break;
      }
      if (performance.now() - t0 > 6) {
        await nextTask();
        if (dead()) return abort();
        t0 = performance.now();
      }
    }
  }

  // Near the eye the polar grid is centimetres fine and two thirds of the desktop mesh (~450k triangles)
  // lay there outside the frame (below and beside the lens), drawn twice a frame (picture and mirror) for
  // nothing. Keep only what this footer's framing can see, for aspects within 1.3x of this one (the camera
  // eases between the phone and desktop presets; wider than desktop it only crops) and in the water's
  // mirror, with a margin for the pointer's small head turn, which matters most at arm's length. A resize
  // past that band rebuilds the mesh (resize below)
  const viewTest = (aspect: number) => {
    const lo = aspect / 1.3, hi = aspect >= 2.65 / 1.3 ? Infinity : aspect * 1.3;
    const views = [0, 0.25, 0.5, 0.75, 1].map((k) => {
      const a = Math.exp(Math.log(lo) + (Math.log(Math.min(hi, 2.65)) - Math.log(lo)) * k);
      const c = cameraFor(a * 1000, 1000);
      const yaw = c.yawDeg * D2R, pitch = c.pitchDeg * D2R;
      const f = [Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
      const r = [Math.cos(yaw), -Math.sin(yaw), 0];
      const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
      const th = Math.tan((c.vFovDeg * D2R) / 2);
      return { p: c.position, f, r, u, th, tw: th * c.aspect };
    });
    const inView = (x: number, y: number, z: number) => {
      for (const zz of [z, -z])
        for (const c of views) {
          const dx = x - c.p[0], dy = y - c.p[1], dz = zz - c.p[2];
          const depth = dx * c.f[0] + dy * c.f[1] + dz * c.f[2];
          if (depth < 0.05) continue;
          // (in half-frame units: 1 is the frame's edge)
          const m = 1.12 + 2 / Math.max(0.5, Math.hypot(dx, dy, dz));
          if (Math.abs((dx * c.r[0] + dy * c.r[1] + dz * c.r[2]) / (depth * c.tw)) < m && Math.abs((dx * c.u[0] + dy * c.u[1] + dz * c.u[2]) / (depth * c.th)) < m) return true;
        }
      return false;
    };
    return { lo, hi, inView };
  };
  // (dev: ?ggx=allnear keeps the whole near field, for before/after comparisons)
  const allNear = process.env.NODE_ENV !== "production" && (new URLSearchParams(location.search).get("ggx") ?? "").split(",").includes("allnear");
  let terrainBand = viewTest(css0.w / css0.h);
  const tGeo = await buildTerrainGeometry(terrain, { cull: true, inView: allNear ? undefined : terrainBand.inView, inViewWithin: 400 });
  if (dead()) return abort();
  bt("(task) terrain geometry");
  track(tGeo);
  const tTex = createTerrainTextures(terrain, Math.min(8, renderer.capabilities.getMaxAnisotropy()));
  track(tTex);
  const tUni = terrainUniforms(tTex);
  const terrainMat = createTerrainMaterial(shared, tUni);
  track(terrainMat.material);
  const terrainMesh = new THREE.Mesh(tGeo, terrainMat.material);
  terrainMesh.frustumCulled = false;
  scene.add(terrainMesh);
  statics.add(terrainMesh);
  // the scrub below the overlook (main camera only: layer 1)
  bt("terrain textures+material");
  const scrub = createScrub(shared, (x, y) => terrain.sampleHeight(x, y), eye);
  bt("scrub");
  track(scrub.mesh.geometry);
  track(scrub.mesh.material as THREE.Material);
  scene.add(scrub.mesh);

  // bridge meshes and wires
  const shadowScene = new THREE.Scene();
  const depthMat = track(
    new THREE.ShaderMaterial({
      vertexShader: `#include <common>
#include <logdepthbuf_pars_vertex>
void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
#include <logdepthbuf_vertex>
}`,
      fragmentShader: `#include <logdepthbuf_pars_fragment>
void main() {
#include <logdepthbuf_fragment>
gl_FragColor = vec4(1.0); }`,
      side: THREE.DoubleSide,
      colorWrite: false,
    }),
  );
  const bridgeBox = new THREE.Box3();
  for (const slot of Object.keys(bridge.meshes) as MeshSlot[]) {
    const g = track(bridge.meshes[slot]);
    if (!g.getAttribute("position") || g.getAttribute("position").count === 0) continue;
    const m = new THREE.Mesh(g, track(createBridgeMaterial(slot, shared, bridgeU)));
    m.userData.gg = "bridge";
    if ((m.material as THREE.Material).transparent || !(m.material as THREE.Material).depthWrite) overDraw(m);
    m.frustumCulled = false;
    if (slot === "net") m.renderOrder = 15;
    scene.add(m);
    // (the roadway carries the cars' contact shadows, which move with them)
    if (slot !== "net" && slot !== "cars" && slot !== "asphalt") statics.add(m);
    if (slot !== "net") {
      shadowScene.add(new THREE.Mesh(g, depthMat));
      g.computeBoundingBox();
      if (g.boundingBox) bridgeBox.union(g.boundingBox);
    }
  }
  for (const kind of Object.keys(bridge.wires) as WireKind[]) {
    const g = track(bridge.wires[kind]);
    if (!g.getAttribute("position") || g.getAttribute("position").count === 0) continue;
    const m = new THREE.Mesh(g, track(createWireMaterialFor(kind, shared, bridgeU)));
    m.userData.gg = "wire";
    // the wires write depth, so the fog pass fogs them by their own distance (a march of their own, drawn
    // after the pass, cost 5 ms a frame in Karl); only their soft edges take the wire's fog, not the background's
    (m.material as THREE.Material).depthWrite = true;
    // the target's alpha keeps the share of each pixel the wires leave uncovered: the fog composite fogs
    // that share by the depth behind the wire (fogpass.ts)
    const wm = m.material as THREE.ShaderMaterial;
    wm.blending = THREE.CustomBlending;
    wm.blendEquation = THREE.AddEquation;
    wm.blendSrc = THREE.SrcAlphaFactor;
    wm.blendDst = THREE.OneMinusSrcAlphaFactor;
    wm.blendSrcAlpha = THREE.ZeroFactor;
    wm.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    m.frustumCulled = false;
    m.renderOrder = 20;
    scene.add(m);
  }

  bt("bridge meshes");
  // the water
  const water = createWater(shared, tUni, [eyeThree.x, eyeThree.z], towerXZ);
  track(water.mesh.geometry);
  track(water.mesh.material as THREE.Material);
  scene.add(water.mesh);

  bt("water");
  // the sky
  const luts = track(createSkyLuts(floatOK));
  shared.uSkyLutSun.value = luts.sun.texture;
  shared.uSkyLutMoon.value = luts.moon.texture;
  shared.uNoiseTex.value = luts.noise.texture;
  const dome = createSkyDome(shared);
  track(dome.mesh.geometry);
  track(dome.mesh.material as THREE.Material);
  scene.add(dome.mesh);
  statics.add(dome.mesh);
  const starField = createStarField();
  track(starField.points.geometry);
  track(starField.points.material as THREE.Material);
  scene.add(starField.points);

  // the city and the Bay Bridge
  const cityMat = createCityMaterial(shared);
  track(cityMat.material);
  const bay = buildBayBridge();
  {
    const bs = new THREE.Mesh(track(bay.solid), track(createPlainMaterial(shared, "#9aa3a8")));
    bs.frustumCulled = false;
    scene.add(bs);
    statics.add(bs);
    const bc = new THREE.LineSegments(track(bay.cables), track(createPlainMaterial(shared, "#9aa3a8", { lines: true, opacity: 0.12 })));
    bc.frustumCulled = false;
    bc.renderOrder = 21;
    scene.add(bc);
  }
  bt("sky, stars, bay bridge");
  const cityData = await cityP;
  if (dead()) return abort();
  bt("(task) wait city");
  if (cityData) {
    const cg = track(await buildCityGeometryAsync(cityData, { viewFrom: eye }));
    if (dead()) return abort();
    const cm = new THREE.Mesh(cg, cityMat.material);
    cm.userData.gg = "city";
    // (layer 4: in the reflection only once its windows are lit; by day 8 km of buildings reflect as a
    // sub-pixel sliver at the horizon, and they are 215k triangles)
    cm.layers.set(4);
    cm.frustumCulled = false;
    scene.add(cm);
    statics.add(cm);
  }

  bt("(task) city geometry");
  // the lights
  const sprites = createLightSprites(shared, bridge.lights, bay.lights, cityData ? cityStreetLights(cityData, eye) : null);
  track(sprites.points.geometry);
  track(sprites.points.material as THREE.Material);
  scene.add(sprites.points);
  overDraw(sprites.points);

  // what moves: ships and their wakes, boats, birds, meteors, contrails, aircraft lights, rain and snow
  const life = createLife(shared, { groundZ: (x, y) => terrain.sampleHeight(x, y), kinds: sprites.uniforms.uKinds, fogHalo: sprites.uniforms.uFogHalo });
  track(life);
  scene.add(life.group);
  scene.add(life.wakes);
  scene.add(life.precip);
  scene.add(life.lights);
  overDraw(life.lights);

  // ---- render targets
  const rtType = floatOK ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const hdrDepth = new THREE.DepthTexture(2, 2);
  hdrDepth.type = THREE.UnsignedIntType;
  // dev: ?ggx=a,b,c switches parts off to time them (msaa0, msaa2, norefl, noterrain, nowater, nocity,
  // nobridge, nowire, nosky, noscrub, nolog, allnear; info and tstat report triangle counts)
  const ggx = process.env.NODE_ENV !== "production" ? (new URLSearchParams(location.search).get("ggx") ?? "").split(",") : [];
  const hdr = track(new THREE.WebGLRenderTarget(2, 2, { type: rtType, samples: ggx.includes("msaa0") ? 0 : ggx.includes("msaa2") || dpr >= 1.75 ? 2 : 4, depthBuffer: true, depthTexture: hdrDepth, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false }));
  track(hdrDepth);
  // the fog pass samples the resolved depth while it draws into the multisampled buffer: three must never
  // render straight into the texture (WEBGL_multisampled_render_to_texture), which would make that a feedback loop
  (renderer.properties.get(hdr) as { __useRenderToTexture?: boolean }).__useRenderToTexture = false;
  const fogPass = track(createFogPass(shared, karl, ceil, hdrDepth, hdr.texture, floatOK, 3));
  // The static layer: the terrain, the city, the bridge's steel and concrete and the sky, drawn into a
  // multisampled target of their own only when the light, the gaze or the size changes (and every half
  // second or two for the drifting clouds). Each frame copies it into the picture with a multisample to
  // multisample blit (its antialiased edges and depth intact) and draws over it only what moves: the
  // water, the roadway and its traffic, the wires, the scrub, life, lights and stars. The main pass was
  // ~8.5 ms of GPU a frame at 1440x576; most frames now pay the copy and the water.
  const useCache = ggx.includes("cache");
  const staticRT = track(new THREE.WebGLRenderTarget(2, 2, { type: rtType, samples: hdr.samples, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false }));
  staticRT.resolveDepthBuffer = false;
  (renderer.properties.get(staticRT) as { __useRenderToTexture?: boolean }).__useRenderToTexture = false;
  let staticDirty = true, staticAge = 0, staticEvery = 48;
  /** draw only the static layer's objects, or only the rest, into the current target */
  const drawPart = (statics0: boolean, cam: THREE.Camera) => {
    const kids = scene.children;
    const vis = kids.map((o) => o.visible);
    for (const o of kids) if (statics.has(o) !== statics0) o.visible = false;
    renderer.render(scene, cam);
    kids.forEach((o, i) => (o.visible = vis[i]));
  };
  type FbProps = { __webglMultisampledFramebuffer?: WebGLFramebuffer; __webglFramebuffer?: WebGLFramebuffer };
  /** the static layer, colour and depth, into the picture's (multisampled) buffers */
  const copyStatic = () => {
    const sp = renderer.properties.get(staticRT) as FbProps, hp = renderer.properties.get(hdr) as FbProps;
    const src = sp.__webglMultisampledFramebuffer ?? sp.__webglFramebuffer, dst = hp.__webglMultisampledFramebuffer ?? hp.__webglFramebuffer;
    if (!src || !dst) return false;
    const st = renderer.state;
    const sc = gl.isEnabled(gl.SCISSOR_TEST);
    if (sc) gl.disable(gl.SCISSOR_TEST);
    st.bindFramebuffer(gl.READ_FRAMEBUFFER, src);
    st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst);
    gl.blitFramebuffer(0, 0, hdr.width, hdr.height, 0, 0, hdr.width, hdr.height, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    st.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    if (sc) gl.enable(gl.SCISSOR_TEST);
    return true;
  };
  scene.add(fogPass.composite);
  const MAIN_LAYERS = (1 << 0) | (1 << 1) | (1 << 4), OVER_LAYERS = (1 << 2) | (1 << 3);
  // mipmapped and anisotropic: the water blurs it tall and narrow (the ripples smear reflections vertically)
  const refl = track(new THREE.WebGLRenderTarget(2, 2, { type: rtType, depthBuffer: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true }));
  refl.texture.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  water.uniforms.uRefl.value = refl.texture;
  water.uniforms.uReflOn.value = 1;
  if (process.env.NODE_ENV !== "production" && new URLSearchParams(location.search).get("ggdbg") === "norefl") water.uniforms.uReflOn.value = 0;
  if (process.env.NODE_ENV !== "production" && new URLSearchParams(location.search).get("ggdbg") === "shore") water.uniforms.uDbg.value = 1;
  const SHADOW = css0.w < 700 ? 1024 : 2048;
  const shadowDepth = new THREE.DepthTexture(SHADOW, SHADOW);
  shadowDepth.type = THREE.UnsignedIntType;
  shadowDepth.compareFunction = THREE.LessEqualCompare;
  shadowDepth.minFilter = THREE.LinearFilter;
  shadowDepth.magFilter = THREE.LinearFilter;
  const shadowRT = track(new THREE.WebGLRenderTarget(SHADOW, SHADOW, { depthBuffer: true, depthTexture: shadowDepth, type: THREE.UnsignedByteType }));
  shared.uShadowMap.value = shadowDepth;
  shared.uShadowTexel.value = 1 / SHADOW;
  const shadowCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 10);
  const post = track(createPost({ floatOK, enc, pixel: look === "pixel", palette: DUSK_PALETTE }));
  bt("lights, life, targets, post");

  // ---- cameras
  const camera = new THREE.PerspectiveCamera(spec0.vFovDeg, spec0.aspect, spec0.near, spec0.far);
  camera.layers.mask = MAIN_LAYERS;
  const mirror = new THREE.PerspectiveCamera(spec0.vFovDeg, spec0.aspect, spec0.near, spec0.far);
  mirror.layers.enable(2);
  let spec = spec0;
  const MAX_YAW = 0.35 * D2R, MAX_PITCH = 0.16 * D2R, HEAD = 0.35;
  let ptrActive = false, ptrTx = 0, ptrTy = 0;
  let gazeX = 0, gazeY = 0, lastGazeMs = 0;
  // accommodation: how far the focus has moved from the bridge to what the pointer rests on (0..1)
  let focusK = 0;
  const aimCamera = () => {
    const yaw = spec.yawDeg * D2R + gazeX * MAX_YAW;
    const pitch = spec.pitchDeg * D2R + gazeY * MAX_PITCH;
    const f = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    const right = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
    const p = new THREE.Vector3(spec.position[0], spec.position[2], -spec.position[1]).addScaledVector(right, gazeX * HEAD);
    camera.position.copy(p);
    camera.up.set(0, 1, 0);
    camera.lookAt(p.clone().addScaledVector(f, 1000));
    camera.fov = spec.vFovDeg;
    camera.aspect = spec.aspect;
    camera.near = spec.near;
    camera.far = spec.far;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    // the mirror: the same eye reflected in the water plane
    mirror.position.set(p.x, -p.y, p.z);
    const t = p.clone().addScaledVector(f, 1000);
    mirror.up.set(0, -1, 0);
    mirror.lookAt(t.x, -t.y, t.z);
    mirror.fov = camera.fov;
    mirror.aspect = camera.aspect;
    mirror.near = camera.near;
    mirror.far = camera.far;
    mirror.updateProjectionMatrix();
    mirror.updateMatrixWorld();
    const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    water.uniforms.uReflMatrix.value.copy(bias).multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);
    reflDirty = true;
    staticDirty = true;
  };

  // ---- state
  let W = 16, H = 16; // canvas
  let MW = 16, MH = 16; // main pass
  let running = false, still = false, timer = 0, next = 0, first = true, destroyed = false, stillTimer = 0;
  let frameNo = 0, reflDirty = true, shadowDirty = true, shadowReady = false;
  // the animation clock of the last frame, and whether the clouds' drift has been seeded (see render)
  let lastAnimT = -1, cloudSeeded = false, lastNowPerf = -Infinity;
  // the last frame's view-projection: how far the gaze turned since (the lens's shutter follows it)
  const prevVP = new THREE.Matrix4(), histP = new THREE.Vector3();
  let prevVPOK = false;
  const t0 = performance.now();
  // the scene's instant runs on the wall clock: performance.now() stops while a laptop sleeps, and the light
  // would wake up hours behind. What moves is paced by performance.now() (t0)
  const wall0 = Date.now();
  const simNow = () => clock.at + (Date.now() - wall0) * clock.speed;
  let animT = ((clock.at / 1000) % 3600) + 0.001;
  // a live report describes now: at an ?at= instant hours away, the season's weather stands
  const staleLive = (w: PlaceWeather) => w.live && Math.abs(simNow() - Date.now()) > 3 * 3600e3;
  const initWx = !initialWeather
    ? { ...DEFAULT_WX }
    : staleLive(initialWeather.weather)
      ? weatherParamsFrom(fallbackWeather("sf", clock.at), true)
      : weatherParamsFrom(initialWeather.weather, initialWeather.fromFallback);
  const curWx: WeatherParams = { ...initWx };
  const tgtWx: WeatherParams = { ...initWx };
  let wxDirty = false, lastWxMs = 0, wxTick = 0;
  let lastLight = -Infinity;
  let lastSunDir = new THREE.Vector3(0, -1, 0);
  let sunAlt = 0;
  let lastEventMs = -Infinity;
  const post0: PostParams = { bloom: 0.05, threshold: 1.4, wb: [1, 1, 1] as [number, number, number], saturation: 1.06, contrast: 0.1, sharpen: 0, grain: 0.03, grainPx: 1, vignette: 0.2, rain: 0, time: 0, frame: 0 };
  const perf = { ms: 0, n: 0 };
  // dev-only views: ?ggdbg=refl shows the reflection pass, ?ggdbg=norefl the water without it
  const dbg = process.env.NODE_ENV !== "production" ? new URLSearchParams(location.search).get("ggdbg") : null;
  // dev: ?ggdbg=gpu times each pass on the GPU (EXT_disjoint_timer_query_webgl2), shows an EMA per pass in
  // canvas.dataset.ggGpu and logs any frame whose GPU work runs past 30 ms
  const gpuT = dbg === "gpu" ? createGpuTimer(gl, canvas) : null;
  // dev: ?ggdbg=slow logs the CPU time of each step of any frame past 40 ms (a blocking GL call shows where it waits)
  const slowT: [string, number][] | null = dbg === "slow" ? [] : null;
  const mark = (s: string) => slowT?.push([s, performance.now()]);

  // ---- the light of an instant
  const updateLight = (ms: number) => {
    const wx = curWx;
    const sun = sunPosition(ms);
    const moon = moonPosition(ms);
    sunAlt = sun.alt;
    const local = sfLocal(ms);
    // Karl (the marine layer) is only the fog of a fog or clear report, or the season's guess. The low
    // visibility of rain, drizzle, snow, a storm or an overcast is haze plus a cloud ceiling instead: as a
    // bank on the water it turned every wet day into a flat white floor at deck height
    const fog = wx.fromFallback ? Math.max(wx.karl, fogAmount(ms) * 0.88) : Math.max(0, Math.min(1, wx.karl));
    const murk = Math.max(0, Math.min(1, wx.fog - wx.karl));
    // a sky over Karl is clear: the marine layer sits under a dry inversion, and a fog report's cloud cover
    // is that layer itself (rain, drizzle, snow and overcast reports carry no Karl, so they keep theirs)
    const cloud = Math.max(0, Math.min(1, wx.cloudCover)) * (1 - 0.97 * smooth(0.3, 0.75, fog));
    const rain = Math.max(0, Math.min(1, wx.rain));
    const storm = Math.max(0, Math.min(1, wx.storm));
    const snow = Math.max(0, Math.min(1, wx.snow));
    const sd = dirThree(sun.dir);
    const md = dirThree(moon.dir);
    shared.uSunDir.value.set(...sd);
    shared.uMoonDir.value.set(...md);
    const eyeH = camera.position.y || eye[2];

    // the air: coastal haze from the visibility, more in rain and fog
    // (a fog report's visibility is measured in the bank: above it, where the overlook stands, the air is clean)
    const visFog0 = Math.max(80, (wx.visibilityMi || 16) * 1609);
    const souper0 = smooth(420, 180, visFog0);
    const visM = Math.max(800, lerpN((wx.visibilityMi || 16) * 1609, 30000, smooth(0.76, 0.86, fog) * (1 - souper0)));
    // (reported visibility tops out at 10-12 mi on most days; clear winter air after a front is cleaner than that says)
    // deep Karl carries its own extinction (uFog), so the haze does not double it
    const deepFog = smooth(0.76, 0.86, fog);
    // (a wet day's report is nearer Koschmieder's 3.9 / visibility than a clear day's: rain and spray)
    const wetHaze = smooth(0.05, 0.4, murk);
    const betaM = Math.min(1.6e-3, Math.max(3.4e-5, ((0.85 + 0.6 * wetHaze) / visM) * (1 - 0.7 * deepFog) + 6e-5 * rain + 1.5e-4 * snow + 4e-5 * fog));
    // a shallow marine haze layer: a pale band at the horizon, a clean blue overhead; deeper under rain
    const air: AirParams = { betaM, hm: 450 + 450 * wetHaze, g: 0.74, ms: 0.06 };
    shared.uBetaM.value = betaM;
    shared.uHM.value = air.hm;

    const sL = skyLight(eyeH, sd, air);
    const moonUp = moon.alt > -3;
    const mL = moonUp ? skyLight(eyeH, md, air) : null;
    // the moon's irradiance above the air: the phase law (Allen), full moon ~2.5e-6 of the sun
    const phaseAng = Math.acos(Math.max(-1, Math.min(1, 2 * moon.illum - 1))) / D2R;
    const moonTopK = 2.5e-6 * Math.pow(10, -0.4 * (0.026 * phaseAng + 4e-9 * phaseAng ** 4));
    const moonTop: [number, number, number] = [moonTopK * 1.0, moonTopK * 0.96, moonTopK * 0.9];
    shared.uSunTop.value.set(...SUN_TOP);
    shared.uMoonTop.value.set(...moonTop);

    // clouds and overcast: fog alone does not hide the sun from the overlook (it sits above the layer)
    const ov = smooth(0.35, 0.95, cloud) * (1 - 0.3 * smooth(0.5, 1, fog) * (1 - rain));
    const directPass = Math.max(0.02, (1 - 0.92 * ov) * (1 - 0.4 * rain) * (1 - 0.5 * storm));
    const sunClear: [number, number, number] = [SUN_TOP[0] * sL.trans[0], SUN_TOP[1] * sL.trans[1], SUN_TOP[2] * sL.trans[2]];
    const sunE = sunClear.map((c) => c * directPass) as [number, number, number];
    const moonE: [number, number, number] = mL ? [moonTop[0] * mL.trans[0], moonTop[1] * mL.trans[1], moonTop[2] * mL.trans[2]] : [0, 0, 0];
    const moonEd = moonE.map((c) => c * Math.max(0.05, 1 - 0.9 * ov)) as [number, number, number];
    shared.uSunE.value.set(...sunE);
    shared.uMoonE.value.set(...moonEd);

    const nl = nightLevels(sun.alt, local.hour, cloud, fog);
    const skyUpClear = [0, 1, 2].map((i) => SUN_TOP[i] * sL.up[i] + (mL ? moonTop[i] * mL.up[i] : 0)) as [number, number, number];
    const skyVertClear = [0, 1, 2].map((i) => SUN_TOP[i] * sL.vert[i] + (mL ? moonTop[i] * mL.vert[i] : 0)) as [number, number, number];
    const horClear = [0, 1, 2].map((i) => SUN_TOP[i] * sL.horizon[i] + (mL ? moonTop[i] * mL.horizon[i] : 0)) as [number, number, number];
    // the cloud deck's own radiance: the sun's and sky's light through it, grey
    const Eh = lum(sunClear) * Math.max(sd[1], 0) + Math.PI * lum(skyUpClear);
    const deck = (Eh / Math.PI) * (0.42 - 0.18 * rain - 0.16 * storm) + 1.2 * lum(nl.glow);
    const ovTint = [0.95 - 0.04 * rain, 0.98, 1.04 + 0.04 * rain];
    shared.uOvercast.value = ov;
    shared.uOvercastRad.value.set(deck * ovTint[0], deck * ovTint[1], deck * ovTint[2]);
    const glowAmb = nl.glow.map((g) => g * 0.6) as [number, number, number];
    const skyUp = [0, 1, 2].map((i) => skyUpClear[i] * (1 - ov) + deck * ovTint[i] * ov + glowAmb[i] + nl.airglow[i]) as [number, number, number];
    const vertSky = [0, 1, 2].map((i) => skyVertClear[i] * (1 - ov) + deck * 0.8 * ovTint[i] * ov + glowAmb[i] * 0.8 + nl.airglow[i]) as [number, number, number];
    // see atmosphere.glsl ggAmbient: a vertical face gets 0.5 ground + 0.5 (0.8 hor + 0.2 up)
    const skyHor = [0, 1, 2].map((i) => Math.max(0, (2 * vertSky[i] - 0.2 * skyUp[i]) / 0.8)) as [number, number, number];
    shared.uSkyUp.value.set(...skyUp);
    shared.uSkyHor.value.set(...skyHor);
    const rho = 0.07;
    shared.uGround.value.set(...([0, 1, 2].map((i) => rho * ((sunE[i] * Math.max(sd[1], 0) + moonEd[i] * Math.max(md[1], 0)) / Math.PI + skyUp[i])) as [number, number, number]));
    shared.uGlow.value.set(...nl.glow);
    shared.uAirglow.value.set(...nl.airglow);
    shared.uNight.value = smooth(0, -10, sun.alt);
    shared.uWet.value = rain;

    life.setConditions({ sunAlt: sun.alt, rain, snow, storm, fog, overcast: ov, windMph: wx.windMph, windDeg: wx.windDeg, hour: local.hour, ms, weekend: local.weekend });

    // night lights
    shared.uLampE.value.set(...nl.lampE);
    bridgeU.uFloodE.value.set(...nl.floodE);
    bridgeU.uNightLights.value = nl.lamps;
    bridgeU.uTraffic.value = (local.weekend ? 0.42 : 0.55) * (local.hour < 5 ? 0.25 : local.hour < 6.5 ? 0.5 : 1) + 0.05 * (1 - Math.abs(local.hour - 17.5) / 12);
    cityMat.uniforms.uLit.value = nl.lit;
    if (nl.lit > 0.05) mirror.layers.enable(4);
    else mirror.layers.disable(4);
    cityMat.uniforms.uWinE.value.set(...nl.winE);
    cityMat.uniforms.uStreetE.value.set(...nl.streetE);
    terrainMat.uniforms.uCityGlowE.value.set(nl.streetE[0] * 0.5, nl.streetE[1] * 0.5, nl.streetE[2] * 0.5);
    terrainMat.uniforms.uGold.value = grassGold(ms);
    scrub.uniforms.uGold.value = terrainMat.uniforms.uGold.value;
    sprites.uniforms.uKinds.value.set(...nl.kinds);

    // Karl: a low bank under the deck when light, a deep layer over everything when heavy
    const fogOn = fog > 0.08 ? smooth(0.08, 0.25, fog) : 0;
    // deep (a fog report): Karl as the classic view has it, a marine layer pouring in through the Gate with
    // its top between the deck and the overlook: the roadway drowned, the towers standing out of it, the
    // overlook above it in clean air. Only a true pea-souper (< ~300 m) rises over the overlook, the tower
    // tops breaking out of it; the report's visibility sets the density (Koschmieder, beta = 3.912 / vis)
    const visFog = visFog0;
    const souper = souper0;
    // (the bank's mean top at ~84 m, as ref/17 has it: the deck rides just over its billows, they lick the
    // truss here and there, the tower legs dissolve into it; a top at 106 m drowned the roadway into a
    // white ramp toward the south tower and left the bank a flat sheet)
    const topDeep = 84 + (eyeH + 55 + 250 * smooth(600, 200, visFog) - 84) * souper;
    const top = 40 + 45 * smooth(0.15, 0.75, fog) + (topDeep - 85) * deepFog;
    // (seen from above, a stratus top is a white sea: a cloud's extinction, not the thin ground fog's)
    const densDeep = Math.min(0.03, Math.max(0.0015, 3.912 / visFog)) * souper + Math.max(0.012, 3.912 / visFog) * (1 - souper);
    const dens = (0.012 + 0.02 * fog) * (1 - deepFog) + densDeep * deepFog;
    // (w closes the bank's holes; a deep bank seen from above keeps a few thin places, dark water through them)
    karl.value.set(fogOn * dens, top, 10 + 30 * deepFog * souper + 8 * deepFog * (1 - souper), smooth(0.2, 0.9, fog) * (1 - 0.5 * deepFog * (1 - souper)));
    shared.uFog.value.set(0, top, karl.value.z, karl.value.w);
    if (ggx.includes("matfog")) shared.uFog.value.copy(karl.value);
    // the wet day's ceiling: ragged stratus low enough in rain to take the tower tops and Sutro Tower (ref/24);
    // its base glows a little brighter than the deck's mean (the light comes through it from above)
    const ceilOn = Math.max(smooth(0.15, 0.6, rain), storm, smooth(0.2, 0.6, snow));
    ceil.value.set(640 - 330 * rain - 150 * storm - 160 * snow, 0.02, 45, ceilOn);
    shared.uCeil.value.set(ceil.value.x, ceil.value.y, ceil.value.z, 0);
    shared.uCeilRad.value.set(...([0, 1, 2].map((i) => deck * ovTint[i] * 1.3 + nl.glow[i] * 1.2) as [number, number, number]));
    const flow = 2.5 + 0.18 * wx.windMph;
    // (the bank under the overlook keeps its lumps low enough not to swallow it)
    shared.uFogFlow.value.set(flow, 0.55 - 0.4 * smooth(0.8, 1, fog), (14 + 10 * fog) * (1 - 0.1 * deepFog * (1 - souper)), dayHash(ms) * 10);
    const fogTopLight = [0, 1, 2].map((i) => 0.8 * (sunE[i] * Math.max(sd[1], 0.06)) / Math.PI * 1.15) as [number, number, number];
    shared.uFogLit.value.set(...fogTopLight);
    // (the bank takes its skylight from the whole dome, many times scattered: at twilight the zenith's
    // deep blue alone turned it violet. A low sun keeps less of the zenith's colour)
    // (and the march's own trough tint, made for a day's white sun over a blue sky, is half undone)
    const dayK = smooth(0.0, 0.15, sd[1]);
    const ambChroma = 0.25 + 0.75 * dayK;
    const ambWb = [1.12 - 0.12 * dayK, 1, 0.8 + 0.2 * dayK];
    const skyUpL = lum(skyUp);
    shared.uFogAmb.value.set(...([0, 1, 2].map((i) => (0.75 + 0.2 * deepFog) * (skyUpL + (skyUp[i] - skyUpL) * ambChroma) * ambWb[i] + nl.glow[i] * 1.5) as [number, number, number]));
    shared.uFogGlow.value.set(nl.lampE[0] * 0.08, nl.lampE[1] * 0.08, nl.lampE[2] * 0.08);

    // the dome: discs and clouds
    dome.uniforms.uSunDisc.value.set(...sunClear);
    const rM = 0.00454;
    const mt = mL ? mL.trans : [0, 0, 0];
    dome.uniforms.uMoonDisc.value.set(0.12 * 4 * rM * rM * mt[0], 0.12 * 4 * rM * rM * mt[1], 0.12 * 4 * rM * rM * mt[2]);
    const cirrus = (0.15 + 0.45 * dayHash(ms + 3 * 86400e3)) * (1 - ov) * (1 - smooth(0.3, 0.55, fog));
    dome.uniforms.uClouds.value.set(Math.min(1, cloud * 1.05), cirrus, 1300 + 900 * (1 - cloud) - 350 * storm - 150 * rain, Math.min(1, storm + rain * 0.6));
    const wTo = (wx.windDeg + 180) * D2R;
    const ws = Math.max(2, wx.windMph * 0.447 * 1.6);
    dome.uniforms.uCloudWind.value.set(Math.sin(wTo) * ws, -Math.cos(wTo) * ws, dayHash(ms) * 50, 0);
    if (!cloudSeeded) {
      // the clouds start where uTime x the wind put them (the sky the page always opened on)
      dome.uniforms.uCloudDrift.value.set(Math.sin(wTo) * ws * animT, -Math.cos(wTo) * ws * animT);
      cloudSeeded = true;
    }
    dome.uniforms.uCloudLit.value.set(sunClear[0] * 0.3, sunClear[1] * 0.3, sunClear[2] * 0.3);
    dome.uniforms.uCloudAmb.value.set(...([0, 1, 2].map((i) => skyUpClear[i] * 1.1 * (1 - 0.5 * ov) + deck * ov * 0.9 + nl.glow[i] * 1.3) as [number, number, number]));

    // the water
    // (the sea is laid out for the report's wind at once, not re-laid at each of the ~8 easing steps: its
    // octaves turn with the wind, and every re-layout shifted the whole pattern)
    updateWater(water.uniforms, { ms, windMph: tgtWx.windMph, gustMph: tgtWx.gustMph, windDeg: tgtWx.windDeg, rain, storm, sunAlt: sun.alt });

    // the sky tables
    luts.update(renderer, shared.uSunDir.value, shared.uMoonDir.value, eyeH, air);

    // stars and planets: a little brighter than the eye sees (a phone's night mode stacks frames)
    const pts = [...planets(ms), ...stars(ms)].map((p) => ({ ...p, mag: p.mag - 2.2 }));
    starField.set(pts, (v) => dirThree(v));

    // exposure: what a phone meters, partly adapting at night so night still reads as night
    const skyMean = (lum(horClear) * 0.6 + lum(skyUpClear) * 0.4) * (1 - ov) + deck * ov + lum(nl.glow) * 0.5 + lum(nl.airglow);
    const groundMean = 0.09 * (lum(sunE) * Math.max(sd[1], 0) / Math.PI + lum(skyUp));
    const meter = 0.5 * skyMean + 0.5 * groundMean + 3.5e-5 * nl.lamps + lum(moonEd) * 0.02;
    let k = meter > 1e-3 ? 0.21 / meter : 210 * Math.pow(1e-3 / meter, 0.82);
    // (a phone exposes a wet day for the land and water, so the overcast sky goes nearly white: ref/24)
    k *= 1 - 0.12 * ov * (1 - nl.lamps) + 0.12 * Math.max(rain, snow) * (1 - nl.lamps);
    shared.uExposure.value = k;
    if (dbg) console.log(`gg: alt=${sun.alt.toFixed(1)} k=${k.toExponential(2)} meter=${meter.toExponential(2)} sunE=${sunE.map((x) => x.toFixed(3))} skyUp=${skyUp.map((x) => x.toExponential(2))} hor=${horClear.map((x) => x.toExponential(2))} fog=${fog.toFixed(2)} betaM=${betaM.toExponential(2)}`);
    // auto white balance: partial by day, none for the night's sodium
    const illum = [0, 1, 2].map((i) => sunE[i] * Math.max(sd[1], 0.1) + Math.PI * skyUp[i]);
    const li = lum(illum);
    // (a phone on daylight keeps a clear sky blue: a strong pull toward the neutral sun-plus-sky illuminant
    // greyed it; none through the twilight, where it pushed the dusk sky violet)
    const pull = 0.2 * smooth(2, 8, sun.alt);
    // at night a phone balances partly for the warm lamps: the sky goes navy, sodium goes gold
    const nightPull = 0.38 * smooth(-3, -11, sun.alt);
    const LAMP = [1, 0.64, 0.32], lumLamp = lum(LAMP);
    const wb = illum.map((c, i) => Math.pow(li / Math.max(c, 1e-12), pull) * Math.pow(lumLamp / LAMP[i], nightPull)) as [number, number, number];
    const wn = lum(wb);
    post0.wb = [wb[0] / wn, wb[1] / wn, wb[2] / wn];
    post0.rain = Math.min(1, rain * 1.2 + storm * 0.5);
    // the light blur: a wider, softer glow around what is bright, more at night
    post0.bloom = 0.05 + 0.07 * nl.lamps;
    // a phone keeps golden hour warm but not neon: a little less saturation while the sun is low
    post0.saturation = 1.16 - 0.14 * ov - 0.08 * smooth(0.5, 1, fog) - 0.14 * smooth(14, 3, sun.alt) * (1 - smooth(-1, -6, sun.alt));
    post0.contrast = 0.1 - 0.05 * ov;

    // the shadow map with every light update (~0.03 deg of sun): at 0.15 deg a low sun's long shadows jumped
    // 10-15 m once every ~40 s; now ~2-3 m every 8 s, under the lens's blur
    const sv = new THREE.Vector3(...sd);
    if (sv.angleTo(lastSunDir) > 0.02 * D2R || shadowDirty) {
      lastSunDir = sv;
      shadowDirty = true;
    }
    shared.uShadowOn.value = sun.alt > -1 && directPass > 0.15 ? 1 : 0;
    reflDirty = true;
    staticDirty = true;
    // the static layer is re-taken twice a second while clouds drift or rain veils move
    // (cirrus, kilometres up, crawls across the frame: every 1.5 s keeps up with it)
    staticEvery = cloud > 0.02 || ceilOn > 0 || rain > 0.01 ? 12 : 36;
  };

  const renderShadow = () => {
    shadowDirty = false;
    if (shared.uShadowOn.value < 0.5 || bridgeBox.isEmpty()) {
      // the depth texture must exist even unlit, or every sampler2DShadow draw fails
      if (!shadowReady) {
        renderer.setRenderTarget(shadowRT);
        renderer.clear(false, true, false);
        shadowReady = true;
      }
      return;
    }
    shadowReady = true;
    const sd = shared.uSunDir.value;
    const c = bridgeBox.getCenter(new THREE.Vector3());
    shadowCam.position.copy(c).addScaledVector(sd, 3000);
    shadowCam.up.set(0, 1, 0);
    if (Math.abs(sd.y) > 0.99) shadowCam.up.set(0, 0, 1);
    shadowCam.lookAt(c);
    shadowCam.updateMatrixWorld();
    const inv = shadowCam.matrixWorldInverse;
    const b = new THREE.Box3();
    const p = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      p.set(i & 1 ? bridgeBox.max.x : bridgeBox.min.x, i & 2 ? bridgeBox.max.y : bridgeBox.min.y, i & 4 ? bridgeBox.max.z : bridgeBox.min.z).applyMatrix4(inv);
      b.expandByPoint(p);
    }
    shadowCam.left = b.min.x - 2;
    shadowCam.right = b.max.x + 2;
    shadowCam.bottom = b.min.y - 2;
    shadowCam.top = b.max.y + 2;
    shadowCam.near = Math.max(1, -b.max.z - 10);
    shadowCam.far = -b.min.z + 2500;
    shadowCam.updateProjectionMatrix();
    renderer.setRenderTarget(shadowRT);
    renderer.clear(false, true, false);
    renderer.render(shadowScene, shadowCam);
    const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    shared.uShadowMatrix.value.copy(bias).multiply(shadowCam.projectionMatrix).multiply(shadowCam.matrixWorldInverse);
  };

  if (ggx.length > 1 || ggx[0]) {
    const off = (o: THREE.Object3D, k: string) => ggx.includes(`no${k}`) && (o.visible = false);
    for (const o of scene.children) if (o.userData.gg) off(o, o.userData.gg as string);
    off(terrainMesh, "terrain");
    off(water.mesh, "water");
    off(dome.mesh, "sky");
    off(scrub.mesh, "scrub");
  }

  // ---- textures up, one per task, then shaders compiled off the main thread where the browser can
  for (const t of [...tTex.images, ...tTex.masks]) {
    renderer.initTexture(t);
    await nextTask();
    if (dead()) return abort();
  }
  bt("(task) textures");
  try {
    await Promise.all([luts.compile(renderer), post.compile(renderer), fogPass.compile(renderer)]);
  } catch (e) {
    console.error("goldengate shaders:", e);
    return abort();
  }
  if (dead()) return abort();
  aimCamera();
  // dev: ?ggx=tstat logs where the terrain's triangles fall against this framing (in view, mirror, neither)
  if (ggx.includes("tstat")) {
    const pos = tGeo.getAttribute("position"), idx = tGeo.getIndex()!;
    const v = new THREE.Vector3(), pm = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const mm = new THREE.Matrix4().multiplyMatrices(mirror.projectionMatrix, mirror.matrixWorldInverse);
    const st: Record<string, number> = {};
    const inF = (m: THREE.Matrix4, mg: number) => { const p = v.clone().applyMatrix4(m); return p.z < 1 && Math.abs(p.x) < 1 + mg && Math.abs(p.y) < 1 + mg; };
    for (let t = 0; t < idx.count; t += 3) {
      v.set(0, 0, 0);
      for (let k = 0; k < 3; k++) v.add(new THREE.Vector3().fromBufferAttribute(pos, idx.getX(t + k)).multiplyScalar(1 / 3));
      const r = Math.hypot(v.x - eyeThree.x, v.z - eyeThree.z);
      const band = r < 50 ? "<50" : r < 300 ? "<300" : r < 2500 ? "<2.5k" : r < 10000 ? "<10k" : ">10k";
      const k = `${band}:${inF(pm, 0.15) ? "main" : inF(mm, 0.15) ? "mirror" : "out"}`;
      st[k] = (st[k] ?? 0) + 1;
    }
    console.log("gg tstat " + JSON.stringify(st));
  }
  updateLight(simNow());
  bt("first light (sky tables)");
  try {
    await renderer.compileAsync(scene, camera);
  } catch (e) {
    console.error("goldengate shaders:", e);
    return abort();
  }
  if (dead()) return abort();
  // Draw each object once into each target (still 2x2: no fill cost), a task apart. The driver builds
  // a pipeline for each program x target at its first draw and three.js reads a program's uniforms at
  // first use, and both block: one object per task keeps every task short and the first frame cheap.
  {
    const yieldTask = () =>
      new Promise<void>((r) => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => r();
        ch.port2.postMessage(0);
      });
    // (one bridge part per task: each one's first draw uploads its buffers; all at once was a 52 ms task)
    for (const m of shadowScene.children) {
      for (const x of shadowScene.children) x.visible = x === m;
      renderShadow();
      gl.flush();
      await yieldTask();
      if (dead()) return abort();
    }
    for (const x of shadowScene.children) x.visible = true;
    renderShadow();
    bt("warm shadow");
    await yieldTask();
    if (dead()) return abort();
    const objs = scene.children.filter((o) => o.visible);
    // (every layer, so the sprites, the fog composite and the city get their first draw in each target too)
    camera.layers.enableAll();
    const mirMask = mirror.layers.mask;
    mirror.layers.enableAll();
    const passes: [THREE.WebGLRenderTarget, THREE.Camera, boolean][] = [
      [refl, mirror, true],
      [hdr, camera, false],
    ];
    for (const [rt, cam, mir] of passes) {
      shared.uMirror.value = mir ? 1 : 0;
      for (const o of objs) {
        if (mir && o === water.mesh) continue;
        for (const x of objs) x.visible = x === o;
        renderer.setRenderTarget(rt);
        renderer.render(scene, cam);
        gl.flush();
        bt(`warm ${o.type} ${mir ? "refl" : "main"}`);
        await yieldTask();
        if (dead()) return abort();
      }
    }
    for (const x of objs) x.visible = true;
    camera.layers.mask = MAIN_LAYERS;
    mirror.layers.mask = mirMask;
    shared.uMirror.value = 0;
    fogPass.render(renderer, camera);
    gl.flush();
    bt("warm fog");
    await yieldTask();
    if (dead()) return abort();
    post.render(renderer, hdr.texture, post0);
    gl.flush();
    bt("warm post");
    await yieldTask();
    if (dead()) return abort();
  }

  // a resize to a framing the terrain mesh was not cut for: rebuild it in slices and swap it in
  let rebuilding = false, rebuildFor = 0;
  const rebuildTerrain = (aspect: number) => {
    rebuildFor = aspect;
    if (rebuilding) return;
    rebuilding = true;
    void (async () => {
      try {
        while (!destroyed) {
          const a = rebuildFor;
          const band = viewTest(a);
          const g = await buildTerrainGeometry(terrain, { cull: true, inView: band.inView, inViewWithin: 400 });
          if (destroyed) return g.dispose();
          const old = terrainMesh.geometry;
          terrainMesh.geometry = track(g);
          old.dispose();
          terrainBand = band;
          reflDirty = true;
          staticDirty = true;
          if (still || !running) render();
          if (rebuildFor === a) break;
        }
      } finally {
        rebuilding = false;
      }
    })();
  };

  // ---- a frame
  function render(tickT?: number) {
    if (destroyed) return;
    const tStart = performance.now();
    const ms = simNow();
    // what moves runs on the ticks' even grid (when the timer was due), not when it happened to fire: a
    // late wake-up no longer makes the cars and the waves stall, then jump. Never backwards (after a tick
    // over 100 ms late took its own start time, the next one is due earlier than that)
    const nowPerf = Math.max(lastNowPerf, tickT !== undefined && tStart - tickT < 100 ? tickT : tStart);
    lastNowPerf = nowPerf;
    if (!still) animT = ((nowPerf - t0) / 1000 + ((clock.at / 1000) % 3600)) % 7200;
    shared.uTime.value = animT;
    // what the current, the wind and the clouds carry, integrated a frame at a time (a new speed changes how
    // fast they run, never where they are)
    // (the clock wraps every 2 h: everything on it restarts, these too. A stall or a return to the tab
    // moves them a quarter second, not by the whole gap)
    const dA = lastAnimT < 0 || still ? 0 : animT - lastAnimT;
    lastAnimT = animT;
    const wrapped = dA < -3600, stepA = Math.min(Math.max(dA, 0), 0.25);
    advanceWater(water.uniforms, wrapped ? -1 : stepA);
    {
      const cw = dome.uniforms.uCloudWind.value, cd = dome.uniforms.uCloudDrift.value;
      // (seeded at the first light update)
      if (wrapped) cd.set(cw.x * animT, cw.y * animT);
      else if (cloudSeeded) {
        cd.x += cw.x * stepA;
        cd.y += cw.y * stepA;
      }
    }

    // the weather eases over ~1.2 s when the live report arrives
    let wxRefresh = false;
    if (wxDirty && !still) {
      const dt = lastWxMs > 0 ? Math.min(0.12, Math.max(0.008, (nowPerf - lastWxMs) / 1000)) : 1 / FPS;
      lastWxMs = nowPerf;
      const a = 1 - Math.exp(-dt / 0.34);
      const keys = ["cloudCover", "fog", "rain", "snow", "storm", "windMph", "gustMph", "visibilityMi"] as const;
      let rem = 0;
      for (const k of keys) {
        curWx[k] += (tgtWx[k] - curWx[k]) * a;
        rem = Math.max(rem, Math.abs(curWx[k] - tgtWx[k]) * (k === "windMph" || k === "gustMph" || k === "visibilityMi" ? 0.02 : 1));
      }
      const dw = ((tgtWx.windDeg - curWx.windDeg + 540) % 360) - 180;
      curWx.windDeg = (curWx.windDeg + dw * a + 360) % 360;
      if (rem < 0.0025 && Math.abs(dw) < 1) {
        Object.assign(curWx, tgtWx);
        wxDirty = false;
        lastWxMs = 0;
      }
      wxRefresh = ++wxTick % 3 === 0 || !wxDirty;
    }
    if (slowT) slowT.length = 0;
    mark("start");
    if (first || wxRefresh || Math.abs(ms - lastLight) > 8000) {
      lastLight = ms;
      updateLight(ms);
    }
    mark("light");
    gpuT?.begin("shadow");
    if (shadowDirty) renderShadow();
    gpuT?.end();
    mark("shadow");

    // the gaze eases toward the pointer
    if (!still && (ptrActive || Math.abs(gazeX) > 1e-5 || Math.abs(gazeY) > 1e-5 || focusK > 1e-3)) {
      const dt = lastGazeMs > 0 ? Math.min(0.12, Math.max(0.008, (nowPerf - lastGazeMs) / 1000)) : 1 / FPS;
      lastGazeMs = nowPerf;
      const a = 1 - Math.exp(-dt * 2.2);
      gazeX += ((ptrActive ? ptrTx : 0) - gazeX) * a;
      gazeY += ((ptrActive ? ptrTy : 0) - gazeY) * a;
      // the eye refocuses a little slower than it turns (~0.6 s)
      focusK += ((ptrActive ? 1 : 0) - focusK) * (1 - Math.exp(-dt * 1.6));
      if (!ptrActive && focusK < 1e-3) focusK = 0;
      if (!ptrActive && Math.abs(gazeX) < 1e-5 && Math.abs(gazeY) < 1e-5) gazeX = gazeY = 0;
      aimCamera();
    } else {
      lastGazeMs = 0;
    }
    // (with ?speed=0 the light holds its instant, but what moves keeps moving)
    life.update(ms + (clock.speed === 0 && !still ? nowPerf - t0 : 0), still ? -1 : nowPerf, camera);
    starField.uniforms.uTimeS.value = animT;
    starField.uniforms.uExposureS.value = shared.uExposure.value;
    starField.uniforms.uEncS.value = enc ? 1 : 0;

    let karlX = karl.value.x;
    // the reflection, every third frame (the ripples move in the water shader every frame; only the boats,
    // birds and traffic move in the mirror itself)
    if ((reflDirty || frameNo % 3 === 0) && !ggx.includes("norefl")) {
      reflDirty = false;
      water.mesh.visible = false;
      life.precip.visible = false;
      shared.uMirror.value = 1;
      // (no Karl march in the reflection: the main pass's fog over the water hides it where it matters)
      karlX = karl.value.x;
      karl.value.x = 0;
      shared.uEye.value.copy(mirror.position);
      shared.uViewportH.value = refl.height;
      starField.uniforms.uEyeS.value.copy(mirror.position);
      starField.uniforms.uPxSolid.value = Math.pow((2 * Math.tan((camera.fov * D2R) / 2)) / refl.height, 2);
      gpuT?.begin("refl");
      renderer.setRenderTarget(refl);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, false);
      renderer.render(scene, mirror);
      gpuT?.end();
      water.mesh.visible = true;
      life.precip.visible = true;
      shared.uMirror.value = 0;
      karl.value.x = karlX;
    }
    mark("refl");
    // the picture
    shared.uEye.value.copy(camera.position);
    shared.uViewportH.value = MH;
    starField.uniforms.uEyeS.value.copy(camera.position);
    starField.uniforms.uPxSolid.value = Math.pow((2 * Math.tan((camera.fov * D2R) / 2)) / MH, 2);
    if (ggx.includes("nomain")) {
      renderer.setRenderTarget(hdr);
      renderer.clear(true, true, false);
    } else {
    // without fog, one pass draws everything; with it, the depth-writing things first, then Karl and the
    // rain ceiling (one march per half-res texel against that depth), then, in one more draw into the same
    // target, the depth-aware composite and what draws without depth, over the fogged picture
    const fogOn = (karl.value.x > 0 && !ggx.includes("matfog")) || ceil.value.w > 0;
    camera.layers.mask = fogOn ? MAIN_LAYERS : MAIN_LAYERS | (1 << 2);
    let cached = false;
    if (useCache) {
      gpuT?.begin("static");
      if (staticDirty || ++staticAge >= staticEvery || shadowDirty) {
        staticDirty = false;
        staticAge = 0;
        renderer.setRenderTarget(staticRT);
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, true, false);
        drawPart(true, camera);
      }
      gpuT?.end();
      renderer.setRenderTarget(hdr);
      cached = copyStatic();
    }
    gpuT?.begin("main");
    renderer.setRenderTarget(hdr);
    if (cached) drawPart(false, camera);
    else {
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);
    }
    gpuT?.end();
    mark("main");
    if (ggx.includes("info") && frameNo % 24 === 0) canvas.dataset.ggInfo = `tris=${renderer.info.render.triangles} lines=${renderer.info.render.lines} pts=${renderer.info.render.points} calls=${renderer.info.render.calls} ${MW}x${MH} ${scene.children.map((o) => { const g = (o as THREE.Mesh).geometry; const n = g ? (g.index ? g.index.count : g.getAttribute("position")?.count ?? 0) / 3 : 0; return `${(o.userData.gg as string) ?? o.type}:${Math.round(n / 1000)}k`; }).join(" ")}`;
    if (fogOn) {
      gpuT?.begin("fog");
      fogPass.render(renderer, camera);
      camera.layers.mask = OVER_LAYERS;
      renderer.setRenderTarget(hdr);
      renderer.render(scene, camera);
      gpuT?.end();
    }
    camera.layers.mask = MAIN_LAYERS;
    }
    mark("fog");

    post0.time = animT;
    post0.frame = still ? 0 : Math.floor(frameNo / 2) % 64;
    // the lens: wide open and a touch off the bridge, the old footer's dreamy look. Blur radii in CSS px of a
    // 1440 px, 77 degree frame: by day the north tower ~1.8, the south tower ~3.6, the far city ~5, the scrub
    // at the lens's feet up to 13; through dusk it opens up, and at night the whole frame is soft (8 px at
    // least) and every lamp is a coin of light ~20 px across. With the pointer, the focus eases to what it rests on
    if (look !== "pixel") {
      const night = smooth(4, -8, sunAlt);
      const lensK = (MW / 1440) * (77 / Math.max(20, 2 * Math.atan(Math.tan((camera.fov * D2R) / 2) * camera.aspect) / D2R));
      const rInf = 5.5 + 5.5 * night;
      post0.dof = { depth: hdrDepth, a: rInf * LENS_REST * lensK, rest: LENS_REST, floor: (1.8 + 6.2 * night) * lensK, max: (13 + 4 * night) * lensK, on: focusK, uv: [gazeX * 0.5 + 0.5, gazeY * 0.5 + 0.5], far: camera.far, night };
      // where the middle of the frame (at the resting focus) was in the last frame
      if (prevVPOK) {
        histP.set(0, 0, -LENS_REST).applyMatrix4(camera.matrixWorld).applyMatrix4(prevVP);
        post0.shift = [histP.x * 0.5, histP.y * 0.5];
      } else {
        post0.shift = [0, 0];
      }
      prevVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      prevVPOK = true;
    }
    gpuT?.begin("post");
    if (!ggx.includes("nopost")) post.render(renderer, dbg === "refl" ? refl.texture : hdr.texture, post0);
    gpuT?.end();
    mark("post");
    gpuT?.frame(frameNo);
    frameNo++;

    // dev: ?ggdbg=sync waits for the GPU, so the frame time includes the GPU's work
    if (dbg === "sync") gl.finish();
    const spent = performance.now() - tStart;
    if (slowT && spent > 40) console.log(`gg slow: frame ${frameNo} at ${((tStart - t0) / 1000).toFixed(1)}s ${spent.toFixed(0)} ms ${slowT.slice(1).map(([k, v], i) => `${k}=${(v - slowT[i][1]).toFixed(0)}`).join(" ")}`);
    perf.ms = perf.n === 0 ? spent : perf.ms * 0.9 + spent * 0.1;
    perf.n++;
    if (perf.n % 24 === 1) {
      canvas.dataset.ggMs = perf.ms.toFixed(2);
      canvas.dataset.ggFrames = String(perf.n);
    }
    if (first) {
      first = false;
      onFirstFrame();
    }
  }

  // Under automation (headless screenshot tooling) a frame only has to settle for a capture:
  // 8 Hz, then it parks 12 s after the build and renders only on changes. ?fps=<n> overrides
  // both, for real frame-rate measurements. Real visitors are unaffected.
  // (?fps=real: a visitor's timing under automation too, to measure the effective frame rate)
  const fpsParam = new URLSearchParams(location.search).get("fps");
  const automated = typeof navigator !== "undefined" && navigator.webdriver === true && fpsParam !== "real";
  const fpsAsked = Number(fpsParam);
  const frameHz = fpsAsked > 0 ? Math.min(60, fpsAsked) : automated ? 8 : FPS;
  const parkAfterMs = automated && !(fpsAsked > 0) ? 12_000 : Infinity;
  const parked = () => performance.now() - t0 > parkAfterMs;
  // A visitor's rate: 24 a second while something answers them (the pointer's gaze, a gull or a meteor,
  // the weather easing in, the first seconds while the sketch develops), IDLE_FPS once the picture only
  // drifts (ripples, traffic, clouds): at footer size the difference does not show, and the GPU does
  // ~40 % less work a second; CALM_FPS after CALM_MS more of it (a fifth less again: the ripples, the
  // traffic and the clouds are slow at footer size, 12 a second still reads as moving water)
  let activeUntil = 0, calmSince = performance.now();
  const wake = (ms: number) => {
    activeUntil = Math.max(activeUntil, performance.now() + ms);
  };
  const hzNow = (now: number) => {
    if (fpsAsked > 0 || automated) return frameHz;
    const busy = now < activeUntil || ptrActive || wxDirty || Math.abs(gazeX) > 1e-4 || Math.abs(gazeY) > 1e-4 || focusK > 1e-3;
    if (busy) calmSince = now;
    return busy ? FPS : now - calmSince > CALM_MS ? CALM_FPS : IDLE_FPS;
  };

  // GPU back-pressure: a fence after each frame; while the GPU has not finished the last frame (it is
  // shared with other tabs and apps), skip the tick instead of queueing more work, so the main thread
  // never ends up blocked inside a GL call waiting for a backed-up GPU
  let fence: WebGLSync | null = null;
  let skipped = 0;
  // A GPU that cannot keep up (the last frame still running at the next tick, three times within 2 s: a
  // slower GPU than an M-series, or one shared with a game) gets a smaller main pass, 0.85x a step down to
  // 0.6x, upsampled by post: the visitor's machine stays cool instead of pinned
  let resScale = 1, busyN = 0, busySince = 0;
  let lastCss: { w: number; h: number } | null = null;
  const noteBusy = () => {
    const now = performance.now();
    if (now - busySince > 2000) {
      busySince = now;
      busyN = 0;
    }
    if (++busyN >= 3 && resScale > 0.62 && lastCss && look !== "pixel") {
      resScale = Math.max(0.6, resScale * 0.85);
      busyN = 0;
      api.resize(lastCss.w, lastCss.h);
    }
  };
  const gpuBusy = () => {
    if (!fence) return false;
    if (skipped < 24 && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) {
      skipped++;
      noteBusy();
      return true;
    }
    gl.deleteSync(fence);
    fence = null;
    skipped = 0;
    return false;
  };
  const renderFenced = (tickT?: number) => {
    render(tickT);
    if (!fence && !destroyed) fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  };

  // 24 Hz on a timer, not requestAnimationFrame: no wake-ups on every vsync
  const loop = () => {
    timer = 0;
    if (!running || still || destroyed) return;
    const now = performance.now();
    if (parked()) {
      if (pendingCss) fitCanvas();
      render();
      return;
    }
    const due = next;
    next = Math.max(next + 1000 / hzNow(now), now);
    timer = window.setTimeout(loop, next - now);
    if (gpuBusy()) return;
    if (pendingCss) fitCanvas();
    renderFenced(due);
  };
  const halt = () => {
    if (timer) clearTimeout(timer);
    timer = 0;
  };
  const kick = () => {
    if (destroyed) return;
    if (still || parked()) {
      render();
      return;
    }
    if (running && !timer) {
      // (coming back on screen: the sketch develops again over the first seconds)
      wake(4000);
      next = performance.now();
      loop();
    }
  };

  // sizing a canvas clears it to black, so while the loop runs the new size waits for the next
  // tick and is drawn in the same breath; paused or still, it is drawn at once
  let pendingCss: { w: number; h: number } | null = null;
  const fitCanvas = () => {
    if (!pendingCss) return;
    const { w: cssW, h: cssH } = pendingCss;
    pendingCss = null;
    const phone = cssW < 700;
    let cs: number, ms: number;
    if (look === "pixel") {
      const px = cssH < 300 ? 3 : 4;
      cs = ms = 1 / px;
    } else if (phone) {
      // the canvas at the screen's own pixels (up to 3x), so the grain and the type stay fine; the scene, all of
      // it seen through a soft lens, at up to 1.6x
      cs = Math.min(dpr, 3);
      ms = Math.min(cs, 1.6);
    } else {
      // the canvas at the screen's own pixels; the scene at up to 1.25x (the lens softens it far more than that)
      cs = Math.min(dpr, 2);
      ms = Math.min(cs, 1.25);
    }
    post0.grainPx = cs;
    if (ggx.includes("lowres")) ms *= 0.5;
    if (look !== "pixel") ms *= resScale;
    // keep the main pass under ~3.2 Mpx on a desktop, 2.4 on a phone (very wide screens); dense screens
    // take 2x multisampling instead of 4x (see hdr)
    const cap = Math.min(1, Math.sqrt((phone ? 2.4e6 : 3.2e6) / (cssW * ms * cssH * ms)));
    const w = Math.max(16, Math.round(cssW * cs)), h = Math.max(16, Math.round(cssH * cs));
    const mw = Math.max(16, Math.round(cssW * ms * cap)), mh = Math.max(16, Math.round(cssH * ms * cap));
    spec = cameraFor(cssW, cssH);
    aimCamera();
    const aspect = cssW / cssH;
    if (!allNear && (aspect < terrainBand.lo || aspect > terrainBand.hi)) rebuildTerrain(aspect);
    if (w === W && h === H && mw === MW && mh === MH) return;
    W = w;
    H = h;
    MW = mw;
    MH = mh;
    canvas.width = W;
    canvas.height = H;
    renderer.setViewport(0, 0, W, H);
    hdr.setSize(MW, MH);
    staticRT.setSize(MW, MH);
    staticDirty = true;
    fogPass.setSize(MW, MH);
    refl.setSize(Math.max(16, Math.round(MW / 2)), Math.max(16, Math.round(MH / 2)));
    water.uniforms.uReflTexel.value.set(1 / refl.width, 1 / refl.height);
    post.resize(MW, MH);
    starField.uniforms.uSize.value = Math.max(1.6, 1.5 * ms);
    reflDirty = true;
    if (!timer) render();
  };

  const api: Renderer = {
    resize(cssW: number, cssH: number) {
      if (destroyed || cssW < 2 || cssH < 2) return;
      lastCss = pendingCss = { w: cssW, h: cssH };
      if (!timer) fitCanvas();
    },
    setRunning(on: boolean) {
      running = on;
      if (on) return kick();
      halt();
      fitCanvas();
    },
    setStill(s: boolean) {
      if (s === still && (s || timer || !running)) return;
      still = s;
      if (s) {
        halt();
        fitCanvas();
        ptrActive = false;
        focusK = 0;
        if (gazeX !== 0 || gazeY !== 0) {
          gazeX = gazeY = 0;
          aimCamera();
        }
        if (wxDirty) {
          Object.assign(curWx, tgtWx);
          wxDirty = false;
          updateLight(simNow());
        }
      }
      // a still frame, re-taken once a minute, so the light keeps up with the day
      if (s && !stillTimer) stillTimer = window.setInterval(() => running && !destroyed && render(), 60000);
      if (!s && stillTimer) {
        clearInterval(stillTimer);
        stillTimer = 0;
      }
      kick();
    },
    setWeather(weather: PlaceWeather, fromFallback: boolean, instant = false) {
      if (destroyed) return;
      if (staleLive(weather)) return;
      const nx = weatherParamsFrom(weather, fromFallback);
      Object.assign(tgtWx, nx);
      curWx.fromFallback = nx.fromFallback;
      if (instant || still) {
        Object.assign(curWx, nx);
        wxDirty = false;
        updateLight(simNow());
        if (still || !running) render();
      } else {
        wxDirty = true;
        lastWxMs = 0;
        wxTick = 0;
      }
    },
    setPointer(nx: number, ny: number, active: boolean) {
      if (destroyed || still || look === "pixel") {
        ptrActive = false;
        return;
      }
      ptrActive = active;
      wake(1500);
      ptrTx = active ? Math.max(-1, Math.min(1, nx)) : 0;
      ptrTy = active ? Math.max(-1, Math.min(1, ny)) : 0;
    },
    triggerEvent(nx: number, ny: number) {
      if (destroyed || still || !running) return null;
      const now = performance.now();
      if (now - lastEventMs < 2500) return null;
      lastEventMs = now;
      wake(5000);
      if (process.env.NODE_ENV !== "production") canvas.dataset.ggEvent = `${now.toFixed(0)}`;
      // (born at the last frame's clock, not later: the next frame's clock may be due before this click, and
      // a gull or a meteor younger than zero is switched off)
      return life.spawn(Math.max(-1, Math.min(1, nx)), Math.max(-1, Math.min(1, ny)), sunAlt < -2, Number.isFinite(lastNowPerf) ? Math.min(now, lastNowPerf) : now);
    },
    destroy(keepContext = false) {
      if (destroyed) return;
      destroyed = true;
      halt();
      if (stillTimer) clearInterval(stillTimer);
      if (fence) gl.deleteSync(fence);
      fence = null;
      for (const d of disposables) {
        try {
          d.dispose();
        } catch {
          /* already gone */
        }
      }
      shadowDepth.dispose();
      renderer.dispose();
      if (!keepContext) lose();
    },
  };
  return api;
}

const LOGDEPTH_CHUNKS = {
  pv: THREE.ShaderChunk.logdepthbuf_pars_vertex,
  v: THREE.ShaderChunk.logdepthbuf_vertex,
  f: THREE.ShaderChunk.logdepthbuf_fragment,
};
/**
 * The logarithmic depth written from the vertex shader, not per fragment. A fragment that writes
 * gl_FragDepth turns off the GPU's early depth test and hidden-surface removal, so every hidden fragment
 * of the terrain, the city and the bridge was shaded in full: ~3.3 ms of the 1440x576 main pass. Each
 * vertex gets the very depth three writes per fragment (log2(1 + w) / log2(far + 1)), so the fog pass and
 * the lens decode it unchanged; across a triangle it is interpolated linearly, which strays from the true
 * distance by about (ln r)^2 / 8 for a triangle whose far corner is r times as far as its near one: under
 * 0.2 % here (the water's rings are 11.5 % apart, the deck and the trusses come in 15 m bands, the
 * terrain's cells are small against their distance). Orthographic cameras (the shadow map) are untouched.
 * The chunks are shared by every three.js program on the page; only this scene uses three.
 */
function vertexLogDepth(on: boolean) {
  const C = THREE.ShaderChunk;
  C.logdepthbuf_pars_vertex = on ? `${LOGDEPTH_CHUNKS.pv}\n#ifdef USE_LOGARITHMIC_DEPTH_BUFFER\n\tuniform float logDepthBufFC;\n#endif\n` : LOGDEPTH_CHUNKS.pv;
  C.logdepthbuf_vertex = on
    ? `${LOGDEPTH_CHUNKS.v}\n#ifdef USE_LOGARITHMIC_DEPTH_BUFFER\n\tif ( vIsPerspective > 0.5 ) gl_Position.z = ( log2( max( 1e-6, vFragDepth ) ) * logDepthBufFC - 1.0 ) * gl_Position.w;\n#endif\n`
    : LOGDEPTH_CHUNKS.v;
  C.logdepthbuf_fragment = on ? "" : LOGDEPTH_CHUNKS.f;
}

/** dev: per-pass GPU timing (?ggdbg=gpu). Timer queries are unreliable on ANGLE Metal (they report queue
 * time) and gl.finish() returns early in Chrome, so each pass is bracketed by a blocking 1x1 readPixels
 * from the canvas: slow, but it measures what the GPU really spends.
 * Shows an EMA per pass in canvas.dataset.ggGpu and logs any frame whose GPU work runs past 30 ms. */
function createGpuTimer(gl: WebGL2RenderingContext, canvas: HTMLCanvasElement) {
  const ema: Record<string, number> = {};
  let cur = "";
  let t = 0;
  let frameMs: Record<string, number> = {};
  const t0 = performance.now();
  const px = new Uint8Array(4);
  // (a read of the canvas does not wait when the canvas was not drawn since its last read, so every pass
  // used to land in "post": clear and read a 1x1 target of our own, which waits for all queued work)
  const probe = gl.createFramebuffer();
  const rb = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 1, 1);
  gl.bindFramebuffer(gl.FRAMEBUFFER, probe);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const sync = () => {
    const fb = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const rfb = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const sc = gl.isEnabled(gl.SCISSOR_TEST);
    const cc = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
    const cm = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
    gl.bindFramebuffer(gl.FRAMEBUFFER, probe);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.clearColor(Math.random(), 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.clearColor(cc[0], cc[1], cc[2], cc[3]);
    gl.colorMask(cm[0], cm[1], cm[2], cm[3]);
    if (sc) gl.enable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fb);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rfb);
  };
  return {
    begin(pass: string) {
      sync();
      cur = pass;
      t = performance.now();
    },
    end() {
      if (!cur) return;
      sync();
      const ms = performance.now() - t;
      ema[cur] = ema[cur] === undefined ? ms : ema[cur] * 0.9 + ms * 0.1;
      frameMs[cur] = ms;
      cur = "";
    },
    frame(n: number) {
      const total = Object.values(frameMs).reduce((a, b) => a + b, 0);
      if (total > 30) console.log(`gg gpu: slow frame ${n} at ${((performance.now() - t0) / 1000).toFixed(1)}s ${JSON.stringify(Object.fromEntries(Object.entries(frameMs).map(([a, b]) => [a, +b.toFixed(1)])))}`);
      frameMs = {};
      if (n % 24 === 0) canvas.dataset.ggGpu = Object.entries(ema).map(([a, b]) => `${a}=${b.toFixed(2)}`).join(" ");
    },
  };
}
