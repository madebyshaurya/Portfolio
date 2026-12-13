"use client";

import { useEffect, useState } from "react";

const BIRTHDAY = { year: 2011, month: 1, day: 5 }; // Feb 5, 2011

function years(now = new Date()) {
  const had = now.getMonth() > BIRTHDAY.month || (now.getMonth() === BIRTHDAY.month && now.getDate() >= BIRTHDAY.day);
  return now.getFullYear() - BIRTHDAY.year - (had ? 0 : 1);
}

/** his age in whole years, by the reader's clock, so it ticks over on his birthday */
export function LiveAge() {
  const [age, setAge] = useState<number | null>(null);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setAge(years()));
    return () => cancelAnimationFrame(raf);
  }, []);
  // hydration keeps the build's years, then the first frame remounts this with
  // the client's: react 19 won't patch suppressed text, hence the key
  return (
    <span key={age === null ? "first" : "live"} suppressHydrationWarning>
      {age ?? years()}
    </span>
  );
}
