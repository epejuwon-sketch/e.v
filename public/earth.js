// EARTH RENDERER - a textured sphere, drawn from a local albedo map.
//
// The map is painted from real Natural Earth coastlines (public domain) by
// tools/build-earth-texture.mjs and served from this origin. Nothing is fetched
// from a third party at runtime, and no live overlay (flights, satellites,
// connections, events) is drawn because no such source is connected.
//
// The per-pixel loop is deliberately small: for each visible pixel the inverse
// orthographic projection gives a latitude and longitude once, and the lighting
// term is precomputed. A frame only re-samples the texture by longitude, which
// keeps rotation smooth on a phone without a GPU.

import { DEG, pixelToSphere, lightFactor } from './globe-core.js';

const TEXTURE_URL = '/earth-texture.png';

function loadTexture() {
  return new Promise((resolve) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, 0, 0);
        resolve({ data: ctx.getImageData(0, 0, canvas.width, canvas.height), width: canvas.width, height: canvas.height });
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = TEXTURE_URL;
  });
}

export function createEarth(canvas, { reducedMotion = false, onUnavailable = null } = {}) {
  const ctx = canvas.getContext?.('2d', { alpha: true });
  if (!ctx) {
    onUnavailable?.('This browser cannot draw a canvas, so the Earth view is unavailable.');
    return null;
  }

  const state = {
    rotation: 0.6,
    zoom: 1,
    tilt: 0.34,
    texture: null,
    ready: false,
    paused: Boolean(reducedMotion),
    reducedMotion: Boolean(reducedMotion),
    dragging: false,
    lastPointer: null,
    visible: true,
    frame: null,
    raf: 0,
    lastDraw: 0,
    cache: null,
    pointerDistance: null,
    fps: 30,
  };

  const light = (() => {
    const x = -0.52;
    const y = 0.46;
    const z = 0.72;
    const length = Math.hypot(x, y, z);
    return { x: x / length, y: y / length, z: z / length };
  })();

  function cacheKey() {
    const width = canvas.clientWidth || 420;
    const height = canvas.clientHeight || 320;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Cap the internal resolution: the texture is 1440x720 and a sphere this size
    // shows it fully while keeping the per-pixel loop affordable on a phone.
    const internalWidth = Math.max(220, Math.min(Math.round(width * dpr), 620));
    return { width, height, dpr, internalWidth, internalHeight: Math.round(internalWidth * (height / width)) };
  }

  function buildCache() {
    const key = cacheKey();
    const { internalWidth: w, internalHeight: h } = key;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const radius = Math.min(w, h) * 0.44 * state.zoom;
    const cx = w / 2;
    const cy = h / 2;
    const texW = state.texture ? state.texture.width : 1440;
    const texH = state.texture ? state.texture.height : 720;

    const count = [];
    const baseX = [];
    const rows = [];
    const shades = [];
    const rims = [];
    const xStart = Math.max(0, Math.floor(cx - radius - 1));
    const xEnd = Math.min(w - 1, Math.ceil(cx + radius + 1));
    const yStart = Math.max(0, Math.floor(cy - radius - 1));
    const yEnd = Math.min(h - 1, Math.ceil(cy + radius + 1));

    for (let py = yStart; py <= yEnd; py += 1) {
      for (let px = xStart; px <= xEnd; px += 1) {
        const u = (px + 0.5 - cx) / radius;
        const v = (cy - py - 0.5) / radius;
        if (u * u + v * v > 1) continue;
        const sphere = pixelToSphere(u, v, state.tilt);
        const lon = sphere.lon;
        const row = Math.min(texH - 1, Math.max(0, Math.round((90 - sphere.lat) / 180 * (texH - 1))));
        baseX.push(((lon + 180) / 360) * texW);
        rows.push(row);
        const shade = lightFactor(sphere.nx, sphere.ny, sphere.nz, light);
        shades.push(0.16 + 0.94 * shade);
        rims.push(Math.pow(1 - sphere.nz, 3.2));
        count.push(py * w + px);
      }
    }

    const image = ctx.createImageData(w, h);
    state.cache = {
      w, h, radius, cx, cy,
      indices: Uint32Array.from(count),
      baseX: Float32Array.from(baseX),
      rows: Uint16Array.from(rows),
      shades: Float32Array.from(shades),
      rims: Float32Array.from(rims),
      image,
      texW,
      texH,
      zoom: state.zoom,
    };
  }

  function drawAtmosphere(radius, cx, cy) {
    const glow = ctx.createRadialGradient(cx, cy, radius * 0.94, cx, cy, radius * 1.16);
    glow.addColorStop(0, 'rgba(96,196,255,0.26)');
    glow.addColorStop(0.45, 'rgba(70,170,255,0.12)');
    glow.addColorStop(1, 'rgba(20,60,120,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.18, 0, Math.PI * 2);
    ctx.fill();
  }

  function paint() {
    if (!state.ready || !state.cache) return;
    const cache = state.cache;
    const { w, h, image, texW, texH, radius, cx, cy } = cache;
    const out = image.data;
    const tex = state.texture.data;
    const texPixels = tex.data;
    let offset = ((state.rotation / 360) * texW) % texW;
    if (offset < 0) offset += texW;
    const shift = Math.round(offset);

    // Clear the previous frame's disk so no stale pixel survives a zoom change.
    out.fill(0);

    const indices = cache.indices;
    const baseX = cache.baseX;
    const rows = cache.rows;
    const shades = cache.shades;
    const rims = cache.rims;
    const total = indices.length;

    for (let i = 0; i < total; i += 1) {
      let x = (baseX[i] + shift) % texW;
      if (x < 0) x += texW;
      const textureIndex = ((rows[i] * texW) + (x | 0)) * 4;
      const outIndex = indices[i] * 4;
      const shade = shades[i];
      const rim = rims[i];
      out[outIndex] = Math.min(255, texPixels[textureIndex] * shade + rim * 52);
      out[outIndex + 1] = Math.min(255, texPixels[textureIndex + 1] * shade + rim * 116);
      out[outIndex + 2] = Math.min(255, texPixels[textureIndex + 2] * shade + rim * 168);
      out[outIndex + 3] = 255;
    }

    ctx.putImageData(image, 0, 0);
    drawAtmosphere(radius, cx, cy);

    // A crisp limb keeps the sphere from looking like a pasted circle.
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(122,214,255,0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  function tick(time) {
    state.raf = requestAnimationFrame(tick);
    if (!state.visible || document.visibilityState === 'hidden') return;
    if (!state.paused && !state.dragging) {
      const delta = state.lastDraw ? Math.min(120, time - state.lastDraw) : 16;
      state.rotation = (state.rotation + (3.2 * delta) / 1000) % 360;
    }
    state.lastDraw = time;
    if (time - (state.lastPaint || 0) < 1000 / state.fps) return;
    state.lastPaint = time;
    paint();
  }

  function renderOnce() {
    if (state.cache && state.cache.zoom !== state.zoom) buildCache();
    paint();
  }

  function setZoom(next) {
    state.zoom = Math.max(0.82, Math.min(1.9, Number(next) || 1));
    buildCache();
    paint();
  }

  // ---- interaction
  function pointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    state.dragging = true;
    state.lastPointer = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture?.(event.pointerId);
    canvas.classList.add('is-dragging');
  }

  function pointerMove(event) {
    if (!state.dragging || !state.lastPointer) return;
    const dx = event.clientX - state.lastPointer.x;
    state.lastPointer = { x: event.clientX, y: event.clientY };
    state.rotation = (state.rotation - dx * 0.34) % 360;
    if (!state.paused) paint();
    else paint();
  }

  function pointerUp(event) {
    state.dragging = false;
    state.lastPointer = null;
    canvas.releasePointerCapture?.(event.pointerId);
    canvas.classList.remove('is-dragging');
  }

  function wheel(event) {
    event.preventDefault();
    setZoom(state.zoom + (event.deltaY > 0 ? -0.08 : 0.08));
  }

  function keydown(event) {
    const step = 6;
    let handled = true;
    if (event.key === 'ArrowLeft') state.rotation -= step;
    else if (event.key === 'ArrowRight') state.rotation += step;
    else if (event.key === 'ArrowUp') state.tilt = Math.max(-0.7, state.tilt - 0.05);
    else if (event.key === 'ArrowDown') state.tilt = Math.max(-0.7, Math.min(0.7, state.tilt + 0.05));
    else if (event.key === '+' || event.key === '=') setZoom(state.zoom + 0.1);
    else if (event.key === '-') setZoom(state.zoom - 0.1);
    else handled = false;
    if (!handled) return;
    event.preventDefault();
    buildCache();
    paint();
  }

  canvas.addEventListener('pointerdown', pointerDown);
  canvas.addEventListener('pointermove', pointerMove);
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerUp);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('keydown', keydown);

  const observer = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      state.visible = entries.some((entry) => entry.isIntersecting);
    }, { threshold: 0.05 })
    : null;
  observer?.observe(canvas);

  const resize = () => {
    buildCache();
    paint();
  };
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  resizeObserver?.observe(canvas);

  loadTexture().then((texture) => {
    if (!texture) {
      onUnavailable?.('The Earth texture could not be loaded, so the globe is unavailable. The rest of Command works normally.');
      return;
    }
    state.texture = texture;
    state.ready = true;
    buildCache();
    paint();
    state.raf = requestAnimationFrame(tick);
    canvas.dataset.earth = 'ready';
  });

  return {
    start() {
      if (!state.raf) state.raf = requestAnimationFrame(tick);
    },
    stop() {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
    },
    destroy() {
      this.stop();
      observer?.disconnect();
      resizeObserver?.disconnect();
      canvas.removeEventListener('pointerdown', pointerDown);
      canvas.removeEventListener('pointermove', pointerMove);
      canvas.removeEventListener('pointerup', pointerUp);
      canvas.removeEventListener('pointercancel', pointerUp);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('keydown', keydown);
    },
    zoomIn() { setZoom(state.zoom + 0.12); },
    zoomOut() { setZoom(state.zoom - 0.12); },
    reset() {
      state.zoom = 1;
      state.tilt = 0.34;
      state.rotation = 0.6;
      buildCache();
      paint();
    },
    toggleRotation() {
      state.paused = !state.paused;
      paint();
      return state.paused;
    },
    isRotating() { return !state.paused; },
    setPaused(value) { state.paused = Boolean(value); },
    state() {
      return {
        ready: state.ready,
        rotation: Math.round(state.rotation * 10) / 10,
        zoom: Math.round(state.zoom * 100) / 100,
        tilt: state.tilt,
        paused: state.paused,
        reducedMotion: state.reducedMotion,
        pixels: state.cache ? state.cache.indices.length : 0,
        overlays: [],
        note: 'Textured sphere from local coastline data. No live locations, flights, satellites or events are drawn.',
      };
    },
  };
}

export const EARTH_NOTE = 'Visual only. The texture is painted from public-domain coastlines; no live overlay is shown.';
export const DEGREES = DEG;
