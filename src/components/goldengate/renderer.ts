// The WebGL2 side of <GoldenGate>, loaded only when the footer comes near the
// viewport. Five passes a frame: the sky table (every few seconds), the sharp
// scene (small), the lens blur, the bokeh discs, and the composite to the
// canvas. 24 frames a second (film's rate, which suits the grain), on a
// timer, and only while visible. Uniforms that only change with the light are set
// when the light is recomputed, so a frame is a handful of GL calls plus the
// few things that move (life.ts).
//
// Setting up is spread out so it never blocks a scroll: the shaders compile
// in parallel where the browser can (KHR_parallel_shader_compile), and the
// panorama of the land is built in slices of a few milliseconds.

import { planets, stars, type Vec3 } from "./astro";
import { birds, contrails, FOCUS, meteors, movingLights, sailboats, SHIP, spawnGull, spawnMeteor, type Ship } from "./life";
import { conditions, readClock, smooth, weatherParamsFrom, type Clock, type Conditions, type WeatherParams } from "./light";
import { DUSK_PALETTE } from "./palette";
import { BIRD_FRAG, BLUR_FRAG, BOKEH_FRAG, BOKEH_VERT, COMPOSITE_FRAG, PAL_MAX, SCENE_FRAG, SKY_FRAG, VERT_FULL } from "./shaders";
import { ATMOS, TWI_RGB, twilightZenith } from "./sky";
import {
  AXIS, CAM_N, CAM_S, CAM_Z, CENTER, KIND, PANO, VIEW_AZ, bridgeLights, cars, drop, frame, panoramaSteps, traffic,
  type Frame, type Light, type Panorama,
} from "./world";
import type { PlaceWeather } from "@/lib/weather";

export type Look = "paint" | "pixel";
export { readClock };

const SKY_W = 128, SKY_H = 64;
const FPS = 24;
const UNIT = { sky: 0, pa0: 1, pa1: 2, pb0: 3, pb1: 4, scene: 5, blur: 6, pa2: 7 } as const;
const BIRDS_MAX = 14;
const DYN_MAX = 64;

type Prog = { p: WebGLProgram; u: (name: string) => WebGLUniformLocation | null };

const hexRGB = (hex: string): Vec3 => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const nextTask = () => new Promise<void>((r) => setTimeout(r, 0));
/** a repeatable number in [0, 1) for the San Francisco calendar day of an instant */
const dayHash = (ms: number) => {
  const x = Math.sin(Math.floor((ms - 8 * 3600e3) / 86400e3) * 91.3 + 17.7) * 43758.5453;
  return x - Math.floor(x);
};

// the skyline west of the bridge, seen from mid-tower: [sun azimuth, elevation] (deg).
// The Pacific is open from about 238 to 282; past that the Marin headlands
// (Hawk Hill, 1.8 km due west of the north tower) take the summer sun early.
const BRIDGE_SKYLINE: [number, number][] = [
  [150, 1.0], [205, 1.6], [226, 1.5], [234, 0.5], [238, -0.3], [282, -0.3], [288, 1.6], [298, 3.3], [312, 4.2], [335, 3.0], [360, 2.0],
];
function skylineAt(az: number) {
  const t = BRIDGE_SKYLINE;
  if (az <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) if (az <= t[i][0]) return t[i - 1][1] + ((az - t[i - 1][0]) / (t[i][0] - t[i - 1][0])) * (t[i][1] - t[i - 1][1]);
  return t[t.length - 1][1];
}

export type Renderer = {
  resize: (w: number, h: number) => void;
  setRunning: (on: boolean) => void;
  setStill: (still: boolean) => void;
  /** smoothly damp live SF weather uniforms (~1.2 s) or snap immediately on overrides / reduced motion */
  setWeather: (weather: PlaceWeather, fromFallback: boolean, instant?: boolean) => void;
  /** gentle overlook gaze shift & human eye-focus accommodation from normalized pointer (-1..1) */
  setPointer: (nx: number, ny: number, active: boolean) => void;
  /** quiet coastal event on click/tap: shooting star at dusk/night, wheeling gull by day */
  triggerEvent: (nx: number, ny: number) => "meteor" | "gull" | null;
  /** free everything; keepContext after a context loss, so the browser can still restore it */
  destroy: (keepContext?: boolean) => void;
};

/** Build the renderer, or null without WebGL2 (the CSS picture stays). `dead` aborts the build. */
export async function createRenderer(
  canvas: HTMLCanvasElement,
  look: Look,
  clock: Clock,
  onFirstFrame: () => void,
  dead: () => boolean,
  initialWeather?: { weather: PlaceWeather; fromFallback: boolean },
): Promise<Renderer | null> {
  const ctx = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: "low-power", preserveDrawingBuffer: false });
  if (!ctx) return null;
  const gl: WebGL2RenderingContext = ctx;
  const lose = () => gl.getExtension("WEBGL_lose_context")?.loseContext();
  if (!gl.getExtension("EXT_color_buffer_float")) {
    lose();
    return null;
  }
  gl.getExtension("OES_texture_float_linear");

  // ---- programs: start all six compiling, then wait for them off the main thread
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const pending = [
    [VERT_FULL, SKY_FRAG],
    [VERT_FULL, SCENE_FRAG],
    [VERT_FULL, BLUR_FRAG],
    [BOKEH_VERT, BOKEH_FRAG],
    [VERT_FULL, COMPOSITE_FRAG],
    [VERT_FULL, BIRD_FRAG],
  ].map(([vs, fs]) => {
    const mk = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const p = gl.createProgram()!;
    const v = mk(gl.VERTEX_SHADER, vs), f = mk(gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    gl.linkProgram(p);
    return { p, v, f };
  });
  if (parallel) {
    while (!pending.every(({ p }) => gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR))) {
      await new Promise((r) => setTimeout(r, 16));
      if (dead()) return lose(), null;
    }
  }
  const progs: Prog[] = [];
  for (const { p, v, f } of pending) {
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.error("goldengate shader:", gl.getShaderInfoLog(v) || gl.getShaderInfoLog(f) || gl.getProgramInfoLog(p));
      lose();
      return null;
    }
    gl.deleteShader(v);
    gl.deleteShader(f);
    const loc = new Map<string, WebGLUniformLocation | null>();
    progs.push({
      p,
      u: (name) => {
        if (!loc.has(name)) loc.set(name, gl.getUniformLocation(p, name));
        return loc.get(name)!;
      },
    });
  }
  const [sky, scene, blur, bokeh, comp, bird] = progs;

  // ---- the land: marched in slices of a few milliseconds
  let pano: Panorama | null = null;
  {
    const it = panoramaSteps();
    let t0 = performance.now();
    for (let r = it.next(); ; r = it.next()) {
      if (r.done) {
        pano = r.value;
        break;
      }
      if (performance.now() - t0 > 6) {
        await nextTask();
        if (dead()) return lose(), null;
        t0 = performance.now();
      }
    }
  }

  // ---- textures, each on its own unit for good
  const tex = (unit: number, w: number, h: number, internal: number, format: number, type: number, data: ArrayBufferView | null, wrapS: number = gl.CLAMP_TO_EDGE) => {
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  const skyTex = tex(UNIT.sky, SKY_W, SKY_H, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, null, gl.REPEAT);
  const skyFbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, skyFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, skyTex, 0);

  const panoTex = [
    tex(UNIT.pa0, PANO.w, PANO.h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pano.a0),
    tex(UNIT.pa1, PANO.w, PANO.h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pano.a1),
    tex(UNIT.pb0, PANO.bw, PANO.bh, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pano.b0),
    tex(UNIT.pb1, PANO.bw, PANO.bh, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pano.b1),
    tex(UNIT.pa2, PANO.w, PANO.h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pano.a2),
  ];

  // the sharp picture and the blurred one, re-made on resize
  let sceneTex: WebGLTexture | null = null, blurTex: WebGLTexture | null = null;
  const sceneFbo = gl.createFramebuffer()!, blurFbo = gl.createFramebuffer()!;
  const target = (unit: number, fbo: WebGLFramebuffer, old: WebGLTexture | null, w: number, h: number) => {
    if (old) gl.deleteTexture(old);
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, gl.RGBA16F, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return t;
  };

  // ---- instances: the static lights, the ones that glitter on the water, the
  // cars, the sky's lights, and what moves (aircraft, ships, meteors)
  const buffers: WebGLBuffer[] = [];
  const vaos: WebGLVertexArrayObject[] = [];
  const corner = gl.createBuffer()!;
  buffers.push(corner);
  gl.bindBuffer(gl.ARRAY_BUFFER, corner);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const makeVao = (data: Float32Array, usage: number) => {
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, corner);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, 48, i * 16);
      gl.vertexAttribDivisor(1 + i, 1);
    }
    gl.bindVertexArray(null);
    buffers.push(buf);
    vaos.push(vao);
    return { vao, buf, count: data.length / 12 };
  };
  const pack = (ls: Light[]) => {
    const a = new Float32Array(ls.length * 12);
    ls.forEach((l, i) => a.set([l.pos[0], l.pos[1], l.pos[2], l.kind, l.rgb[0] * l.cd, l.rgb[1] * l.cd, l.rgb[2] * l.cd, l.p1, l.p2, 0, 0, 0], i * 12));
    return a;
  };
  const bl = bridgeLights();
  const statics = makeVao(pack([...pano.lights, ...bl]), gl.STATIC_DRAW);
  // the shoreline & bridge reflections: bridge lights + brightest low-elevation waterfront city lights
  const irr = (l: Light) => l.cd / (l.pos[0] ** 2 + l.pos[1] ** 2);
  const bright = [...pano.lights]
    .filter((l) => l.kind === KIND.city && l.pos[2] < 95)
    .sort((a, b) => irr(b) - irr(a))
    .slice(0, 80);
  // (every other roadway lamp, twice as bright: the same light in half the sprites)
  let lampNo = 0;
  const mirrored = bl.flatMap((l) => (l.kind === KIND.lamp ? (lampNo++ % 2 ? [] : [{ ...l, cd: l.cd * 2 }]) : l.kind !== KIND.steady || l.pos[2] < 30 ? [l] : []));
  const reflectors = makeVao(pack([...mirrored, ...bright]), gl.STATIC_DRAW);
  const carList = cars();
  const carData = new Float32Array(carList.length * 12);
  carList.forEach((c, i) => carData.set([c.s0, c.n, c.speed, KIND.car, 0, 0, 0, 0, c.dir, c.seed, 0, 0], i * 12));
  const carVao = makeVao(carData, gl.STATIC_DRAW);
  const SKY_MAX = 180;
  const skyData = new Float32Array(SKY_MAX * 12);
  const skyVao = makeVao(skyData, gl.DYNAMIC_DRAW);
  let skyCount = 0;
  const dynData = new Float32Array(DYN_MAX * 12);
  const dynVao = makeVao(dynData, gl.DYNAMIC_DRAW);
  let dynCount = 0;
  const emptyVao = gl.createVertexArray()!;
  vaos.push(emptyVao);

  // ---- state
  // Dreamy 35mm film optics: velvety soft across every hour so SF's hills,
  // bay ripples, bridge steel and Marin scrub melt into cohesive photographic
  // tones and silver grain — opening deeper through sunset into lush twilight
  // bokeh discs across both the city and the bridge deck necklace.
  const COC_DAY = 0.44, COC_GOLDEN = 0.52, COC_DUSK = 0.74, COC_NIGHT = 0.78;
  const BOKEH_DAY = 0.42, BOKEH_DUSK = 1.32, BOKEH_NIGHT = 1.38;
  const KMIN_DAY = 0.55, KMIN_DUSK = 0.78, KMIN_NIGHT = 0.78;
  const cocFor = (sunAlt: number) => {
    if (look === "pixel") return 0.35;
    const g = smooth(12, 0.5, sunAlt);
    const d = smooth(0.5, -5.5, sunAlt);
    const n = smooth(-7, -14, sunAlt);
    return COC_DAY + (COC_GOLDEN - COC_DAY) * g + (COC_DUSK - COC_GOLDEN) * d + (COC_NIGHT - COC_DUSK) * n;
  };
  const bokehFor = (sunAlt: number) => {
    if (look === "pixel") return 0.65;
    const d = smooth(4.5, -5.5, sunAlt);
    const n = smooth(-7, -14, sunAlt);
    return BOKEH_DAY + (BOKEH_DUSK - BOKEH_DAY) * d + (BOKEH_NIGHT - BOKEH_DUSK) * n;
  };
  const kMinFor = (sunAlt: number) => {
    if (look === "pixel") return 0.14;
    const d = smooth(10, -5.5, sunAlt);
    const n = smooth(-7, -14, sunAlt);
    return KMIN_DAY + (KMIN_DUSK - KMIN_DAY) * d + (KMIN_NIGHT - KMIN_DUSK) * n;
  };
  // live SF weather state (smoothly damped over ~1.2 s when live weather resolves)
  const initWx: WeatherParams = initialWeather
    ? weatherParamsFrom(initialWeather.weather, initialWeather.fromFallback)
    : { cloudCover: 0.08, fog: 0, rain: 0, snow: 0, storm: 0, windMph: 11, gustMph: 15, windDeg: 285, visibilityMi: 16, fromFallback: true };
  const curWx: WeatherParams = { ...initWx };
  const tgtWx: WeatherParams = { ...initWx };
  let curWindSin = Math.sin((curWx.windDeg * Math.PI) / 180);
  let curWindCos = Math.cos((curWx.windDeg * Math.PI) / 180);
  let tgtWindSin = curWindSin;
  let tgtWindCos = curWindCos;
  let wxDirty = false;
  let lastWxMs = 0;
  let wxLightTick = 0;

  const initAlt = conditions(clock.at, curWx).sun.alt;
  let cocDeg = cocFor(initAlt);
  let bokehDeg = bokehFor(initAlt);
  let kMin = kMinFor(initAlt);
  const SOFT = look === "pixel" ? 0.25 : 1;
  // subtle damped overlook gaze shift & human eye-focus accommodation (zero CPU when idle)
  const MAX_YAW = (0.35 * Math.PI) / 180;
  const MAX_PITCH = (0.16 * Math.PI) / 180;
  const MAX_COC_BREATH = (0.06 * Math.PI) / 180;
  let ptrActive = false, ptrTx = 0, ptrTy = 0, ptrTc = 0;
  let gazeYaw = 0, gazePitch = 0, gazeCoc = 0;
  let eyeTx = 0.5, eyeTy = 0.5, eyeX = 0.5, eyeY = 0.5, eyeStrength = 0;
  let lastGazeMs = 0, lastEventMs = -Infinity;
  let fr: Frame = frame(16, 16, cocDeg);
  let W = 16, H = 16; // the canvas
  let SW = 8, SH = 8; // the sharp picture
  let BW = 8, BH = 8; // the blurred one
  const pal = new Float32Array(PAL_MAX * 3);
  DUSK_PALETTE.slice(0, PAL_MAX).forEach((h, i) => pal.set(hexRGB(h), i * 3));
  const birdBuf = new Float32Array(BIRDS_MAX * 20);
  let birdN = 0;
  const sailBuf = new Float32Array(12);
  let sailN = 0;
  const ctrBuf = [new Float32Array(12), new Float32Array(12), new Float32Array(12)];
  // reusable per-frame scratch buffers (zero heap allocation at 24 Hz)
  const camFw = new Float32Array(3), camRt = new Float32Array(3), camUp = new Float32Array(3);
  const projX = new Float32Array(7), projY = new Float32Array(7), projZ = new Float32Array(7);
  const viewScratch = { az: VIEW_AZ, halfW: 25, top: 10, bottom: -15 };

  let running = false, still = false, timer = 0, next = 0, first = true, destroyed = false, stillTimer = 0;
  const t0 = performance.now();
  let lastSky = -Infinity;
  let lastCtr = -Infinity;
  let cond: Conditions = conditions(clock.at, curWx);
  let frameNo = 0;
  const simNow = () => clock.at + (performance.now() - t0) * clock.speed;
  const vAzRad = (VIEW_AZ * Math.PI) / 180;
  const camRtX = Math.cos(vAzRad), camRtY = -Math.sin(vAzRad);

  const applyEye = () => {
    gl.useProgram(blur.p);
    gl.uniform4f(blur.u("uEye"), eyeX, eyeY, eyeStrength, 0);
    gl.useProgram(bokeh.p);
    gl.uniform4f(bokeh.u("uEye"), eyeX, eyeY, eyeStrength, 0);
  };

  /** distant sheet-lightning pulse inside far East Bay storm clouds (soft double-flicker every ~15.5 s) */
  const stormLightning = (storm: number, animT: number): number => {
    if (storm <= 0.05) return 0;
    if (still || clock.speed === 0) return 0.16 * storm;
    const cycle = 15.5;
    const ph = ((animT % cycle) + cycle) % cycle;
    const f1 = Math.exp(-Math.pow((ph - 1.8) / 0.11, 2));
    const f2 = 0.72 * Math.exp(-Math.pow((ph - 2.08) / 0.16, 2));
    return Math.min(1, (f1 + f2) * 0.88 * storm);
  };

  const applyWindAndWeatherDynamic = (animT: number) => {
    const toRad = ((curWx.windDeg + 180) * Math.PI) / 180;
    const gustWave = still ? 0.25 : 0.5 + 0.5 * Math.sin(animT * 0.42) * Math.cos(animT * 0.19 + 1.1);
    const effMph = curWx.windMph + Math.max(0, curWx.gustMph - curWx.windMph) * 0.36 * gustWave;
    const speedMs = effMph * 0.44704;
    const wxEnu = Math.sin(toRad) * speedMs;
    const wyEnu = Math.cos(toRad) * speedMs;
    const crossMs = wxEnu * camRtX + wyEnu * camRtY;
    const windNorm = Math.min(2.0, effMph / 20);
    const windScreenX = Math.max(-1.4, Math.min(1.4, crossMs / 9.5));
    const lightFlash = stormLightning(curWx.storm, animT);

    gl.useProgram(scene.p);
    gl.uniform2f(scene.u("uWind"), wxEnu, wyEnu);
    gl.uniform4f(scene.u("uWindMeta"), windNorm, windScreenX, lightFlash, 0);
    gl.useProgram(bokeh.p);
    gl.uniform2f(bokeh.u("uWind"), wxEnu, wyEnu);
    gl.useProgram(comp.p);
    gl.uniform4f(comp.u("uWindMeta"), windNorm, windScreenX, lightFlash, 0);
  };

  // ---- uniforms that never change
  const setStatic = () => {
    for (const p of [scene, bokeh]) {
      gl.useProgram(p.p);
      gl.uniform1i(p.u("uPA0"), UNIT.pa0);
      gl.uniform1i(p.u("uPA1"), UNIT.pa1);
      gl.uniform1i(p.u("uPB0"), UNIT.pb0);
      gl.uniform1i(p.u("uPB1"), UNIT.pb1);
      gl.uniform1i(p.u("uPA2"), UNIT.pa2);
      gl.uniform2f(p.u("uPanoB"), PANO.b0, PANO.b1);
      gl.uniform4f(p.u("uPanoV"), PANO.a.v0, PANO.a.v1, PANO.b.v0, PANO.b.v1);
      gl.uniform4f(p.u("uBr"), CENTER[0], CENTER[1], AXIS[0], AXIS[1]);
      gl.uniform2f(p.u("uCamBr"), CAM_S, CAM_N);
      // the summer westerly through the Gate, carrying the fog in
      gl.uniform2f(p.u("uWind"), 6.5, 0.6);
    }
    gl.useProgram(scene.p);
    gl.uniform1i(scene.u("uSky"), UNIT.sky);
    gl.useProgram(blur.p);
    gl.uniform1i(blur.u("uScene"), UNIT.scene);
    gl.useProgram(comp.p);
    gl.uniform1i(comp.u("uImg"), UNIT.blur);
    gl.uniform3fv(comp.u("uPal"), pal);
    gl.uniform1i(comp.u("uPalN"), Math.min(PAL_MAX, DUSK_PALETTE.length));
    gl.uniform1f(comp.u("uPixel"), look === "pixel" ? 1 : 0);
    gl.uniform1f(comp.u("uGrain"), 0.06);
    applyEye();
  };
  setStatic();

  // ---- camera aim & optical CoC helper (reused by resize & damped gaze shift)
  const applyCam = () => {
    const fS = fr.f * (SW / W), fB = fr.f * (BW / W);
    const yaw = fr.yaw + gazeYaw;
    const pitch = fr.pitch + gazePitch;
    const coc = Math.max(0.001, fr.coc + gazeCoc);
    const bkc = Math.max(0.001, (bokehDeg * Math.PI) / 180 + gazeCoc * 0.75);
    gl.useProgram(scene.p);
    gl.uniform4f(scene.u("uCam"), yaw, pitch, fS, CAM_Z);
    gl.useProgram(bokeh.p);
    gl.uniform4f(bokeh.u("uCam"), yaw, pitch, fB, CAM_Z);
    gl.uniform1f(bokeh.u("uCoc"), coc);
    gl.uniform1f(bokeh.u("uBokehCoc"), bkc);
    gl.useProgram(blur.p);
    gl.uniform1f(blur.u("uR"), 0.5 * coc * fB * SOFT);
    gl.uniform1f(blur.u("uKMin"), kMin);
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    camFw[0] = sy * cp; camFw[1] = cy * cp; camFw[2] = sp;
    camRt[0] = cy; camRt[1] = -sy; camRt[2] = 0;
    camUp[0] = -sy * sp; camUp[1] = -cy * sp; camUp[2] = cp;
  };

  // ---- uniforms that follow the size
  const setSize = () => {
    // the Marin scrub shoulder hugs the lower-left corner and drops out of frame
    // across the right so the strait's water stays generous on desktop & phone
    const halfV = Math.atan(H / 2 / fr.f), halfW = Math.atan(W / 2 / fr.f);
    const brushBase = fr.pitch - (W < H ? 0.90 : 0.88) * halfV;
    gl.useProgram(scene.p);
    gl.uniform2f(scene.u("uRes"), SW, SH);
    gl.uniform4f(scene.u("uBrush"), brushBase, fr.yaw, halfW, 0);
    gl.useProgram(bokeh.p);
    gl.uniform2f(bokeh.u("uRes"), BW, BH);
    gl.uniform4f(bokeh.u("uBrush"), brushBase, fr.yaw, halfW, 0);
    gl.uniform1f(bokeh.u("uSoft"), SOFT);
    gl.uniform1f(bokeh.u("uCat"), look === "pixel" ? 0.25 : 0.42);
    gl.useProgram(blur.p);
    gl.uniform2f(blur.u("uRes"), BW, BH);
    gl.uniform2f(blur.u("uSrc"), SW, SH);
    gl.uniform1f(blur.u("uCat"), look === "pixel" ? 0.25 : 0.42);
    gl.useProgram(comp.p);
    gl.uniform2f(comp.u("uOut"), W, H);
    const rc = 0.5 * fr.coc * fr.f * SOFT;
    gl.uniform2f(comp.u("uRing"), (3.5 * rc) / W, (3.5 * rc) / H);
    gl.useProgram(bird.p);
    gl.uniform2f(bird.u("uRes"), BW, BH);
    applyCam();
    const deg = 180 / Math.PI;
    viewScratch.az = VIEW_AZ;
    viewScratch.halfW = halfW * deg;
    viewScratch.top = (halfV + fr.pitch) * deg;
    viewScratch.bottom = (fr.pitch - halfV) * deg;
  };

  // ---- uniforms that follow the light, and the sky table
  function updateLight(ms: number) {
    cond = conditions(ms, curWx);
    const { sun, moon, st, k, dark, weather: wx } = cond;
    const coc = cocFor(sun.alt);
    const bkc = bokehFor(sun.alt);
    const km = kMinFor(sun.alt);
    if (Math.abs(coc - cocDeg) > 0.002 || Math.abs(bkc - bokehDeg) > 0.004 || Math.abs(km - kMin) > 0.002) {
      cocDeg = coc;
      bokehDeg = bkc;
      kMin = km;
      fr = { ...fr, coc: (coc * Math.PI) / 180 };
      setSize();
    }
    const ex = (c: readonly number[], s = 1): [number, number, number] => [c[0] * k * s, c[1] * k * s, c[2] * k * s];
    // the sky table
    gl.bindFramebuffer(gl.FRAMEBUFFER, skyFbo);
    gl.viewport(0, 0, SKY_W, SKY_H);
    gl.useProgram(sky.p);
    gl.uniform2f(sky.u("uSize"), SKY_W, SKY_H);
    gl.uniform1f(sky.u("uCamH"), CAM_Z);
    gl.uniform3fv(sky.u("uSunDir"), sun.dir);
    gl.uniform3fv(sky.u("uMoonDir"), moon.dir);
    gl.uniform3f(sky.u("uSunE"), k, k, k);
    const mk = moon.dir[2] > -0.05 ? cond.mIrr * k : 0;
    gl.uniform3f(sky.u("uMoonE"), mk, mk * 0.98, mk * 0.93);
    gl.uniform3fv(sky.u("uMsSun"), ex(st.msSun));
    gl.uniform3fv(sky.u("uMsMoon"), ex(st.msMoon));
    gl.uniform3fv(sky.u("uGlow"), ex(cond.glow));
    gl.uniform3fv(sky.u("uTwi"), ex(TWI_RGB, twilightZenith(sun.alt)));
    gl.uniform4f(sky.u("uWeather"), wx.cloudCover, wx.rain, wx.snow, wx.storm);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // the sun, the moon, the planets and the bright stars, as lights at infinity
    const objs: { dir: Vec3; e: Vec3; extra: number; moon?: number }[] = [];
    const airmass = (z: number) => 1 / (Math.max(z, -0.02) + 0.50572 * Math.pow(Math.max(Math.asin(Math.max(z, -0.02)) * 57.3 + 6.07995, 0.1), -1.6364));
    const tau = [0, 1, 2].map((c) => ATMOS.rayleigh[c] * ATMOS.rayleighH + ATMOS.mieExt * ATMOS.mieH + ATMOS.ozone[c] * ATMOS.ozoneW);
    const through = (dir: Vec3, e: number, rgb: Vec3): Vec3 => {
      const m = airmass(dir[2]);
      return [e * rgb[0] * Math.exp(-tau[0] * m), e * rgb[1] * Math.exp(-tau[1] * m), e * rgb[2] * Math.exp(-tau[2] * m)];
    };
    if (sun.dir[2] > -0.02) objs.push({ dir: sun.dir, e: st.sunE, extra: 0.00465 });
    // the Moon: its phase (the cosine of the Sun-Moon-Earth angle) shapes its disc
    if (moon.dir[2] > -0.02 && cond.mIrr > 0) objs.push({ dir: moon.dir, e: through(moon.dir, cond.mIrr, [1, 0.97, 0.9]), extra: 0.0045, moon: 2 * moon.illum - 1 });
    for (const p of [...planets(ms), ...stars(ms)]) {
      if (p.dir[2] < 0) continue;
      objs.push({ dir: p.dir, e: through(p.dir, Math.pow(10, -0.4 * (p.mag + 26.74)), p.color), extra: 0 });
    }
    skyCount = Math.min(SKY_MAX, objs.length);
    for (let i = 0; i < skyCount; i++) {
      const o = objs[i];
      // the sun and the moon leave a glitter path on the water (aC.y)
      skyData.set([o.dir[0], o.dir[1], o.dir[2], KIND.sky, o.e[0], o.e[1], o.e[2], 0, o.extra, o.extra > 0 ? 1 : 0, o.moon ?? 0, o.moon !== undefined ? 1 : 0], i * 12);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, skyVao.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, skyData.subarray(0, skyCount * 12));

    const gloom = Math.max(wx.rain * 0.65, wx.storm * 0.85, cond.fog * 0.60);
    const lightsOn = Math.max(smooth(1.5, -7, sun.alt), gloom * 0.22);
    const floods = Math.max(smooth(-0.5, -4, sun.alt), wx.storm * 0.35 + cond.fog * 0.24);
    const lamps = Math.max(smooth(1.5, -2.5, sun.alt), gloom * 0.45);
    const carsOn = Math.max(0.15 + 0.85 * smooth(4, -2, sun.alt), 0.15 + 0.72 * gloom);
    const hps: Vec3 = [1, 0.58, 0.26];
    const sk = skylineAt(sun.az);
    const sunVis = smooth(sk - 0.35, sk + 0.35, sun.alt);
    const fog = cond.fog;
    // amount, mean top (m), how far east of the bridge it reaches (m), and its
    // extinction inside the bank (1/m): volumetric Karl marine fog engages only
    // above 0.44 so rain/storm/snow keep crisp dark bay water & bridge clarity,
    // while genuine coastal fog wraps right around the roadway (~74 m) and legs
    // with the upper International Orange towers rising above its sunlit pillows
    const fOn = smooth(0.44, 0.86, fog);
    const fogU: [number, number, number, number] = [fog, 22 + 74 * fog, -1600 + 8400 * fog, fog > 0.44 ? 0.0072 * fOn * fOn : 0];
    // ground extinction keeps both bridge towers (1.8-3.2 km) richly legible in
    // rain/snow/fog while softening SF (8 km) and East Bay hills into coastal mist
    const baseVis = (45 + 45 * dayHash(ms)) * (1 - 0.42 * smooth(0.1, 0.65, fog)) * 1000;
    const wxVis = Math.max(16500, wx.visibilityMi * 1609.344 * 4.6);
    const vis = wx.fromFallback ? baseVis : Math.min(baseVis, wxVis);
    const mie = Math.max(2e-6, 3.912 / vis - 1.35e-5);
    const extU: Vec3 = [5.8e-6 + mie, 1.35e-5 + mie, 3.31e-5 + mie];
    const haze = 1.4e-5 * fog + 0.9e-5 * wx.rain + 0.9e-5 * wx.snow;
    const extFog: Vec3 = [extU[0] + haze, extU[1] + haze, extU[2] + haze];

    gl.useProgram(scene.p);
    gl.uniform3fv(scene.u("uSunDir"), sun.dir);
    gl.uniform3fv(scene.u("uMoonDir"), moon.dir);
    gl.uniform3fv(scene.u("uSunE"), ex(st.sunE));
    gl.uniform1f(scene.u("uSunVis"), sunVis);
    gl.uniform3fv(scene.u("uMoonE"), ex(st.moonE));
    gl.uniform3fv(scene.u("uAmbUp"), ex(st.ambUp));
    gl.uniform3fv(scene.u("uAmbSide"), ex(st.ambSide));
    gl.uniform4f(scene.u("uNight"), lightsOn, floods, lamps, carsOn);
    gl.uniform4f(scene.u("uWeather"), wx.cloudCover, wx.rain, wx.snow, wx.storm);
    // the floods put 15-30 lux on the towers (their faces read dull red, not
    // neon), ramping up as the night deepens and the phone exposes for it;
    // the roadway lamps ~20 lux on the road
    gl.uniform3fv(scene.u("uFlood"), ex(hps, (0.55e-4 + 1.65e-4 * smooth(-7, -15, sun.alt)) * floods));
    gl.uniform3fv(scene.u("uLampRoad"), ex(hps, 1.6e-4 * lamps));
    gl.uniform3fv(scene.u("uLampFog"), ex(hps, (5e-7 + 6e-7 * fog) * lamps));
    gl.uniform3fv(scene.u("uFloodFog"), ex(hps, (1.4e-6 + 1.4e-6 * fog) * floods));
    // fog & low stratus over the bay lit from below by the city: ~0.04 cd/m2
    gl.uniform3fv(scene.u("uCityFog"), ex([1, 0.72, 0.5], 3e-7 * dark));
    gl.uniform3fv(scene.u("uExt"), extFog);
    gl.uniform1f(scene.u("uGold"), cond.gold);
    gl.uniform1f(scene.u("uCarpet"), 6e-7 * k);
    gl.uniform4fv(scene.u("uFog"), fogU);

    // a bird is seen from the side: the side sky, a little of the sky above
    // through its feathers, and the sun on the side it shows the camera,
    // as much as the sun stands behind the camera (a gull lit gold at
    // golden hour, a silhouette against the light)
    gl.useProgram(bird.p);
    const vAz = (VIEW_AZ * Math.PI) / 180;
    const hs = Math.hypot(sun.dir[0], sun.dir[1]) || 1;
    const facing = Math.max(0, -(Math.sin(vAz) * sun.dir[0] + Math.cos(vAz) * sun.dir[1]) / hs);
    const sunOn = sunVis * (0.08 + 0.5 * facing) * Math.max(0, Math.cos(Math.asin(Math.min(1, Math.max(-1, sun.dir[2])))));
    const eb = [0, 1, 2].map((i) => (st.sunE[i] * sunOn + st.moonE[i] * 0.15 + st.ambSide[i] * 0.5 + st.ambUp[i] * 0.15) / Math.PI);
    gl.uniform3fv(bird.u("uBirdE"), ex(eb));

    gl.useProgram(bokeh.p);
    gl.uniform1f(bokeh.u("uK"), k);
    gl.uniform3fv(bokeh.u("uSunDir"), sun.dir);
    gl.uniform4f(bokeh.u("uNight"), lightsOn, floods, lamps, carsOn);
    gl.uniform1f(bokeh.u("uTraffic"), traffic(cond.local.hour, cond.local.weekend));
    gl.uniform3fv(bokeh.u("uExt"), extU);
    gl.uniform4fv(bokeh.u("uFog"), fogU);
    // golden windows: the low western sun reflecting off SF and East Bay hillside glass
    const westSun = smooth(205, 225, sun.az) * smooth(315, 295, sun.az);
    gl.uniform1f(bokeh.u("uGlint"), smooth(0, 0.8, sun.alt) * smooth(14, 1.5, sun.alt) * westSun * (1 - 0.7 * fog) * (1 - 0.85 * wx.cloudCover));
    gl.uniform3fv(bokeh.u("uSunCol"), st.sunE);
    gl.uniform3fv(bokeh.u("uWB"), cond.wb);
    gl.uniform4f(bokeh.u("uWeather"), wx.cloudCover, wx.rain, wx.snow, wx.storm);

    gl.useProgram(comp.p);
    gl.uniform3fv(comp.u("uWB"), cond.wb);
    gl.uniform1f(comp.u("uLift"), smooth(-7, -15, sun.alt));
    gl.uniform1f(comp.u("uClarity"), 6);
    const goldenWarmth = smooth(11, 1.5, sun.alt) * smooth(-3.5, 0.5, sun.alt) * (1 - 0.65 * wx.rain - 0.55 * wx.storm);
    const blueHourMood = smooth(0.5, -4.5, sun.alt) * smooth(-12.5, -6.5, sun.alt);
    const nightDepth = smooth(-6.5, -13.5, sun.alt);
    const halationBoost = 0.72 + 0.65 * goldenWarmth + 0.58 * blueHourMood + 0.68 * nightDepth;
    gl.uniform4f(comp.u("uGrade"), goldenWarmth, blueHourMood, nightDepth, halationBoost);
    gl.uniform4f(comp.u("uWeather"), wx.cloudCover, wx.rain, wx.snow, wx.storm);
    // exposed linear ambient light illuminating falling rain streaks & bokeh snowflakes
    const nightAir = 0.095 * dark;
    const pLit: Vec3 = [0, 1, 2].map((i) => {
      const base = (st.ambUp[i] * 0.58 + st.sunE[i] * Math.max(0, sun.dir[2]) * 0.12 + st.moonE[i] * 2.2) * k * cond.wb[i];
      const floor = i === 2 ? nightAir * 1.15 : i === 1 ? nightAir * 0.96 : nightAir * 0.88;
      return Math.min(1.15, Math.max(base, floor));
    }) as Vec3;
    gl.uniform3fv(comp.u("uPrecipLit"), pLit);
    // fog & rain droplets scatter forward into lush soft glowing halos round every light
    gl.uniform1f(comp.u("uFogGlow"), 0.34 * smooth(0.18, 0.78, cond.fog) + 0.08 * wx.rain + 0.06 * wx.snow);
    // organic 35mm emulsion grain: delicate by day, richer in twilight and night
    gl.uniform1f(comp.u("uGrain"), 0.036 + 0.020 * dark);
  }

  /** the things that move, every frame (zero heap allocations) */
  function updateLife(ms: number, realMs: number) {
    const t = ms / 1000;
    const { sun, fog, k, st } = cond;

    // birds
    let nb = 0;
    const invW = 1 / W, hw = W * 0.5, hh = H * 0.5, aspectH = H / W;
    const birdList = birds(t, sun.alt, viewScratch, realMs, curWx.rain, curWx.storm);
    for (let bi = 0; bi < birdList.length && nb < BIRDS_MAX; bi++) {
      const b = birdList[bi];
      let behind = false;
      for (let ji = 0; ji < 7; ji++) {
        const p = b.joints[ji];
        const dx = p[0], dy = p[1], dz = p[2] - CAM_Z;
        const z = dx * camFw[0] + dy * camFw[1] + dz * camFw[2];
        if (z < 2) { behind = true; break; }
        const x = dx * camRt[0] + dy * camRt[1] + dz * camRt[2];
        const y = dx * camUp[0] + dy * camUp[1] + dz * camUp[2];
        projX[ji] = (hw + (fr.f * x) / z) * invW;
        projY[ji] = (hh + (fr.f * y) / z) * invW;
        projZ[ji] = z;
      }
      if (behind) continue;
      const shx = projX[0], shy = projY[0], shz = projZ[0];
      const s = (fr.f * invW) / shz;
      let bound = 0;
      for (let ji = 1; ji < 7; ji++) {
        const d2 = Math.hypot(projX[ji] - shx, projY[ji] - shy);
        if (d2 > bound) bound = d2;
      }
      bound += b.wing * s;
      if (shx < -bound || shx > 1 + bound || shy < -bound || shy > aspectH + bound) continue;
      // optical CoC for the bird (tightly capped so arched wing silhouettes stay crisp, never smearing into pills)
      const bl = Math.min(0.00085, 0.42 * fr.coc * (fr.f * invW) * SOFT * Math.min(1.3, Math.max(0.18, Math.abs(1 - FOCUS / shz))));
      const o = nb * 20;
      birdBuf[o] = shx; birdBuf[o + 1] = shy;
      birdBuf[o + 2] = projX[1]; birdBuf[o + 3] = projY[1];
      birdBuf[o + 4] = projX[2]; birdBuf[o + 5] = projY[2];
      birdBuf[o + 6] = projX[3]; birdBuf[o + 7] = projY[3];
      birdBuf[o + 8] = projX[4]; birdBuf[o + 9] = projY[4];
      birdBuf[o + 10] = projX[5]; birdBuf[o + 11] = projY[5];
      birdBuf[o + 12] = projX[6]; birdBuf[o + 13] = projY[6];
      birdBuf[o + 14] = b.body * s; birdBuf[o + 15] = b.wing * s;
      birdBuf[o + 16] = b.albedo; birdBuf[o + 17] = bound;
      birdBuf[o + 18] = bl; birdBuf[o + 19] = 0;
      nb++;
    }
    birdN = nb;
    if (nb) {
      gl.useProgram(bird.p);
      gl.uniform4fv(bird.u("uBird"), birdBuf);
      gl.uniform1i(bird.u("uBirds"), nb);
    }

    // daytime sailboats on the bay
    const sbs = sailboats(t, sun.alt, curWx.rain, curWx.storm, curWx.windMph);
    sailN = sbs.length;
    for (let i = 0; i < sailN; i++) {
      const sb = sbs[i];
      const o = i * 4;
      sailBuf[o] = sb.x;
      sailBuf[o + 1] = sb.y;
      sailBuf[o + 2] = Math.atan2(sb.dy, sb.dx);
      sailBuf[o + 3] = sb.h;
    }
    gl.useProgram(scene.p);
    gl.uniform1i(scene.u("uSails"), sailN);
    if (sailN > 0) gl.uniform4fv(scene.u("uSail"), sailBuf);

    // contrails move slowly; refresh every couple of seconds of sim time
    if (Math.abs(ms - lastCtr) > 2000 || first) {
      lastCtr = ms;
      const cs = contrails(ms, sun.dir, [1, 1, 1], st.ambUp, fog, curWx.cloudCover);
      for (let i = 0; i < cs.length; i++) {
        const ct = cs[i];
        const o = i * 4;
        ctrBuf[0][o] = ct.a[0]; ctrBuf[0][o + 1] = ct.a[1]; ctrBuf[0][o + 2] = ct.a[2]; ctrBuf[0][o + 3] = ct.wa;
        ctrBuf[1][o] = ct.b[0]; ctrBuf[1][o + 1] = ct.b[1]; ctrBuf[1][o + 2] = ct.b[2]; ctrBuf[1][o + 3] = ct.wb;
        ctrBuf[2][o] = ct.rgb[0] * k; ctrBuf[2][o + 1] = ct.rgb[1] * k; ctrBuf[2][o + 2] = ct.rgb[2] * k; ctrBuf[2][o + 3] = ct.tau;
      }
      gl.useProgram(scene.p);
      gl.uniform4fv(scene.u("uCtrA"), ctrBuf[0]);
      gl.uniform4fv(scene.u("uCtrB"), ctrBuf[1]);
      gl.uniform4fv(scene.u("uCtrC"), ctrBuf[2]);
      gl.uniform1i(scene.u("uCtrs"), cs.length);
    }

    // aircraft, the ship, ferries; meteors
    const { lights, ship } = movingLights(t);
    const mets = meteors(ms, sun.alt, fog, viewScratch, realMs);
    dynCount = 0;
    for (let i = 0; i < lights.length && dynCount < DYN_MAX; i++) {
      const l = lights[i];
      const o = dynCount++ * 12;
      dynData[o] = l.pos[0]; dynData[o + 1] = l.pos[1]; dynData[o + 2] = l.pos[2]; dynData[o + 3] = KIND.moving;
      dynData[o + 4] = l.rgb[0]; dynData[o + 5] = l.rgb[1]; dynData[o + 6] = l.rgb[2]; dynData[o + 7] = 0;
      dynData[o + 8] = 0; dynData[o + 9] = 0; dynData[o + 10] = 0; dynData[o + 11] = 0;
    }
    for (let i = 0; i < mets.length && dynCount < DYN_MAX; i++) {
      const m = mets[i];
      const o = dynCount++ * 12;
      dynData[o] = m.tail[0]; dynData[o + 1] = m.tail[1]; dynData[o + 2] = m.tail[2]; dynData[o + 3] = KIND.streak;
      dynData[o + 4] = m.rgb[0]; dynData[o + 5] = m.rgb[1]; dynData[o + 6] = m.rgb[2]; dynData[o + 7] = 0;
      dynData[o + 8] = m.head[0]; dynData[o + 9] = m.head[1]; dynData[o + 10] = m.head[2]; dynData[o + 11] = 0;
    }
    if (dynCount) {
      gl.bindBuffer(gl.ARRAY_BUFFER, dynVao.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, dynData, 0, dynCount * 12);
    }
    setShip(ship);
  }

  let shipWas = false;
  function setShip(s: Ship | null) {
    if (!s && !shipWas) return;
    shipWas = !!s;
    gl.useProgram(scene.p);
    gl.uniform1f(scene.u("uShipOn"), s ? 1 : 0);
    gl.useProgram(bokeh.p);
    if (!s) {
      gl.uniform4f(bokeh.u("uShipBox"), 0, 0, 0, 0);
      return;
    }
    gl.useProgram(scene.p);
    gl.uniform4f(scene.u("uShip"), s.c[0], s.c[1], s.dir[0], s.dir[1]);
    // its outline as the lights behind it see it: bearings, top, nearest distance
    let b0 = Infinity, b1 = -Infinity, e1 = -Infinity, dmin = Infinity;
    const [dx, dy] = s.dir;
    for (const a of [-SHIP.half, SHIP.half]) for (const w of [-SHIP.beam, SHIP.beam]) {
      const x = s.c[0] + dx * a + dy * w, y = s.c[1] + dy * a - dx * w;
      const r = Math.hypot(x, y);
      const b = Math.atan2(x, y);
      b0 = Math.min(b0, b);
      b1 = Math.max(b1, b);
      e1 = Math.max(e1, Math.atan((SHIP.stack - drop(r) - CAM_Z) / r));
      dmin = Math.min(dmin, r);
    }
    gl.useProgram(bokeh.p);
    gl.uniform4f(bokeh.u("uShipBox"), b0, b1, e1, dmin);
  }

  function render() {
    if (destroyed || !sceneTex || !blurTex) return;
    const ms = simNow();
    const nowPerf = performance.now();

    // smoothly damp live weather uniforms over ~1.2 s when live weather resolves
    let wxRefreshLight = false;
    if (wxDirty && !still) {
      const dt = lastWxMs > 0 ? Math.min(0.12, Math.max(0.008, (nowPerf - lastWxMs) / 1000)) : 1 / FPS;
      lastWxMs = nowPerf;
      const a = 1 - Math.exp(-dt / 0.34);
      const step = (cur: number, tgt: number) => cur + (tgt - cur) * a;
      curWx.cloudCover = step(curWx.cloudCover, tgtWx.cloudCover);
      curWx.fog = step(curWx.fog, tgtWx.fog);
      curWx.rain = step(curWx.rain, tgtWx.rain);
      curWx.snow = step(curWx.snow, tgtWx.snow);
      curWx.storm = step(curWx.storm, tgtWx.storm);
      curWx.windMph = step(curWx.windMph, tgtWx.windMph);
      curWx.gustMph = step(curWx.gustMph, tgtWx.gustMph);
      curWx.visibilityMi = step(curWx.visibilityMi, tgtWx.visibilityMi);
      curWindSin = step(curWindSin, tgtWindSin);
      curWindCos = step(curWindCos, tgtWindCos);
      curWx.windDeg = ((Math.atan2(curWindSin, curWindCos) * 180) / Math.PI + 360) % 360;
      const rem = Math.max(
        Math.abs(curWx.cloudCover - tgtWx.cloudCover),
        Math.abs(curWx.fog - tgtWx.fog),
        Math.abs(curWx.rain - tgtWx.rain),
        Math.abs(curWx.snow - tgtWx.snow),
        Math.abs(curWx.storm - tgtWx.storm),
        Math.abs(curWx.windMph - tgtWx.windMph) * 0.02,
        Math.abs(curWx.visibilityMi - tgtWx.visibilityMi) * 0.02,
        Math.hypot(curWindSin - tgtWindSin, curWindCos - tgtWindCos),
      );
      if (rem < 0.0025) {
        Object.assign(curWx, tgtWx);
        curWindSin = tgtWindSin;
        curWindCos = tgtWindCos;
        wxDirty = false;
        lastWxMs = 0;
        wxRefreshLight = true;
      } else if (++wxLightTick % 2 === 0) {
        wxRefreshLight = true;
      }
    } else {
      lastWxMs = 0;
    }

    // the light moves slowly: redo it every 8 s of sky time (every frame when sped up, or while weather damps)
    if (Math.abs(ms - lastSky) > 8000 || first || wxRefreshLight) {
      lastSky = ms;
      updateLight(ms);
    }

    // silky damped overlook gaze shift & human eye-focus accommodation (0 work when pointer is idle at rest)
    const eyeActive = eyeStrength > 1e-4 || Math.abs(eyeX - eyeTx) > 1e-4 || Math.abs(eyeY - eyeTy) > 1e-4;
    if (!still && (ptrActive || eyeActive || Math.abs(gazeYaw) > 1e-6 || Math.abs(gazePitch) > 1e-6 || Math.abs(gazeCoc) > 1e-6)) {
      const dt = lastGazeMs > 0 ? Math.min(0.12, Math.max(0.008, (nowPerf - lastGazeMs) / 1000)) : 1 / FPS;
      lastGazeMs = nowPerf;
      const aGaze = 1 - Math.exp(-dt * 4.5);
      const aPos = 1 - Math.exp(-dt * 9.5);
      const aStr = 1 - Math.exp(-dt * (ptrActive ? 7.8 : 5.2));
      const ty = ptrActive ? ptrTx : 0;
      const tp = ptrActive ? ptrTy : 0;
      const tc = ptrActive ? ptrTc : 0;
      gazeYaw += (ty - gazeYaw) * aGaze;
      gazePitch += (tp - gazePitch) * aGaze;
      gazeCoc += (tc - gazeCoc) * aGaze;
      eyeX += (eyeTx - eyeX) * aPos;
      eyeY += (eyeTy - eyeY) * aPos;
      eyeStrength += ((ptrActive ? 1 : 0) - eyeStrength) * aStr;
      if (!ptrActive && eyeStrength < 1e-4 && Math.abs(gazeYaw) < 1e-6 && Math.abs(gazePitch) < 1e-6 && Math.abs(gazeCoc) < 1e-6) {
        gazeYaw = 0;
        gazePitch = 0;
        gazeCoc = 0;
        eyeStrength = 0;
        lastGazeMs = 0;
      }
      applyCam();
      applyEye();
    } else {
      lastGazeMs = 0;
    }
    updateLife(ms, still ? -1 : nowPerf);
    const animT = ((ms - clock.at) / 1000 + ((clock.at / 1000) % 3600)) % 7200;
    // when ?speed=0 holds the astronomical instant, still drive subtle precipitation & gust animation using real time unless reduced-motion
    const wxAnimT = still ? animT : clock.speed === 0 ? ((nowPerf - t0) / 1000 + ((clock.at / 1000) % 3600)) % 7200 : animT;
    applyWindAndWeatherDynamic(wxAnimT);

    // ---- the sharp picture
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.viewport(0, 0, SW, SH);
    gl.disable(gl.BLEND);
    gl.useProgram(scene.p);
    gl.uniform1f(scene.u("uT"), animT);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0 + UNIT.scene);
    gl.generateMipmap(gl.TEXTURE_2D);

    // ---- through the lens
    gl.bindFramebuffer(gl.FRAMEBUFFER, blurFbo);
    gl.viewport(0, 0, BW, BH);
    gl.useProgram(blur.p);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // ---- the lights, added on top (zero-alloc draw calls)
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(bokeh.p);
    gl.uniform1f(bokeh.u("uT"), animT);
    gl.uniform1f(bokeh.u("uClock"), (ms / 1000) % 3600);
    gl.uniform1f(bokeh.u("uReflect"), 1);
    if (reflectors.count) {
      gl.bindVertexArray(reflectors.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, reflectors.count);
    }
    if (skyCount) {
      gl.bindVertexArray(skyVao.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, skyCount);
    }
    gl.uniform1f(bokeh.u("uReflect"), 0);
    if (statics.count) {
      gl.bindVertexArray(statics.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, statics.count);
    }
    if (carVao.count) {
      gl.bindVertexArray(carVao.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, carVao.count);
    }
    if (skyCount) {
      gl.bindVertexArray(skyVao.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, skyCount);
    }
    if (dynCount) {
      gl.bindVertexArray(dynVao.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, dynCount);
    }
    // ---- the birds, in front of it all (premultiplied over)
    if (birdN) {
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(bird.p);
      gl.bindVertexArray(emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0 + UNIT.blur);
    gl.generateMipmap(gl.TEXTURE_2D);

    // ---- lens and film, to the canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(comp.p);
    gl.uniform1f(comp.u("uT"), wxAnimT);
    // the grain changes twelve times a second: alive, without boiling
    gl.uniform1f(comp.u("uFrame"), still ? 0 : Math.floor(frameNo++ / 2) % 64);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (first) {
      first = false;
      onFirstFrame();
    }
  }

  // a 24 Hz timer, not a requestAnimationFrame poll: polling wakes the page on
  // every vsync (120 a second on a ProMotion screen) to throw five in six away,
  // and each wake-up keeps the browser's frame pipeline and GPU process ticking
  const loop = () => {
    timer = 0;
    if (!running || still || destroyed) return;
    const now = performance.now();
    next = Math.max(next + 1000 / FPS, now);
    timer = window.setTimeout(loop, next - now);
    render();
  };
  const halt = () => {
    if (timer) clearTimeout(timer);
    timer = 0;
  };

  const kick = () => {
    if (destroyed) return;
    if (still) {
      render();
      return;
    }
    if (running && !timer) {
      next = performance.now();
      loop();
    }
  };

  return {
    resize(cssW: number, cssH: number) {
      if (destroyed || cssW < 2 || cssH < 2) return;
      let w: number, h: number;
      if (look === "pixel") {
        const px = cssH < 300 ? 3 : 4;
        w = Math.max(16, Math.round(cssW / px));
        h = Math.max(16, Math.round(cssH / px));
      } else {
        // the film grain wants about a CSS pixel; nothing else needs that many
        const s = Math.min(1, Math.sqrt(1.1e6 / (cssW * cssH)));
        w = Math.max(16, Math.round(cssW * s));
        h = Math.max(16, Math.round(cssH * s));
      }
      if (w === W && h === H && sceneTex) return;
      W = w;
      H = h;
      canvas.width = W;
      canvas.height = H;
      fr = frame(W, H, cocDeg);
      if (look === "pixel") {
        BW = W; BH = H;
        SW = W; SH = H;
      } else {
        // 560k-pixel scene/blur target keeps the 36-tap optical bokeh silky and
        // GPU-light while the full-resolution composite renders crisp 35mm grain
        const sb = Math.min(1, Math.sqrt(5.6e5 / (W * H)));
        BW = Math.max(16, Math.round(W * sb)); BH = Math.max(16, Math.round(H * sb));
        SW = BW; SH = BH;
      }
      sceneTex = target(UNIT.scene, sceneFbo, sceneTex, SW, SH);
      blurTex = target(UNIT.blur, blurFbo, blurTex, BW, BH);
      setSize();
      if (still || !running) render();
    },
    setRunning(on: boolean) {
      running = on;
      if (on) kick();
      else halt();
    },
    setStill(s: boolean) {
      if (s === still && (s || timer || !running)) return;
      still = s;
      if (s) {
        halt();
        ptrActive = false;
        if (gazeYaw !== 0 || gazePitch !== 0 || gazeCoc !== 0 || eyeStrength !== 0) {
          gazeYaw = 0;
          gazePitch = 0;
          gazeCoc = 0;
          eyeStrength = 0;
          if (sceneTex) {
            applyCam();
            applyEye();
          }
        }
        if (wxDirty) {
          Object.assign(curWx, tgtWx);
          curWindSin = tgtWindSin;
          curWindCos = tgtWindCos;
          wxDirty = false;
          if (sceneTex) updateLight(simNow());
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
      const nextWx = weatherParamsFrom(weather, fromFallback);
      Object.assign(tgtWx, nextWx);
      tgtWindSin = Math.sin((nextWx.windDeg * Math.PI) / 180);
      tgtWindCos = Math.cos((nextWx.windDeg * Math.PI) / 180);
      curWx.fromFallback = nextWx.fromFallback;
      if (instant || still) {
        Object.assign(curWx, nextWx);
        curWindSin = tgtWindSin;
        curWindCos = tgtWindCos;
        wxDirty = false;
        if (sceneTex) {
          updateLight(simNow());
          if (still || !running) render();
        }
      } else {
        wxDirty = true;
        lastWxMs = 0;
        wxLightTick = 0;
      }
    },
    setPointer(nx: number, ny: number, active: boolean) {
      if (destroyed || still || look === "pixel") {
        ptrActive = false;
        return;
      }
      ptrActive = active;
      if (active) {
        const cx = Math.max(-1, Math.min(1, nx));
        const cy = Math.max(-1, Math.min(1, ny));
        const u = cx * 0.5 + 0.5;
        const v = cy * 0.5 + 0.5;
        // on fresh enter from rest, snap foveal center before strength ramps up so focus blooms right under cursor
        if (eyeStrength < 0.01) {
          eyeX = u;
          eyeY = v;
        }
        eyeTx = u;
        eyeTy = v;
        ptrTx = cx * MAX_YAW;
        ptrTy = cy * MAX_PITCH;
        // whisper-subtle optical focus breath: eases slightly crisper near center, dreamier toward edges
        const rad = Math.min(1, Math.hypot(cx, cy));
        ptrTc = (rad - 0.5) * 2 * MAX_COC_BREATH;
      } else {
        ptrTx = 0;
        ptrTy = 0;
        ptrTc = 0;
      }
    },
    triggerEvent(nx: number, ny: number): "meteor" | "gull" | null {
      if (destroyed || still || !running) return null;
      const now = performance.now();
      if (now - lastEventMs < 2500) return null;
      lastEventMs = now;
      const cx = Math.max(-1, Math.min(1, nx));
      const cy = Math.max(-1, Math.min(1, ny));
      if (cond.sun.alt < -2) {
        spawnMeteor(now, cx, cy, viewScratch);
        return "meteor";
      }
      spawnGull(now, cx, cy, viewScratch);
      return "gull";
    },
    destroy(keepContext = false) {
      destroyed = true;
      halt();
      if (stillTimer) clearInterval(stillTimer);
      for (const t of [skyTex, sceneTex, blurTex, ...panoTex]) if (t) gl.deleteTexture(t);
      for (const b of buffers) gl.deleteBuffer(b);
      for (const v of vaos) gl.deleteVertexArray(v);
      for (const f of [skyFbo, sceneFbo, blurFbo]) gl.deleteFramebuffer(f);
      for (const p of progs) gl.deleteProgram(p.p);
      if (!keepContext) lose();
    },
  };
}
