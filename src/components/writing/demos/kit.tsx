"use client";

import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import k from "./kit.module.css";

// The kit every demo in a post is built from: a framed stage, a bar of
// controls under it (or tabs over it), a caption, and a loop that only runs
// while the demo is on screen.

export function DemoFrame({
  children, controls, tabs, caption, wide = false, bench = false, height, onReplay, label, stageStyle, stageRef,
}: {
  children: ReactNode;
  controls?: ReactNode;
  tabs?: ReactNode;
  caption?: ReactNode;
  wide?: boolean;
  /** a faint dot grid under the stage */
  bench?: boolean;
  height?: number | string;
  onReplay?: () => void;
  /** names the stage for screen readers */
  label?: string;
  stageStyle?: CSSProperties;
  stageRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <figure data-block="" data-wide={wide ? "" : undefined} className={k.frame}>
      <div className={k.card}>
        {tabs ? <div className={`${k.bar} ${k.top}`}>{tabs}</div> : null}
        <div
          ref={stageRef}
          className={`${k.stage} ${bench ? k.bench : ""}`}
          style={{ height, ...stageStyle }}
          role={label ? "group" : undefined}
          aria-label={label}
        >
          {children}
          {onReplay ? (
            <button type="button" className={k.replay} onClick={onReplay} aria-label="Replay">
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
            </button>
          ) : null}
        </div>
        {controls ? <div className={k.bar}>{controls}</div> : null}
      </div>
      {caption ? <figcaption className={k.caption}>{caption}</figcaption> : null}
    </figure>
  );
}

export function Range({
  label, value, min, max, step = 1, onChange, format = (v) => String(v), style,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  style?: CSSProperties;
}) {
  const p = ((value - min) / (max - min)) * 100;
  return (
    <label className={k.range} style={style}>
      <span className={k.rangeHead}>
        <span>{label}</span>
        <output>{format(value)}</output>
      </span>
      <input
        type="range"
        className={k.input}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ "--p": `${p}%` } as CSSProperties}
        aria-valuetext={format(value)}
      />
    </label>
  );
}

/** a row of choices with one plate that slides to the chosen one */
export function Segmented<T extends string>({
  options, value, onChange, label, style,
}: {
  options: { id: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  style?: CSSProperties;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [plate, setPlate] = useState<{ x: number; w: number } | null>(null);

  const measure = useCallback(() => {
    const el = wrap.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (el) setPlate({ x: el.offsetLeft, w: el.offsetWidth });
  }, []);
  useLayoutEffect(measure, [measure, value]);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const move = (dir: number) => {
    const i = options.findIndex((o) => o.id === value);
    const next = options[(i + dir + options.length) % options.length];
    onChange(next.id);
    wrap.current?.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus();
  };

  return (
    <div ref={wrap} role="radiogroup" aria-label={label} className={k.seg} style={style}>
      {plate ? <span aria-hidden="true" className={k.segPlate} style={{ width: plate.w, transform: `translateX(${plate.x}px)` }} /> : null}
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          data-id={o.id}
          aria-checked={o.id === value}
          tabIndex={o.id === value ? 0 : -1}
          className={k.segBtn}
          onClick={() => onChange(o.id)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); move(1); }
            if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); move(-1); }
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** a pill button; give it `pressed` and it becomes a toggle */
export function Pill({ children, onClick, pressed, label }: { children: ReactNode; onClick: () => void; pressed?: boolean; label?: string }) {
  return (
    <button type="button" className={k.pill} onClick={onClick} aria-pressed={pressed} aria-label={label}>
      {children}
    </button>
  );
}

/** mono numbers in the stage's top-left corner */
export function Readout({ children }: { children: ReactNode }) {
  return <div className={k.readout} aria-hidden="true">{children}</div>;
}
export const hot = k.hot;

// ---- hooks -----------------------------------------------------------------------------------

export function useReducedMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const m = matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduce(m.matches);
    sync();
    m.addEventListener("change", sync);
    return () => m.removeEventListener("change", sync);
  }, []);
  return reduce;
}

/** whether the element is within `margin` of the viewport */
export function useNear<T extends Element>(ref: React.RefObject<T | null>, margin = "0px") {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: margin });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, margin]);
  return near;
}

/**
 * A requestAnimationFrame loop that only runs while `ref` is on screen and the
 * tab is visible. `tick(dt, now)` returns whether it wants another frame; when
 * it says no, the loop sleeps until `wake()`.
 */
export function useLoop<T extends Element>(ref: React.RefObject<T | null>, tick: (dt: number, now: number) => boolean) {
  const fn = useRef(tick);
  const kick = useRef<() => void>(() => {});
  useEffect(() => { fn.current = tick; });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0, last = 0, visible = false, awake = true;
    const frame = (now: number) => {
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0);
      last = now;
      awake = fn.current(dt, now);
      raf = awake && visible && !document.hidden ? requestAnimationFrame(frame) : 0;
    };
    const sync = () => {
      if (visible && awake && !document.hidden) { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } }
      else if (raf) { cancelAnimationFrame(raf); raf = 0; }
    };
    kick.current = () => { awake = true; sync(); };
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }, { rootMargin: "60px" });
    io.observe(el);
    document.addEventListener("visibilitychange", sync);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", sync);
      cancelAnimationFrame(raf);
      kick.current = () => {};
    };
  }, [ref]);

  return useCallback(() => kick.current(), []);
}

/**
 * A canvas sized to its box at the device's pixel ratio; draw in CSS pixels.
 * `version` changes on every resize, so a demo can redraw in an effect.
 */
export function useCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  const size = useRef({ w: 1, h: 1, dpr: 1 });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const fit = () => {
      const r = c.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
      size.current = { w: r.width, h: r.height, dpr };
      c.width = Math.max(1, Math.round(r.width * dpr));
      c.height = Math.max(1, Math.round(r.height * dpr));
      setVersion((v) => v + 1);
    };
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    return () => ro.disconnect();
  }, []);
  /** the 2d context, scaled so 1 unit is 1 CSS pixel */
  const ctx = useCallback(() => {
    const c = ref.current?.getContext("2d");
    if (!c) return null;
    const { dpr } = size.current;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    return c;
  }, []);
  return { ref, size, ctx, version };
}
