import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { readTable } from '../js/engine/parse.js';
const FX = new URL('./fixtures/', import.meta.url).pathname;
async function* chunks(b, n = 1000) { for (let i = 0; i < b.length; i += n) yield b.subarray(i, i + n); }
const read = async (f, o = {}) => readTable(chunks(new Uint8Array(readFileSync(FX + f))), { name: f, maxCells: 1e8, zipMaxEntries: 2000, ...o });
let ok = 0;
for (const [f, check] of [
  ['pts.kml', r => { assert.equal(r.store.n, 2); assert.ok(r.store.headers.includes('pop')); }],
  ['pts.kmz', r => assert.equal(r.store.n, 2)],
  ['trace.gpx', r => assert.equal(r.store.n, 2)],
  ['liste.xml', r => { assert.equal(r.store.n, 3); assert.deepEqual(r.store.headers.slice(0, 2), ['dep', 'valeur']); }],
  ['acc.ods', r => assert.ok(r.store.n > 0)],
  // SQLite et GeoPackage passent par sql.js (WebAssembly) : vérifiés dans le navigateur (test Playwright)
  ...(process.env.SQLJS ? [['base.sqlite', r => { assert.equal(r.store.n, 3); assert.ok(r.store.headers.includes('valeur')); }],
  ['g.gpkg', r => { assert.equal(r.store.n, 2); const gi = r.store.headers.findIndex(h => /geom/.test(h)); const g = r.store.get(0, gi); assert.ok(g && Math.abs(g.coordinates[0] - 2.35) < 0.05, JSON.stringify(g)); }]] : []),
]) {
  try { const r = await read(f); check(r); console.log('✓', f, r.store.n, 'lignes', r.meta.format || ''); ok++; }
  catch (e) { console.log('✗', f, e.message); }
}
console.log(ok + ' format(s) lu(s)');
