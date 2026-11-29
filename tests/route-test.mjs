import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const out = await build({ entryPoints: ['src/app/survey/route.ts'], bundle: true, write: false, format: 'esm', outfile: 'r.mjs', logLevel: 'silent' });
const file = path.join(mkdtempSync(path.join(tmpdir(), 'route-')), 'r.mjs');
writeFileSync(file, out.outputFiles[0].text);
const { findRoute, reachable } = await import(pathToFileURL(file));
const place = (id, lat, lng) => ({ id, name: id, lat, lng });
const pts = (c) => c.map(([lat, lng], i) => ({ seq: i + 1, segment: 1, lat, lng }));
const trail = (id, modes, points, ends, extra = {}) => ({
  trail: { id, name: id, modes, status: 'confirmed', geometry: 'g', connections: ends.flatMap(([t, seq, mode]) => {
    const p = places.find((x) => x.id === t);
    return (mode ? [mode] : modes).map((m) => ({ at: seq, mode: m, target: 'place', targetId: t, lat: p.lat, lng: p.lng, targetVertex: 0, targetGeometry: '' }));
  }), ...extra },
  points,
});
const places = [place('A', 31.0, 34.0), place('B', 31.001, 34.0), place('C', 31.002, 34.0), place('D', 31.01, 34.01), place('E', 31.003, 34.0)];
const t1 = trail('t1', ['walk', 'vehicle'], pts([[31.0, 34.0], [31.0005, 34.0], [31.001, 34.0]]), [['A', 1], ['B', 3]]);
const t2 = trail('t2', ['walk'], pts([[31.001, 34.0], [31.0015, 34.0], [31.002, 34.0]]), [['B', 1], ['C', 3]]);
const trails = [t1, t2];
let r = findRoute(places, trails, 'A', 'B', 'vehicle');
assert.ok(r.ok); assert.ok(r.meters > 100 && r.meters < 130);
r = findRoute(places, trails, 'A', 'C', 'walk');
assert.ok(r.ok); assert.deepEqual(r.trails, ['t1', 't2']); assert.ok(r.meters > 200 && r.meters < 240);
r = findRoute(places, trails, 'A', 'C', 'vehicle');
assert.deepEqual(r, { ok: false, reason: 'destination' }); // t2 is walk-only
r = findRoute(places, trails, 'A', 'D', 'walk');
assert.deepEqual(r, { ok: false, reason: 'destination' }); // D has no recorded connection
r = findRoute(places, trails, 'A', 'A', 'walk');
assert.deepEqual(r, { ok: false, reason: 'same' });
// disconnected: two trails with connected places but no join between them
const t3 = trail('t3', ['walk'], pts([[31.003, 34.0], [31.0031, 34.0]]), [['E', 1], ['D', 2]]);
r = findRoute(places, [t1, t3], 'A', 'D', 'walk');
assert.deepEqual(r, { ok: false, reason: 'disconnected' });
// draft trails and unsuitable modes are never used
const draft = { ...t1, trail: { ...t1.trail, status: 'draft' } };
assert.equal(findRoute(places, [draft, t2], 'A', 'C', 'walk').ok, false);
const unsuit = { ...t1, trail: { ...t1.trail, unsuitableModes: ['vehicle'] } };
assert.equal(findRoute(places, [unsuit], 'A', 'B', 'vehicle').ok, false);
// stale connection (place moved) is ignored
const moved = places.map((p) => (p.id === 'B' ? { ...p, lat: 31.0011 } : p));
assert.equal(findRoute(moved, [t1], 'A', 'B', 'walk').ok, false);
// trail-to-trail join
const t4 = trail('t4', ['walk'], pts([[31.001, 34.0], [31.0015, 34.0], [31.002, 34.0]]), [['C', 3]]);
t4.trail.connections.push({ at: 1, mode: 'walk', target: 'trail', targetId: 't1', lat: 31.001, lng: 34.0, targetVertex: 3, targetGeometry: 'g' });
r = findRoute(places, [t1, t4], 'A', 'C', 'walk');
assert.ok(r.ok, 'trail join');
assert.deepEqual([...reachable(places, trails, 'vehicle')].sort(), ['A', 'B']);
console.log('PASS route tests');
// my-location origin: never part of the confirmed graph. A fresh precise fix near a confirmed trail point
// only picks where the confirmed route starts; the gap is reported separately and not counted.
const NOW = 1_000_000;
const here = (lat, lng, extra = {}) => ({ lat, lng, accuracy: 8, at: NOW - 2000, ...extra });
r = findRoute(places, trails, 'here', 'C', 'walk', here(31.0005 + 0.00008, 34.0), NOW);
assert.ok(r.ok); assert.ok(r.startGap > 5 && r.startGap < 12);
assert.ok(r.meters > 150 && r.meters < 185, 'distance counts confirmed trail only, not the gap');
assert.equal(r.access.length, 2); assert.deepEqual(r.points[0], r.access[1]);
// near but unconnected: 47 m from the trail -> no route, no connector
r = findRoute(places, trails, 'here', 'C', 'walk', here(31.0005, 34.0006), NOW);
assert.equal(r.ok, false); assert.equal(r.reason, 'offtrail'); assert.ok(r.nearest > 30);
// weak, missing accuracy
assert.deepEqual(findRoute(places, trails, 'here', 'C', 'walk', here(31.0005, 34.0, { accuracy: 80 }), NOW), { ok: false, reason: 'weak' });
assert.deepEqual(findRoute(places, trails, 'here', 'C', 'walk', here(31.0005, 34.0, { accuracy: null }), NOW), { ok: false, reason: 'weak' });
// stale / missing / future timestamps are rejected even when precise and on the trail
assert.deepEqual(findRoute(places, trails, 'here', 'C', 'walk', here(31.0005, 34.0, { at: NOW - 60000 }), NOW), { ok: false, reason: 'stale' });
assert.deepEqual(findRoute(places, trails, 'here', 'C', 'walk', here(31.0005, 34.0, { at: undefined }), NOW), { ok: false, reason: 'stale' });
assert.deepEqual(findRoute(places, trails, 'here', 'C', 'walk', here(31.0005, 34.0, { at: NOW + 30000 }), NOW), { ok: false, reason: 'stale' });
// vehicle never starts from a GPS position (no driving across an unverified gap), even on a vehicle trail
assert.deepEqual(findRoute(places, trails, 'here', 'B', 'vehicle', here(31.0005, 34.0), NOW), { ok: false, reason: 'vehicle' });
assert.equal(findRoute(places, trails, 'here', 'C', 'walk', null, NOW).ok, false);
console.log('PASS my-location route');
