"use client";

// Shared graphite rendering and animation primitive. Draws any array of
// Stroke objects on the shared cotton-paper grain with multiply overlap
// buildup, and animates each stroke along its curvature-aware timing curve
// without React state updates per frame.

import { useEffect, useId, useMemo, useRef, type CSSProperties } from "react";
import { paced } from "./pace";
import { GRAPHITE_INK, LEAD_PRESETS, PaperFilter, type LeadStyle, type PencilPreset } from "./paper";
import { bboxOfStrokes, evalTiming, scheduleStrokes, type Box, type Pt, type Stroke, type StrokeTiming } from "./stroke";

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * px a reveal mask is wider than its stroke: enough to cover the outline's dust and the paper's nudge,
 * little enough that its round front puts the graphite within about a stroke's width of the pencil tip
 */
export const MASK_SLACK = 3;

/** one stroke's graphite paths: dry bevel bed, main deposit, directional streaks, and pressure core */
export function StrokeLead({ stroke, style, opacity = 1 }: { stroke: Stroke; style: LeadStyle; opacity?: number }) {
  const o = (v: number) => Math.min(1, v * stroke.tone * opacity);
  return (
    <>
      {stroke.bed && style.bed > 0 ? <path d={stroke.bed} fillOpacity={o(style.bed)} /> : null}
      <path d={stroke.d} fillOpacity={o(style.body)} />
      {stroke.grain.map((g, i) =>
        g && style.grain[i] > 0 ? <path key={i} d={g} fillOpacity={o(style.grain[i])} /> : null,
      )}
      {stroke.core && style.core > 0 ? <path d={stroke.core} fillOpacity={o(style.core)} /> : null}
    </>
  );
}

/**
 * Animates a set of mask `<path data-step>` elements along their strokes'
 * curvature-aware timing curves. Stops cleanly on completion or cancellation,
 * and pauses while the document tab is hidden.
 */
export function playStrokeMasks(
  svg: SVGSVGElement,
  strokes: readonly Stroke[],
  steps: readonly StrokeTiming[],
  opts?: {
    onProgress?: (fraction: number) => void;
    onDone?: () => void;
  },
): () => void {
  const paths = [...svg.querySelectorAll<SVGPathElement>("mask path[data-step]")];
  const doneFlags = new Uint8Array(paths.length);
  const totalDur = steps.reduce((m, s) => Math.max(m, s.at + s.dur), 1);
  let elapsed = 0;
  let lastNow = performance.now();

  return paced(45, (now) => {
    if (!document.hidden) {
      elapsed += Math.min(64, Math.max(0, now - lastNow));
    }
    lastNow = now;

    let busy = false;
    for (let i = 0; i < paths.length; i++) {
      if (doneFlags[i]) continue;
      const el = paths[i];
      const s = steps[i];
      if (!s) continue;
      if (elapsed < s.at) {
        busy = true;
        continue;
      }
      const u = clamp01((elapsed - s.at) / Math.max(s.dur, 1));
      const k = evalTiming(strokes[i]?.timing, u);
      if (u < 1) {
        busy = true;
        if (el.getAttribute("stroke-opacity") === "0") el.removeAttribute("stroke-opacity");
        el.setAttribute("stroke-dasharray", `${k} 2`);
      } else {
        doneFlags[i] = 1;
        if (el.getAttribute("stroke-opacity") === "0") el.removeAttribute("stroke-opacity");
        if (el.hasAttribute("stroke-dasharray")) el.removeAttribute("stroke-dasharray");
      }
    }

    opts?.onProgress?.(clamp01(elapsed / totalDur));

    if (busy) return true;
    for (const el of paths) {
      el.removeAttribute("stroke-dasharray");
      el.removeAttribute("stroke-opacity");
    }
    opts?.onProgress?.(1);
    opts?.onDone?.();
    return false;
  });
}

export function finishStrokeMasks(svg: SVGSVGElement) {
  svg.querySelectorAll("mask path[data-step]").forEach((el) => {
    el.removeAttribute("stroke-dasharray");
    el.removeAttribute("stroke-opacity");
  });
}

export function hideStrokeMasks(svg: SVGSVGElement) {
  svg.querySelectorAll("mask path[data-step]").forEach((el) => {
    el.setAttribute("stroke-dasharray", "0 2");
    el.setAttribute("stroke-opacity", "0");
  });
}

export type PencilStrokesProps = {
  /** graphite strokes to render, in drawing order */
  strokes: Stroke[];
  /** explicit SVG viewBox; defaults to a padded box around `strokes` */
  viewBox?: Box;
  /** paper-tooth and lead weight preset (default "mark") */
  preset?: PencilPreset;
  /** per-stroke timing schedule; auto-scheduled from lengths if omitted */
  steps?: StrokeTiming[];
  /** pause between auto-scheduled strokes in ms (default 55) */
  pause?: number;
  /** animate drawing when true (default true); when false and !drawn, stays hidden */
  draw?: boolean;
  /** render complete immediately with no animation (default false) */
  drawn?: boolean;
  /** called once all strokes finish drawing */
  onDone?: () => void;
  /** layer each stroke with mix-blend-mode: multiply so crossings darken naturally (default true) */
  multiplyStrokes?: boolean;
  /** shared paper origin in SVG user space (default { x: 0, y: 0 }) */
  paperOrigin?: Pt;
  /** ink colour override (default GRAPHITE_INK) */
  ink?: string;
  className?: string;
  style?: CSSProperties;
  "aria-hidden"?: boolean;
};

/**
 * Renders any set of graphite `Stroke`s as an SVG with page-locked cotton
 * paper tooth and optional hand-paced drawing animation. Respects
 * prefers-reduced-motion and pauses if the tab is hidden.
 */
export function PencilStrokes({
  strokes,
  viewBox,
  preset = "mark",
  steps,
  pause = 55,
  draw = true,
  drawn = false,
  onDone,
  multiplyStrokes = true,
  paperOrigin = { x: 0, y: 0 },
  ink = GRAPHITE_INK,
  className = "",
  style,
  "aria-hidden": ariaHidden = true,
}: PencilStrokesProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const box = useMemo(() => viewBox ?? bboxOfStrokes(strokes, 6), [viewBox, strokes]);
  const schedule = useMemo(() => steps ?? scheduleStrokes(strokes, { pause }), [steps, strokes, pause]);
  const leadStyle = LEAD_PRESETS[preset];

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !strokes.length) return;

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (drawn || reduce) {
      finishStrokeMasks(svg);
      if (draw || drawn) onDoneRef.current?.();
      return;
    }
    if (!draw) {
      hideStrokeMasks(svg);
      return;
    }
    hideStrokeMasks(svg);
    return playStrokeMasks(svg, strokes, schedule, {
      onDone: () => onDoneRef.current?.(),
    });
  }, [strokes, schedule, draw, drawn]);

  const hidden = !drawn;

  return (
    <svg
      ref={svgRef}
      aria-hidden={ariaHidden}
      focusable="false"
      viewBox={`${box.x} ${box.y} ${Math.max(1, box.w)} ${Math.max(1, box.h)}`}
      className={className}
      style={{ overflow: "visible", mixBlendMode: "multiply", ...style }}
    >
      <defs>
        <PaperFilter id={`${uid}f`} box={box} preset={preset} ink={ink} paperOrigin={paperOrigin} />
        {strokes.map((s, i) => (
          <mask
            key={i}
            id={`${uid}m${i}`}
            maskUnits="userSpaceOnUse"
            x={box.x}
            y={box.y}
            width={Math.max(1, box.w)}
            height={Math.max(1, box.h)}
          >
            <path
              data-step={i}
              d={s.spine}
              fill="none"
              stroke="#fff"
              strokeWidth={s.width + MASK_SLACK}
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={1}
              strokeDasharray={hidden ? "0 2" : undefined}
              strokeOpacity={hidden ? 0 : undefined}
            />
          </mask>
        ))}
      </defs>
      {/* masks outside each filtered stroke let Chromium cache the paper filter while animating */}
      {strokes.map((s, i) => (
        <g
          key={i}
          mask={`url(#${uid}m${i})`}
          style={multiplyStrokes ? { mixBlendMode: "multiply" } : undefined}
        >
          <g filter={`url(#${uid}f)`} fill={ink}>
            <StrokeLead stroke={s} style={leadStyle} />
          </g>
        </g>
      ))}
    </svg>
  );
}
