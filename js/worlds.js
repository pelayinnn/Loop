// Virtuelle Welten: zwei erfundene Inseln mitten im Atlantik, komplett aus Formeln.
// Gelände (Höhe), Straßennetz, feste Runden, Karte (Textur, Bäume, Häuser) – ohne Kachel-Server.
// Die Höhe kommt aus derselben Formel für Karte (3D-Gelände) und Steigung, daher passt beides zusammen.

const M = 111320; // Meter pro Grad
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
/** Rampe 0..1, in der Mitte linear, an den Enden weich (k = Anteil der weichen Enden) */
function softRamp(t, k = 0.15) {
  t = clamp(t, 0, 1);
  const a = k / 2;
  const s = 1 / (1 - a); // Steigung in der Mitte
  if (t < a) return (s / (2 * a)) * t * t;
  if (t > 1 - a) return 1 - (s / (2 * a)) * (1 - t) * (1 - t);
  return s * (t - a) + (s * a) / 2;
}

// Wertrauschen (für Wald, Farbe, Bäume) – deterministisch
function hash(ix, iy, seed) {
  let h = (ix * 374761393 + iy * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function noise(x, y, seed = 1) {
  const ix = Math.floor(x); const iy = Math.floor(y);
  const fx = x - ix; const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx); const v = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy, seed); const b = hash(ix + 1, iy, seed);
  const c = hash(ix, iy + 1, seed); const d = hash(ix + 1, iy + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const fbm = (x, y, seed) => 0.65 * noise(x, y, seed) + 0.35 * noise(x * 2.3, y * 2.3, seed + 7);
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

// ---------------------------------------------------------------------------
// Geometrie-Helfer (lokale Meter)
// ---------------------------------------------------------------------------
/** Catmull-Rom durch die Punkte, ~step m Abstand */
function spline(ctrl, step = 10) {
  const out = [ctrl[0]];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)]; const p1 = ctrl[i]; const p2 = ctrl[i + 1]; const p3 = ctrl[Math.min(ctrl.length - 1, i + 2)];
    const n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n; const t2 = t * t; const t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
}
function straight(a, b, step = 10) {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
  return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
}
/** Kurve y = f(x) von x0 nach x1 */
function along(f, x0, x1, step = 10) {
  const n = Math.max(1, Math.ceil(Math.abs(x1 - x0) / step));
  return Array.from({ length: n + 1 }, (_, i) => { const x = x0 + ((x1 - x0) * i) / n; return [x, f(x)]; });
}
/**
 * Serpentinen von (cx, y0) nach (cx, y1) auf einem Hang, der in y-Richtung mit `slope` steigt.
 * Schenkel zwischen cx±half, Kehren mit Radius r. `grade` = Ziel-Steigung der Schenkel.
 */
function serpentine(cx, y0, y1, { half = 450, slope, grade, r = 22 }) {
  const L = 2 * half;
  const want = (grade * L) / Math.sqrt(Math.max(1e-4, slope * slope - grade * grade));
  const dir = Math.sign(y1 - y0);
  const span = Math.abs(y1 - y0);
  const legs = Math.max(1, Math.round(span / (want + 2 * r)));
  const dy = span / legs - 2 * r; // Anstieg je voller Schenkel (ohne Kehre)
  const pts = [[cx, y0]];
  let y = y0; let side = 1;
  // erster halber Schenkel zur Seite
  const push = (arr) => { for (const p of arr.slice(1)) pts.push(p); };
  push(straight([cx, y], [cx + side * half, y + (dir * dy) / 2]));
  y += (dir * dy) / 2;
  for (let i = 0; i < legs; i++) {
    // Kehre: Halbkreis nach außen
    const c = [cx + side * half, y + dir * r];
    const arc = [];
    for (let k = 0; k <= 12; k++) {
      const a = -Math.PI / 2 + (Math.PI * k) / 12; // von unten über außen nach oben
      arc.push([c[0] + side * r * Math.cos(a), c[1] + dir * r * Math.sin(a)]);
    }
    push([pts[pts.length - 1], ...arc]);
    y += dir * 2 * r;
    side = -side;
    const last = i === legs - 1;
    const ny = y + (dir * dy) / (last ? 2 : 1);
    push(straight([-side * half + cx, y], [last ? cx : cx + side * half, ny]));
    y = ny;
  }
  pts[pts.length - 1] = [cx, y1];
  return pts;
}

// ---------------------------------------------------------------------------
// Welt 1: Küste
// ---------------------------------------------------------------------------
function coastWorld() {
  const coastY = (x) => -200 + 120 * Math.sin(x / 900) - 900 * Math.exp(-(((x - 6000) / 520) ** 2));
  const lighthouse = [6000, coastY(6000) + 38];
  const height = (x, y) => {
    const d = y - coastY(x);
    let h;
    if (d < 0) h = Math.max(-25, d * 0.12);
    else {
      h = 1 + Math.min(d, 250) * 0.012;
      if (d > 250) h = Math.max(h, h + (d - 250) * 0.005 + 14 * Math.sin(x / 420 + 0.7) * Math.sin(y / 520) * smooth(250, 700, d));
      h += 270 * softRamp((y - 2800) / 3000) * (0.75 + 0.25 * Math.exp(-(((x - 3500) / 2200) ** 2)));
      h += 50 * Math.exp(-(((x - 6000) ** 2) + ((y + 900) ** 2)) / 550 ** 2);
    }
    // Inselrand im Westen, Osten und Norden
    const edge = Math.min(x + 2700, 10400 - x, 7600 - y) + 300 * (fbm(x / 900, y / 900, 3) - 0.5);
    const m = smooth(0, 1300, edge);
    return m * h + (1 - m) * -25;
  };
  const cr = (x) => coastY(x) + 100;
  const P = {
    A: [-800, cr(-800)], B: [3500, cr(3500)], C: [5200, cr(5200)], D: [6800, cr(6800)], E: [8800, cr(8800)],
    F: [-800, 1800 + 150 * Math.sin(-800 / 1100)], G: [3500, 1800 + 150 * Math.sin(3500 / 1100)], H: [8800, 1800 + 150 * Math.sin(8800 / 1100)],
    S: [3550, 5700],
  };
  const land = (x) => 1800 + 150 * Math.sin(x / 1100);
  const roads = [
    { id: 'k1', a: 'A', b: 'B', name: 'Küstenstraße', cls: 'secondary', pts: along(cr, P.A[0], P.B[0]) },
    { id: 'k2', a: 'B', b: 'C', name: 'Küstenstraße', cls: 'secondary', pts: along(cr, P.B[0], P.C[0]) },
    { id: 'k3', a: 'C', b: 'D', name: 'Küstenstraße', cls: 'secondary', pts: along(cr, P.C[0], P.D[0]) },
    { id: 'k4', a: 'C', b: 'D', name: 'Abkürzung', cls: 'minor', pts: spline([P.C, [5700, -330], [6300, -260], P.D]) },
    { id: 'k5', a: 'D', b: 'E', name: 'Küstenstraße', cls: 'secondary', pts: along(cr, P.D[0], P.E[0]) },
    { id: 'l1', a: 'F', b: 'G', name: 'Landstraße', cls: 'secondary', pts: along(land, P.F[0], P.G[0]) },
    { id: 'l2', a: 'G', b: 'H', name: 'Landstraße', cls: 'secondary', pts: along(land, P.G[0], P.H[0]) },
    { id: 'w', a: 'A', b: 'F', name: 'Westweg', cls: 'minor', pts: spline([P.A, [-600, 600], [-950, 1200], P.F]) },
    { id: 'dorf', a: 'B', b: 'G', name: 'Dorfstraße', cls: 'minor', pts: spline([P.B, [3420, 700], [3580, 1300], P.G]) },
    { id: 'o', a: 'E', b: 'H', name: 'Ostweg', cls: 'minor', pts: spline([P.E, [8600, 600], [8950, 1250], P.H]) },
    { id: 'berg', a: 'G', b: 'S', name: 'Monte-Straße', cls: 'tertiary', pts: spline([P.G, [3450, 2450], [3950, 2950], [3050, 3500], [3950, 4050], [3050, 4600], [3950, 5150], P.S]) },
    { id: 'ab', a: 'S', b: 'H', name: 'Ostabfahrt', cls: 'tertiary', pts: spline([P.S, [4300, 6050], [5400, 5900], [6100, 5300], [7300, 5000], [7000, 4300], [8200, 3900], [7900, 3200], [8700, 2700], P.H]) },
  ];
  return {
    id: 'coast', name: 'Küste', origin: [-26, 4],
    bbox: [-4200, -2600, 11800, 8400],
    height, nodes: P, roads,
    lake: () => false,
    sandBelow: 2.0,
    start: 'B',
    routes: [
      { id: 'dorf', name: 'Dorfrunde', start: 'A', roads: ['k1', 'dorf', 'l1', 'w'] },
      { id: 'kueste', name: 'Küstenrunde', start: 'B', roads: ['k2', 'k4', 'k5', 'o', 'l2', 'dorf'] },
      { id: 'leucht', name: 'Leuchtturmrunde', start: 'B', roads: ['k2', 'k3', 'k5', 'o', 'l2', 'dorf'] },
      { id: 'monte', name: 'Monte-Runde', start: 'B', roads: ['dorf', 'berg', 'ab', 'o', 'k5', 'k3', 'k2'] },
      { id: 'gross', name: 'Große Inselrunde', start: 'A', roads: ['k1', 'k2', 'k3', 'k5', 'o', 'ab', 'berg', 'l1', 'w'] },
    ],
    villages: [{ name: 'Puerto', c: [3500, cr(3500) + 160], r: 260, n: 34 }, { name: 'Aldea', c: [3700, land(3700) + 140], r: 200, n: 18 }, { name: 'Villa Este', c: [8650, 1650], r: 180, n: 14 }],
    labels: [{ text: 'Monte 300 m', at: P.S }, { text: 'Leuchtturm', at: lighthouse }],
    lighthouse,
    forest: (x, y, h) => h > 25 && fbm(x / 700, y / 700, 11) > 0.55,
  };
}

// ---------------------------------------------------------------------------
// Welt 2: Berge
// ---------------------------------------------------------------------------
function alpsWorld() {
  const Yc = 4200;
  const lakeR = (x, y) => Math.hypot(x / 2200, (y + 200) / 700);
  const Hc = (x) => 1150 + 1000 * smooth(900, 3400, Math.abs(x));
  const NV_H = 700;
  const gorge = (y) => 480 + (NV_H - 480) * clamp((y - 1000) / 5300, 0, 1);
  const height = (x, y) => {
    let h;
    if (y <= Yc) h = 482 + (Hc(x) - 482) * softRamp((y - 1000) / (Yc - 1000));
    else h = Hc(x) + (NV_H - Hc(x)) * softRamp((y - Yc) / 1800);
    // See im Tal
    const r = lakeR(x, y);
    if (r < 1.12) h = Math.min(h, 470 + 12 * smooth(1.0, 1.12, r));
    // Berge im Süden
    if (y < -1300) h += 900 * softRamp((-1300 - y) / 1500);
    // Klamm im Westen
    h = Math.min(h, gorge(y) + 0.5 * Math.max(0, Math.abs(x + 6000 - 60 * Math.sin(y / 400)) - 150));
    // etwas Unruhe abseits der Straßen
    h += 10 * (fbm(x / 1200, y / 1200, 5) - 0.5) * smooth(1.25, 1.6, r) * smooth(150, 500, Math.abs(x));
    const edge = Math.min(x + 8700, 6200 - x, y + 3800, 8300 - y) + 400 * (fbm(x / 1100, y / 1100, 9) - 0.5);
    const m = smooth(0, 1500, edge);
    return m * h + (1 - m) * -25;
  };
  const ell = (a) => [2350 * Math.cos(a), -200 + 850 * Math.sin(a)];
  const arc = (a0, a1) => { const n = Math.ceil((Math.abs(a1 - a0) * 1600) / 10); return Array.from({ length: n + 1 }, (_, i) => ell(a0 + ((a1 - a0) * i) / n)); };
  const kx = (y) => -6000 + 60 * Math.sin(y / 400); // Klamm schlängelt sich
  const P = { N0: ell(Math.PI / 2), W0: ell(Math.PI), P: [0, Yc], NV: [0, 6300], GW: [kx(6300), 6300], T: [kx(800), 800] };
  const southSlope = ((Hc(0) - 482) / (Yc - 1000)) / (1 - 0.075);
  const northSlope = ((Hc(0) - NV_H) / 1800) / (1 - 0.075);
  const passS = [...straight(P.N0, [0, 1000]), ...serpentine(0, 1000, Yc, { slope: southSlope, grade: 0.07, r: 30 }).slice(1)];
  const passN = [...serpentine(0, Yc, 6050, { slope: northSlope, grade: 0.075, half: 420, r: 30 }), ...straight([0, 6050], P.NV).slice(1)];
  const roads = [
    { id: 'sN', a: 'W0', b: 'N0', name: 'Seeuferstraße', cls: 'secondary', pts: arc(Math.PI, Math.PI / 2) },
    { id: 'sR', a: 'N0', b: 'W0', name: 'Seeuferstraße', cls: 'secondary', pts: arc(Math.PI / 2, -Math.PI) },
    { id: 'pS', a: 'N0', b: 'P', name: 'Hochjoch-Pass', cls: 'tertiary', pts: passS },
    { id: 'pN', a: 'P', b: 'NV', name: 'Hochjoch-Pass', cls: 'tertiary', pts: passN },
    { id: 'nt', a: 'GW', b: 'NV', name: 'Nordtalstraße', cls: 'secondary', pts: along((x) => 6300 + 100 * Math.sin((2 * Math.PI * (x - P.GW[0])) / -P.GW[0]), P.GW[0], 0) },
    { id: 'kl', a: 'GW', b: 'T', name: 'Klammstraße', cls: 'tertiary', pts: along(kx, 6300, 800).map(([y, x]) => [x, y]) },
    { id: 'tal', a: 'T', b: 'W0', name: 'Talstraße', cls: 'secondary', pts: spline([P.T, [-5250, 380], [-4000, 120], [-3000, -130], P.W0]) },
  ];
  // Endpunkte exakt auf die Knoten setzen
  for (const r of roads) { r.pts[0] = P[r.a]; r.pts[r.pts.length - 1] = P[r.b]; }
  return {
    id: 'alps', name: 'Berge', origin: [-22, 4],
    bbox: [-9500, -4600, 7000, 9100],
    height, nodes: P, roads,
    lake: (x, y) => lakeR(x, y) < 1,
    sandBelow: -999,
    start: 'N0',
    routes: [
      { id: 'see', name: 'Seerunde', start: 'N0', roads: ['sR', 'sN'] },
      { id: 'passhin', name: 'Hochjoch hin und zurück', start: 'N0', roads: ['pS', 'pS'] },
      { id: 'passS', name: 'Passrunde über die Südseite', start: 'N0', roads: ['pS', 'pN', 'nt', 'kl', 'tal', 'sN'] },
      { id: 'passN', name: 'Passrunde über die steile Nordseite', start: 'N0', roads: ['sN', 'tal', 'kl', 'nt', 'pN', 'pS'] },
    ],
    villages: [{ name: 'Seedorf', c: [-700, 1000], r: 260, n: 30 }, { name: 'Nordtal', c: [400, 6650], r: 220, n: 20 }, { name: 'Klammbach', c: [-5700, 650], r: 170, n: 12 }],
    labels: [{ text: 'Hochjoch 1150 m', at: P.P }, { text: 'Bergsee', at: [0, -200] }],
    forest: (x, y, h) => h > 520 && h < 1500 && fbm(x / 650, y / 650, 21) > 0.48,
  };
}

// ---------------------------------------------------------------------------
// Aufbereitung: Koordinaten, Routen, Höhen
// ---------------------------------------------------------------------------
const DEFS = { coast: coastWorld, alps: alpsWorld };
export const WORLD_LIST = [{ id: 'coast', name: 'Küste' }, { id: 'alps', name: 'Berge' }];
const built = new Map();

function build(def) {
  const kx = Math.cos((def.origin[1] * Math.PI) / 180);
  const toLL = ([x, y]) => [def.origin[0] + x / (M * kx), def.origin[1] + y / M];
  const toXY = ([lon, lat]) => [(lon - def.origin[0]) * M * kx, (lat - def.origin[1]) * M];
  const w = { ...def, toLL, toXY };
  w.ele = (ll) => { const [x, y] = toXY(ll); return def.height(x, y); };
  const [x0, y0, x1, y1] = def.bbox;
  const a = toLL([x0, y0]); const b = toLL([x1, y1]);
  w.bboxLL = [a[0], a[1], b[0], b[1]];
  const ROAD_LABEL = { secondary: 'Landstraße', tertiary: 'Nebenstraße', minor: 'Straße' };
  for (const r of w.roads) {
    r.pts = r.pts.filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 0.5);
    r.ll = r.pts.map(toLL);
    r.info = { label: ROAD_LABEL[r.cls] || 'Straße', cls: r.cls, name: r.name, ring: false, ramp: false };
  }
  // Routen: Straßen aneinanderhängen (Richtung ergibt sich aus dem jeweiligen Knoten)
  for (const rt of w.routes) {
    let at = rt.start; const pts = [];
    for (const id of rt.roads) {
      const r = w.roads.find((x) => x.id === id);
      let seg = r.pts;
      if (r.a === at) at = r.b; else if (r.b === at) { seg = [...seg].reverse(); at = r.a; } else throw new Error(`Route ${rt.id}: ${id} passt nicht an ${at}`);
      pts.push(...(pts.length ? seg.slice(1) : seg));
    }
    rt.ll = pts.map(toLL);
    let dist = 0; let gain = 0; let prevH = def.height(...pts[0]); let lastH = prevH;
    for (let i = 1; i < pts.length; i++) {
      dist += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      const h = def.height(...pts[i]);
      if (i % 5 === 0 || i === pts.length - 1) { if (h > lastH) gain += h - lastH; lastH = h; }
      prevH = h;
    }
    rt.distKm = dist / 1000; rt.gainM = gain;
  }
  w.startLL = toLL(w.nodes[w.start]);
  return w;
}

export function getWorld(id) {
  if (!DEFS[id]) return null;
  if (!built.has(id)) built.set(id, build(DEFS[id]()));
  return built.get(id);
}
const inBox = (b, [lon, lat], pad = 0) => lon >= b[0] - pad && lon <= b[2] + pad && lat >= b[1] - pad && lat <= b[3] + pad;
// Grobe Rahmen, damit nicht jede Abfrage die Welten aufbauen muss
const ROUGH = { coast: [-26.06, 3.95, -25.87, 4.09], alps: [-22.1, 3.94, -21.92, 4.09] };
/** Welt, in der der Punkt liegt (oder null) */
export function worldAt(ll) {
  for (const id of Object.keys(DEFS)) if (inBox(ROUGH[id], ll)) { const w = getWorld(id); if (inBox(w.bboxLL, ll)) return w; }
  return null;
}
/** Höhe in einer Welt oder null */
export function worldEleAt(ll) { const w = worldAt(ll); return w ? w.ele(ll) : null; }

// ---------------------------------------------------------------------------
// Höhen-Kacheln: echte AWS-Kacheln, im Bereich der Welten mit der Welt-Formel überschrieben
// ---------------------------------------------------------------------------
export const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
export const DEM_TILES = 'loopdem://{z}/{x}/{y}';
const REGION = [-27, 3, -21, 5]; // Ozeanbereich um beide Inseln
function tileBounds(z, x, y) {
  const n = 2 ** z;
  const lon = (i) => (i / n) * 360 - 180;
  const lat = (j) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * j) / n))) * 180) / Math.PI;
  return [lon(x), lat(y + 1), lon(x + 1), lat(y)];
}
const overlaps = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
let protocolDone = false;
export function registerDemProtocol(maplibregl) {
  if (protocolDone) return;
  protocolDone = true;
  maplibregl.addProtocol('loopdem', async (params, abort) => {
    const [z, x, y] = params.url.replace('loopdem://', '').split('/').map(Number);
    const tb = tileBounds(z, x, y);
    if (!overlaps(tb, REGION)) {
      const r = await fetch(DEM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal: abort.signal });
      if (!r.ok) throw new Error('DEM ' + r.status);
      return { data: await r.arrayBuffer() };
    }
    // Ozean: flach auf -25 m, Inseln aus der Formel
    const S = 256;
    const c = document.createElement('canvas'); c.width = S; c.height = S;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(S, S);
    const n = 2 ** z;
    const worlds = WORLD_LIST.map((wl) => getWorld(wl.id)).filter((w) => overlaps(tb, w.bboxLL));
    for (let j = 0; j < S; j++) {
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (j + 0.5) / S)) / n))) * 180) / Math.PI;
      for (let i = 0; i < S; i++) {
        const lon = ((x + (i + 0.5) / S) / n) * 360 - 180;
        let h = -25;
        for (const w of worlds) if (inBox(w.bboxLL, [lon, lat])) { h = w.ele([lon, lat]); break; }
        const v = h + 32768; const k = (j * S + i) * 4;
        img.data[k] = Math.floor(v / 256); img.data[k + 1] = Math.floor(v) % 256; img.data[k + 2] = Math.floor((v % 1) * 256); img.data[k + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    return { data: await blob.arrayBuffer() };
  });
}

// ---------------------------------------------------------------------------
// Karte: Textur, Straßen, Bäume, Häuser, Leuchtturm, Namen
// ---------------------------------------------------------------------------
function textureCanvas(w) {
  const [x0, y0, x1, y1] = w.bbox;
  const W = 1600; const H = Math.round((W * (y1 - y0)) / (x1 - x0));
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(W, H);
  for (let j = 0; j < H; j++) {
    const y = y1 - ((j + 0.5) / H) * (y1 - y0);
    for (let i = 0; i < W; i++) {
      const x = x0 + ((i + 0.5) / W) * (x1 - x0);
      const h = w.height(x, y);
      const k = (j * W + i) * 4;
      let r; let g; let b; let a = 255;
      const n = fbm(x / 180, y / 180, 2) - 0.5;
      if (w.lake(x, y)) { r = 86; g = 150; b = 196; } else if (h < 0) { a = 0; r = g = b = 0; } else if (h < w.sandBelow) { r = 226; g = 212; b = 168; } else {
        // Wiese → Wald → Fels → Schnee
        r = 124 + 30 * n; g = 168 + 26 * n; b = 86 + 16 * n;
        if (w.forest(x, y, h)) { r = 58 + 14 * n; g = 104 + 18 * n; b = 58 + 10 * n; }
        const rock = smooth(1300, 1500, h + 120 * n);
        r += (138 - r) * rock; g += (134 - g) * rock; b += (126 - b) * rock;
        const snow = smooth(1700, 1850, h + 150 * n);
        r += (242 - r) * snow; g += (244 - g) * snow; b += (248 - b) * snow;
      }
      img.data[k] = r; img.data[k + 1] = g; img.data[k + 2] = b; img.data[k + 3] = a;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function square(w, [x, y], s, rot) {
  const c = Math.cos(rot); const si = Math.sin(rot);
  const pts = [[-s, -s], [s, -s], [s, s], [-s, s], [-s, -s]].map(([dx, dy]) => w.toLL([x + dx * c - dy * si, y + dx * si + dy * c]));
  return [pts];
}
function circle(w, [x, y], r, n = 14) {
  const pts = []; for (let i = 0; i <= n; i++) { const a = (2 * Math.PI * i) / n; pts.push(w.toLL([x + r * Math.cos(a), y + r * Math.sin(a)])); }
  return [pts];
}
/** Raster der Straßenpunkte für schnelle Abstandsprüfung */
function roadIndex(w) {
  const cell = 25; const grid = new Map();
  for (const r of w.roads) for (const p of r.pts) {
    const k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(p);
  }
  return (x, y, d) => {
    const cx = Math.floor(x / cell); const cy = Math.floor(y / cell); const rr = Math.ceil(d / cell);
    for (let i = -rr; i <= rr; i++) for (let j = -rr; j <= rr; j++) for (const p of grid.get(`${cx + i},${cy + j}`) || []) if (Math.hypot(p[0] - x, p[1] - y) < d) return true;
    return false;
  };
}

function features(w) {
  const near = roadIndex(w);
  const rnd = rng(w.id === 'coast' ? 7 : 13);
  const trees = []; const houses = []; const towers = [];
  const [x0, y0, x1, y1] = w.bbox;
  for (let x = x0; x < x1; x += 28) for (let y = y0; y < y1; y += 28) {
    const px = x + rnd() * 24; const py = y + rnd() * 24;
    const h = w.height(px, py);
    if (h <= 0 || w.lake(px, py) || !w.forest(px, py, h) || rnd() < 0.35) continue;
    if (near(px, py, 14)) continue;
    trees.push({ type: 'Feature', properties: { h: 7 + rnd() * 7, c: rnd() < 0.5 ? '#2f6b34' : '#3d7a3a' }, geometry: { type: 'Polygon', coordinates: square(w, [px, py], 2.2 + rnd() * 1.2, rnd() * 3) } });
    if (trees.length > 5000) break;
  }
  const colors = ['#f3efe6', '#ece3d3', '#f6e8d8', '#e9e4dc'];
  const roofs = ['#b5543b', '#a84a34', '#8c5a45'];
  for (const v of w.villages) {
    let tries = 0; let n = 0;
    while (n < v.n && tries++ < v.n * 30) {
      const a = rnd() * Math.PI * 2; const d = Math.sqrt(rnd()) * v.r;
      const p = [v.c[0] + d * Math.cos(a), v.c[1] + d * Math.sin(a)];
      if (w.height(...p) <= 1 || w.lake(...p) || near(p[0], p[1], 13)) continue;
      const s = 4 + rnd() * 3; const rot = rnd() * Math.PI; const hh = 5 + rnd() * 5;
      houses.push({ type: 'Feature', properties: { h: hh, b: 0, c: colors[n % colors.length] }, geometry: { type: 'Polygon', coordinates: square(w, p, s, rot) } });
      houses.push({ type: 'Feature', properties: { h: hh + 1.6, b: hh, c: roofs[n % roofs.length] }, geometry: { type: 'Polygon', coordinates: square(w, p, s * 0.8, rot) } });
      n++;
    }
  }
  if (w.lighthouse) {
    towers.push({ type: 'Feature', properties: { h: 22, b: 0, c: '#f4f4f4' }, geometry: { type: 'Polygon', coordinates: circle(w, w.lighthouse, 3.2) } });
    towers.push({ type: 'Feature', properties: { h: 26, b: 22, c: '#c8352a' }, geometry: { type: 'Polygon', coordinates: circle(w, w.lighthouse, 2.6) } });
  }
  const roads = w.roads.map((r) => ({ type: 'Feature', properties: { name: r.name, cls: r.cls }, geometry: { type: 'LineString', coordinates: r.ll } }));
  const labels = w.labels.map((l) => ({ type: 'Feature', properties: { t: l.text }, geometry: { type: 'Point', coordinates: w.toLL(l.at) } }))
    .concat(w.villages.map((v) => ({ type: 'Feature', properties: { t: v.name }, geometry: { type: 'Point', coordinates: w.toLL(v.c) } })));
  return { trees, houses: houses.concat(towers), roads, labels };
}

const FC = (f) => ({ type: 'FeatureCollection', features: f });
/** Welt-Ebenen in eine Karte einfügen (einmalig je Karte) */
export function addWorldLayers(map, w, { before } = {}) {
  if (!w || map.getSource(`w-${w.id}-tex`)) return;
  const [x0, y0, x1, y1] = w.bbox;
  const tex = textureCanvas(w);
  const f = features(w);
  const corners = [[x0, y1], [x1, y1], [x1, y0], [x0, y0]].map(w.toLL);
  const id = (s) => `w-${w.id}-${s}`;
  const hasLayer = (l) => l && map.getLayer(l);
  const below = hasLayer(before) ? before : undefined;
  map.addSource(id('tex'), { type: 'image', url: tex.toDataURL('image/png'), coordinates: corners });
  map.addLayer({ id: id('tex'), type: 'raster', source: id('tex'), paint: { 'raster-fade-duration': 0 } }, hasLayer('hillshade') ? 'hillshade' : below);
  map.addSource(id('roads'), { type: 'geojson', data: FC(f.roads) });
  const wid = (m) => ['interpolate', ['exponential', 2], ['zoom'], 12, Math.max(1, m * 0.25), 14, Math.max(2, m * 0.5), 20, m * 6.7, 22, m * 26.8]; // m = Breite in Metern
  map.addLayer({ id: id('road-case'), type: 'line', source: id('roads'), layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#e9e6df', 'line-width': wid(7.5) } }, below);
  map.addLayer({ id: id('road'), type: 'line', source: id('roads'), layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#5d6168', 'line-width': wid(6) } }, below);
  map.addLayer({ id: id('road-mid'), type: 'line', source: id('roads'), minzoom: 15, paint: { 'line-color': '#f2f2f2', 'line-width': wid(0.15), 'line-dasharray': [6, 6] } }, below);
  map.addSource(id('trees'), { type: 'geojson', data: FC(f.trees) });
  map.addLayer({ id: id('trees'), type: 'fill-extrusion', source: id('trees'), minzoom: 13, paint: { 'fill-extrusion-color': ['get', 'c'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-opacity': 0.95 } }, below);
  map.addSource(id('houses'), { type: 'geojson', data: FC(f.houses) });
  map.addLayer({ id: id('houses'), type: 'fill-extrusion', source: id('houses'), minzoom: 13, paint: { 'fill-extrusion-color': ['get', 'c'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-base': ['get', 'b'] } }, below);
  map.addSource(id('labels'), { type: 'geojson', data: FC(f.labels) });
  try {
    map.addLayer({ id: id('road-names'), type: 'symbol', source: id('roads'), minzoom: 14, layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-size': 13, 'text-font': ['Noto Sans Regular'] }, paint: { 'text-color': '#333', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
    map.addLayer({ id: id('labels'), type: 'symbol', source: id('labels'), layout: { 'text-field': ['get', 't'], 'text-size': 15, 'text-font': ['Noto Sans Bold'], 'text-offset': [0, -1.2] }, paint: { 'text-color': '#222', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  } catch { /* ohne Schrift */ }
}
/** Ebenen für alle Welten, die ein Linienzug berührt */
export function addWorldLayersFor(map, coords, opts) {
  const seen = new Set();
  for (let i = 0; i < coords.length; i += Math.max(1, Math.floor(coords.length / 20))) {
    const w = worldAt(coords[i]);
    if (w && !seen.has(w.id)) { seen.add(w.id); addWorldLayers(map, w, opts); }
  }
}
