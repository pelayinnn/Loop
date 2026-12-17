import test from 'node:test';
import assert from 'node:assert/strict';
import { createGraph, addLine, nodeAt, junctionOptions, clipLine } from '../js/roam.js';

const d = 0.001;
test('Kreuzung: links/geradeaus/rechts von Süden kommend', () => {
  const g = createGraph();
  addLine(g, [[6, 45 - d], [6, 45], [6, 45 + d]], 'N-S');
  addLine(g, [[6 - d, 45], [6.0000004, 45.0000003], [6 + d, 45]], 'W-O'); // fast gleicher Punkt -> zusammengelegt
  const S = nodeAt(g, [6, 45 - d]); const M = nodeAt(g, [6, 45]);
  const N = nodeAt(g, [6, 45 + d]); const W = nodeAt(g, [6 - d, 45]); const O = nodeAt(g, [6 + d, 45]);
  assert.equal(g.adj.get(M).size, 4);
  const o = junctionOptions(g, S, M);
  assert.equal(o.straight, N);
  assert.equal(o.left, W);
  assert.equal(o.right, O);
  assert.equal(o.auto, N);
});

test('clipLine schneidet exakt am Rand', () => {
  const parts = clipLine([[-100, 2048], [4196, 2048]], 4096);
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0], [[0, 2048], [4096, 2048]]);
  const two = clipLine([[100, 100], [100, -50], [200, -50], [200, 100]], 4096);
  assert.equal(two.length, 2);
});

test('Kreisverkehr: geradeaus = gegenüberliegende Ausfahrt, Ring wird mitgefahren', () => {
  const g = createGraph();
  const r = 0.0003; const kx = Math.cos(45 * Math.PI / 180);
  const ringPts = [];
  for (let i = 0; i <= 12; i++) { const a = (i % 12) / 12 * 2 * Math.PI; ringPts.push([6 + r * Math.cos(a) / kx, 45 + r * Math.sin(a)]); }
  addLine(g, ringPts, { label: 'Straße', cls: 'minor', name: '', ring: true });
  // Arme bei 0° (O), 90° (N), 180° (W), 270° (S)
  const arm = (i, dx, dy) => addLine(g, [ringPts[i], [ringPts[i][0] + dx / kx, ringPts[i][1] + dy]], 'minor');
  arm(0, d, 0); arm(3, 0, d); arm(6, -d, 0); arm(9, 0, -d);
  const S = nodeAt(g, [ringPts[9][0], ringPts[9][1] - d]);
  const entry = nodeAt(g, ringPts[9]);
  const o = junctionOptions(g, S, entry);
  assert.ok(o.roundabout);
  const end = (p) => nodeAt(g, p);
  assert.equal(o.straight, end([ringPts[3][0], ringPts[3][1] + d]));
  assert.equal(o.right, end([ringPts[0][0] + d / kx, ringPts[0][1]]));
  assert.equal(o.left, end([ringPts[6][0] - d / kx, ringPts[6][1]]));
  assert.equal(o.auto, o.straight);
  // gegen den Uhrzeigersinn: zur rechten Ausfahrt nur ein kurzer Weg
  assert.ok(o.ring.get(o.right).length < o.ring.get(o.straight).length);
  assert.ok(o.ring.get(o.straight).length < o.ring.get(o.left).length);
});

test('Ohne Abbiegen: auf der Straße mit gleichem Namen bleiben', () => {
  const g = createGraph();
  const nm = (name) => ({ label: 'Straße', cls: 'minor', name, ring: false });
  addLine(g, [[6, 45 - d], [6, 45]], nm('Calle Mayor'));
  addLine(g, [[6, 45], [6, 45 + d]], nm('Calle Nueva')); // geradeaus, anderer Name
  addLine(g, [[6, 45], [6 - d, 45 + d * 0.4]], nm('Calle Mayor')); // Hauptstraße knickt links ab
  const o = junctionOptions(g, nodeAt(g, [6, 45 - d]), nodeAt(g, [6, 45]));
  assert.equal(o.straight, nodeAt(g, [6, 45 + d]));
  assert.equal(o.auto, nodeAt(g, [6 - d, 45 + d * 0.4]));
});

test('Ohne Abbiegen: auf der Hauptstraße bleiben statt in kleine Straße', () => {
  const g = createGraph();
  const ed = (cls) => ({ label: cls, cls, name: '', ring: false, ramp: false });
  addLine(g, [[6, 45 - d], [6, 45]], ed('trunk'));
  addLine(g, [[6, 45], [6 + d * 0.5, 45 + d]], ed('trunk')); // Hauptstraße biegt leicht rechts (~35°)
  addLine(g, [[6, 45], [6 - d * 0.05, 45 + d]], ed('minor')); // kleine Straße fast geradeaus
  const o = junctionOptions(g, nodeAt(g, [6, 45 - d]), nodeAt(g, [6, 45]));
  assert.equal(o.auto, nodeAt(g, [6 + d * 0.5, 45 + d]));
});
