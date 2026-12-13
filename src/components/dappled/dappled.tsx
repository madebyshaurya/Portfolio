"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { freshSeed, getPaperHeightField } from "@/components/pencil";
import { fallbackWeather, fetchLiveWeather, readWeatherOverride, type PlaceWeather } from "@/lib/weather";
import { getCanopyAsync, type Canopy } from "./canopy";
import type { Scene, SceneOptions } from "./scene";
import { DappledSketch } from "./sketch";
import { buildDappledSketchAsync, type DappledSketchData } from "./sketch-geometry";
import { css, fallbackScript, lightAt, wallColours, type SkyWeather } from "./sky";

export type DappledProps = {
  /** paper: cream light, slate shadow. garden: the same light through greener leaves */
  tone?: "paper" | "garden";
  className?: string;
  /** laid over the light, e.g. the name */
  children?: ReactNode;
};

type Phase = "idle" | "sketch" | "developing" | "developed";

const DEVELOP_MS = 1350;
const UNMOUNT_DELAY_MS = 1550;
const RESIZE_DEBOUNCE_MS = 140;

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Sunlight through a tree onto a south-west-facing wall, with the sun where it
 * really is over Hamilton, Ontario right now; after dusk, the street lamp
 * across the road. The physics lives in sky.ts (sun, moon, light), canopy.ts (the tree)
 * and scene.ts (WebGL2 pinhole shadows); see the notes at the top of each.
 *
 * Fills its box; the page sets the size and the rounded corners.
 *
 * Preview another moment with URL params:
 *   ?at=2026-06-21T13:20-04:00   light it as at that instant (any Date.parse-able ISO time)
 *   ?speed=600                   run the sky's clock 600x (10 min per second); the wind stays real-time
 *     e.g. /?at=2026-12-12T16:20-05:00&speed=120 to watch a December sunset and the lamp come on.
 *   ?dpevent=bird | car          a bird's shadow (by day) or a car's headlights (at night) a second
 *                                after load and every few seconds after; normally ~2 min and ~90 s apart
 *   ?dpdebug=1..9                1-4 one depth layer's raw occlusion, 5-8 the same blurred, 9 all of it
 *
 * Before any JS: the box opens as warm paper tinted for the current hour by an
 * inline script (with a static CSS fallback inside <noscript>). Once near the
 * viewport, a botanical graphite study of the exact projected canopy draws itself
 * on the paper while WebGL2 prepares in parallel from the same cached canopy;
 * once drawn and ready, the live light develops smoothly into the pencil lines
 * and the sketch unmounts. Under prefers-reduced-motion the drawing animation is
 * skipped and a single still frame is shown directly. Without WebGL2 the finished
 * pencil sketch stays.
 */
const toSkyWeather = (w: PlaceWeather): SkyWeather => ({
  cloudCover: w.cloudCover,
  fog: w.fog,
  rain: w.rain,
  snow: w.snow,
  storm: w.storm,
});

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function Dappled({ tone = "paper", className = "", children }: DappledProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [phase, setPhase] = useState<Phase>("idle");
  const [sketchData, setSketchData] = useState<DappledSketchData | null>(null);
  const [sketchActive, setSketchActive] = useState(false);
  const [sketchInstant, setSketchInstant] = useState(false);
  const [sketchRun, setSketchRun] = useState(0);
  const visitSeedRef = useRef(0);

  const gatesRef = useRef({
    phase: "idle" as Phase,
    firstFrame: false,
    sketchReady: false,
    sketchDone: false,
    developing: false,
    reduced: false,
    unmountTimer: 0,
    sync: () => {},
  });

  const tryDevelop = useCallback(() => {
    const g = gatesRef.current;
    if (g.developing || !g.firstFrame || !g.sketchReady) return;
    g.developing = true;
    window.clearTimeout(g.unmountTimer);
    if (g.reduced) {
      g.phase = "developed";
      setPhase("developed");
      setSketchData(null);
      g.sync();
      return;
    }
    g.phase = "developing";
    setPhase("developing");
    g.sync();
    g.unmountTimer = window.setTimeout(() => {
      g.phase = "developed";
      setPhase("developed");
      setSketchData(null);
      g.sync();
    }, UNMOUNT_DELAY_MS);
  }, []);

  const handleSketchReady = useCallback(() => {
    gatesRef.current.sketchReady = true;
    tryDevelop();
  }, [tryDevelop]);

  const handleSketchDone = useCallback(() => {
    gatesRef.current.sketchDone = true;
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    if (!root || !canvas) return;

    const params = new URLSearchParams(window.location.search);
    const at = Date.parse(params.get("at") ?? "");
    const rawSpeed = params.get("speed");
    const parsedSpeed = rawSpeed === null ? 1 : Number(rawSpeed);
    const speed = Number.isFinite(parsedSpeed) ? parsedSpeed : 1;
    const t0 = Number.isNaN(at) ? Date.now() : at;
    const p0 = performance.now();
    const clock = () => t0 + (performance.now() - p0) * speed;
    const ev = params.get("dpevent");

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const still = reduce.matches;
    if (!visitSeedRef.current) visitSeedRef.current = freshSeed();
    const gates = gatesRef.current;
    gates.phase = "idle";
    gates.firstFrame = false;
    gates.sketchReady = still;
    gates.sketchDone = false;
    gates.developing = false;
    gates.reduced = still;
    window.clearTimeout(gates.unmountTimer);

    // Live Hamilton weather: honour ?wx= / ?wind= immediately on frame 0; otherwise
    // start with calm defaults so first paint and sketch are never delayed, then
    // damp live Open-Meteo weather smoothly into the WebGL scene over ~1.2 s.
    const overrideWx = readWeatherOverride("hamilton");
    const initialWx: PlaceWeather = overrideWx ?? {
      ...fallbackWeather("hamilton", t0),
      kind: "clear",
      label: "clear",
      code: 0,
      cloudCover: 0.1,
      fog: 0,
      rain: 0,
      snow: 0,
      storm: 0,
      windMph: 9,
      windKmh: 14,
      gustMph: 13,
      live: false,
    };
    let activeWx: PlaceWeather = initialWx;
    let pendingLiveWx: PlaceWeather | null = null;

    let scene: Scene | null = null;
    let makeAsync:
      | ((c: HTMLCanvasElement, o: SceneOptions, isDead?: () => boolean) => Promise<Scene | null>)
      | null = null;
    let sharedCanopy: Canopy | null = null;
    let disposed = false;
    let inView = false;
    let covered = false;
    let started = false;
    let replaying = false;
    let resizeTimer = 0;
    let lastSketchW = 0;
    let lastSketchH = 0;
    let sketchAtMs = clock();

    // tint the warm paper immediately from the exact sky model; under reduced motion,
    // keep the still WebGL frame moving slowly with the sun
    const repaintEvery = speed === 1 ? 60_000 : 1_000;
    let lastPaint = 0;
    const paintFallback = () => {
      lastPaint = performance.now();
      const sw = toSkyWeather(activeWx);
      const light = lightAt(clock(), tone, sw);
      const { lit, shade } = wallColours(light, tone, sw);
      root.style.setProperty("--dp-lit", css(lit));
      root.style.setProperty("--dp-shade", css(shade));
      root.dataset.light = light.phase;
      root.dataset.weather = activeWx.kind;
      if (still && inView && !document.hidden) scene?.redraw();
    };
    paintFallback();

    if (!overrideWx) {
      void fetchLiveWeather().then((bundle) => {
        if (disposed || !bundle?.hamilton) return;
        activeWx = bundle.hamilton;
        root.dataset.weather = activeWx.kind;
        if (scene) {
          scene.setWeather(activeWx, still);
        } else {
          pendingLiveWx = activeWx;
        }
        if (!covered || still) paintFallback();
      });
    }

    let fallbackTimer = 0;
    const syncFallback = () => {
      const want = (!covered || still) && inView && !document.hidden;
      if (want && !fallbackTimer) {
        if (performance.now() - lastPaint >= repaintEvery) paintFallback();
        fallbackTimer = window.setInterval(paintFallback, repaintEvery);
      } else if (!want && fallbackTimer) {
        window.clearInterval(fallbackTimer);
        fallbackTimer = 0;
      }
    };

    const sync = () => {
      // keep the 24 fps loop paused while the canvas is still hidden behind the sketch
      const runScene = inView && !document.hidden && (gates.developing || still);
      scene?.setRunning(runScene);
      syncFallback();
    };
    gates.sync = sync;

    const size = () => {
      const r = root.getBoundingClientRect();
      scene?.resize(r.width, r.height);
    };

    let sketchBuildId = 0;

    const buildSketchForBox = async (instant: boolean) => {
      if (disposed || !sharedCanopy) return;
      const r = root.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      const rw = Math.round(r.width);
      const rh = Math.round(r.height);
      lastSketchW = rw;
      lastSketchH = rh;
      const myBuild = ++sketchBuildId;
      const built = await buildDappledSketchAsync(
        {
          canopy: sharedCanopy,
          tone,
          atMs: sketchAtMs,
          width: rw,
          height: rh,
          seed: visitSeedRef.current,
        },
        () => disposed || myBuild !== sketchBuildId,
      );
      if (!built || disposed || myBuild !== sketchBuildId) return;
      if (instant) setSketchInstant(true);
      setSketchData(built);
      setPhase((p) => {
        const next = p === "idle" ? "sketch" : p;
        gates.phase = next;
        return next;
      });
    };

    const startWebGL = async () => {
      if (disposed || !makeAsync || !sharedCanopy) return;
      scene?.dispose();
      scene = null;
      const made = await makeAsync(
        canvas,
        {
          tone,
          clock,
          still,
          canopy: sharedCanopy,
          weather: initialWx,
          debug: Number(params.get("dpdebug")) || 0,
          event: ev === "bird" || ev === "car" ? ev : undefined,
          onReady: () => {
            if (disposed) return;
            gates.firstFrame = true;
            covered = true;
            syncFallback();
            tryDevelop();
          },
        },
        () => disposed,
      );
      if (disposed) {
        made?.dispose();
        return;
      }
      if (!made) {
        // without WebGL2: under reduced motion show the static pencil study; otherwise the drawn sketch stays
        if (still) {
          sketchAtMs = clock();
          await buildSketchForBox(true);
          if (!disposed) {
            gates.phase = "sketch";
            setPhase("sketch");
          }
        }
        return;
      }
      scene = made;
      size();
      if (pendingLiveWx) {
        const live = pendingLiveWx;
        pendingLiveWx = null;
        scene.setWeather(live, still);
      }
      sync();
    };

    const onRestored = () => {
      void startWebGL();
    };
    const onLost = () => {
      window.clearTimeout(gates.unmountTimer);
      covered = false;
      gates.firstFrame = false;
      gates.developing = false;
      gates.sketchReady = true;
      sketchAtMs = clock();
      if (!still) {
        void buildSketchForBox(true);
        gates.phase = "sketch";
        setPhase("sketch");
      }
      syncFallback();
    };
    canvas.addEventListener("webglcontextrestored", onRestored);
    canvas.addEventListener("webglcontextlost", onLost);

    const boot = async () => {
      if (started || disposed) return;
      started = true;
      sketchAtMs = clock();

      // kick off chunked canopy growth and dynamic WebGL import in parallel
      const canopyP = getCanopyAsync(tone);
      const sceneModP = import("./scene").catch(() => null);

      if (!still) {
        // warm cotton-paper heightfield in its own slice so it never stacks onto geometry build
        await yieldTask();
        if (disposed) return;
        getPaperHeightField();
      }

      const canopy = await canopyP;
      if (disposed) return;
      sharedCanopy = canopy;

      // launch the botanical sketch first (built in short slices), then WebGL right behind it
      if (!still) {
        await yieldTask();
        if (disposed) return;
        await buildSketchForBox(false);
        if (disposed) return;
      }

      const mod = await sceneModP;
      if (disposed || !mod) {
        if (still) {
          await buildSketchForBox(true);
          if (!disposed) setPhase("sketch");
        }
        return;
      }
      makeAsync = mod.createSceneAsync;
      // a context this canvas released earlier (hot reload): ask for it back first
      const ext = released.get(canvas);
      if (ext && canvas.getContext("webgl2")?.isContextLost()) {
        released.delete(canvas);
        ext.restoreContext();
        return;
      }
      await yieldTask();
      if (disposed) return;
      await startWebGL();
    };

    const near = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting) return;
        near.disconnect();
        void boot();
      },
      { rootMargin: "300px 0px" },
    );
    near.observe(root);

    // running only once a real part of it shows: a sliver at the top of the
    // window while the story is read isn't worth a WebGL or sketch loop
    const seen = new IntersectionObserver(
      ([e]) => {
        inView = !!e?.isIntersecting && e.intersectionRatio >= SEEN_RATIO;
        setSketchActive(inView);
        sync();
      },
      { threshold: [0, SEEN_RATIO] },
    );
    seen.observe(root);

    // tactile pointer breeze + human eye-focus optical clarity on hover + quiet double-click
    // sketch replay; disabled under prefers-reduced-motion; caches box rect so pointermove
    // never forces layout and pointerleave returns to 0 idle work
    let boxRect: DOMRect | null = null;
    let lastPx = 0;
    let lastPy = 0;
    let lastPt = 0;
    let lastEx = 0.5;
    let lastEy = 0.5;
    const refreshBoxRect = () => {
      boxRect = root.getBoundingClientRect();
    };
    const updateEyeFocus = (e: PointerEvent, active: boolean) => {
      if (still || e.pointerType === "touch" || !scene || !inView || !gates.developing) return;
      if ((e.target as HTMLElement | null)?.closest("button,a,[role='note']")) {
        scene.focus(lastEx, lastEy, false);
        return;
      }
      if (!boxRect || boxRect.width < 2 || boxRect.height < 2) refreshBoxRect();
      const rect = boxRect!;
      if (rect.width < 2 || rect.height < 2) return;
      lastEx = clamp01((e.clientX - rect.left) / rect.width);
      // WebGL v_uv.y = 0 at bottom, 1 at top
      lastEy = clamp01(1 - (e.clientY - rect.top) / rect.height);
      scene.focus(lastEx, lastEy, active);
    };
    const onPointerEnter = (e: PointerEvent) => {
      refreshBoxRect();
      lastPx = e.clientX;
      lastPy = e.clientY;
      lastPt = performance.now();
      updateEyeFocus(e, true);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (still || !scene || !inView || !gates.developing) return;
      updateEyeFocus(e, true);
      if (!boxRect || boxRect.width < 2 || boxRect.height < 2) refreshBoxRect();
      const rect = boxRect!;
      if (rect.width < 2 || rect.height < 2) return;
      const now = performance.now();
      const dt = now - lastPt;
      if (dt < 24) return;
      const dx = e.clientX - lastPx;
      const dy = e.clientY - lastPy;
      lastPx = e.clientX;
      lastPy = e.clientY;
      lastPt = now;
      if (dt > 240) return;
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      const sec = Math.max(0.024, dt / 1000);
      const vx = ((dx / rect.width) / sec) * 0.65;
      const vy = ((dy / rect.height) / sec) * 0.65;
      if (Math.hypot(vx, vy) > 0.03) scene.gust(nx, ny, vx, vy);
    };
    const onPointerLeave = () => {
      scene?.focus(lastEx, lastEy, false);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (still || !scene || !inView || !gates.developing) return;
      if ((e.target as HTMLElement | null)?.closest("button,a,[role='note']")) return;
      refreshBoxRect();
      const rect = boxRect!;
      if (rect.width < 2 || rect.height < 2) return;
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      lastPx = e.clientX;
      lastPy = e.clientY;
      lastPt = performance.now();
      scene.gust(nx, ny, 0, 0, 0.72);
    };
    const onDblClick = (e: MouseEvent) => {
      if (still || disposed || !inView || !sharedCanopy || replaying) return;
      if (gates.phase !== "developed") return;
      if ((e.target as HTMLElement | null)?.closest("button,a,[role='note']")) return;
      const r = root.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      replaying = true;
      const rw = Math.round(r.width);
      const rh = Math.round(r.height);
      lastSketchW = rw;
      lastSketchH = rh;
      sketchAtMs = clock();
      visitSeedRef.current = freshSeed();
      const myBuild = ++sketchBuildId;
      void buildDappledSketchAsync(
        {
          canopy: sharedCanopy,
          tone,
          atMs: sketchAtMs,
          width: rw,
          height: rh,
          seed: visitSeedRef.current,
        },
        () => disposed || myBuild !== sketchBuildId,
      ).then((built) => {
        replaying = false;
        if (!built || disposed || myBuild !== sketchBuildId) return;
        window.clearTimeout(gates.unmountTimer);
        gates.sketchReady = false;
        gates.sketchDone = false;
        gates.developing = false;
        gates.phase = "sketch";
        scene?.resetPose();
        paintFallback();
        setSketchInstant(false);
        setSketchRun((n) => n + 1);
        setSketchData(built);
        setPhase("sketch");
        sync();
      });
    };

    if (!still) {
      root.addEventListener("pointerenter", onPointerEnter, { passive: true });
      root.addEventListener("pointermove", onPointerMove, { passive: true });
      root.addEventListener("pointerleave", onPointerLeave, { passive: true });
      root.addEventListener("pointercancel", onPointerLeave, { passive: true });
      root.addEventListener("pointerdown", onPointerDown, { passive: true });
      root.addEventListener("dblclick", onDblClick, { passive: true });
    }

    const resized = new ResizeObserver(([e]) => {
      boxRect = null;
      const rw = Math.round(e.contentRect.width);
      const rh = Math.round(e.contentRect.height);
      scene?.resize(e.contentRect.width, e.contentRect.height);
      if (
        !still &&
        !gates.developing &&
        sharedCanopy &&
        rw >= 2 &&
        rh >= 2 &&
        (Math.abs(rw - lastSketchW) > 2 || Math.abs(rh - lastSketchH) > 2)
      ) {
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          if (disposed || gates.developing) return;
          void buildSketchForBox(gates.sketchDone);
        }, RESIZE_DEBOUNCE_MS);
      }
    });
    resized.observe(root);
    document.addEventListener("visibilitychange", sync);

    return () => {
      disposed = true;
      window.clearInterval(fallbackTimer);
      window.clearTimeout(resizeTimer);
      window.clearTimeout(gates.unmountTimer);
      near.disconnect();
      seen.disconnect();
      resized.disconnect();
      document.removeEventListener("visibilitychange", sync);
      if (!still) {
        root.removeEventListener("pointerenter", onPointerEnter);
        root.removeEventListener("pointermove", onPointerMove);
        root.removeEventListener("pointerleave", onPointerLeave);
        root.removeEventListener("pointercancel", onPointerLeave);
        root.removeEventListener("pointerdown", onPointerDown);
        root.removeEventListener("dblclick", onDblClick);
      }
      canvas.removeEventListener("webglcontextrestored", onRestored);
      canvas.removeEventListener("webglcontextlost", onLost);
      if (scene) {
        const ext = canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context");
        if (ext) released.set(canvas, ext);
        scene.dispose();
      }
      scene = null;
    };
  }, [tone, tryDevelop]);

  const showCanvas = phase === "developing" || phase === "developed";
  const showSketch = sketchData !== null && (phase === "sketch" || phase === "developing");

  return (
    <div
      ref={rootRef}
      data-tone={tone}
      data-phase={phase}
      // the inline script below sets --dp-lit/--dp-shade before hydration
      suppressHydrationWarning
      className={`relative isolate cursor-default overflow-hidden ${className}`}
      style={ROOT_STYLE[tone]}
    >
      <noscript>
        <div aria-hidden className="absolute inset-0" style={NOSCRIPT_SHADE[tone]}>
          <div aria-hidden className="absolute inset-0" style={FALLBACK[tone]} />
        </div>
      </noscript>
      <canvas
        ref={canvasRef}
        aria-hidden
        className="absolute inset-0 block h-full w-full"
        style={{
          opacity: showCanvas ? 1 : 0,
          transition:
            phase === "developing"
              ? `opacity ${DEVELOP_MS}ms cubic-bezier(0.22, 0, 0.16, 1)`
              : phase === "sketch"
                ? "opacity 260ms ease-out"
                : "none",
        }}
      />
      {showSketch && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            mixBlendMode: "multiply",
            opacity: phase === "developing" ? 0 : 1,
            transition: "opacity 1150ms cubic-bezier(0.32, 0, 0.25, 1) 240ms",
          }}
        >
          <DappledSketch
            key={`${sketchRun}-${sketchData.width}x${sketchData.height}`}
            sketch={sketchData}
            drawn={sketchInstant}
            active={sketchActive}
            onReadyToDevelop={handleSketchReady}
            onDone={handleSketchDone}
          />
        </div>
      )}
      {/* paper tooth, full resolution and static: costs nothing per frame */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.22] mix-blend-soft-light"
        style={GRAIN_STYLE}
      />
      {tone === "garden" && (
        <div
          aria-hidden
          className="pointer-events-none absolute -inset-1/2 rotate-[-32deg] opacity-[0.2] mix-blend-soft-light"
          style={HATCH_STYLE}
        />
      )}
      <div hidden dangerouslySetInnerHTML={{ __html: `<script>${SCRIPT[tone]}</script>` }} />
      {children != null && <div className="relative">{children}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Static pieces, computed once per module (identical on server and client).

/** the share of the wall that has to show before the scene runs */
const SEEN_RATIO = 0.2;

/** contexts a canvas gave up on unmount, so the same element can have them back */
const released = new WeakMap<HTMLCanvasElement, WEBGL_lose_context>();

const SCRIPT = { paper: fallbackScript("paper"), garden: fallbackScript("garden") };

// a December early afternoon, for the instant before the inline script runs (or with JS off)
const DEFAULT = {
  paper: { lit: "#e9e2d2", shade: "#4d565e" },
  garden: { lit: "#e1e3ce", shade: "#517054" },
};

const ROOT_STYLE: Record<"paper" | "garden", CSSProperties> = {
  paper: { backgroundColor: `var(--dp-lit, ${DEFAULT.paper.lit})` },
  garden: { backgroundColor: `var(--dp-lit, ${DEFAULT.garden.lit})` },
};

const NOSCRIPT_SHADE: Record<"paper" | "garden", CSSProperties> = {
  paper: { backgroundColor: `var(--dp-shade, ${DEFAULT.paper.shade})` },
  garden: { backgroundColor: `var(--dp-shade, ${DEFAULT.garden.shade})` },
};

const svg = (body: string) => `url("data:image/svg+xml,${encodeURIComponent(body)}")`;

/**
 * Dappled light without JS: smooth turbulence cut a little above its median
 * into patches of light, the cut softened into a penumbra, used as a mask over
 * the lit colour.
 */
function fallbackPattern(tone: "paper" | "garden", seed: number): CSSProperties {
  const mask = svg(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 800 500' preserveAspectRatio='xMidYMid slice'><filter id='d' x='0' y='0' width='100%' height='100%' color-interpolation-filters='sRGB'><feTurbulence type='fractalNoise' baseFrequency='0.0042 0.0056' numOctaves='4' seed='${seed}'/><feColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 4.6 0 0 0 -1.85'/><feGaussianBlur stdDeviation='11'/></filter><rect width='800' height='500' filter='url(#d)'/></svg>`,
  );
  return {
    backgroundColor: `var(--dp-lit, ${DEFAULT[tone].lit})`,
    maskImage: mask,
    WebkitMaskImage: mask,
    maskSize: "cover",
    WebkitMaskSize: "cover",
    maskPosition: "center",
    WebkitMaskPosition: "center",
  };
}

const FALLBACK = { paper: fallbackPattern("paper", 7), garden: fallbackPattern("garden", 11) };

const GRAIN = svg(
  `<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='3' seed='4' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/></filter><rect width='180' height='180' filter='url(#n)'/></svg>`,
);

// pencil: long thin streaks of noise, laid at an angle by the element's rotation
const HATCH = svg(
  `<svg xmlns='http://www.w3.org/2000/svg' width='260' height='260'><filter id='h'><feTurbulence type='fractalNoise' baseFrequency='0.02 0.7' numOctaves='2' seed='9' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/><feComponentTransfer><feFuncR type='gamma' exponent='1.6'/><feFuncG type='gamma' exponent='1.6'/><feFuncB type='gamma' exponent='1.6'/></feComponentTransfer></filter><rect width='260' height='260' filter='url(#h)'/></svg>`,
);

const GRAIN_STYLE: CSSProperties = { backgroundImage: GRAIN, backgroundSize: "180px 180px" };
const HATCH_STYLE: CSSProperties = { backgroundImage: HATCH, backgroundSize: "260px 260px" };
