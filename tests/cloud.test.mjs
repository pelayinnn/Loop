import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSync, toRemote, fromRemote } from '../js/cloud.js';

test('planSync: hoch, runter, gelöscht', () => {
  const local = [{ id: 'a' }, { id: 'b', syncedAt: 1 }, { id: 'c', syncedAt: 1 }];
  const remote = [{ id: 'b' }, { id: 'c', deleted: true }, { id: 'd' }, { id: 'e', deleted: true }];
  const p = planSync(local, remote);
  assert.deepEqual(p.upload.map((a) => a.id), ['a']);
  assert.deepEqual(p.download, ['d']);
  assert.deepEqual(p.removeLocal, ['c']);
});
test('toRemote/fromRemote: hin und zurück', () => {
  const a = { id: 'x', name: 'Fahrt', start: 1700000000000, end: 1700000600000, place: 'Gijón', startLngLat: [-5.6, 43.5], summary: { distM: 1000 }, samples: [{ t: 1 }] };
  const b = fromRemote(toRemote(a), 'p1');
  assert.equal(b.start, a.start); assert.equal(b.end, a.end); assert.deepEqual(b.startLngLat, a.startLngLat);
  assert.deepEqual(b.summary, a.summary); assert.equal(b.profileId, 'p1'); assert.equal(b.place, 'Gijón');
});
