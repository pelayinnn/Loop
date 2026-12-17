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
