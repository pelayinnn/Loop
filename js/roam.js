// Freie Fahrt: an einem Punkt starten und an jeder Kreuzung links / geradeaus / rechts wählen.
// Straßennetz kommt live aus OpenStreetMap (Overpass API).
import { haversine, bearing, resample, fetchElevations, buildProfile } from './route.js?v=1.10.0';
import { decodeLayer } from './mvt.js?v=1.10.0';

// Straßen aus denselben Vektorkacheln wie die Karte (OpenFreeMap, Zoom 14) – schneller CDN, kein Überlastungsproblem.
const TILEJSON = 'https://tiles.openfreemap.org/planet';
const Z = 14;
const ROAD_CLASSES = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'busway', 'track', 'path']);
const CLASS_LABEL = { trunk: 'Fernstraße', primary: 'Hauptstraße', secondary: 'Landstraße', tertiary: 'Nebenstraße', minor: 'Straße', service: 'Zufahrt', track: 'Wirtschaftsweg', path: 'Radweg' };

// ---------------------------------------------------------------------------
// Graph (rein, testbar)
// ---------------------------------------------------------------------------
export function createGraph() {
  return { nodes: new Map(), adj: new Map(), hash: new Map(), nextId: 1, tiles: new Set() };
}

const CELL = 1e-5; // ~1 m
/** Knoten für Koordinate holen oder anlegen; Punkte < ~1,5 m Abstand werden zusammengelegt */
export function nodeAt(g, p) {
  const cx = Math.round(p[0] / CELL); const cy = Math.round(p[1] / CELL);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const id = g.hash.get(`${cx + dx}:${cy + dy}`);
      if (id !== undefined) {
        const q = g.nodes.get(id);
        if (Math.abs(q[0] - p[0]) < 2 * CELL && Math.abs(q[1] - p[1]) < 1.5 * CELL) return id;
      }
    }
  }
  const id = g.nextId++;
  g.nodes.set(id, p);
  g.adj.set(id, new Map());
  g.hash.set(`${cx}:${cy}`, id);
  return id;
}

export function addLine(g, coords, name = '') {
  let prev = null;
  for (const c of coords) {
    const id = nodeAt(g, c);
    if (prev !== null && prev !== id) {
      g.adj.get(prev).set(id, name);
      g.adj.get(id).set(prev, name);
    }
    prev = id;
  }
}

/** Linie (Kachelpixel) exakt am Kachelrand abschneiden, damit Nachbarkacheln dieselben Randpunkte erzeugen */
export function clipLine(line, ext) {
  const out = []; let cur = null;
  for (let i = 1; i < line.length; i++) {
    let [x0, y0] = line[i - 1]; let [x1, y1] = line[i];
    let t0 = 0; let t1 = 1;
    const dx = x1 - x0; const dy = y1 - y0;
    const p = [-dx, dx, -dy, dy]; const q = [x0, ext - x0, y0, ext - y0];
    let ok = true;
    for (let k = 0; k < 4; k++) {
      if (p[k] === 0) { if (q[k] < 0) { ok = false; break; } continue; }
      const r = q[k] / p[k];
      if (p[k] < 0) { if (r > t1) { ok = false; break; } if (r > t0) t0 = r; } else { if (r < t0) { ok = false; break; } if (r < t1) t1 = r; }
    }
    if (!ok) { cur = null; continue; }
    const a = [x0 + dx * t0, y0 + dy * t0]; const b = [x0 + dx * t1, y0 + dy * t1];
    if (!cur || t0 > 0) { cur = [a]; out.push(cur); }
    cur.push(b);
    if (t1 < 1) cur = null;
  }
  return out.filter((l) => l.length > 1);
}

function tileXY(lng, lat) {
  const n = 2 ** Z;
  const x = ((lng + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return [x, y];
}
function pxToLngLat(tx, ty, px, py, ext) {
  const n = 2 ** Z;
  const lng = ((tx + px / ext) / n) * 360 - 180;
  const yy = Math.PI * (1 - (2 * (ty + py / ext)) / n);
  const lat = (Math.atan(Math.sinh(yy)) * 180) / Math.PI;
  return [lng, lat];
}

const norm180 = (a) => ((a + 540) % 360) - 180;

/** Richtung, in die eine Kante von `from` nach `to` zeigt – über ~25 m gemessen, damit Kurven direkt hinter der Kreuzung nicht täuschen. */
function edgeBearing(g, from, to) {
  const a = g.nodes.get(from);
  let prev = from; let cur = to; let d = 0;
  for (let i = 0; i < 20; i++) {
    d += haversine(g.nodes.get(prev), g.nodes.get(cur));
    if (d >= 25) break;
    const next = [...g.adj.get(cur).keys()].filter((n) => n !== prev);
    if (next.length !== 1) break;
    prev = cur; cur = next[0];
  }
  return bearing(a, g.nodes.get(cur));
}

/**
 * Optionen an einer Kreuzung `node`, kommend von `prev`.
 * Rückgabe: { left, straight, right, auto } – jeweils Nachbar-Knoten-ID oder undefined.
 */
export function junctionOptions(g, prev, node) {
  const inB = bearing(g.nodes.get(prev), g.nodes.get(node));
  const outs = [...g.adj.get(node).keys()].filter((n) => n !== prev)
    .map((n) => ({ id: n, rel: norm180(edgeBearing(g, node, n) - inB) }))
    .filter((o) => Math.abs(o.rel) < 172);
  const opt = {};
  const sorted = (list, target) => [...list].sort((x, y) => Math.abs(x.rel - target) - Math.abs(y.rel - target)).map((o) => o.id);
  const closest = (list, target) => sorted(list, target)[0];
  opt.straight = closest(outs.filter((o) => Math.abs(o.rel) <= 40), 0);
  // Mehrere Abzweige auf einer Seite: alle wählbar (nochmal drücken = nächster)
  opt.lefts = sorted(outs.filter((o) => o.rel < -25 && o.id !== opt.straight), -90);
  opt.rights = sorted(outs.filter((o) => o.rel > 25 && o.id !== opt.straight), 90);
  opt.left = opt.lefts[0];
  opt.right = opt.rights[0];
  opt.auto = opt.straight ?? closest(outs, 0);
  opt.count = outs.length;
  return opt;
}

// ---------------------------------------------------------------------------
// Zustand der Freien Fahrt
// ---------------------------------------------------------------------------
export const roam = {
  active: false,
  g: createGraph(),
  coords: [], // Rohlinie der gefahrenen + geplanten Strecke
  ids: [], // Knoten-ID je Punkt (null = künstlicher Punkt)
  names: [], // Straßenart der Kante, die zu diesem Punkt führt
  rawDist: [],
  prev: null,
  cur: null,
  startU: null,
  options: null, // an der nächsten Kreuzung
  choice: null, // 'left' | 'straight' | 'right'
  busy: false,
  onChange: () => {},
  onLog: () => {},
};

let tileUrl = null;
async function getTileUrl() {
  if (tileUrl) return tileUrl;
  const r = await fetch(TILEJSON);
  if (!r.ok) throw new Error('Kartendienst nicht erreichbar (' + r.status + ')');
  tileUrl = (await r.json()).tiles[0];
  return tileUrl;
}

const loading = new Map();
async function loadTile(g, tx, ty) {
  const key = `${tx}/${ty}`;
  if (g.tiles.has(key)) return;
  if (!loading.has(key)) {
    loading.set(key, (async () => {
      const url = (await getTileUrl()).replace('{z}', Z).replace('{x}', tx).replace('{y}', ty);
      const r = await fetch(url);
      if (!r.ok) throw new Error('Kachel ' + key + ': HTTP ' + r.status);
      return new Uint8Array(await r.arrayBuffer());
    })().finally(() => loading.delete(key)));
  }
  const buf = await loading.get(key);
  if (g.tiles.has(key)) return;
  const { extent, features } = decodeLayer(buf, 'transportation');
  for (const f of features) {
    if (f.type !== 2) continue;
    const cls = f.props.class;
    if (!ROAD_CLASSES.has(cls)) continue;
    if (cls === 'service' && f.props.service) continue; // Parkplätze, Einfahrten
    if (cls === 'path' && f.props.subclass !== 'cycleway') continue; // nur Radwege, keine Fußwege
    for (const line of f.lines) {
      for (const part of clipLine(line, extent)) {
        addLine(g, part.map(([x, y]) => pxToLngLat(tx, ty, x, y, extent)), CLASS_LABEL[cls] || '');
      }
    }
  }
  g.tiles.add(key);
}

/** Sorgt dafür, dass die Kachel um p und ihre 8 Nachbarn geladen sind */
async function ensureArea(p, g = roam.g) {
  const [fx, fy] = tileXY(p[0], p[1]);
  const tx = Math.floor(fx); const ty = Math.floor(fy);
  const jobs = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    if (!g.tiles.has(`${tx + dx}/${ty + dy}`)) jobs.push(loadTile(g, tx + dx, ty + dy));
  }
  if (jobs.length) {
    roam.onLog('Lade Straßen-Kacheln:', jobs.length);
    await Promise.all(jobs);
  }
}

/** Nächster Punkt auf einer Straße */
function snap(p) {
  const g = roam.g;
  const kx = Math.cos((p[1] * Math.PI) / 180);
  let best = null;
  for (const [a, nbrs] of g.adj) {
    const A = g.nodes.get(a);
    for (const b of nbrs.keys()) {
      if (b < a) continue;
      const B = g.nodes.get(b);
      const ax = (A[0] - p[0]) * kx; const ay = A[1] - p[1];
      const bx = (B[0] - p[0]) * kx; const by = B[1] - p[1];
      const dx = bx - ax; const dy = by - ay;
      const len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
      const qx = ax + dx * t; const qy = ay + dy * t;
      const d2 = qx * qx + qy * qy;
      if (!best || d2 < best.d2) best = { d2, a, b, pt: [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t] };
    }
  }
  return best;
}

function pushPoint(c, id, name) {
  const last = roam.coords[roam.coords.length - 1];
  roam.rawDist.push(last ? roam.rawDist[roam.rawDist.length - 1] + haversine(last, c) : 0);
  roam.coords.push(c); roam.ids.push(id); roam.names.push(name);
}

/** Fährt von `cur` aus weiter, bis eine Kreuzung oder Sackgasse kommt. */
async function extendToJunction() {
  const g = roam.g;
  for (let steps = 0; steps < 3000; steps++) {
    await ensureArea(g.nodes.get(roam.cur));
    const outs = [...g.adj.get(roam.cur).keys()].filter((n) => n !== roam.prev);
    if (outs.length === 1) {
      const next = outs[0];
      pushPoint(g.nodes.get(next), next, g.adj.get(roam.cur).get(next));
      roam.prev = roam.cur; roam.cur = next;
      continue;
    }
    break;
  }
  const outs = [...g.adj.get(roam.cur).keys()].filter((n) => n !== roam.prev);
  roam.options = outs.length === 0 ? { deadEnd: true, count: 0 } : junctionOptions(g, roam.prev, roam.cur);
}

/** An der Kreuzung abbiegen (gewählte oder automatische Richtung) und bis zur nächsten weiterfahren. */
async function takeJunction() {
  const g = roam.g;
  const o = roam.options;
  let next;
  if (o.deadEnd) next = roam.prev; // wenden
  else next = (roam.choice && (o[roam.choice + 's']?.[roam.choiceIdx || 0] ?? o[roam.choice])) || o.auto;
  roam.choice = null; roam.choiceIdx = 0;
  pushPoint(g.nodes.get(next), next, g.adj.get(roam.cur).get(next));
  roam.prev = roam.cur; roam.cur = next;
  await extendToJunction();
}

async function rebuildProfile() {
  const pts = resample(roam.coords, 10);
  const ele = await fetchElevations(pts);
  return buildProfile(pts, ele);
}

function serialize(fn) {
  return async (...args) => {
    if (roam.busy) return;
    roam.busy = true;
    try { return await fn(...args); } finally { roam.busy = false; }
  };
}

/** Startet eine Freie Fahrt am Punkt p ([lon,lat]). Gibt das Profil zurück. */
export const startRoam = serialize(async (p, maxSnap = 400) => {
  roam.g = createGraph();
  await ensureArea(p);
  const s = snap(p);
  if (!s || haversine(s.pt, p) > maxSnap) throw new Error('Keine Straße in der Nähe – tippe näher an eine Straße.');
  Object.assign(roam, { coords: [], ids: [], names: [], rawDist: [], choice: null, active: true });
  pushPoint(s.pt, null, roam.g.adj.get(s.a).get(s.b));
  roam.startU = s.a;
  roam.prev = s.a; roam.cur = s.b;
  pushPoint(roam.g.nodes.get(s.b), s.b, roam.g.adj.get(s.a).get(s.b));
  await extendToJunction();
  return rebuildProfile();
});

/** Wird regelmäßig aufgerufen; verlängert die Strecke kurz vor der Kreuzung. Gibt neues Profil oder null zurück. */
export const roamExtendIfNeeded = serialize(async (dist, total) => {
  if (!roam.active || total - dist > 25) return null;
  await takeJunction();
  return rebuildProfile();
});

/** Umdrehen an der aktuellen Position */
export const uTurn = serialize(async (dist, posLngLat) => {
  if (!roam.active) return null;
  let k = 0;
  while (k + 1 < roam.rawDist.length && roam.rawDist[k + 1] <= dist) k++;
  let behind = null; let ahead = null;
  for (let i = k; i >= 0; i--) if (roam.ids[i] != null) { behind = roam.ids[i]; break; }
  for (let i = k + 1; i < roam.ids.length; i++) if (roam.ids[i] != null) { ahead = roam.ids[i]; break; }
  if (behind == null) { behind = roam.startU; ahead = roam.ids[1]; }
  if (ahead == null) ahead = roam.prev;
  const name = roam.names[k + 1] || roam.names[k];
  for (const key of ['coords', 'ids', 'names', 'rawDist']) roam[key] = roam[key].slice(0, k + 1);
  pushPoint(posLngLat, null, name);
  pushPoint(roam.g.nodes.get(behind), behind, name);
  roam.prev = ahead; roam.cur = behind; roam.choice = null;
  await extendToJunction();
  return rebuildProfile();
});

export function stopRoam() { roam.active = false; roam.options = null; }

/** Straßenname an Position */
export function roadNameAt(dist) {
  let k = 0;
  while (k + 1 < roam.rawDist.length && roam.rawDist[k + 1] <= dist) k++;
  return roam.names[k + 1] || roam.names[k] || '';
}

/** Im Hintergrund Straßen nachladen, bevor sie gebraucht werden */
let prefetching = false;
export function roamPrefetch(p) {
  if (!roam.active || prefetching) return;
  prefetching = true;
  ensureArea(p).catch((e) => roam.onLog('Vorladen:', e.message)).finally(() => { prefetching = false; });
}
