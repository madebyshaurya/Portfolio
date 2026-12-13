"use client";

import { useEffect, useRef } from "react";

/**
 * A hairline across the top of the window, in the accent, that fills as you
 * read through the element with id `target`. It writes the transform straight
 * to the element, once per frame at most, so reading never re-renders React.
 */
export function ReadingProgress({ target }: { target: string }) {
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = document.getElementById(target), line = bar.current;
    if (!el || !line) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      const span = r.height - window.innerHeight * 0.6;
      const p = span > 0 ? Math.min(1, Math.max(0, -r.top / span)) : 1;
      line.style.transform = `scaleX(${p})`;
      line.style.opacity = p > 0 && p < 1 ? "1" : p >= 1 ? "0.35" : "0";
    };
    const queue = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", queue);
      window.removeEventListener("resize", queue);
    };
  }, [target]);

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[2px]">
      <div
        ref={bar}
        className="h-full origin-left bg-[#ff5a1f] transition-opacity duration-300"
        style={{ transform: "scaleX(0)", opacity: 0 }}
      />
    </div>
  );
}
