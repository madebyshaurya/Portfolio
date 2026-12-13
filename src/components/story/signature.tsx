"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PencilHandwriting, PencilStrokes, freshSeed, signatureStrokes } from "@/components/pencil";

/**
 * His name at the end of the story, signed in connected pencil strokes as it
 * comes into view, uniquely on every visit. The server sends the name as plain
 * text in the pencil hand so the line holds its place before JS arrives; once
 * mounted, "shaurya" writes itself as genuine cursive graphite paths with
 * natural ligatures, pen lifts, pressure weight, and multiply self-crossings.
 */
export function Signature({ name, size = 38 }: { name: string; size?: number }) {
  const box = useRef<HTMLParagraphElement>(null);
  const [phase, setPhase] = useState<"text" | "waiting" | "writing">("text");
  const [visitSeed] = useState(() => (typeof window === "undefined" ? 1937 : freshSeed()));
  const isShaurya = name.trim().toLowerCase() === "shaurya";

  const sig = useMemo(
    () => (isShaurya && phase === "writing" ? signatureStrokes({ size, seed: visitSeed, delay: 220 }) : null),
    [isShaurya, phase, size, visitSeed],
  );

  useEffect(() => {
    const el = box.current;
    if (!el) return;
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
    return () => io.disconnect();
  }, []);

  return (
    <p ref={box} className="relative mt-8 h-[56px]">
      {phase === "text" && (
        <span className="absolute left-0 top-0 -rotate-2 font-hand text-[38px] leading-none text-[#343230]">{name}</span>
      )}
      {phase === "writing" && sig && (
        <span role="img" aria-label={name} className="absolute -left-2 -top-2 block">
          <PencilStrokes
            strokes={sig.strokes}
            steps={sig.steps}
            viewBox={sig.box}
            preset="handwriting"
            draw
            multiplyStrokes
            style={{ width: sig.box.w, height: sig.box.h, display: "block" }}
          />
        </span>
      )}
      {phase === "writing" && !isShaurya && (
        <PencilHandwriting text={name} size={size} tilt={-3} delay={250} className="absolute -left-2 -top-2" />
      )}
      {phase === "waiting" && <span className="sr-only">{name}</span>}
    </p>
  );
}
