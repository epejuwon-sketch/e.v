// Builds public/earth-data.js from the public-domain Natural Earth 110m land
// TopoJSON (world-atlas@2). Run once, offline:  node tools/build-earth.mjs
//
// The output keeps the browser free of any third-party map request and keeps the
// globe honest: coastline geometry only, no borders, cities or live overlays.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const input = process.argv[2] || '/tmp/land110.json';
const output = path.join(here, '..', 'public', 'earth-data.js');

const topo = JSON.parse(readFileSync(input, 'utf8'));
const { scale, translate } = topo.transform;
const arcs = topo.arcs.map((arc) => {
  let x = 0;
  let y = 0;
  return arc.map(([dx, dy]) => {
    x += dx;
    y += dy;
    return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
  });
});

function line(index) {
  if (index >= 0) return arcs[index];
  return [...arcs[~index]].reverse();
}

function ring(arcIndices) {
  const points = [];
  for (const index of arcIndices) {
    const segment = line(index);
    for (let i = points.length ? 1 : 0; i < segment.length; i += 1) points.push(segment[i]);
  }
  return points;
}

function simplify(points, tolerance) {
  if (points.length < 4) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let maxDist = 0;
    let index = -1;
    const [x1, y1] = points[first];
    const [x2, y2] = points[last];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const denom = Math.hypot(dx, dy);
    // A closed ring has identical endpoints, so the baseline length is zero.
    // Measure from the first point instead, otherwise every vertex looks
    // collinear and the ring collapses to two points.
    for (let i = first + 1; i < last; i += 1) {
      const [px, py] = points[i];
      const dist = denom > 1e-9
        ? Math.abs(dy * px - dx * py + x2 * y1 - y2 * x1) / denom
        : Math.hypot(px - x1, py - y1);
      if (dist > maxDist) { maxDist = dist; index = i; }
    }
    if (maxDist > tolerance && index > 0) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

const polygons = [];
function addPolygon(rings) {
  const outer = simplify(ring(rings[0]), 0.35);
  if (outer.length < 4) return;
  polygons.push(outer);
}

for (const geometry of topo.objects.land.geometries) {
  if (geometry.type === 'Polygon') addPolygon(geometry.arcs);
  if (geometry.type === 'MultiPolygon') for (const poly of geometry.arcs) addPolygon(poly);
}

const encode = (points) => points.map(([lon, lat]) => [Math.round(lon * 10) / 10, Math.round(lat * 10) / 10]);

const final = polygons
  .filter((points) => {
    let minLon = 180; let maxLon = -180; let minLat = 90; let maxLat = -90;
    for (const [lon, lat] of points) {
      minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
    }
    return Math.max(maxLon - minLon, maxLat - minLat) > 0.6;
  })
  .map(encode);

const count = final.reduce((n, p) => n + p.length, 0);
const body = `// EARTH DATA - coastline rings for the globe, derived from Natural Earth 110m
// land polygons (public domain) via the world-atlas TopoJSON package.
//
// Each ring is [longitude, latitude] in degrees. The data is geography only: no
// borders, cities, flights, satellites or live events are contained here.
// Generated offline by tools/build-earth.mjs; the browser never fetches map data
// from another origin.

export const LAND_RINGS = ${JSON.stringify(final)};

export const LAND_META = {
  source: 'Natural Earth 1:110m land (public domain), via world-atlas@2',
  rings: ${final.length},
  points: ${count},
  note: 'Coastline geometry only. No live overlay is drawn from this data.',
};
`;
writeFileSync(output, body);
console.log({ rings: final.length, points: count, bytes: body.length });
