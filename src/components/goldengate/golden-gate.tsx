"use client";

// The Golden Gate from Battery Spencer, as a live photograph of the light
// there right now (scene3d/): the real terrain, city and bridge in 3D, the real
// sun, moon, planets and stars for this instant, SF's live weather, Karl the
// fog, the bridge's lights and traffic.
//
// Preview another instant with URL params (on any page that shows it):
//   ?at=<ISO datetime>   e.g. ?at=2026-12-12T16:55:00-08:00 (sunset)
//   ?speed=<x>           run the clock x times faster, e.g. ?speed=120;
//                        ?speed=0 holds the instant (a still, for screenshots)
//   ?look=pixel|paint    show the other look in place of the page's
//
// Server render and before the footer comes near the viewport: plain white
// paper. Once near/visible, an architectural pencil sketch of the exact same
// camera projection draws itself on the paper (~2.1 s) while WebGL2 prepares
// the live scene. When the renderer's first frame is ready AND the sketch is
// at least ~72% drawn, the photograph develops smoothly over the drawn lines
// (1.45 s exposure-like ease), the sketch fades beneath it and unmounts.
// Without WebGL2 (or after a GPU reset) the finished pencil sketch stays.

import { useCallback, useEffect, useRef, useState } from "react";
import { freshSeed } from "@/components/pencil";
import { fallbackWeather, fetchLiveWeather, readWeatherOverride, type PlaceWeather } from "@/lib/weather";
import type { Clock } from "./scene3d/clock";
import type { Renderer } from "./scene3d/renderer";
import { SfBadge } from "./sf-badge";
import { GoldenGateSketch } from "./sketch";

export type GoldenGateProps = {
  /** paint: the grainy bokeh photograph. pixel: the same scene, dithered to the site's pixel palette */
  look?: "paint" | "pixel";
  className?: string;
};

type Phase = "idle" | "sketch" | "developing" | "developed";
type Size = { w: number; h: number };

const DEVELOP_MS = 1450;
const UNMOUNT_DELAY_MS = 1650;
/** how often the weather is asked for again while the scene stays in view */
const WEATHER_EVERY_MS = 10 * 60 * 1000;
/** the share of the picture that has to show before it runs */
const SEEN_RATIO = 0.18;

/** the element that clips the scene (the footer's window), which is what decides whether it can be seen */
function clipOf(el: HTMLElement): Element {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (getComputedStyle(p).overflow !== "visible") return p;
  }
  return el;
}

export function GoldenGate({ look = "paint", className = "" }: GoldenGateProps) {
  const box = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);

  const [size, setSize] = useState<Size | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [sketchActive, setSketchActive] = useState(false);
  const [sketchInstant, setSketchInstant] = useState(false);
  const [lookNow, setLookNow] = useState(look);
  const [visitSeed] = useState(() => (typeof window === "undefined" ? 1937 : freshSeed()));
  // what the badge may state: undefined until the first answer is in, null when there is no report. (Never
  // the seasonal guess: nobody measured it, and it follows the date, so a page built in December hydrated
  // with different numbers in January and React threw the whole page away)
  const [sfWeather, setSfWeather] = useState<PlaceWeather | null | undefined>(undefined);
  const [badgeClock, setBadgeClock] = useState<{ clock: Clock; origin: number }>(() => ({
    clock: { at: 0, speed: 1 },
    origin: 0,
  }));
  const [badgeEpoch, setBadgeEpoch] = useState(0);

  // refs coordinating the 78% sketch gate and WebGL first-frame readiness without re-binding observers
  const gatesRef = useRef({
    firstFrame: false,
    sketchReady: false,
    sketchDone: false,
    developing: false,
    developed: false,
    reduced: false,
    unmountTimer: 0,
  });

  const tryDevelop = useCallback(() => {
    const g = gatesRef.current;
    if (g.developing || !g.firstFrame || !g.sketchReady) return;
    g.developing = true;
    setPhase("developing");
    window.clearTimeout(g.unmountTimer);
    g.unmountTimer = window.setTimeout(() => {
      g.developed = true;
      setPhase("developed");
    }, g.reduced ? 260 : UNMOUNT_DELAY_MS);
  }, []);

  const handleSketchReady = useCallback(() => {
    gatesRef.current.sketchReady = true;
    tryDevelop();
  }, [tryDevelop]);

  const handleSketchDone = useCallback(() => {
    gatesRef.current.sketchDone = true;
  }, []);

  const handleBadgeHover = useCallback((hovering: boolean) => {
    if (hovering) rendererRef.current?.setPointer(0, 0, false);
  }, []);

  useEffect(() => {
    const el = box.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;

    const gates = gatesRef.current;
    let r: Renderer | null = null;
    let dead = false;
    let loading = false;
    let scheduled = false;
    let startedSketch = false;
    let onScreen = false;
    let weatherTimer = 0;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    gates.reduced = reduce.matches;

    // resolve ?wx= override immediately, or start with seasonal fallback and damp live SF weather in smoothly
    const override = readWeatherOverride("sf");
    let latestWx: { weather: PlaceWeather; fromFallback: boolean } = override
      ? { weather: override, fromFallback: false }
      : { weather: fallbackWeather("sf"), fromFallback: true };

    // (asked on every approach and return: the fetcher answers from its own copy for ten minutes)
    const requestLiveWeather = () => {
      if (override || dead) return;
      void fetchLiveWeather().then(({ sf }) => {
        if (dead || sf === latestWx.weather) return;
        latestWx = { weather: sf, fromFallback: !sf.live };
        setSfWeather(sf.live ? sf : null);
        r?.setWeather(sf, !sf.live, false);
      });
    };

    const measureBox = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width >= 2 && rect.height >= 2) {
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        setSize((prev) => (prev && Math.abs(prev.w - w) <= 2 && Math.abs(prev.h - h) <= 2 ? prev : { w, h }));
      }
    };

    const startSketch = () => {
      if (startedSketch || dead) return;
      startedSketch = true;
      measureBox();
      if (reduce.matches) {
        setSketchInstant(true);
        gates.sketchReady = true;
      }
      setPhase((p) => (p === "idle" ? "sketch" : p));
    };

    const sync = () => {
      const showing = onScreen && !document.hidden;
      gates.reduced = reduce.matches;
      r?.setStill(reduce.matches);
      r?.setRunning(showing);
      window.clearInterval(weatherTimer);
      if (showing) {
        requestLiveWeather();
        weatherTimer = window.setInterval(requestLiveWeather, WEATHER_EVERY_MS);
      }
    };

    const load = async () => {
      if (loading || dead) return;
      loading = true;
      try {
        const [{ readClock }, { createRenderer }] = await Promise.all([
          import("./scene3d/clock"),
          import("./scene3d/renderer"),
        ]);
        if (dead) return;
        const clock = readClock();
        const origin = Date.now();
        setBadgeClock({ clock, origin });
        if (override) setSfWeather(override);
        const asked = new URLSearchParams(location.search).get("look");
        const lk = asked === "pixel" || asked === "paint" ? asked : look;
        setLookNow(lk);
        const made = await createRenderer(
          canvas,
          lk,
          clock,
          () => {
            if (dead) return;
            gates.firstFrame = true;
            tryDevelop();
          },
          () => dead,
          latestWx,
        );
        if (!made) return; // no WebGL2: the finished pencil sketch stays
        if (dead) return made.destroy();
        r = made;
        rendererRef.current = made;
        // if live weather resolved while shaders/panorama were compiling, damp cleanly to it now
        if (!latestWx.fromFallback && !override) {
          r.setWeather(latestWx.weather, false, false);
        }
        const now = el.getBoundingClientRect();
        r.resize(now.width, now.height);
        sync();
      } catch (e) {
        console.error("goldengate:", e);
      }
    };

    const scheduleLoad = (immediate: boolean) => {
      if (scheduled) return;
      scheduled = true;
      if (immediate) {
        void load();
      } else if ("requestIdleCallback" in window) {
        window.requestIdleCallback(() => void load(), { timeout: 1200 });
      } else {
        setTimeout(() => void load(), 200);
      }
    };

    // GPU reset: hold the finished pencil sketch while context restores, then develop back in
    const lost = (e: Event) => {
      e.preventDefault();
      window.clearTimeout(gates.unmountTimer);
      gates.firstFrame = false;
      gates.developing = false;
      gates.developed = false;
      gates.sketchReady = true;
      setSketchInstant(true);
      setPhase("sketch");
      measureBox();
      r?.destroy(true);
      r = null;
      rendererRef.current = null;
    };
    const restored = () => {
      loading = false;
      void load();
    };
    canvas.addEventListener("webglcontextlost", lost);
    canvas.addEventListener("webglcontextrestored", restored);

    const target = clipOf(el);
    const near = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          startSketch();
          requestLiveWeather();
          scheduleLoad(onScreen);
        }
      },
      { rootMargin: "220px 0px" },
    );
    // running only once a real part of it shows: at desktop sizes the story is
    // shorter than the window, so a sliver of the scene is in view while the
    // story is read, and a sliver isn't worth a WebGL loop (`near` preloads)
    const seen = new IntersectionObserver(
      (es) => {
        const visible = es.some((e) => e.isIntersecting && e.intersectionRatio >= SEEN_RATIO);
        onScreen = visible;
        setSketchActive(visible);
        if (visible) {
          startSketch();
          scheduleLoad(true);
        } else {
          r?.setPointer(0, 0, false);
          setBadgeEpoch((n) => n + 1);
        }
        sync();
      },
      { threshold: [0, SEEN_RATIO] },
    );
    near.observe(target);
    seen.observe(target);

    const ro = new ResizeObserver(([e]) => {
      const w = e.contentRect.width;
      const h = e.contentRect.height;
      r?.resize(w, h);
      if (startedSketch && !gates.developing && w >= 2 && h >= 2) {
        const rw = Math.round(w);
        const rh = Math.round(h);
        if (gates.sketchDone) setSketchInstant(true);
        setSize((prev) => (prev && Math.abs(prev.w - rw) <= 2 && Math.abs(prev.h - rh) <= 2 ? prev : { w: rw, h: rh }));
      }
    });
    ro.observe(el);

    // subtle overlook gaze shift, human eye-focus accommodation and the click event
    const normCoords = (e: MouseEvent | PointerEvent) => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return null;
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = 1 - ((e.clientY - rect.top) / rect.height) * 2;
      return [nx, ny] as const;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" || !r || !gates.developed || gates.reduced || !onScreen) return;
      if ((e.target as Element | null)?.closest?.("[data-sf-badge]")) {
        r.setPointer(0, 0, false);
        return;
      }
      const c = normCoords(e);
      if (c) r.setPointer(c[0], c[1], true);
    };
    const onPointerLeave = () => {
      r?.setPointer(0, 0, false);
    };
    const onClick = (e: MouseEvent) => {
      if (e.detail > 1 || !r || !gates.developed || gates.reduced || !onScreen) return;
      if (e.target !== el && e.target !== canvas) return;
      const c = normCoords(e);
      if (c) r.triggerEvent(c[0], c[1]);
    };
    el.addEventListener("pointermove", onPointerMove, { passive: true });
    el.addEventListener("pointerleave", onPointerLeave, { passive: true });
    el.addEventListener("pointercancel", onPointerLeave, { passive: true });
    el.addEventListener("click", onClick);

    document.addEventListener("visibilitychange", sync);
    reduce.addEventListener("change", sync);

    return () => {
      dead = true;
      window.clearTimeout(gates.unmountTimer);
      window.clearInterval(weatherTimer);
      near.disconnect();
      seen.disconnect();
      ro.disconnect();
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerleave", onPointerLeave);
      el.removeEventListener("pointercancel", onPointerLeave);
      el.removeEventListener("click", onClick);
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
      document.removeEventListener("visibilitychange", sync);
      reduce.removeEventListener("change", sync);
      r?.destroy();
      r = null;
      rendererRef.current = null;
    };
  }, [look, tryDevelop]);

  const showCanvas = phase === "developing" || phase === "developed";
  const showSketch = size !== null && (phase === "sketch" || phase === "developing");

  return (
    <div ref={box} data-phase={phase} className={`cursor-default overflow-hidden bg-white ${className}`}>
      {showSketch && (
        <GoldenGateSketch
          width={size.w}
          height={size.h}
          seed={visitSeed}
          drawn={sketchInstant}
          active={sketchActive}
          onReadyToDevelop={handleSketchReady}
          onDone={handleSketchDone}
          style={{
            opacity: phase === "developing" ? 0 : 1,
            transition: "opacity 1300ms cubic-bezier(0.32, 0, 0.25, 1) 180ms",
          }}
        />
      )}
      <canvas
        ref={canvasRef}
        aria-hidden
        className="absolute inset-0 h-full w-full"
        style={{
          opacity: showCanvas ? 1 : 0,
          transition: showCanvas
            ? `opacity ${DEVELOP_MS}ms cubic-bezier(0.22, 0, 0.16, 1)`
            : "opacity 320ms ease-out",
          imageRendering: lookNow === "pixel" ? "pixelated" : "auto",
        }}
      />
      {/* (it waits for the first answer, so it fades in at its own width instead of widening afterwards) */}
      <SfBadge
        weather={sfWeather ?? null}
        visible={showCanvas && sfWeather !== undefined}
        active={sketchActive}
        clock={badgeClock.clock}
        clockOrigin={badgeClock.origin}
        resetEpoch={badgeEpoch}
        onBadgeHover={handleBadgeHover}
      />
    </div>
  );
}
