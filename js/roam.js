// Freie Fahrt: an einem Punkt starten und an jeder Kreuzung links / geradeaus / rechts wählen.
// Straßennetz kommt live aus OpenStreetMap (Overpass API).
import { haversine, bearing, resample, fetchElevations, buildProfile } from './route.js?v=1.2.2';

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const HIGHWAYS = 'primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|road|cycleway|trunk|trunk_link';
const RADIUS = 900; // klein halten: öffentliche Server sind oft ausgelastet

// ---------------------------------------------------------------------------
// Graph (rein, testbar)
// ---------------------------------------------------------------------------
export function createGraph() {
  return { nodes: new Map(), adj: new Map(), centers: [] };
}

/** Fügt Overpass-Elemente (ways mit nodes + geometry) in den Graphen ein. */
export function addToGraph(g, elements) {
  for (const w of elements) {
    if (w.type !== 'way' || !w.nodes || !w.geometry) continue;
    const name = w.tags?.name || w.tags?.ref || '';
    for (let i = 0; i < w.nodes.length; i++) {
      const id = w.nodes[i];
      const p = w.geometry[i];
      if (!p) continue;
      g.nodes.set(id, [p.lon, p.lat]);
      if (!g.adj.has(id)) g.adj.set(id, new Map());
      if (i > 0) {
        const prev = w.nodes[i - 1];
        g.adj.get(id).set(prev, name);
        g.adj.get(prev)?.set(id, name);
      }
    }
  }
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
    .filter((o) => Math.abs(o.rel) < 160);
  const opt = {};
  const closest = (list, target) => [...list].sort((x, y) => Math.abs(x.rel - target) - Math.abs(y.rel - target))[0]?.id;
  opt.straight = closest(outs.filter((o) => Math.abs(o.rel) <= 40), 0);
  opt.left = closest(outs.filter((o) => o.rel < -25 && o.id !== opt.straight), -90);
  opt.right = closest(outs.filter((o) => o.rel > 25 && o.id !== opt.straight), 90);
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
  ids: [], // OSM-Knoten-ID je Punkt (null = künstlicher Punkt)
  names: [], // Straßenname der Kante, die zu diesem Punkt führt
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

let lastGood = null;
async function overpass(lng, lat) {
  const q = `[out:json][timeout:20];way(around:${RADIUS},${lat.toFixed(5)},${lng.toFixed(5)})` +
    `[highway~"^(${HIGHWAYS})$"][access!~"^(no|private)$"];out body geom qt;`;
  let lastErr;
  // zuletzt funktionierender Server zuerst
  const order = [...OVERPASS].sort((a, b) => (b === lastGood) - (a === lastGood));
  for (const url of order) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), signal: ctl.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (!j.elements) throw new Error('leere Antwort');
      lastGood = url;
      return j.elements;
    } catch (e) { lastErr = e; roam.onLog('Overpass', url.split('/')[2], e.name === 'AbortError' ? 'Zeitüberschreitung' : e.message); }
    finally { clearTimeout(timer); }
  }
  throw new Error('Straßendaten nicht erreichbar (' + (lastErr?.message || '?') + ')');
}

async function ensureArea(p) {
  if (roam.g.centers.some((c) => haversine(c, p) < RADIUS - 350)) return;
  roam.onLog('Lade Straßennetz um', p[1].toFixed(4), p[0].toFixed(4));
  const els = await overpass(p[0], p[1]);
  addToGraph(roam.g, els);
  roam.g.centers.push(p);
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
  else next = (roam.choice && o[roam.choice]) || o.auto;
  roam.choice = null;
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
export const startRoam = serialize(async (p) => {
  roam.g = createGraph();
  await ensureArea(p);
  const s = snap(p);
  if (!s || haversine(s.pt, p) > 400) throw new Error('Keine Straße in der Nähe – tippe näher an eine Straße.');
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
  if (!roam.active || prefetching || roam.busy) return;
  if (roam.g.centers.some((c) => haversine(c, p) < RADIUS - 500)) return;
  prefetching = true;
  overpass(p[0], p[1]).then((els) => { addToGraph(roam.g, els); roam.g.centers.push(p); })
    .catch((e) => roam.onLog('Vorladen:', e.message))
    .finally(() => { prefetching = false; });
}
