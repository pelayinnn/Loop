import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTcx } from '../js/export.js';

test('TCX enthält GPS, Watt, Trittfrequenz', () => {
  const t0 = Date.UTC(2026, 11, 17, 9, 0, 0);
  const s = [0, 1, 2].map((i) => ({ t: t0 + i * 1000, lat: 45 + i * 1e-4, lon: 6, ele: 700 + i, dist: i * 8, power: 200, cad: 85, hr: 140, speed: 8 }));
  const x = buildTcx(s, 'Test & Co');
  assert.match(x, /<LatitudeDegrees>45.0001000<\/LatitudeDegrees>/);
  assert.match(x, /<ns3:Watts>200<\/ns3:Watts>/);
  assert.match(x, /<TotalTimeSeconds>2<\/TotalTimeSeconds>/);
  assert.match(x, /Test &amp; Co/);
});
