"use client";

// Renders and animates the dappled-light botanical graphite study using the
// shared cotton-paper grain and graphite primitives from src/components/pencil.
// Layers mount progressively ahead of their drawing start times so initial DOM
// commit never exceeds 50 ms. Animated imperatively via tight per-stroke reveal
// masks at 30 fps with zero per-frame React state updates, pauses off-screen or
// in hidden tabs, strips finished stroke masks as they land, and unmounts once
// the light develops.

import { memo, useEffect, useId, useRef, useState, type CSSProperties } from "react";
import {
  LEAD_PRESETS,
  MASK_SLACK,
  PaperFilter,
  StrokeLead,
  evalTiming,
  paced,
  type Pt,
} from "@/components/pencil";
import type { DappledSketchData } from "./sketch-geometry";

const PAPER_ORIGIN: Pt = { x: 0, y: 0 };
/** share of the drawing completed before the live light begins developing over it */
const DEVELOP_GATE = 0.84;
/** thirty steps a second under the paper filter reads smoothly as a hand drawing it */
const SKETCH_FPS = 30;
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
  const svgRef = useRef<SVGSVGElement>(null);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");

  // Mount layers in 3 small waves (limbs+branches -> leaves -> clusters+hatching)
  // well ahead of each layer's drawing start so initial SVG commit stays < 40 ms
  const totalLayers = sketch.layers.length;
  const [mountedLayers, setMountedLayers] = useState(() => (drawn ? totalLayers : Math.min(2, totalLayers)));

  const cbRef = useRef({ onReadyToDevelop, onDone });
  useEffect(() => {
    cbRef.current = { onReadyToDevelop, onDone };
  }, [onReadyToDevelop, onDone]);

  const ctrlRef = useRef<{ setActive: (on: boolean) => void; refreshDom: () => void } | null>(null);
  const activeInitRef = useRef(active);
  const leadStyle = LEAD_PRESETS.sketch;

  // Progressively mount later layers well before each starts so no SVG commit exceeds 50 ms
  useEffect(() => {
    if (drawn || totalLayers <= 2) return;
    const timers: number[] = [];
    for (let next = 3; next <= totalLayers; next++) {
      timers.push(
        window.setTimeout(() => setMountedLayers((n) => Math.max(n, next)), 180 + (next - 3) * 140),
      );
    }
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [drawn, totalLayers]);

  // Inform the imperative animator whenever another wave of layers enters the DOM
  useEffect(() => {
    ctrlRef.current?.refreshDom();
  }, [mountedLayers]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (drawn || reduce) {
      svg.querySelectorAll<SVGGElement>("g[data-sg]").forEach((g) => {
        g.style.display = "";
        g.removeAttribute("mask");
      });
      svg.querySelectorAll<SVGPathElement>("mask path[data-step]").forEach((el) => {
        el.removeAttribute("stroke-dasharray");
        el.removeAttribute("stroke-opacity");
      });
      cbRef.current.onReadyToDevelop?.();
      cbRef.current.onDone?.();
      ctrlRef.current = null;
      return;
    }

    type Slot = {
      key: string;
      item: DappledSketchData["layers"][number]["items"][number];
      path: SVGPathElement | null;
      group: SVGGElement | null;
      shown: boolean;
      done: boolean;
    };
    const slots: Slot[] = [];
    const byKey = new Map<string, Slot>();
    sketch.layers.forEach((layer, li) => {
      layer.items.forEach((item, si) => {
        const key = `${li}_${si}`;
        const slot: Slot = { key, item, path: null, group: null, shown: false, done: false };
        slots.push(slot);
        byKey.set(key, slot);
      });
    });

    const bindDom = () => {
      svg.querySelectorAll<SVGPathElement>("mask path[data-step]").forEach((el) => {
        const key = el.dataset.step;
        if (!key) return;
        const slot = byKey.get(key);
        if (!slot || slot.path === el) return;
        slot.path = el;
        if (slot.done) {
          el.removeAttribute("stroke-dasharray");
          el.removeAttribute("stroke-opacity");
        } else {
          el.setAttribute("stroke-dasharray", "0 2");
          el.setAttribute("stroke-opacity", "0");
        }
      });
      svg.querySelectorAll<SVGGElement>("g[data-sg]").forEach((g) => {
        const key = g.dataset.sg;
        if (!key) return;
        const slot = byKey.get(key);
        if (!slot || slot.group === g) return;
        slot.group = g;
        if (slot.done) {
          g.style.display = "";
          g.removeAttribute("mask");
        } else if (!slot.shown) {
          g.setAttribute("mask", `url(#${uid}m${key})`);
          g.style.display = "none";
        }
      });
    };
    bindDom();

    let elapsed = 0;
    let lastNow = 0;
    let stop: (() => void) | null = null;
    let finished = false;
    let stopped = false;
    let firedGate = false;
    let isActive = activeInitRef.current;

    const stopRun = () => {
      stop?.();
      stop = null;
    };

    const tick = (now: number) => {
      if (stopped || finished || !isActive || document.hidden) {
        stop = null;
        return false;
      }
      const dt = lastNow ? Math.min(64, Math.max(0, now - lastNow)) : 0;
      lastNow = now;
      elapsed += dt;

      let busy = false;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (slot.done) continue;
        const step = slot.item.step;
        if (elapsed < step.at) {
          busy = true;
          continue;
        }
        const path = slot.path;
        const group = slot.group;
        if (!path || !group) {
          busy = true;
          continue;
        }
        const u = clamp01((elapsed - step.at) / Math.max(step.dur, 1));
        if (u < 1) {
          busy = true;
          if (!slot.shown) {
            slot.shown = true;
            group.style.display = "";
            path.removeAttribute("stroke-opacity");
          }
          const k = evalTiming(slot.item.stroke.timing, u);
          path.setAttribute("stroke-dasharray", `${k} 2`);
        } else {
          slot.done = true;
          if (!slot.shown) {
            slot.shown = true;
            group.style.display = "";
          }
          group.removeAttribute("mask");
          path.removeAttribute("stroke-opacity");
          path.removeAttribute("stroke-dasharray");
        }
      }

      if (!firedGate && elapsed / Math.max(sketch.totalDuration, 1) >= DEVELOP_GATE) {
        firedGate = true;
        cbRef.current.onReadyToDevelop?.();
      }

      if (!busy) {
        finished = true;
        stop = null;
        if (!firedGate) {
          firedGate = true;
          cbRef.current.onReadyToDevelop?.();
        }
        cbRef.current.onDone?.();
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
      refreshDom: bindDom,
    };

    document.addEventListener("visibilitychange", syncRun);
    syncRun();

    return () => {
      stopped = true;
      ctrlRef.current = null;
      stopRun();
      document.removeEventListener("visibilitychange", syncRun);
    };
  }, [sketch, drawn, uid]);

  useEffect(() => {
    activeInitRef.current = active;
    ctrlRef.current?.setActive(active);
  }, [active]);

  const hidden = !drawn;
  const w = sketch.width;
  const h = sketch.height;
  const visibleLayers = drawn ? sketch.layers : sketch.layers.slice(0, mountedLayers);

  return (
    <svg
      ref={svgRef}
      aria-hidden
      focusable="false"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className={`pointer-events-none absolute inset-0 h-full w-full ${className}`}
      style={{ mixBlendMode: "multiply", ...style }}
    >
      <defs>
        {visibleLayers.map((layer, li) => (
          <LayerDefs key={layer.id} layer={layer} li={li} uid={uid} ink={sketch.ink} hidden={hidden} />
        ))}
      </defs>

      {visibleLayers.map((layer, li) => (
        <LayerGroup key={layer.id} layer={layer} li={li} uid={uid} ink={sketch.ink} leadStyle={leadStyle} hidden={hidden} />
      ))}
    </svg>
  );
});

const LayerDefs = memo(function LayerDefs({
  layer,
  li,
  uid,
  ink,
  hidden,
}: {
  layer: DappledSketchData["layers"][number];
  li: number;
  uid: string;
  ink: string;
  hidden: boolean;
}) {
  return (
    <>
      <PaperFilter
        id={`${uid}${layer.id}`}
        box={layer.box}
        preset="sketch"
        tooth={layer.tooth}
        ink={ink}
        paperOrigin={PAPER_ORIGIN}
      />
      {layer.items.map((item, si) => (
        <mask
          key={si}
          id={`${uid}m${li}_${si}`}
          maskUnits="userSpaceOnUse"
          x={item.box.x}
          y={item.box.y}
          width={item.box.w}
          height={item.box.h}
        >
          <path
            data-step={`${li}_${si}`}
            d={item.stroke.spine}
            fill="none"
            stroke="#fff"
            strokeWidth={item.stroke.width + MASK_SLACK}
            strokeLinecap="round"
            strokeLinejoin="round"
            pathLength={1}
            strokeDasharray={hidden ? "0 2" : undefined}
            strokeOpacity={hidden ? 0 : undefined}
          />
        </mask>
      ))}
    </>
  );
});

const LayerGroup = memo(function LayerGroup({
  layer,
  li,
  uid,
  ink,
  leadStyle,
  hidden,
}: {
  layer: DappledSketchData["layers"][number];
  li: number;
  uid: string;
  ink: string;
  leadStyle: (typeof LEAD_PRESETS)["sketch"];
  hidden: boolean;
}) {
  return (
    <g filter={`url(#${uid}${layer.id})`} fill={ink} style={{ mixBlendMode: "multiply" }}>
      {layer.items.map((item, si) => (
        <g
          key={si}
          data-sg={`${li}_${si}`}
          mask={hidden ? `url(#${uid}m${li}_${si})` : undefined}
          style={hidden ? { display: "none" } : undefined}
        >
          <StrokeLead stroke={item.stroke} style={leadStyle} />
        </g>
      ))}
    </g>
  );
});
