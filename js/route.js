// Strecken: Routing (OSRM), Höhenprofil (Terrarium-Höhenkacheln), GPX, Position entlang der Strecke.

export const ELEVATION_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const ROUTER = {
  bike: 'https://routing.openstreetmap.de/routed-bike/route/v1/driving/',
  car: 'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
};

// Bekannte Anstiege. Wegpunkte [lon, lat]; Hauptstraßen, daher Auto-Routing.
export const PRESETS = [
  { id: 'alpe', name: "Alpe d'Huez (FR)", profile: 'car', points: [[6.0335, 45.0563], [6.0646, 45.0920]] },
  { id: 'angliru', name: 'Angliru (Asturien)', profile: 'car', points: [[-5.8796, 43.2213], [-5.9395, 43.2252]] },
  { id: 'ventoux', name: 'Mont Ventoux ab Bédoin (FR)', profile: 'car', points: [[5.1789, 44.1244], [5.2788, 44.1741]] },
];

// ---------------------------------------------------------------------------
// Geometrie
// ---------------------------------------------------------------------------
const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
export function haversine(a, b) {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
export function bearing(a, b) {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Verteilt Punkte gleichmäßig alle `step` Meter entlang der Linie. */
export function resample(coords, step = 10) {
  const out = [coords[0]];
  let carry = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const seg = haversine(a, b);
    if (seg === 0) continue;
    let d = step - carry;
    while (d <= seg) {
      const t = d / seg;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      d += step;
    }
    carry = seg - (d - step);
  }
  const last = coords[coords.length - 1];
  if (haversine(out[out.length - 1], last) > 1) out.push(last);
  return out;
}

function movingAverage(arr, half) {
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    let s = 0; let n = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(arr.length - 1, i + half); j++) { s += arr[j]; n++; }
    out[i] = s / n;
  }
  return out;
}

/**
 * Baut ein Streckenprofil: Punkte alle 10 m, kumulierte Distanz, geglättete Höhe, Steigung.
 * `elevations` (optional) passend zu `coords` – sonst werden sie geladen.
 */
export function buildProfile(points, elevations) {
  const dist = [0];
  for (let i = 1; i < points.length; i++) dist.push(dist[i - 1] + haversine(points[i - 1], points[i]));
  // Höhenraster ist ~15 m grob: stark glätten (~±80 m), sonst springt die Steigung
  const ele = movingAverage(movingAverage(elevations, 8), 4);
  const grade = new Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const a = Math.max(0, i - 5);
    const b = Math.min(points.length - 1, i + 5);
    const dd = dist[b] - dist[a];
    grade[i] = dd > 0 ? ((ele[b] - ele[a]) / dd) * 100 : 0;
  }
  let gain = 0;
  for (let i = 1; i < ele.length; i++) if (ele[i] > ele[i - 1]) gain += ele[i] - ele[i - 1];
  return { points, dist, ele, grade, total: dist[dist.length - 1], gain };
}

/** Position, Richtung, Höhe und Steigung bei Distanz d (m). */
export function positionAt(p, d) {
  d = Math.max(0, Math.min(p.total, d));
  let lo = 0; let hi = p.dist.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p.dist[m] <= d) lo = m; else hi = m; }
  const seg = p.dist[hi] - p.dist[lo] || 1;
  const t = Math.min(1, (d - p.dist[lo]) / seg);
  const a = p.points[lo]; const b = p.points[hi];
  const lngLat = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  // Blickrichtung: auf einen Punkt ~50 m voraus
  const ahead = p.points[Math.min(p.points.length - 1, hi + 5)];
  const behind = p.points[Math.max(0, lo - (ahead === b ? 5 : 0))];
  const brg = haversine(lngLat, ahead) > 2 ? bearing(lngLat, ahead) : bearing(behind, lngLat);
  return {
    lngLat,
    bearing: brg,
    ele: p.ele[lo] + (p.ele[hi] - p.ele[lo]) * t,
    grade: p.grade[lo] + (p.grade[hi] - p.grade[lo]) * t,
  };
}

// ---------------------------------------------------------------------------
// Netzwerk
// ---------------------------------------------------------------------------
export async function fetchRoute(points, profile = 'bike') {
  const url = ROUTER[profile] + points.map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(';') +
    '?overview=full&geometries=geojson';
  const r = await fetch(url);
  if (!r.ok) throw new Error('Routing fehlgeschlagen (' + r.status + ')');
  const j = await r.json();
  if (j.code !== 'Ok' || !j.routes?.length) throw new Error('Keine Route gefunden');
  return j.routes[0].geometry.coordinates;
}

const ZOOM = 13;
function lngLatToTile(lng, lat, z) {
  const n = 2 ** z;
  const x = ((lng + 180) / 360) * n;
  const latR = rad(lat);
  const y = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n;
  return [x, y];
}

async function loadTile(z, x, y) {
  const url = ELEVATION_TILES.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const r = await fetch(url);
  if (!r.ok) throw new Error('Höhendaten fehlen');
  const bmp = await createImageBitmap(await r.blob());
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  return { size: bmp.width, data: ctx.getImageData(0, 0, bmp.width, bmp.height).data };
}

/** Höhe (m) für jeden Punkt aus Terrarium-Kacheln (Zoom 13, ~15 m Raster). */
const tileCache = new Map(); // bleibt erhalten, damit Freie Fahrt schnell nachladen kann
export async function fetchElevations(points, onProgress) {
  const cache = new Map();
  const needed = new Set();
  for (const p of points) {
    const [x, y] = lngLatToTile(p[0], p[1], ZOOM);
    needed.add(`${Math.floor(x)}/${Math.floor(y)}`);
  }
  let done = 0;
  await Promise.all([...needed].map(async (k) => {
    const [x, y] = k.split('/').map(Number);
    if (!tileCache.has(k)) tileCache.set(k, loadTile(ZOOM, x, y).catch((e) => { tileCache.delete(k); throw e; }));
    cache.set(k, await tileCache.get(k));
    onProgress?.(++done / needed.size);
  }));
  const sample = (tile, px, py) => {
    const s = tile.size;
    const i = (Math.min(s - 1, Math.max(0, py)) * s + Math.min(s - 1, Math.max(0, px))) * 4;
    return tile.data[i] * 256 + tile.data[i + 1] + tile.data[i + 2] / 256 - 32768;
  };
  return points.map((p) => {
    const [x, y] = lngLatToTile(p[0], p[1], ZOOM);
    const tile = cache.get(`${Math.floor(x)}/${Math.floor(y)}`);
    const fx = (x - Math.floor(x)) * tile.size - 0.5;
    const fy = (y - Math.floor(y)) * tile.size - 0.5;
    const x0 = Math.floor(fx); const y0 = Math.floor(fy);
    const tx = fx - x0; const ty = fy - y0;
    const e00 = sample(tile, x0, y0); const e10 = sample(tile, x0 + 1, y0);
    const e01 = sample(tile, x0, y0 + 1); const e11 = sample(tile, x0 + 1, y0 + 1);
    return (e00 * (1 - tx) + e10 * tx) * (1 - ty) + (e01 * (1 - tx) + e11 * tx) * ty;
  });
}

/** GPX-Datei lesen: gibt [lon,lat] zurück. */
export function parseGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const pts = [...doc.querySelectorAll('trkpt, rtept')];
  if (pts.length < 2) throw new Error('Keine Trackpunkte in der GPX-Datei');
  const name = doc.querySelector('trk > name, rte > name, metadata > name')?.textContent?.trim();
  return { name, coords: pts.map((p) => [Number(p.getAttribute('lon')), Number(p.getAttribute('lat'))]) };
}

/** Komplette Pipeline: Linie -> Profil */
export async function profileFromCoords(coords, onProgress) {
  const pts = resample(coords, 10);
  const ele = await fetchElevations(pts, onProgress);
  return buildProfile(pts, ele);
}
