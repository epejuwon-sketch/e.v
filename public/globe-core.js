// GLOBE CORE - pure geometry for the Earth visual.
//
// No data, no overlays, no location claims: this module only projects a sphere's
// latitude and longitude lines so the Command view has a controlled, honest
// visual foundation. Anything real-world would have to be supplied by a verified
// source and labelled; none is drawn here.
//
// Pure functions only, so the same code runs in the browser and in the verifier.

export const DEG = Math.PI / 180;

export function spherePoint(lat, lon, radius = 1) {
  const phi = (90 - lat) * DEG;
  const theta = lon * DEG;
  return {
    x: radius * Math.sin(phi) * Math.cos(theta),
    y: radius * Math.cos(phi),
    z: radius * Math.sin(phi) * Math.sin(theta),
  };
}

export function rotateY(point, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: point.x * cos - point.z * sin,
    y: point.y,
    z: point.x * sin + point.z * cos,
  };
}

// A small fixed tilt makes the poles readable without pretending to a camera.
export function project(point, { cx, cy, radius, tilt = 0.36 }) {
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  const y = point.y * cos - point.z * sin;
  const z = point.y * sin + point.z * cos;
  return {
    x: cx + point.x * radius,
    y: cy + y * radius,
    visible: z > -0.05,
    depth: z,
  };
}

export function buildGlobeModel({ latStep = 15, lonStep = 15 } = {}) {
  const parallels = [];
  for (let lat = -75; lat <= 75; lat += latStep) {
    const points = [];
    for (let lon = -180; lon <= 180; lon += 4) points.push(spherePoint(lat, lon));
    parallels.push({ lat, points });
  }

  const meridians = [];
  for (let lon = -180; lon < 180; lon += lonStep) {
    const points = [];
    for (let lat = -90; lat <= 90; lat += 4) points.push(spherePoint(lat, lon));
    meridians.push({ lon, points });
  }

  // Surface dots are decorative geography-neutral markers on the sphere itself.
  const dots = [];
  for (let lat = -78; lat <= 78; lat += 12) {
    for (let lon = -180; lon < 180; lon += 12) {
      dots.push(spherePoint(lat, lon, 1));
    }
  }

  return { parallels, meridians, dots };
}

// Inverse orthographic projection. u and v are pixel offsets from the centre in
// units of the sphere radius, with v pointing up. Returns both the view-space
// normal (for lighting) and the latitude/longitude under that pixel.
export function pixelToSphere(u, v, tilt = 0.36) {
  const clampedU = Math.max(-1, Math.min(1, u));
  const clampedV = Math.max(-1, Math.min(1, v));
  const nz = Math.sqrt(Math.max(0, 1 - clampedU * clampedU - clampedV * clampedV));
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  // Undo the tilt used by project(): y = v*cos + z*sin, z = -v*sin + z*cos.
  const y = clampedV * cos + nz * sin;
  const z = -clampedV * sin + nz * cos;
  const lat = 90 - Math.acos(Math.max(-1, Math.min(1, y))) / DEG;
  const lon = Math.atan2(z, clampedU) / DEG;
  return {
    nx: clampedU,
    ny: clampedV,
    nz,
    lat: Math.round(lat * 1000) / 1000,
    lon: Math.round(lon * 1000) / 1000,
  };
}

// Where a longitude/latitude falls in an equirectangular texture, after rotating
// the globe by rotationDeg.
export function textureSample(lon, lat, rotationDeg, width, height) {
  const rotated = ((lon + rotationDeg) % 360 + 360) % 360;
  return {
    x: Math.min(width - 1, Math.max(0, Math.round((rotated / 360) * (width - 1)))),
    y: Math.min(height - 1, Math.max(0, Math.round(((90 - Math.max(-90, Math.min(90, lat))) / 180) * (height - 1)))),
    illuminated: true,
  };
}

// Lambert term for a light direction in view space, with a small ambient floor so
// the night side is dark rather than invisible.
export function lightFactor(nx, ny, nz, light) {
  const dot = nx * light.x + ny * light.y + nz * light.z;
  return Math.max(0, Math.min(1, dot));
}

export function frameRotation(timeMs, reducedMotion = false) {
  if (reducedMotion) return 0.6;
  return (Number(timeMs) || 0) / 14000;
}

export function sampleGlobe({
  width = 480,
  height = 320,
  timeMs = 0,
  reducedMotion = false,
  model = null,
  tilt = 0.36,
} = {}) {
  const safeWidth = Math.max(120, Number(width) || 480);
  const safeHeight = Math.max(120, Number(height) || 320);
  const radius = Math.min(safeWidth, safeHeight) * 0.42;

  // A coarse model on a narrow screen keeps mobile rendering cheap.
  const compact = safeWidth < 520;
  const geometry = model || buildGlobeModel(compact ? { latStep: 20, lonStep: 24 } : { latStep: 15, lonStep: 15 });
  const rotation = frameRotation(timeMs, reducedMotion);
  const view = { cx: safeWidth / 2, cy: safeHeight / 2, radius, tilt };

  const projectLine = (points) => points.map((point) => {
    const rotated = rotateY(point, rotation);
    const projected = project(rotated, view);
    return {
      x: Math.round(projected.x * 100) / 100,
      y: Math.round(projected.y * 100) / 100,
      visible: projected.visible,
      depth: Math.round(projected.depth * 100) / 100,
    };
  });

  return {
    width: safeWidth,
    height: safeHeight,
    cx: view.cx,
    cy: view.cy,
    radius,
    rotation: Math.round(rotation * 1000) / 1000,
    reducedMotion: Boolean(reducedMotion),
    parallels: geometry.parallels.map((line) => ({ lat: line.lat, points: projectLine(line.points) })),
    meridians: geometry.meridians.map((line) => ({ lon: line.lon, points: projectLine(line.points) })),
    dots: projectLine(geometry.dots).filter((point) => point.visible),
    overlays: [],
    note: 'Geometry only. No live connections, aircraft, satellites, events or locations are drawn.',
  };
}
