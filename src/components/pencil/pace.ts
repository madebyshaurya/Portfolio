// The one-shot pencil animations (story marks, signature, the "?", the
// bridge sketch) re-rasterise filtered SVG on every frame they touch. Drawn
// at the display's rate that is 120 paper-filter passes a second on a ProMotion
// screen for no visible gain, so they run at a fixed, lower rate instead.

/**
 * Calls `frame(now)` on display frames, at most `fps` times a second, until it
 * returns false or the returned cancel is called. Between frames a timer sleeps
 * (waking a few ms before the next slot, then waiting for its vsync), so the
 * frames in between cost nothing at all.
 */
export function paced(fps: number, frame: (now: number) => boolean): () => void {
  const gap = 1000 / fps;
  let raf = 0;
  let timer = 0;
  let dead = false;
  const run = (now: number) => {
    raf = 0;
    if (dead || !frame(now)) return;
    timer = window.setTimeout(
      () => {
        timer = 0;
        if (!dead) raf = requestAnimationFrame(run);
      },
      Math.max(0, gap - 4 - (performance.now() - now)),
    );
  };
  raf = requestAnimationFrame(run);
  return () => {
    dead = true;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
  };
}
