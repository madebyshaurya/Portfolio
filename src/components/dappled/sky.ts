// The sky over Hamilton, Ontario: where the sun and the moon are, and what
// light they put on a south-west-facing wall. Pure maths, no DOM, safe on the
// server.
//
// Sun: the NOAA solar position equations (the ones behind NOAA's solar
// calculator spreadsheet): Julian century, geometric mean longitude and
// anomaly, equation of centre, apparent longitude, corrected obliquity,
// declination, equation of time, true solar time, hour angle, and NOAA's
// piecewise refraction correction. Good to about 0.01 deg in elevation.
// Checked: Hamilton 2026-06-21 13:22 EDT gives elevation 70.19, azimuth 180.4
// (solar noon 13:21:15, 70.19 deg; December 12 at 12:13:15, 23.67 deg).
// Against an independent formula (the Almanac's low-precision sun with
// Saemundsson refraction, no shared code) it agrees to 0.01 deg at six
// instants from sunrise to golden hour, June, March and December.
//
// Moon: the Astronomical Almanac's low-precision lunar series (about 0.3 deg),
// with topocentric parallax (the moon sits ~1 deg lower than its geocentric
// altitude) and refraction. Phase angle from the elongation.
//
// Light: the direct beam from Kasten-Linke (Kasten-Young air mass, Rayleigh
// optical thickness, Linke turbidity), coloured by per-channel Rayleigh +
// aerosol + ozone extinction; a clear-sky diffuse fit by day and a measured
// twilight illuminance curve below the horizon; the city's skyglow at night,
// and the street lamp out front, which a photocell switches on at dusk. On
// mornings the sun is behind the wall, a glazed building across the road
// mirrors it back through the tree in window-shaped patches, and the sunlit
// stone across the street warms the shade. Moonlight
// (at most 2% of the lamp's) joins the ambient. A camera that partly adapts,
// and a Purkinje shift that follows each patch of wall's own luminance, so lamp
// light stays warm while the shadows beside it go blue-grey.

/** Hamilton, Ontario (city hall) */
export const HAMILTON = { lat: 43.2557, lon: -79.8711 };

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const sin = (d: number) => Math.sin(d * D2R);
const cos = (d: number) => Math.cos(d * D2R);
const tan = (d: number) => Math.tan(d * D2R);
const mod = (a: number, n: number) => ((a % n) + n) % n;

export type Vec3 = [number, number, number];
export type RGB = [number, number, number];

export function julianDay(ms: number) {
  return ms / 86400000 + 2440587.5;
}

/** NOAA's refraction correction, degrees, for a geometric elevation in degrees */
export function refraction(e: number) {
  if (e > 85) return 0;
  const t = tan(e);
  let arcsec: number;
  if (e > 5) arcsec = 58.1 / t - 0.07 / t ** 3 + 0.000086 / t ** 5;
  else if (e > -0.575) arcsec = 1735 + e * (-518.2 + e * (103.4 + e * (-12.79 + e * 0.711)));
  else arcsec = -20.772 / t;
  return arcsec / 3600;
}

export type SunPos = {
  /** apparent elevation (refraction corrected), degrees */
  el: number;
  /** azimuth, degrees clockwise from north */
  az: number;
  /** declination, degrees */
  dec: number;
  /** equation of time, minutes */
  eot: number;
  /** earth-sun distance, AU */
  r: number;
  /** apparent ecliptic longitude, degrees (for the moon's phase) */
  lambda: number;
};

/** NOAA solar position for a UTC instant (ms since epoch) at lat/lon (east positive) */
export function sunPosition(ms: number, lat = HAMILTON.lat, lon = HAMILTON.lon): SunPos {
  const jd = julianDay(ms);
  const T = (jd - 2451545) / 36525;
  const L0 = mod(280.46646 + T * (36000.76983 + T * 0.0003032), 360);
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) + sin(2 * M) * (0.019993 - 0.000101 * T) + sin(3 * M) * 0.000289;
  const trueLong = L0 + C;
  const trueAnom = M + C;
  const r = (1.000001018 * (1 - e * e)) / (1 + e * cos(trueAnom));
  const omega = 125.04 - 1934.136 * T;
  const lambda = trueLong - 0.00569 - 0.00478 * sin(omega);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * cos(omega);
  const dec = Math.asin(sin(eps) * sin(lambda)) * R2D;
  const y = tan(eps / 2) ** 2;
  const eot =
    4 *
    R2D *
    (y * sin(2 * L0) - 2 * e * sin(M) + 4 * e * y * sin(M) * cos(2 * L0) - 0.5 * y * y * sin(4 * L0) - 1.25 * e * e * sin(2 * M));
  const minutesUTC = mod(ms / 60000, 1440);
  const tst = mod(minutesUTC + eot + 4 * lon, 1440);
  const ha = tst / 4 < 0 ? tst / 4 + 180 : tst / 4 - 180;
  const cosZ = sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(ha);
  const zen = Math.acos(Math.min(1, Math.max(-1, cosZ))) * R2D;
  const geomEl = 90 - zen;
  const el = geomEl + refraction(geomEl);
  const azArg = (sin(lat) * cos(zen) - sin(dec)) / (cos(lat) * sin(zen));
  const azA = Math.acos(Math.min(1, Math.max(-1, azArg))) * R2D;
  const az = ha > 0 ? mod(azA + 180, 360) : mod(540 - azA, 360);
  return { el, az, dec, eot, r, lambda };
}

export type MoonPos = {
  /** apparent topocentric elevation, degrees */
  el: number;
  az: number;
  /** distance, km */
  dist: number;
  /** phase angle, degrees (0 full, 180 new) */
  phase: number;
  /** illuminated fraction 0..1 */
  frac: number;
  /** angular radius, degrees */
  radius: number;
};

/** Astronomical Almanac low-precision moon, topocentric, with phase */
export function moonPosition(ms: number, lat = HAMILTON.lat, lon = HAMILTON.lon): MoonPos {
  const jd = julianDay(ms);
  const T = (jd - 2451545) / 36525;
  const lam =
    218.32 +
    481267.881 * T +
    6.29 * sin(135.0 + 477198.87 * T) -
    1.27 * sin(259.3 - 413335.36 * T) +
    0.66 * sin(235.7 + 890534.22 * T) +
    0.21 * sin(269.9 + 954397.74 * T) -
    0.19 * sin(357.5 + 35999.05 * T) -
    0.11 * sin(186.5 + 966404.03 * T);
  const bet =
    5.13 * sin(93.3 + 483202.02 * T) +
    0.28 * sin(228.2 + 960400.89 * T) -
    0.28 * sin(318.3 + 6003.15 * T) -
    0.17 * sin(217.6 - 407332.21 * T);
  const par =
    0.9508 +
    0.0518 * cos(135.0 + 477198.87 * T) +
    0.0095 * cos(259.3 - 413335.36 * T) +
    0.0078 * cos(235.7 + 890534.22 * T) +
    0.0028 * cos(269.9 + 954397.74 * T);
  const dist = 6378.14 / sin(par);
  // ecliptic -> equatorial
  const eps = 23.439291 - 0.0130042 * T;
  const x = cos(bet) * cos(lam);
  const yy = cos(eps) * cos(bet) * sin(lam) - sin(eps) * sin(bet);
  const z = sin(eps) * cos(bet) * sin(lam) + cos(eps) * sin(bet);
  const ra = Math.atan2(yy, x) * R2D;
  const dec = Math.asin(z) * R2D;
  const gmst = mod(280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * T * T, 360);
  const ha = mod(gmst + lon - ra, 360);
  const sinAlt = sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(ha);
  const alt = Math.asin(sinAlt) * R2D;
  const az = mod(Math.atan2(-sin(ha) * cos(dec), cos(lat) * sin(dec) - sin(lat) * cos(dec) * cos(ha)) * R2D, 360);
  // topocentric: parallax lowers it by par * cos(alt)
  const altTopo = alt - par * cos(alt);
  const el = altTopo + refraction(altTopo);
  // phase: elongation from the sun
  const sun = sunPosition(ms, lat, lon);
  const elong = Math.acos(cos(bet) * cos(lam - sun.lambda)) * R2D;
  const phase = Math.atan2(sun.r * 149597870.7 * sin(elong), dist - sun.r * 149597870.7 * cos(elong)) * R2D;
  const frac = (1 + cos(phase)) / 2;
  return { el, az, dist, phase, frac, radius: 0.2724 * par * (1 + sin(altTopo) * 0.0166) };
}

/**
 * The wall faces south-west (azimuth 215 deg). In Hamilton the sun is on it
 * from soon after sunrise until sunset in December (08:02-16:43), from late
 * morning at the equinoxes (10:30-19:31) and in June (11:40-21:02), so golden
 * hour falls on it all year. Mornings before that it stands in its own shade,
 * lit by the sky and by the sun's reflection off the glass building across
 * the road.
 */
export const WALL_AZ = 215;

/** unit vector toward (el, az) in wall coordinates: x to the viewer's right, y up, z out of the wall */
export function wallDir(el: number, az: number): Vec3 {
  return [-cos(el) * sin(az - WALL_AZ), sin(el), cos(el) * cos(az - WALL_AZ)];
}

/**
 * Skylight: part of it from a bright patch low in front of the wall, ~10 deg
 * in radius (by day the bright horizon; by night the city's light dome over
 * downtown and the lake), the rest evenly from the whole sky. With no sun to
 * cast shadows, the canopy is projected along this direction, so its soft
 * sky-shadow still moves in the wind.
 */
export const SKY_DIR = wallDir(12, WALL_AZ - 15);

/** Kasten & Young (1989) relative optical air mass, for apparent elevation in degrees */
export function airMass(el: number) {
  const z = 90 - Math.max(el, -1);
  return 1 / (cos(Math.min(z, 90)) + 0.50572 * Math.pow(Math.max(96.07995 - z, 0.5), -1.6364));
}

/** Kasten's Rayleigh optical thickness of a clean dry atmosphere (Kasten 1996) */
function deltaR(m: number) {
  if (m > 20) return 1 / (10.4 + 0.718 * m);
  return 1 / (6.6296 + m * (1.7513 + m * (-0.1202 + m * (0.0065 - m * 0.00013))));
}

/**
 * Direct normal illuminance, lux: Kasten-Linke, with the luminous
 * extraterrestrial constant (127.5 klux) and a Linke turbidity of 2.8 in
 * winter rising to 3.4 in summer haze. Noon in June ~95 klux, in December
 * ~68 klux; 28 klux at 5 deg; 12 klux at 1 deg (Brown 1952 measured ~25-30 at 5).
 */
function beamLux(el: number, r: number, dec: number) {
  const m = airMass(el);
  const TL = 3.1 + 0.3 * (dec / 23.44);
  return (127500 / (r * r)) * Math.exp(-0.8662 * TL * m * deltaR(m));
}

// Vertical optical depths at sea level for R, G, B (650, 550, 450 nm), for
// the beam's colour. Rayleigh: 0.008569 l^-4 (1 + 0.0113 l^-2 + 0.00013 l^-4).
// Aerosol: Angstrom beta 0.06, alpha 1.3, counted at two thirds (aerosols
// scatter mostly forward: some of that light stays in the aureole round the
// disc and still casts the shadows). Ozone: Chappuis band, ~300 DU.
function rayleigh(l: number) {
  return 0.008569 * l ** -4 * (1 + 0.0113 * l ** -2 + 0.00013 * l ** -4);
}
const WL: RGB = [0.65, 0.55, 0.45];
const TAU: RGB = WL.map((l, i) => rayleigh(l) + 0.04 * l ** -1.3 + [0.021, 0.012, 0.002][i]) as RGB;

/** the beam's colour at air mass m, white at the zenith, luminance 1 */
function beamColour(m: number): RGB {
  return norm(TAU.map((t) => Math.exp(-(m - 1) * t)) as RGB);
}

const lum = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const scale = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];
const add = (a: RGB, b: RGB): RGB => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: RGB, b: RGB): RGB => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const mix3 = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const norm = (c: RGB): RGB => scale(c, 1 / lum(c));
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

// Horizontal sky (diffuse) illuminance in lux, sun below the horizon: measured
// twilight curve, log10 lux by solar elevation (USNO / Bond-Henderson tables).
const TWILIGHT: [number, number][] = [
  [-18, -3.1], [-16, -2.95], [-14, -2.6], [-12, -2.1], [-11, -1.75], [-10, -1.35], [-9, -0.9],
  [-8, -0.45], [-7, 0.0], [-6, 0.5], [-5, 1.0], [-4, 1.55], [-3, 1.95], [-2, 2.3], [-1, 2.6], [0, 2.85],
];
function skyHorizontalLux(el: number) {
  if (el >= 0) return 700 + 16300 * Math.pow(sin(Math.min(el, 90)), 0.75);
  if (el <= -18) return Math.pow(10, -3.15);
  for (let i = 1; i < TWILIGHT.length; i++) {
    const [e1, l1] = TWILIGHT[i];
    if (el <= e1) {
      const [e0, l0] = TWILIGHT[i - 1];
      return Math.pow(10, l0 + ((el - e0) / (e1 - e0)) * (l1 - l0));
    }
  }
  return 700;
}

/** relative colour of the whole sky's light on a wall, by solar elevation */
function skyColour(el: number): RGB {
  const day: RGB = [0.46, 0.68, 1.0]; // clear blue sky, ~13000 K against the sun: fills shadows with cool blue-slate
  const low: RGB = [0.64, 0.72, 0.96]; // winter / golden-hour sky: cool slate-lavender fill against warm direct sun
  const civil: RGB = [0.46, 0.58, 1.0]; // blue hour: ozone takes the orange out
  const deep: RGB = [0.38, 0.49, 1.0];
  if (el > 8) return norm(mix3(low, day, smooth(8, 30, el)));
  if (el > 0) return norm(low);
  if (el > -6) return norm(mix3(low, civil, smooth(0, -5, el)));
  return norm(mix3(civil, deep, smooth(-6, -12, el)));
}

export type Tone = "paper" | "garden";

export type SkyWeather = {
  /** 0..1 total cloud cover */
  cloudCover: number;
  /** 0..1 advection / mist density */
  fog: number;
  /** 0..1 precipitation intensity (drizzle/rain/storm) */
  rain: number;
  /** 0..1 snowfall intensity */
  snow: number;
  /** 0..1 thunderstorm intensity */
  storm: number;
  /** -1..+1 slow passing-cloud light modulation in partly cloudy skies */
  cloudBreath?: number;
};

export const CLEAR_SKY_WEATHER: SkyWeather = {
  cloudCover: 0,
  fog: 0,
  rain: 0,
  snow: 0,
  storm: 0,
  cloudBreath: 0,
};

/**
 * Luminance-neutral atmospheric mood tint for the limewash plaster wall by day:
 * clear skies preserve warm golden-ivory; overcast shifts gently toward
 * luminous silver-ivory, rain toward cool serene slate-ivory, and snow toward
 * crisp cool winter-ivory. Leaves nighttime streetlamp warmth intact.
 */
export function weatherPlasterTint(weather: SkyWeather | undefined, pointW: number): RGB {
  if (!weather) return [1, 1, 1];
  const day = Math.max(0, 1 - pointW);
  const ov = smooth(0.22, 0.94, weather.cloudCover) * day;
  const rn = Math.min(1, weather.rain) * day;
  const sn = Math.min(1, weather.snow) * day;
  if (ov < 1e-3 && rn < 1e-3 && sn < 1e-3) return [1, 1, 1];
  // single-stage target blend (never double-compounding cloud + precip coolness)
  let target: RGB = [0.984, 0.993, 1.022]; // luminous silver-ivory overcast
  if (rn > 1e-3) target = mix3(target, [0.970, 0.989, 1.040], rn);
  if (sn > 1e-3) target = mix3(target, [0.974, 0.995, 1.048], sn);
  const weight = Math.min(1, Math.max(ov, rn * 0.85, sn * 0.9));
  return norm(mix3([1, 1, 1], target, weight));
}

type ToneSpec = {
  albedo: RGB; // the wall
  ground: RGB; // what bounces up onto it
  leaf: RGB; // light one leaf lets through (transmittance)
  skyOcc: number; // how much of the sky the canopy hides, at full density
  fill: RGB; // skylight the foliage around re-emits (leaf reflectance + transmittance), per unit sky
  lampAz: number; // where the street lamp stands, degrees right of square-on (each garden has its own street)
  lampTint: RGB; // and what kind it is
};
export const TONES: Record<Tone, ToneSpec> = {
  // warm golden-ivory limewash plaster + Norway maple shadows filled by cool blue sky
  paper: { albedo: [0.835, 0.812, 0.762], ground: [0.155, 0.165, 0.185], leaf: [0.045, 0.068, 0.028], skyOcc: 0.44, fill: [0.01, 0.016, 0.013], lampAz: 28, lampTint: [1.0, 0.485, 0.155] },
  // honey locust's thin leaflets let more through; a lawn below, a garden all round
  garden: { albedo: [0.86, 0.9, 0.72], ground: [0.1, 0.2, 0.06], leaf: [0.06, 0.16, 0.07], skyOcc: 0.35, fill: [0.06, 0.12, 0.05], lampAz: 24, lampTint: [1.0, 0.661, 0.379] },
};

/**
 * The street lamp across the road: an LED cobra head (3000 K on this street,
 * 4000 K on the garden's) 12 m off, 22 deg up and off to the right (28 deg
 * from square-on on this street): its head 6.2 m above the ground, 9.8 m out. A point source at that
 * distance: shadows are magnified by D / (D - z) and blurred by the ~0.15 m
 * lens, lensR z / (D - z); the far crown, beyond the lamp, shades only the
 * sky. ~14 lux on the wall. The rest of the street fills the shadows with
 * ~2 lux: half from the other lamps (the same 3000 K), half from the open sky,
 * whose skyglow Rayleigh scattering leaves bluer than the lamps that make it
 * (~4500 K). Against the eye's adaptation to the lamp that fill reads cool,
 * which is why lamp-lit shadows look blue-grey. A photocell switches the lamp
 * on when the sun is 3.1 deg down (17:00 on December 12); the LED driver
 * soft-starts over 1.5 s.
 */
export const LAMP = {
  el: 22,
  dist: 12,
  lux: 14,
  lensR: 0.075,
  fill: 2.4,
  fillTint: [1.0, 0.66, 0.43] as RGB, // half 3000 K lamps, half ~4500 K skyglow
  onEl: -3.1,
  softStart: 1.5,
};

/** the lamp head in wall coordinates (metres from the middle of the view) */
export function lampPos(tone: Tone): Vec3 {
  return wallDir(LAMP.el, WALL_AZ - TONES[tone].lampAz).map((v) => v * LAMP.dist) as Vec3;
}

/**
 * A glazed building across the road and down it to the south-east, its
 * curtain wall turned to ours. When the sun is behind the wall it shines on
 * that glass, which throws back its mirror image (the sun's direction with z
 * flipped): double glazing at ~50 deg reflects ~14%. Only the panes do, so
 * the light comes in window-shaped patches (3.2 m bays, 3.4 m floors, a
 * mullion each), their edges blurred by the sun's disc at 22 m (~10 cm) and
 * the glass's own waviness, and they drift across the wall as the sun
 * climbs. Ten storeys, 18 m out: above ~36 m there is only sky. A licence:
 * the June mornings' reflection comes from the south-south-east, where the
 * December late-morning sun stands too, and a real tower there would shade
 * the wall then; the scene lets that sun through.
 */
export const GLASS = { R: 0.24, dist: 18, cell: [3.2, 3.4] as [number, number], top: 36 };

/** headlights for the night's passing cars: halogen 3200 K and LED ~5500 K */
export const CAR_TINT: { halogen: RGB; led: RGB } = { halogen: [1.0, 0.524, 0.195], led: [1.0, 0.854, 0.755] };

export type Light = {
  /** what casts the shadows (glass: the sun's reflection off the building across the road) */
  key: "sun" | "glass" | "lamp" | "none";
  /** the parallel projection: toward the sun, sliding to the sky's mean direction as it leaves the wall */
  dir: Vec3;
  /** 0..1: how much of the projection is the lamp's perspective (dusk to night) */
  point: number;
  /** angular radius of the sun, radians */
  radius: number;
  /** limb darkening u (I = 1 - u (1 - mu)) */
  limbDark: number;
  /** display-linear irradiance per unit albedo: direct beam at the view's middle (incl. cos incidence) */
  direct: RGB;
  /** skylight on the wall, unoccluded */
  sky: RGB;
  /** ground bounce on the wall */
  bounce: RGB;
  /** green light re-emitted by the foliage, per unit of canopy */
  fill: RGB;
  /** colour of the bright low patch of sky against the rest (the afterglow at dusk) */
  domeTint: RGB;
  /** that patch's share of the skylight on the wall */
  dome: number;
  /** 0..1: how much the patch is the tight afterglow just after sunset */
  afterglow: number;
  /** 0..1: soft light (open shade, or a beam faint against the sky), where the sky's soft shadow carries the look */
  shade: number;
  /** 0..1: how far the key casts its own shadows (the projection follows it that far) */
  cast: number;
  /** 0..1: how far the eye meters on the shaded wall (open shade by day) */
  meter: number;
  /** cos of the key beam's incidence on the wall (sun or its reflection; 1 otherwise): where the
   * projection is held (10:1 at most) or eased toward the sky, the true penumbra is longer */
  graze: number;
  /** the glass key: the sun's mirror image's slope across the wall */
  glassProj: [number, number];
  /** lux -> display-linear, per channel (exposure and white balance) */
  wb: RGB;
  /** display-linear luminance -> wall luminance in cd/m^2 (for the Purkinje shift) */
  lvScale: number;
  /** the lit wall's display luminance, and how much of the garden's grade to apply */
  litY: number;
  gradeK: number;
  /** 0 photopic .. 1 scotopic, at the lit wall (the fallback's) */
  scotopic: number;
  /** adapting illuminance on the lit wall, lux */
  adapt: number;
  /** the street lamp, 0..1 */
  lampOn: number;
  sun: SunPos;
  moon: MoonPos;
  phase: "day" | "golden" | "twilight" | "night";
};

/** everything the scene needs about the light at a UTC instant */
export function lightAt(ms: number, tone: Tone, weather?: SkyWeather): Light {
  const sun = sunPosition(ms);
  let lampOn = 0;
  if (sun.el < LAMP.onEl + 0.3) {
    // the photocell trips at onEl; the driver ramps the LED up over 1.5 s
    const rate = Math.abs(sunPosition(ms + 60000).el - sun.el) / 60; // deg per second
    lampOn = Math.min(1, Math.max(0, (LAMP.onEl - sun.el) / Math.max(rate * LAMP.softStart, 1e-6)));
  }
  return lightFrom(sun, moonPosition(ms), tone, lampOn, weather);
}

const NO_MOON: MoonPos = { el: -90, az: 0, dist: 384400, phase: 180, frac: 0, radius: 0.26 };

/** the light from given sun and moon positions (the fallback table feeds it a synthetic sun) */
export function lightFrom(sun: SunPos, moon: MoonPos = NO_MOON, tone: Tone = "paper", lampOn?: number, weather?: SkyWeather): Light {
  const spec = TONES[tone];
  const sDir = wallDir(sun.el, sun.az);
  const mDir = wallDir(moon.el, moon.az);
  const lamp = lampOn ?? Math.min(1, Math.max(0, (LAMP.onEl - sun.el) / 0.004));

  const cc = weather?.cloudCover ?? 0;
  const fog = weather?.fog ?? 0;
  const rain = weather?.rain ?? 0;
  const snow = weather?.snow ?? 0;
  const storm = weather?.storm ?? 0;
  const breath = weather?.cloudBreath ?? 0;
  const ov = smooth(0.22, 0.94, cc);
  const partly = smooth(0.24, 0.45, cc) * (1 - smooth(0.7, 0.9, cc));

  // direct sun, lux at normal incidence, per channel; the disc sinks over 0.53 deg.
  // Under clouds, Mie forward scattering preserves a soft directional solar lobe
  // rather than collapsing to flat uniform grey, while shifting colour toward silver-pearl.
  const sunDisc = smooth(-0.3, 0.27, sun.el);
  const clearSunCol = beamColour(airMass(sun.el));
  const clearSunLux = beamLux(sun.el, sun.r, sun.dec) * sunDisc;
  const clearSunN = scale(clearSunCol, clearSunLux);
  const sunCos = Math.max(0, sDir[2]);
  const clearSunWall = scale(clearSunN, sunCos);

  const dirBase = 1 - ov * (0.72 + 0.04 * rain + 0.07 * storm - 0.09 * snow + 0.05 * fog);
  const dirK = Math.max(0.14, dirBase * (1 + 0.22 * partly * breath));
  const ovBeamCol: RGB = snow > 0.1 ? norm([0.96, 0.99, 1.035]) : rain > 0.1 ? norm([0.95, 0.975, 1.025]) : norm([0.975, 0.988, 1.012]);
  const sunCol = ov > 1e-3 || snow > 1e-3 || rain > 1e-3
    ? norm(mix3(clearSunCol, ovBeamCol, Math.min(1, 0.62 * ov + 0.14 * snow + 0.08 * rain)))
    : clearSunCol;
  const sunN = scale(sunCol, clearSunLux * dirK);
  const sunWall = scale(sunN, sunCos);

  // the moon: full moon ~0.27 lux at the zenith; phase law V = 0.026|i| + 4e-9 i^4 mag.
  // Under the lamp its shadows would be 2% deep: its light joins the ambient.
  const i = Math.abs(moon.phase);
  const moonMag = 0.026 * i + 4e-9 * i ** 4;
  const moonDisc = smooth(-0.3, 0.27, moon.el);
  const moonLux = 0.27 * Math.pow(10, -0.4 * moonMag) * (384400 / moon.dist) ** 2 * moonDisc * (1 - 0.72 * ov);
  const moonTint: RGB = [1.0, 0.93, 0.83]; // lunar regolith reddens sunlight a little
  const moonN = mul(scale(beamColour(airMass(moon.el)), moonLux * Math.exp(-0.25 * (airMass(moon.el) - 1))), moonTint);
  const moonWall = scale(moonN, Math.max(0, mDir[2]));

  // the sun behind the wall: its mirror image in the glass across the road
  const behind = -sDir[2];
  const mDirG: Vec3 = [sDir[0], sDir[1], behind];
  const glassH = 1.7 + GLASS.dist * (mDirG[1] / Math.max(behind, 0.05));
  const glassCap = 1 - smooth(GLASS.top - 4, GLASS.top, glassH);
  const glassFactor = GLASS.R * Math.max(0, behind) * smooth(0.02, 0.12, behind) * smooth(0.5, 2, sun.el) * glassCap;
  const clearGlassWall = scale(clearSunN, glassFactor);
  const glassWall = scale(sunN, glassFactor);

  // the street lamp, at the view's middle (the shader adds its inverse-square falloff)
  const lampWall = scale(norm(spec.lampTint), LAMP.lux * lamp);

  // skylight: sun-lit sky (day/twilight), moon-lit sky, the city's skyglow, the street
  const skyH = skyHorizontalLux(sun.el);
  const circum = sun.el > 0 ? 0.35 * sunCos : 0;
  const clearSkyBase = scale(skyColour(sun.el), skyH * (0.45 + circum));
  const ovSkyTarget: RGB = snow > 0.1 ? [0.76, 0.85, 0.99] : rain > 0.1 ? [0.64, 0.75, 0.92] : [0.73, 0.81, 0.93];
  const skyCol = ov > 1e-3 || fog > 1e-3
    ? norm(mix3(skyColour(sun.el), norm(ovSkyTarget), Math.min(1, 0.76 * ov + 0.12 * fog) * smooth(-6, 4, sun.el)))
    : skyColour(sun.el);
  const skyBoost = 1 + 0.56 * ov + 0.14 * snow - 0.1 * storm;
  let sky = scale(skyCol, skyH * (0.45 + circum * (1 - 0.45 * ov)) * skyBoost);
  const moonSkyH = moonLux * Math.max(0, sin(moon.el)) * 0.1;
  sky = add(sky, scale(norm([0.6, 0.74, 1.0]), moonSkyH * 0.5));
  sky = add(sky, moonWall);
  const skyglow = 0.03 * (1 + 2.4 * ov + 2.2 * snow); // lux, urban skyglow (brighter off low clouds/snow)
  sky = add(sky, scale(norm([1.0, 0.8, 0.66]), skyglow * 0.5));
  const fillTint = rain > 1e-3 || snow > 1e-3
    ? norm(mix3(LAMP.fillTint, [0.76, 0.86, 1.0], Math.min(0.45, 0.26 * rain + 0.34 * snow)))
    : norm(LAMP.fillTint);
  sky = add(sky, scale(fillTint, LAMP.fill * lamp));

  // ground bounce: horizontal global light times ground albedo, half of it reaching the wall;
  // when the sun is behind the house, our own building shades the near ground below the wall
  const groundSun = 0.20 + 0.45 * smooth(-0.12, 0.18, sDir[2]);
  const sunH = Math.max(0, sin(sun.el)) * lum(sunN) * groundSun; // the tree shades part of the ground
  const clearSunH = Math.max(0, sin(sun.el)) * lum(clearSunN) * groundSun;
  const moonH = Math.max(0, sin(moon.el)) * moonLux * 0.65;
  const groundH = sunH + moonH + skyH * skyBoost + skyglow + LAMP.lux * 0.5 * lamp;
  const clearGroundH = clearSunH + moonH + skyH + 0.03 + LAMP.lux * 0.5 * lamp;
  // and the sunlit side of the street: on mornings the sun is behind the
  // wall, the stone and render across the road (albedo ~0.4, about a sixth
  // of the wall's view) face it and throw a warm light into the shade
  const facade = scale(sunN, Math.max(0, behind) * 0.4 * 0.17);
  const clearFacade = scale(clearSunN, Math.max(0, behind) * 0.4 * 0.17);
  const groundAlbedo = snow > 1e-3 ? mix3(spec.ground, [0.32, 0.36, 0.43], 0.68 * snow) : spec.ground;
  const bounce = add(scale(groundAlbedo, groundH * 0.5), facade);
  const clearBounce = add(scale(spec.ground, clearGroundH * 0.5), clearFacade);
  // foliage all round re-emits a little of the sky, green
  const fill = scale(spec.fill, skyH * 0.45 * skyBoost + lum(sunN) * 0.08 * sunCos);

  // which source casts the shadows
  const key: Light["key"] =
    lum(sunWall) > 1e-3 ? "sun" : lum(glassWall) > 1e-3 ? "glass" : lamp > 0 && sun.el < -1 ? "lamp" : "none";
  const direct = key === "sun" ? sunWall : key === "glass" ? glassWall : key === "lamp" ? lampWall : ([0, 0, 0] as RGB);
  const clearDirect = key === "sun" ? clearSunWall : key === "glass" ? clearGlassWall : key === "lamp" ? lampWall : ([0, 0, 0] as RGB);
  // how soft the light is: computed from geometric sun-vs-sky visibility so overcast
  // keeps directional Mie maple shadows rather than collapsing into open-shade metering.
  const clearAmb = lum(clearSkyBase) + lum(clearBounce) + 0.015 + LAMP.fill * lamp;
  const beamRatio = key === "lamp" ? Infinity : lum(clearDirect) / Math.max(clearAmb, 1e-9);
  const cast = smooth(0.2, 0.8, beamRatio);
  const shade = 1 - smooth(0, 2, beamRatio);

  // the projection: the sun's (or its mirror image's) while it is on the
  // wall, sliding to the sky's mean direction only in the minutes its light
  // is too faint to cast, and on to the lamp's perspective at dusk. After
  // sunset the brightest sky is the afterglow over where the sun went down.
  // (a grazing sun stretches shadows 1 / cos(incidence) along the wall; past
  // 84 deg they are held at 10:1, where its light is mostly gone anyway)
  const src = key === "glass" ? mDirG : sDir;
  const grazed: Vec3 = src[2] < 0.1 ? unit([src[0], src[1], 0.1]) : src;
  const wSun = sunDisc * cast;
  const glow = wallDir(5, sun.az);
  const skyDir: Vec3 = glow[2] > 0.3 ? unit([0, 1, 2].map((k) => SKY_DIR[k] + (glow[k] - SKY_DIR[k]) * smooth(0.5, -3, sun.el) * smooth(-10, -7, sun.el)) as Vec3) : SKY_DIR;
  const dir = unit([0, 1, 2].map((k) => skyDir[k] + (grazed[k] - skyDir[k]) * wSun) as Vec3);
  const point = smooth(-1.5, -6.5, sun.el);
  // the afterglow: peach low in the west for half an hour after sunset, then gone
  const after = smooth(1, -1, sun.el) * smooth(-7, -3.5, sun.el) * Math.max(0, glow[2]) * (1 - 0.65 * ov);
  // at sunrise the wall faces the anti-twilight: a rose band low in the west
  // over the earth's shadow, gone once the sun is a few degrees up
  const anti = wallDir(5, sun.az + 180);
  const dawn = smooth(-3, -0.5, sun.el) * smooth(4.5, 1.5, sun.el) * Math.min(1, Math.max(0, 0.5 + anti[2])) * (1 - 0.65 * ov);
  const domeTint = norm(mix3(mix3([1, 1, 1], [1.0, 0.56, 0.34], after), [1.0, 0.78, 0.8], 0.7 * dawn));
  // A 10 deg patch ~5x brighter than the rest of the sky is about a quarter
  // of what a wall gets from the sky; the city's dome a little more at night.
  // In twilight with no lamp yet, the afterglow in front of the wall, more.
  // In open shade by day the light is broad and even (the blue sky over the
  // street, the sunlit facade across it, the pavement): a gentle share.
  const afterglow = smooth(0.5, -1, sun.el) * smooth(-7, -3, sun.el);
  const keyDome = sun.el > -6 ? 0.28 : sun.el < -12 ? 0.36 : 0.28 + ((-6 - sun.el) / 6) * 0.08;
  const shadeDome = 0.36 + (0.36 + 0.14 * afterglow) * smooth(1, -1, sun.el);
  const dome = keyDome + (shadeDome - keyDome) * shade;
  // and in soft light the eye settles on the wall as it is, not on a sunlit
  // patch of it (a strong sun anchors the eye on its own light)
  const meter = shade * smooth(0.5, 2, sun.el);

  // adaptation: the eye/camera settles on the lit wall, but only partly; and
  // by day it is never adapted below the sunlit street round it (surfaces at
  // every angle to the sun take about half its beam), so a wall the sun only
  // glances across, or one in open shade, still reads as daylight, not dusk
  const ambLux = lum(sky) + lum(bounce);
  const adapt = lum(direct) + ambLux;
  const clearAdaptEye = Math.max(lum(clearDirect) + clearAmb, lum(clearSunN) * 0.5 + clearAmb);
  const dayMask = smooth(-1, 6, sun.el) * (1 - point);
  const wxAdaptFloor = clearAdaptEye * (0.76 + 0.24 * snow) * ov * dayMask;
  const adaptEye = Math.max(adapt, lum(sunN) * 0.5 + ambLux, wxAdaptFloor);
  const albedoY = lum(spec.albedo);
  const wxLevel = 1 + dayMask * (0.06 * ov - 0.065 * rain - 0.105 * storm + 0.095 * snow - 0.02 * fog);
  const target = displayLevel(adaptEye) * wxLevel;
  const exposure = target / (albedoY * adapt);
  // chromatic adaptation (von Kries, incomplete): the eye takes out part of the
  // illuminant's cast; most of it under one dominant lamp, as it does at
  // night, so the lamp reads warm cream, not brown, and its fill reads cool
  // (the afterglow's share of the sky counted at its own colour, so at dusk
  // the lit wall reads rose and the shade beside it blue)
  const white = norm(add(add(direct, mul(sky, mix3([1, 1, 1], domeTint, dome))), bounce));
  // (less of it in the afterglow: a wall facing the sunset glows rose after
  // the sun has gone, and the shade beside the glow reads lavender; and in
  // open shade by day, one even diffuse light, the eye takes out nearly all)
  const ca0 = 0.38 + 0.08 * smooth(12, 0, sun.el) * (1 - point) + 0.12 * point - 0.22 * afterglow;
  const ca = ca0 + (0.75 - ca0) * meter * (1 - dawn) - 0.12 * dawn;
  const wbRaw = white.map((v) => Math.pow(Math.max(v, 1e-3), -ca)) as RGB;
  // (normalised so the lit wall still lands on the display level)
  const wb = scale(wbRaw, exposure / lum(mul(white, wbRaw)));
  const lvScale = 1 / (exposure * Math.PI);

  const phase: Light["phase"] = sun.el > 10 ? "day" : sun.el > -0.8 ? "golden" : sun.el > -9 ? "twilight" : "night";

  return {
    key,
    dir,
    point,
    radius: (0.2666 / sun.r) * D2R,
    limbDark: 0.6,
    direct: mul(direct, wb),
    sky: mul(sky, wb),
    bounce: mul(bounce, wb),
    fill: mul(fill, wb),
    domeTint,
    dome,
    afterglow,
    shade,
    cast: key === "none" ? 0 : cast,
    meter,
    graze: key === "sun" || key === "glass" ? Math.max(0, src[2]) : 1,
    glassProj: [mDirG[0] / Math.max(behind, 0.05), mDirG[1] / Math.max(behind, 0.05)],
    wb,
    lvScale,
    litY: target,
    gradeK: tone === "garden" ? 0.55 - 0.25 * point : 0,
    scotopic: scotopicAt(target * lvScale),
    adapt,
    lampOn: lamp,
    sun,
    moon,
    phase,
  };
}

/**
 * How far the eye adapts. The lit wall's display brightness goes as La^0.165
 * in daylight (noon sun and a cloudy morning differ, but far less than their
 * 50x in lux), and nearly flat below ~2000 lux (La^0.012), where the eye
 * keeps opening up: a lamp-lit wall at 15 lux reads a little under half as
 * bright as noon; dusk and night darker and bluer, never a black box.
 */
function displayLevel(La: number) {
  const knee = 2000;
  const x = Math.max(La, 1e-5);
  const atKnee = 0.8 * Math.pow(knee / 70000, 0.165);
  return x >= knee ? 0.8 * Math.pow(x / 70000, 0.165) : atKnee * Math.pow(x / knee, 0.012);
}

// ---------------------------------------------------------------------------
// The display end, mirrored exactly in the light shader (scene.ts), so the
// CSS fallback shows the same two colours the GL scene settles on.

/** rod vision: desaturated, toward ~507 nm (luminance 1, so it shifts hue, not level) */
export const SCOTOPIC_TINT: RGB = norm([0.52, 0.66, 1.0]);
/** the Purkinje shift: none above 10 cd/m^2 (photopic), full below 0.005 (scotopic) */
export const MESOPIC: [number, number, number] = [Math.log10(10), Math.log10(0.005), 0.9];

export function scotopicAt(Lv: number) {
  const t = Math.min(1, Math.max(0, (MESOPIC[0] - Math.log10(Math.max(Lv, 1e-7))) / (MESOPIC[0] - MESOPIC[1])));
  return MESOPIC[2] * t * t * (3 - 2 * t);
}

/** veiling glare: shadows never go to black */
export const GLARE: Record<Tone, RGB> = { paper: [0.012, 0.014, 0.017], garden: [0.02, 0.026, 0.016] };

/** soft shoulder above 0.78 */
function shoulder(x: number) {
  return x < 0.78 ? x : 0.78 + 0.22 * (1 - Math.exp(-(x - 0.78) / 0.22));
}

/**
 * The garden's hand-made grade (garden-1.png): each pixel keeps its
 * luminance, but its colour moves part way toward sage green in the shade and
 * a warm paper cream in the light, as a print would. Display-linear chromas.
 */
export const GARDEN_GRADE: { dark: RGB; light: RGB } = { dark: [0.51, 1.19, 0.59], light: [0.99, 1.01, 0.895] };

export function grade(c: RGB, light: Light, tone: Tone): RGB {
  const y = lum(c);
  let o = mix3(c, scale(SCOTOPIC_TINT, y), scotopicAt(y * light.lvScale));
  o = add(scale(o, 0.985), GLARE[tone]).map(shoulder) as RGB;
  if (light.gradeK > 0) {
    const Y = lum(o);
    const chroma = mix3(GARDEN_GRADE.dark, GARDEN_GRADE.light, smooth(0.1, 0.9, Y / light.litY));
    o = mix3(o, scale(chroma, Y), light.gradeK);
  }
  return o;
}

export function toSRGB(c: RGB): RGB {
  return c.map((v) => {
    const x = Math.min(1, Math.max(0, v));
    return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  }) as RGB;
}

/** the lit and the shaded wall, display sRGB 0..1, for the CSS fallback */
export function wallColours(light: Light, tone: Tone, weather?: SkyWeather): { lit: RGB; shade: RGB } {
  const spec = TONES[tone];
  const tint = weatherPlasterTint(weather, light.point);
  // the sky as the shader sees it: the bright patch at its own colour, and
  // the shade hidden from most of it
  const skyAt = (open: number) => mul(light.sky, mix3([1, 1, 1], light.domeTint, light.dome * open));
  // (the far crown dims all of it evenly, by about a fifth)
  const amb = (occ: number) =>
    add(add(scale(skyAt(1 - 0.6 * occ), 0.8 * (1 - spec.skyOcc * occ)), light.bounce), scale(light.fill, 0.4 + occ));
  const lit = mul(mul(add(scale(light.direct, 0.92), amb(0.35)), spec.albedo), tint);
  // where two or three leaves overlap: little of the beam gets through
  const shade = mul(mul(add(scale(mul(light.direct, spec.leaf), 0.4), amb(0.95)), spec.albedo), tint);
  return { lit: toSRGB(grade(lit, light, tone)), shade: toSRGB(grade(shade, light, tone)) };
}

export const css = (c: RGB) => `rgb(${c.map((v) => Math.round(v * 255)).join(" ")})`;

/**
 * The table the inline fallback script interpolates: the same light model,
 * sampled by solar elevation, for a sun in front of the wall and one behind
 * it (no moon). Each row: elevation, lit rgb, shade rgb, then lit rgb and
 * shade rgb with the sun behind the wall (0..255).
 */
export function fallbackTable(tone: Tone): number[] {
  const els = [-20, -14, -11, -9, -7, -5, -4, -3.2, -3, -2, -1, 0, 1, 2, 4, 7, 11, 16, 22, 30, 45, 70];
  const out: number[] = [];
  for (const el of els) {
    out.push(el);
    for (const az of [WALL_AZ + 10, WALL_AZ + 150]) {
      const sun: SunPos = { el, az, dec: 0, eot: 0, r: 1, lambda: 0 };
      const { lit, shade } = wallColours(lightFrom(sun, NO_MOON, tone), tone);
      out.push(...lit.map((v) => Math.round(v * 255)), ...shade.map((v) => Math.round(v * 255)));
    }
  }
  return out;
}

/**
 * The inline script: runs while the HTML parses, before any JS bundle, and
 * sets --dp-lit/--dp-shade on the Dappled root from a ~0.5 deg sun estimate
 * (or ?at=), so a statically built page never flashes noon at midnight, nor
 * sunlight on a wall the sun has left.
 */
export function fallbackScript(tone: Tone) {
  const table = JSON.stringify(fallbackTable(tone));
  return `(function(){try{var s=document.currentScript,el=s&&s.parentNode&&s.parentNode.parentNode;if(!el)return;var q=new URLSearchParams(location.search).get("at"),t=q?Date.parse(q):NaN;if(isNaN(t))t=Date.now();var r=Math.PI/180,d=t/864e5-10957.5,g=(357.529+.98560028*d)*r,L=(280.459+.98564736*d+1.915*Math.sin(g)+.02*Math.sin(2*g))*r,e=(23.439-36e-8*d)*r,ra=Math.atan2(Math.cos(e)*Math.sin(L),Math.cos(L)),de=Math.asin(Math.sin(e)*Math.sin(L)),gm=(280.46061837+360.98564736629*d)*r,H=gm+(${HAMILTON.lon})*r-ra,la=${HAMILTON.lat}*r,h=Math.asin(Math.sin(la)*Math.sin(de)+Math.cos(la)*Math.cos(de)*Math.cos(H))/r,az=Math.atan2(Math.sin(H),Math.cos(H)*Math.sin(la)-Math.tan(de)*Math.cos(la))/r+180,o=Math.cos(h*r)*Math.cos((az-${WALL_AZ})*r)>.02?1:7,T=${table},n=T.length/13,i=1;while(i<n-1&&T[i*13]<h)i++;var a=T[(i-1)*13],b=T[i*13],f=Math.max(0,Math.min(1,(h-a)/(b-a))),c=function(k){k+=o-1;return Math.round(T[(i-1)*13+k]+(T[i*13+k]-T[(i-1)*13+k])*f)};el.style.setProperty("--dp-lit","rgb("+c(1)+" "+c(2)+" "+c(3)+")");el.style.setProperty("--dp-shade","rgb("+c(4)+" "+c(5)+" "+c(6)+")")}catch(x){}})()`;
}
