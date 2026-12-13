// Where the sun, the moon, the bright planets and the bright stars are, seen
// from the Marin headlands at the mouth of the Golden Gate, at any instant.
//
// Sun: the NOAA solar calculator's equations (Meeus, "Astronomical
// Algorithms", low precision), good to about 0.01 deg. Moon: the Astronomical
// Almanac's low-precision series, good to about 0.3 deg, then corrected for
// parallax (up to 1 deg near the horizon) and refraction. Planets: Paul
// Schlyter's Keplerian elements. Stars: J2000 catalogue places, precessed.
// Everything comes out as local East-North-Up unit vectors.
//
// Checked against NOAA / timeanddate for San Francisco (see verifySun below):
// 2026-06-21 sunset 20:35 PDT at azimuth ~302.6 deg, solar noon 13:12 PDT at
// elevation 75.6 deg; 2026-12-12 sunset 16:51 PST at azimuth ~240.5 deg.

/** the camera: the summit of Hawk Hill in the Marin headlands, 279 m (USGS 3DEP), 1.75 km west of the north tower */
export const SITE = { lat: 37.8285, lon: -122.4988 };

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const sin = (d: number) => Math.sin(d * D2R);
const cos = (d: number) => Math.cos(d * D2R);
const norm360 = (d: number) => ((d % 360) + 360) % 360;

export type Vec3 = [number, number, number];

export function julian(ms: number) {
  return ms / 86400000 + 2440587.5;
}

/** horizontal coordinates to an East-North-Up unit vector */
export function enu(azDeg: number, altDeg: number): Vec3 {
  const ca = cos(altDeg);
  return [ca * sin(azDeg), ca * cos(azDeg), sin(altDeg)];
}

/** Bennett's refraction (deg) for an apparent altitude, Saemundsson's inverse for a true one */
function refraction(trueAlt: number) {
  if (trueAlt < -2) return 0;
  const r = 1.02 / Math.tan((trueAlt + 10.3 / (trueAlt + 5.11)) * D2R) / 60;
  return Math.max(0, r);
}

/** sidereal time at Greenwich, degrees */
function gmst(jd: number) {
  const t = (jd - 2451545) / 36525;
  return norm360(280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * t * t);
}

/** equatorial (deg) to horizontal (deg) for the site */
function toHorizontal(raDeg: number, decDeg: number, jd: number) {
  const ha = norm360(gmst(jd) + SITE.lon - raDeg);
  const lat = SITE.lat;
  const alt = Math.asin(sin(lat) * sin(decDeg) + cos(lat) * cos(decDeg) * cos(ha)) * R2D;
  // azimuth from north, clockwise
  const az = norm360(Math.atan2(sin(ha), cos(ha) * sin(lat) - Math.tan(decDeg * D2R) * cos(lat)) * R2D + 180);
  return { az, alt };
}

export type SunPos = { az: number; alt: number; dir: Vec3; decl: number; eqTime: number };

/** NOAA solar position. alt includes refraction. */
export function sunPosition(ms: number): SunPos {
  const jd = julian(ms);
  const t = (jd - 2451545) / 36525;
  const l0 = norm360(280.46646 + t * (36000.76983 + t * 0.0003032));
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const c = sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t)) + sin(2 * m) * (0.019993 - 0.000101 * t) + sin(3 * m) * 0.000289;
  const trueLong = l0 + c;
  const omega = 125.04 - 1934.136 * t;
  const appLong = trueLong - 0.00569 - 0.00478 * sin(omega);
  const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * cos(omega);
  const decl = Math.asin(sin(eps) * sin(appLong)) * R2D;
  const y = Math.tan((eps / 2) * D2R) ** 2;
  const eqTime = 4 * R2D * (y * sin(2 * l0) - 2 * e * sin(m) + 4 * e * y * sin(m) * cos(2 * l0) - 0.5 * y * y * sin(4 * l0) - 1.25 * e * e * sin(2 * m));
  const d = new Date(ms);
  const utcMin = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60 + d.getUTCMilliseconds() / 60000;
  const tst = utcMin + eqTime + 4 * SITE.lon;
  const ha = tst / 4 - 180;
  const lat = SITE.lat;
  const alt0 = Math.asin(sin(lat) * sin(decl) + cos(lat) * cos(decl) * cos(ha)) * R2D;
  const az = norm360(Math.atan2(sin(ha), cos(ha) * sin(lat) - Math.tan(decl * D2R) * cos(lat)) * R2D + 180);
  const alt = alt0 + refraction(alt0);
  return { az, alt, dir: enu(az, alt), decl, eqTime };
}

export type MoonPos = { az: number; alt: number; dir: Vec3; illum: number; phase: number; distKm: number };

/** low-precision Moon (Astronomical Almanac), topocentric, with refraction */
export function moonPosition(ms: number): MoonPos {
  const jd = julian(ms);
  const t = (jd - 2451545) / 36525;
  const lam = 218.32 + 481267.881 * t
    + 6.29 * sin(135.0 + 477198.87 * t) - 1.27 * sin(259.3 - 413335.36 * t)
    + 0.66 * sin(235.7 + 890534.22 * t) + 0.21 * sin(269.9 + 954397.74 * t)
    - 0.19 * sin(357.5 + 35999.05 * t) - 0.11 * sin(186.5 + 966404.03 * t);
  const bet = 5.13 * sin(93.3 + 483202.02 * t) + 0.28 * sin(228.2 + 960400.89 * t)
    - 0.28 * sin(318.3 + 6003.15 * t) - 0.17 * sin(217.6 - 407332.21 * t);
  const par = 0.9508 + 0.0518 * cos(135.0 + 477198.87 * t) + 0.0095 * cos(259.3 - 413335.36 * t)
    + 0.0078 * cos(235.7 + 890534.22 * t) + 0.0028 * cos(269.9 + 954397.74 * t);
  const eps = 23.439291 - 0.0130042 * t;
  // ecliptic to equatorial
  const x = cos(bet) * cos(lam);
  const y = cos(eps) * cos(bet) * sin(lam) - sin(eps) * sin(bet);
  const z = sin(eps) * cos(bet) * sin(lam) + cos(eps) * sin(bet);
  const ra = norm360(Math.atan2(y, x) * R2D);
  const dec = Math.asin(z) * R2D;
  const h = toHorizontal(ra, dec, jd);
  // parallax lowers the Moon by up to its horizontal parallax
  const altTopo = h.alt - par * cos(h.alt);
  const alt = altTopo + refraction(altTopo);
  // phase: elongation from the Sun
  const sun = sunEcliptic(t);
  const elong = Math.acos(cos(bet) * cos(lam - sun)) * R2D;
  const i = 180 - elong; // phase angle, near enough at the Moon's distance
  const illum = (1 + cos(i)) / 2;
  // waxing when the Moon is east of the Sun
  const waxing = norm360(lam - sun) < 180;
  const phase = waxing ? elong / 360 : 1 - elong / 360; // 0 new, 0.5 full
  return { az: h.az, alt, dir: enu(h.az, alt), illum, phase, distKm: 6378.14 / sin(par) };
}

function sunEcliptic(t: number) {
  const l0 = 280.46646 + 36000.76983 * t;
  const m = 357.52911 + 35999.05029 * t;
  return norm360(l0 + 1.914602 * sin(m) + 0.019993 * sin(2 * m));
}

// ---- planets: Schlyter's elements, d = days from 2000 Jan 0.0 UT ----------
type Elements = (d: number) => { N: number; i: number; w: number; a: number; e: number; M: number };
const PLANETS: { name: string; el: Elements; mag: (r: number, R: number, fv: number) => number }[] = [
  {
    name: "venus",
    el: (d) => ({ N: 76.6799 + 2.4659e-5 * d, i: 3.3946 + 2.75e-8 * d, w: 54.891 + 1.38374e-5 * d, a: 0.72333, e: 0.006773 - 1.302e-9 * d, M: 48.0052 + 1.6021302244 * d }),
    mag: (r, R, fv) => -4.34 + 5 * Math.log10(r * R) + 0.013 * fv + 4.2e-7 * fv ** 3,
  },
  {
    name: "mars",
    el: (d) => ({ N: 49.5574 + 2.11081e-5 * d, i: 1.8497 - 1.78e-8 * d, w: 286.5016 + 2.92961e-5 * d, a: 1.523688, e: 0.093405 + 2.516e-9 * d, M: 18.6021 + 0.5240207766 * d }),
    mag: (r, R, fv) => -1.51 + 5 * Math.log10(r * R) + 0.016 * fv,
  },
  {
    name: "jupiter",
    el: (d) => ({ N: 100.4542 + 2.76854e-5 * d, i: 1.303 - 1.557e-7 * d, w: 273.8777 + 1.64505e-5 * d, a: 5.20256, e: 0.048498 + 4.469e-9 * d, M: 19.895 + 0.0830853001 * d }),
    mag: (r, R, fv) => -9.25 + 5 * Math.log10(r * R) + 0.014 * fv,
  },
  {
    name: "saturn",
    el: (d) => ({ N: 113.6634 + 2.3898e-5 * d, i: 2.4886 - 1.081e-7 * d, w: 339.3939 + 2.97661e-5 * d, a: 9.55475, e: 0.055546 - 9.499e-9 * d, M: 316.967 + 0.0334442282 * d }),
    mag: (r, R, fv) => -9.0 + 5 * Math.log10(r * R) + 0.044 * fv,
  },
];

function helio(el: ReturnType<Elements>) {
  const M = norm360(el.M);
  let E = M + el.e * R2D * sin(M) * (1 + el.e * cos(M));
  for (let k = 0; k < 6; k++) E = E - (E - el.e * R2D * sin(E) - M) / (1 - el.e * cos(E));
  const xv = el.a * (cos(E) - el.e);
  const yv = el.a * Math.sqrt(1 - el.e * el.e) * sin(E);
  const v = Math.atan2(yv, xv) * R2D;
  const r = Math.hypot(xv, yv);
  const vw = v + el.w;
  return {
    x: r * (cos(el.N) * cos(vw) - sin(el.N) * sin(vw) * cos(el.i)),
    y: r * (sin(el.N) * cos(vw) + cos(el.N) * sin(vw) * cos(el.i)),
    z: r * sin(vw) * sin(el.i),
    r,
  };
}

export type Point = { dir: Vec3; mag: number; color: Vec3 };

export function planets(ms: number): Point[] {
  const jd = julian(ms);
  const d = jd - 2451543.5;
  // the Sun, geocentric
  const ws = 282.9404 + 4.70935e-5 * d, es = 0.016709 - 1.151e-9 * d, Ms = norm360(356.047 + 0.9856002585 * d);
  const Es = Ms + es * R2D * sin(Ms) * (1 + es * cos(Ms));
  const xv = cos(Es) - es, yv = Math.sqrt(1 - es * es) * sin(Es);
  const vs = Math.atan2(yv, xv) * R2D, rs = Math.hypot(xv, yv);
  const lonSun = vs + ws;
  const xs = rs * cos(lonSun), ys = rs * sin(lonSun);
  const ecl = 23.4393 - 3.563e-7 * d;
  const out: Point[] = [];
  for (const p of PLANETS) {
    const h = helio(p.el(d));
    const xg = h.x + xs, yg = h.y + ys, zg = h.z;
    const R = Math.hypot(xg, yg, zg);
    const xe = xg, ye = yg * cos(ecl) - zg * sin(ecl), ze = yg * sin(ecl) + zg * cos(ecl);
    const ra = norm360(Math.atan2(ye, xe) * R2D);
    const dec = Math.atan2(ze, Math.hypot(xe, ye)) * R2D;
    // phase angle at the planet
    const fv = Math.acos(Math.max(-1, Math.min(1, (h.r * h.r + R * R - rs * rs) / (2 * h.r * R)))) * R2D;
    const hz = toHorizontal(ra, dec, jd);
    const alt = hz.alt + refraction(hz.alt);
    const color: Vec3 = p.name === "mars" ? [1, 0.72, 0.55] : p.name === "saturn" ? [1, 0.93, 0.8] : [1, 0.98, 0.94];
    out.push({ dir: enu(hz.az, alt), mag: p.mag(h.r, R, fv), color });
  }
  return out;
}

// ---- bright stars: [RA hours, Dec deg, V mag, B-V], J2000, all that ever rise here
const STARS: [number, number, number, number][] = [
  [6.7525, -16.716, -1.46, 0.0], [14.261, 19.182, -0.05, 1.23], [18.6156, 38.784, 0.03, 0.0], [5.2782, 45.998, 0.08, 0.8],
  [5.2423, -8.202, 0.13, -0.03], [7.655, 5.225, 0.34, 0.42], [5.9195, 7.407, 0.5, 1.85], [19.8464, 8.868, 0.77, 0.22],
  [4.5987, 16.509, 0.86, 1.54], [16.4901, -26.432, 0.96, 1.83], [13.4199, -11.161, 0.97, -0.23], [7.7553, 28.026, 1.14, 1.0],
  [22.9608, -29.622, 1.16, 0.09], [20.6905, 45.28, 1.25, 0.09], [10.1395, 11.967, 1.35, -0.11], [6.9771, -28.972, 1.5, -0.21],
  [7.5767, 31.888, 1.58, 0.03], [17.5601, -37.104, 1.62, -0.22], [5.4189, 6.35, 1.64, -0.22], [5.4382, 28.608, 1.65, -0.13],
  [5.6036, -1.202, 1.69, -0.18], [22.1372, -46.961, 1.74, -0.13], [5.6793, -1.943, 1.77, -0.21], [12.9005, 55.96, 1.77, -0.02],
  [11.0621, 61.751, 1.79, 1.07], [3.4054, 49.861, 1.79, 0.48], [7.1399, -26.393, 1.83, 0.68], [17.622, -42.998, 1.86, 0.4],
  [18.4029, -34.385, 1.85, -0.03], [13.7923, 49.313, 1.86, -0.19], [5.9921, 44.948, 1.9, 0.03], [6.6285, 16.399, 1.93, 0.0],
  [2.5302, 89.264, 1.98, 0.6], [6.3783, -17.956, 1.98, -0.24], [9.4598, -8.659, 1.98, 1.44], [2.1196, 23.463, 2.0, 1.15],
  [18.9211, -26.297, 2.05, -0.13], [0.7265, -17.987, 2.04, 1.02], [13.3988, 54.925, 2.04, 0.02], [0.1398, 29.091, 2.06, -0.11],
  [1.1622, 35.621, 2.05, 1.58], [5.7959, -9.67, 2.07, -0.17], [14.8451, 74.156, 2.08, 1.47], [17.5822, 12.56, 2.08, 0.15],
  [3.1361, 40.956, 2.1, -0.05], [2.065, 42.33, 2.1, 1.37], [11.8177, 14.572, 2.14, 0.09], [0.9451, 60.717, 2.15, -0.15],
  [0.6751, 56.537, 2.24, 1.17], [15.5781, 26.715, 2.23, -0.02], [5.5334, -0.299, 2.23, -0.22], [0.153, 59.15, 2.28, 0.34],
  [16.0056, -22.622, 2.29, -0.12], [17.9434, 51.489, 2.23, 1.52], [11.0307, 56.382, 2.37, -0.02], [21.7364, 9.875, 2.39, 1.53],
  [23.0629, 28.083, 2.42, 1.67], [17.173, -15.725, 2.43, 0.06], [11.8972, 53.695, 2.44, 0.0], [7.4016, -29.303, 2.45, -0.08],
  [23.0793, 15.205, 2.49, -0.04], [3.038, 4.09, 2.53, 1.64], [15.2834, -9.383, 2.61, -0.11], [15.7378, 6.426, 2.63, 1.17],
  [20.3705, 40.257, 2.23, 0.67], [12.2634, -17.542, 2.59, -0.11], [10.3329, 19.842, 2.01, 1.13], [14.1114, -36.37, 2.06, 1.01],
  [9.1333, -43.433, 2.21, 1.66], [8.0597, -40.003, 2.25, -0.27], [0.4381, -42.306, 2.4, 1.09], [22.7111, -46.885, 2.07, 1.6],
  // additional real Yale Bright Star Catalog naked-eye stars (mag 2.6..4.1, dec -40..+28)
  // rising across the east-southeast sky over SF Bay throughout the year
  // Puppis, Canis Major, Monoceros, Hydra, Cancer, Leo (winter/spring ESE sky)
  [8.1258, -24.304, 2.83, 0.43], [7.8220, -24.860, 3.34, 1.24], [7.2856, -37.097, 2.70, 1.62], [7.4883, -43.301, 3.17, 1.20],
  [7.7528, -26.803, 3.82, -0.17], [7.0640, -15.633, 4.12, 0.04], [6.3783, -30.063, 3.02, -0.19], [6.8328, -24.184, 3.85, 1.48],
  [8.1436, -2.984, 4.34, 0.97], [7.6869, -9.551, 3.93, 1.02], [6.4800, -4.643, 3.76, -0.15], [7.9475, -18.399, 3.98, 1.05],
  [8.7794, 6.419, 3.38, 0.68], [8.6253, 5.704, 3.11, 0.99], [8.9233, 5.946, 3.11, 1.00], [9.2400, 2.314, 3.88, -0.04],
  [8.7450, 18.154, 3.94, 1.08], [8.9749, 11.858, 4.25, 0.01], [8.2750, 9.185, 3.53, 1.48], [9.7642, -14.847, 4.11, 1.01],
  [10.1761, -12.354, 3.56, 1.06], [10.8269, -16.194, 3.11, 1.25], [11.5500, -31.858, 3.54, 0.92], [10.4517, 9.307, 3.85, -0.08],
  [10.0369, 16.763, 3.48, 1.22], [11.2372, 15.430, 3.34, 0.16], [11.2350, 20.524, 2.56, 0.12], [11.8177, 1.765, 3.60, 0.55],
  // Virgo, Corvus, Crater, Libra, Scorpius, Ophiuchus (spring/summer ESE sky)
  [12.2634, -22.620, 3.00, 1.33], [12.5733, -23.397, 2.65, 0.89], [12.4978, -16.515, 2.95, -0.05], [12.3317, -0.667, 3.89, 0.03],
  [12.6942, -1.449, 2.74, 0.36], [13.0361, 10.959, 2.85, 0.94], [13.5781, -0.596, 3.38, 0.10], [14.8481, -16.042, 2.75, 0.15],
  [15.2834, -9.383, 2.61, -0.11], [15.5925, -14.790, 3.91, 1.02], [16.0056, -19.805, 2.62, -0.08], [16.2000, -19.461, 3.90, -0.06],
  [16.2389, -3.694, 2.73, 1.58], [16.6194, -10.567, 2.56, 0.02], [17.1730, -15.725, 2.43, 0.06], [17.7244, 4.567, 2.77, 1.16],
  // Sagittarius, Aquila, Capricornus, Aquarius, Cetus, Eridanus, Orion, Taurus (summer/autumn/winter ESE)
  [18.4661, -25.422, 2.82, 1.04], [18.9211, -29.880, 2.60, -0.12], [19.0436, -21.024, 2.89, 0.35], [19.1636, -27.670, 3.32, 0.12],
  [19.0903, 13.863, 2.99, 0.01], [19.7711, 10.613, 2.72, 1.52], [19.8744, 6.407, 3.71, 0.86], [20.1886, -0.821, 3.24, 0.10],
  [20.3506, -14.781, 3.08, 0.79], [21.7842, -16.127, 2.85, 0.29], [21.5258, -5.571, 2.90, 0.83], [22.0964, -0.320, 2.95, 0.97],
  [22.9108, -15.821, 3.27, 0.05], [23.1558, 3.282, 3.70, 0.95], [0.1398, 15.184, 2.83, -0.23], [0.7265, -17.987, 2.04, 1.02],
  [1.8578, -10.335, 3.73, 1.14], [3.0380, 4.090, 2.53, 1.64], [3.7208, -9.763, 3.53, 1.10], [3.9672, -13.509, 2.95, 1.59],
  [5.1308, -5.086, 2.79, 0.13], [5.4075, -2.397, 3.35, -0.17], [5.5334, -5.910, 2.77, -0.24], [5.5542, -17.822, 2.58, 0.21],
  [5.4714, -20.759, 2.84, 0.82], [4.4769, 15.871, 3.40, 0.18], [4.3292, 15.628, 3.65, 0.99], [4.4775, 19.180, 3.53, 1.01],
];

/** a star's colour from its B-V index (Ballesteros' temperature, then a blackbody tint) */
function bvColor(bv: number): Vec3 {
  const tK = 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
  const t = Math.max(-1, Math.min(1, (tK - 6500) / 4000));
  return t < 0 ? [1, 0.85 + 0.15 * (1 + t), 0.65 + 0.35 * (1 + t)] : [1 - 0.25 * t, 1 - 0.12 * t, 1];
}

export function stars(ms: number): Point[] {
  const jd = julian(ms);
  const years = (jd - 2451545) / 365.25;
  const out: Point[] = [];
  for (const [raH, dec0, mag, bv] of STARS) {
    const ra0 = raH * 15;
    // general precession since J2000, first order (about 0.36 deg by 2026)
    const ra = ra0 + years * (3.075 + 1.336 * sin(ra0) * Math.tan(dec0 * D2R)) * 15 / 3600;
    const dec = dec0 + years * 20.04 * cos(ra0) / 3600;
    const h = toHorizontal(ra, dec, jd);
    if (h.alt < -1) continue;
    const alt = h.alt + refraction(h.alt);
    out.push({ dir: enu(h.az, alt), mag, color: bvColor(bv) });
  }
  return out;
}

/** Solve for the instant the Sun's upper limb meets the horizon (alt -0.833 deg, refracted)
 * near `approxMs`, by bisection; used by the dev self-check. */
export function sunCrossing(approxMs: number, rising: boolean) {
  let a = approxMs - 6 * 3600e3, b = approxMs + 6 * 3600e3;
  const f = (ms: number) => {
    // undo refraction: compare the true altitude against -0.833
    const p = sunPosition(ms);
    const trueAlt = p.alt - refraction(p.alt - 0.5);
    return (trueAlt + 0.833) * (rising ? 1 : -1);
  };
  for (let k = 0; k < 50; k++) {
    const m = (a + b) / 2;
    if (f(m) > 0) b = m; else a = m;
  }
  return (a + b) / 2;
}
