// The trees between the sun and the wall: seeded, procedural, the same on
// every load.
//
// Instead of wrapping patches of canopy, we grow a real boulevard row of mature
// trees outside the wall (~8.5 m street spacing in both directions): three
// distinct grown archetypes placed with varied scales, mirrors and gentle yaws
// so every hour of the year — from low winter mornings and afternoons through
// high June noon and evening golden hour to night under the street lamp — looks
// through connected limbs and leaf clusters without visible repetition. Every
// leaf sits on its petiole on a twig, every twig on a branch, every branch on
// a bough, every bough on a grounded trunk; nothing floats or wraps.
//
// Branches grow with living curvature (sweeping arches, sinuous wander, gentle
// droop along heavy limbs, phototropic upward tips, and smooth deflection
// well ahead of the house wall). Every element carries its chain of four 3D
// ancestor pivots (bough -> branch -> tertiary -> twig) so wind bends the whole
// hierarchy together and joints never separate.
//
// Leaf silhouettes are drawn once into a 4x2 atlas: Norway maple (common on
// Hamilton's older streets), littleleaf linden, and honey locust's pinnate
// fronds (three curved variants, 9-14 leaflet pairs).

export const STRIDE = 32; // floats per instance (8 vec4s), leaves and twigs alike

// instance layout (floats)
//  0..3  leaf: base.xyz, angle              twig: A.xyz, widthA
//  4..7  leaf: length, width, pitch, roll   twig: B.xyz, widthB
//  8..11 leaf: tile, curvature, stiff, 0    twig: order (0..5), 0, 0, 0
// 12..15 p0: primary bough pivot.xyz, seed  (seed == 0: rigid)
// 16..19 p1: secondary branch pivot.xyz, seed
// 20..23 p2: tertiary branch pivot.xyz, seed
// 24..27 p3: twig pivot.xyz, seed
// 28..31 wind torque for p0, p1, p2, p3

/** normalized atlas v coordinate of the blade sinus where the 3D petiole attaches (maple & linden) */
export const SINUS_V = 66 / 256;

/** four reference depths (metres from the wall) for the four occlusion channels */
export const DEPTHS: readonly [number, number, number, number] = [0.45, 1.35, 3.0, 6.4];

export type Species = "maple" | "linden" | "locust";

export type BoughPlan = {
  /** height above the trunk base (metres) where this bough forks off */
  attachH: number;
  /** initial 3D growth direction (will be normalised) */
  dir: V3;
  /** primary bough length, metres */
  length: number;
  /** diameter at the collar as a fraction of the trunk diameter */
  diamFrac: number;
  /** gentle gravity sag along mid-span (radians over length) */
  droop: number;
  /** phototropic upward lift toward the tip (radians over length) */
  lift: number;
  /** secondary branches along this bough (excluding terminal fork) */
  secondaries: number;
  /** foliage density multiplier (0..1) */
  density: number;
  /** vertical bias for secondary branches (-0.25..+0.25) */
  secElev?: number;
  /** leaf size scale on this bough */
  leafScale?: number;
  /** explicit RNG stream index so adding boughs never disturbs tuned neighbours */
  seedIdx?: number;
  /** share of this bough's leaves kept (0..1): thins it on its own random stream, so the
   * bough's form stays exactly as grown (changing `density` regrows it) */
  keep?: number;
};

export type LeaderPlan = {
  dir: V3;
  length: number;
  diamFrac: number;
  density: number;
  leafScale?: number;
};

export type TreeSpec = {
  /** deterministic RNG tag for this tree archetype */
  seedTag: number;
  /** reference setback out from the house wall (metres) used for gentle wall-avoidance steering */
  refZ: number;
  /** trunk lean vector (dx, dz per metre of rise) */
  lean: [number, number];
  /** trunk height to top of central leader, metres */
  trunkH: number;
  /** trunk diameter at ground, metres */
  trunkD: number;
  species: Species;
  leafSize: [number, number];
  boughs: BoughPlan[];
  /** optional pair of central-leader forks at the trunk top */
  leaders?: [LeaderPlan, LeaderPlan];
};

export type TreePlacement = {
  /** index into CanopySpec.templates */
  template: number;
  /** ground position in wall coordinates (x right, y up from wall centre, z out from wall) */
  base: V3;
  /** rotation about the vertical trunk axis (radians) */
  yaw: number;
  /** horizontal mirror (+1 normal, -1 mirrored across local x) */
  mirror: 1 | -1;
  /** uniform scale */
  scale: number;
  /** wind-phase offset so placements of the same template never sway in lockstep */
  seedOff: number;
  /** crown clearance (metres): the city prunes this tree's shoots back from the facade */
  clear?: number;
};

export type CanopySpec = {
  seed: number;
  /** wall centre height above ground (metres) */
  eye: number;
  templates: TreeSpec[];
  placements: TreePlacement[];
};

type V2 = [number, number];
type V3 = [number, number, number];
type Pivot = [number, number, number, number]; // x, y, z, seed (0 = inactive)

const NONE: Pivot = [0, 0, 0, 0];

/** Leonardo's pipe-model exponent: parent^p ~= sum(child^p) */
const LEONARDO = 2.1;

/** minimum distance from the house wall (metres): real limbs curve aside smoothly before brick */
const WALL_CLEAR = 0.42;

/** generous wind-sway + leaf-size margin added to each tree's cull box (metres) */
const WIND_PAD = 0.55;

// Archetype 0: hero mature Norway maple standing at (x = +3.9 m, z = 3.5 m).
// Original boughs #1-#7 (seedIdx 0..6) preserve the benchmark Dec 11:00 / Dec noon /
// Night diagonal limb and leaf clusters; bough #11 drops gracefully to window height
// for morning open sky-shade and Jun 07:00 without obscuring Dec 11:00; bough #12 and
// the tall front leader reach into high June 13:00 sun; upper-left boughs #8-#9 stay
// airy for June 15:00 clearings and soft round sun coins.
const MAPLE_HERO_BOUGHS: BoughPlan[] = [
  // 1. hero right-entering arching bough: frames Dec 11:00, Dec noon, Night lamp, and Oct afternoon
  { attachH: 2.48, dir: [-0.76, 0.16, -0.63], length: 5.1, diamFrac: 0.29, droop: 0.36, lift: 0.32, secondaries: 4, density: 0.72, secElev: -0.04, seedIdx: 1, keep: 0.72 },
  // 2. crisp near-right arching bough: Dec 11:00, Dec noon/Night upper-right, Jun 09:30, Jun 15:00 right edge
  { attachH: 2.85, dir: [-0.46, 0.22, -0.86], length: 3.7, diamFrac: 0.25, droop: 0.36, lift: 0.24, secondaries: 3, density: 0.68, secElev: -0.04, seedIdx: 2, keep: 0.65 },
  // 3. diagonal ascending mid-depth bough: rises cleanly (~31 deg) above Night's centre
  { attachH: 3.15, dir: [-0.82, 0.50, -0.28], length: 4.5, diamFrac: 0.24, droop: 0.20, lift: 0.26, secondaries: 3, density: 0.56, secElev: -0.02, seedIdx: 3, keep: 0.78 },
  // 4. low-mid left-back sweeping bough: soft far-depth maple dapples behind afternoon hours
  { attachH: 2.05, dir: [-0.88, 0.30, 0.36], length: 5.0, diamFrac: 0.26, droop: 0.24, lift: 0.24, secondaries: 3, density: 0.62, secElev: -0.04, seedIdx: 0 },
  // 5. street-side steep-diagonal far-left bough: rises steeper than the lamp sightline
  { attachH: 3.35, dir: [-0.48, 0.68, 0.55], length: 4.0, diamFrac: 0.24, droop: 0.16, lift: 0.24, secondaries: 3, density: 0.58, secElev: 0.02, seedIdx: 5, keep: 0.55 },
  // 6. street-side right far bough: soft far right crown for Dec noon, Night, and Jun morning
  { attachH: 3.55, dir: [0.36, 0.44, 0.82], length: 3.8, diamFrac: 0.26, droop: 0.24, lift: 0.22, secondaries: 3, density: 0.62, secElev: 0.04, seedIdx: 6, keep: 0.42 },
  // 7. right mid-high bough: primary morning-reflection bough (Jun 09:00/09:30) and Dec 09:30 foreground
  { attachH: 3.15, dir: [0.58, 0.50, -0.64], length: 4.0, diamFrac: 0.27, droop: 0.24, lift: 0.24, secondaries: 3, density: 0.58, secElev: 0.0, seedIdx: 4 },
  // 8. high upper-left mid-far crown: airy clustered canopy projecting round sun coins at Jun 15:00
  { attachH: 4.65, dir: [-0.85, 0.51, -0.14], length: 5.6, diamFrac: 0.28, droop: 0.16, lift: 0.24, secondaries: 3, density: 0.44, secElev: 0.02, leafScale: 0.96, seedIdx: 7, keep: 0.55 },
  // 9. highest upper-left far crown: leaves central clearing luminous cream while left glows with sun coins
  { attachH: 5.85, dir: [-0.80, 0.59, 0.10], length: 6.0, diamFrac: 0.27, droop: 0.08, lift: 0.26, secondaries: 3, density: 0.46, secElev: 0.04, leafScale: 1.04, seedIdx: 9 },
  // 10. upper-right crown: soft far morning dapples (Jun 09:00) & high June noon
  { attachH: 5.05, dir: [0.62, 0.66, 0.42], length: 4.2, diamFrac: 0.26, droop: 0.20, lift: 0.22, secondaries: 3, density: 0.58, secElev: 0.06, seedIdx: 8, keep: 0.35 },
  // 11. slender low window-height near-wall limb: dips below Dec 11:00's diagonal while giving
  //     morning open sky-shade (10:00/11:00), Jun 07:00, and Night delicate foreground foliage
  { attachH: 1.66, dir: [-0.64, 0.09, -0.76], length: 3.5, diamFrac: 0.16, droop: 0.17, lift: 0.30, secondaries: 2, density: 0.50, secElev: -0.06, seedIdx: 10, keep: 0.48 },
  // 12. high front-ascending crown limb: follows the Jun 13:00 sightline (z ~ 1.2..2.2, y ~ 5.5..9.5)
  { attachH: 6.05, dir: [-0.40, 0.79, -0.46], length: 4.8, diamFrac: 0.25, droop: 0.06, lift: 0.16, secondaries: 4, density: 0.72, secElev: 0.04, leafScale: 1.08, seedIdx: 11 },
  // 13-14. wall limbs: grown almost straight at the house, they meet it and spread along
  //     it 0.45-0.8 m out (window height, and a storey up, right of the view): the only
  //     foliage near enough to stay crisp when a grazing sun slides along the wall
  //     (December mornings, the equinox mornings' glass light, September 11:00). The upper
  //     one leaves the trunk above what the 11:00 sun shows and droops to the wall, so it
  //     never crosses that frame. Both attach at trunk vertices.
  { attachH: 1.36, dir: [-0.16, 0.09, -0.98], length: 3.6, diamFrac: 0.17, droop: 0.15, lift: 0.20, secondaries: 2, density: 0.36, secElev: 0.02, seedIdx: 12, keep: 0.38 },
  { attachH: 4.76, dir: [0.04, -0.12, -0.99], length: 3.6, diamFrac: 0.17, droop: 0.10, lift: 0.12, secondaries: 2, density: 0.36, secElev: 0.08, seedIdx: 13, keep: 0.75 },
  // 15. upper wall limb in front of the window, a storey up: under a high June sun the wall
  //     sees the tree ~4 m above itself, and only this foliage, 0.5-0.8 m out, is near
  //     enough to draw crisp (every other hour it sits above the view)
  { attachH: 5.44, dir: [-0.71, -0.25, -0.66], length: 4.4, diamFrac: 0.17, droop: 0.15, lift: 0.20, secondaries: 3, density: 0.50, secElev: 0.02, seedIdx: 14, keep: 0.7 },
];

// Archetype 1: mature boulevard maple with natural crown shyness (~9.5 m spread,
// not encroaching on neighbours' trunks), an ascending diagonal low limb arching
// gracefully through window height on its +x side, and a tall airy upper crown (~12 m).
// Placed west of the house (W1) and mirrored/scaled east of the house (E1).
const MAPLE_STREET_LOW_BOUGHS: BoughPlan[] = [
  // 1. low ascending-arching front limb (+x): starts low and arches diagonally through window height
  //    (no flat horizontal rail) for Dec 15:00/15:30, Mar/Sep 18:00 (W1) and Dec 09:00/09:30 (E1)
  { attachH: 1.26, dir: [0.81, 0.24, -0.53], length: 4.2, diamFrac: 0.22, droop: 0.34, lift: 0.26, secondaries: 3, density: 0.56, secElev: -0.08, keep: 0.6 },
  // 2. mid-low arching front limb (+x): catches Mar/Sep 17:00 (W1) and Dec 09:00/09:30/10:00, Mar 09:00 (E1)
  { attachH: 2.25, dir: [0.80, 0.34, -0.49], length: 3.9, diamFrac: 0.23, droop: 0.24, lift: 0.24, secondaries: 3, density: 0.50, secElev: -0.02, keep: 0.38 },
  // 3. mid street-side limb (+x, back): soft far depth behind #1 and #2
  { attachH: 2.35, dir: [0.84, 0.30, 0.45], length: 3.7, diamFrac: 0.22, droop: 0.20, lift: 0.24, secondaries: 2, density: 0.48, secElev: 0.0 },
  // 4. mid-low lateral limb (-x, near trunk z): fills Dec 09:00 & Dec 09:30 mid-crown (E1) and Jun 19:00/20:00 (W1)
  { attachH: 2.75, dir: [-0.88, 0.44, -0.18], length: 4.1, diamFrac: 0.23, droop: 0.20, lift: 0.22, secondaries: 3, density: 0.48, secElev: -0.02 },
  // 5. upper-mid +x front limb: catches Jun 16:00/17:00 (W1) and Sep 09:00, Mar 11:00 (E1) without crossing into Hero
  { attachH: 3.75, dir: [0.58, 0.62, -0.53], length: 3.5, diamFrac: 0.23, droop: 0.16, lift: 0.22, secondaries: 3, density: 0.44, secElev: 0.02, keep: 0.4 },
  // 6. upper-mid -x front limb: airy clusters for Jun 18:00 (W1) and Dec 09:00/Sep 09:00 east side (E1)
  { attachH: 3.45, dir: [-0.68, 0.48, -0.55], length: 3.5, diamFrac: 0.22, droop: 0.18, lift: 0.22, secondaries: 2, density: 0.44, secElev: 0.02 },
  // 7. street-side mid-high crown (fills Dec 09:30 soft back crown on E1)
  { attachH: 3.85, dir: [-0.36, 0.54, 0.76], length: 3.8, diamFrac: 0.23, droop: 0.18, lift: 0.22, secondaries: 3, density: 0.48, secElev: 0.04 },
  // 8. high front +x crown limb: aims squarely through Sep 11:00's corridor on mirrored E1 without hitting Jun 15:00 on W1
  { attachH: 5.75, dir: [0.55, 0.77, -0.32], length: 4.9, diamFrac: 0.25, droop: 0.06, lift: 0.18, secondaries: 4, density: 0.68, secElev: 0.04, leafScale: 1.08 },
  // 9. high front-centre crown limb: tall airy upper canopy for Sep 11:00 (E1)
  { attachH: 6.45, dir: [0.26, 0.89, -0.37], length: 4.7, diamFrac: 0.24, droop: 0.06, lift: 0.18, secondaries: 3, density: 0.64, secElev: 0.04, leafScale: 1.10 },
];

// Archetype 2: airy vase-crowned boulevard maple (~9.2 m spread) placed farther
// along the street (W2, E2, W3) to catch grazing winter sunrise and summer golden hour.
// Its shadow only ever arrives soft and far, so it carries fewer leaves.
const MAPLE_STREET_ARCH_BOUGHS: BoughPlan[] = [
  // 1. low-mid east-front sweeping limb
  { attachH: 1.95, dir: [0.76, 0.28, -0.59], length: 4.0, diamFrac: 0.23, droop: 0.26, lift: 0.26, secondaries: 3, density: 0.56, secElev: -0.04, keep: 0.6 },
  // 2. ascending east-front limb
  { attachH: 2.85, dir: [0.76, 0.42, -0.49], length: 4.0, diamFrac: 0.24, droop: 0.22, lift: 0.24, secondaries: 3, density: 0.54, secElev: 0.0, keep: 0.6 },
  // 3. low-mid west-front sweeping limb
  { attachH: 2.15, dir: [-0.74, 0.28, -0.61], length: 3.9, diamFrac: 0.23, droop: 0.26, lift: 0.24, secondaries: 3, density: 0.54, secElev: -0.02, keep: 0.6 },
  // 4. east street-side arching limb (reaches mid-high back crown for Dec 09:00 on E2)
  { attachH: 3.45, dir: [0.74, 0.52, 0.43], length: 4.2, diamFrac: 0.24, droop: 0.20, lift: 0.22, secondaries: 3, density: 0.54, secElev: 0.02, keep: 0.6 },
  // 5. west street-side arching limb (reaches mid-high back crown for Dec 09:00 on E2 & Jun 20:00 on W2)
  { attachH: 3.70, dir: [-0.72, 0.52, 0.46], length: 4.1, diamFrac: 0.24, droop: 0.18, lift: 0.22, secondaries: 3, density: 0.54, secElev: 0.04, keep: 0.6 },
  // 6. high front-east crown
  { attachH: 4.55, dir: [0.52, 0.70, -0.49], length: 3.6, diamFrac: 0.24, droop: 0.14, lift: 0.22, secondaries: 2, density: 0.52, secElev: 0.04, leafScale: 1.04, keep: 0.6 },
  // 7. high front-west crown
  { attachH: 5.00, dir: [-0.44, 0.78, -0.44], length: 3.5, diamFrac: 0.23, droop: 0.14, lift: 0.20, secondaries: 2, density: 0.50, secElev: 0.05, keep: 0.6 },
];

// Honey locust & littleleaf linden equivalents for the garden tone
const scaleBoughs = (src: BoughPlan[], diamK: number, droopK: number, densK: number): BoughPlan[] =>
  src.map((b) => ({
    ...b,
    diamFrac: b.diamFrac * diamK,
    droop: b.droop * droopK,
    density: b.density * densK,
  }));

// Six mature street trees along the boulevard (~8.4-8.9 m spacing so adjacent
// crowns kiss lightly instead of double-layering over neighbours' trunks):
//   W3 (-22.2) — W2 (-13.4) — W1 (-5.1) — Hero (+3.9) — E1 (+12.4) — E2 (+21.0)
// Setbacks >= 3.45 m ensure rotated placements never approach closer than WALL_CLEAR.
const STREET_PLACEMENTS: TreePlacement[] = [
  { template: 0, base: [3.9, -1.7, 3.5], yaw: 0, mirror: 1, scale: 1.0, seedOff: 0 },
  { template: 1, base: [-5.1, -1.7, 3.55], yaw: -0.05, mirror: 1, scale: 0.98, seedOff: 1.37 },
  // E1 is pruned back from the house: a grazing December-morning sun crosses its
  // wall-side limb 2.5-4 m out, where every leaf blurs into a soft blot over the
  // hero's crisp wall limbs; the composed later hours never reach that side
  { template: 1, base: [12.4, -1.7, 3.5], yaw: 0.04, mirror: -1, scale: 1.06, seedOff: 2.91, clear: 4.0 },
  { template: 2, base: [-13.4, -1.7, 3.70], yaw: -0.08, mirror: 1, scale: 1.0, seedOff: 4.23 },
  { template: 2, base: [21.0, -1.7, 3.90], yaw: 0.10, mirror: -1, scale: 1.04, seedOff: 5.79 },
  { template: 2, base: [-22.2, -1.7, 3.85], yaw: 0.12, mirror: -1, scale: 0.96, seedOff: 7.13 },
];

export const CANOPY: Record<"paper" | "garden", CanopySpec> = {
  paper: {
    seed: 4835,
    eye: 1.7,
    templates: [
      {
        seedTag: 39,
        refZ: 3.5,
        lean: [-0.03, -0.02],
        trunkH: 6.8,
        trunkD: 0.36,
        species: "maple",
        leafSize: [0.092, 0.128],
        boughs: MAPLE_HERO_BOUGHS,
        leaders: [
          { dir: [-0.64, 0.74, 0.18], length: 3.4, diamFrac: 0.66, density: 0.56, leafScale: 1.04 },
          { dir: [-0.28, 0.85, -0.45], length: 4.9, diamFrac: 0.64, density: 0.74, leafScale: 1.12 },
        ],
      },
      {
        seedTag: 117,
        refZ: 3.25,
        lean: [0.022, -0.018],
        trunkH: 7.4,
        trunkD: 0.36,
        species: "maple",
        leafSize: [0.092, 0.128],
        boughs: MAPLE_STREET_LOW_BOUGHS,
        leaders: [
          { dir: [0.34, 0.86, -0.38], length: 4.2, diamFrac: 0.64, density: 0.66, leafScale: 1.10 },
          { dir: [-0.46, 0.84, 0.28], length: 3.6, diamFrac: 0.60, density: 0.62, leafScale: 1.04 },
        ],
      },
      {
        seedTag: 271,
        refZ: 3.35,
        lean: [0.025, -0.02],
        trunkH: 6.8,
        trunkD: 0.35,
        species: "maple",
        leafSize: [0.092, 0.128],
        boughs: MAPLE_STREET_ARCH_BOUGHS,
        leaders: [
          { dir: [0.42, 0.84, -0.34], length: 3.5, diamFrac: 0.64, density: 0.66, leafScale: 1.04 },
          { dir: [-0.52, 0.80, 0.30], length: 3.3, diamFrac: 0.60, density: 0.64, leafScale: 1.02 },
        ],
      },
    ],
    placements: STREET_PLACEMENTS,
  },
  garden: {
    seed: 6400,
    eye: 1.7,
    templates: [
      {
        seedTag: 39,
        refZ: 3.5,
        lean: [-0.03, -0.02],
        trunkH: 6.8,
        trunkD: 0.34,
        species: "locust",
        leafSize: [0.21, 0.30],
        boughs: scaleBoughs(MAPLE_HERO_BOUGHS, 0.86, 1.12, 0.84),
        leaders: [
          { dir: [-0.64, 0.74, 0.18], length: 3.4, diamFrac: 0.66, density: 0.56, leafScale: 1.06 },
          { dir: [-0.18, 0.90, -0.40], length: 4.8, diamFrac: 0.64, density: 0.60, leafScale: 1.10 },
        ],
      },
      {
        seedTag: 117,
        refZ: 3.25,
        lean: [0.022, -0.018],
        trunkH: 7.4,
        trunkD: 0.33,
        species: "linden",
        leafSize: [0.078, 0.108],
        boughs: scaleBoughs(MAPLE_STREET_LOW_BOUGHS, 0.96, 1.0, 0.84),
      },
      {
        seedTag: 271,
        refZ: 3.35,
        lean: [0.025, -0.02],
        trunkH: 6.8,
        trunkD: 0.32,
        species: "locust",
        leafSize: [0.21, 0.30],
        boughs: scaleBoughs(MAPLE_STREET_ARCH_BOUGHS, 0.86, 1.12, 0.84),
      },
    ],
    placements: STREET_PLACEMENTS,
  },
};

/** atlas tiles, 4 x 2: maple (four organic variants: 0, 1, 6, 7), linden (2), three locust fronds (3, 4, 5) */
export const TILE: Record<Species | "maple2" | "maple3" | "maple4", number> = {
  maple: 0,
  maple2: 1,
  linden: 2,
  locust: 3,
  maple3: 6,
  maple4: 7,
};
export const MAPLE_TILES = [TILE.maple, TILE.maple2, TILE.maple3, TILE.maple4] as const;
export const ATLAS_COLS = 4;
export const ATLAS_ROWS = 2;

/** mulberry32 */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type TreeBox = { min: V3; max: V3 };

export type TreeMesh = {
  leafStart: number;
  leafCount: number;
  twigStart: number;
  twigCount: number;
  /** local-space AABB (metres from trunk base) covering all twigs and leaves */
  min: V3;
  max: V3;
  /** non-empty quadrant sub-boxes in local space (x<0/>=0 x z<0/>=0) for tighter frustum culling */
  quads: TreeBox[];
};

export type TreeInstance = {
  template: number;
  base: V3;
  cosY: number;
  sinY: number;
  mirror: 1 | -1;
  scale: number;
  seedOff: number;
  /** crown clearance from the wall (metres; 0 unpruned) */
  clear: number;
  /** world-space bounding box including wind-sway pad (metres) */
  min: V3;
  max: V3;
  /** world-space bounding sphere centre and radius (exact over all vertices + wind pad) */
  center: V3;
  radius: number;
  /** tight world-space quadrant sub-boxes including wind-sway pad */
  quads: TreeBox[];
};

export type Canopy = {
  leaves: Float32Array;
  leafCount: number;
  twigs: Float32Array;
  twigCount: number;
  /** per-twig parent global twig index (-1 for trunk base), guaranteeing exact tree connectivity */
  twigParent: Int32Array;
  /** per-twig hierarchy order: 0 trunk, 1 primary bough, 2 secondary, 3 tertiary, 4 shoot, 5 petiole */
  twigOrder: Uint8Array;
  /** per-leaf parent global twig index (petiole tip segment for maple/linden, shoot node for locust) */
  leafParentTwig: Int32Array;
  templates: TreeMesh[];
  instances: TreeInstance[];
  depths: readonly [number, number, number, number];
  eye: number;
};

// 3D vector helpers
const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale3 = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Rodrigues rotation of v around unit axis k by angle a */
function rotAxis(v: V3, k: V3, a: number): V3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const kv = cross3(k, v);
  const dk = dot3(k, v);
  return [
    v[0] * c + kv[0] * s + k[0] * dk * (1 - c),
    v[1] * c + kv[1] * s + k[1] * dk * (1 - c),
    v[2] * c + kv[2] * s + k[2] * dk * (1 - c),
  ];
}

/** build an orthonormal basis (right, up) perpendicular to unit direction dir */
function basis(dir: V3): [V3, V3] {
  const ref: V3 = Math.abs(dir[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
  const right = norm3(cross3(dir, ref));
  const up = cross3(right, dir);
  return [right, up];
}

/** Leonardo's pipe-model continuation diameter after a child of dChild forks off */
function pipeRemain(dParent: number, dChild: number, minFrac = 0.65) {
  const rem = Math.pow(dParent, LEONARDO) - Math.pow(dChild, LEONARDO);
  if (rem <= 0) return dParent * minFrac;
  return Math.max(dParent * minFrac, Math.pow(rem, 1 / LEONARDO));
}

/** gently steer a newly sprouted child direction parallel to the wall when close to it */
function awayFromWall(p: V3, dir: V3, refZ: number): V3 {
  const wz = p[2] + refZ;
  if (dir[2] >= 0 || wz > 1.4) return norm3(dir);
  const t = Math.min(1, (1.4 - wz) / (1.4 - WALL_CLEAR));
  return norm3([dir[0], dir[1] + 0.08 * t, dir[2] * (1 - 0.85 * t)]);
}

/** exact world transform matching the vertex shader's xformPos() */
export function xformPoint(p: V3, base: V3, cosY: number, sinY: number, mirror: number, scale: number): V3 {
  const vx = p[0] * mirror * scale;
  const vy = p[1] * scale;
  const vz = p[2] * scale;
  return [base[0] + cosY * vx + sinY * vz, base[1] + vy, base[2] - sinY * vx + cosY * vz];
}

function makeCanopyBuilder(spec: CanopySpec) {
  const leaves: number[] = [];
  const twigs: number[] = [];
  const twigParent: number[] = [];
  const twigOrder: number[] = [];
  const leafParentTwig: number[] = [];
  const templates: TreeMesh[] = [];
  let R = rng(spec.seed);
  const r = (a: number, b: number) => a + (b - a) * R();
  /** active pivot seed strictly in (0.05, 1] so 0 always means inactive */
  const pivSeed = () => 0.05 + 0.95 * R();

  const torque = (dir: V3) => -dir[1] * 0.7 + dir[0] * 0.2 + 0.22 * (R() - 0.5);
  // leaf thinning & subtle petiole variation draw from their own stream so the limb stream R never shifts
  let keep = 1;
  let K = rng(1);

  let curRefZ = 3.5;
  let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
  let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
  // tight sub-boxes on a coarse local grid (3 m cells across and up, front/back of the trunk):
  // a crown's empty corners and far limbs never keep the whole tree in the draw list
  let qBoxes: { min: V3; max: V3; used: boolean }[] = [];
  const resetBoxes = () => {
    bMinX = Infinity; bMinY = Infinity; bMinZ = Infinity;
    bMaxX = -Infinity; bMaxY = -Infinity; bMaxZ = -Infinity;
    qBoxes = Array.from({ length: 32 }, () => ({
      min: [Infinity, Infinity, Infinity] as V3,
      max: [-Infinity, -Infinity, -Infinity] as V3,
      used: false,
    }));
  };
  const expandBox = (p: V3, pad: number) => {
    if (p[0] - pad < bMinX) bMinX = p[0] - pad;
    if (p[1] - pad < bMinY) bMinY = p[1] - pad;
    if (p[2] - pad < bMinZ) bMinZ = p[2] - pad;
    if (p[0] + pad > bMaxX) bMaxX = p[0] + pad;
    if (p[1] + pad > bMaxY) bMaxY = p[1] + pad;
    if (p[2] + pad > bMaxZ) bMaxZ = p[2] + pad;
    const gx = Math.min(3, Math.max(0, Math.floor((p[0] + 6) / 3)));
    const gy = Math.min(3, Math.max(0, Math.floor(p[1] / 3)));
    const qi = gx + 4 * gy + (p[2] >= 0 ? 16 : 0);
    const qb = qBoxes[qi];
    qb.used = true;
    if (p[0] - pad < qb.min[0]) qb.min[0] = p[0] - pad;
    if (p[1] - pad < qb.min[1]) qb.min[1] = p[1] - pad;
    if (p[2] - pad < qb.min[2]) qb.min[2] = p[2] - pad;
    if (p[0] + pad > qb.max[0]) qb.max[0] = p[0] + pad;
    if (p[1] + pad > qb.max[1]) qb.max[1] = p[1] + pad;
    if (p[2] + pad > qb.max[2]) qb.max[2] = p[2] + pad;
  };

  const emitTwig = (
    A: V3,
    B: V3,
    wA: number,
    wB: number,
    p0: Pivot,
    p1: Pivot,
    p2: Pivot,
    p3: Pivot,
    tq: [number, number, number, number],
    parentIdx: number,
    order: number,
  ): number => {
    const idx = twigs.length / STRIDE;
    expandBox(A, wA * 0.5);
    expandBox(B, wB * 0.5);
    twigs.push(
      A[0], A[1], A[2], wA,
      B[0], B[1], B[2], wB,
      order, 0, 0, 0,
      ...p0, ...p1, ...p2, ...p3,
      ...tq,
    );
    twigParent.push(parentIdx);
    twigOrder.push(order);
    return idx;
  };

  const emitLeaf = (
    nodePos: V3,
    dir: V3,
    size: number,
    species: Species,
    p0: Pivot,
    p1: Pivot,
    p2: Pivot,
    p3: Pivot,
    tq: [number, number, number, number],
    nodeTwigIdx: number,
    zFloor: number,
  ) => {
    let tile: number = TILE[species];
    if (species === "maple") tile = MAPLE_TILES[Math.floor(R() * MAPLE_TILES.length)];
    if (species === "locust") tile += Math.floor(R() * 3);
    const curve = species === "locust" ? r(0.25, 0.72) * (R() < 0.5 ? -1 : 1) : 0;
    const stiff = species === "locust" ? 0.6 : 0.15;
    const side = size * (species === "maple" ? 1.16 : species === "linden" ? 1.56 : 1.0);
    const d = norm3(dir);

    let attachPos: V3 = nodePos;
    let bladeDir: V3 = d;
    let parentTwig = nodeTwigIdx;

    // real 3D curved woody petiole (2 tapered capsule segments) connecting the
    // shoot node directly into the leaf blade's sinus, sharing exact wind pivots
    if (species !== "locust") {
      const petLen = size * (species === "maple" ? 0.44 + 0.22 * K() : 0.36 + 0.18 * K());
      const [pright, pup] = basis(d);
      const bowSign = K() < 0.5 ? 1 : -1;
      const bowUp = 0.08 + 0.10 * K();
      const bowSide = bowSign * (0.04 + 0.07 * K());
      const midRaw: V3 = [
        nodePos[0] + d[0] * petLen * 0.52 + (pup[0] * bowUp + pright[0] * bowSide) * petLen,
        nodePos[1] + d[1] * petLen * 0.52 + (pup[1] * bowUp + pright[1] * bowSide) * petLen,
        Math.max(zFloor, nodePos[2] + d[2] * petLen * 0.52 + (pup[2] * bowUp + pright[2] * bowSide) * petLen),
      ];
      const endRaw: V3 = [
        nodePos[0] + d[0] * petLen,
        nodePos[1] + d[1] * petLen,
        Math.max(zFloor, nodePos[2] + d[2] * petLen),
      ];
      const wBase = Math.max(0.0052, Math.min(0.0074, 0.0062 + (size - 0.095) * 0.032));
      const wMid = wBase * 0.78;
      const wSinus = wBase * 0.88;
      const seg0 = emitTwig(nodePos, midRaw, wBase, wMid, p0, p1, p2, p3, tq, nodeTwigIdx, 5);
      const seg1 = emitTwig(midRaw, endRaw, wMid, wSinus, p0, p1, p2, p3, tq, seg0, 5);
      parentTwig = seg1;
      attachPos = endRaw;
      // natural slight bend where the blade joins the petiole tip
      const tipTang = norm3([endRaw[0] - midRaw[0], endRaw[1] - midRaw[1], endRaw[2] - midRaw[2]]);
      bladeDir = norm3([
        tipTang[0] + (K() - 0.5) * 0.18,
        tipTang[1] + (K() - 0.5) * 0.18,
        tipTang[2] * 0.72 + (K() - 0.5) * 0.16,
      ]);
    }

    const angle = Math.atan2(bladeDir[1], bladeDir[0]);
    const pitch = Math.asin(Math.max(-0.48, Math.min(0.48, bladeDir[2] + (K() - 0.5) * 0.18)));
    const roll = r(-0.44, 0.44);
    expandBox(attachPos, side);
    leaves.push(
      attachPos[0], attachPos[1], attachPos[2], angle,
      side, side, pitch, roll,
      tile, curve, stiff, 0,
      ...p0, ...p1, ...p2, ...p3,
      ...tq,
    );
    leafParentTwig.push(parentTwig);
  };

  // Living organic limb curve: combines a sweeping arch (droop in mid-span,
  // phototropic upward turn at tips), a smooth low-frequency S-wave so limbs
  // never look ruler-straight, subtle organic growth wander, and gentle early
  // steering away from the house wall.
  type LimbChain = { pts: V3[]; dirs: V3[]; diams: number[]; twigIds: number[] };
  const growLimb = (
    start: V3,
    dir0: V3,
    length: number,
    dStart: number,
    dEnd: number,
    segs: number,
    droop: number,
    lift: number,
    wander: number,
    p0: Pivot,
    p1: Pivot,
    p2: Pivot,
    p3: Pivot,
    tq: [number, number, number, number],
    parentTwigIdx: number,
    order: number,
    crotchOut = 0,
    zigAmp = 0,
  ): LimbChain => {
    const pts: V3[] = [start];
    const dirs: V3[] = [];
    const diams: number[] = [dStart];
    const twigIds: number[] = [parentTwigIdx];
    let pos: V3 = start;
    let dir = norm3(dir0);
    let prevTwig = parentTwigIdx;
    // smooth sinuous sideways S-curve and vertical arch wave (never straight pipes);
    // primary boughs (zigAmp <= 0.04) stay truer to their planned compass heading
    const sweepLim = zigAmp > 0.04 ? 0.56 : 0.16;
    const sweepSide = r(-sweepLim, sweepLim) / segs;
    const waveAmp = r(0.26, 0.54) / segs;
    const wavePhase = r(0, Math.PI * 2);
    const waveFreq = r(1.0, 1.7) * Math.PI;
    const zigSign0 = R() < 0.5 ? 1 : -1;
    const step = length / segs;
    const zFloor = WALL_CLEAR - curRefZ;

    for (let i = 0; i < segs; i++) {
      const t = (i + 0.5) / segs;
      const [right, up] = basis(dir);
      const grav = (-droop * (1.2 - t) * (1 - Math.abs(dir[1]) * 0.45)) / segs;
      const photo = (lift * t * t) / segs;
      // organic curved fork emergence: child sweeps smoothly outward over its first two segments
      const emerge = i < 2 ? crotchOut * 0.5 : 0;
      // subtle alternating nodal deflection so branches & twigs zigzag naturally instead of forming ruler-straight wires
      const zSgn = i % 2 === 0 ? zigSign0 : -zigSign0;
      const zigX = zigAmp > 0 ? zSgn * zigAmp * r(0.65, 1.35) : 0;
      const zigY = zigAmp > 0 ? (i % 3 === 0 ? -zSgn : zSgn) * zigAmp * r(0.28, 0.62) : 0;
      const dy = grav + photo + zigY + waveAmp * 0.5 * Math.cos(t * waveFreq + wavePhase) + r(-wander, wander);
      const dx = emerge + sweepSide + zigX + waveAmp * Math.sin(t * waveFreq + wavePhase) + r(-wander, wander);
      dir = norm3(add3(dir, add3(scale3(right, dx), scale3(up, dy))));

      // asymptotic wall steering: as a branch approaches the house (world z < 1.25 m),
      // its inward z component smoothly decays so crisp near twigs reach ~0.5 m
      // without ever flattening into a crowded sheet on the brick
      if (dir[2] < 0) {
        const wz = pos[2] + curRefZ;
        const room = Math.max(0, wz - WALL_CLEAR);
        const maxNeg = -(room * 0.38) / Math.max(step, 0.05);
        if (wz < 1.25) {
          const tWall = Math.min(1, (1.25 - wz) / (1.25 - WALL_CLEAR));
          const damped = dir[2] * (1 - 0.55 * tWall * tWall);
          dir = norm3([dir[0], dir[1] + 0.03 * tWall, Math.max(maxNeg, damped)]);
        } else if (dir[2] < maxNeg) {
          dir = norm3([dir[0], dir[1], maxNeg]);
        }
      }

      const segLen = step * r(0.88, 1.12);
      const next: V3 = [pos[0] + dir[0] * segLen, pos[1] + dir[1] * segLen, Math.max(zFloor, pos[2] + dir[2] * segLen)];
      const segDir = norm3([next[0] - pos[0], next[1] - pos[1], next[2] - pos[2]]);
      dir = segDir;
      // concave taper: thicker collar at the fork, slender outer wood
      const u = (i + 1) / segs;
      const dNext = dEnd + (dStart - dEnd) * Math.pow(1 - u, 1.25);
      prevTwig = emitTwig(pos, next, diams[i], dNext, p0, p1, p2, p3, tq, prevTwig, order);
      pts.push(next);
      dirs.push(segDir);
      diams.push(dNext);
      twigIds.push(prevTwig);
      pos = next;
    }
    return { pts, dirs, diams, twigIds };
  };

  // Order 4 (and optional 4b): leaf-bearing shoot. Short stout woody internodes
  // with a subtle maple zigzag at each opposite-paired leaf node, tapering cleanly
  // toward a leafy terminal rosette so shoots never read as bare wires or orphan leaves.
  const growShoot = (
    root: V3,
    dir0: V3,
    len: number,
    dStart: number,
    species: Species,
    leafRange: [number, number],
    leafScale: number,
    p0: Pivot,
    p1: Pivot,
    p2: Pivot,
    p3In: Pivot | null,
    tqIn: [number, number, number, number],
    parentTwigIdx: number,
    allowFork: boolean,
  ) => {
    const opposite = species === "maple";
    const p3: Pivot = p3In ?? [root[0], root[1], root[2], pivSeed()];
    const tq: [number, number, number, number] = p3In ? tqIn : [tqIn[0], tqIn[1], tqIn[2], torque(dir0)];
    const rawNodes = allowFork ? Math.round(r(2.6, 3.8)) : Math.round(r(1.8, 2.6));
    // thinned boughs naturally produce compact 1-node brachyblast spurs instead of bare twigs
    const isSpur = keep < 1 && K() > Math.min(0.95, keep + 0.16);
    const nodes = isSpur ? 1 : rawNodes;
    const effLen = isSpur ? len * 0.44 : len;
    const step = effLen / nodes;
    let pos: V3 = root;
    let dir = norm3(dir0);
    let prevTwig = parentTwigIdx;
    let w = Math.min(species === "locust" ? 0.0072 : 0.0094, Math.max(species === "locust" ? 0.0048 : 0.0064, dStart));
    const minW = species === "locust" ? 0.0038 : 0.0048;
    const curveBias = r(-0.16, 0.16);
    const zigSign0 = R() < 0.5 ? 1 : -1;
    const zFloor = WALL_CLEAR - curRefZ;

    const lSize = (mult = 1) => r(leafRange[0], leafRange[1]) * leafScale * mult;

    for (let k = 0; k < nodes; k++) {
      const t = (k + 1) / nodes;
      const [right, up] = basis(dir);
      // shoots arch gently upward toward light and zigzag subtly from node to node
      const lift = (0.06 + 0.18 * t) * (1 - Math.max(0, dir[1]) * 0.55);
      const zSgn = k % 2 === 0 ? zigSign0 : -zigSign0;
      const zigX = zSgn * r(0.16, 0.30);
      const zigY = (k % 2 === 0 ? 1 : -1) * r(0.06, 0.14);
      dir = norm3(add3(dir, add3(scale3(right, curveBias + zigX + r(-0.10, 0.10)), scale3(up, lift + zigY + r(-0.08, 0.08)))));
      if (dir[2] < 0) {
        const room = Math.max(0, pos[2] + curRefZ - WALL_CLEAR);
        const maxNeg = -(room * 0.40) / Math.max(step, 0.04);
        if (dir[2] < maxNeg) dir = norm3([dir[0], dir[1] + 0.05, maxNeg]);
      }
      const l = step * (1 - 0.20 * (k / nodes)) * r(0.84, 1.12);
      const q: V3 = [pos[0] + dir[0] * l, pos[1] + dir[1] * l, Math.max(zFloor, pos[2] + dir[2] * l)];
      const w2 = Math.max(minW, w * 0.86);
      prevTwig = emitTwig(pos, q, w, w2, p0, p1, p2, p3, tq, prevTwig, 4);

      const [, uAxis] = basis(dir);
      const keepPair = keep >= 1 || K() <= Math.min(1, 0.45 + 0.55 * keep);
      if (opposite) {
        // Norway maple grows opposite-paired leaves or forked opposite side-shoots at each node
        const forked = allowFork && !isSpur && k < nodes - 1 && R() < 0.16;
        if (forked) {
          const forkSide = R() < 0.5 ? 1 : -1;
          const subAngle = forkSide * r(0.52, 0.82);
          const subDir = norm3(add3(rotAxis(dir, uAxis, subAngle), scale3(uAxis, r(-0.08, 0.22))));
          growShoot(q, subDir, len * r(0.45, 0.60), w2 * 0.88, species, leafRange, leafScale * 0.92, p0, p1, p2, p3, tq, prevTwig, false);
          // opposite side bears a companion leaf
          const compSplay = -forkSide * r(0.68, 1.14);
          const compDir = norm3(add3(rotAxis(dir, uAxis, compSplay), scale3(uAxis, r(-0.14, 0.24))));
          emitLeaf(q, norm3([compDir[0], compDir[1], compDir[2] * 0.38 + r(-0.12, 0.12)]), lSize(0.92), species, p0, p1, p2, p3, tq, prevTwig, zFloor);
        } else if (keepPair && R() < 0.94) {
          for (const side of [-1, 1]) {
            const splay = side * r(0.66, 1.18);
            const leafDir = norm3(add3(rotAxis(dir, uAxis, splay), scale3(uAxis, r(-0.14, 0.24))));
            const ld = norm3([leafDir[0], leafDir[1], leafDir[2] * 0.38 + r(-0.14, 0.14)]);
            emitLeaf(q, ld, lSize(0.92 + 0.16 * (1 - t * 0.3)), species, p0, p1, p2, p3, tq, prevTwig, zFloor);
          }
        }
      } else {
        const side = k % 2 ? -1 : 1;
        if (allowFork && !isSpur && k < nodes - 1 && R() < (species === "locust" ? 0.10 : 0.15)) {
          const subAngle = side * r(0.52, 0.82);
          const subDir = norm3(add3(rotAxis(dir, uAxis, subAngle), scale3(uAxis, r(-0.08, 0.22))));
          growShoot(q, subDir, len * r(0.45, 0.62), w2 * 0.86, species, leafRange, leafScale * 0.92, p0, p1, p2, p3, tq, prevTwig, false);
        } else if (keepPair && R() < 0.91) {
          const splay = side * r(0.68, 1.24);
          const leafDir = norm3(add3(rotAxis(dir, uAxis, splay), scale3(uAxis, r(-0.14, 0.26))));
          const ld = norm3([leafDir[0], leafDir[1], leafDir[2] * 0.38 + r(-0.15, 0.15)]);
          emitLeaf(q, ld, lSize(0.92 + 0.16 * (1 - t * 0.3)), species, p0, p1, p2, p3, tq, prevTwig, zFloor);
        }
      }
      pos = q;
      w = w2;
    }

    // terminal bud: always bears a crisp opposite-paired maple spray (never a bare twig tip)
    const [, uEnd] = basis(dir);
    if (opposite) {
      if (!isSpur || K() < 0.72) {
        emitLeaf(pos, norm3([dir[0], dir[1], dir[2] * 0.36]), lSize(0.96), species, p0, p1, p2, p3, tq, prevTwig, zFloor);
      }
      for (const side of [-1, 1]) {
        const ld = rotAxis(dir, uEnd, side * r(0.68, 1.02));
        emitLeaf(pos, norm3([ld[0], ld[1], ld[2] * 0.36]), lSize(0.88), species, p0, p1, p2, p3, tq, prevTwig, zFloor);
      }
    } else {
      emitLeaf(pos, norm3([dir[0], dir[1], dir[2] * 0.38]), lSize(0.96), species, p0, p1, p2, p3, tq, prevTwig, zFloor);
    }
  };

  // Order 3: tertiary branchlet — compact, subtly zigzagging, tapering smoothly
  // into a clustered rosette of leafy shoots (no long straight bare runs).
  const growTertiary = (
    root: V3,
    dir0: V3,
    len: number,
    dStart: number,
    species: Species,
    leafRange: [number, number],
    density: number,
    leafScale: number,
    p0: Pivot,
    p1: Pivot,
    tqIn: [number, number, number, number],
    parentTwigIdx: number,
    crotchOut = 0,
  ) => {
    const p2: Pivot = [root[0], root[1], root[2], pivSeed()];
    const tq: [number, number, number, number] = [tqIn[0], tqIn[1], torque(dir0), 0];
    const clampedLen = Math.min(0.64, len);
    const dEnd = Math.max(0.0070, dStart * 0.38);
    const segs = clampedLen > 0.46 ? 7 : 5;
    const chain = growLimb(root, dir0, clampedLen, dStart, dEnd, segs, 0.18, 0.28, 0.085, p0, p1, p2, NONE, tq, parentTwigIdx, 3, crotchOut, 0.12);

    // compact leafy shoots along the outer 75% so no long bare twig spans remain
    const nShoots = R() < density ? 4 : 3;
    let side = R() < 0.5 ? 1 : -1;
    for (let s = 0; s < nShoots; s++) {
      const u = 0.24 + (s / Math.max(1, nShoots - 1)) * 0.62 + r(-0.04, 0.04);
      if (R() > 0.80 * density + 0.15) {
        side = -side;
        continue;
      }
      const idx = Math.max(1, Math.min(chain.pts.length - 2, Math.round(u * (chain.pts.length - 1))));
      const p = chain.pts[idx];
      const tang = chain.dirs[Math.min(idx, chain.dirs.length - 1)];
      const [, up] = basis(tang);
      const forkAng = side * r(0.52, 0.86); // 30-49 deg
      const sDir = awayFromWall(p, add3(rotAxis(tang, up, forkAng), scale3(up, r(-0.14, 0.26))), curRefZ);
      const sLen = r(0.14, 0.23) * (1.06 - 0.20 * u);
      growShoot(p, sDir, sLen, Math.min(0.0090, Math.max(0.0066, chain.diams[idx] * 0.68)), species, leafRange, leafScale, p0, p1, p2, null, tq, chain.twigIds[idx], s >= nShoots - 2);
      side = -side;
    }

    // terminal fork into two leafy shoots at the tip
    const tip = chain.pts[chain.pts.length - 1];
    const tDir = chain.dirs[chain.dirs.length - 1];
    const [, tUp] = basis(tDir);
    const tipD = chain.diams[chain.diams.length - 1];
    const tipTwig = chain.twigIds[chain.twigIds.length - 1];
    const s1 = rotAxis(tDir, tUp, r(0.42, 0.68));
    const s2 = rotAxis(tDir, tUp, -r(0.42, 0.68));
    growShoot(tip, norm3([s1[0], s1[1] + 0.14, s1[2]]), r(0.15, 0.24), Math.min(0.0086, Math.max(0.0064, tipD * 0.84)), species, leafRange, leafScale, p0, p1, p2, null, tq, tipTwig, true);
    growShoot(tip, norm3([s2[0], s2[1] + 0.08, s2[2]]), r(0.13, 0.20), Math.min(0.0080, Math.max(0.0060, tipD * 0.78)), species, leafRange, leafScale * 0.94, p0, p1, p2, null, tq, tipTwig, false);
  };

  // Order 2: secondary branch forking off a primary bough
  const growSecondary = (
    root: V3,
    dir0: V3,
    len: number,
    dStart: number,
    species: Species,
    leafRange: [number, number],
    density: number,
    leafScale: number,
    p0: Pivot,
    tq0: number,
    parentTwigIdx: number,
    crotchOut = 0,
  ) => {
    const p1: Pivot = [root[0], root[1], root[2], pivSeed()];
    const tq: [number, number, number, number] = [tq0, torque(dir0), 0, 0];
    const dEnd = Math.max(0.011, dStart * 0.34);
    const segs = len > 1.35 ? 10 : 8;
    const chain = growLimb(root, dir0, len, dStart, dEnd, segs, 0.24, 0.26, 0.072, p0, p1, NONE, NONE, tq, parentTwigIdx, 2, crotchOut, 0.055);

    // 2-3 lateral tertiaries diverging organically into 3D space (not parallel tracks)
    const nTert = len > 1.45 && R() < density ? 3 : 2;
    let side = R() < 0.5 ? 1 : -1;
    for (let s = 0; s < nTert; s++) {
      const u = 0.28 + (s / Math.max(1, nTert - 1)) * 0.56 + r(-0.04, 0.04);
      const idx = Math.max(1, Math.min(chain.pts.length - 2, Math.round(u * (chain.pts.length - 1))));
      const p = chain.pts[idx];
      const tang = chain.dirs[Math.min(idx, chain.dirs.length - 1)];
      const [, up] = basis(tang);
      const forkAng = side * r(0.50, 0.84); // 29-48 deg
      const elevBias = r(-0.22, 0.26) + 0.10 * u;
      const bDir = awayFromWall(p, add3(rotAxis(tang, up, forkAng * 0.68), scale3(up, elevBias)), curRefZ);
      const bLen = Math.min(0.64, len * r(0.30, 0.44) * (1.06 - 0.22 * u));
      const bD = Math.max(0.0095, chain.diams[idx] * r(0.48, 0.62));
      growTertiary(p, bDir, bLen, bD, species, leafRange, density, leafScale, p0, p1, tq, chain.twigIds[idx], forkAng * 0.32);
      side = -side;
    }

    // short leafy spur shoots on slender outer secondaries break up long bare branch spans
    if (dStart < 0.032) {
      for (const uSpur of [0.22, 0.54]) {
        if (R() > density * 0.85) continue;
        const idx = Math.max(1, Math.min(chain.pts.length - 2, Math.round(uSpur * (chain.pts.length - 1))));
        const p = chain.pts[idx];
        const tang = chain.dirs[Math.min(idx, chain.dirs.length - 1)];
        const [, up] = basis(tang);
        const sAng = side * r(0.65, 1.05);
        const sDir = awayFromWall(p, add3(rotAxis(tang, up, sAng), scale3(up, r(-0.10, 0.24))), curRefZ);
        growShoot(p, sDir, r(0.12, 0.19), Math.min(0.0080, Math.max(0.0062, chain.diams[idx] * 0.45)), species, leafRange, leafScale * 0.92, p0, p1, NONE, null, tq, chain.twigIds[idx], false);
        side = -side;
      }
    }

    // terminal fork of secondary into two tertiary branches (Leonardo's rule)
    const tip = chain.pts[chain.pts.length - 1];
    const tDir = chain.dirs[chain.dirs.length - 1];
    const [, tUp] = basis(tDir);
    const tipD = chain.diams[chain.diams.length - 1];
    const tipTwig = chain.twigIds[chain.twigIds.length - 1];
    const split = r(0.40, 0.60);
    const dA = Math.max(0.0095, tipD * Math.pow(split, 1 / LEONARDO));
    const dB = Math.max(0.0085, tipD * Math.pow(1 - split, 1 / LEONARDO));
    const angA = r(0.44, 0.72);
    const angB = -r(0.44, 0.72);
    const dirA = norm3(add3(rotAxis(tDir, tUp, angA * 0.7), scale3(tUp, r(0.04, 0.22))));
    const dirB = norm3(add3(rotAxis(tDir, tUp, angB * 0.7), scale3(tUp, r(-0.14, 0.14))));
    growTertiary(tip, dirA, Math.min(0.64, len * r(0.32, 0.44)), dA, species, leafRange, density, leafScale, p0, p1, tq, tipTwig, angA * 0.3);
    growTertiary(tip, dirB, Math.min(0.58, len * r(0.28, 0.38)), dB, species, leafRange, density, leafScale, p0, p1, tq, tipTwig, angB * 0.3);
  };

  const buildTemplate = (tree: TreeSpec) => {
    const leafStart = leaves.length / STRIDE;
    const twigStart = twigs.length / STRIDE;
    curRefZ = tree.refZ;
    resetBoxes();

    // independent seeded stream for each template's trunk & leaders
    R = rng((spec.seed ^ Math.imul(tree.seedTag, 0x85ebca6b)) >>> 0);
    keep = 1;
    K = rng((spec.seed ^ Math.imul(tree.seedTag + 3, 0x165667b1)) >>> 0);

    // combine trunk spine stops and exact bough attachH so every primary bough
    // starts on an exact trunk vertex (zero mid-segment splits)
    const sorted = [...tree.boughs].sort((a, b) => a.attachH - b.attachH);
    const stops: { h: number; plan?: BoughPlan }[] = [];
    for (let i = 1; i <= 10; i++) stops.push({ h: (i / 10) * tree.trunkH });
    for (const bp of sorted) stops.push({ h: bp.attachH, plan: bp });
    stops.sort((a, b) => a.h - b.h);

    let pos: V3 = [0, 0, 0];
    let prevH = 0;
    let curD = tree.trunkD * 1.15;
    let lastDir: V3 = [0, 1, 0];
    let trunkTwig = -1;
    const attachNodes: { plan: BoughPlan; pos: V3; diam: number; twigIdx: number }[] = [];
    const trunkZFloor = WALL_CLEAR + 0.8 - curRefZ;

    for (const st of stops) {
      const dh = st.h - prevH;
      if (dh > 1e-4) {
        const bendX = tree.lean[0] + r(-0.018, 0.018);
        const bendZ = tree.lean[1] + r(-0.018, 0.018);
        const next: V3 = [pos[0] + bendX * dh, pos[1] + dh, Math.max(trunkZFloor, pos[2] + bendZ * dh)];
        lastDir = norm3([next[0] - pos[0], next[1] - pos[1], next[2] - pos[2]]);
        const taper = prevH < 0.8 ? 0.88 : 1 - 0.025 * dh;
        const nextD = Math.max(0.08, curD * taper);
        trunkTwig = emitTwig(pos, next, curD, nextD, NONE, NONE, NONE, NONE, [0, 0, 0, 0], trunkTwig, 0);
        pos = next;
        curD = nextD;
        prevH = st.h;
      }
      if (st.plan) {
        const bDiam = Math.min(curD * 0.72, tree.trunkD * st.plan.diamFrac);
        attachNodes.push({ plan: st.plan, pos, diam: bDiam, twigIdx: trunkTwig });
        curD = pipeRemain(curD, bDiam * 0.72, 0.78);
      }
    }

    // top of central leader forks into two upper crown limbs
    const topP0: Pivot = [pos[0], pos[1], pos[2], pivSeed()];
    const topTq0 = torque(lastDir);
    const leaders: [LeaderPlan, LeaderPlan] = tree.leaders ?? [
      { dir: [-0.64, 0.74, 0.18], length: 3.5, diamFrac: 0.66, density: 0.72, leafScale: 1.06 },
      { dir: [0.46, 0.84, -0.26], length: 2.9, diamFrac: 0.62, density: 0.68, leafScale: 1.0 },
    ];
    for (const ld of leaders) {
      growSecondary(pos, norm3(ld.dir), ld.length, curD * ld.diamFrac, tree.species, tree.leafSize, ld.density, ld.leafScale ?? 1, topP0, topTq0, trunkTwig);
    }

    // Order 1: grow each primary scaffold bough from its exact vertex on the trunk
    let bIdx = 0;
    for (const { plan, pos: bRoot, diam: bDiam, twigIdx: bParentTwig } of attachNodes) {
      const sIdx = plan.seedIdx ?? bIdx;
      bIdx++;
      // independent seeded stream per bough so tuning one bough never disturbs others
      R = rng((spec.seed ^ Math.imul(sIdx + 1, 0x9e3779b1) ^ Math.imul(tree.seedTag, 0x85ebca6b)) >>> 0);
      keep = plan.keep ?? 1;
      K = rng((spec.seed ^ Math.imul(sIdx + 7, 0x27d4eb2f) ^ Math.imul(tree.seedTag, 0x165667b1)) >>> 0);
      const bDir = norm3(plan.dir);
      const p0: Pivot = [bRoot[0], bRoot[1], bRoot[2], pivSeed()];
      const tq0 = torque(bDir);
      const segs = 20;
      const dEnd = Math.max(0.020, bDiam * 0.25);
      const chain = growLimb(
        bRoot,
        bDir,
        plan.length,
        bDiam,
        dEnd,
        segs,
        plan.droop,
        plan.lift,
        0.042,
        p0,
        NONE,
        NONE,
        NONE,
        [tq0, 0, 0, 0],
        bParentTwig,
        1,
        0,
        0.025,
      );

      let side = R() < 0.5 ? 1 : -1;
      for (let s = 0; s < plan.secondaries; s++) {
        const u = 0.26 + (s / Math.max(1, plan.secondaries - 1)) * 0.62 + r(-0.03, 0.03);
        const idx = Math.max(1, Math.min(chain.pts.length - 2, Math.round(u * (chain.pts.length - 1))));
        const p = chain.pts[idx];
        const tang = chain.dirs[Math.min(idx, chain.dirs.length - 1)];
        const [, up] = basis(tang);
        const forkAng = side * r(0.46, 0.78); // 26-45 deg
        const elev = (plan.secElev ?? 0) + (s % 2 === 0 ? r(0.04, 0.24) : r(-0.18, 0.08)) + 0.08 * u;
        const secDir = awayFromWall(p, add3(rotAxis(tang, up, forkAng * 0.68), scale3(up, elev)), curRefZ);
        const secLen = plan.length * r(0.28, 0.40) * (1.08 - 0.28 * u);
        const secD = Math.max(0.017, chain.diams[idx] * r(0.46, 0.60));
        // inner crown is naturally sparser than the outer leafy shell
        const secDens = s === 0 ? plan.density * 0.65 : plan.density;
        growSecondary(p, secDir, secLen, secD, tree.species, tree.leafSize, secDens, plan.leafScale ?? 1, p0, tq0, chain.twigIds[idx], forkAng * 0.32);
        side = -side;
      }

      // terminal fork of primary bough into two co-dominant secondary limbs (Leonardo's rule)
      const tip = chain.pts[chain.pts.length - 1];
      const tDir = chain.dirs[chain.dirs.length - 1];
      const [, tUp] = basis(tDir);
      const tipD = chain.diams[chain.diams.length - 1];
      const tipTwig = chain.twigIds[chain.twigIds.length - 1];
      const split = r(0.42, 0.58);
      const d1 = Math.max(0.014, tipD * Math.pow(split, 1 / LEONARDO));
      const d2 = Math.max(0.013, tipD * Math.pow(1 - split, 1 / LEONARDO));
      const a1 = r(0.40, 0.64);
      const a2 = -r(0.40, 0.64);
      const dir1 = norm3(add3(rotAxis(tDir, tUp, a1 * 0.7), scale3(tUp, (plan.secElev ?? 0) + r(0.02, 0.18))));
      const dir2 = norm3(add3(rotAxis(tDir, tUp, a2 * 0.7), scale3(tUp, (plan.secElev ?? 0) + r(-0.14, 0.12))));
      growSecondary(tip, dir1, plan.length * r(0.28, 0.38), d1, tree.species, tree.leafSize, plan.density, plan.leafScale ?? 1, p0, tq0, tipTwig, a1 * 0.3);
      growSecondary(tip, dir2, plan.length * r(0.25, 0.34), d2, tree.species, tree.leafSize, plan.density, plan.leafScale ?? 1, p0, tq0, tipTwig, a2 * 0.3);
    }

    templates.push({
      leafStart,
      leafCount: leaves.length / STRIDE - leafStart,
      twigStart,
      twigCount: twigs.length / STRIDE - twigStart,
      min: [bMinX, bMinY, bMinZ],
      max: [bMaxX, bMaxY, bMaxZ],
      quads: qBoxes.filter((q) => q.used).map((q) => ({ min: q.min, max: q.max })),
    });
  };

  const xformBox = (box: TreeBox, base: V3, cosY: number, sinY: number, mirror: number, scale: number): TreeBox => {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity;
    let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let cx = 0; cx < 2; cx++) {
      for (let cy = 0; cy < 2; cy++) {
        for (let cz = 0; cz < 2; cz++) {
          const w = xformPoint(
            [cx ? box.max[0] : box.min[0], cy ? box.max[1] : box.min[1], cz ? box.max[2] : box.min[2]],
            base,
            cosY,
            sinY,
            mirror,
            scale,
          );
          if (w[0] < x0) x0 = w[0];
          if (w[1] < y0) y0 = w[1];
          if (w[2] < z0) z0 = w[2];
          if (w[0] > x1) x1 = w[0];
          if (w[1] > y1) y1 = w[1];
          if (w[2] > z1) z1 = w[2];
        }
      }
    }
    return {
      min: [x0 - WIND_PAD, y0 - WIND_PAD, Math.max(0.06, z0 - WIND_PAD)],
      max: [x1 + WIND_PAD, y1 + WIND_PAD, z1 + WIND_PAD],
    };
  };

  const finish = (): Canopy => {
    // Transform each street placement's local bounds and quadrant sub-boxes into world space
    const instances: TreeInstance[] = spec.placements.map((pl) => {
      const tpl = templates[pl.template];
      const cosY = Math.cos(pl.yaw);
      const sinY = Math.sin(pl.yaw);
      const whole = xformBox({ min: tpl.min, max: tpl.max }, pl.base, cosY, sinY, pl.mirror, pl.scale);
      const quads = tpl.quads.map((q) => xformBox(q, pl.base, cosY, sinY, pl.mirror, pl.scale));
      const center: V3 = [
        (whole.min[0] + whole.max[0]) * 0.5,
        (whole.min[1] + whole.max[1]) * 0.5,
        (whole.min[2] + whole.max[2]) * 0.5,
      ];
      // exact tight bounding sphere over actual vertices (smaller than circumscribed AABB sphere)
      let r2 = 0;
      for (let k = 0; k < tpl.leafCount; k++) {
        const o = (tpl.leafStart + k) * STRIDE;
        const w = xformPoint([leaves[o], leaves[o + 1], leaves[o + 2]], pl.base, cosY, sinY, pl.mirror, pl.scale);
        const d2 = (w[0] - center[0]) ** 2 + (w[1] - center[1]) ** 2 + (w[2] - center[2]) ** 2;
        if (d2 > r2) r2 = d2;
      }
      const radius = Math.sqrt(r2) + WIND_PAD + 0.25;
      return {
        template: pl.template,
        base: pl.base,
        cosY,
        sinY,
        mirror: pl.mirror,
        scale: pl.scale,
        seedOff: pl.seedOff,
        clear: pl.clear ?? 0,
        min: whole.min,
        max: whole.max,
        center,
        radius,
        quads,
      };
    });

    return {
      leaves: new Float32Array(leaves),
      leafCount: leaves.length / STRIDE,
      twigs: new Float32Array(twigs),
      twigCount: twigs.length / STRIDE,
      twigParent: new Int32Array(twigParent),
      twigOrder: new Uint8Array(twigOrder),
      leafParentTwig: new Int32Array(leafParentTwig),
      templates,
      instances,
      depths: DEPTHS,
      eye: spec.eye,
    };
  };

  return { buildTemplate, finish };
}

export function buildCanopy(spec: CanopySpec): Canopy {
  const builder = makeCanopyBuilder(spec);
  for (const tree of spec.templates) builder.buildTemplate(tree);
  return builder.finish();
}

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** grows the same deterministic canopy one template per macrotask so initial load stays under the 50 ms long-task budget */
export async function buildCanopyAsync(spec: CanopySpec): Promise<Canopy> {
  const builder = makeCanopyBuilder(spec);
  for (const tree of spec.templates) {
    builder.buildTemplate(tree);
    await yieldTask();
  }
  return builder.finish();
}

const cachedCanopy = new Map<"paper" | "garden", Promise<Canopy>>();

/** shared cached canopy per tone so the pencil sketch and WebGL scene never grow the trees twice */
export function getCanopyAsync(tone: "paper" | "garden"): Promise<Canopy> {
  let p = cachedCanopy.get(tone);
  if (!p) {
    p = buildCanopyAsync(CANOPY[tone]);
    cachedCanopy.set(tone, p);
  }
  return p;
}

// ---------------------------------------------------------------------------
// Leaf silhouettes, drawn once into a 4x2 atlas (alpha = leaf). Each tile has
// the petiole's base right at the top centre (v = 0) and the tip at the bottom (v = 1).

const TILE_PX = 256;

export function drawAtlas(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = TILE_PX * ATLAS_COLS;
  c.height = TILE_PX * ATLAS_ROWS;
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  g.fillStyle = "#fff";
  g.strokeStyle = "#fff";
  g.lineCap = "round";
  const tile = (i: number, draw: (g: CanvasRenderingContext2D) => void) => {
    g.save();
    g.translate((i % ATLAS_COLS) * TILE_PX + TILE_PX / 2, Math.floor(i / ATLAS_COLS) * TILE_PX);
    g.beginPath();
    g.rect(-TILE_PX / 2, 0, TILE_PX, TILE_PX);
    g.clip();
    draw(g);
    g.restore();
  };
  tile(TILE.maple, (g) => maple(g, 0));
  tile(TILE.maple2, (g) => maple(g, 1));
  tile(TILE.linden, linden);
  tile(TILE.locust, (g) => locust(g, 0));
  tile(TILE.locust + 1, (g) => locust(g, 1));
  tile(TILE.locust + 2, (g) => locust(g, 2));
  tile(TILE.maple3, (g) => maple(g, 2));
  tile(TILE.maple4, (g) => maple(g, 3));
  return c;
}

/** polar outline from the blade base, angle 0 = along the midrib (canvas +y) */
function polar(g: CanvasRenderingContext2D, base: V2, r: (th: number) => number) {
  g.beginPath();
  const N = 900;
  for (let i = 0; i <= N; i++) {
    const th = -Math.PI + (i / N) * Math.PI * 2;
    const rr = r(th);
    const x = base[0] + Math.sin(th) * rr;
    const y = base[1] + Math.cos(th) * rr;
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.closePath();
  g.fill();
}

/** short fleshy sinus collar right where the 3D woody petiole joins the blade */
function sinusCollar(g: CanvasRenderingContext2D, base: V2, w: number) {
  g.lineWidth = w;
  g.beginPath();
  g.moveTo(base[0], base[1] - 18);
  g.lineTo(base[0], base[1] + 6);
  g.stroke();
}

const MAPLE_SINUS_Y = Math.round(SINUS_V * TILE_PX);

const MAPLE_VARIANTS = [
  // 0: classic balanced mature Norway maple
  {
    R: 124,
    K: 14,
    serr: 0.011,
    lobes: [
      { a: 0, l: 1.0, w: 0.64 },
      { a: 1.02, l: 0.95, w: 0.62 },
      { a: -1.02, l: 0.95, w: 0.62 },
      { a: 2.08, l: 0.50, w: 0.50 },
      { a: -2.08, l: 0.50, w: 0.50 },
    ],
  },
  // 1: gently asymmetric mid-crown leaf
  {
    R: 124,
    K: 14,
    serr: 0.013,
    lobes: [
      { a: 0.05, l: 0.96, w: 0.61 },
      { a: 1.00, l: 1.00, w: 0.64 },
      { a: -1.07, l: 0.89, w: 0.59 },
      { a: 2.10, l: 0.46, w: 0.49 },
      { a: -2.03, l: 0.54, w: 0.51 },
    ],
  },
  // 2: broad sun-crown leaf with deeper rounded sinuses & lively edge teeth
  {
    R: 125,
    K: 15,
    serr: 0.015,
    lobes: [
      { a: -0.04, l: 0.98, w: 0.66 },
      { a: 1.07, l: 0.97, w: 0.65 },
      { a: -0.99, l: 0.99, w: 0.63 },
      { a: 2.14, l: 0.53, w: 0.52 },
      { a: -2.11, l: 0.48, w: 0.48 },
    ],
  },
  // 3: graceful slender-lobed outer-shoot leaf with elongated acuminate tips
  {
    R: 123,
    K: 14.5,
    serr: 0.012,
    lobes: [
      { a: 0.03, l: 1.05, w: 0.56 },
      { a: 0.96, l: 0.92, w: 0.56 },
      { a: -1.04, l: 0.95, w: 0.57 },
      { a: 2.02, l: 0.46, w: 0.47 },
      { a: -2.07, l: 0.49, w: 0.48 },
    ],
  },
] as const;

/** exact Norway maple polar radius in 256 px atlas space (shared by WebGL atlas and pencil sketch) */
export function mapleRadius(th: number, variant: number): number {
  const spec = MAPLE_VARIANTS[((variant % 4) + 4) % 4];
  const wrap = (d: number) => {
    const ad = Math.abs(d);
    return ad > Math.PI ? Math.PI * 2 - ad : ad;
  };
  let acc = 0;
  for (const lb of spec.lobes) {
    const u = wrap(th - lb.a) / lb.w;
    let v = Math.pow(Math.max(0, 1 - u * u), 0.55) * lb.l;
    v += 0.17 * lb.l * Math.pow(Math.max(0, 1 - u / 0.155), 1.4);
    if (lb.l > 0.78) {
      for (const tu of [0.48, -0.48, 0.76, -0.76]) {
        const d = Math.abs(u - tu);
        v += (Math.abs(tu) > 0.6 ? 0.075 : 0.105) * lb.l * Math.pow(Math.max(0, 1 - d / 0.09), 1.3);
      }
    }
    acc += Math.exp(v * spec.K);
  }
  acc += Math.exp(0.12 * spec.K);
  const baseR = (Math.log(acc) / spec.K) * spec.R;
  // gentle fine organic margin wave + subtle serration hint along outer lobe rims
  const edgeWave = 1 + spec.serr * Math.sin(th * 19 + variant * 1.7) * Math.min(1, baseR / 95);
  return baseR * edgeWave;
}

/** Norway maple: five broad lobes and two small basal ones, each lobe drawn
 * out into a fine point with a couple of long teeth, the sinuses rounded and
 * cut about half way in */
function maple(g: CanvasRenderingContext2D, variant: number) {
  const base: V2 = [0, MAPLE_SINUS_Y];
  sinusCollar(g, base, 7.0);
  polar(g, base, (th) => mapleRadius(th, variant));
}

/** littleleaf linden: a heart, finely serrate, with a short drawn-out tip */
function linden(g: CanvasRenderingContext2D) {
  const base: V2 = [0, MAPLE_SINUS_Y];
  sinusCollar(g, base, 6.0);
  const R = 104;
  polar(g, base, (th) => {
    const c = 0.5 * (1 + Math.cos(th));
    let rr = R * (0.16 + 0.9 * Math.pow(c, 0.85));
    rr += R * 0.2 * Math.pow(Math.max(0, 1 - Math.abs(th) / 0.3), 2.5);
    const saw = (th * 30) / (Math.PI * 2);
    rr *= 1 + 0.018 * (saw - Math.floor(saw));
    return rr;
  });
}

/** honey locust: a pinnate frond, 9-14 pairs of small oblong leaflets on a
 * rachis, sub-opposite, longest a little below the middle, raked toward the tip */
function locust(g: CanvasRenderingContext2D, variant: number) {
  const V = [
    { pairs: 11, len: 23, wid: 7.6, bow: 7, rake: 0.5, stag: 3 },
    { pairs: 13, len: 20, wid: 6.8, bow: -6, rake: 0.58, stag: 2.4 },
    { pairs: 9, len: 26, wid: 8.6, bow: 10, rake: 0.44, stag: 4 },
  ][variant];
  const rachis = (t: number): V2 => [V.bow * 4 * t * (1 - t) - 3 * t * t, t * 242];
  g.lineWidth = 3.8;
  g.beginPath();
  for (let k = 0; k <= 24; k++) {
    const [x, y] = rachis(k / 24);
    if (k === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.stroke();
  const n = V.pairs;
  for (let i = 0; i < n; i++) {
    const t = 0.12 + (i / (n - 1)) * 0.8;
    const [x, y] = rachis(t);
    const size = 1 - 0.6 * Math.abs(t - 0.42) - (variant === 1 && i % 3 === 0 ? 0.08 : 0);
    for (const s of [-1, 1]) {
      const phi = s * (Math.PI / 2 - V.rake - t * 0.2);
      const dx = Math.sin(phi);
      const dy = Math.cos(phi);
      const len = V.len * size;
      g.beginPath();
      g.ellipse(x + dx * (len + 1.5), y + s * V.stag + dy * (len + 1.5), len, V.wid * size, Math.atan2(dy, dx), 0, Math.PI * 2);
      g.fill();
    }
  }
  const [tx, ty] = rachis(0.97);
  g.beginPath();
  g.ellipse(tx, ty - 6, V.wid * 0.9, V.len * 0.75, 0, 0, Math.PI * 2);
  g.fill();
}
