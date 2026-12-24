"use client";

// Renders and animates the dappled-light botanical pencil study on a Retina 2D
// canvas sharing the exact cotton-paper tooth and 2B-6B graphite physics from
// src/components/pencil. Uses a settled + active double-canvas pipeline:
//   - Completed washes and strokes are committed once onto an offscreen
//     `settled` canvas with hardware-accelerated `multiply` buildup;
//   - Each 36 fps animation tick blits `settled` and draws only the handful of
//     currently-moving tips/washes up to their exact curvature-timed progress;
//   - Zero SVG DOM mutations, zero per-frame layout reads, pauses off-screen
//     or in hidden tabs, frees `settled` on completion, and unmounts once the
//     live light develops.

import { memo, useEffect, useRef, type CSSProperties } from "react";
import {
  drawGraphiteStroke,
  drawGraphiteWash,
  evalTiming,
  getPaperPatterns,
  handEase,
  paced,
} from "@/components/pencil";
import type { DappledSketchData } from "./sketch-geometry";

/** share of totalDuration completed before the live light begins developing over it */
const DEVELOP_GATE = 0.84;
/** organic botanical drawing rate: silky smooth with very low main-thread cost */
const SKETCH_FPS = 36;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export type DappledSketchProps = {
  sketch: DappledSketchData;
  /** render complete immediately (context-loss recovery or completed-state resize) */
  drawn?: boolean;
  /** animate only while visible in viewport */
  active?: boolean;
  /** called once when the sketch reaches DEVELOP_GATE (ready to begin developing the light) */
  onReadyToDevelop?: () => void;
  /** called once when all strokes finish drawing */
  onDone?: () => void;
  className?: string;
  style?: CSSProperties;
};

export const DappledSketch = memo(function DappledSketch({
  sketch,
  drawn = false,
  active = true,
  onReadyToDevelop,
  onDone,
  className = "",
  style,
}: DappledSketchProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const cbRef = useRef({ onReadyToDevelop, onDone });
  useEffect(() => {
    cbRef.current = { onReadyToDevelop, onDone };
  }, [onReadyToDevelop, onDone]);

  // preserve fractional drawing progress across responsive resizes
  const progressRef = useRef({ frac: drawn ? 1 : 0, firedGate: false, firedDone: false });
  const ctrlRef = useRef<{ setActive: (on: boolean) => void } | null>(null);
  const activeInitRef = useRef(active);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = sketch.width;
    const h = sketch.height;
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }

    const patterns = getPaperPatterns(ctx, sketch.ink);
    if (!patterns) return;

    const { strokes, washes } = sketch;

    const drawAllInstant = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, pw, ph);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = "multiply";
      for (let i = 0; i < washes.length; i++) {
        drawGraphiteWash(ctx, washes[i].wash, patterns, 1);
      }
      for (let i = 0; i < strokes.length; i++) {
        drawGraphiteStroke(ctx, strokes[i].stroke, patterns, { progress: 1 });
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

    const settled = document.createElement("canvas");
    settled.width = pw;
    settled.height = ph;
    const sctx = settled.getContext("2d");
    if (!sctx) {
      drawAllInstant();
      return;
    }
    const sPatterns = getPaperPatterns(sctx, sketch.ink);
    if (!sPatterns) {
      settled.width = 0;
      settled.height = 0;
      drawAllInstant();
      return;
    }

    // prime settled canvas white so parent mix-blend-mode: multiply preserves the warm hour-tinted paper
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalCompositeOperation = "source-over";
    sctx.globalAlpha = 1;
    sctx.fillStyle = "#ffffff";
    sctx.fillRect(0, 0, pw, ph);
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.globalCompositeOperation = "multiply";

    const settledStrokes = new Uint8Array(strokes.length);
    const settledWashes = new Uint8Array(washes.length);
    const totalDur = Math.max(sketch.totalDuration, 1);
    let elapsed = prog.frac * totalDur;
    let lastNow = 0;
    let stop: (() => void) | null = null;
    let finished = false;
    let stopped = false;
    let isActive = activeInitRef.current;

    const renderAt = (ms: number): boolean => {
      let busy = false;
      const activeWashes: number[] = [];
      const activeStrokes: number[] = [];

      for (let i = 0; i < washes.length; i++) {
        if (settledWashes[i]) continue;
        const { wash, step } = washes[i];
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

      for (let i = 0; i < strokes.length; i++) {
        if (settledStrokes[i]) continue;
        const { stroke, step } = strokes[i];
        if (ms < step.at) {
          busy = true;
          continue;
        }
        const u = clamp01((ms - step.at) / Math.max(step.dur, 1));
        if (u >= 1) {
          settledStrokes[i] = 1;
          drawGraphiteStroke(sctx, stroke, sPatterns, { progress: 1 });
        } else {
          busy = true;
          activeStrokes.push(i);
        }
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.drawImage(settled, 0, 0);

      if (activeWashes.length || activeStrokes.length) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.globalCompositeOperation = "multiply";
        for (let k = 0; k < activeWashes.length; k++) {
          const { wash, step } = washes[activeWashes[k]];
          const u = clamp01((ms - step.at) / Math.max(step.dur, 1));
          drawGraphiteWash(ctx, wash, patterns, handEase(u));
        }
        for (let k = 0; k < activeStrokes.length; k++) {
          const { stroke, step } = strokes[activeStrokes[k]];
          const u = clamp01((ms - step.at) / Math.max(step.dur, 1));
          const p = evalTiming(stroke.timing, u);
          drawGraphiteStroke(ctx, stroke, patterns, { progress: p });
        }
        ctx.globalAlpha = 1;
      }

      return busy;
    };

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
      // a slow frame is caught up in full, so a busy device draws at the same pace; only a real stall is cut short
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
  }, [sketch, drawn]);

  useEffect(() => {
    activeInitRef.current = active;
    ctrlRef.current?.setActive(active);
  }, [active]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className={`pointer-events-none absolute inset-0 h-full w-full ${className}`}
      style={{ display: "block", ...style }}
    />
  );
});
