import test from 'node:test';
import assert from 'node:assert/strict';
import { createGraph, addToGraph, junctionOptions } from '../js/roam.js';

// Kreuzung: Süden (1) -> Mitte (2), Abzweige nach Westen (3), Norden (4), Osten (5)
const d = 0.001;
const way = (id, nodes, pts) => ({ type: 'way', id, nodes, geometry: pts.map(([lon, lat]) => ({ lon, lat })), tags: { name: 'W' + id } });
const els = [
  way(1, [1, 2, 4], [[6, 45 - d], [6, 45], [6, 45 + d]]),
  way(2, [3, 2, 5], [[6 - d, 45], [6, 45], [6 + d, 45]]),
];

test('Kreuzung: links/geradeaus/rechts von Süden kommend', () => {
  const g = createGraph();
  addToGraph(g, els);
  const o = junctionOptions(g, 1, 2);
  assert.equal(o.straight, 4);
  assert.equal(o.left, 3);
  assert.equal(o.right, 5);
  assert.equal(o.auto, 4);
});

test('T-Kreuzung ohne geradeaus: auto nimmt die geringste Abweichung', () => {
  const g = createGraph();
  addToGraph(g, [way(1, [1, 2], [[6, 45 - d], [6, 45]]), els[1]]);
  const o = junctionOptions(g, 1, 2);
  assert.equal(o.straight, undefined);
  assert.equal(o.left, 3);
  assert.equal(o.right, 5);
  assert.ok(o.auto === 3 || o.auto === 5);
});
