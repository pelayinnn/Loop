import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeVarint, zigzag, decodeFields, parseIndoorBikeData, ftms, zwiftHub,
  decodeZwiftNotification, BTN, equivalentGrade, GEAR_RATIOS,
} from '../js/protocol.js';

const hex = (a) => Array.from(a, (b) => b.toString(16).padStart(2, '0')).join(' ');

test('varint + zigzag', () => {
  assert.deepEqual(encodeVarint(24000), [0xc0, 0xbb, 0x01]);
  assert.equal(zigzag(-300), 599);
  assert.equal(zigzag(450), 900);
});

test('Zwift-Trainerbefehle entsprechen bekannten Mitschnitten', () => {
  // qdomyos-zwift init2: 04 2a 04 10 c0 bb 01 (Gang 2.40)
  assert.equal(hex(zwiftHub.gear(2.4)), '04 2a 04 10 c0 bb 01');
  // mit Gewichten (Rad 8.5 kg, Fahrer 72 kg)
  assert.equal(hex(zwiftHub.gear(2.4, 8.5, 72)), '04 2a 0a 10 c0 bb 01 20 d2 06 28 a0 38');
  // qdomyos init7: 04 22 02 10 00 (Steigung 0)
  assert.equal(hex(zwiftHub.incline(0)), '04 22 02 10 00');
  assert.equal(hex(zwiftHub.incline(-3)), '04 22 03 10 d7 04');
});

test('FTMS Befehle', () => {
  assert.deepEqual(ftms.targetPower(220), [0x05, 0xdc, 0x00]);
  assert.deepEqual(ftms.simulation(4.5, 0.004, 0.51), [0x11, 0, 0, 0xc2, 0x01, 0x28, 0x33]);
  assert.deepEqual(ftms.simulation(-3, 0.004, 0.51), [0x11, 0, 0, 0xd4, 0xfe, 0x28, 0x33]);
});

test('Indoor Bike Data', () => {
  // flags 0x0044: speed, cadence, power
  const b = new Uint8Array([0x44, 0x00, 0xc4, 0x09, 0xaa, 0x00, 0xc8, 0x00]);
  const r = parseIndoorBikeData(new DataView(b.buffer));
  assert.equal(r.speedKmh, 25);
  assert.equal(r.cadence, 85);
  assert.equal(r.power, 200);
});

test('Click v1', () => {
  const st = { v1Plus: false, v1Minus: false };
  let r = decodeZwiftNotification(new Uint8Array([0x37, 0x08, 0x00, 0x10, 0x01]), st);
  assert.deepEqual([...r.pressed], ['plus']);
  r = decodeZwiftNotification(new Uint8Array([0x37, 0x08, 0x01, 0x10, 0x00]), st);
  assert.deepEqual([...r.pressed], ['minus']);
  r = decodeZwiftNotification(new Uint8Array([0x37, 0x08, 0x01, 0x10, 0x01]), st);
  assert.equal(r.pressed.size, 0);
});

test('Click v2 / Ride (aktiv-low Bitmaske)', () => {
  const enc = (pressed) => {
    const v = (0xffffffff & ~pressed) >>> 0;
    return new Uint8Array([0x23, 0x08, ...encodeVarint(v)]);
  };
  let r = decodeZwiftNotification(enc(BTN.SHIFT_UP_R));
  assert.deepEqual([...r.pressed], [String(BTN.SHIFT_UP_R)]);
  r = decodeZwiftNotification(enc(BTN.SHIFT_UP_L | BTN.B));
  assert.deepEqual([...r.pressed].sort(), [String(BTN.B), String(BTN.SHIFT_UP_L)].sort());
  r = decodeZwiftNotification(enc(0));
  assert.equal(r.pressed.size, 0);
  assert.equal(decodeZwiftNotification(new Uint8Array([0x15])).kind, 'idle');
});

test('Ersatz-Steigung: schwererer Gang -> mehr Widerstand', () => {
  const base = { physicalRatio: 34 / 14, roadGradePct: 0, cadence: 85, massKg: 84 };
  const grades = GEAR_RATIOS.map((r) => equivalentGrade({ ...base, virtualRatio: r }));
  for (let i = 1; i < grades.length; i++) assert.ok(grades[i] >= grades[i - 1]);
  assert.ok(grades[0] < 0.5 && grades[23] > 3);
});
