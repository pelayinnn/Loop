// Reine Protokoll- und Physiklogik (ohne Browser-APIs), damit sie testbar bleibt.

// ---------------------------------------------------------------------------
// BLE-UUIDs
// ---------------------------------------------------------------------------
// Alle UUIDs als volle 128-bit-Strings. Bluefy (iPad) meldete mit Zahlen-UUIDs beim Verbinden
// „Request payload could not be parsed“; Strings versteht jeder Browser.
const u16 = (n) => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
export const UUID = {
  FTMS: u16(0x1826),
  INDOOR_BIKE_DATA: u16(0x2ad2),
  FTMS_CONTROL_POINT: u16(0x2ad9),
  FTMS_STATUS: u16(0x2ada),
  CPS: u16(0x1818),
  HRS: u16(0x180d),
  HR_MEASUREMENT: u16(0x2a37),
  BATTERY: u16(0x180f),
  BATTERY_LEVEL: u16(0x2a19),
  DEVICE_INFO: u16(0x180a),
  // Zwift-Dienst: neue Geräte (Click v2, Ride, KICKR CORE 2) nutzen 0xFC82,
  // ältere (Click v1, Zwift Hub, KICKR CORE Zwift One) den 128-bit-Dienst.
  ZWIFT_SHORT: '0000fc82-0000-1000-8000-00805f9b34fb',
  ZWIFT_LEGACY: '00000001-19ca-4651-86e5-fa29dcdd09d1',
  ZWIFT_ASYNC: '00000002-19ca-4651-86e5-fa29dcdd09d1', // Notify (Gerät -> App)
  ZWIFT_SYNC_RX: '00000003-19ca-4651-86e5-fa29dcdd09d1', // Write (App -> Gerät)
  ZWIFT_SYNC_TX: '00000004-19ca-4651-86e5-fa29dcdd09d1', // Indicate (Antworten)
};

export const RIDE_ON = [0x52, 0x69, 0x64, 0x65, 0x4f, 0x6e]; // "RideOn"

// ---------------------------------------------------------------------------
// Protobuf (nur das Nötigste: varint, zigzag, length-delimited)
// ---------------------------------------------------------------------------
export function encodeVarint(value) {
  let v = value >>> 0;
  const out = [];
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

export const zigzag = (n) => ((n << 1) ^ (n >> 31)) >>> 0;

export const varintField = (field, value) => [(field << 3) | 0, ...encodeVarint(value)];
export const bytesField = (field, bytes) => [(field << 3) | 2, ...encodeVarint(bytes.length), ...bytes];

/** Dekodiert Protobuf-Felder ab `offset`. Gibt [{field, wire, value|bytes}] zurück. */
export function decodeFields(bytes, offset = 0) {
  const fields = [];
  let i = offset;
  const readVarint = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (i >= bytes.length) throw new Error('varint abgeschnitten');
      const b = bytes[i++];
      result += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
      if (shift > 35) throw new Error('varint zu lang');
    }
    return result;
  };
  while (i < bytes.length) {
    const key = readVarint();
    const field = Math.floor(key / 8);
    const wire = key & 7;
    if (wire === 0) fields.push({ field, wire, value: readVarint() });
    else if (wire === 2) {
      const len = readVarint();
      fields.push({ field, wire, bytes: bytes.slice(i, i + len) });
      i += len;
    } else if (wire === 5) {
      i += 4;
    } else if (wire === 1) {
      i += 8;
    } else throw new Error('unbekannter wire type ' + wire);
  }
  return fields;
}

// ---------------------------------------------------------------------------
// FTMS
// ---------------------------------------------------------------------------
/** Parst Indoor Bike Data (0x2AD2). Werte fehlen, wenn der Trainer sie nicht sendet. */
export function parseIndoorBikeData(dv) {
  const flags = dv.getUint16(0, true);
  let o = 2;
  const r = {};
  if ((flags & 0x0001) === 0) { r.speedKmh = dv.getUint16(o, true) / 100; o += 2; }
  if (flags & 0x0002) o += 2; // avg speed
  if (flags & 0x0004) { r.cadence = dv.getUint16(o, true) / 2; o += 2; }
  if (flags & 0x0008) o += 2; // avg cadence
  if (flags & 0x0010) o += 3; // total distance
  if (flags & 0x0020) { r.resistance = dv.getInt16(o, true); o += 2; }
  if (flags & 0x0040) { r.power = dv.getInt16(o, true); o += 2; }
  if (flags & 0x0080) o += 2; // avg power
  if (flags & 0x0100) o += 5; // energy
  if (flags & 0x0200) { r.heartRate = dv.getUint8(o); o += 1; }
  return r;
}

export const ftms = {
  requestControl: () => [0x00],
  reset: () => [0x01],
  start: () => [0x07],
  targetPower: (w) => {
    const v = Math.round(w) & 0xffff;
    return [0x05, v & 0xff, v >> 8];
  },
  /** grade in %, crr z.B. 0.004, cw (CdA*rho/2-Äquivalent laut FTMS) z.B. 0.51 */
  simulation: (gradePct, crr = 0.004, cw = 0.51, windMps = 0) => {
    const wind = Math.round(windMps * 1000) & 0xffff;
    const g = Math.round(gradePct * 100) & 0xffff;
    return [0x11, wind & 0xff, wind >> 8, g & 0xff, g >> 8,
      Math.max(0, Math.min(255, Math.round(crr * 10000))),
      Math.max(0, Math.min(255, Math.round(cw * 100)))];
  },
};

const FTMS_RESULT = { 1: 'OK', 2: 'nicht unterstützt', 3: 'ungültiger Parameter', 4: 'fehlgeschlagen', 5: 'keine Kontrolle' };
export function describeFtmsResponse(bytes) {
  if (bytes[0] !== 0x80) return null;
  return { op: bytes[1], ok: bytes[2] === 1, text: FTMS_RESULT[bytes[2]] ?? `Code ${bytes[2]}` };
}

// ---------------------------------------------------------------------------
// Zwift-Trainerprotokoll (virtuelles Schalten nativ im Trainer)
//   HubCommand (Präfix 0x04): field 3 PowerTarget, field 4 SimulationParam,
//   field 5 PhysicalParam. SimulationParam: 1 wind, 2 inclineX100 (sint32),
//   3 CWa*10000, 4 Crr*100000. PhysicalParam: 2 GearRatioX10000,
//   4 BikeWeight*100, 5 RiderWeight*100.
// ---------------------------------------------------------------------------
export const zwiftHub = {
  rideOn: () => [...RIDE_ON, 0x02, 0x01],
  incline: (gradePct) => {
    const sim = varintField(2, zigzag(Math.round(gradePct * 100)));
    return [0x04, ...bytesField(4, sim)];
  },
  gear: (ratio, bikeKg, riderKg) => {
    const phys = [...varintField(2, Math.round(ratio * 10000))];
    if (bikeKg) phys.push(...varintField(4, Math.round(bikeKg * 100)));
    if (riderKg) phys.push(...varintField(5, Math.round(riderKg * 100)));
    return [0x04, ...bytesField(5, phys)];
  },
  powerTarget: (w) => [0x04, ...varintField(3, Math.round(w))],
  // Wird nach einem Gangwechsel gesendet (wie Zwift es tut)
  applyGear: () => [0x00, 0x08, 0x88, 0x04],
};

// ---------------------------------------------------------------------------
// Zwift Click / Play / Ride – Tasten
// ---------------------------------------------------------------------------
export const ZWIFT_OP = {
  PLAY_KEYPAD: 0x07,
  IDLE: 0x15,
  BATTERY: 0x19,
  RIDE_KEYPAD: 0x23,
  CLICK_KEYPAD: 0x37,
};

// Bitmasken in RideKeyPadStatus (Click v2, Ride). Aktiv-low: Bit 0 = gedrückt.
export const BTN = {
  LEFT: 0x00001, UP: 0x00002, RIGHT: 0x00004, DOWN: 0x00008,
  A: 0x00010, B: 0x00020, Y: 0x00040, Z: 0x00080,
  SHIFT_UP_L: 0x00100, // Click v2: "−" (linker Puck)
  SHIFT_DN_L: 0x00200,
  POWERUP_L: 0x00400,
  ONOFF_L: 0x00800,
  SHIFT_UP_R: 0x01000, // Click v2: "+" (rechter Puck)
  SHIFT_DN_R: 0x02000,
  POWERUP_R: 0x04000,
  ONOFF_R: 0x08000,
};
const RIDE_VALID_BITS = 0x0ffff;

/** Name für die Anzeige */
export const BTN_LABEL = {
  [BTN.LEFT]: '◀', [BTN.UP]: '▲', [BTN.RIGHT]: '▶', [BTN.DOWN]: '▼',
  [BTN.A]: 'A', [BTN.B]: 'B', [BTN.Y]: 'Y', [BTN.Z]: 'Z',
  [BTN.SHIFT_UP_L]: '− (links)', [BTN.SHIFT_DN_L]: 'Schalten L2',
  [BTN.SHIFT_UP_R]: '+ (rechts)', [BTN.SHIFT_DN_R]: 'Schalten R2',
  [BTN.POWERUP_L]: 'PowerUp L', [BTN.POWERUP_R]: 'PowerUp R',
  [BTN.ONOFF_L]: 'An/Aus L', [BTN.ONOFF_R]: 'An/Aus R',
};

/**
 * Dekodiert eine Notification vom Zwift-Async-Characteristic.
 * Rückgabe: { kind, pressed: Set<string> } – pressed enthält logische Tasten-IDs
 * ('plus', 'minus' für Click v1; Bitmasken als Zahl-Strings für v2/Ride).
 */
export function decodeZwiftNotification(bytes, state = { v1Plus: false, v1Minus: false }) {
  if (!bytes.length) return { kind: 'empty' };
  const op = bytes[0];
  if (op === ZWIFT_OP.IDLE) return { kind: 'idle' };
  if (op === ZWIFT_OP.BATTERY) {
    const f = safeFields(bytes);
    const lvl = f.find((x) => x.field === 2 && x.wire === 0);
    return { kind: 'battery', level: lvl ? lvl.value : bytes[2] };
  }
  if (op === ZWIFT_OP.CLICK_KEYPAD) {
    for (const f of safeFields(bytes)) {
      if (f.wire !== 0) continue;
      if (f.field === 1) state.v1Plus = f.value === 0;
      if (f.field === 2) state.v1Minus = f.value === 0;
    }
    const pressed = new Set();
    if (state.v1Plus) pressed.add('plus');
    if (state.v1Minus) pressed.add('minus');
    return { kind: 'click_v1', pressed };
  }
  if (op === ZWIFT_OP.RIDE_KEYPAD) {
    const map = safeFields(bytes).find((f) => f.field === 1 && f.wire === 0);
    if (!map) return { kind: 'ride', pressed: new Set() };
    const mask = ~map.value & RIDE_VALID_BITS;
    const pressed = new Set();
    for (let bit = 0; bit < 16; bit++) if (mask & (1 << bit)) pressed.add(String(1 << bit));
    return { kind: 'ride', pressed };
  }
  if (op === ZWIFT_OP.PLAY_KEYPAD) {
    // Zwift Play: 1 = Seite (0 rechts / 1 links), 2..5 Tasten, 7 Schalter, aktiv-low
    const f = safeFields(bytes);
    const get = (n) => f.find((x) => x.field === n && x.wire === 0)?.value;
    const right = get(1) === 0;
    const pressed = new Set();
    if (get(7) === 0) pressed.add(right ? String(BTN.SHIFT_UP_R) : String(BTN.SHIFT_UP_L));
    if (get(2) === 0) pressed.add(right ? String(BTN.Y) : String(BTN.UP));
    if (get(3) === 0) pressed.add(right ? String(BTN.Z) : String(BTN.LEFT));
    if (get(4) === 0) pressed.add(right ? String(BTN.A) : String(BTN.RIGHT));
    if (get(5) === 0) pressed.add(right ? String(BTN.B) : String(BTN.DOWN));
    return { kind: 'play', pressed, side: right ? 'R' : 'L' };
  }
  return { kind: 'other', op };
}

function safeFields(bytes) {
  try { return decodeFields(bytes, 1); } catch { return []; }
}

/** Standardbelegung: Taste -> Aktion */
export const DEFAULT_BINDINGS = {
  plus: 'shiftUp', // Click v1 +
  minus: 'shiftDown', // Click v1 −
  [String(BTN.SHIFT_UP_R)]: 'shiftUp', // Click v2 + (rechts)
  [String(BTN.SHIFT_UP_L)]: 'shiftDown', // Click v2 − (links)
  [String(BTN.SHIFT_DN_R)]: 'shiftUp',
  [String(BTN.SHIFT_DN_L)]: 'shiftDown',
  [String(BTN.B)]: 'shiftDown', // damit der rechte Puck allein reicht
  [String(BTN.Y)]: 'plus', // ERG +Watt / Steigung +
  [String(BTN.A)]: 'minus', // ERG −Watt / Steigung −
  [String(BTN.Z)]: 'toggleMode',
  [String(BTN.UP)]: 'plus',
  [String(BTN.DOWN)]: 'minus',
};

// ---------------------------------------------------------------------------
// Gänge & Physik
// ---------------------------------------------------------------------------
// 24 virtuelle Gänge (Übersetzungsverhältnis Kettenblatt/Ritzel), wie bei Zwift
export const GEAR_RATIOS = [
  0.75, 0.87, 0.99, 1.11, 1.23, 1.38, 1.53, 1.68,
  1.86, 2.04, 2.22, 2.40, 2.61, 2.82, 3.03, 3.24,
  3.49, 3.74, 3.99, 4.24, 4.54, 4.84, 5.14, 5.49,
];
export const DEFAULT_GEAR = 12; // 1-basiert

export const PHYS = {
  g: 9.81,
  rho: 1.225,
  crr: 0.004,
  cda: 0.32,
  wheelCirc: 2.105, // m (700x25c)
};

/** Fahrwiderstandskraft (N) bei Geschwindigkeit v (m/s) und Steigung (%) */
export function resistForce(vMs, gradePct, massKg, cda = PHYS.cda, crr = PHYS.crr) {
  const th = Math.atan(gradePct / 100);
  return massKg * PHYS.g * (Math.sin(th) + crr * Math.cos(th)) + 0.5 * PHYS.rho * cda * vMs * Math.abs(vMs);
}

/**
 * Simuliert die virtuelle Geschwindigkeit (wie Zwift): aus Leistung, Steigung, Masse.
 * Gibt neue Geschwindigkeit in m/s zurück.
 */
export function stepSpeed(vMs, powerW, gradePct, massKg, dt) {
  const v = Math.max(vMs, 0.5);
  const drive = powerW / v;
  const a = (drive - resistForce(vMs, gradePct, massKg)) / (massKg * 1.05);
  return Math.max(0, vMs + a * dt);
}

/**
 * Für Trainer ohne natives virtuelles Schalten: berechnet eine Ersatz-Steigung,
 * damit sich der Widerstand am Pedal wie im gewählten Gang anfühlt.
 *   virtualRatio: Übersetzung des virtuellen Gangs
 *   physicalRatio: echte Übersetzung am Trainer (z.B. 34/14)
 *   Annahme: der Trainer rechnet mit derselben Masse und ohne Luftwiderstand (cw=0).
 */
export function equivalentGrade({ virtualRatio, physicalRatio, roadGradePct, cadence, massKg }) {
  const rpm = cadence > 20 ? cadence : 80;
  const vVirt = (rpm / 60) * virtualRatio * PHYS.wheelCirc;
  const fVirt = resistForce(vVirt, roadGradePct, massKg);
  // Kraft am Rad des Trainers, damit die Leistung gleich bleibt:
  // P = fVirt*vVirt = fTrainer*vPhys  ->  fTrainer = fVirt * virtual/physical
  const fTrainer = fVirt * (virtualRatio / physicalRatio);
  const gradePct = (fTrainer / (massKg * PHYS.g) - PHYS.crr) * 100;
  return Math.max(-10, Math.min(20, gradePct));
}
