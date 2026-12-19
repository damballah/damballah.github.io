import fs from 'node:fs';
import assert from 'node:assert/strict';
import { GeoRef, lambert93ToWgs84 } from '../js/engine/georef.js';
import { readTable } from '../js/engine/parse.js';
import { profileTable } from '../js/engine/detect.js';
import { recommend } from '../js/engine/recommend.js';
import * as Q from '../js/engine/aggregate.js';

const D = new URL('../data/geo/', import.meta.url).pathname;
const geo = new GeoRef(JSON.parse(fs.readFileSync(D + 'referentiel.json')));
const shapes = Q.buildShapes(JSON.parse(fs.readFileSync(D + 'departements.geojson')), JSON.parse(fs.readFileSync(D + 'regions.geojson')));
let pass = 0; const t = (name, fn) => Promise.resolve().then(fn).then(() => { pass++; console.log('✓', name); }, e => { console.log('✗', name, '\n  ', e.message); process.exitCode = 1; });
const enc = s => new TextEncoder().encode(s);
const latin1 = s => Uint8Array.from([...s].map(c => c.charCodeAt(0)));
const limits = { maxCells: 3e8, zipMaxEntries: 2000 };
// découpe en petits morceaux pour éprouver la lecture en flux
async function* chunked(bytes, size = 777) { for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size); }
const parseBytes = (bytes, o = {}) => readTable(chunked(bytes, o.chunk || 777), { ...limits, ...o });
async function load(bytes, name = 'f.csv', o = {}) {
  const r = await parseBytes(bytes, { name, ...o }); const p = profileTable(r.store, geo);
  const t = { headers: r.store.headers, rows: Array.from({ length: Math.min(r.store.n, 1000) }, (_, i) => r.store.row(i)), meta: r.meta, n: r.store.n };
  return { t, p, ds: { headers: r.store.headers, store: r.store, profile: p, geo, shapes } };
}
const col = (p, n) => p.columns.find(c => c.name === n);

await t('Lambert93 → WGS84 (Notre-Dame de Paris)', () => {
  const p = lambert93ToWgs84(652469, 6861681);
  assert.ok(Math.abs(p.lat - 48.853) < 0.01 && Math.abs(p.lon - 2.349) < 0.01, JSON.stringify(p));
});
await t('Normalisation des codes', () => {
  assert.equal(geo.normDep('1'), '01'); assert.equal(geo.normDep('2a'), '2A'); assert.equal(geo.normDep('971'), '971'); assert.equal(geo.normDep('99'), null);
  assert.equal(geo.normCom('1001').code, '01001'); assert.equal(geo.normCom('59350').code, '59350'); assert.equal(geo.normCom('ABCDE'), null);
  assert.equal(geo.depFromName('Côtes-d’Armor'), '22'); assert.equal(geo.regFromName('Hauts-de-France'), '32');
});
await t('CSV français : séparateur ;, décimales à virgule, Latin-1, lignes de titre', async () => {
  const csv = 'Tableau 1 - Population\n\nCode département;Département;Année;Population;Taux de chômage (%)\n' +
    ['59;Nord;2020;2 604 361;10,2', '62;Pas-de-Calais;2020;1 465 278;9,8', '02;Aisne;2020;531 345;11,5', '59;Nord;2021;2 608 346;9,1', '62;Pas-de-Calais;2021;1 461 257;8,9', '02;Aisne;2021;527 468;10,4', '2A;Corse-du-Sud;2021;160 814;7,1', '971;Guadeloupe;2021;383 559;18,4'].join('\n');
  const { t: tb, p } = await load(latin1(csv.replace('é', '\u00e9')));
  assert.equal(tb.meta.delimiter, ';'); assert.ok(tb.meta.notes.some(n => /titre/.test(n)));
  assert.equal(tb.n, 8);
  assert.equal(col(p, 'Code département').semantic, 'department_code');
  assert.equal(col(p, 'Département').semantic, 'department_name');
  assert.equal(col(p, 'Année').semantic, 'year');
  assert.equal(col(p, 'Population').semantic, 'measure'); assert.equal(col(p, 'Population').stats.max, 2608346);
  assert.equal(col(p, 'Taux de chômage (%)').numberFormat, 'fr'); assert.equal(col(p, 'Taux de chômage (%)').stats.max, 18.4);
  const recs = recommend(p);
  const map = recs.find(r => r.kind === 'map'); assert.ok(map, 'carte recommandée'); assert.equal(map.params.cand.kind, 'dep');
  const tx = recs.find(r => r.params?.measure === 'Taux de chômage (%)'); if (tx) assert.equal(tx.params.agg, 'avg');
});
await t('Agrégations : série temporelle, carte départementale, filtre territorial', async () => {
  const csv = 'dep;annee;population\n59;2020;100\n59;2021;110\n62;2020;50\n62;2021;55\n99;2021;7\n;2021;3\n';
  const { p, ds } = await load(enc(csv));
  assert.equal(col(p, 'dep').semantic, 'department_code', JSON.stringify(col(p, 'dep')));
  const g = Q.groupBy(ds, { key: { kind: 'time', col: 'annee', grain: 'auto' }, measure: 'population', agg: 'sum' });
  assert.deepEqual(g.categories, ['2020', '2021']); assert.deepEqual(g.series[0].data, [150, 175]);
  const cand = p.geo.usable[0]; assert.equal(cand.kind, 'dep');
  const m = Q.geoAggregate(ds, { cand, level: 'dep', measure: 'population', agg: 'sum' });
  assert.equal(m.data.find(d => d.code === '59').value, 210); assert.equal(m.meta.unmatchedRows, 1); assert.equal(m.meta.missingKeyRows, 1);
  const reg = Q.geoAggregate(ds, { cand, level: 'reg', measure: 'population', agg: 'sum' });
  assert.equal(reg.data[0].code, '32'); assert.equal(reg.data[0].value, 315);
  const f = Q.groupBy(ds, { key: { kind: 'category', col: 'annee' }, measure: 'population', agg: 'sum', filters: [{ op: 'territory', cand, level: 'dep', code: '62' }] });
  assert.equal(f.meta.filteredRows, 2);
});
await t('Codes commune INSEE (avec zéros initiaux) et anciens codes', async () => {
  const csv = 'code_insee,valeur\n01001,1\n59350,2\n75056,3\n13055,4\n2A004,5\n97411,6\n59298,7\n';
  const { p, ds } = await load(enc(csv));
  assert.equal(col(p, 'code_insee').semantic, 'commune_code');
  const cand = p.geo.usable[0];
  const m = Q.geoAggregate(ds, { cand, level: 'dep', measure: 'valeur', agg: 'sum' });
  assert.equal(m.data.find(d => d.code === '59').value, 9, 'ancien code 59298 (Lomme) rattaché à Lille');
  assert.equal(m.meta.matchRate, 1);
});
await t('Coordonnées GPS → points et agrégation départementale', async () => {
  const csv = 'nom,latitude,longitude,places\nA,50.6292,3.0573,10\nB,48.8566,2.3522,20\nC,43.2965,5.3698,30\nD,0,0,5\n';
  const { p, ds } = await load(enc(csv));
  const cand = p.geo.usable.find(c => c.kind === 'latlon'); assert.ok(cand, 'couple lat/lon');
  const pts = Q.points(ds, { cand }); assert.equal(pts.meta.valid, 4); assert.equal(pts.meta.outsideFrance, 1);
  const m = Q.geoAggregate(ds, { cand, level: 'dep', measure: 'places', agg: 'sum' });
  assert.equal(m.data.find(d => d.code === '59').value, 10); assert.equal(m.data.find(d => d.code === '75').value, 20);
});
await t('JSON imbriqué et GeoJSON', async () => {
  const j = JSON.stringify({ meta: { n: 2 }, data: [{ a: 1, b: { c: 'x' } }, { a: 2, b: { c: 'y' } }] });
  const { t: tb } = await load(enc(j), 'f.json'); assert.deepEqual(tb.headers, ['a', 'b.c']);
  const gj = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { n: 'p' }, geometry: { type: 'Point', coordinates: [2.35, 48.85] } }] });
  const r = await load(enc(gj), 'f.geojson'); assert.equal(r.p.columns.find(c => c.name === '__geometrie').semantic, 'geometry');
  const f = Q.features(r.ds, { cand: r.p.geo.usable[0] }); assert.equal(f.geojson.features.length, 1);
});
await t('Garde-fous : HTML, PDF, ZIP piégé', async () => {
  await assert.rejects(parseBytes(enc('<!DOCTYPE html><html></html>')), /page web/);
  await assert.rejects(parseBytes(enc('%PDF-1.4 ...')), /PDF/);
  const { zipSync } = await import('../vendor/dv-libs.js');
  const ok = zipSync({ 'notice.pdf': enc('lire'), 'data/x.csv': enc('a,b\n1,2\n3,4\n') });
  const r = await parseBytes(ok); assert.equal(r.meta.zipEntry, 'data/x.csv'); assert.equal(r.store.n, 2);
  const stop = await parseBytes(enc('a,b\n' + '1,2\n'.repeat(5000)), { maxCells: 2048 }); assert.ok(stop.meta.memoryStop, 'garde-fou mémoire signalé');
});
await t('Valeur absente ≠ zéro ; secret statistique signalé', async () => {
  const { p } = await load(enc('cat,v\na,0\nb,\nc,s\nd,4\n'));
  const v = col(p, 'v'); assert.equal(v.missing, 2); assert.equal(v.masked, 1); assert.equal(v.stats.count, 2); assert.equal(v.stats.zeros, 1);
});
await t('Identifiants exclus des mesures', async () => {
  const rows = Array.from({ length: 60 }, (_, i) => `${1000 + i},${i % 3},${(i * 7) % 13}`).join('\n');
  const { p } = await load(enc('id,groupe,montant\n' + rows));
  assert.equal(col(p, 'id').semantic, 'identifier');
  assert.equal(col(p, 'montant').semantic, 'measure');
});
await t('Grand CSV (200 000 lignes) : lecture complète et profilage < 6 s', async () => {
  const lines = ['code_commune;annee;valeur'];
  const codes = [...geo.communes.keys()];
  for (let i = 0; i < 200000; i++) lines.push(`${codes[i % codes.length]};${2000 + (i % 20)};${(i % 997) / 10}`);
  const t0 = Date.now(); const { p, ds, t: tb } = await load(enc(lines.join('\n')), 'g.csv', { chunk: 65536 }); const t1 = Date.now();
  assert.equal(tb.n, 200000);
  const m = Q.geoAggregate(ds, { cand: p.geo.usable[0], level: 'dep', measure: 'valeur', agg: 'sum' }); const t2 = Date.now();
  console.log(`    lecture+profil ${t1 - t0} ms, carte ${t2 - t1} ms, rapprochement ${Math.round(m.meta.matchRate * 100)} %`);
  assert.ok(t1 - t0 < 6000);
});
console.log(`\n${pass} test(s) réussi(s)`);
