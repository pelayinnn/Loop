import {
  UUID, RIDE_ON, ftms, zwiftHub, parseIndoorBikeData, describeFtmsResponse,
  decodeZwiftNotification, DEFAULT_BINDINGS, BTN_LABEL, GEAR_RATIOS, DEFAULT_GEAR,
  equivalentGrade, stepSpeed,
} from './protocol.js?v=1.13.0';
import {
  ride, rideGrade, rideAdvance, initMap, loadPreset, loadCoords, restoreRoute, loadGpxFile, restartRoute,
  startDrawing, finishDrawing, cancelDrawing, setRouteStatus, drawProfile, PRESETS,
  setRoamProfile, pickStartOnMap, clearRoute, undoDrawPoint,
  zoomBy,
} from './ride.js?v=1.13.0';
import { roam, startRoam, roamExtendIfNeeded, uTurn, stopRoam, roadNameAt, roamPrefetch } from './roam.js?v=1.13.0';
import { positionAt } from './route.js?v=1.13.0';
import { buildTcx, saveFile } from './export.js?v=1.13.0';
import { randomPlace } from './places.js?v=1.13.0';
import { saveActivity, deleteActivity, getActivity, listActivities, askPersistent, summarize, exportBackup, importBackup, deleteProfileActivities } from './store.js?v=1.13.0';
import { getSession, signIn, signUp, signOut, sync as cloudSync, markDeleted } from './cloud.js?v=1.13.0';
import { every } from './ticker.js?v=1.13.0';
import { playReplay } from './replay.js?v=1.13.0';
import { WORLD_LIST, getWorld } from './worlds.js?v=1.13.0';
import { buildGears, CHAINRINGS, CASSETTES } from './gears.js?v=1.13.0';
import { loadProfiles, switchProfile, addProfile, renameProfile, removeProfile } from './profiles.js?v=1.13.0';
import { BTN } from './protocol.js?v=1.13.0';

const VERSION = '1.13.0';
const $ = (id) => document.getElementById(id);
const DEMO = new URLSearchParams(location.search).has('demo');

// ---------------------------------------------------------------------------
// Einstellungen
// ---------------------------------------------------------------------------
const DEFAULTS = { riderKg: 75, bikeKg: 9, engine: 'auto', ring: 34, cog: 14, ergStep: 10, gradeStep: 0.5, gearScale: 100, shiftMode: 'real', rings: '52/36', cassette: '11-30' };
const STRING_SETTINGS = new Set(['engine', 'shiftMode', 'rings', 'cassette']);
const profiles = loadProfiles();
const profile = profiles.current;
const firstProfileId = profiles.list[0].id;
const SETTINGS_KEY = `settings:${profile.id}`;
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
const saveSettings = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));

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
// Übersetzung des aktuellen Gangs, mit einstellbarer Härte (Einstellungen → „Gänge“)
let gears = buildGears(settings);
if (state.gear > gears.length) state.gear = Math.ceil(gears.length / 2);
function gearRatio(g = state.gear) { return gears[Math.min(g, gears.length) - 1].ratio * (settings.gearScale || 100) / 100; }
/** Schaltung neu aufbauen und den Gang mit der ähnlichsten Übersetzung wählen */
function rebuildGears() {
  const before = gearRatio();
  gears = buildGears(settings);
  let best = 1;
  gears.forEach((g, i) => { if (Math.abs(g.ratio * (settings.gearScale || 100) / 100 - before) < Math.abs(gearRatio(best) - before)) best = i + 1; });
  state.gear = best;
  localStorage.setItem('gear', best);
}

// Steigung der Strecke ändert sich am Trainer nur sanft (max. 0,4 % pro Sekunde)
let smoothRouteGrade = null;
function stepRouteGrade(dt) {
  if (!ride.profile) { smoothRouteGrade = null; return; }
  const target = rideGrade();
  if (smoothRouteGrade === null) { smoothRouteGrade = target; return; }
  const maxStep = 0.4 * dt;
  smoothRouteGrade += Math.max(-maxStep, Math.min(maxStep, target - smoothRouteGrade));
}
function effectiveGrade() {
  if (state.mode === 'route') return ride.profile ? Math.round((smoothRouteGrade ?? rideGrade()) * 10) / 10 : 0;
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
    if (e.name !== 'NotFoundError') { log('Trainer:', e.name, e.message); setDevStatus('btnTrainer', 'error', 'Trainer: Fehler'); alertBanner('Trainer-Verbindung fehlgeschlagen: ' + escHtml(e.message || e.name)); }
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

// Warnton bei Verbindungsabbruch (der KICKR selbst hat keinen Lautsprecher)
let audioCtx = null;
function unlockAudio() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { /* kein Audio */ }
}
document.addEventListener('pointerdown', unlockAudio, { capture: true });
function alarm(what) {
  alertBanner(`<b>${what} getrennt!</b> Ich versuche, neu zu verbinden.`);
  try {
    unlockAudio(); if (!audioCtx) return;
    const t0 = audioCtx.currentTime;
    for (let i = 0; i < 3; i++) {
      for (const [f, dt] of [[880, 0], [660, 0.18]]) {
        const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
        o.type = 'square'; o.frequency.value = f;
        const st = t0 + i * 0.6 + dt;
        g.gain.setValueAtTime(0.0001, st); g.gain.exponentialRampToValueAtTime(0.25, st + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, st + 0.16);
        o.connect(g).connect(audioCtx.destination); o.start(st); o.stop(st + 0.18);
      }
    }
  } catch { /* egal */ }
}

function onTrainerDisconnected() {
  if (trainer.wantConnected) alarm('Trainer');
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
      const ratio = gearRatio();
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
    virtualRatio: gearRatio(),
    physicalRatio: settings.ring / settings.cog,
    roadGradePct: effectiveGrade(),
    cadence: state.cadence,
    massKg: settings.riderKg + settings.bikeKg,
  });
}

// Im simulierten Modus hängt die Ersatz-Steigung von der Trittfrequenz ab
every(2000, () => {
  if (state.mode === 'erg' || useNative() || !trainer.cp) return;
  const g = currentFtmsGrade();
  if (lastFtmsGrade === null || Math.abs(g - lastFtmsGrade) >= 0.2) applyResistance();
});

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
      if (c.want) alarm('Schalter');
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
const lastActionAt = new Map();
function handleKeys(src, pressed, kind) {
  // Flankenerkennung: nur neu gedrückte Tasten lösen Aktionen aus
  const key = (src.device ? src.device.id : src) + kind;
  const prev = prevByKind.get(key) || new Set();
  const done = new Set();
  const now = performance.now();
  for (const k of pressed) {
    if (prev.has(k)) continue;
    const label = k === 'plus' ? '+' : k === 'minus' ? '−' : (BTN_LABEL[Number(k)] || k);
    $('lastKey').textContent = `Letzte Taste: ${label}`;
    const action = (roam.active && state.mode === 'route' && ROAM_BINDINGS[k]) || DEFAULT_BINDINGS[k];
    // Ein Tastendruck darf eine Aktion nur einmal auslösen, auch wenn der Click mehrere Bits
    // oder mehrere Meldungen für denselben Druck schickt.
    const dup = action && (done.has(action) || now - (lastActionAt.get(action) || 0) < 150);
    log('Taste', label, '→', action || '(keine)', dup ? '(doppelt, ignoriert)' : '');
    if (action && !dup) { done.add(action); lastActionAt.set(action, now); doAction(action); }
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
  const g = Math.max(1, Math.min(gears.length, state.gear + d));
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
      alarm('Pulsgurt');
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
every(250, () => {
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
  if (moving && act.status === 'running') {
    state.elapsed += dt;
    state.distM += state.vMs * dt;
    state.energyJ += state.power * dt;
    state.powerSamples += dt;
  }
  if (state.mode === 'route') {
    ride.cadence = act.status === 'paused' ? 0 : state.cadence;
    rideAdvance(dt, act.status === 'paused' ? 0 : state.vMs);
    stepRouteGrade(dt);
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
  if (act.status === 'running') recordSample(moving);
  secAcc += dt;
  if (secAcc >= 1) {
    secAcc -= 1;
    state.history.push(state.power);
    if (state.history.length > 600) state.history.shift();
    if (!document.hidden) drawChart();
  }
  if (!document.hidden) renderMetrics();
});

// ---------------------------------------------------------------------------
// Aktivität: Start / Pause / Beenden, 1 Punkt pro Sekunde
// ---------------------------------------------------------------------------
const track = JSON.parse(localStorage.getItem('track') || '[]');
const act = JSON.parse(localStorage.getItem('activity') || 'null') || { status: 'idle' };
// Laufende Aktivität nach Neuladen fortsetzen (als Pause), wenn sie jünger als 6 h ist
if (act.status !== 'idle' && Date.now() - (act.lastT || act.start || 0) > 6 * 3600 * 1000) { resetActivity(); }
if (act.status === 'running') act.status = 'paused';
if (act.status !== 'idle' && track.length) {
  const l = track[track.length - 1];
  state.distM = l.dist;
  state.elapsed = track.length;
  state.energyJ = track.reduce((a, x) => a + x.power, 0);
  state.powerSamples = track.length;
} else if (act.status === 'idle') { track.length = 0; }

function persistActivity(force) {
  const now = Date.now();
  act.lastT = now;
  try {
    localStorage.setItem('activity', JSON.stringify(act));
    if (force || now - lastSaveT > 20000) { lastSaveT = now; localStorage.setItem('track', JSON.stringify(track)); }
  } catch { /* Speicher voll */ }
}
function resetActivity() {
  track.length = 0;
  Object.assign(act, { status: 'idle', start: 0, place: '', lastT: 0 });
  Object.assign(state, { distM: 0, elapsed: 0, energyJ: 0, powerSamples: 0, history: [] });
  localStorage.removeItem('track'); localStorage.removeItem('activity');
  drawChart();
}
function placeName() {
  if (state.mode !== 'route') return state.mode === 'erg' ? 'Indoor (ERG)' : 'Indoor (Manuell)';
  if (!ride.profile) return 'Indoor';
  return ride.roam ? (ride.place ? 'Erkunden: ' + ride.place : 'Erkunden') : ride.name;
}
function startActivity() {
  if (act.status === 'idle') {
    resetActivity();
    Object.assign(act, { status: 'running', start: Date.now(), place: placeName() });
    if (state.mode === 'route' && ride.profile && !ride.roam) { restartRoute(); drawProfile(); }
    askPersistent();
  } else act.status = 'running';
  requestWakeLock();
  persistActivity(true); renderActivity();
}
function pauseActivity() { if (act.status === 'running') { act.status = 'paused'; persistActivity(true); renderActivity(); } }
async function stopActivity() {
  if (act.status === 'idle') return;
  const was = act.status;
  act.status = 'paused'; renderActivity();
  if (!confirm('Aktivität beenden?')) { act.status = was; renderActivity(); return; }
  if (!track.length) { resetActivity(); renderActivity(); alertBanner('Nichts aufgezeichnet – Aktivität verworfen.'); return; }
  const d = new Date(act.start);
  const sum = summarize(track);
  $('actName').value = `${act.place || 'Fahrt'} – ${d.toLocaleDateString('de-DE')}`;
  $('endSummary').innerHTML = summaryHtml(sum);
  let how = 'close';
  try { how = await playReplay({ name: act.place || 'Deine Fahrt', samples: track, summary: sum, closeLabel: 'Speichern …', resumeLabel: 'Weiterfahren' }); } catch (e) { log('Rückblick:', e.message); }
  if (how === 'resume') { resumeAfterEnd(); return; }
  $('endDlg').showModal();
}
/** Doch nicht fertig: Aktivität läuft weiter */
function resumeAfterEnd() {
  if ($('endDlg').open) $('endDlg').close();
  startActivity();
}
async function finishSave() {
  try {
    const sum = summarize(track);
    const first = track.find((x) => x.lat != null);
    const a = {
      id: `${act.start}-${Math.random().toString(36).slice(2, 8)}`,
      name: $('actName').value.trim() || 'Fahrt',
      start: act.start, end: track[track.length - 1].t,
      profileId: profile.id, place: act.place || '', startLngLat: first ? [first.lon, first.lat] : null,
      summary: sum, samples: track.slice(),
    };
    await saveActivity(a);
    $('endDlg').close();
    resetActivity(); renderActivity();
    alertBanner(`Gespeichert: „${escHtml(a.name)}“ – unter „Meine Aktivitäten“.`);
    syncNow(true);
  } catch (e) { log('Speichern:', e.message); alert('Speichern fehlgeschlagen: ' + e.message); }
}
function finishDelete() {
  if (!confirm('Diese Aktivität wirklich löschen? Das kann nicht rückgängig gemacht werden.')) return;
  $('endDlg').close();
  resetActivity(); renderActivity();
  alertBanner('Aktivität gelöscht.');
}
function renderActivity() {
  const st = act.status;
  $('btnStart').classList.toggle('hidden', st === 'running');
  $('btnStart').textContent = st === 'paused' ? 'Weiter' : 'Start';
  $('btnPause').classList.toggle('hidden', st !== 'running');
  $('btnStop').classList.toggle('hidden', st === 'idle');
  const el = $('actState');
  el.classList.toggle('hidden', st === 'idle');
  el.classList.toggle('rec', st === 'running');
  el.classList.toggle('paused', st === 'paused');
  el.textContent = st === 'running' ? 'Aufnahme' : st === 'paused' ? 'Pausiert' : '';
}

let lastSampleT = 0;
let lastSaveT = 0;
function recordSample(moving) {
  const now = Date.now();
  if (!moving || now - lastSampleT < 1000) return;
  lastSampleT = now;
  const s = { t: now, dist: +state.distM.toFixed(1), power: Math.round(state.power), cad: Math.round(state.cadence), hr: state.hr || 0, speed: +state.vMs.toFixed(2), grade: +effectiveGrade().toFixed(1), gear: state.gear };
  if (state.mode === 'route' && ride.profile) {
    const pos = positionAt(ride.profile, ride.dist);
    s.lon = +pos.lngLat[0].toFixed(7); s.lat = +pos.lngLat[1].toFixed(7); s.ele = +pos.ele.toFixed(1);
  }
  track.push(s);
  persistActivity(false);
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------
function renderProfileBtn() { $('btnProfile').textContent = profile.name; }
function openProfiles() {
  const busy = act.status !== 'idle';
  $('profBusy').classList.toggle('hidden', !busy);
  $('profItems').innerHTML = profiles.list.map((p) => `<button class="hist-item${p.id === profile.id ? ' sel' : ''}" data-id="${escHtml(p.id)}" ${busy && p.id !== profile.id ? 'disabled' : ''}><b>${escHtml(p.name)}</b><span class="nums">${p.id === profile.id ? 'aktiv' : 'wechseln'}</span></button>`).join('');
  $('profItems').querySelectorAll('.hist-item').forEach((b) => {
    b.onclick = () => { if (b.dataset.id === profile.id) { $('profDlg').close(); return; } switchProfile(b.dataset.id); location.reload(); };
  });
  $('profAdd').disabled = busy; $('profDelete').disabled = busy || profiles.list.length < 2;
  $('profDlg').showModal();
}
function profAdd() {
  const name = prompt('Name des neuen Profils:');
  if (!name || !name.trim()) return;
  const p = addProfile(name);
  switchProfile(p.id); location.reload();
}
function profRename() {
  const name = prompt('Neuer Name:', profile.name);
  if (!name || !name.trim()) return;
  renameProfile(profile.id, name); location.reload();
}
async function profDelete() {
  if (profiles.list.length < 2) return;
  if (!confirm(`Profil „${profile.name}“ und alle seine Aktivitäten endgültig löschen?`)) return;
  if (profile.id === firstProfileId) {
    // Aktivitäten ohne Profil gehören zum ersten Profil – vorher fest zuordnen
    for (const a of await listActivities(profile.id, firstProfileId)) await saveActivity({ ...a, profileId: profile.id });
  }
  await deleteProfileActivities(profile.id);
  removeProfile(profile.id); location.reload();
}

// ---------------------------------------------------------------------------
// Cloud-Sync
// ---------------------------------------------------------------------------
const cloudStore = {
  list: () => listActivities(profile.id, firstProfileId),
  save: (a) => saveActivity({ ...a, profileId: profile.id }),
  remove: (id) => deleteActivity(id),
};
let syncing = false;
let syncMsg = '';
async function syncNow(silent) {
  if (syncing || !getSession(profile.id)) return;
  syncing = true; syncMsg = 'Synchronisiere…'; renderCloudBar();
  try {
    const r = await cloudSync(profile.id, cloudStore);
    syncMsg = `Synchronisiert ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`
      + (r.up || r.down || r.removed ? ` (${r.up} hoch, ${r.down} runter${r.removed ? `, ${r.removed} gelöscht` : ''})` : '');
    if ((r.down || r.removed) && $('historyDlg').open && !$('histList').classList.contains('hidden')) renderHistoryList();
  } catch (e) {
    syncMsg = navigator.onLine === false ? 'Offline – wird später synchronisiert.' : 'Sync-Fehler: ' + e.message;
    log('Sync:', e.message);
    if (!silent) alertBanner(escHtml(syncMsg));
  } finally { syncing = false; renderCloudBar(); }
}
function renderAccountBtn() {
  const s = getSession(profile.id);
  $('btnAccount').textContent = s ? (s.user?.email || 'Konto').split('@')[0] : 'Anmelden';
  $('btnAccount').title = s ? `Angemeldet als ${s.user?.email || ''}` : 'Mit Konto auf allen Geräten synchronisieren';
}
function renderCloudBar() {
  renderAccountBtn();
  const el = $('cloudBar'); if (!el) return;
  const s = getSession(profile.id);
  if (!s) {
    el.innerHTML = '<span class="muted small">Nur auf diesem Gerät gespeichert. Mit Konto auf allen Geräten verfügbar.</span><button id="cloudLogin" class="ghost">Anmelden</button>';
    $('cloudLogin').onclick = () => { $('cloudMsg').textContent = ''; $('cloudDlg').showModal(); };
    return;
  }
  el.innerHTML = `<span class="small">Konto: <b>${escHtml(s.user?.email || '')}</b><br><span class="muted">${escHtml(syncMsg || 'Bereit')}</span></span>`
    + '<button id="cloudSyncBtn" class="ghost">Jetzt synchronisieren</button><button id="cloudLogout" class="ghost">Abmelden</button>';
  $('cloudSyncBtn').disabled = syncing;
  $('cloudSyncBtn').onclick = () => syncNow(false);
  $('cloudLogout').onclick = async () => {
    if (!confirm('Abmelden? Deine Aktivitäten bleiben auf diesem Gerät und in der Cloud gespeichert.')) return;
    await signOut(profile.id); syncMsg = ''; renderCloudBar();
  };
}
async function cloudAuth(kind) {
  const email = $('cloudEmail').value.trim(); const pw = $('cloudPw').value;
  const msg = $('cloudMsg');
  if (!email || pw.length < 6) { msg.textContent = 'Bitte E-Mail und ein Passwort mit mindestens 6 Zeichen eingeben.'; return; }
  msg.textContent = kind === 'up' ? 'Erstelle Konto…' : 'Melde an…';
  try {
    if (kind === 'up') {
      const r = await signUp(profile.id, email, pw);
      if (r.confirm) { msg.textContent = 'Fast fertig: Bitte den Link in der Bestätigungs-Mail anklicken und dann hier „Anmelden“ drücken.'; return; }
    } else await signIn(profile.id, email, pw);
    $('cloudPw').value = '';
    $('cloudDlg').close();
    renderCloudBar(); await syncNow(false);
    if ($('historyDlg').open) renderHistoryList(); else openHistory();
  } catch (e) { msg.textContent = e.message; }
}

// ---------------------------------------------------------------------------
// Verlauf
// ---------------------------------------------------------------------------
const escHtml = (t) => String(t).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const fmtDur = (sec) => { const h = Math.floor(sec / 3600); const m = Math.floor(sec / 60) % 60; const x = sec % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
function summaryHtml(m) {
  const box = (v, l) => (v ? `<div><b>${v}</b><span>${l}</span></div>` : '');
  return [
    box(fmtDur(m.movingS), 'Zeit'), box(fmt2(m.distM / 1000) + ' km', 'Distanz'), box(m.avgW + ' W', 'Ø Leistung'),
    box(m.np ? m.np + ' W' : '', 'Normalized Power'), box(m.maxW + ' W', 'Max. Leistung'), box(m.kJ + ' kJ', 'Arbeit'),
    box(m.elevGainM ? m.elevGainM + ' m' : '', 'Höhenmeter'), box(fmt1(m.avgKmh) + ' km/h', 'Ø Tempo'),
    box(m.avgCad ? m.avgCad + ' U/min' : '', 'Ø Trittfrequenz'), box(m.avgHr ? m.avgHr + ' bpm' : '', 'Ø Puls'), box(m.maxHr ? m.maxHr + ' bpm' : '', 'Max. Puls'),
  ].join('');
}
async function openHistory() {
  $('histDetail').classList.add('hidden'); $('histList').classList.remove('hidden');
  $('histTitle').textContent = profiles.list.length > 1 ? `Aktivitäten von ${profile.name}` : 'Meine Aktivitäten';
  $('historyDlg').showModal();
  renderCloudBar();
  await renderHistoryList();
  if (getSession(profile.id)) syncNow(true);
}
async function renderHistoryList() {
  const el = $('histItems');
  try {
    const list = await listActivities(profile.id, firstProfileId);
    if (!list.length) { el.innerHTML = '<p class="muted">Noch keine gespeicherten Aktivitäten. Drücke oben „Start“, um eine aufzuzeichnen.</p>'; return; }
    el.innerHTML = list.map((a) => {
      const d = new Date(a.start); const m = a.summary || {};
      return `<button class="hist-item" data-id="${escHtml(a.id)}"><span><b>${escHtml(a.name)}</b><br><span class="when">${d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })}, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}${a.place ? ' · ' + escHtml(a.place) : ''}</span></span>`
        + `<span class="nums">${fmt2((m.distM || 0) / 1000)} km · ${fmtDur(m.movingS || 0)} · ${m.avgW || 0} W</span></button>`;
    }).join('');
    el.querySelectorAll('.hist-item').forEach((b) => { b.onclick = () => openDetail(b.dataset.id); });
  } catch (e) { el.innerHTML = `<p>Verlauf nicht lesbar: ${escHtml(e.message)}</p>`; }
}
let detailId = null;
async function openDetail(id) {
  const a = await getActivity(id);
  if (!a) return;
  detailId = id;
  $('histList').classList.add('hidden'); $('histDetail').classList.remove('hidden');
  const d = new Date(a.start);
  $('detTitle').textContent = a.name;
  $('detMeta').textContent = `${d.toLocaleString('de-DE')}${a.place ? ' · ' + a.place : ''}${a.startLngLat ? ` · Start ${a.startLngLat[1].toFixed(5)}, ${a.startLngLat[0].toFixed(5)}` : ''}`;
  $('detSummary').innerHTML = summaryHtml({ ...summarize(a.samples), ...(a.summary || {}) });
  drawTrackSvg($('detMap'), a.samples);
  drawDetailChart($('detChart'), a.samples);
}
function drawTrackSvg(svg, samples) {
  const pts = samples.filter((x) => x.lat != null);
  if (pts.length < 2) { svg.innerHTML = '<text x="50" y="32" fill="#9aa" font-size="4" text-anchor="middle">Ohne Strecke (Manuell/ERG)</text>'; return; }
  const k = Math.cos((pts[0].lat * Math.PI) / 180);
  const xs = pts.map((p) => p.lon * k); const ys = pts.map((p) => -p.lat);
  const minX = Math.min(...xs); const maxX = Math.max(...xs); const minY = Math.min(...ys); const maxY = Math.max(...ys);
  const sc = Math.min(92 / (maxX - minX || 1e-9), 52 / (maxY - minY || 1e-9));
  const ox = (100 - (maxX - minX) * sc) / 2; const oy = (60 - (maxY - minY) * sc) / 2;
  const P = (i) => `${(ox + (xs[i] - minX) * sc).toFixed(2)},${(oy + (ys[i] - minY) * sc).toFixed(2)}`;
  const step = Math.max(1, Math.floor(pts.length / 1500));
  const path = []; for (let i = 0; i < pts.length; i += step) path.push(P(i));
  path.push(P(pts.length - 1));
  svg.innerHTML = `<polyline points="${path.join(' ')}" fill="none" stroke="#ff6b1a" stroke-width="0.9" stroke-linejoin="round" stroke-linecap="round"/>`
    + `<circle cx="${P(0).split(',')[0]}" cy="${P(0).split(',')[1]}" r="1.3" fill="#2ecc71"/><circle cx="${P(pts.length - 1).split(',')[0]}" cy="${P(pts.length - 1).split(',')[1]}" r="1.3" fill="#e74c3c"/>`;
}
function drawDetailChart(c, samples) {
  const ctx = c.getContext('2d'); const W = c.width; const H = c.height;
  ctx.clearRect(0, 0, W, H);
  if (samples.length < 2) return;
  const n = samples.length;
  const eles = samples.map((x) => x.ele).filter((x) => x != null);
  if (eles.length > 1) {
    const lo = Math.min(...eles); const hi = Math.max(...eles) || lo + 1;
    ctx.fillStyle = 'rgba(120,140,160,.35)'; ctx.beginPath(); ctx.moveTo(0, H);
    samples.forEach((x, i) => { if (x.ele != null) ctx.lineTo((i / (n - 1)) * W, H - 10 - ((x.ele - lo) / (hi - lo || 1)) * (H - 30)); });
    ctx.lineTo(W, H); ctx.fill();
  }
  const maxP = Math.max(100, ...samples.map((x) => x.power || 0));
  ctx.strokeStyle = '#ff6b1a'; ctx.lineWidth = 2; ctx.beginPath();
  const win = Math.max(1, Math.round(n / W * 3));
  for (let i = 0; i < n; i += Math.max(1, Math.floor(n / W))) {
    let a = 0; let k = 0; for (let j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) { a += samples[j].power || 0; k++; }
    const y = H - 6 - (a / k / maxP) * (H - 16);
    if (i === 0) ctx.moveTo(0, y); else ctx.lineTo((i / (n - 1)) * W, y);
  }
  ctx.stroke();
  ctx.fillStyle = '#ccc'; ctx.font = '22px system-ui'; ctx.fillText(`max ${maxP} W`, 8, 24);
}
async function exportDetailTcx() {
  try {
    const a = await getActivity(detailId); if (!a) return;
    const d = new Date(a.start);
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    const how = await saveFile(buildTcx(a.samples, a.name), `fahrt_${stamp}.tcx`);
    if (how !== 'aborted') alertBanner('TCX-Datei gespeichert. Hochladen auf <a href="https://www.strava.com/upload/select" target="_blank" rel="noopener">strava.com/upload</a> und als „Virtuelle Radfahrt“ markieren.');
  } catch (e) { log('Export:', e.message); alertBanner('Export fehlgeschlagen: ' + e.message); }
}
async function deleteDetail() {
  if (!detailId || !confirm('Diese Aktivität endgültig löschen?')) return;
  await markDeleted(profile.id, detailId);
  await deleteActivity(detailId); detailId = null;
  syncNow(true);
  $('histDetail').classList.add('hidden'); $('histList').classList.remove('hidden');
  renderHistoryList();
}
async function doBackupExport() {
  try {
    const text = await exportBackup(profile, firstProfileId);
    const d = new Date();
    const how = await saveFile(text, `loop-sicherung_${d.toISOString().slice(0, 10)}.json`, 'application/json');
    if (how !== 'aborted') alertBanner('Sicherung gespeichert. Am besten in iCloud Drive/Dateien ablegen.');
  } catch (e) { alertBanner('Sicherung fehlgeschlagen: ' + e.message); }
}
async function doBackupImport(file) {
  try {
    const n = await importBackup(await file.text(), profile.id);
    alertBanner(`${n} Aktivität(en) importiert.`);
    renderHistoryList();
  } catch (e) { alertBanner('Import fehlgeschlagen: ' + e.message); }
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

async function beginRoam(p, { label = '', maxSnap, quiet = false, world = null } = {}) {
  try {
    setRouteStatus(label ? `${label} – lade Straßennetz…` : 'Lade Straßennetz…');
    const prof = await startRoam(p, maxSnap, world);
    if (!prof) return true; // läuft schon
    setRoamProfile(prof, { start: true });
    ride.place = label;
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
  const many = roam.options?.[dir + 's'];
  if (roam.choice === dir && many && many.length > 1 && (roam.choiceIdx || 0) < many.length - 1) roam.choiceIdx = (roam.choiceIdx || 0) + 1;
  else if (roam.choice === dir) { roam.choice = null; roam.choiceIdx = 0; }
  else { roam.choice = dir; roam.choiceIdx = 0; }
  renderRoamHud();
}

function choiceHint() {
  const many = roam.options?.[roam.choice + 's'];
  if (!many || many.length < 2) return '';
  const side = roam.choice === 'left' ? 'links' : 'rechts';
  return ` · ${(roam.choiceIdx || 0) + 1}. Abzweig ${side} von ${many.length} (nochmal drücken = nächster)`;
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
    : `Kreuzung in ${left} m${roam.choice ? choiceHint() : ' · ohne Wahl: ' + ({ left: 'links', right: 'rechts', straight: 'geradeaus' }[auto] || '')}`;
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
  $('gearOf').textContent = `/ ${gears.length}`;
  const ratio = gearRatio();
  const combo = gears[state.gear - 1]?.label;
  const how = !trainer.cp && !DEMO ? 'Trainer nicht verbunden' : (useNative() ? 'nativ im Trainer' : 'simuliert über Steigung');
  if (state.mode === 'route') renderRouteInfo();
  $('gearSub').textContent = `${combo ? combo + ' · ' : ''}Übersetzung ${ratio.toFixed(2).replace('.', ',')} · ${how}`;
  $('gearBar').innerHTML = gears.map((r, i) => `<i class="${i < state.gear ? 'on' : ''}" style="height:${6 + (i / Math.max(1, gears.length - 1)) * 20}px"></i>`).join('');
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
      const v = (state.cadence / 60) * gearRatio() * 2.105;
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
  $('versionFoot').textContent = 'v' + VERSION;
  if (!navigator.bluetooth && !DEMO) $('noBt').classList.remove('hidden');

  $('btnTrainer').onclick = () => {
    if (trainer.device && !trainer.device.gatt.connected) { trainer.wantConnected = true; setupTrainer().catch((e) => log(e.message)); } else connectTrainer();
  };
  $('btnClick').onclick = connectClick;
  $('btnHr').onclick = connectHr;
  $('modeSim').onclick = () => setMode('sim');
  $('modeRoute').onclick = () => setMode('route');
  ride.onLog = log;
  ride.onRouteChange = () => { sentGrade = null; if (!ride.roam) smoothRouteGrade = null; renderRouteInfo(); drawProfile(); applyResistance(true); };
  $('presetGroup').innerHTML = PRESETS.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
  const kmTxt = (v) => v.toFixed(1).replace('.', ',');
  $('worldGroup').innerHTML = WORLD_LIST.map(({ id }) => {
    const w = getWorld(id);
    return `<option value="world:${id}:roam">${w.name} – frei fahren</option>` +
      w.routes.map((r) => `<option value="world:${id}:${r.id}">${w.name} – ${r.name} · ${kmTxt(r.distKm)} km · ${Math.round(r.gainM)} hm</option>`).join('');
  }).join('');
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
    if (v === 'roam-gijon') return beginRoam([-5.655350, 43.540904], { label: 'Gijón' });
    if (v === 'roam-alpe') return beginRoam([6.0335, 45.0563], { label: "Bourg-d'Oisans" });
    if (v === 'roam-random') return beginRandomRoam();
    if (v.startsWith('world:')) {
      const [, wid, rid] = v.split(':');
      const w = getWorld(wid);
      if (rid === 'roam') return beginRoam(w.startLL, { label: `Welt ${w.name}`, world: w });
      const r = w.routes.find((x) => x.id === rid);
      stopRoam();
      return loadCoords(r.ll, `${w.name}: ${r.name}`).catch(routeErr);
    }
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
  $('zoomIn').onclick = () => zoomBy(+0.5);
  $('zoomOut').onclick = () => zoomBy(-0.5);
  $('turnLeft').onclick = () => chooseTurn('left');
  $('turnStraight').onclick = () => chooseTurn('straight');
  $('turnRight').onclick = () => chooseTurn('right');
  $('turnBack').onclick = () => chooseTurn('back');
  $('btnStart').onclick = startActivity;
  $('btnPause').onclick = pauseActivity;
  $('btnStop').onclick = stopActivity;
  $('endSave').onclick = finishSave;
  $('endDelete').onclick = finishDelete;
  $('endResume').onclick = resumeAfterEnd;
  $('endDlg').addEventListener('cancel', (e) => e.preventDefault()); // nur über Speichern/Löschen schließen
  $('btnHistory').onclick = openHistory;
  $('histClose').onclick = () => $('historyDlg').close();
  $('detBack').onclick = () => { $('histDetail').classList.add('hidden'); $('histList').classList.remove('hidden'); };
  $('detTcx').onclick = exportDetailTcx;
  $('detReplay').onclick = async () => {
    const a = await getActivity(detailId); if (!a) return;
    $('historyDlg').close();
    try { await playReplay({ name: a.name, samples: a.samples, summary: { ...summarize(a.samples), ...(a.summary || {}) } }); } catch (e) { log('Rückblick:', e.message); }
    $('historyDlg').showModal();
  };
  $('detDelete').onclick = deleteDetail;
  $('backupExport').onclick = doBackupExport;
  $('backupImport').onclick = () => $('backupFile').click();
  $('backupFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) doBackupImport(f); };
  renderActivity();
  renderProfileBtn();
  $('btnProfile').onclick = openProfiles;
  $('profAdd').onclick = profAdd;
  renderAccountBtn();
  $('btnAccount').onclick = () => { if (getSession(profile.id)) openHistory(); else { $('cloudMsg').textContent = ''; $('cloudDlg').showModal(); } };
  $('cloudForm').addEventListener('submit', (e) => { e.preventDefault(); cloudAuth('in'); });
  $('cloudSignUp').onclick = () => cloudAuth('up');
  $('cloudCancel').onclick = () => $('cloudDlg').close();
  if (getSession(profile.id)) setTimeout(() => syncNow(true), 3000);
  window.addEventListener('online', () => syncNow(true));
  $('profRename').onclick = profRename;
  $('profDelete').onclick = profDelete;
  $('profClose').onclick = () => $('profDlg').close();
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

  const dlg = $('settings');
  const fields = { sRider: 'riderKg', sBike: 'bikeKg', sEngine: 'engine', sRing: 'ring', sCog: 'cog', sErgStep: 'ergStep', sGradeStep: 'gradeStep', sGearScale: 'gearScale', sShiftMode: 'shiftMode', sRings: 'rings', sCassette: 'cassette' };
  $('sRings').innerHTML = Object.keys(CHAINRINGS).map((k) => `<option value="${k}">${k}</option>`).join('');
  $('sCassette').innerHTML = Object.keys(CASSETTES).map((k) => `<option value="${k}">${k}</option>`).join('');
  const gearPreview = () => {
    const s = { shiftMode: $('sShiftMode').value, rings: $('sRings').value, cassette: $('sCassette').value };
    document.querySelectorAll('.real-only').forEach((el) => el.classList.toggle('hidden', s.shiftMode !== 'real'));
    const list = buildGears(s);
    $('gearPreview').textContent = `${list.length} Gänge: ` + list.map((g) => (g.label ? g.label + ' ' : '') + g.ratio.toFixed(2).replace('.', ',')).join(' · ');
  };
  ['sShiftMode', 'sRings', 'sCassette'].forEach((id) => { $(id).onchange = gearPreview; });
  $('btnSettings').onclick = () => {
    for (const [id, k] of Object.entries(fields)) $(id).value = settings[k];
    if (!$('sGearScale').value) $('sGearScale').value = '100';
    gearPreview();
    dlg.showModal();
  };
  dlg.addEventListener('close', () => {
    for (const [id, k] of Object.entries(fields)) {
      const v = $(id).value;
      settings[k] = STRING_SETTINGS.has(k) ? (v || DEFAULTS[k]) : (Number(v) || DEFAULTS[k]);
    }
    saveSettings();
    rebuildGears();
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
