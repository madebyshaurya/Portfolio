/**
 * One shared motion language so every transition on the site feels related.
 * Import these instead of hand-writing eases/durations per component.
 */

// Signature ease-out — the site's default curve for opacity/position tweens.
export const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1]

export const DURATION = {
  fast: 0.18,
  base: 0.3,
  slow: 0.5,
} as const

// Default spring for anything that should feel physical (previews, popovers).
export const SPRING = {
  type: "spring",
  stiffness: 220,
  damping: 30,
  mass: 0.9,
} as const

// Softer, slower spring for larger or more playful movements (tilt, lift).
export const SPRING_SOFT = {
  type: "spring",
  stiffness: 170,
  damping: 22,
} as const
