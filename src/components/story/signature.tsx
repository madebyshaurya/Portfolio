"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PencilHandwriting, PencilStrokes, freshSeed, signatureStrokes } from "@/components/pencil";

const FADE_MS = 160;
const INITIAL_DELAY_MS = 220;
const RESIGN_DELAY_MS = 10;

function nextDistinctSeed(prev: number): number {
  let next = freshSeed();
  if (next === prev) next = ((prev + 0x9e3779b9) >>> 0) || 1;
  return next;
}

/**
 * His name at the end of the story, signed in connected pencil strokes as it
 * comes into view, uniquely on every visit. Clicking or activating the
 * signature dissolves the graphite softly and re-signs live with a fresh hand
 * seed (or swaps immediately under prefers-reduced-motion).
 */
export function Signature({ name, size = 40 }: { name: string; size?: number }) {
  const box = useRef<HTMLParagraphElement>(null);
  const fadeTimer = useRef(0);
  const [phase, setPhase] = useState<"text" | "waiting" | "writing">("text");
  const [signing, setSigning] = useState(() => ({
    seed: typeof window === "undefined" ? 1937 : freshSeed(),
    key: 0,
    delay: INITIAL_DELAY_MS,
  }));
  const [fading, setFading] = useState(false);
  const [reduced, setReduced] = useState(false);
  const isShaurya = name.trim().toLowerCase() === "shaurya";

  const sig = useMemo(
    () => (isShaurya && phase === "writing" ? signatureStrokes({ size, seed: signing.seed, delay: signing.delay }) : null),
    [isShaurya, phase, size, signing.seed, signing.delay],
  );

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onMotion = () => setReduced(mq.matches);
    mq.addEventListener("change", onMotion);

    setPhase("waiting");
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        io.disconnect();
        setPhase("writing");
      },
      { rootMargin: "0px 0px -12% 0px", threshold: 1 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      mq.removeEventListener("change", onMotion);
      window.clearTimeout(fadeTimer.current);
    };
  }, []);

  const resign = useCallback(() => {
    window.clearTimeout(fadeTimer.current);
    const isReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (isReduced) {
      setReduced(true);
      setFading(false);
      setSigning((prev) => ({
        seed: nextDistinctSeed(prev.seed),
        key: prev.key + 1,
        delay: 0,
      }));
      return;
    }

    setFading(true);
    fadeTimer.current = window.setTimeout(() => {
      fadeTimer.current = 0;
      setSigning((prev) => ({
        seed: nextDistinctSeed(prev.seed),
        key: prev.key + 1,
        delay: RESIGN_DELAY_MS,
      }));
      setFading(false);
    }, FADE_MS);
  }, []);

  return (
    <p ref={box} className="relative mt-8 h-[56px]">
      {phase === "text" && (
        <span className="absolute left-0 top-0 -rotate-2 font-hand text-[38px] leading-none text-[#343230]">{name}</span>
      )}
      {phase === "writing" && (sig || !isShaurya) && (
        <button
          type="button"
          aria-label={`${name} — sign again`}
          onClick={resign}
          className="absolute -left-2 -top-2 block cursor-pointer appearance-none rounded-[2px] border-0 bg-transparent p-0 transition-[filter,transform] duration-200 hover:brightness-[0.65] active:scale-[0.985] focus-visible:py-0! focus-visible:outline-[1.5px]! focus-visible:outline-offset-4! focus-visible:outline-zinc-900!"
        >
          <span
            className="block"
            style={{
              opacity: fading ? 0 : 1,
              transition: fading ? `opacity ${FADE_MS}ms ease-out` : "none",
            }}
          >
            {sig ? (
              <PencilStrokes
                key={signing.key}
                strokes={sig.strokes}
                steps={sig.steps}
                viewBox={sig.box}
                preset="handwriting"
                draw={!reduced}
                drawn={reduced}
                multiplyStrokes
                style={{ width: sig.box.w, height: sig.box.h, display: "block" }}
              />
            ) : (
              <PencilHandwriting
                key={signing.key}
                text={name}
                size={size}
                seed={signing.seed}
                tilt={-3}
                delay={signing.delay}
                draw={!reduced}
                drawn={reduced}
              />
            )}
          </span>
        </button>
      )}
      {phase === "waiting" && <span className="sr-only">{name}</span>}
    </p>
  );
}
