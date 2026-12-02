// PRAYER - respectful prayer-time reminders and Qibla direction.
//
// ULTRON does not issue religious rulings. Times come from a public, no-key
// service (Aladhan) and are shown as the publisher published them. The Qibla
// bearing is computed locally with the standard spherical formula and is an
// approximation of direction only. Nothing here is fatwa, fiqh or legal advice.

const DEFAULT_BASE = 'https://api.aladhan.com/v1';
const KAABA_LAT = 21.422487;
const KAABA_LON = 39.826206;

function prayerBase() {
  return String(process.env.ULTRON_PRAYER_URL || DEFAULT_BASE).replace(/\/+$/, '');
}

function validCoord(value, min, max) {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function qiblaBearing(lat, lon) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const toDeg = (rad) => (rad * 180) / Math.PI;
  const phi1 = toRad(lat);
  const phi2 = toRad(KAABA_LAT);
  const dLambda = toRad(KAABA_LON - lon);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  let bearing = toDeg(Math.atan2(y, x));
  if (bearing < 0) bearing += 360;
  return Math.round(bearing);
}

function cardinal(bearing) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(bearing / 45) % 8];
}

async function prayerTimes(lat, lon) {
  const url = `${prayerBase()}/timings/${encodeURIComponent(new Date().toISOString().slice(0, 10))}?latitude=${lat}&longitude=${lon}&method=2`;
  const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`prayer service returned ${response.status}`);
  const body = await response.json();
  const timings = body?.data?.timings;
  if (!timings || typeof timings !== 'object') throw new Error('prayer service returned no timings');
  const pick = (key) => (typeof timings[key] === 'string' ? timings[key] : null);
  return {
    date: body?.data?.date?.readable || new Date().toISOString().slice(0, 10),
    location: { latitude: lat, longitude: lon },
    timings: {
      fajr: pick('Fajr'),
      sunrise: pick('Sunrise'),
      dhuhr: pick('Dhuhr'),
      asr: pick('Asr'),
      maghrib: pick('Maghrib'),
      isha: pick('Isha'),
    },
    qibla: { bearing: qiblaBearing(lat, lon), cardinal: cardinal(qiblaBearing(lat, lon)) },
    source: prayerBase(),
    note: 'Times are published by the upstream service and shown as received. ULTRON does not issue religious rulings; the Qibla bearing is an approximate direction only.',
  };
}

export { prayerTimes, qiblaBearing, validCoord, prayerBase };