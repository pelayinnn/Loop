import {
  UUID, RIDE_ON, ftms, zwiftHub, parseIndoorBikeData, describeFtmsResponse,
  decodeZwiftNotification, DEFAULT_BINDINGS, BTN_LABEL, GEAR_RATIOS, DEFAULT_GEAR,
  equivalentGrade, stepSpeed,
} from './protocol.js?v=1.5.0';
import {
  ride, rideGrade, rideAdvance, initMap, loadPreset, restoreRoute, loadGpxFile, restartRoute,
  startDrawing, finishDrawing, cancelDrawing, setRouteStatus, drawProfile, PRESETS,
  setRoamProfile, pickStartOnMap, clearRoute, undoDrawPoint,
} from './ride.js?v=1.5.0';
import { roam, startRoam, roamExtendIfNeeded, uTurn, stopRoam, roadNameAt, roamPrefetch } from './roam.js?v=1.5.0';
import { positionAt } from './route.js?v=1.5.0';
import { buildTcx, saveFile } from './export.js?v=1.5.0';
import { randomPlace } from './places.js?v=1.5.0';
import { BTN } from './protocol.js?v=1.5.0';

const VERSION = '1.5.0';
const $ = (id) => document.getElementById(id);
const DEMO = new URLSearchParams(location.search).has('demo');

// ---------------------------------------------------------------------------
// Einstellungen
// ---------------------------------------------------------------------------
const DEFAULTS = { riderKg: 75, bikeKg: 9, engine: 'auto', ring: 34, cog: 14, ergStep: 10, gradeStep: 0.5 };
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('settings') || '{}') };
const saveSettings = () => localStorage.setItem('settings', JSON.stringify(settings));

// ---------------------------------------------------------------------------
// Zustand
// ---------------------------------------------------------------------------
const state = {
  mode: localStorage.getItem('mode') || 'sim', // 'route' | 'sim' | 'erg'
  gear: Number(localStorage.getItem('gear')) || DEFAULT_GEAR,
  grade: 0,
  ergTarget: Number(localStorage.getItem('ergTarget')) || 150,
  power: 0, cadence: 0, trainerSpeed: 0, hr: 0, hrFromStrap: false,
  vMs: 0, distM: 0, elapsed: 0, energyJ: 0, powerSamples: 0,
  lastData: 0,
  history: [], // Leistung pro Sekunde
};

/** Steigung, die gerade gilt: aus der Strecke oder manuell */
function effectiveGrade() {
  if (state.mode === 'route') return ride.profile ? rideGrade() : 0;
  if (state.mode === 'sim') return state.grade;
  return 0;
}

// ---------------------------------------------------------------------------
// Protokoll
// ---------------------------------------------------------------------------
const logLines = [];
function log(...args) {
  const t = new Date().toLocaleTimeString('de-DE');
  const line = `${t} ${args.join(' ')}`;
  console.log(line);
  logLines.push(line);
  if (logLines.length > 200) logLines.shift();
  if (!$('log').classList.contains('hidden')) $('log').textContent = logLines.join('\n');
}
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
const toBytes = (dv) => new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);

function banner(text) {
  const el = $('banner');
  if (!text) { el.classList.add('hidden'); return; }
  el.innerHTML = text;
  el.classList.remove('hidden');
}

// ---------------------------------------------------------------------------
// GATT-Warteschlange: Web Bluetooth erlaubt nur eine Operation gleichzeitig
// ---------------------------------------------------------------------------
class Queue {
  constructor() { this.p = Promise.resolve(); }
  run(fn) {
    const next = this.p.then(fn, fn);
    this.p = next.catch(() => {});
    return next;
  }
}

async function write(queue, ch, bytes, label) {
  const data = new Uint8Array(bytes);
  return queue.run(async () => {
    try {
      if (ch.properties.writeWithoutResponse && ch.writeValueWithoutResponse) await ch.writeValueWithoutResponse(data);
      else if (ch.writeValueWithResponse) await ch.writeValueWithResponse(data);
      else await ch.writeValue(data);
      log('→', label || '', hex(data));
    } catch (e) {
      log('Schreibfehler', label || '', e.message);
      throw e;
    }
  });
}

async function getService(server, uuids) {
  for (const u of uuids) {
    try { return await server.getPrimaryService(u); } catch { /* nächster */ }
  }
  return null;
}

function setDevStatus(btnId, status, label) {
  const b = $(btnId);
  b.classList.remove('connecting', 'connected', 'error');
  if (status) b.classList.add(status);
  if (label) b.querySelector('.lbl').textContent = label;
}

// ---------------------------------------------------------------------------
// Trainer
// ---------------------------------------------------------------------------
const trainer = {
  device: null, queue: new Queue(), cp: null, zwiftRx: null, native: false,
  hasControl: false, wantConnected: false,
};

async function connectTrainer() {
  if (DEMO) return startDemo();
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [UUID.FTMS] }, { namePrefix: 'KICKR' }, { namePrefix: 'Zwift Hub' }],
      optionalServices: [UUID.FTMS, UUID.CPS, UUID.ZWIFT_SHORT, UUID.ZWIFT_LEGACY, UUID.DEVICE_INFO, UUID.HRS],
    });
    trainer.device = device;
    trainer.wantConnected = true;
    device.addEventListener('gattserverdisconnected', onTrainerDisconnected);
    await setupTrainer();
  } catch (e) {
    if (e.name !== 'NotFoundError') { log('Trainer:', e.message); setDevStatus('btnTrainer', 'error', 'Trainer: Fehler'); }
  }
}

async function setupTrainer() {
  const device = trainer.device;
  setDevStatus('btnTrainer', 'connecting', 'Verbinde…');
  trainer.queue = new Queue();
  const server = await device.gatt.connect();
  log('Trainer verbunden:', device.name);

  const svc = await server.getPrimaryService(UUID.FTMS);
  const data = await svc.getCharacteristic(UUID.INDOOR_BIKE_DATA);
  data.addEventListener('characteristicvaluechanged', onBikeDataEvent);
  await trainer.queue.run(() => data.startNotifications());

  trainer.cp = await svc.getCharacteristic(UUID.FTMS_CONTROL_POINT);
  trainer.cp.addEventListener('characteristicvaluechanged', onControlPointEvent);
  await trainer.queue.run(() => trainer.cp.startNotifications());
  await write(trainer.queue, trainer.cp, ftms.requestControl(), 'FTMS Kontrolle');
  await write(trainer.queue, trainer.cp, ftms.start(), 'FTMS Start');

  // Natives virtuelles Schalten (Zwift-Protokoll) – KICKR CORE (Zwift One / CORE 2), Zwift Hub
  trainer.native = false;
  trainer.zwiftRx = null;
  const zsvc = await getService(server, [UUID.ZWIFT_SHORT, UUID.ZWIFT_LEGACY]);
  if (zsvc) {
    try {
      trainer.zwiftRx = await zsvc.getCharacteristic(UUID.ZWIFT_SYNC_RX);
      for (const u of [UUID.ZWIFT_ASYNC, UUID.ZWIFT_SYNC_TX]) {
        try {
          const ch = await zsvc.getCharacteristic(u);
          ch.addEventListener('characteristicvaluechanged', onTrainerZwiftEvent);
          await trainer.queue.run(() => ch.startNotifications());
        } catch (e) { log('Zwift-Char', u.slice(0, 8), e.message); }
      }
      await write(trainer.queue, trainer.zwiftRx, zwiftHub.rideOn(), 'RideOn (Trainer)');
      trainer.native = true;
      log('Trainer unterstützt natives virtuelles Schalten');
    } catch (e) {
      log('Zwift-Dienst am Trainer nicht nutzbar:', e.message);
    }
  } else {
    log('Kein Zwift-Dienst am Trainer – Schalten wird über Steigung simuliert');
  }

  setDevStatus('btnTrainer', 'connected', device.name || 'Trainer');
  banner(null);
  requestWakeLock();
  nativeInitDone = false;
  applyResistance(true);
}

function onTrainerDisconnected() {
  setDevStatus('btnTrainer', 'error', 'Trainer getrennt');
  log('Trainer getrennt');
  trainer.hasControl = false;
  state.power = 0; state.cadence = 0;
  if (trainer.wantConnected) reconnect(trainer.device, setupTrainer, 'btnTrainer');
}

async function reconnect(device, setup, btnId) {
  for (let i = 1; i <= 10; i++) {
    await sleep(Math.min(1000 * i, 8000));
    if (device.gatt.connected) return;
    try {
      setDevStatus(btnId, 'connecting', `Neuverbindung ${i}…`);
      await setup();
      return;
    } catch (e) { log('Neuverbindung fehlgeschlagen:', e.message); }
  }
  setDevStatus(btnId, 'error', 'Getrennt – tippen');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Handler einmalig definieren: addEventListener ignoriert doppelte Registrierung
// derselben Funktion, so gibt es nach einer Neuverbindung keine doppelten Events.
const onBikeDataEvent = (ev) => onBikeData(ev.target.value);
const onTrainerZwiftEvent = (ev) => onTrainerZwiftData(toBytes(ev.target.value));
function onControlPointEvent(ev) {
  const r = describeFtmsResponse(toBytes(ev.target.value));
  if (r) log('FTMS Antwort op', '0x' + r.op.toString(16), r.text);
  if (r && r.op === 0x00) trainer.hasControl = r.ok;
}

function onBikeData(dv) {
  const d = parseIndoorBikeData(dv);
  if (d.power !== undefined) state.power = Math.max(0, d.power);
  if (d.cadence !== undefined) state.cadence = d.cadence;
  if (d.speedKmh !== undefined) state.trainerSpeed = d.speedKmh;
  if (d.heartRate && !state.hrFromStrap) state.hr = d.heartRate;
  state.lastData = Date.now();
}

function onTrainerZwiftData(bytes) {
  // Manche Trainer (KICKR CORE 2) leiten gekoppelte Click-Tasten weiter
  const r = decodeZwiftNotification(bytes, trainerKeyState);
  if (r.pressed) handleKeys('trainer', r.pressed, r.kind);
}
const trainerKeyState = { v1Plus: false, v1Minus: false };

// ---------------------------------------------------------------------------
// Widerstand anwenden
// ---------------------------------------------------------------------------
let nativeInitDone = false;
let lastFtmsGrade = null;
let resistTimer = null;

function useNative() {
  if (settings.engine === 'ftms') return false;
  return trainer.native;
}

/** Throttled, damit schnelles Schalten den Trainer nicht überflutet */
function applyResistance(immediate = false, gradeOnly = false) {
  clearTimeout(resistTimer);
  resistTimer = setTimeout(() => doApplyResistance(gradeOnly && !pendingFull), immediate ? 0 : 120);
  if (!gradeOnly) pendingFull = true;
}
let pendingFull = false;
let sentGrade = null;

async function doApplyResistance(gradeOnly = false) {
  pendingFull = false;
  if (DEMO) return;
  if (!trainer.cp || !trainer.device?.gatt.connected) return;
  try {
    if (state.mode === 'erg') {
      await write(trainer.queue, trainer.cp, ftms.targetPower(state.ergTarget), `ERG ${state.ergTarget} W`);
      return;
    }
    if (useNative()) {
      const ratio = GEAR_RATIOS[state.gear - 1];
      const grade = Math.max(-10, Math.min(20, effectiveGrade()));
      sentGrade = grade;
      // Zwift sendet zuerst eine Steigung – vorher greifen Gangbefehle nicht
      await write(trainer.queue, trainer.zwiftRx, zwiftHub.incline(grade), `Steigung ${grade}%`);
      if (gradeOnly && nativeInitDone) return;
      await write(trainer.queue, trainer.zwiftRx, zwiftHub.gear(ratio, settings.bikeKg, settings.riderKg), `Gang ${state.gear}`);
      await write(trainer.queue, trainer.zwiftRx, zwiftHub.applyGear(), 'Gang übernehmen');
      nativeInitDone = true;
    } else {
      const g = currentFtmsGrade();
      lastFtmsGrade = g;
      sentGrade = effectiveGrade();
      // cw=0: Luftwiderstand steckt bereits in der berechneten Steigung
      await write(trainer.queue, trainer.cp, ftms.simulation(g, 0.004, 0), `SIM ${g.toFixed(2)}%`);
    }
  } catch (e) {
    log('Widerstand setzen fehlgeschlagen:', e.message);
  }
}

function currentFtmsGrade() {
  return equivalentGrade({
    virtualRatio: GEAR_RATIOS[state.gear - 1],
    physicalRatio: settings.ring / settings.cog,
    roadGradePct: effectiveGrade(),
    cadence: state.cadence,
    massKg: settings.riderKg + settings.bikeKg,
  });
}

// Im simulierten Modus hängt die Ersatz-Steigung von der Trittfrequenz ab
setInterval(() => {
  if (state.mode === 'erg' || useNative() || !trainer.cp) return;
  const g = currentFtmsGrade();
  if (lastFtmsGrade === null || Math.abs(g - lastFtmsGrade) >= 0.2) applyResistance();
}, 2000);

// ---------------------------------------------------------------------------
// Zwift Click / Play / Ride
// ---------------------------------------------------------------------------
const controllers = new Map(); // device.id -> { device, queue, keyState, prev }

async function connectClick() {
  if (DEMO) { log('Demo: Schalter über Tastatur ↑/↓'); return; }
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: 'Zwift' }, { services: [UUID.ZWIFT_SHORT] }],
      optionalServices: [UUID.ZWIFT_SHORT, UUID.ZWIFT_LEGACY, UUID.BATTERY, UUID.DEVICE_INFO],
    });
    const c = { device, queue: new Queue(), keyState: { v1Plus: false, v1Minus: false }, want: true };
    c.onAsync = (ev) => onClickData(c, toBytes(ev.target.value));
    c.onTx = (ev) => log('Schalter-Antwort', hex(toBytes(ev.target.value)).slice(0, 60));
    controllers.set(device.id, c);
    device.addEventListener('gattserverdisconnected', () => {
      log('Schalter getrennt:', device.name);
      updateClickStatus();
      if (c.want) reconnect(device, () => setupClick(c), 'btnClick');
    });
    await setupClick(c);
  } catch (e) {
    if (e.name !== 'NotFoundError') { log('Schalter:', e.message); setDevStatus('btnClick', 'error', 'Schalter: Fehler'); }
  }
}

async function setupClick(c) {
  setDevStatus('btnClick', 'connecting', 'Verbinde…');
  c.queue = new Queue();
  const server = await c.device.gatt.connect();
  let svc = null; let modern = false;
  try { svc = await server.getPrimaryService(UUID.ZWIFT_SHORT); modern = true; } catch { /* alt */ }
  if (!svc) svc = await server.getPrimaryService(UUID.ZWIFT_LEGACY);

  const asyncCh = await svc.getCharacteristic(UUID.ZWIFT_ASYNC);
  const rx = await svc.getCharacteristic(UUID.ZWIFT_SYNC_RX);
  asyncCh.addEventListener('characteristicvaluechanged', c.onAsync);
  await c.queue.run(() => asyncCh.startNotifications());
  try {
    const tx = await svc.getCharacteristic(UUID.ZWIFT_SYNC_TX);
    tx.addEventListener('characteristicvaluechanged', c.onTx);
    await c.queue.run(() => tx.startNotifications());
  } catch (e) { log('SyncTX:', e.message); }

  // Handshake "RideOn" – ohne ihn sendet der Click keine Tasten
  const hello = modern ? [...RIDE_ON, 0x02, 0x03] : RIDE_ON;
  await write(c.queue, rx, hello, 'RideOn (Schalter)');
  c.lastSeen = Date.now();
  log('Schalter verbunden:', c.device.name, modern ? '(FC82)' : '(alt)');
  updateClickStatus();

  try {
    const bsvc = await server.getPrimaryService(UUID.BATTERY);
    const b = await bsvc.getCharacteristic(UUID.BATTERY_LEVEL);
    const v = await c.queue.run(() => b.readValue());
    c.battery = v.getUint8(0);
    updateClickStatus();
  } catch { /* egal */ }
}

function updateClickStatus() {
  const list = [...controllers.values()].filter((c) => c.device.gatt.connected);
  if (!list.length) { setDevStatus('btnClick', controllers.size ? 'error' : null, controllers.size ? 'Schalter getrennt' : 'Schalter verbinden'); return; }
  const txt = list.map((c) => `${c.device.name || 'Click'}${c.battery != null ? ` ${c.battery}%` : ''}`).join(' + ');
  setDevStatus('btnClick', 'connected', txt);
}

function onClickData(c, bytes) {
  c.lastSeen = Date.now();
  const r = decodeZwiftNotification(bytes, c.keyState);
  if (r.kind === 'battery') { c.battery = r.level; updateClickStatus(); return; }
  if (r.pressed) handleKeys(c, r.pressed, r.kind);
  else if (r.kind === 'other') log('Schalter-Daten', hex(bytes).slice(0, 60));
}

const ROAM_BINDINGS = {
  [String(BTN.Z)]: 'turnLeft', [String(BTN.Y)]: 'turnStraight', [String(BTN.A)]: 'turnRight',
  [String(BTN.LEFT)]: 'turnLeft', [String(BTN.UP)]: 'turnStraight', [String(BTN.RIGHT)]: 'turnRight', [String(BTN.DOWN)]: 'uTurn',
};
const prevByKind = new Map();
function handleKeys(src, pressed, kind) {
  // Flankenerkennung: nur neu gedrückte Tasten lösen Aktionen aus
  const key = (src.device ? src.device.id : src) + kind;
  const prev = prevByKind.get(key) || new Set();
  for (const k of pressed) {
    if (prev.has(k)) continue;
    const label = k === 'plus' ? '+' : k === 'minus' ? '−' : (BTN_LABEL[Number(k)] || k);
    $('lastKey').textContent = `Letzte Taste: ${label}`;
    const action = (roam.active && state.mode === 'route' && ROAM_BINDINGS[k]) || DEFAULT_BINDINGS[k];
    log('Taste', label, '→', action || '(keine)');
    if (action) doAction(action);
  }
  prevByKind.set(key, new Set(pressed));
}

// ---------------------------------------------------------------------------
// Aktionen
// ---------------------------------------------------------------------------
function doAction(action) {
  switch (action) {
    case 'shiftUp': return state.mode === 'erg' ? changeErg(settings.ergStep) : shift(+1);
    case 'shiftDown': return state.mode === 'erg' ? changeErg(-settings.ergStep) : shift(-1);
    case 'plus': return state.mode === 'erg' ? changeErg(settings.ergStep) : state.mode === 'sim' ? changeGrade(settings.gradeStep) : undefined;
    case 'minus': return state.mode === 'erg' ? changeErg(-settings.ergStep) : state.mode === 'sim' ? changeGrade(-settings.gradeStep) : undefined;
    case 'turnLeft': return chooseTurn('left');
    case 'turnRight': return chooseTurn('right');
    case 'turnStraight': return chooseTurn('straight');
    case 'uTurn': return chooseTurn('back');
    case 'toggleMode': return setMode(state.mode === 'erg' ? (lastRideMode || 'sim') : 'erg');
  }
}

function shift(d) {
  const g = Math.max(1, Math.min(GEAR_RATIOS.length, state.gear + d));
  if (g === state.gear) return;
  state.gear = g;
  localStorage.setItem('gear', g);
  renderControls(true);
  applyResistance();
}

function changeGrade(d) { setGrade(state.grade + d); }
function setGrade(g) {
  state.grade = Math.round(Math.max(-10, Math.min(20, g)) * 10) / 10;
  renderControls();
  applyResistance();
}

function changeErg(d) { setErg(state.ergTarget + d); }
function setErg(w) {
  state.ergTarget = Math.max(0, Math.min(1500, Math.round(w)));
  localStorage.setItem('ergTarget', state.ergTarget);
  renderControls();
  applyResistance();
}

let lastRideMode = null;
function setMode(m) {
  if (m !== 'erg') lastRideMode = m;
  state.mode = m;
  localStorage.setItem('mode', m);
  sentGrade = null;
  renderControls();
  applyResistance(true);
  if (m === 'route') enterRouteMode();
}

let routeInitTried = false;
async function enterRouteMode() {
  try {
    await initMap();
    if (!ride.profile && !routeInitTried) {
      routeInitTried = true;
      if (!(await restoreRoute())) setRouteStatus('Wähle oben eine Strecke aus.');
    }
    drawProfile();
  } catch (e) {
    log('Karte:', e.message);
    const webgl = /webgl/i.test(e.message);
    setRouteStatus(webgl ? '3D-Karte geht hier nicht (kein WebGL). Strecke und Steigung funktionieren trotzdem.' : 'Karte konnte nicht geladen werden.');
    if (!ride.profile && !routeInitTried) { routeInitTried = true; restoreRoute().catch(() => {}); }
  }
}

function renderRouteInfo() {
  $('rGrade').textContent = fmt1(effectiveGrade());
  const p = ride.profile;
  if (!p) { $('rInfo').textContent = 'Keine Strecke'; return; }
  renderRoamHud();
  if (ride.roam) {
    const road = roadNameAt(ride.dist);
    $('rInfo').textContent = `Erkunden · ${fmt1(ride.dist / 1000)} km${road ? ' · ' + road : ''}`;
    return;
  }
  const left = Math.max(0, p.total - ride.dist);
  $('rInfo').textContent = ride.finished
    ? `${ride.name} · Ziel erreicht!`
    : `${ride.name} · ${fmt1(ride.dist / 1000)} / ${fmt1(p.total / 1000)} km · noch ${fmt1(left / 1000)} km · ${Math.round(p.gain)} hm`;
}

// ---------------------------------------------------------------------------
// Herzfrequenz (optional, Brustgurt)
// ---------------------------------------------------------------------------
async function connectHr() {
  try {
    const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [UUID.HRS] }] });
    const setup = async () => {
      setDevStatus('btnHr', 'connecting', 'Verbinde…');
      const server = await device.gatt.connect();
      const ch = await (await server.getPrimaryService(UUID.HRS)).getCharacteristic(UUID.HR_MEASUREMENT);
      ch.addEventListener('characteristicvaluechanged', (ev) => {
        const dv = ev.target.value;
        const flags = dv.getUint8(0);
        state.hr = flags & 1 ? dv.getUint16(1, true) : dv.getUint8(1);
        state.hrFromStrap = true;
      });
      await ch.startNotifications();
      setDevStatus('btnHr', 'connected', device.name || 'Puls');
    };
    device.addEventListener('gattserverdisconnected', () => {
      state.hrFromStrap = false;
      setDevStatus('btnHr', 'error', 'Puls getrennt');
      reconnect(device, setup, 'btnHr');
    });
    await setup();
  } catch (e) {
    if (e.name !== 'NotFoundError') { log('Puls:', e.message); setDevStatus('btnHr', 'error', 'Puls: Fehler'); }
  }
}

// ---------------------------------------------------------------------------
// Simulation von Geschwindigkeit / Strecke (1 Takt = 250 ms)
// ---------------------------------------------------------------------------
let lastTick = performance.now();
let secAcc = 0;
setInterval(() => {
  const now = performance.now();
  const dt = Math.min(1, (now - lastTick) / 1000);
  lastTick = now;
  // Veraltete Daten (>3 s) als 0 behandeln
  if (!DEMO && Date.now() - state.lastData > 3000) { state.power = 0; state.cadence = 0; }
  const mass = settings.riderKg + settings.bikeKg;
  const grade = effectiveGrade();
  state.vMs = stepSpeed(state.vMs, state.power, grade, mass, dt);
  if (state.vMs < 0.3 && state.power === 0) state.vMs = 0;
  const moving = state.power > 0 || state.vMs > 0.5;
  if (moving) {
    state.elapsed += dt;
    state.distM += state.vMs * dt;
    state.energyJ += state.power * dt;
    state.powerSamples += dt;
  }
  if (state.mode === 'route') {
    ride.cadence = state.cadence;
    rideAdvance(dt, state.vMs);
    // Steigung der Strecke an den Trainer geben, sobald sie sich merklich ändert
    const g = effectiveGrade();
    if (sentGrade === null || Math.abs(g - sentGrade) >= 0.3) {
      sentGrade = g;
      applyResistance(false, true);
    }
    if (roam.active && ride.profile && Math.random() < 0.1) roamPrefetch(positionAt(ride.profile, ride.dist).lngLat);
    if (roam.active && ride.profile && ride.profile.total - ride.dist <= 25 && !roam.busy) {
      roamExtendIfNeeded(ride.dist, ride.profile.total)
        .then((p) => { if (p) { setRoamProfile(p); drawProfile(); } })
        .catch((e) => { log('Freie Fahrt:', e.message); setRouteStatus(e.message); });
    }
    renderRouteInfo();
  }
  recordSample(moving);
  secAcc += dt;
  if (secAcc >= 1) {
    secAcc -= 1;
    state.history.push(state.power);
    if (state.history.length > 600) state.history.shift();
    drawChart();
  }
  renderMetrics();
}, 250);

// ---------------------------------------------------------------------------
// Aufzeichnung (1 Punkt pro Sekunde) für den Export
// ---------------------------------------------------------------------------
const track = JSON.parse(localStorage.getItem('track') || '[]');
// Nach Neuladen weitermachen, wenn die letzte Aufzeichnung jünger als 2 h ist
if (track.length && Date.now() - track[track.length - 1].t > 2 * 3600 * 1000) { track.length = 0; localStorage.removeItem('track'); }
if (track.length) {
  const l = track[track.length - 1];
  state.distM = l.dist;
  state.elapsed = track.length;
  state.energyJ = track.reduce((a, x) => a + x.power, 0);
  state.powerSamples = track.length;
}
let lastSampleT = 0;
let lastSaveT = 0;
function recordSample(moving) {
  const now = Date.now();
  if (!moving || now - lastSampleT < 1000) return;
  lastSampleT = now;
  const s = { t: now, dist: +state.distM.toFixed(1), power: Math.round(state.power), cad: Math.round(state.cadence), hr: state.hr || 0, speed: +state.vMs.toFixed(2) };
  if (state.mode === 'route' && ride.profile) {
    const pos = positionAt(ride.profile, ride.dist);
    s.lon = +pos.lngLat[0].toFixed(7); s.lat = +pos.lngLat[1].toFixed(7); s.ele = +pos.ele.toFixed(1);
  }
  track.push(s);
  if (now - lastSaveT > 30000) {
    lastSaveT = now;
    try { localStorage.setItem('track', JSON.stringify(track)); } catch { /* voll */ }
  }
}

async function exportRide() {
  try {
    if (!track.length) { alertBanner('Noch keine Fahrt aufgezeichnet.'); return; }
    const d = new Date(track[0].t);
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    const name = state.mode === 'route' && ride.name ? ride.name : 'Indoor-Fahrt';
    const how = await saveFile(buildTcx(track, name), `fahrt_${stamp}.tcx`);
    if (how !== 'aborted') {
      alertBanner('Datei gespeichert. Hochladen auf <a href="https://www.strava.com/upload/select" target="_blank" rel="noopener">strava.com/upload</a> und als „Virtuelle Radfahrt“ markieren.');
    }
  } catch (e) { log('Export:', e.message); alertBanner('Export fehlgeschlagen: ' + e.message); }
}
function alertBanner(html) { banner(html); setTimeout(() => banner(null), 15000); }

// ---------------------------------------------------------------------------
// Freie Fahrt: Abbiegen
// ---------------------------------------------------------------------------
async function beginRandomRoam() {
  for (let i = 0; i < 4; i++) {
    const { name, p } = randomPlace();
    if (await beginRoam(p, { label: name, maxSnap: 2000, quiet: i < 3 })) return;
  }
}

async function beginRoam(p, { label = '', maxSnap, quiet = false } = {}) {
  try {
    setRouteStatus(label ? `${label} – lade Straßennetz…` : 'Lade Straßennetz…');
    const prof = await startRoam(p, maxSnap);
    if (!prof) return true; // läuft schon
    setRoamProfile(prof, { start: true });
    setRouteStatus(label ? label : '');
    sentGrade = null;
    renderRouteInfo(); drawProfile(); applyResistance(true);
    log('Erkunden gestartet', label);
    return true;
  } catch (e) {
    log('Freie Fahrt:', label, e.message);
    if (!quiet) setRouteStatus(e.message);
    return false;
  }
}

function chooseTurn(dir) {
  if (!roam.active || state.mode !== 'route') return;
  if (dir === 'back') {
    const pos = positionAt(ride.profile, ride.dist).lngLat;
    uTurn(ride.dist, pos).then((p) => { if (p) { setRoamProfile(p); ride.smoothBearing = null; drawProfile(); } })
      .catch((e) => log('Umdrehen:', e.message));
    return;
  }
  if (roam.options && !roam.options[dir]) return; // gibt es hier nicht
  roam.choice = roam.choice === dir ? null : dir;
  renderRoamHud();
}

function renderRoamHud() {
  const on = state.mode === 'route' && roam.active && ride.roam;
  $('roamHud').classList.toggle('hidden', !on);
  if (!on || !ride.profile) return;
  const o = roam.options || {};
  const auto = o.auto != null ? (o.auto === o.straight ? 'straight' : o.auto === o.left ? 'left' : 'right') : null;
  const sel = roam.choice || auto;
  for (const [id, dir] of [['turnLeft', 'left'], ['turnStraight', 'straight'], ['turnRight', 'right']]) {
    $(id).classList.toggle('avail', o[dir] != null);
    $(id).classList.toggle('sel', sel === dir && o[dir] != null);
  }
  const left = Math.max(0, Math.round(ride.profile.total - ride.dist));
  $('roamNext').textContent = o.deadEnd ? `Sackgasse in ${left} m – es wird gewendet`
    : `Kreuzung in ${left} m${roam.choice ? '' : ' · ohne Wahl: ' + ({ left: 'links', right: 'rechts', straight: 'geradeaus' }[auto] || '')}`;
}

// ---------------------------------------------------------------------------
// Darstellung
// ---------------------------------------------------------------------------
const fmt1 = (n) => n.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt2 = (n) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function renderMetrics() {
  const live = DEMO || (trainer.device?.gatt.connected);
  $('mPower').textContent = live ? Math.round(state.power) : '–';
  $('mCadence').textContent = live ? Math.round(state.cadence) : '–';
  $('mSpeed').textContent = live ? fmt1(state.vMs * 3.6) : '–';
  $('mHr').textContent = state.hr ? state.hr : '–';
  $('mDist').textContent = fmt2(state.distM / 1000);
  $('mKj').textContent = Math.round(state.energyJ / 1000);
  $('mAvg').textContent = state.powerSamples > 0 ? Math.round(state.energyJ / state.powerSamples) : '–';
  const s = Math.floor(state.elapsed);
  $('clock').textContent = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((x) => String(x).padStart(2, '0')).join(':');
}

function renderControls(flash = false) {
  document.body.classList.toggle('route-mode', state.mode === 'route');
  $('panelRoute').classList.toggle('hidden', state.mode !== 'route');
  $('modeRoute').classList.toggle('active', state.mode === 'route');
  $('modeSim').classList.toggle('active', state.mode === 'sim');
  $('modeErg').classList.toggle('active', state.mode === 'erg');
  $('panelSim').classList.toggle('hidden', state.mode === 'erg');
  $('panelErg').classList.toggle('hidden', state.mode !== 'erg');
  $('gearNum').textContent = state.gear;
  const ratio = GEAR_RATIOS[state.gear - 1];
  const how = !trainer.cp && !DEMO ? 'Trainer nicht verbunden' : (useNative() ? 'nativ im Trainer' : 'simuliert über Steigung');
  if (state.mode === 'route') renderRouteInfo();
  $('gearSub').textContent = `Übersetzung ${ratio.toFixed(2).replace('.', ',')} · ${how}`;
  $('gearBar').innerHTML = GEAR_RATIOS.map((r, i) => `<i class="${i < state.gear ? 'on' : ''}" style="height:${6 + (i / 23) * 20}px"></i>`).join('');
  $('gradeVal').textContent = fmt1(state.grade);
  $('gradeSlider').value = state.grade;
  $('ergVal').textContent = state.ergTarget;
  $('ergStepLbl').textContent = settings.ergStep;
  if (flash) {
    const el = $('gearNum').closest('.gear');
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }
}

function drawChart() {
  const c = $('chart');
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth; const h = c.clientHeight;
  if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const data = state.history;
  if (data.length < 2) return;
  const max = Math.max(300, ...data) * 1.1;
  const n = 600;
  ctx.beginPath();
  data.forEach((p, i) => {
    const x = w - (data.length - 1 - i) * (w / n);
    const y = h - (p / max) * (h - 10);
    if (i === 0) ctx.moveTo(x, h);
    ctx.lineTo(x, y);
  });
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255,107,26,0.25)';
  ctx.fill();
  ctx.beginPath();
  data.forEach((p, i) => {
    const x = w - (data.length - 1 - i) * (w / n);
    const y = h - (p / max) * (h - 10);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#ff6b1a';
  ctx.lineWidth = 2;
  ctx.stroke();
  if (state.mode === 'erg') {
    const y = h - (state.ergTarget / max) * (h - 10);
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = '#8a94a6';
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    ctx.setLineDash([]);
  }
}

// ---------------------------------------------------------------------------
// Bildschirm anlassen
// ---------------------------------------------------------------------------
let wakeLock = null;
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch { /* nicht unterstützt */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && trainer.device) requestWakeLock(); });

// ---------------------------------------------------------------------------
// Demo-Modus (?demo) zum Ausprobieren ohne Hardware
// ---------------------------------------------------------------------------
function startDemo() {
  trainer.cp = {};
  setDevStatus('btnTrainer', 'connected', 'Demo-Trainer');
  setInterval(() => {
    state.cadence = 85 + Math.round(Math.random() * 6 - 3);
    if (state.mode === 'erg') state.power = state.ergTarget + Math.round(Math.random() * 10 - 5);
    else {
      // Leistung, die man im aktuellen Gang bei dieser Trittfrequenz bräuchte
      const v = (state.cadence / 60) * GEAR_RATIOS[state.gear - 1] * 2.105;
      const m = settings.riderKg + settings.bikeKg;
      const f = m * 9.81 * (effectiveGrade() / 100 + 0.004) + 0.5 * 1.225 * 0.32 * v * v;
      state.power = Math.max(0, Math.round(f * v));
    }
    state.lastData = Date.now();
  }, 1000);
  renderControls();
}

// ---------------------------------------------------------------------------
// Bedienung
// ---------------------------------------------------------------------------
function initUi() {
  $('version').textContent = VERSION;
  if (!navigator.bluetooth && !DEMO) $('noBt').classList.remove('hidden');

  $('btnTrainer').onclick = () => {
    if (trainer.device && !trainer.device.gatt.connected) { trainer.wantConnected = true; setupTrainer().catch((e) => log(e.message)); } else connectTrainer();
  };
  $('btnClick').onclick = connectClick;
  $('btnHr').onclick = connectHr;
  $('modeSim').onclick = () => setMode('sim');
  $('modeRoute').onclick = () => setMode('route');
  ride.onLog = log;
  ride.onRouteChange = () => { sentGrade = null; renderRouteInfo(); drawProfile(); applyResistance(true); };
  $('presetGroup').innerHTML = PRESETS.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
  const routeErr = (e) => { log('Strecke:', e.message); setRouteStatus('Fehler: ' + e.message); };
  const showDrawButtons = (on) => {
    $('drawDone').classList.toggle('hidden', !on);
    $('drawCancel').classList.toggle('hidden', !on);
    $('drawUndo').classList.toggle('hidden', !on);
    $('routeRestart').classList.toggle('hidden', on);
    $('routeDelete').classList.toggle('hidden', on);
  };
  $('routeSelect').onchange = (e) => {
    const v = e.target.value;
    e.target.value = '';
    if (!v) return;
    if (v === 'gpx') { $('gpxInput').click(); return; }
    if (v === 'draw') { stopRoam(); startDrawing(); showDrawButtons(true); return; }
    if (v === 'roam-tap') {
      if (!ride.map) { setRouteStatus('Ohne Karte nicht möglich – nimm „Ab meinem Standort“.'); return; }
      setRouteStatus('Tippe auf eine Straße, an der du starten willst.');
      pickStartOnMap((p) => beginRoam(p));
      return;
    }
    if (v === 'roam-geo') {
      setRouteStatus('Ermittle Standort…');
      navigator.geolocation.getCurrentPosition(
        (pos) => beginRoam([pos.coords.longitude, pos.coords.latitude]),
        (e) => setRouteStatus('Standort nicht verfügbar: ' + e.message), { timeout: 15000 });
      return;
    }
    if (v === 'roam-gijon') return beginRoam([-5.655350, 43.540904]);
    if (v === 'roam-alpe') return beginRoam([6.0335, 45.0563]);
    if (v === 'roam-random') return beginRandomRoam();
    stopRoam();
    loadPreset(v).catch(routeErr);
  };
  $('gpxInput').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) { stopRoam(); loadGpxFile(f).catch(routeErr); }
  };
  $('drawDone').onclick = () => { showDrawButtons(false); finishDrawing().catch(routeErr); };
  $('drawCancel').onclick = () => { showDrawButtons(false); cancelDrawing(); };
  $('drawUndo').onclick = undoDrawPoint;
  $('routeDelete').onclick = () => {
    if (!ride.profile) { setRouteStatus('Keine Strecke geladen.'); return; }
    if (!confirm(`Strecke „${ride.name}“ löschen?`)) return;
    stopRoam(); clearRoute(); sentGrade = null;
    renderRouteInfo(); renderRoamHud();
    setRouteStatus('Strecke gelöscht. Wähle oben eine neue.');
    applyResistance(true);
  };
  $('turnLeft').onclick = () => chooseTurn('left');
  $('turnStraight').onclick = () => chooseTurn('straight');
  $('turnRight').onclick = () => chooseTurn('right');
  $('turnBack').onclick = () => chooseTurn('back');
  $('btnExport').onclick = exportRide;
  roam.onLog = log;
  $('routeRestart').onclick = () => { restartRoute(); sentGrade = null; renderRouteInfo(); drawProfile(); };
  $('modeErg').onclick = () => setMode('erg');
  $('gearUp').onclick = () => shift(+1);
  $('gearDown').onclick = () => shift(-1);
  $('gradeUp').onclick = () => changeGrade(settings.gradeStep);
  $('gradeDown').onclick = () => changeGrade(-settings.gradeStep);
  $('gradeSlider').oninput = (e) => setGrade(Number(e.target.value));
  $('ergUp').onclick = () => changeErg(settings.ergStep);
  $('ergDown').onclick = () => changeErg(-settings.ergStep);
  document.querySelectorAll('.presets button').forEach((b) => { b.onclick = () => setErg(Number(b.dataset.w)); });
  $('btnLog').onclick = () => {
    const el = $('log');
    el.classList.toggle('hidden');
    el.textContent = logLines.join('\n');
  };
  $('btnLap').onclick = () => {
    Object.assign(state, { distM: 0, elapsed: 0, energyJ: 0, powerSamples: 0, history: [] });
    if (state.mode === 'route' && !ride.roam) { restartRoute(); drawProfile(); }
    track.length = 0; localStorage.removeItem('track');
    drawChart();
  };

  const dlg = $('settings');
  const fields = { sRider: 'riderKg', sBike: 'bikeKg', sEngine: 'engine', sRing: 'ring', sCog: 'cog', sErgStep: 'ergStep', sGradeStep: 'gradeStep' };
  $('btnSettings').onclick = () => {
    for (const [id, k] of Object.entries(fields)) $(id).value = settings[k];
    dlg.showModal();
  };
  dlg.addEventListener('close', () => {
    for (const [id, k] of Object.entries(fields)) {
      const v = $(id).value;
      settings[k] = k === 'engine' ? v : (Number(v) || DEFAULTS[k]);
    }
    saveSettings();
    renderControls();
    applyResistance(true);
  });

  document.addEventListener('keydown', (e) => {
    if (dlg.open) return;
    const k = e.key;
    if (k === 'ArrowUp') { shift(+1); e.preventDefault(); }
    else if (k === 'ArrowDown') { shift(-1); e.preventDefault(); }
    else if (roam.active && state.mode === 'route' && k === 'ArrowLeft') doAction('turnLeft');
    else if (roam.active && state.mode === 'route' && k === 'ArrowRight') doAction('turnRight');
    else if (k === 'g' || k === 'G') doAction('turnStraight');
    else if (k === 'u' || k === 'U') doAction('uTurn');
    else if (k === '+' || k === '=' || k === 'ArrowRight') doAction('plus');
    else if (k === '-' || k === 'ArrowLeft') doAction('minus');
    else if (k === 'e' || k === 'E') doAction('toggleMode');
  });

  renderControls();
  renderMetrics();
  if (state.mode === 'route') enterRouteMode();
  if (DEMO) { log('Demo-Modus aktiv'); startDemo(); }
}

initUi();
