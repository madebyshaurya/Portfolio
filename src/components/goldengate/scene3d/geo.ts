// The geographic frame of the 3D Golden Gate scene, the measured positions of
// the bridge and the landmarks seen from the Marin Headlands, and the camera
// for each footer aspect. Every other scene3d module takes its coordinates
// from here.
//
// Frame: local East-North-Up in metres. Origin at 37.8197 N, 122.4786 W, mean
// sea level (about the bridge centre). x = east, y = north, z = up.
// Projection: equirectangular about the origin, the shared contract in
// lanes/gg8/BRIEF.md:
//   x = (lon - lon0) * cos(lat0) * 111320
//   y = (lat - lat0) * 110574
// At this latitude the true WGS84 lengths of a degree are 88047 m (lon) and
// 110993 m (lat), so this frame is 0.12 % short east-west and 0.38 % short
// north-south. That is invisible, and because terrain, city and bridge are all
// placed through the same functions, they stay registered with each other.
// One visible consequence: the towers are 1275.7 m apart in this frame, not
// the 1280.2 m design span. Place the towers at TOWERS (so they sit on the
// terrain) and let the span be BRIDGE_AXIS.span.
//
// three.js is y-up: convert with enuToThree() and nowhere else.
//
// Sources (checked against each other, see lanes/gg8/REFERENCE.md):
// - Tower legs and centres: OpenStreetMap ways 1330832664..89 (north) and
//   1329545860..1330350431 (south). The OSM spacing at the true WGS84 scale is
//   1280.55 m against the 1280.16 m (4200 ft) design span, so the positions are
//   good to about half a metre.
// - Bridge dimensions: Golden Gate Bridge, Highway and Transportation District
//   facts; HAER CA-31; Wikipedia.
// - Roadway profile: OSM survey nodes 14397881728..51 along the deck (metres).
// - Ground elevations: USGS 3DEP 1 m DEM via the EPQS point service.
// - Landmarks: OSM with GNIS ids where present, cross-checked with Wikipedia.

export type Vec3 = [number, number, number];

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export const ORIGIN = { lat: 37.8197, lon: -122.4786, alt: 0 } as const;

/** metres per degree of longitude in this frame (the contract, not true WGS84) */
export const M_PER_DEG_LON = Math.cos(ORIGIN.lat * D2R) * 111320; // 87936.6
/** metres per degree of latitude in this frame (the contract, not true WGS84) */
export const M_PER_DEG_LAT = 110574;

/** WGS84 lon/lat (deg) and height above mean sea level (m) to local ENU metres */
export function lonLatToEnu(lon: number, lat: number, alt = 0): Vec3 {
  return [(lon - ORIGIN.lon) * M_PER_DEG_LON, (lat - ORIGIN.lat) * M_PER_DEG_LAT, alt];
}

/** local ENU metres back to WGS84 lon/lat (deg) and height above mean sea level (m) */
export function enuToLonLat(x: number, y: number, z = 0): { lon: number; lat: number; alt: number } {
  return { lon: ORIGIN.lon + x / M_PER_DEG_LON, lat: ORIGIN.lat + y / M_PER_DEG_LAT, alt: z };
}

/** ENU (x east, y north, z up) to three.js world (x right, y up, z toward the viewer = south) */
export function enuToThree(x: number, y: number, z: number): Vec3 {
  return [x, z, -y];
}

/** three.js world back to ENU */
export function threeToEnu(x: number, y: number, z: number): Vec3 {
  return [x, -z, y];
}

/** compass bearing (deg, clockwise from true north) of a horizontal ENU direction */
export const bearingOf = (dx: number, dy: number) => (Math.atan2(dx, dy) * R2D + 360) % 360;

/** horizontal ENU unit vector for a compass bearing (deg) */
export const dirOfBearing = (deg: number): [number, number] => [Math.sin(deg * D2R), Math.cos(deg * D2R)];

/**
 * Earth curvature less standard refraction (k = 0.13): how far a point d metres
 * away sits below the camera's tangent plane. 4 m at Transamerica (7.8 km),
 * 15 m at the Berkeley hills (17 km), 170 m at Mt Diablo (50 km). The flat ENU
 * frame ignores this; apply it in the vertex shader, relative to the camera,
 * for anything farther than about 3 km (terrain, city, far water).
 */
export const EARTH_RADIUS_EFFECTIVE = 6371000 / (1 - 0.13);
export const curvatureDrop = (d: number) => (d * d) / (2 * EARTH_RADIUS_EFFECTIVE);

// ---- the bridge ------------------------------------------------------------

export type Tower = {
  name: "north" | "south";
  lat: number;
  lon: number;
  /** centre of the tower at its foot, ENU */
  enu: Vec3;
  /** leg centres (lat, lon); the legs stand under the two main cables */
  legs: { east: [number, number]; west: [number, number] };
  /** top of the tower above mean sea level (m): 746 ft */
  top: number;
  /** roadway surface at the tower (m above MSL), from the OSM deck survey */
  roadway: number;
};

const tower = (name: Tower["name"], lat: number, lon: number, east: [number, number], west: [number, number], roadway: number): Tower => ({
  name,
  lat,
  lon,
  enu: lonLatToEnu(lon, lat, 0),
  legs: { east, west },
  top: 227.4,
  roadway,
});

export const TOWERS = {
  north: tower("north", 37.825502, -122.479233, [37.825514, -122.479078], [37.825491, -122.479389], 74.9),
  south: tower("south", 37.814014, -122.477891, [37.814026, -122.477736], [37.814003, -122.478046], 75.2),
} as const;

const NT = TOWERS.north.enu;
const ST = TOWERS.south.enu;
const SPAN = Math.hypot(NT[0] - ST[0], NT[1] - ST[1]);
const AX: [number, number] = [(NT[0] - ST[0]) / SPAN, (NT[1] - ST[1]) / SPAN];

/**
 * The bridge's own frame. s runs along the deck from the span centre toward
 * Marin (north tower at s = +span/2), n runs across it toward the bay (east).
 */
export const BRIDGE_AXIS = {
  /** midpoint between the tower centres, ENU (z = 0) */
  centre: [(NT[0] + ST[0]) / 2, (NT[1] + ST[1]) / 2, 0] as Vec3,
  /** unit vector along the bridge toward Marin */
  along: AX,
  /** unit vector across the bridge toward the bay (east side) */
  across: [AX[1], -AX[0]] as [number, number],
  /** compass bearing of `along` (deg): 354.69, i.e. the bridge runs N 5.3 W */
  bearingDeg: bearingOf(AX[0], AX[1]),
  /** tower-to-tower distance in this frame (m): 1275.7 (design 1280.2) */
  span: SPAN,
  spanDesign: 1280.2,
  /** suspended side spans (m), 1125 ft each */
  sideSpan: 342.9,
  /** main cable centres are 27.4 m (90 ft) apart; the deck is 27.4 m wide overall */
  cableSpacing: 27.4,
  /** stiffening truss depth (m), 25 ft */
  trussDepth: 7.6,
  /** main cable diameter (m), 36 3/8 in */
  cableDiameter: 0.924,
  /** suspender pairs every 50 ft along the deck */
  suspenderSpacing: 15.24,
  /** cable crest at the saddles, about 5 m below the tower top (m above MSL), approximate */
  cableCrest: 222,
  /** cable low point at mid-span (m above MSL), about 1.5 m above the roadway, approximate */
  cableLow: 82.8,
  /** design clearance at mid-span (m), 220 ft at mean higher high water, worst-case sag */
  clearance: 67,
} as const;

/** ENU position of a point at (s along, n across) on the bridge, height z */
export function bridgePoint(s: number, n: number, z: number): Vec3 {
  const c = BRIDGE_AXIS.centre;
  return [c[0] + AX[0] * s + AX[1] * n, c[1] + AX[1] * s - AX[0] * n, z];
}

/**
 * Roadway surface elevation (m above MSL) against s, from the OSM survey
 * nodes along the deck. A 6.3 m crown over the main span (81.3 at mid-span,
 * 75 at the towers), falling over the side spans and the approaches.
 * The Fort Point arch is at s = -1055; the north side-span end at s = +981.
 */
export const ROADWAY_PROFILE: ReadonlyArray<[number, number]> = [
  [-1095.3, 62.7], [-1055.2, 63.9], [-892.6, 68.6], [-843.7, 69.9], [-732.6, 72.6],
  [-683.8, 73.7], [-637.9, 75.2], [-532.6, 76.4], [-443.7, 77.9], [-372.6, 78.9],
  [-283.7, 79.9], [-212.6, 80.6], [-123.7, 81.1], [-52.6, 81.3], [36.3, 81.3],
  [107.4, 81.3], [196.3, 80.8], [267.4, 80.3], [356.2, 79.3], [427.4, 78.4],
  [516.3, 76.9], [587.4, 75.6], [637.9, 74.9], [696.5, 73.4], [837.9, 70.3], [856.6, 69.8],
];

export function roadwayZ(s: number): number {
  const p = ROADWAY_PROFILE;
  if (s <= p[0][0]) return p[0][1] + (s - p[0][0]) * 0.03;
  for (let i = 1; i < p.length; i++) {
    if (s <= p[i][0]) {
      const t = (s - p[i - 1][0]) / (p[i][0] - p[i - 1][0]);
      return p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t;
    }
  }
  const last = p[p.length - 1];
  return last[1] + (s - last[0]) * -0.03;
}

/** ends of the suspended side spans, where the main cables turn down into the anchorages (approximate, +-20 m) */
export const ANCHORAGES = {
  north: { s: SPAN / 2 + 342.9, ...enuToLonLat(...bridgePoint(SPAN / 2 + 342.9, 0, 0)), note: "north side-span end and cable anchorage block on the Marin bluff, under the Vista Point approach" },
  south: { s: -(SPAN / 2 + 342.9), ...enuToLonLat(...bridgePoint(-(SPAN / 2 + 342.9), 0, 0)), note: "south side-span end at the north edge of Fort Point; the Fort Point arch and the south anchorage housing follow just south of it" },
} as const;

// ---- landmarks -------------------------------------------------------------

export type Landmark = {
  lat: number;
  lon: number;
  /** ground or base elevation above MSL (m) */
  ground: number;
  /** top of the feature above MSL (m) */
  top: number;
  enu: Vec3;
  source: string;
};

const lm = (lat: number, lon: number, ground: number, top: number, source: string): Landmark => ({
  lat,
  lon,
  ground,
  top,
  enu: lonLatToEnu(lon, lat, top),
  source,
});

/** features seen from the Battery Spencer / Hawk Hill overlooks; enu z is the top */
export const LANDMARKS = {
  // the overlooks themselves
  batterySpencer: lm(37.82756, -122.4817, 142, 142, "overlook platform: mean of 6 geotagged Commons photos; ground 3DEP 142.1 m; battery itself OSM way 111530592 at 37.828019,-122.481874"),
  hawkHill: lm(37.828552, -122.498775, 281, 281, "OSM node 358833288, GNIS 1809026, 281 m; 3DEP 278.6"),
  hawkHillLower: lm(37.827644, -122.498935, 247, 247, "geotag of the dllu blue-hour pano; 3DEP 247.2"),
  slackerHill: lm(37.835206, -122.489695, 282, 282, "OSM/GNIS 1809049"),
  // the strait
  limePoint: lm(37.825485, -122.478338, 0, 12, "Lime Point lighthouse, OSM node 1243877573; GNIS 227105 cape"),
  fortPoint: lm(37.810508, -122.477104, 3, 18, "OSM relation 5504536, GNIS 1655639; 3-storey brick fort, 15 m"),
  pointBonita: lm(37.815595, -122.529538, 15, 29, "lighthouse, OSM way 423023928, GNIS 1723239"),
  // the bay
  alcatraz: lm(37.8265, -122.4225, 42, 68, "island OSM rel 20197830 (GNIS 218080) at 37.826729,-122.423004; top 3DEP 41.9; lighthouse/water tower to about 68 m"),
  angelIslandLivermore: lm(37.8611, -122.4333, 240, 240, "Mount Caroline Livermore, Wikipedia/GNIS 788 ft"),
  belvedere: lm(37.8724, -122.4647, 10, 100, "Belvedere Island ridge (OSM 37.8769,-122.4713 hamlet), houses to ~100 m"),
  tiburon: lm(37.877533, -122.460808, 4, 40, "OSM node 150957262, GNIS 1659998"),
  sausalito: lm(37.859027, -122.485469, 4, 60, "OSM node 150948838, GNIS 277597; hillside houses to ~100 m"),
  treasureIsland: lm(37.823762, -122.37099, 4, 10, "OSM way 26767313"),
  yerbaBuenaIsland: lm(37.811202, -122.365876, 0, 105, "OSM way 26767311, GNIS 255246, 98-105 m"),
  bayBridgeWestTowers: lm(37.7985, -122.3780, 0, 160, "west-span centre anchorage, approximate (+-150 m); towers 160 m (526 ft)"),
  bayBridgeEastTower: lm(37.8162, -122.3555, 0, 160, "self-anchored suspension tower, approximate (+-100 m), 160 m"),
  // San Francisco
  coitTower: lm(37.802377, -122.405834, 89, 153, "OSM way 28824850, GNIS 1988649, 64 m tower on Telegraph Hill (3DEP 91.6)"),
  transamericaPyramid: lm(37.795166, -122.402786, 5, 265, "OSM way 24222973, GNIS 1655569, 260 m"),
  salesforceTower: lm(37.789775, -122.396914, 8, 334, "OSM way 431972186, 326 m"),
  sutroTower: lm(37.755241, -122.452903, 254, 552, "OSM rel 3829019, 298 m mast on 254 m ground"),
  twinPeaks: lm(37.7524, -122.4475, 282, 282, "Wikipedia 922 ft; 3DEP 255 m at the south summit sample"),
  mountDavidson: lm(37.738264, -122.453304, 283, 314, "OSM/GNIS 1658377, 283 m; the 31 m cross"),
  presidioRidge: lm(37.799, -122.466, 56, 90, "3DEP 55.6 m; eucalyptus and cypress to ~90 m"),
  palaceOfFineArts: lm(37.8029, -122.4484, 3, 49, "Wikipedia; rotunda 49 m"),
  landsEnd: lm(37.7880, -122.5050, 60, 80, "Point Lobos / Lands End bluff, approximate"),
  // the far hills
  grizzlyPeak: lm(37.882102, -122.233596, 531, 531, "OSM/GNIS 1658677"),
  roundTop: lm(37.850146, -122.192608, 531, 531, "OSM/GNIS 231972"),
  mountDiablo: lm(37.8816, -121.9142, 1173, 1173, "Wikipedia, 3849 ft; 50 km away, only on the clearest days"),
  mountTamalpais: lm(37.929037, -122.577721, 784, 784, "East Peak, OSM node 312912379; behind the camera from Battery Spencer"),
} as const;

export type LandmarkName = keyof typeof LANDMARKS;

// ---- the camera --------------------------------------------------------------

export type CameraSpec = {
  /** ENU metres */
  position: Vec3;
  /** compass bearing of the optical axis (deg clockwise from true north) */
  yawDeg: number;
  /** elevation of the optical axis above the horizontal (deg, + up) */
  pitchDeg: number;
  rollDeg: number;
  /** vertical field of view (deg), what THREE.PerspectiveCamera.fov wants */
  vFovDeg: number;
  hFovDeg: number;
  aspect: number;
  /** a point 1 km along the optical axis, ENU: camera.lookAt(enuToThree(...target)) */
  target: Vec3;
  /** metres. The nearest geometry is the overlook's own slope, ~3 m below the eye; use a logarithmic depth buffer */
  near: number;
  far: number;
};

type Preset = { aspect: number; position: Vec3; yawDeg: number; pitchDeg: number; vFovDeg: number };

const EYE = 1.6;
const bs = LANDMARKS.batterySpencer;

/**
 * Two framings, both from the Battery Spencer overlook (142 m), the classic
 * view: the north tower 313 m away and large, the deck sweeping down and away
 * to the south tower 1.53 km off, downtown at the horizon through the side-span
 * cables, Sutro Tower just left of the south tower. See REFERENCE.md for the
 * projected positions.
 */
export const CAMERA_PRESETS = {
  /** desktop footer, designed at 2.65:1 (1440x576 is 2.5, 1920x680 is 2.82) */
  desktop: { aspect: 2.65, position: lonLatToEnu(bs.lon, bs.lat, bs.ground + EYE), yawDeg: 144, pitchDeg: 1, vFovDeg: 33.6 } as Preset,
  /** phone footer, 4:5 portrait (390x488) */
  phone: { aspect: 0.8, position: lonLatToEnu(bs.lon, bs.lat, bs.ground + EYE), yawDeg: 147.5, pitchDeg: -2, vFovDeg: 65 } as Preset,
};

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function finish(position: Vec3, yawDeg: number, pitchDeg: number, vFovDeg: number, aspect: number): CameraSpec {
  const hFovDeg = 2 * Math.atan(Math.tan((vFovDeg * D2R) / 2) * aspect) * R2D;
  const cp = Math.cos(pitchDeg * D2R);
  const d: Vec3 = [Math.sin(yawDeg * D2R) * cp, Math.cos(yawDeg * D2R) * cp, Math.sin(pitchDeg * D2R)];
  return {
    position,
    yawDeg,
    pitchDeg,
    rollDeg: 0,
    vFovDeg,
    hFovDeg,
    aspect,
    target: [position[0] + d[0] * 1000, position[1] + d[1] * 1000, position[2] + d[2] * 1000],
    near: 1.5,
    far: 90000,
  };
}

/**
 * The camera for a footer of widthPx x heightPx. Between the phone (0.8) and
 * desktop (2.65) aspects it eases position, yaw and pitch, and the tangent of
 * the horizontal half-angle, in log-aspect. Wider than desktop it holds the
 * vertical field (the scene widens) up to an 88 deg horizontal field, then
 * crops from the bottom; taller than the phone it holds the horizontal field
 * (more sky and foreground, vertical field capped at 75 deg).
 */
export function cameraFor(widthPx: number, heightPx: number): CameraSpec {
  const aspect = Math.max(0.3, widthPx / Math.max(1, heightPx));
  const P = CAMERA_PRESETS.phone;
  const D = CAMERA_PRESETS.desktop;
  const tanH = (p: Preset) => Math.tan((p.vFovDeg * D2R) / 2) * p.aspect;
  if (aspect >= D.aspect) {
    // keep the top edge (the north tower's top) where it is; past a 88 deg
    // horizontal field, crop from the bottom instead of going wider
    const v = Math.min(D.vFovDeg, 2 * Math.atan(Math.tan(44 * D2R) / aspect) * R2D);
    return finish(D.position, D.yawDeg, D.pitchDeg + (D.vFovDeg - v) / 2, v, aspect);
  }
  if (aspect <= P.aspect) {
    const v = 2 * Math.atan(tanH(P) / aspect) * R2D;
    return finish(P.position, P.yawDeg, P.pitchDeg, Math.min(v, 75), aspect);
  }
  const t = smooth(Math.log(P.aspect), Math.log(D.aspect), Math.log(aspect));
  const position: Vec3 = [lerp(P.position[0], D.position[0], t), lerp(P.position[1], D.position[1], t), lerp(P.position[2], D.position[2], t)];
  const th = lerp(tanH(P), tanH(D), t);
  const vFovDeg = 2 * Math.atan(th / aspect) * R2D;
  return finish(position, lerp(P.yawDeg, D.yawDeg, t), lerp(P.pitchDeg, D.pitchDeg, t), vFovDeg, aspect);
}

/**
 * Project an ENU point through a camera to normalised screen coordinates:
 * u, v in [0, 1] from the top-left, plus the depth along the axis (m). Includes
 * the curvature drop. For tests and for placing 2D overlays (the sketch).
 */
export function projectEnu(cam: CameraSpec, p: Vec3, withCurvature = true): { u: number; v: number; depth: number } {
  const yaw = cam.yawDeg * D2R;
  const pitch = cam.pitchDeg * D2R;
  const f: Vec3 = [Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
  const r: Vec3 = [Math.cos(yaw), -Math.sin(yaw), 0];
  const u: Vec3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const dx = p[0] - cam.position[0];
  const dy = p[1] - cam.position[1];
  const dz = p[2] - cam.position[2] - (withCurvature ? curvatureDrop(Math.hypot(dx, dy)) : 0);
  const depth = dx * f[0] + dy * f[1] + dz * f[2];
  const x = dx * r[0] + dy * r[1] + dz * r[2];
  const y = dx * u[0] + dy * u[1] + dz * u[2];
  const th = Math.tan((cam.vFovDeg * D2R) / 2);
  return { u: 0.5 + x / depth / (2 * th * cam.aspect), v: 0.5 - y / depth / (2 * th), depth };
}
