// 3D-Karte (MapLibre + OpenStreetMap/OpenFreeMap) und Fahrt entlang einer Strecke.
import { registerDemProtocol, DEM_TILES, addWorldLayersFor } from './worlds.js?v=1.13.0';
import { PRESETS, fetchRoute, profileFromCoords, positionAt, parseGpx } from './route.js?v=1.13.0';

const $ = (id) => document.getElementById(id);
const STYLE = 'https://tiles.openfreemap.org/styles/liberty';

export const ride = {
  profile: null,
  name: '',
  dist: 0, // gefahrene Meter auf der Strecke
  lastAdvance: performance.now(),
  vMs: 0,
  map: null,
  mapReady: false,
  drawing: false,
  drawPoints: [],
  drawMarkers: [],
  onLog: () => {},
  onRouteChange: () => {},
  smoothBearing: null,
};

// Steigung als Mittel über ~100 m (40 m zurück, 60 m voraus): kurze Buckel zählen nicht
export const GRADE_WINDOW = { back: 40, ahead: 60 };
export function rideGrade() {
  const p = ride.profile;
  if (!p) return 0;
  let a = ride.dist - GRADE_WINDOW.back; let b = ride.dist + GRADE_WINDOW.ahead;
  if (a < 0) { b = Math.min(p.total, b - a); a = 0; }
  if (b > p.total) { a = Math.max(0, a - (b - p.total)); b = p.total; }
  if (b - a < 20) return 0;
  const g = ((positionAt(p, b).ele - positionAt(p, a).ele) / (b - a)) * 100;
  return Math.max(-20, Math.min(25, g));
}

/** Wird jede Simulationsrunde aufgerufen */
export function rideAdvance(dt, vMs) {
  ride.vMs = vMs;
  ride.lastAdvance = performance.now();
  if (!ride.profile) return;
  ride.dist += vMs * dt;
  if (ride.dist >= ride.profile.total) {
    ride.dist = ride.profile.total;
    if (!ride.roam) ride.finished = true; // Freie Fahrt: wartet, bis das nächste Stück geladen ist
  }
  if (!ride.roam && Math.random() < 0.05) localStorage.setItem('rideDist', String(Math.round(ride.dist)));
}

// ---------------------------------------------------------------------------
// Karte
// ---------------------------------------------------------------------------
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Laden fehlgeschlagen: ' + src));
    document.head.appendChild(s);
  });
}

export async function ensureMapLib() {
  if (!window.maplibregl) {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'vendor/maplibre-gl.css';
    document.head.appendChild(css);
    await loadScript('vendor/maplibre-gl.js');
  }
  return window.maplibregl;
}
export { STYLE as MAP_STYLE };

export async function initMap() {
  if (ride.map) { ride.map.resize(); return; }
  await ensureMapLib();
  const maplibregl = window.maplibregl;
  registerDemProtocol(maplibregl);

  const map = new maplibregl.Map({
    container: 'map',
    style: STYLE,
    center: [6.03, 45.06],
    zoom: 12,
    pitch: 0,
    maxPitch: 75,
    attributionControl: { compact: true },
  });
  ride.map = map;
  map.on('error', (e) => ride.onLog('Karte:', e.error?.message || e.message || 'Fehler'));

  map.on('load', () => {
    map.addSource('dem', {
      type: 'raster-dem',
      tiles: [DEM_TILES],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 14,
      attribution: 'Höhe: Mapzen/AWS Terrain Tiles',
    });
    map.setTerrain({ source: 'dem', exaggeration: 1.2 });
    try {
      map.addLayer({ id: 'hillshade', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': 0.35 } },
        firstSymbolLayer(map));
    } catch { /* optional */ }
    try { map.setSky({ 'sky-color': '#7fb2e6', 'horizon-color': '#dfe9f3', 'fog-color': '#dfe9f3', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.6 }); } catch { /* ältere Versionen */ }

    map.addSource('route', { type: 'geojson', data: emptyLine() });
    map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4, 16, 14] } });
    map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ff6b1a', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 16, 9] } });
    map.addSource('done', { type: 'geojson', data: emptyLine() });
    map.addLayer({ id: 'done', type: 'line', source: 'done', layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#2e86de', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 16, 9] } });
    map.addSource('rider', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'rider', type: 'circle', source: 'rider',
      paint: { 'circle-radius': 9, 'circle-color': '#ff6b1a', 'circle-stroke-width': 3, 'circle-stroke-color': '#fff', 'circle-pitch-alignment': 'map' } });
    ride.mapReady = true;
    if (ride.profile) showRouteOnMap(true);
    addBike(map);
    requestAnimationFrame(frame);
  });

  // Zoomen mit zwei Fingern / Mausrad: Kamera folgt weiter, merkt sich aber den Zoom
  map.dragRotate.disable();
  map.touchZoomRotate.disableRotation();
  map.on('zoomstart', (e) => { if (e.originalEvent) userZooming = true; });
  map.on('zoomend', (e) => {
    if (!userZooming) return;
    userZooming = false;
    CAM.zoom = Math.max(CAM.min, Math.min(CAM.max, map.getZoom()));
    localStorage.setItem('camZoom', CAM.zoom.toFixed(2));
  });

  map.on('click', (e) => {
    const p = [e.lngLat.lng, e.lngLat.lat];
    if (ride.pickStart) { const cb = ride.pickStart; ride.pickStart = null; cb(p); return; }
    if (!ride.drawing) return;
    addDrawPoint(p);
  });
}

// 3D-Fahrrad (three.js) statt des Punkts; ohne three.js bleibt der Punkt
let bike = null;
let bikeBearing = null;
async function addBike(map) {
  try {
    const [THREE, { createBikeLayer }] = await Promise.all([
      import('../vendor/three-lite.min.js'), import('./bike3d.js?v=1.13.0')]);
    bike = createBikeLayer(THREE, { scale: BIKE_SCALE });
    map.addLayer(bike.layer);
    map.setLayoutProperty('rider', 'visibility', 'none');
  } catch (e) { ride.onLog('3D-Rad:', e.message); bike = null; }
}
// Echte Größe ab Zoom 19; weiter weg wird das Rad mitvergrößert, damit man es noch sieht
const REAL_SIZE_ZOOM = 19;
const bikeScaleFor = (z) => Math.min(25, Math.max(1, 2 ** (REAL_SIZE_ZOOM - z)));
const BIKE_SCALE = 1;

function firstSymbolLayer(map) {
  return map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
}
const emptyLine = () => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} });

export function showRouteOnMap(fit) {
  const map = ride.map;
  if (!map || !ride.mapReady || !ride.profile) return;
  try { addWorldLayersFor(map, ride.profile.points, { before: 'route-casing' }); } catch (e) { ride.onLog('Welt:', e.message); }
  map.getSource('route').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: ride.profile.points }, properties: {} });
  if (fit === 'start') {
    map.jumpTo({ center: ride.profile.points[0], zoom: 16, pitch: 60 });
  } else if (fit) {
    const b = new window.maplibregl.LngLatBounds();
    ride.profile.points.forEach((p) => b.extend(p));
    map.fitBounds(b, { padding: 40, pitch: 45, duration: 0 });
    overviewUntil = performance.now() + 2500;
  }
}

// ---------------------------------------------------------------------------
// Kamera folgt dem Fahrer
// ---------------------------------------------------------------------------
let overviewUntil = 0;
// Kamera wie vorher: schräg von oben
const CAM = { zoom: Number(localStorage.getItem('camZoom')) || 21, pitch: 68, pad: 0.4, min: 14, max: 22 };
let userZooming = false;
export function zoomBy(d) {
  CAM.zoom = Math.max(CAM.min, Math.min(CAM.max, CAM.zoom + d));
  localStorage.setItem('camZoom', CAM.zoom.toFixed(2));
}
let lastDoneUpdate = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const map = ride.map;
  if (!map || !ride.profile || ride.drawing || ride.pickStart || document.hidden) return;
  if ($('map').offsetParent === null) return; // nicht sichtbar
  // zwischen den Simulationstakten weiterrechnen, damit es flüssig wirkt
  const extra = ride.finished ? 0 : ride.vMs * Math.min(0.3, (now - ride.lastAdvance) / 1000);
  const pos = positionAt(ride.profile, ride.dist + extra);
  map.getSource('rider').setData({ type: 'Feature', geometry: { type: 'Point', coordinates: pos.lngLat }, properties: {} });
  if (bike) {
    if (bikeBearing === null) bikeBearing = pos.bearing;
    bikeBearing = (bikeBearing + (((pos.bearing - bikeBearing + 540) % 360) - 180) * 0.2 + 360) % 360;
    bike.update({ lngLat: pos.lngLat, bearing: bikeBearing, grade: pos.grade, speed: ride.finished ? 0 : ride.vMs, cadence: ride.finished ? 0 : ride.cadence || 0 });
  }
  if (now - lastDoneUpdate > 1000) {
    lastDoneUpdate = now;
    const idx = ride.profile.dist.findIndex((d) => d > ride.dist);
    const done = ride.profile.points.slice(0, idx < 0 ? undefined : idx).concat([pos.lngLat]);
    map.getSource('done').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: done }, properties: {} });
    drawProfile();
  }
  if (now < overviewUntil) return;
  // Richtung sanft nachführen
  if (ride.smoothBearing === null) ride.smoothBearing = pos.bearing;
  let diff = ((pos.bearing - ride.smoothBearing + 540) % 360) - 180;
  ride.smoothBearing = (ride.smoothBearing + diff * 0.06 + 360) % 360;
  const h = map.getContainer().clientHeight;
  const cam = { center: pos.lngLat, bearing: ride.smoothBearing, pitch: CAM.pitch, padding: { top: h * CAM.pad, bottom: 0, left: 0, right: 0 } };
  if (!userZooming) cam.zoom = CAM.zoom;
  map.jumpTo(cam);
  bike?.setScale(bikeScaleFor(map.getZoom()));
}

// ---------------------------------------------------------------------------
// Höhenprofil
// ---------------------------------------------------------------------------
export function drawProfile() {
  const c = $('profile');
  const p = ride.profile;
  if (!c || !p || c.offsetParent === null) return;
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth; const h = c.clientHeight;
  if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  // Freie Fahrt: nur die letzten 2 km bis zur nächsten Kreuzung zeigen
  const d0 = ride.roam ? Math.max(0, ride.dist - 2000) : 0;
  const i0 = Math.max(0, p.dist.findIndex((d) => d >= d0));
  const eles = p.ele.slice(i0);
  const min = Math.min(...eles); const max = Math.max(...eles);
  const span = Math.max(50, max - min);
  const X = (d) => ((d - d0) / Math.max(1, p.total - d0)) * w;
  const Y = (e) => h - 4 - ((e - min) / span) * (h - 12);
  const step = Math.max(1, Math.floor((p.dist.length - i0) / w));
  ctx.beginPath(); ctx.moveTo(0, h);
  for (let i = i0; i < p.dist.length; i += step) ctx.lineTo(X(p.dist[i]), Y(p.ele[i]));
  ctx.lineTo(w, h); ctx.closePath();
  ctx.fillStyle = 'rgba(138,148,166,0.35)'; ctx.fill();
  // gefahrener Teil
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, X(ride.dist), h); ctx.clip();
  ctx.fillStyle = 'rgba(255,107,26,0.55)'; ctx.fill(); ctx.restore();
  const pos = positionAt(p, ride.dist);
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(X(ride.dist), Y(pos.ele), 4, 0, Math.PI * 2); ctx.fill();
}

// ---------------------------------------------------------------------------
// Strecke laden
// ---------------------------------------------------------------------------
export async function loadCoords(coords, name, { keepDist = false } = {}) {
  setRouteStatus('Lade Höhendaten…');
  const profile = await profileFromCoords(coords, (f) => setRouteStatus(`Lade Höhendaten… ${Math.round(f * 100)} %`));
  ride.profile = profile;
  ride.name = name;
  ride.roam = false;
  ride.finished = false;
  ride.smoothBearing = null;
  if (!keepDist) ride.dist = 0;
  ride.dist = Math.min(ride.dist, profile.total);
  localStorage.setItem('route', JSON.stringify({ name, coords: simplify(coords) }));
  localStorage.setItem('rideDist', String(Math.round(ride.dist)));
  setRouteStatus('');
  showRouteOnMap(true);
  ride.onRouteChange();
  ride.onLog(`Strecke „${name}“: ${(profile.total / 1000).toFixed(1)} km, ${Math.round(profile.gain)} hm`);
}

// Für localStorage: Punkte näher als 5 m weglassen
function simplify(coords) {
  const out = [coords[0]];
  for (const c of coords) {
    const l = out[out.length - 1];
    if (Math.abs(c[0] - l[0]) + Math.abs(c[1] - l[1]) > 0.00005) out.push([+c[0].toFixed(6), +c[1].toFixed(6)]);
  }
  return out;
}

export async function loadPreset(id) {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) return;
  setRouteStatus('Berechne Route…');
  const coords = await fetchRoute(p.points, p.profile);
  await loadCoords(coords, p.name);
}

export async function restoreRoute() {
  const saved = JSON.parse(localStorage.getItem('route') || 'null');
  if (!saved?.coords?.length) return false;
  ride.dist = Number(localStorage.getItem('rideDist')) || 0;
  await loadCoords(saved.coords, saved.name, { keepDist: true });
  return true;
}

export async function loadGpxFile(file) {
  const { name, coords } = parseGpx(await file.text());
  await loadCoords(coords, name || file.name.replace(/\.gpx$/i, ''));
}

export function restartRoute() {
  ride.dist = 0; ride.finished = false; ride.smoothBearing = null;
  localStorage.setItem('rideDist', '0');
}

// ---------------------------------------------------------------------------
// Eigene Strecke zeichnen
// ---------------------------------------------------------------------------
export function startDrawing() {
  ride.drawing = true;
  ride.drawPoints = [];
  ride.map?.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 600 });
  setRouteStatus('Tippe Punkte auf die Karte (Start, Zwischenpunkte, Ziel), dann „Fertig“.');
}

function addDrawPoint(p) {
  ride.drawPoints.push(p);
  const el = document.createElement('div');
  el.className = 'draw-pt';
  el.textContent = ride.drawPoints.length;
  ride.drawMarkers.push(new window.maplibregl.Marker({ element: el }).setLngLat(p).addTo(ride.map));
}

export function cancelDrawing() {
  ride.drawing = false;
  ride.drawMarkers.forEach((m) => m.remove());
  ride.drawMarkers = [];
  setRouteStatus('');
}

export async function finishDrawing() {
  const pts = ride.drawPoints.slice();
  if (pts.length < 2) { setRouteStatus('Mindestens zwei Punkte setzen.'); return; }
  cancelDrawing();
  setRouteStatus('Berechne Fahrradroute…');
  const coords = await fetchRoute(pts, 'bike');
  await loadCoords(coords, 'Eigene Strecke');
}

export function setRouteStatus(t) {
  const el = $('routeStatus');
  if (!el) return;
  el.textContent = t;
  el.classList.toggle('hidden', !t);
}

export { PRESETS };

/** Profil der Freien Fahrt setzen (wird beim Abbiegen verlängert; Distanz bleibt) */
export function setRoamProfile(profile, { start = false } = {}) {
  ride.profile = profile;
  ride.roam = true;
  ride.name = 'Erkunden';
  ride.finished = false;
  if (start) { ride.dist = 0; ride.smoothBearing = null; }
  showRouteOnMap(start ? 'start' : false);
  lastDoneUpdate = 0;
}

export function pickStartOnMap(cb) {
  ride.pickStart = cb;
  ride.map?.easeTo({ pitch: 0, bearing: 0, zoom: Math.max(ride.map.getZoom(), 13), padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 600 });
}

/** Aktuelle Strecke entfernen (auch gespeicherte) */
export function clearRoute() {
  ride.profile = null; ride.roam = false; ride.dist = 0; ride.finished = false; ride.name = '';
  localStorage.removeItem('route'); localStorage.removeItem('rideDist');
  if (ride.map && ride.mapReady) {
    for (const id of ['route', 'done']) ride.map.getSource(id).setData(emptyLine());
    ride.map.getSource('rider').setData({ type: 'FeatureCollection', features: [] });
    bike?.hide(); bikeBearing = null;
    ride.map.easeTo({ pitch: 0, bearing: 0, zoom: 12, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 600 });
  }
  const c = document.getElementById('profile');
  c?.getContext('2d').clearRect(0, 0, c.width, c.height);
}

/** Beim Zeichnen den letzten Punkt entfernen */
export function undoDrawPoint() {
  ride.drawPoints.pop();
  ride.drawMarkers.pop()?.remove();
}
