"use client";

// Renders and animates the Golden Gate architectural pencil sketch on a Retina
// 2D canvas sharing the exact cotton-paper tooth and graphite physics from
// src/components/pencil. Uses a settled + active double-canvas pipeline:
//   - Completed strokes are committed once onto an offscreen `settled` canvas
//     with hardware-accelerated `multiply` overlap buildup;
//   - Each 36 fps animation tick blits `settled` and draws only the handful of
//     currently-moving strokes up to their exact curvature-timed tip;
//   - Zero SVG DOM mutations, zero per-frame style/layout recalculations, and
//     zero idle work once finished, off-screen, or in a hidden tab.
//
// A debounced ResizeObserver + orientationchange listener keeps the camera
// projection pixel-locked to the live container across every viewport and
// resize while preserving drawing progress so resizes never restart or stretch.

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  GRAPHITE_INK,
  drawGraphiteStroke,
  drawGraphiteWash,
  evalTiming,
  getPaperPatterns,
  handEase,
  paced,
  type Stroke,
  type StrokeTiming,
} from "@/components/pencil";
import { buildGoldenGateSketch, type GoldenGateSketchData } from "./sketch-geometry";

type Build = (w: number, h: number, seed: number) => GoldenGateSketchData;

/** the footer sketches the 3D scene's own lines (scene3d/sketch-lines.ts); the 2D drawing is only the fallback */
export function sketchUses3dScene(): boolean {
  return true;
}

/** fraction of totalDuration at which the live WebGL photograph may begin developing */
const DEVELOP_GATE = 0.78;
/** organic architectural drawing rate: silky smooth with very low CPU cost */
const SKETCH_FPS = 36;
const RESIZE_DEBOUNCE_MS = 60;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export type GoldenGateSketchProps = {
  width: number;
  height: number;
  /** render complete immediately (prefers-reduced-motion or context-loss recovery) */
  drawn?: boolean;
  /** animate only while visible in viewport */
  active?: boolean;
  /** true while the live photograph is developing over the sketch; inferred automatically from host data-phase / opacity */
  developing?: boolean;
  /** visit-stable seed so resizes keep the same hand character */
  seed: number;
  /** called once when the sketch reaches ~78% drawn (safe to begin developing the photo) */
  onReadyToDevelop?: () => void;
  /** called once when all strokes finish drawing */
  onDone?: () => void;
  className?: string;
  style?: CSSProperties;
};

const DEVELOP_BLUR_TRANSITION = "filter 1050ms cubic-bezier(0.25, 0.1, 0.25, 1)";

type FlatStroke = { stroke: Stroke; step: StrokeTiming };

export function GoldenGateSketch({
  width,
  height,
  drawn = false,
  active = true,
  developing,
  seed,
  onReadyToDevelop,
  onDone,
  className = "",
  style,
}: GoldenGateSketchProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hostPhase, setHostPhase] = useState<string | null>(null);
  const [reduced, setReduced] = useState(false);

  // keep latest callbacks without restarting animation
  const cbRef = useRef({ onReadyToDevelop, onDone });
  useEffect(() => {
    cbRef.current = { onReadyToDevelop, onDone };
  }, [onReadyToDevelop, onDone]);

  // preserve fractional drawing progress and gate states across responsive resizes
  const progressRef = useRef({ frac: drawn ? 1 : 0, firedGate: false, firedDone: false });
  const ctrlRef = useRef<{ setActive: (on: boolean) => void } | null>(null);
  const activeInitRef = useRef(active);

  // live container size tracked via debounced ResizeObserver + orientationchange so resizes never stretch or misalign
  const [measured, setMeasured] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let timer = 0;

    const syncBox = (immediate: boolean) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const rw = Math.max(60, Math.round(rect.width));
      const rh = Math.max(60, Math.round(rect.height));
      const commit = () => {
        setMeasured((prev) => (prev && Math.abs(prev.w - rw) <= 1 && Math.abs(prev.h - rh) <= 1 ? prev : { w: rw, h: rh }));
      };
      window.clearTimeout(timer);
      if (immediate) commit();
      else timer = window.setTimeout(commit, RESIZE_DEBOUNCE_MS);
    };

    const ro = new ResizeObserver(() => syncBox(false));
    ro.observe(canvas);
    const onOrient = () => syncBox(true);
    window.addEventListener("orientationchange", onOrient);

    // observe parent [data-phase] so the sketch stays razor-crisp while drawing and melts softly while developing
    const host = canvas.closest<HTMLElement>("[data-phase]");
    let mo: MutationObserver | null = null;
    if (host) {
      setHostPhase(host.getAttribute("data-phase"));
      mo = new MutationObserver(() => setHostPhase(host.getAttribute("data-phase")));
      mo.observe(host, { attributes: true, attributeFilter: ["data-phase"] });
    }

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onMotion = () => setReduced(mq.matches);
    mq.addEventListener("change", onMotion);

    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
      mo?.disconnect();
      window.removeEventListener("orientationchange", onOrient);
      mq.removeEventListener("change", onMotion);
    };
  }, []);

  const w = measured?.w ?? Math.max(60, Math.round(width));
  const h = measured?.h ?? Math.max(60, Math.round(height));
  // the sketch of the 3D scene (scene3d/sketch-lines.ts), projected through the render's own camera so
  // each stroke lands on the photograph; its lines are fetched on demand, and nothing is drawn until here
  const [build3d, setBuild3d] = useState<Build | null>(null);
  const [is3d] = useState(() => typeof window !== "undefined" && sketchUses3dScene());
  useEffect(() => {
    if (!is3d) return;
    let live = true;
    // if the chunk or the lines fail, the old drawing: blank paper would also hold the photograph back for good
    void import("./scene3d/sketch-lines")
      .then((m) => m.loadSketchLines())
      .catch((): Build => buildGoldenGateSketch)
      .then((b) => {
        if (live) setBuild3d(() => b);
      });
    return () => {
      live = false;
    };
  }, [is3d]);
  const sketch = useMemo<GoldenGateSketchData | null>(
    () => (is3d ? (build3d ? build3d(w, h, seed) : null) : buildGoldenGateSketch(w, h, seed)),
    [is3d, build3d, w, h, seed],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !sketch) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }

    const patterns = getPaperPatterns(ctx, GRAPHITE_INK);
    if (!patterns) return;

    const items: FlatStroke[] = [];
    for (const layer of sketch.layers) {
      for (let i = 0; i < layer.strokes.length; i++) {
        items.push({ stroke: layer.strokes[i], step: layer.steps[i] });
      }
    }

    const drawAllInstant = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, pw, ph);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = "multiply";
      for (const wItem of sketch.washes) {
        drawGraphiteWash(ctx, wItem.wash, patterns, 1);
      }
      for (const item of items) {
        drawGraphiteStroke(ctx, item.stroke, patterns, { progress: 1 });
      }
      ctx.globalAlpha = 1;
    };

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const prog = progressRef.current;

    if (drawn || reduce || prog.frac >= 1) {
      prog.frac = 1;
      drawAllInstant();
      if (!prog.firedGate) {
        prog.firedGate = true;
        cbRef.current.onReadyToDevelop?.();
      }
      if (!prog.firedDone) {
        prog.firedDone = true;
        cbRef.current.onDone?.();
      }
      ctrlRef.current = null;
      return;
    }

    // offscreen canvas holds completed strokes so each frame only renders currently-moving tips
    const settled = document.createElement("canvas");
    settled.width = pw;
    settled.height = ph;
    const sctx = settled.getContext("2d");
    if (!sctx) {
      drawAllInstant();
      return;
    }
    const sPatterns = getPaperPatterns(sctx, GRAPHITE_INK);
    if (!sPatterns) {
      drawAllInstant();
      return;
    }

    // prime settled paper white
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalCompositeOperation = "source-over";
    sctx.globalAlpha = 1;
    sctx.fillStyle = "#ffffff";
    sctx.fillRect(0, 0, pw, ph);
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.globalCompositeOperation = "multiply";

    const settledFlags = new Uint8Array(items.length);
    const settledWashes = new Uint8Array(sketch.washes.length);
    const totalDur = Math.max(sketch.totalDuration, 1);
    let elapsed = prog.frac * totalDur;
    let lastNow = 0;
    let stop: (() => void) | null = null;
    let finished = false;
    let stopped = false;
    let isActive = activeInitRef.current;

    const renderAt = (ms: number): boolean => {
      let busy = false;
      const activeIndices: number[] = [];
      const activeWashes: number[] = [];

      for (let i = 0; i < sketch.washes.length; i++) {
        if (settledWashes[i]) continue;
        const { wash, step } = sketch.washes[i];
        if (ms < step.at) {
          busy = true;
          continue;
        }
        const u = clamp01((ms - step.at) / Math.max(step.dur, 1));
        if (u >= 1) {
          settledWashes[i] = 1;
          drawGraphiteWash(sctx, wash, sPatterns, 1);
        } else {
          busy = true;
          activeWashes.push(i);
        }
      }

      for (let i = 0; i < items.length; i++) {
        if (settledFlags[i]) continue;
        const { stroke, step } = items[i];
        if (ms < step.at) {
          busy = true;
          continue;
        }
        const u = clamp01((ms - step.at) / Math.max(step.dur, 1));
        if (u >= 1) {
          settledFlags[i] = 1;
          drawGraphiteStroke(sctx, stroke, sPatterns, { progress: 1 });
        } else {
          busy = true;
          activeIndices.push(i);
        }
      }

      // blit settled paper + finished strokes/washes, then draw only active sweeps/tips on top
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.drawImage(settled, 0, 0);

      if (activeWashes.length || activeIndices.length) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.globalCompositeOperation = "multiply";
        for (const i of activeWashes) {
          const { wash, step } = sketch.washes[i];
          const u = clamp01((ms - step.at) / Math.max(step.dur, 1));
          drawGraphiteWash(ctx, wash, patterns, handEase(u));
        }
        for (const i of activeIndices) {
          const { stroke, step } = items[i];
          const u = clamp01((ms - step.at) / Math.max(step.dur, 1));
          const k = evalTiming(stroke.timing, u);
          drawGraphiteStroke(ctx, stroke, patterns, { progress: k });
        }
        ctx.globalAlpha = 1;
      }

      return busy;
    };

    // immediately render current progress (prevents any blank flash on resize!)
    renderAt(elapsed);

    const stopRun = () => {
      stop?.();
      stop = null;
    };

    const tick = (now: number) => {
      if (stopped || finished || !isActive || document.hidden) {
        stop = null;
        return false;
      }
      // slow frames keep up with real time; only a true stall (over a quarter second) is dropped, not drawn at once
      const dt = lastNow ? Math.min(250, Math.max(0, now - lastNow)) : 0;
      lastNow = now;
      elapsed += dt;
      const frac = clamp01(elapsed / totalDur);
      prog.frac = frac;

      const busy = renderAt(elapsed);

      if (!prog.firedGate && frac >= DEVELOP_GATE) {
        prog.firedGate = true;
        cbRef.current.onReadyToDevelop?.();
      }

      if (!busy) {
        finished = true;
        prog.frac = 1;
        stop = null;
        if (!prog.firedGate) {
          prog.firedGate = true;
          cbRef.current.onReadyToDevelop?.();
        }
        if (!prog.firedDone) {
          prog.firedDone = true;
          cbRef.current.onDone?.();
        }
        // release offscreen settled buffer once drawing is completely finished
        settled.width = 0;
        settled.height = 0;
        return false;
      }
      return true;
    };

    const syncRun = () => {
      if (stopped || finished) return;
      if (isActive && !document.hidden) {
        if (!stop) {
          lastNow = performance.now();
          stop = paced(SKETCH_FPS, tick);
        }
      } else {
        stopRun();
      }
    };

    ctrlRef.current = {
      setActive(on: boolean) {
        isActive = on;
        syncRun();
      },
    };

    document.addEventListener("visibilitychange", syncRun);
    syncRun();

    return () => {
      stopped = true;
      ctrlRef.current = null;
      stopRun();
      document.removeEventListener("visibilitychange", syncRun);
      settled.width = 0;
      settled.height = 0;
    };
  }, [sketch, w, h, drawn]);

  useEffect(() => {
    activeInitRef.current = active;
    ctrlRef.current?.setActive(active);
  }, [active]);

  const isDeveloped = hostPhase === "developed";
  const isDeveloping = !isDeveloped && (developing ?? (hostPhase === "developing" || style?.opacity === 0));

  // if a caller ever keeps the sketch mounted past `developed`, release its backing store cleanly
  useEffect(() => {
    if (!isDeveloped) return;
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }, [isDeveloped]);

  // release GPU backing buffer cleanly on unmount
  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, []);

  if (isDeveloped) return null;

  const mergedTransition = style?.transition
    ? `${style.transition}, ${DEVELOP_BLUR_TRANSITION}`
    : DEVELOP_BLUR_TRANSITION;
  const softFilter = isDeveloping && !reduced ? "blur(1.4px)" : "none";

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className={`pointer-events-none absolute inset-0 h-full w-full ${className}`}
      style={{
        display: "block",
        ...style,
        filter: style?.filter ?? softFilter,
        transition: reduced ? style?.transition : mergedTransition,
      }}
    />
  );
}
