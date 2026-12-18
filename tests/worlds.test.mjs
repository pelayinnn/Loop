import test from 'node:test';
import assert from 'node:assert/strict';
import { getWorld, WORLD_LIST, worldAt } from '../js/worlds.js';
import { buildProfile, positionAt, haversine } from '../js/route.js';

for (const { id } of WORLD_LIST) {
  test(`Welt ${id}: Straßen über Wasser, Runden lückenlos, Steigungen fahrbar`, () => {
    const w = getWorld(id);
    for (const r of w.roads) for (const p of r.pts) assert.ok(w.height(...p) > 0.5, `${r.id} unter Wasser bei ${p}`);
    for (const rt of w.routes) {
      for (let i = 1; i < rt.ll.length; i++) assert.ok(haversine(rt.ll[i - 1], rt.ll[i]) < 40, `${rt.id}: Lücke bei ${i}`);
      const p = buildProfile(rt.ll, rt.ll.map(w.ele));
      for (let d = 40; d < p.total - 60; d += 20) {
        const g = positionAt(p, d + 60).ele - positionAt(p, d - 40).ele;
        assert.ok(Math.abs(g) < 18, `${rt.id}: ${g.toFixed(1)} % bei ${d} m`);
      }
      assert.ok(worldAt(rt.ll[0])?.id === id);
    }
    // es gibt flache und bergige Runden
    const gains = w.routes.map((r) => r.gainM / r.distKm);
    assert.ok(Math.min(...gains) < 6 && Math.max(...gains) > 12);
  });
}
test('Punkte außerhalb gehören zu keiner Welt', () => {
  assert.equal(worldAt([-5.65, 43.54]), null);
});
