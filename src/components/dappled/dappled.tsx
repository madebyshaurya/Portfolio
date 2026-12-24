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
/** the longest the light waits for the drawing, counted only while someone can see it */
const SKETCH_WAIT_MS = 2200;
/** a press this long, moving no further than this (px), is a hold */
const HOLD_MS = 350;
const HOLD_SLOP = 8;

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Sunlight through a tree onto a south-west-facing wall, with the sun where it
 * really is over Hamilton, Ontario right now; after dusk, the street lamp
 * across the road. The physics lives in sky.ts (sun, moon, light), canopy.ts (the tree)
 * and scene.ts (WebGL2 pinhole shadows); see the notes at the top of each.
 *
 * Fills its box; the page sets the size and the rounded corners.
 *
 * Press and hold the wall and the day runs (day-run.ts): the shadows swing
 * round, the sun goes down, the lamp comes on; let go and it eases back to now.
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
    // (elapsed time is read off the wall clock: performance.now() stops while a laptop sleeps)
    const w0 = Date.now();
    const t0 = Number.isNaN(at) ? w0 : at;
    const clock = () => t0 + (Date.now() - w0) * speed;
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
    let resizeTimer = 0;
    let lastSketchW = 0;
    let lastSketchH = 0;
    let sketchAtMs = clock();

    // tint the warm paper immediately from the exact sky model; under reduced motion,
    // keep the still WebGL frame moving slowly with the sun
    const repaintEvery = speed === 1 ? 60_000 : 1_000;
    let lastPaint = 0;
    const paintFallback = () => {
      lastPaint = Date.now();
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

    // asked for again whenever the wall comes back into sight; the shared
    // fetcher answers from its last report for ten minutes
    const loadWeather = () => {
      if (overrideWx) return;
      void fetchLiveWeather().then((bundle) => {
        if (disposed || !bundle?.hamilton || bundle.hamilton === activeWx) return;
        // a failed request answers with a seasonal guess: a real report, even an old one, beats it
        if (activeWx.live && !bundle.hamilton.live) return;
        activeWx = bundle.hamilton;
        root.dataset.weather = activeWx.kind;
        if (scene) {
          scene.setWeather(activeWx, still);
        } else {
          pendingLiveWx = activeWx;
        }
        // the first paint was instant; the weather drifts over it, like a cloud across the sun
        if (!still) root.style.transition = "background-color 900ms cubic-bezier(0.32, 0, 0.25, 1)";
        if (!covered || still) paintFallback();
      });
    };
    loadWeather();

    let fallbackTimer = 0;
    const syncFallback = () => {
      const want = (!covered || still) && inView && !document.hidden;
      if (want && !fallbackTimer) {
        if (Date.now() - lastPaint >= repaintEvery) paintFallback();
        fallbackTimer = window.setInterval(paintFallback, repaintEvery);
      } else if (!want && fallbackTimer) {
        window.clearInterval(fallbackTimer);
        fallbackTimer = 0;
      }
    };

    // on a busy device the drawing can fall behind, so the light waits for it
    // only so long; time spent off screen or in a hidden tab doesn't count
    let sketchShown = false;
    let waitLeft = SKETCH_WAIT_MS;
    let waitSince = 0;
    let waitTimer = 0;
    const syncWait = () => {
      const want = sketchShown && !gates.sketchReady && inView && !document.hidden;
      if (want && !waitTimer) {
        waitSince = performance.now();
        waitTimer = window.setTimeout(handleSketchReady, waitLeft);
      } else if (!want && waitTimer) {
        window.clearTimeout(waitTimer);
        waitTimer = 0;
        waitLeft -= performance.now() - waitSince;
      }
    };

    // a press held on the wall runs the day; anything that ends the press ends it
    let holdTimer = 0;
    let holding = false;
    const startHold = () => {
      holdTimer = 0;
      // (not while the light is still developing over the drawing: its shadows match the pencil's)
      if (!scene || !inView || gates.phase !== "developed") return;
      holding = true;
      scene.hold(true);
    };
    const endHold = () => {
      window.clearTimeout(holdTimer);
      holdTimer = 0;
      if (!holding) return;
      holding = false;
      scene?.hold(false);
    };

    const sync = () => {
      // keep the 24 fps loop paused while the canvas is still hidden behind the sketch
      const runScene = inView && !document.hidden && (gates.developing || still);
      if (!runScene) endHold();
      scene?.setRunning(runScene);
      syncFallback();
      syncWait();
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
      sketchShown = true;
      syncWait();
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
      // the scene hides its canvas when the context is lost; with no develop to fade it back in, show it here
      if (still) canvas.style.opacity = "1";
      if (pendingLiveWx) {
        const live = pendingLiveWx;
        pendingLiveWx = null;
        scene.setWeather(live, still);
      }
      sync();
    };

    const onRestored = () => {
      // the new scene starts from the calm default, so give it the live report again
      if (activeWx !== initialWx) pendingLiveWx = activeWx;
      void startWebGL();
    };
    const onLost = () => {
      endHold();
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
        const was = inView;
        inView = !!e?.isIntersecting && e.intersectionRatio >= SEEN_RATIO;
        setSketchActive(inView);
        sync();
        if (inView && !was) loadWeather();
      },
      { threshold: [0, SEEN_RATIO] },
    );
    seen.observe(root);

    // tactile pointer breeze + human eye-focus optical clarity on hover + press and hold to
    // run the day; disabled under prefers-reduced-motion; caches box rect so pointermove
    // never forces layout and pointerleave returns to 0 idle work
    let boxRect: DOMRect | null = null;
    let lastPx = 0;
    let lastPy = 0;
    let lastPt = 0;
    let lastEx = 0.5;
    let lastEy = 0.5;
    let downX = 0;
    let downY = 0;
    let touched = false;
    const refreshBoxRect = () => {
      boxRect = root.getBoundingClientRect();
    };
    // the cached box is where the wall was in the window: measure again after a scroll
    const onScroll = () => {
      boxRect = null;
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
      if (holdTimer && Math.hypot(e.clientX - downX, e.clientY - downY) > HOLD_SLOP) endHold();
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
      endHold();
      scene?.focus(lastEx, lastEy, false);
    };
    const onPointerDown = (e: PointerEvent) => {
      const onControl = !!(e.target as HTMLElement | null)?.closest("button,a,[role='note']");
      touched = e.pointerType !== "mouse" && !onControl;
      if (still || !scene || !inView || !gates.developing || onControl) return;
      refreshBoxRect();
      const rect = boxRect!;
      if (rect.width < 2 || rect.height < 2) return;
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      lastPx = e.clientX;
      lastPy = e.clientY;
      lastPt = performance.now();
      scene.gust(nx, ny, 0, 0, 0.72);
      // (on a Mac, ctrl and click is the right button)
      if (!e.isPrimary || e.button !== 0 || e.ctrlKey) return;
      endHold();
      downX = e.clientX;
      downY = e.clientY;
      holdTimer = window.setTimeout(startHold, HOLD_MS);
    };
    // a long press on the wall is the hold, so no menu comes with it; a right click keeps its own
    const onContextMenu = (e: Event) => {
      if (touched) e.preventDefault();
      else endHold();
    };
    // another visitor's tap, passed on by the live cursors: the leaves stir at
    // that spot, a little softer than for your own (and says so, or a ring is drawn there instead)
    const onVisitorTap = (e: Event) => {
      const { z, u, v } = (e as CustomEvent<{ z: 0 | 1 | 2; u: number; v: number }>).detail;
      if (z !== 0 || !scene || !inView || !gates.developing) return;
      e.preventDefault();
      scene.gust(clamp01(u) - 0.5, clamp01(v) - 0.5, 0, 0, 0.5);
    };
    if (!still) {
      root.addEventListener("pointerenter", onPointerEnter, { passive: true });
      root.addEventListener("pointermove", onPointerMove, { passive: true });
      root.addEventListener("pointerleave", onPointerLeave, { passive: true });
      root.addEventListener("pointercancel", onPointerLeave, { passive: true });
      root.addEventListener("pointerdown", onPointerDown, { passive: true });
      root.addEventListener("pointerup", endHold, { passive: true });
      root.addEventListener("contextmenu", onContextMenu);
      window.addEventListener("blur", endHold);
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("visitor-tap", onVisitorTap);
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
    const onVisibility = () => {
      sync();
      if (inView && !document.hidden) loadWeather();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      disposed = true;
      window.clearInterval(fallbackTimer);
      window.clearTimeout(resizeTimer);
      window.clearTimeout(waitTimer);
      window.clearTimeout(holdTimer);
      window.clearTimeout(gates.unmountTimer);
      near.disconnect();
      seen.disconnect();
      resized.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      if (!still) {
        root.removeEventListener("pointerenter", onPointerEnter);
        root.removeEventListener("pointermove", onPointerMove);
        root.removeEventListener("pointerleave", onPointerLeave);
        root.removeEventListener("pointercancel", onPointerLeave);
        root.removeEventListener("pointerdown", onPointerDown);
        root.removeEventListener("pointerup", endHold);
        root.removeEventListener("contextmenu", onContextMenu);
        window.removeEventListener("blur", endHold);
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("visitor-tap", onVisitorTap);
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
  }, [tone, tryDevelop, handleSketchReady]);

  const showCanvas = phase === "developing" || phase === "developed";
  const showSketch = sketchData !== null && (phase === "sketch" || phase === "developing");

  return (
    <div
      ref={rootRef}
      data-tone={tone}
      data-phase={phase}
      // the inline script below sets --dp-lit/--dp-shade before hydration
      suppressHydrationWarning
      // (nothing to select here, and a held finger shouldn't start selecting the page around it)
      className={`relative isolate cursor-default select-none overflow-hidden [-webkit-touch-callout:none] ${className}`}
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
            key={`${sketchData.width}x${sketchData.height}`}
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
