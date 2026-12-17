import test from 'node:test';
import assert from 'node:assert/strict';
import { resample, buildProfile, positionAt, haversine, bearing } from '../js/route.js';

test('resample: Punkte alle 10 m', () => {
  const line = [[6.0, 45.0], [6.0, 45.01]]; // ~1112 m nach Norden
  const pts = resample(line, 10);
  assert.ok(Math.abs(pts.length - 113) <= 2, pts.length);
  assert.ok(Math.abs(haversine(pts[0], pts[1]) - 10) < 0.01);
});

test('Profil: konstante 8 % Steigung', () => {
  const pts = resample([[6.0, 45.0], [6.0, 45.01]], 10);
  const dist = [0];
  for (let i = 1; i < pts.length; i++) dist.push(dist[i - 1] + haversine(pts[i - 1], pts[i]));
  const ele = dist.map((d) => 100 + d * 0.08);
  const p = buildProfile(pts, ele);
  const mid = positionAt(p, p.total / 2);
  assert.ok(Math.abs(mid.grade - 8) < 0.2, mid.grade);
  assert.ok(Math.abs(p.gain - p.total * 0.08) < 10);
  assert.ok(Math.abs(mid.bearing - 0) < 1 || Math.abs(mid.bearing - 360) < 1);
});

test('bearing Osten', () => {
  assert.ok(Math.abs(bearing([6, 45], [6.01, 45]) - 90) < 0.1);
});
