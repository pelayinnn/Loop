import { test } from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { ride, rideGrade } = await import('../js/ride.js');
const { junctionOptions } = await import('../js/roam.js');

function profile(eleAt) {
  const points = []; const dist = []; const ele = []; const grade = [];
  for (let i = 0; i <= 200; i++) { const d = i * 10; points.push([6 + d / 80000, 45]); dist.push(d); ele.push(eleAt(d)); grade.push(0); }
  return { points, dist, ele, grade, total: 2000 };
}
test('kurzer 30-m-Buckel zählt kaum, lange Rampe voll', () => {
  ride.profile = profile((d) => (d > 500 && d < 530 ? 3 : 0)); // 10 % für 30 m, dann wieder runter
  ride.dist = 515;
  assert.ok(Math.abs(rideGrade()) < 3, 'Buckel: ' + rideGrade());
  ride.profile = profile((d) => d * 0.06); // 6 % durchgehend
  ride.dist = 1000;
  assert.ok(Math.abs(rideGrade() - 6) < 0.01);
  ride.profile = null;
});
test('mehrere Abzweige links sind alle wählbar', () => {
  const nodes = new Map([[1, [0, -0.001]], [2, [0, 0]], [3, [0, 0.001]], [4, [-0.001, 0]], [5, [-0.001, -0.0007]]]);
  const adj = new Map([[2, new Map([[1, 'a'], [3, 'b'], [4, 'c'], [5, 'd']])]]);
  const o = junctionOptions({ nodes, adj }, 1, 2);
  assert.equal(o.straight, 3);
  assert.equal(o.lefts.length, 2);
  assert.equal(o.left, 4);
});
