// Camera projection helper shared by the Golden Gate pencil sketch: maps any
// direction (azimuth, elevation in deg) into [0..1] fractions of a box of the
// given aspect ratio, using the exact same frame() geometry as the WebGL
// renderer so the pencil sketch and photograph land on top of each other.

import { enu, type Vec3 } from "./astro";
import { frame } from "./world";

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** where a direction (azimuth, elevation in deg) lands in a box of this aspect: fractions from the left and from the top */
export function placer(aspect: number) {
  const W = 1000 * aspect;
  const H = 1000;
  const fr = frame(W, H, 2.2);
  const cy = Math.cos(fr.yaw);
  const sy = Math.sin(fr.yaw);
  const cp = Math.cos(fr.pitch);
  const sp = Math.sin(fr.pitch);
  const fw: Vec3 = [sy * cp, cy * cp, sp];
  const rt: Vec3 = [cy, -sy, 0];
  const up: Vec3 = [-sy * sp, -cy * sp, cp];
  return (az: number, el: number): [number, number] => {
    const d = enu(az, el);
    const z = dot(d, fw);
    return [0.5 + (fr.f * dot(d, rt)) / z / W, 0.5 - (fr.f * dot(d, up)) / z / H];
  };
}
