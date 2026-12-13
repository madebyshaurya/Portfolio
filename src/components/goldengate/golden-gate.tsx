"use client";

// The Golden Gate from Hawk Hill, as a live photograph of the light there
// right now: the real sun, moon, planets and stars for this instant, a
// single-scattering sky, Karl the fog by season and hour, the bridge's lights
// and traffic, the city's lights as bokeh.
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
import type { Renderer } from "./renderer";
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

  const [size, setSize] = useState<Size | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [sketchActive, setSketchActive] = useState(false);
  const [sketchInstant, setSketchInstant] = useState(false);
  const [lookNow, setLookNow] = useState(look);
  const [visitSeed] = useState(() => (typeof window === "undefined" ? 1937 : freshSeed()));

  // refs coordinating the 70% sketch gate and WebGL first-frame readiness without re-binding observers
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
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    gates.reduced = reduce.matches;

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
      gates.reduced = reduce.matches;
      r?.setStill(reduce.matches);
      r?.setRunning(onScreen && !document.hidden);
    };

    const load = async () => {
      if (loading || dead) return;
      loading = true;
      try {
        const [{ readClock }, { createRenderer }] = await Promise.all([import("./light"), import("./renderer")]);
        if (dead) return;
        const clock = readClock();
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
        );
        if (!made) return; // no WebGL2: the finished pencil sketch stays
        if (dead) return made.destroy();
        r = made;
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

    // subtle overlook micro-interactions (engaged only once developed, zero work while pointer is idle)
    const normCoords = (e: MouseEvent | PointerEvent) => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return null;
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = 1 - ((e.clientY - rect.top) / rect.height) * 2;
      return [nx, ny] as const;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" || !r || !gates.developed || gates.reduced || !onScreen) return;
      const c = normCoords(e);
      if (c) r.setPointer(c[0], c[1], true);
    };
    const onPointerLeave = () => {
      r?.setPointer(0, 0, false);
    };
    const onClick = (e: MouseEvent) => {
      if (!r || !gates.developed || gates.reduced || !onScreen) return;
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
    };
  }, [look, tryDevelop]);

  const showCanvas = phase === "developing" || phase === "developed";
  const showSketch = size !== null && (phase === "sketch" || phase === "developing");

  return (
    // data-phase lets things laid over the scene (the colophon's "?") know whether it's paper or photograph underneath
    <div ref={box} aria-hidden data-phase={phase} className={`cursor-default overflow-hidden bg-white ${className}`}>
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
        className="absolute inset-0 h-full w-full"
        style={{
          opacity: showCanvas ? 1 : 0,
          transition: `opacity ${DEVELOP_MS}ms cubic-bezier(0.22, 0, 0.16, 1)`,
          imageRendering: lookNow === "pixel" ? "pixelated" : "auto",
        }}
      />
    </div>
  );
}
