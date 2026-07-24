"use client";

import { useEffect, useState } from "react";

/**
 * Live GitHub star count for SpendSmart, served from the cached
 * /api/github-stars route. Falls back to `fallback` until it loads
 * (or if the fetch fails).
 */
export function useStars(fallback = 549) {
  const [stars, setStars] = useState<number>(fallback);

  useEffect(() => {
    let active = true;

    fetch("/api/github-stars")
      .then((r) => r.json())
      .then((data) => {
        if (active && typeof data?.stars === "number") {
          setStars(data.stars);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  return stars;
}
