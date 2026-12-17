import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../js/store.js';

test('summarize: Zeit, Distanz, Leistung, Höhenmeter', () => {
  const s = Array.from({ length: 60 }, (_, i) => ({ t: i * 1000, dist: (i + 1) * 8, power: 200, cad: 90, hr: i < 30 ? 0 : 140, speed: 8, ele: 100 + i * 0.5 }));
  const m = summarize(s);
  assert.equal(m.movingS, 60);
  assert.equal(m.distM, 480);
  assert.equal(m.avgW, 200);
  assert.equal(m.np, 200);
  assert.equal(m.kJ, 12);
  assert.equal(m.avgHr, 140);
  assert.equal(m.elevGainM, 30);
  assert.equal(m.avgKmh, 28.8);
});
test('summarize: leer', () => { assert.equal(summarize([]).movingS, 0); });
