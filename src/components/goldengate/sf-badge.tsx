"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { formatSfTime, type PlaceWeather, type WeatherKind } from "@/lib/weather";
import { sunPosition } from "./astro";
import type { Clock } from "./scene3d/clock";

export type SfBadgeProps = {
  /** a live report, or a ?wx= preview. Null when there is none: then the badge only tells the time */
  weather: PlaceWeather | null;
  /** true once the live photograph begins developing over the pencil sketch */
  visible: boolean;
  /** true while the scene is in the viewport (pauses clock ticker & closes popover off-screen) */
  active: boolean;
  /** synchronized with the WebGL scene clock (?at= and ?speed=) */
  clock: Clock;
  /** Date.now() anchor paired with clock.at */
  clockOrigin: number;
  /** incremented when scrolled off-screen or replaying sketch to reset pinned popover */
  resetEpoch: number;
  /** notify parent when pointer enters/leaves the badge so eye-focus settles cleanly */
  onBadgeHover?: (hovering: boolean) => void;
};

function formatSfZone(ms: number): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      timeZoneName: "short",
    }).formatToParts(new Date(ms));
    return (parts.find((p) => p.type === "timeZoneName")?.value ?? "pst").toLowerCase();
  } catch {
    return "pst";
  }
}

function formatVis(mi: number): string {
  if (mi >= 10) return `${Math.round(mi)} mi`;
  return `${Math.max(0.1, Math.round(mi * 10) / 10).toFixed(1)} mi`;
}

/** "7:30 pm" with steady digits and a tight colon (this face's tabular figures come with a digit-wide colon) */
function ClockText({ time }: { time: string }) {
  const [hour, rest] = time.split(":");
  return (
    <span>
      {hour}
      <span className="normal-nums">:</span>
      {rest}
    </span>
  );
}

function WeatherGlyph({ kind, isDay, size = 13.5 }: { kind: WeatherKind; isDay: boolean; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.35,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    focusable: false,
    className: "shrink-0 self-center",
  };

  if (kind === "clear") {
    if (!isDay) {
      return (
        <svg {...common}>
          <path d="M12.6 9.8A5.2 5.2 0 0 1 6.2 3.4a5.2 5.2 0 1 0 6.4 6.4Z" />
        </svg>
      );
    }
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="2.9" />
        <path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1" />
      </svg>
    );
  }

  if (kind === "partly-cloudy") {
    if (!isDay) {
      return (
        <svg {...common}>
          <path d="M9.6 3.1a3.2 3.2 0 0 0 3.3 3.3 3.2 3.2 0 0 1-1.6 1.2" />
          <path d="M5.1 12.8h6.2a2.4 2.4 0 0 0 .3-4.78 3.2 3.2 0 0 0-6.12-.72A2.2 2.2 0 0 0 5.1 12.8Z" />
        </svg>
      );
    }
    return (
      <svg {...common}>
        <path d="M10.4 2.2v1M13.8 5.6h-1M12.8 3.2l-.7.7M8 3.2l.7.7" />
        <path d="M8.8 6.4a2 2 0 1 1 3.3 1.5" />
        <path d="M4.6 12.8h6.2a2.3 2.3 0 0 0 .3-4.58 3.1 3.1 0 0 0-5.94-.64A2.15 2.15 0 0 0 4.6 12.8Z" />
      </svg>
    );
  }

  if (kind === "cloudy") {
    return (
      <svg {...common}>
        <path d="M4.6 12.2h6.8a2.5 2.5 0 0 0 .35-4.97 3.55 3.55 0 0 0-6.8-.78A2.35 2.35 0 0 0 4.6 12.2Z" />
      </svg>
    );
  }

  if (kind === "fog") {
    return (
      <svg {...common}>
        <path d="M2.6 5.2h8.6M4.8 8h8.6M2.6 10.8h9.2" />
      </svg>
    );
  }

  if (kind === "drizzle") {
    return (
      <svg {...common}>
        <path d="M4.6 9.8h6.7a2.25 2.25 0 0 0 .3-4.48 3.2 3.2 0 0 0-6.14-.72A2.1 2.1 0 0 0 4.6 9.8Z" />
        <path d="M6.2 12.2l-.4 1.2M10.0 12.2l-.4 1.2" />
      </svg>
    );
  }

  if (kind === "rain") {
    return (
      <svg {...common}>
        <path d="M4.5 9.4h6.8a2.25 2.25 0 0 0 .3-4.48 3.2 3.2 0 0 0-6.14-.72A2.1 2.1 0 0 0 4.5 9.4Z" />
        <path d="M5.5 11.6l-.7 2.1M8.3 11.6l-.7 2.1M11.1 11.6l-.7 2.1" />
      </svg>
    );
  }

  if (kind === "storm") {
    return (
      <svg {...common}>
        <path d="M4.4 9.2h1.2M10.8 9.2h.6a2.2 2.2 0 0 0 .3-4.38 3.15 3.15 0 0 0-6.05-.7A2.05 2.05 0 0 0 4.4 9.2" />
        <path d="M8.7 7.6 6.8 10.7h2.1l-.9 3.1 2.5-3.6H8.4l.3-2.6Z" />
      </svg>
    );
  }

  // snow: delicate 6-point crystal
  return (
    <svg {...common}>
      <path d="M8 2.1v11.8M2.9 5.05l10.2 5.9M13.1 5.05l-10.2 5.9" />
      <path d="M6.7 3.3 8 4.4l1.3-1.1M6.7 12.7 8 11.6l1.3 1.1" />
    </svg>
  );
}

/**
 * Whisper-minimal bottom-right live San Francisco weather & time glass pill on
 * the developed Golden Gate photograph, with a frosted weather card on hover,
 * focus, or click. Without a report it is SF's clock and nothing else. Zero
 * timers off-screen or while frozen (?speed=0).
 */
export function SfBadge({ weather, visible, active, clock, clockOrigin, resetEpoch, onBadgeHover }: SfBadgeProps) {
  const [pinnedEpoch, setPinnedEpoch] = useState(-1);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  const pinned = pinnedEpoch === resetEpoch;
  const open = visible && active && (pinned || hovered || focused);
  const simMs = clock.at > 0 ? clock.at + elapsedMs * clock.speed : 0;

  // read SF's clock the moment the pill can be seen, then as each minute turns, ONLY while visible, on-screen, and running
  useEffect(() => {
    if (!visible || !active || clock.speed === 0 || clock.at <= 0) return;

    let timer = 0;
    const tick = () => {
      const elapsed = Date.now() - clockOrigin; // (below zero if the computer's clock is set back: the scene follows it too)
      setElapsedMs(elapsed);
      const toNextMinute = (60_000 - ((clock.at + elapsed * clock.speed) % 60_000)) / clock.speed + 50;
      // (never more than half a minute ahead: a timer stops while a laptop sleeps, and would wake up late)
      timer = window.setTimeout(tick, clock.speed > 1 ? 15_000 : Math.min(toNextMinute, 30_000));
    };
    const start = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(tick, 0);
    };
    start();
    document.addEventListener("visibilitychange", start);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", start);
    };
  }, [visible, active, clock.at, clock.speed, clockOrigin]);

  // a report that arrives (or runs out) while the pill is showing changes its width: the new shape fades in,
  // as the pill first did, instead of jumping
  const hasWeather = weather !== null;
  const hadWeather = useRef(hasWeather);
  useLayoutEffect(() => {
    if (hadWeather.current === hasWeather) return;
    hadWeather.current = hasWeather;
    if (!visible || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    rootRef.current?.animate({ opacity: [0, 1] }, { duration: 700, easing: "ease-out" });
  }, [hasWeather, visible]);

  // Escape & outside pointerdown dismissal
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // (first: the pill opens the card when it takes keyboard focus, and Escape has the last word)
      if (rootRef.current?.contains(document.activeElement) && document.activeElement !== btnRef.current) {
        btnRef.current?.focus();
      }
      setPinnedEpoch(-1);
      setHovered(false);
      setFocused(false);
    };
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setPinnedEpoch(-1);
        setHovered(false);
        setFocused(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  const timeStr = visible && simMs > 0 ? formatSfTime(simMs) : "";
  const zoneStr = visible && simMs > 0 ? formatSfZone(simMs) : "pst";
  const isDay = simMs > 0 ? sunPosition(simMs).alt > -1 : (weather?.isDay ?? true);
  const conditionLabel = weather?.kind === "clear" ? (isDay ? "clear" : "clear night") : weather?.label;

  return (
    <div
      ref={rootRef}
      data-sf-badge=""
      data-open={open || undefined}
      inert={!visible}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerEnter={(e) => {
        onBadgeHover?.(true);
        if (e.pointerType !== "touch") setHovered(true);
      }}
      onPointerLeave={() => {
        onBadgeHover?.(false);
        setHovered(false);
      }}
      onBlur={(e) => {
        if (!rootRef.current?.contains(e.relatedTarget as Node | null)) {
          setFocused(false);
          setPinnedEpoch(-1);
        }
      }}
      className={`absolute bottom-2 right-2 isolate z-10 transition-opacity duration-700 ease-out sm:bottom-4 sm:right-4 print:hidden ${
        visible ? "opacity-100" : "pointer-events-none opacity-0"
      }`}
    >
      {/* whisper-minimal resting translucent glass pill */}
      <button
        ref={btnRef}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={
          weather
            ? `San Francisco weather: ${conditionLabel}, ${weather.tempF} degrees Fahrenheit, ${timeStr}`
            : `San Francisco time: ${timeStr}`
        }
        onClick={(e) => {
          e.stopPropagation();
          setFocused(false);
          if (pinned) {
            setPinnedEpoch(-1);
            setHovered(false);
          } else {
            setPinnedEpoch(resetEpoch);
          }
        }}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) setFocused(true);
        }}
        // (z: above the open card's shadow)
        className="relative z-[1] inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-zinc-950/32 px-2.5 py-1 text-[12px] leading-4 text-white/95 shadow-[0_0_0_1px_rgb(255_255_255/0.14),0_6px_20px_-6px_rgb(0_0_0/0.35)] backdrop-blur-md transition-[background-color,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] after:absolute after:-inset-1.5 after:content-[''] hover:bg-zinc-950/46 motion-safe:active:scale-[0.97] focus-visible:shadow-[0_0_0_4px_rgb(255_255_255/0.88)] focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-zinc-900"
      >
        {weather && <WeatherGlyph kind={weather.kind} isDay={isDay} size={13.5} />}
        <span className="tabular-nums">
          {weather && <span>{weather.tempF}°</span>}
          {timeStr && (
            <>
              {weather && (
                <span aria-hidden className="mx-1 text-white/50">
                  ·
                </span>
              )}
              <ClockText time={timeStr} />
              <span className="ml-1 text-white/70">sf</span>
            </>
          )}
        </span>
      </button>

      {/* expandable frosted weather card growing cleanly upward from bottom-right pill. After it in the DOM, so
          Tab goes from the pill to the credit; the strip under the card bridges the gap, so the pointer can too */}
      <div
        id={id}
        role="region"
        aria-label={weather ? "San Francisco live weather details" : "San Francisco local time"}
        inert={!open}
        className={`absolute bottom-full right-0 mb-2 w-[216px] max-w-[calc(100vw-1.5rem)] origin-bottom-right rounded-xl bg-zinc-950/76 px-3.5 py-2.5 text-white/95 shadow-[0_0_0_1px_rgb(255_255_255/0.14),0_16px_38px_-12px_rgb(0_0_0/0.55)] backdrop-blur-xl transition-[opacity,transform,filter] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] before:absolute before:inset-x-0 before:top-full before:h-2 before:content-[''] ${
          open
            ? "translate-y-0 scale-100 opacity-100 blur-0"
            : "pointer-events-none translate-y-1 scale-[0.95] opacity-0 blur-[2px]"
        }`}
      >
        {/* top line: live dot + san francisco + exact SF time with zone */}
        <div className="flex items-center justify-between gap-2 text-[11px] leading-4">
          <span className="inline-flex items-center gap-1.5 font-medium tracking-[0.01em] text-white/90">
            <span
              aria-hidden
              className={`size-[6px] rounded-full ${
                weather?.live
                  ? "bg-emerald-400/85 shadow-[0_0_6px_rgb(52_211_153/0.65)]"
                  : "bg-white/40"
              }`}
            />
            <span>san francisco</span>
          </span>
          <span className="tabular-nums text-white/60">
            {timeStr && (
              <>
                <ClockText time={timeStr} /> {zoneStr}
              </>
            )}
          </span>
        </div>

        {weather && (
          <>
            {/* middle line: condition icon + label + temp F (C) */}
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <span className="inline-flex items-baseline gap-1.5 text-[13px] leading-5 text-white/95">
                <WeatherGlyph kind={weather.kind} isDay={isDay} size={14} />
                <span>{conditionLabel}</span>
              </span>
              <span className="shrink-0 tabular-nums">
                <span className="text-[13px] font-medium text-white">{weather.tempF}°f</span>
                <span className="ml-1 text-[11px] text-white/55">({weather.tempC}°c)</span>
              </span>
            </div>

            {/* bottom micro-meta line: wind + visibility */}
            <div className="mt-1.5 flex items-center gap-1.5 border-t border-white/10 pt-1.5 text-[11px] leading-4 text-white/65">
              <span>
                wind {weather.windMph} mph {weather.windDir}
              </span>
              <span aria-hidden className="text-white/35">
                ·
              </span>
              <span>vis {formatVis(weather.visibilityMi)}</span>
            </div>
          </>
        )}

        {/* where the scene comes from: usgs terrain and imagery, openstreetmap buildings (odbl asks for this) */}
        <div className="mt-1.5 text-[10px] leading-[14px] text-white/60">
          terrain usgs ·{" "}
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noreferrer"
            className="rounded-[2px] underline decoration-white/40 underline-offset-2 transition-colors hover:text-white/90 focus-visible:outline-white/85"
          >
            © openstreetmap
          </a>
        </div>
      </div>
    </div>
  );
}
