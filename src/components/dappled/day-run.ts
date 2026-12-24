// Press and hold the wall and the day runs: the sun's clock hurries on while
// the hand stays down, and eases home to now when it lifts. Pure maths, no
// DOM; scene.ts asks it for the light on each frame of a hold and leaves it
// alone otherwise. Only the light runs: the wind, birds and cars keep real time.

import { lampPos, lightAt, sunPosition, wallDir, type Light, type RGB, type SkyWeather, type Tone, type Vec3 } from "./sky";

export type DayRun = {
  /** the hand is down, or the light is still on its way back */
  readonly active: boolean;
  /** half the way the shadows slid since the last frame: metres on the wall per metre of depth */
  readonly smear: number;
  hold(on: boolean): void;
  /** the light `dt` seconds after the last call, `now` being the wall's real instant */
  step(dt: number, now: number, weather?: SkyWeather): Light;
};

/** minutes of day per second of holding: through the dark, near the horizon, in full day */
const PACE = { night: 960, low: 10, day: 55 };
/** seconds for the run to get going */
const EASE_IN = 0.6;
/** the eye's lag, seconds: the lamp and the sun's last minute come and go over a few frames, and a run coasts to a stop */
const EYE = 0.25;
/** seconds home: a short run slides back, a long one or one into another light takes its time */
const HOME: [number, number] = [0.55, 1.36];
/** a beam this faint (display-linear) no longer shows its shadows */
const FAINT = 2e-3;

const lum = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * How fast the day runs, by where the sun is. The wall changes most in the
 * minutes round sunrise and sunset (slowest as the disc itself goes), and not
 * at all once the lamp has the night to itself. By day the shadows of a sun
 * glancing along the wall race across it, so the hours either side of its
 * coming round the corner are taken slower too. Blended by ratio, so no
 * change of pace is felt as a step.
 */
export function pace(ms: number) {
  const { el, az } = sunPosition(ms);
  const day = smooth(2, 14, el);
  const night = smooth(-7.5, -11.5, el);
  const disc = smooth(0.8, 0.1, el) * smooth(-1.1, -0.45, el);
  const facing = wallDir(el, az)[2];
  const glancing = smooth(-0.08, 0.02, facing) * smooth(0.75, 0.1, facing);
  return PACE.low * (PACE.day / PACE.low) ** (day * (1 - 0.55 * glancing)) * (PACE.night / PACE.low) ** night * (1 - 0.8 * disc);
}

/**
 * Part way from one light to another, straight across: the shadows slide from
 * where they were to where they will be. One beam is on the wall at a time:
 * the first fades right out before the next one's shadows come in.
 */
function mixLight(a: Light, b: Light, t: number, beam = lum(a.direct) > FAINT ? a : b): Light {
  const n = (x: number, y: number) => x + (y - x) * t;
  const v = <T extends RGB | Vec3>(x: T, y: T) => [n(x[0], y[0]), n(x[1], y[1]), n(x[2], y[2])] as T;
  const same = a.key === b.key;
  const dir = v(a.dir, b.dir);
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  return {
    ...b,
    key: beam.key,
    dir: [dir[0] / len, dir[1] / len, dir[2] / len],
    point: n(a.point, b.point),
    direct: v(a.direct, same || beam === b ? b.direct : [0, 0, 0]),
    sky: v(a.sky, b.sky),
    bounce: v(a.bounce, b.bounce),
    fill: v(a.fill, b.fill),
    domeTint: v(a.domeTint, b.domeTint),
    dome: n(a.dome, b.dome),
    afterglow: n(a.afterglow, b.afterglow),
    shade: n(a.shade, b.shade),
    cast: n(a.cast, b.cast),
    meter: n(a.meter, b.meter),
    graze: same ? n(a.graze, b.graze) : beam.graze,
    glassProj: same ? [n(a.glassProj[0], b.glassProj[0]), n(a.glassProj[1], b.glassProj[1])] : beam.glassProj,
    wb: v(a.wb, b.wb),
    // (cd/m^2 run over decades from noon to night, and the eye reads them so)
    lvScale: a.lvScale * (b.lvScale / a.lvScale) ** t,
    litY: n(a.litY, b.litY),
    gradeK: n(a.gradeK, b.gradeK),
    lampOn: n(a.lampOn, b.lampOn),
  };
}

/**
 * The way home from one beam to another (the sun, its reflection, the lamp):
 * the first thins out, as when a cloud passes, its light spread over the wall
 * meanwhile, and the other comes up in its place.
 */
function crossLight(a: Light, b: Light, t: number): Light {
  const L = mixLight(a, b, t);
  const beam = t < 0.5 ? a : b;
  const c = Math.abs(1 - 2 * t);
  const direct = beam.direct.map((x) => x * c * c) as RGB;
  const spread = 0.85 * Math.max(0, lum(a.direct) * (1 - t) + lum(b.direct) * t - lum(direct));
  return { ...L, key: beam.key, direct, sky: L.sky.map((x) => x + spread) as RGB, graze: beam.graze, glassProj: beam.glassProj };
}

export function createDayRun(tone: Tone): DayRun {
  const lamp = lampPos(tone);
  let held = false;
  let active = false;
  /** how far ahead of now the wall is, ms */
  let ahead = 0;
  /** 0..1, how far the run has got going */
  let going = 0;
  /** 0..1 of the way home, how long that takes in all, and whether to another beam */
  let home = 0;
  let homeIn = 0;
  let across = false;
  /** the running light as the eye has it, and the light last given out */
  let seen: Light | null = null;
  let shown: Light | null = null;
  let smear = 0;

  const finish = () => {
    active = false;
    ahead = 0;
    going = 0;
    home = 0;
    seen = null;
    shown = null;
    smear = 0;
  };

  /** the projection's slope across the wall, sun's or lamp's */
  const slope = (L: Light, i: 0 | 1) => (L.dir[i] / L.dir[2]) * (1 - L.point) + (lamp[i] / lamp[2]) * L.point;

  return {
    get active() {
      return active;
    },
    get smear() {
      return smear;
    },
    hold(on) {
      if (on === held) return;
      held = on;
      if (on && active) {
        // pressed again on the way home: on from the light that is showing,
        // with the clock at whichever end of the way back is nearer
        if (home > 0.5) ahead = 0;
        going = 0;
        seen = shown;
      }
      active = true;
      home = 0;
    },
    step(dt, now, weather) {
      const real = lightAt(now, tone, weather);
      going = held ? Math.min(1, going + dt / EASE_IN) : 0;
      const k = smooth(0, 1, going);
      // (in small steps, so the dark hours never leap past dawn in one frame)
      const steps = k > 0 ? Math.ceil(dt / 0.004) : 0;
      for (let i = 0; i < steps; i++) ahead += (dt / steps) * k * pace(now + ahead) * 60000;
      seen = seen ? mixLight(seen, lightAt(now + ahead, tone, weather), 1 - Math.exp((-dt / EYE) * (held ? going : 1))) : real;
      let next = seen;
      if (!held) {
        // home by the shortest way: from this light straight to now's, never
        // back through the sunsets and nights between
        if (!home) {
          const turn = Math.hypot(slope(seen, 0) - slope(real, 0), slope(seen, 1) - slope(real, 1));
          across = seen.key !== real.key;
          homeIn = HOME[0] + (HOME[1] - HOME[0]) * (across ? 1 : smooth(0, 0.8, turn));
        }
        home = Math.min(1, home + dt / homeIn);
        const t = smooth(0, 1, home);
        next = home >= 1 ? real : across ? crossLight(seen, real, t) : mixLight(seen, real, t, real);
      }
      const was = shown ?? next;
      smear = 0.5 * Math.hypot(slope(next, 0) - slope(was, 0), slope(next, 1) - slope(was, 1));
      if (home < 1) shown = next;
      else finish();
      return next;
    },
  };
}
