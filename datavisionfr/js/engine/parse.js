// Lecture de tous les formats, en flux quand c'est possible (exécuté dans le worker).
// Résultat : { store (ColumnStore), meta } — toutes les lignes, sans échantillonnage.
import { unzipSync, readExcelFile, parquetReadObjects, parquetMetadataAsync, compressors, readShapefile } from '../../vendor/dv-libs.js';
import { lambert93ToWgs84 } from './georef.js';
import { ColumnStore } from './store.js';
import { CsvStream, uniqueHeaders, findHeaderRow } from './csvstream.js';
import { peek, collect, gunzipStream, zipEntryStream, decodeStream } from './sources.js';
import { kmlToGeojson, gpxToGeojson, xmlToRecords, odsSheets, parseXml } from './xml.js';
import { parseWkb } from './wkb.js';

export class ParseError extends Error { constructor(m, code, extra = {}) { super(m); this.code = code; Object.assign(this, extra); } }

export function sniff(b, name = '') {
  const low = name.toLowerCase();
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5)) return 'zip';
  if (b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b) return 'gzip';
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x41 && b[2] === 0x52 && b[3] === 0x31) return 'parquet';
  if (b.length >= 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return 'xls';
  if (b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'pdf';
  if (b.length >= 16 && String.fromCharCode(...b.subarray(0, 15)) === 'SQLite format 3') return 'sqlite';
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image';
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image';
  if (b.length >= 6 && b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf) return '7z';
  if (b.length >= 4 && b[0] === 0x52 && b[1] === 0x61 && b[2] === 0x72 && b[3] === 0x21) return 'rar';
  if (b.length >= 4 && b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x27 && b[3] === 0x0a) return 'shp';
  let i = 0; if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3;
  while (i < b.length && i < 4000 && (b[i] === 0x20 || b[i] === 0x0a || b[i] === 0x0d || b[i] === 0x09)) i++;
  const head = new TextDecoder('latin1').decode(b.subarray(i, i + 600)).toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<head')) return 'html';
  if (head.startsWith('<?xml') || head.startsWith('<')) {
    if (head.includes('<kml')) return 'kml';
    if (head.includes('<gpx')) return 'gpx';
    if (/<(wms_capabilities|wmt_ms_capabilities)/.test(head)) return 'wms-capabilities';
    if (/<(wfs:)?wfs_capabilities|<wfs_capabilities/.test(head)) return 'wfs-capabilities';
    if (head.includes('<svg')) return 'image';
    if (head.includes('<html')) return 'html';
    return 'xml';
  }
  if (b[i] === 0x7b || b[i] === 0x5b) {
    if (/\.(jsonl|ndjson)$/.test(low)) return 'jsonl';
    // JSON Lines : une ligne = un objet complet
    const t = new TextDecoder().decode(b.subarray(i, Math.min(b.length, i + 65536)));
    const lines = t.split('\n').filter(l => l.trim());
    if (lines.length > 2 && lines.slice(0, 2).every(l => { try { JSON.parse(l); return true; } catch { return false; } })) return 'jsonl';
    return 'json';
  }
  return 'text';
}

async function* once(bytes) { yield bytes; }

// ---------- Point d'entrée ----------
// chunks : itérable asynchrone d'Uint8Array. opts : { name, declared, entry, sheet, maxCells, zipMaxEntries, zipMaxCompressed, onRows }
export async function readTable(chunks, opts) {
  const meta = { declaredFormat: opts.declared || '', notes: [] };
  const res = await readInto(chunks, opts, meta, 0);
  if (res.meta.gz && res.meta.format && !/^g?zip/.test(res.meta.format)) res.meta.format = 'gz > ' + res.meta.format;
  return res;
}

async function readInto(chunks, opts, meta, depth) {
  const name = opts.name || '';
  let [head, stream] = await peek(chunks, 65536);
  if (!head.length) throw new ParseError('Fichier vide.', 'empty');
  let kind = sniff(head, name);
  if (kind === 'gzip') {
    meta.notes.push('Fichier compressé (gzip) décompressé à la volée.');
    stream = gunzipStream(stream);
    [head, stream] = await peek(stream, 65536);
    kind = sniff(head, name.replace(/\.gz$/i, ''));
    meta.gz = true;
  }
  meta.detectedFormat = kind;
  switch (kind) {
    case 'pdf': throw new ParseError('Document PDF : il est affiché en aperçu, mais ce n\'est pas un tableau de données.', 'document', { docKind: 'pdf' });
    case 'image': throw new ParseError('Image : affichée en aperçu.', 'document', { docKind: 'image' });
    case 'html': throw new ParseError('Le lien renvoie une page web, pas un fichier de données.', 'document', { docKind: 'html' });
    case '7z': case 'rar': throw new ParseError(`Archive ${kind === '7z' ? '7-Zip' : 'RAR'} : ce format de compression ne peut pas être ouvert dans un navigateur. Décompressez-la sur votre ordinateur puis choisissez le fichier obtenu.`, 'unsupported_format');
    case 'wms-capabilities': throw new ParseError('Description d\'un service cartographique WMS.', 'wms');
    case 'zip': return readZip(await collect(stream), opts, meta, depth);
    case 'parquet': return readParquet(await collect(stream), opts, meta);
    case 'xls': return fromMatrixSheets(await readXls(await collect(stream), meta), opts, meta);
    case 'sqlite': {
      const { readSqlite } = await import('./gpkg.js');
      const r = await readSqlite(await collect(stream), opts.sheet, meta);
      return fromRows(r.headers, r.rows, meta, opts);
    }
    case 'shp': {
      let gj; try { gj = await readShapefile(toAB(await collect(stream))); } catch (e) { throw new ParseError(`Shapefile illisible (${e.message || e}).`, 'invalid_shp'); }
      meta.format = 'shapefile (sans .dbf)';
      meta.notes.push('Fichier .shp seul : géométries sans attributs (le .dbf est un fichier séparé).');
      return fromGeojson(gj, meta, opts);
    }
    case 'kml': { meta.format = 'kml'; return fromGeojson(kmlToGeojson(await text(stream, meta)), meta, opts); }
    case 'gpx': { meta.format = 'gpx'; return fromGeojson(gpxToGeojson(await text(stream, meta)), meta, opts); }
    case 'wfs-capabilities': case 'xml': {
      const t = await text(stream, meta);
      if (/<(\w+:)?FeatureCollection/i.test(t.slice(0, 3000)) || /gml/i.test(t.slice(0, 2000))) meta.notes.push('Flux GML : les attributs sont lus, les géométries GML ne sont pas décodées dans cette version.');
      const r = xmlToRecords(t);
      if (!r) throw new ParseError('Document XML sans structure répétée exploitable sous forme de tableau.', 'xml_not_tabular');
      meta.format = 'xml'; meta.notes.push(`Chaque élément <${r.element}> devient une ligne.`);
      return fromRecords(r.records, meta, opts);
    }
    case 'jsonl': return readJsonl(stream, opts, meta);
    case 'json': {
      const t = await text(stream, meta);
      let data;
      try { data = JSON.parse(t); } catch { throw new ParseError('Le fichier JSON est invalide.', 'invalid_json'); }
      meta.format = 'json';
      if (data && data.type === 'FeatureCollection') return fromGeojson(data, meta, opts);
      if (data && data.type === 'Feature') return fromGeojson({ type: 'FeatureCollection', features: [data] }, meta, opts);
      const arr = findRecordArray(data);
      if (arr && arr.length && Array.isArray(arr[0])) return fromMatrix(arr, meta, opts);
      if (arr && arr.length && arr[0] && arr[0].type === 'Feature') return fromGeojson({ type: 'FeatureCollection', features: arr }, meta, opts);
      if (arr && arr.length) return fromRecords(arr, meta, opts);
      // JSON non tabulaire : chaque clé devient une ligne (aperçu structuré)
      if (data && typeof data === 'object') { meta.notes.push('JSON sans liste d\'enregistrements : présenté sous forme « clé / valeur ».'); return fromRecords(flattenToPairs(data), meta, opts); }
      throw new ParseError('Ce JSON ne contient pas de données exploitables.', 'json_not_tabular');
    }
    default: return readCsv(stream, opts, meta);
  }
}

const toAB = u => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
async function text(stream, meta) { let s = ''; for await (const t of decodeStream(stream, meta)) s += t; return s; }

function makeGuard(store, opts, meta) {
  let last = 0;
  return () => {
    if (store.n - last >= 50000) { last = store.n; opts.onRows?.(store.n); }
    if (opts.maxCells && store.cellCount() > opts.maxCells) {
      meta.truncatedRows = true; meta.memoryStop = true;
      meta.notes.push(`Lecture arrêtée à ${store.n.toLocaleString('fr-FR')} lignes : la mémoire disponible pour une page web est atteinte (limite de sécurité de ${(opts.maxCells / 1e6).toFixed(0)} millions de cellules).`);
      return false;
    }
    return true;
  };
}

// ---------- CSV / texte, en flux ----------
async function readCsv(stream, opts, meta) {
  meta.format = meta.format || 'csv';
  let store = null; let stop = false; let guard = null;
  const csv = new CsvStream({
    meta,
    onHeader: h => { store = new ColumnStore(h); guard = makeGuard(store, opts, meta); },
    onRow: r => { if (stop) return; store.push(r); if ((store.n & 1023) === 0 && !guard()) stop = true; },
  });
  for await (const t of decodeStream(stream, meta)) { csv.feed(t); if (stop) break; }
  if (!stop) csv.end();
  csv.finishNotes();
  if (!store || !store.headers.length) throw new ParseError('Aucune ligne lisible.', 'empty');
  if (store.headers.length === 1 && store.n > 0) meta.notes.push('Une seule colonne détectée : le séparateur n\'a peut-être pas été reconnu.');
  store.seal();
  return { store, meta };
}

async function readJsonl(stream, opts, meta) {
  meta.format = 'jsonl';
  const recs = []; let buf = ''; let bad = 0;
  for await (const t of decodeStream(stream, meta)) {
    buf += t; const lines = buf.split('\n'); buf = lines.pop();
    for (const l of lines) { if (!l.trim()) continue; try { recs.push(JSON.parse(l)); } catch { bad++; } }
  }
  if (buf.trim()) { try { recs.push(JSON.parse(buf)); } catch { bad++; } }
  if (bad) meta.notes.push(`${bad} ligne(s) JSON invalide(s) ignorée(s).`);
  return fromRecords(recs, meta, opts);
}

// ---------- Conversions vers le stockage ----------
function fromRows(headers, rows, meta, opts) {
  const store = new ColumnStore(uniqueHeaders(headers)); const guard = makeGuard(store, opts, meta);
  for (const r of rows) { store.push(r); if ((store.n & 1023) === 0 && !guard()) break; }
  store.seal();
  return { store, meta };
}
function fromMatrix(matrix, meta, opts) {
  if (!matrix.length) throw new ParseError('Aucune ligne lisible.', 'empty');
  const hi = findHeaderRow(matrix);
  if (hi > 0) meta.notes.push(`${hi} ligne(s) de titre ignorée(s) avant l'en-tête.`);
  const width = Math.max(...matrix.slice(hi, hi + 200).map(r => r.length));
  const headers = Array.from({ length: width }, (_, i) => matrix[hi][i]);
  const rows = [];
  for (let k = hi + 1; k < matrix.length; k++) {
    const r = matrix[k];
    if (!r.some(v => v !== null && v !== undefined && String(v).trim() !== '')) continue;
    rows.push(r.length === width ? r : Array.from({ length: width }, (_, i) => (r[i] === undefined ? null : r[i])));
  }
  return fromRows(headers, rows, meta, opts);
}
function fromMatrixSheets(sheets, opts, meta) {
  meta.sheets = sheets.map(s => ({ name: s.sheet, rows: s.data.length }));
  let chosen = opts.sheet ? sheets.find(s => s.sheet === opts.sheet) : null;
  if (!chosen) chosen = sheets.slice().sort((a, b) => b.data.length - a.data.length)[0];
  if (!chosen || !chosen.data.length) throw new ParseError('Classeur vide.', 'empty');
  meta.sheet = chosen.sheet;
  if (sheets.length > 1) meta.notes.push(`Classeur de ${sheets.length} feuilles : feuille « ${chosen.sheet} » analysée (modifiable).`);
  return fromMatrix(chosen.data, meta, opts);
}

function flatten(obj, prefix = '', out = {}, depth = 0) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 2 && !(v.type && v.coordinates)) flatten(v, key, out, depth + 1);
    else out[key] = Array.isArray(v) ? (v.every(x => typeof x !== 'object') ? v.join(', ') : JSON.stringify(v)) : v;
  }
  return out;
}
function flattenToPairs(o, prefix = '', out = []) {
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && out.length < 100000) flattenToPairs(v, key, out);
    else out.push({ cle: key, valeur: Array.isArray(v) ? JSON.stringify(v) : v });
  }
  return out;
}
function fromRecords(records, meta, opts, geometries) {
  const keys = new Map();
  for (const r of records) {
    if (r && typeof r === 'object' && !Array.isArray(r)) { for (const k of Object.keys(flatten(r))) if (!keys.has(k) && keys.size < 1000) keys.set(k, keys.size); }
    else if (!keys.has('valeur')) keys.set('valeur', keys.size);
  }
  const headers = [...keys.keys()];
  if (geometries) headers.push('__geometrie');
  const store = new ColumnStore(uniqueHeaders(headers)); const guard = makeGuard(store, opts, meta);
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const f = r && typeof r === 'object' && !Array.isArray(r) ? flatten(r) : { valeur: r };
    const row = headers.map(h => (f[h] === undefined ? null : f[h]));
    if (geometries) row[row.length - 1] = geometries[i] || null;
    store.push(row);
    if ((store.n & 1023) === 0 && !guard()) break;
  }
  store.seal();
  return { store, meta };
}
function findRecordArray(o, depth = 0) {
  if (Array.isArray(o)) return o;
  if (!o || typeof o !== 'object' || depth > 3) return null;
  for (const k of ['data', 'records', 'results', 'items', 'rows', 'features', 'values', 'resultats', 'donnees']) if (Array.isArray(o[k])) return o[k];
  for (const v of Object.values(o)) { const a = findRecordArray(v, depth + 1); if (a && a.length && typeof a[0] === 'object') return a; }
  return null;
}

// ---------- Géographie ----------
function mapCoords(c, fn) { return typeof c[0] === 'number' ? fn(c) : c.map(x => mapCoords(x, fn)); }
function reprojectGeometry(g) {
  if (!g) return g;
  if (g.type === 'GeometryCollection') return { ...g, geometries: g.geometries.map(reprojectGeometry) };
  return { ...g, coordinates: mapCoords(g.coordinates, ([x, y]) => { const p = lambert93ToWgs84(x, y); return [p.lon, p.lat]; }) };
}
function firstCoord(g) { if (g?.type === 'GeometryCollection') return firstCoord(g.geometries[0]); let c = g?.coordinates; while (Array.isArray(c) && Array.isArray(c[0])) c = c[0]; return c; }
function isLambert(samples) { return samples.length && samples.every(c => c[0] > 50000 && c[0] < 1300000 && c[1] > 6000000 && c[1] < 7200000); }

export function fromGeojson(gj, meta, opts) {
  let feats = gj.features || [];
  meta.format = meta.format && meta.format !== 'json' ? meta.format : 'geojson';
  const crs = JSON.stringify(gj.crs || '');
  const sample = feats.slice(0, 50).map(f => firstCoord(f.geometry)).filter(Boolean);
  const projected = sample.length && sample.every(c => Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90);
  let geoms = feats.map(f => f.geometry);
  if (/2154|RGF93.*Lambert|Lambert[-_ ]?93/i.test(crs) || (projected && isLambert(sample))) {
    geoms = geoms.map(reprojectGeometry);
    meta.notes.push('Coordonnées en Lambert 93 (EPSG:2154) converties en WGS84 pour l\'affichage.');
  } else if (projected) {
    meta.notes.push(`Système de coordonnées non pris en charge (${crs.slice(0, 80) || 'non déclaré'}) : les géométries ne seront pas affichées.`);
    meta.badProjection = true; geoms = null;
  }
  return fromRecords(feats.map(f => f.properties || {}), meta, opts, geoms);
}

// ---------- ZIP ----------
const ZIP_PRIORITY = ['geojson', 'csv', 'json', 'xlsx', 'ods', 'parquet', 'gpkg', 'kml', 'gpx', 'tsv', 'xls', 'jsonl', 'xml', 'txt', 'sqlite', 'db', 'gz', 'zip'];
const ZIP_DATA_EXT = ['csv', 'txt', 'tsv', 'json', 'geojson', 'jsonl', 'ndjson', 'xlsx', 'xls', 'ods', 'parquet', 'gz', 'gpkg', 'sqlite', 'db', 'kml', 'kmz', 'gpx', 'xml', 'zip'];
const STREAMABLE = ['csv', 'txt', 'tsv', 'jsonl', 'ndjson', 'gz'];

async function readZip(bytes, opts, meta, depth) {
  if (depth > 2) throw new ParseError('Archives imbriquées trop profondément.', 'zip_nested');
  const all = []; let count = 0;
  unzipSync(bytes, {
    filter: f => {
      count++;
      if (count > (opts.zipMaxEntries || 20000)) throw new ParseError('Archive ZIP contenant trop de fichiers.', 'zip_too_many');
      const clean = f.name.replace(/\\/g, '/');
      if (!clean.includes('__MACOSX') && !clean.endsWith('/')) all.push({ name: f.name, clean, size: f.originalSize });
      return false;
    },
  });
  const names = all.map(e => e.clean.toLowerCase());
  if (names.includes('xl/workbook.xml')) return fromMatrixSheets(await readXlsx(bytes, meta), opts, meta);
  if (names.includes('content.xml') && names.includes('mimetype')) {
    const files = unzipSync(bytes, { filter: f => f.name === 'content.xml' || f.name === 'mimetype' });
    const mt = new TextDecoder().decode(files.mimetype || new Uint8Array());
    if (/spreadsheet/.test(mt)) { meta.format = 'ods'; return fromMatrixSheets(odsSheets(new TextDecoder().decode(files['content.xml'])), opts, meta); }
    throw new ParseError('Document texte ou présentation OpenDocument : ce n\'est pas un tableau de données.', 'document', { docKind: 'office' });
  }
  if (names.includes('word/document.xml') || names.includes('ppt/presentation.xml')) throw new ParseError('Document Word ou PowerPoint : ce n\'est pas un tableau de données.', 'document', { docKind: 'office' });
  const byLower = new Map(all.map(e => [e.clean.toLowerCase(), e]));
  const candidates = [];
  for (const e of all) {
    const low = e.clean.toLowerCase(); const ext = low.split('.').pop();
    if (ext === 'shp') {
      const dbf = byLower.get(low.slice(0, -4) + '.dbf');
      candidates.push({ name: e.clean, raw: e.name, kind: 'shapefile', ok: true, size: e.size + (dbf?.size || 0), hasDbf: !!dbf });
    } else if (ZIP_DATA_EXT.includes(ext)) candidates.push({ name: e.clean, raw: e.name, kind: ext, ok: true, size: e.size });
  }
  meta.zipEntries = all.map(e => ({ name: e.clean, size: e.size }));
  meta.zipCandidates = candidates.map(({ raw, ...c }) => c);
  if (!candidates.length) {
    const others = all.slice(0, 8).map(e => e.clean).join(', ');
    throw new ParseError(`Archive ZIP sans fichier de données reconnu (${all.length} fichier(s) : ${others}${all.length > 8 ? '…' : ''}).`, 'zip_no_supported');
  }
  let pick = opts.entry ? candidates.find(c => c.name === opts.entry) : null;
  const rank = c => (c.kind === 'shapefile' ? -1 : ZIP_PRIORITY.indexOf(c.kind) < 0 ? 50 : ZIP_PRIORITY.indexOf(c.kind));
  if (!pick) pick = candidates.slice().sort((a, b) => rank(a) - rank(b) || (b.size || 0) - (a.size || 0))[0];
  meta.zipEntry = pick.name;
  if (candidates.length > 1) meta.notes.push(`Archive de ${candidates.length} fichiers de données : « ${pick.name} » analysé (modifiable).`);
  meta.format = undefined;
  const subOpts = { ...opts, name: pick.name, entry: undefined };
  if (pick.kind === 'shapefile') {
    const base = pick.name.slice(0, -4).toLowerCase();
    const wanted = new Set(all.filter(e => { const l = e.clean.toLowerCase(); return l === base + '.shp' || l === base + '.dbf' || l === base + '.prj' || l === base + '.cpg'; }).map(e => e.name));
    const raw = unzipSync(bytes, { filter: f => wanted.has(f.name) });
    const files = {}; for (const [k, v] of Object.entries(raw)) files[k.replace(/\\/g, '/')] = v;
    return readShapefileFiles(files, pick.name, meta, opts);
  }
  // fichier texte : décompression en flux (rien n'est jamais entièrement décompressé en mémoire)
  const sub = STREAMABLE.includes(pick.kind)
    ? await readInto(zipEntryStream(bytes, pick.raw), subOpts, meta, depth + 1)
    : await readInto(once(unzipSync(bytes, { filter: f => f.name === pick.raw })[pick.raw]), subOpts, meta, depth + 1);
  sub.meta.format = 'zip > ' + (sub.meta.format || pick.kind).replace(/^zip > /, '');
  return sub;
}

async function readShapefileFiles(files, shpName, meta, opts) {
  const base = shpName.slice(0, -4);
  const find = ext => Object.keys(files).find(n => n.toLowerCase() === (base + ext).toLowerCase());
  const prj = find('.prj') ? new TextDecoder().decode(files[find('.prj')]) : '';
  const cpg = find('.cpg') ? new TextDecoder().decode(files[find('.cpg')]).trim() : '';
  const enc = /utf-?8/i.test(cpg) ? 'utf-8' : (cpg ? 'windows-1252' : 'utf-8');
  let gj;
  try { gj = await readShapefile(toAB(files[shpName]), find('.dbf') ? toAB(files[find('.dbf')]) : undefined, { encoding: enc }); }
  catch (e) { throw new ParseError(`Shapefile illisible (${e.message || e}).`, 'invalid_shp'); }
  meta.format = 'shapefile';
  if (!find('.dbf')) meta.notes.push('Fichier .dbf absent : géométries sans attributs.');
  if (!prj) meta.notes.push('Fichier .prj absent : système de coordonnées supposé d\'après les valeurs.');
  if (/Lambert_Conformal_Conic/i.test(prj) && /RGF|2154|Lambert_93|Lambert 93/i.test(prj)) gj.crs = { properties: { name: 'EPSG:2154' } };
  return fromGeojson(gj, meta, opts);
}

// ---------- Tableurs ----------
async function readXlsx(bytes, meta) {
  meta.format = 'xlsx';
  try { return await readExcelFile(toAB(bytes)); }
  catch (e) { throw new ParseError(`Classeur Excel illisible (${e.message || e}).`, 'invalid_xlsx'); }
}
let sheetjs = null;
async function readXls(bytes, meta) {
  meta.format = 'xls';
  try { if (!sheetjs) sheetjs = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs'); }
  catch { throw new ParseError('Ancien format Excel (.xls) : le module de lecture n\'a pas pu être chargé (cdn.sheetjs.com inaccessible).', 'module_unavailable'); }
  const wb = sheetjs.read(bytes, { type: 'array', cellDates: true });
  return wb.SheetNames.map(n => ({ sheet: n, data: sheetjs.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }) }));
}

// ---------- Parquet (lu par blocs, toutes les lignes) ----------
async function readParquet(bytes, opts, meta) {
  meta.format = 'parquet';
  const file = toAB(bytes);
  const md = await parquetMetadataAsync(file);
  const total = Number(md.num_rows);
  const names = md.schema.slice(1).filter(s => !s.num_children).map(s => s.name);
  let geoCols = []; let geoCrsLambert = false;
  try {
    const kv = (md.key_value_metadata || []).find(x => x.key === 'geo');
    if (kv) { const g = JSON.parse(kv.value); geoCols = Object.keys(g.columns || {}); geoCrsLambert = /2154/.test(JSON.stringify(g)); }
  } catch { /* */ }
  let headers = null; let store = null; let guard = null;
  const step = 100000;
  for (let start = 0; start < total; start += step) {
    const objs = await parquetReadObjects({ file, compressors, rowStart: start, rowEnd: Math.min(total, start + step) });
    if (!headers) {
      headers = objs.length ? Object.keys(objs[0]) : names;
      const hs = headers.map(h => (geoCols.includes(h) ? '__geometrie' : h));
      store = new ColumnStore(uniqueHeaders(hs)); guard = makeGuard(store, opts, meta);
      if (geoCols.length) meta.notes.push(`Colonne géométrique GeoParquet « ${geoCols[0]} » décodée${geoCrsLambert ? ' (Lambert 93 converti en WGS84)' : ''}.`);
    }
    let stop = false;
    for (const o of objs) {
      store.push(headers.map(h => {
        let v = o[h];
        if (typeof v === 'bigint') v = Number(v);
        if (v instanceof Uint8Array) {
          if (geoCols.includes(h)) { try { let g = parseWkb(v); if (geoCrsLambert) g = reprojectGeometry(g); return g; } catch { return null; } }
          return null;
        }
        if (v && typeof v === 'object' && !(v instanceof Date) && geoCols.includes(h) && v.type) return v;
        return v;
      }));
      if ((store.n & 1023) === 0 && !guard()) { stop = true; break; }
    }
    opts.onRows?.(store.n);
    if (stop) break;
  }
  if (!store) throw new ParseError('Fichier Parquet vide.', 'empty');
  store.seal();
  return { store, meta };
}

export { parseXml };
