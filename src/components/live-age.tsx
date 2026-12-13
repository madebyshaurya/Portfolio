"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

const BIRTHDAY = { year: 2011, month: 1, day: 5 }; // Feb 5, 2011
/** ~15 fps while the floating pill is open; 0 timers when closed */
const TICK_MS = 66;
/** minimum clearance from viewport edges when clamping the floating pill */
const EDGE_PAD = 12;

function years(now = new Date()): number {
  const had = now.getMonth() > BIRTHDAY.month || (now.getMonth() === BIRTHDAY.month && now.getDate() >= BIRTHDAY.day);
  return now.getFullYear() - BIRTHDAY.year - (had ? 0 : 1);
}

/** exact fractional age split into whole + fractional digits so the decimal point stays proportional */
function splitDecimalAge(now: Date, decimals: number): [whole: string, frac: string] {
  const y = years(now);
  const last = new Date(BIRTHDAY.year + y, BIRTHDAY.month, BIRTHDAY.day, 0, 0, 0, 0).getTime();
  const next = new Date(BIRTHDAY.year + y + 1, BIRTHDAY.month, BIRTHDAY.day, 0, 0, 0, 0).getTime();
  const frac = Math.max(0, Math.min(0.999999999, (now.getTime() - last) / (next - last)));
  const [w, f] = (y + frac).toFixed(decimals).split(".");
  return [w ?? String(y), f ?? ""];
}

/**
 * His age inline in the story: quiet whole years at rest with zero timers.
 * Hover, keyboard focus, or tap reveals a small paper pill right above it
 * showing his live ticking decimal age (static 4-decimal precision under
 * prefers-reduced-motion), stopping immediately as soon as it closes.
 */
export function LiveAge() {
  const [age, setAge] = useState<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [reduced, setReduced] = useState(false);

  const id = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const intRef = useRef<HTMLSpanElement>(null);
  const fracRef = useRef<HTMLSpanElement>(null);

  const open = hovered || focused || pinned;
  const whole = age ?? years();

  // hydration keeps the build's years, then the first frame remounts the text
  // with the reader's clock: react 19 won't patch suppressed text, hence the key
  useEffect(() => {
    const raf = requestAnimationFrame(() => setAge(years()));
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncReduced = () => setReduced(mq.matches);
    syncReduced();
    mq.addEventListener("change", syncReduced);
    return () => {
      cancelAnimationFrame(raf);
      mq.removeEventListener("change", syncReduced);
    };
  }, []);

  // write the exact age and clamp horizontally inside the viewport once on open
  useLayoutEffect(() => {
    if (!open) return;
    const [w, f] = splitDecimalAge(new Date(), reduced ? 4 : 8);
    if (intRef.current) intRef.current.textContent = w;
    if (fracRef.current) fracRef.current.textContent = f;
    const btn = btnRef.current;
    const anchor = anchorRef.current;
    const pill = pillRef.current;
    if (!btn || !anchor || !pill) return;
    const rect = btn.getBoundingClientRect();
    const half = pill.offsetWidth / 2;
    const center = rect.left + rect.width / 2;
    const vw = document.documentElement.clientWidth;
    let shift = 0;
    if (center - half < EDGE_PAD) shift = EDGE_PAD - (center - half);
    else if (center + half > vw - EDGE_PAD) shift = vw - EDGE_PAD - (center + half);
    anchor.style.setProperty("--age-shift", `${Math.round(shift)}px`);
  }, [open, reduced]);

  // tick directly into the text nodes only while open, visible, and motion is allowed
  useEffect(() => {
    if (!open) return;
    let timer = 0;
    const paint = () => {
      const [w, f] = splitDecimalAge(new Date(), reduced ? 4 : 8);
      if (intRef.current && intRef.current.textContent !== w) intRef.current.textContent = w;
      if (fracRef.current) fracRef.current.textContent = f;
    };
    const sync = () => {
      window.clearInterval(timer);
      timer = 0;
      if (reduced || document.hidden) return;
      paint();
      timer = window.setInterval(paint, TICK_MS);
    };
    sync();

    const closeAll = () => {
      setHovered(false);
      setFocused(false);
      setPinned(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeAll();
    };
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) closeAll();
    };
    const el = rootRef.current;
    const io = el
      ? new IntersectionObserver(([entry]) => {
          if (entry && !entry.isIntersecting) closeAll();
        })
      : null;
    if (el && io) io.observe(el);

    document.addEventListener("visibilitychange", sync);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      window.clearInterval(timer);
      io?.disconnect();
      document.removeEventListener("visibilitychange", sync);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open, reduced]);

  return (
    <span
      ref={rootRef}
      className="relative inline"
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") setHovered(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") setHovered(false);
      }}
    >
      <button
        ref={btnRef}
        type="button"
        data-live-age=""
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        aria-label={`${whole}, reveal exact age`}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
          setPinned(false);
        }}
        onClick={() => setPinned((p) => !p)}
        className={`inline cursor-pointer rounded-[2px] border-0 bg-transparent p-0 align-baseline font-[inherit] text-[inherit] leading-[inherit] text-inherit decoration-zinc-300/80 decoration-dotted decoration-[1px] underline-offset-[4px] transition-opacity duration-150 hover:underline active:opacity-70 ${
          open ? "underline" : ""
        }`}
      >
        <span key={age === null ? "first" : "live"} suppressHydrationWarning>
          {whole}
        </span>
      </button>
      <span
        ref={anchorRef}
        aria-hidden={!open}
        className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1.5 select-none"
        style={{ transform: "translateX(calc(-50% + var(--age-shift, 0px)))" }}
      >
        <span
          ref={pillRef}
          id={id}
          role="tooltip"
          className={`inline-flex items-baseline whitespace-nowrap rounded-md bg-white/95 px-2 py-1 text-[12px] leading-4 text-zinc-700 shadow-[0_0_0_1px_rgb(24_24_27/0.08),0_6px_18px_-6px_rgb(24_24_27/0.18)] transition-[opacity,transform,filter] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] origin-bottom ${
            open
              ? "translate-y-0 scale-100 opacity-100 blur-0 backdrop-blur-md"
              : "translate-y-1 scale-[0.94] opacity-0 blur-[2px]"
          }`}
        >
          <span className="font-medium text-zinc-800">
            <span ref={intRef} className="tabular-nums" />
            <span>.</span>
            <span ref={fracRef} className="tabular-nums" />
          </span>
          <span className="ml-1 text-zinc-400">{" "}yrs</span>
        </span>
      </span>
    </span>
  );
}
