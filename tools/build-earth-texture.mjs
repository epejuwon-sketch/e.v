// Builds public/earth-texture.png: an equirectangular albedo map painted from the
// real coastline rings in public/earth-data.js.
//
// This is a visual, not data: ocean depth is stylised, land colour follows broad
// latitude bands, and no borders, cities, roads or live information are drawn.
// Run:  node tools/build-earth-texture.mjs
//
// No image library is used. The PNG is assembled by hand with node:zlib.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

const source = readFileSync(path.join(root, 'public', 'earth-data.js'), 'utf8');
const match = /export const LAND_RINGS = (\[[\s\S]*?\]);/.exec(source);
if (!match) throw new Error('LAND_RINGS not found in public/earth-data.js');
const rings = JSON.parse(match[1]);

const W = 1440;
const H = 720;
const mask = new Uint8Array(W * H);

function latOfRow(y) {
  return 90 - ((y + 0.5) / H) * 180;
}

// Scanline fill in longitude/latitude space. Each ring is treated as closed.
// Longitudes are unwrapped first: a ring that crosses the antimeridian otherwise
// produces a span across the whole map, which shows up as a false stripe.
function unwrap(ring) {
  const out = [];
  let offset = 0;
  let previous = null;
  for (const [lon, lat] of ring) {
    let value = lon + offset;
    if (previous !== null) {
      while (value - previous > 180) { offset -= 360; value -= 360; }
      while (previous - value > 180) { offset += 360; value += 360; }
    }
    out.push([value, lat]);
    previous = value;
  }
  return out;
}

for (const rawRing of rings) {
  const points = rawRing.length > 2 ? unwrap(rawRing) : null;
  if (!points) continue;
  let minLat = 90;
  let maxLat = -90;
  for (const [, lat] of points) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  const yStart = Math.max(0, Math.floor(((90 - maxLat) / 180) * H) - 1);
  const yEnd = Math.min(H - 1, Math.ceil(((90 - minLat) / 180) * H) + 1);

  for (let y = yStart; y <= yEnd; y += 1) {
    const lat = latOfRow(y);
    const crossings = [];
    for (let i = 0; i < points.length; i += 1) {
      const [lon1, lat1] = points[i];
      const [lon2, lat2] = points[(i + 1) % points.length];
      if ((lat1 <= lat && lat2 > lat) || (lat2 <= lat && lat1 > lat)) {
        const t = (lat - lat1) / (lat2 - lat1);
        crossings.push(lon1 + t * (lon2 - lon1));
      }
    }
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const lonA = crossings[i];
      const lonB = crossings[i + 1];
      const xa = Math.round(((lonA + 180) / 360) * W);
      const xb = Math.round(((lonB + 180) / 360) * W);
      if (xb < xa) continue;
      for (let x = xa; x <= xb; x += 1) {
        // Wrap the span into the map instead of clamping it at the edges.
        const wrapped = ((x % W) + W) % W;
        mask[y * W + wrapped] = 1;
      }
    }
  }
}

function hash(x, y) {
  let n = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function smoothNoise(x, y, scale) {
  const fx = x / scale;
  const fy = y / scale;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const a = hash(x0, y0);
  const b = hash(x0 + 1, y0);
  const c = hash(x0, y0 + 1);
  const d = hash(x0 + 1, y0 + 1);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

const rgb = new Uint8Array(W * H * 3);

function isLand(x, y) {
  if (x < 0 || x >= W) return false;
  if (y < 0 || y >= H) return false;
  return mask[y * W + x] === 1;
}

// Distance (in pixels) to the nearest ocean, capped, for coastal shallows and a
// darker shoreline. A small two-pass sweep is enough at this resolution.
const distance = new Uint8Array(W * H).fill(255);
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    if (mask[y * W + x]) distance[y * W + x] = 0;
  }
}
for (let pass = 0; pass < 4; pass += 1) {
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const index = y * W + x;
      if (distance[index] === 0) continue;
      let best = distance[index];
      const neighbours = [
        x > 0 ? distance[index - 1] : 255,
        x < W - 1 ? distance[index + 1] : 255,
        y > 0 ? distance[index - W] : 255,
        y < H - 1 ? distance[index + W] : 255,
      ];
      for (const value of neighbours) if (value + 1 < best) best = value + 1;
      distance[index] = Math.min(255, best);
    }
  }
}

// Colour stops by absolute latitude: tropical green, arid belt, temperate green,
// boreal, tundra, then ice. Noise warps the latitude so no hard band shows.
const LAND_STOPS = [
  [0, [46, 96, 44]],
  [10, [58, 105, 50]],
  [18, [150, 136, 88]],
  [27, [184, 158, 104]],
  [34, [126, 138, 80]],
  [46, [96, 120, 66]],
  [58, [76, 100, 64]],
  [68, [120, 134, 124]],
  [75, [176, 188, 188]],
  [83, [232, 238, 242]],
  [90, [242, 246, 250]],
];

function landColour(absLat, jitter, aridPatch) {
  const value = Math.max(0, Math.min(90, absLat + jitter));
  let lower = LAND_STOPS[0];
  let upper = LAND_STOPS[LAND_STOPS.length - 1];
  for (let i = 0; i < LAND_STOPS.length - 1; i += 1) {
    if (value >= LAND_STOPS[i][0] && value <= LAND_STOPS[i + 1][0]) {
      lower = LAND_STOPS[i];
      upper = LAND_STOPS[i + 1];
      break;
    }
  }
  const span = upper[0] - lower[0] || 1;
  const t = Math.max(0, Math.min(1, (value - lower[0]) / span));
  const eased = t * t * (3 - 2 * t);
  const blend = lower[1].map((channel, index) => channel + (upper[1][index] - channel) * eased);
  // Dry patches outside the main arid belt keep large landmasses from looking painted.
  if (aridPatch > 0.62) {
    const amount = (aridPatch - 0.62) * 22;
    blend[0] += amount * 2.1;
    blend[1] += amount * 1.7;
    blend[2] += amount * 1.1;
  }
  return blend;
}

for (let y = 0; y < H; y += 1) {
  const lat = latOfRow(y);
  const absLat = Math.abs(lat);
  for (let x = 0; x < W; x += 1) {
    const index = y * W + x;
    const i3 = index * 3;
    const n = smoothNoise(x, y, 26);
    const n2 = smoothNoise(x + 91, y + 37, 7);

    if (mask[index]) {
      const colour = landColour(
        absLat,
        (smoothNoise(x + 13, y + 71, 34) - 0.5) * 16 + (n2 - 0.5) * 4,
        smoothNoise(x + 220, y + 400, 48)
      );
      // Relief shading, still purely visual.
      const relief = (smoothNoise(x + 400, y + 120, 12) - 0.5) * 16 + (n - 0.5) * 8;
      // Coastline: a darker edge inside land.
      const d = distance[index];
      const coast = d <= 3 ? 0.86 + d * 0.03 : 1;
      for (let channel = 0; channel < 3; channel += 1) {
        rgb[i3 + channel] = Math.max(0, Math.min(255, (colour[channel] + relief) * coast));
      }
    } else {
      const d = distance[index];
      // Ocean: deep blue, lighter shelf near coasts, slow variation with noise.
      const shelf = d <= 8 ? (8 - d) / 8 : 0;
      const depth = 0.85 + smoothNoise(x + 700, y + 200, 70) * 0.3;
      const r = (7 + shelf * 22 + n * 4) * depth;
      const g = (30 + shelf * 58 + n * 10) * depth;
      const b = (72 + shelf * 46 + n * 14) * depth;
      rgb[i3] = Math.min(255, r + 3);
      rgb[i3 + 1] = Math.min(255, g + 7);
      rgb[i3 + 2] = Math.min(255, b + 14);
    }
  }
}

// Softly blur the poles so no seam or hard edge shows at the top of the sphere.
for (let y = 0; y < 24; y += 1) {
  const fade = y / 24;
  for (let x = 0; x < W; x += 1) {
    const i3 = (y * W + x) * 3;
    rgb[i3] = rgb[i3] * fade + 226 * (1 - fade);
    rgb[i3 + 1] = rgb[i3 + 1] * fade + 234 * (1 - fade);
    rgb[i3 + 2] = rgb[i3 + 2] * fade + 240 * (1 - fade);
  }
}
for (let y = H - 24; y < H; y += 1) {
  const fade = (H - 1 - y) / 24;
  for (let x = 0; x < W; x += 1) {
    const i3 = (y * W + x) * 3;
    rgb[i3] = rgb[i3] * fade + 226 * (1 - fade);
    rgb[i3 + 1] = rgb[i3 + 1] * fade + 234 * (1 - fade);
    rgb[i3 + 2] = rgb[i3 + 2] * fade + 240 * (1 - fade);
  }
}

// ---- PNG assembly
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y += 1) {
  raw[y * (W * 3 + 1)] = 0;
  Buffer.from(rgb.buffer, y * W * 3, W * 3).copy(raw, y * (W * 3 + 1) + 1);
}

const table = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  table[n] = c >>> 0;
}
function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = table[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // truecolour
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const output = path.join(root, 'public', 'earth-texture.png');
writeFileSync(output, png);
console.log({ output, bytes: png.length, width: W, height: H });
