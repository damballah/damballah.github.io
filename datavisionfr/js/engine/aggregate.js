// Moteur de requêtes en mémoire : filtres, regroupements, agrégations, données cartographiques.
// Fonctions pures sur un « dataset » : { headers, rows, profile, geo (GeoRef), shapes? }.
import { parseNumber, parseDate, parseGeoPoint, isMissing } from './detect.js';
import { lambert93ToWgs84, inFrance, pointInGeometry } from './georef.js';

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

function colProfile(ds, idx) { return ds.profile.columns[idx]; }

// Conversion d'une colonne : une seule conversion par valeur distincte, puis report sur toutes les lignes.
function perCode(ds, idx, fn) {
  const C = ds.store.cols[idx]; const conv = new Float64Array(C.values.length);
  for (let c = 0; c < C.values.length; c++) conv[c] = c === 0 ? NaN : fn(C.values[c]);
  const n = ds.store.n; const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = conv[C.codes.get(i)];
  return out;
}

export function numCol(ds, idx) {
  ds._num ||= {};
  if (ds._num[idx]) return ds._num[idx];
  const fmt = colProfile(ds, idx)?.numberFormat;
  return (ds._num[idx] = perCode(ds, idx, v => { const x = parseNumber(v, fmt); return x === null ? NaN : x; }));
}

export function timeCol(ds, idx) {
  ds._time ||= {};
  if (ds._time[idx]) return ds._time[idx];
  const p = colProfile(ds, idx);
  return (ds._time[idx] = perCode(ds, idx, v => {
    if (p.semantic === 'year') { const y = parseNumber(v); return y === null ? NaN : Date.UTC(y, 0, 1); }
    const t = parseDate(v, p.dateFormat); return t === null ? NaN : t;
  }));
}

function strVal(v) {
  if (isMissing(v)) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v).trim();
}

// ---------- Territoires ----------
// Renvoie, pour chaque ligne, le code du territoire au niveau demandé (ou null).
export function territoryKeys(ds, cand, level) {
  ds._terr ||= {};
  const key = `${cand.kind}:${cand.idx.join(',')}:${level}`;
  if (ds._terr[key]) return ds._terr[key];
  const g = ds.geo; const n = ds.store.n; const out = new Array(n).fill(null);
  const memo = new Map();
  const viaCommune = c => (level === 'com' ? c : level === 'dep' ? g.communeToDep(c) : g.communeToReg(c));
  const viaDep = d => (level === 'dep' ? d : level === 'reg' ? g.depToReg(d) : null);
  const i0 = cand.idx[0];
  for (let i = 0; i < n; i++) {
    const raw = ds.store.get(i, i0);
    let code = null;
    if (['com', 'dep', 'reg', 'depname', 'regname', 'postal'].includes(cand.kind)) {
      const s = strVal(raw); if (s === null) continue;
      const mk = s;
      if (memo.has(mk)) { out[i] = memo.get(mk); continue; }
      if (cand.kind === 'com') { const r = g.normCom(s); code = r ? viaCommune(r.code) : null; }
      else if (cand.kind === 'postal') { const c = g.postalToCommune(s); code = c ? viaCommune(c) : null; }
      else if (cand.kind === 'dep') { const d = g.normDep(s); code = d ? viaDep(d) : null; }
      else if (cand.kind === 'depname') { const d = g.depFromName(s); code = d ? viaDep(d) : null; }
      else if (cand.kind === 'reg') { code = level === 'reg' ? g.normReg(s) : null; }
      else if (cand.kind === 'regname') { code = level === 'reg' ? g.regFromName(s) : null; }
      memo.set(mk, code); out[i] = code;
    } else {
      const p = pointOf(ds, cand, i);
      if (p && ds.shapes) out[i] = locate(ds.shapes, level, p.lon, p.lat);
    }
  }
  return (ds._terr[key] = out);
}

export function levelsFor(cand) {
  return ({ com: ['dep', 'reg', 'com'], postal: ['dep', 'reg', 'com'], dep: ['dep', 'reg'], depname: ['dep', 'reg'], reg: ['reg'], regname: ['reg'], latlon: ['dep', 'reg'], lambert: ['dep', 'reg'], geopoint: ['dep', 'reg'] })[cand.kind] || [];
}

export function pointOf(ds, cand, i) {
  const r = { [cand.idx[0]]: ds.store.get(i, cand.idx[0]) }; if (cand.idx[1] !== undefined) r[cand.idx[1]] = ds.store.get(i, cand.idx[1]);
  if (cand.kind === 'latlon') {
    const pa = colProfile(ds, cand.idx[0]), pb = colProfile(ds, cand.idx[1]);
    const lat = parseNumber(r[cand.idx[0]], pa?.numberFormat), lon = parseNumber(r[cand.idx[1]], pb?.numberFormat);
    return lat === null || lon === null ? null : { lat, lon };
  }
  if (cand.kind === 'lambert') {
    const x = parseNumber(r[cand.idx[0]]), y = parseNumber(r[cand.idx[1]]);
    return x === null || y === null ? null : lambert93ToWgs84(x, y);
  }
  if (cand.kind === 'geopoint') return parseGeoPoint(r[cand.idx[0]]);
  return null;
}

// Index spatial simple (boîtes englobantes) des départements et régions.
export function buildShapes(depGeo, regGeo) {
  const prep = fc => fc.features.map(f => ({ code: f.properties.code, geom: f.geometry, bbox: bboxOf(f.geometry) }));
  return { dep: prep(depGeo), reg: prep(regGeo) };
}
function bboxOf(g) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  const walk = x => { if (typeof x[0] === 'number') { a = Math.min(a, x[0]); b = Math.min(b, x[1]); c = Math.max(c, x[0]); d = Math.max(d, x[1]); } else x.forEach(walk); };
  walk(g.coordinates); return [a, b, c, d];
}
function locate(shapes, level, lon, lat) {
  const list = shapes[level === 'reg' ? 'reg' : 'dep']; if (!list) return null;
  for (const s of list) { const [a, b, c, d] = s.bbox; if (lon < a || lon > c || lat < b || lat > d) continue; if (pointInGeometry(lon, lat, s.geom)) return s.code; }
  return null;
}

// ---------- Filtres ----------
export function applyFilters(ds, filters = []) {
  const n = ds.store.n;
  if (!filters.length) { const all = new Uint32Array(n); for (let i = 0; i < n; i++) all[i] = i; return all; }
  const tests = filters.map(f => makeTest(ds, f));
  const out = [];
  outer: for (let i = 0; i < n; i++) { for (const t of tests) if (!t(i)) continue outer; out.push(i); }
  return Uint32Array.from(out);
}

function makeTest(ds, f) {
  if (f.op === 'territory') {
    const cand = ds.profile.geo.candidates.find(c => c.kind === f.cand.kind && c.idx.join() === f.cand.idx.join()) || f.cand;
    const keys = territoryKeys(ds, cand, f.level);
    const set = new Set([].concat(f.code));
    return i => set.has(keys[i]);
  }
  const idx = ds.headers.indexOf(f.col); if (idx < 0) return () => true;
  const p = colProfile(ds, idx);
  const numeric = p && (p.physical === 'integer' || p.physical === 'decimal');
  const isTime = p && (p.physical === 'date' || p.physical === 'datetime');
  const C = ds.store.cols[idx];
  // le test est évalué une fois par valeur distincte, puis appliqué ligne à ligne via les numéros
  const byCode = pred => { const ok = new Uint8Array(C.values.length); for (let c = 0; c < C.values.length; c++) ok[c] = pred(c === 0 ? null : C.values[c]) ? 1 : 0; return i => ok[C.codes.get(i)] === 1; };
  switch (f.op) {
    case 'isnull': return byCode(v => v === null || isMissing(v));
    case 'notnull': return byCode(v => v !== null && !isMissing(v));
    case 'eq': { const v = String(f.value).trim().toLowerCase(); return byCode(x => { const s = strVal(x); return s !== null && s.toLowerCase() === v; }); }
    case 'neq': { const v = String(f.value).trim().toLowerCase(); return byCode(x => { const s = strVal(x); return s === null || s.toLowerCase() !== v; }); }
    case 'in': { const set = new Set([].concat(f.value).map(x => String(x).trim().toLowerCase())); return byCode(x => { const s = strVal(x); return s !== null && set.has(s.toLowerCase()); }); }
    case 'contains': { const v = String(f.value).toLowerCase(); return byCode(x => { const s = strVal(x); return s !== null && s.toLowerCase().includes(v); }); }
    case 'gt': case 'lt': {
      const st = !!f.strict;
      const cmp = d => (f.op === 'gt' ? (st ? d > 0 : d >= 0) : (st ? d < 0 : d <= 0));
      if (numeric) { const col = numCol(ds, idx); const v = parseNumber(f.value, 'fr') ?? parseNumber(f.value); return i => cmp(col[i] - v); }
      if (isTime) { const col = timeCol(ds, idx); const v = parseDate(f.value) ?? Date.parse(f.value); return i => cmp(col[i] - v); }
      const v = String(f.value); return byCode(x => { const s = strVal(x); return s !== null && cmp(collator.compare(s, v)); });
    }
    default: return () => true;
  }
}

// ---------- Agrégation ----------
function reducer(agg) {
  switch (agg) {
    case 'sum': return { init: () => ({ s: 0, n: 0 }), add: (a, x) => { a.s += x; a.n++; }, out: a => (a.n ? a.s : null) };
    case 'avg': return { init: () => ({ s: 0, n: 0 }), add: (a, x) => { a.s += x; a.n++; }, out: a => (a.n ? a.s / a.n : null) };
    case 'min': return { init: () => ({ m: Infinity, n: 0 }), add: (a, x) => { if (x < a.m) a.m = x; a.n++; }, out: a => (a.n ? a.m : null) };
    case 'max': return { init: () => ({ m: -Infinity, n: 0 }), add: (a, x) => { if (x > a.m) a.m = x; a.n++; }, out: a => (a.n ? a.m : null) };
    case 'median': return { init: () => ({ v: [] }), add: (a, x) => a.v.push(x), out: a => { if (!a.v.length) return null; a.v.sort((p, q) => p - q); const m = a.v.length >> 1; return a.v.length % 2 ? a.v[m] : (a.v[m - 1] + a.v[m]) / 2; } };
    default: return { init: () => ({ n: 0 }), add: a => { a.n++; }, out: a => a.n }; // count
  }
}

export function timeGrain(ds, idx, rowsIdx) {
  const p = colProfile(ds, idx);
  if (p.semantic === 'year') return 'year';
  const t = timeCol(ds, idx); let mn = Infinity, mx = -Infinity; const days = new Set();
  for (const i of rowsIdx) { const x = t[i]; if (!Number.isNaN(x)) { if (x < mn) mn = x; if (x > mx) mx = x; if (days.size < 5000) days.add(Math.floor(x / 864e5)); } }
  const spanDays = (mx - mn) / 864e5;
  if (spanDays > 365 * 4) return 'year';
  if (spanDays > 120 || days.size > 400) return 'month';
  return 'day';
}
function timeLabel(t, grain) {
  const d = new Date(t); const y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, '0'), dd = String(d.getUTCDate()).padStart(2, '0');
  return grain === 'year' ? String(y) : grain === 'month' ? `${y}-${m}` : `${y}-${m}-${dd}`;
}

function keyFn(ds, key, rowsIdx) {
  if (!key) return () => '';
  if (key.kind === 'time') {
    const idx = ds.headers.indexOf(key.col); const t = timeCol(ds, idx);
    const grain = key.grain && key.grain !== 'auto' ? key.grain : timeGrain(ds, idx, rowsIdx);
    key.resolvedGrain = grain;
    return i => (Number.isNaN(t[i]) ? null : timeLabel(t[i], grain));
  }
  if (key.kind === 'territory') {
    const keys = territoryKeys(ds, key.cand, key.level);
    return i => keys[i];
  }
  if (key.kind === 'bin') {
    const idx = ds.headers.indexOf(key.col); const v = numCol(ds, idx);
    return i => (Number.isNaN(v[i]) ? null : String(v[i]));
  }
  const idx = ds.headers.indexOf(key.col);
  const C = ds.store.cols[idx]; const sv = C.values.map((v, c) => (c === 0 ? null : strVal(v)));
  return i => sv[C.codes.get(i)];
}

export function groupBy(ds, spec) {
  const rowsIdx = applyFilters(ds, spec.filters);
  const kf = keyFn(ds, spec.key, rowsIdx);
  const kf2 = spec.key2 ? keyFn(ds, spec.key2, rowsIdx) : null;
  const mIdx = spec.measure ? ds.headers.indexOf(spec.measure) : -1;
  const vals = mIdx >= 0 ? numCol(ds, mIdx) : null;
  const agg = mIdx >= 0 ? (spec.agg || 'sum') : 'count';
  const R = reducer(agg);
  const groups = new Map();
  let noKey = 0, noMeasure = 0, used = 0;
  for (const i of rowsIdx) {
    const k = kf(i); if (k === null || k === undefined || k === '') { noKey++; continue; }
    const k2 = kf2 ? kf2(i) : ''; if (kf2 && (k2 === null || k2 === '')) { noKey++; continue; }
    let x = 1;
    if (vals) { x = vals[i]; if (Number.isNaN(x)) { noMeasure++; continue; } }
    used++;
    let g = groups.get(k); if (!g) { g = { acc: R.init(), sub: new Map(), total: R.init() }; groups.set(k, g); }
    R.add(g.total, x);
    if (kf2) { let s = g.sub.get(k2); if (!s) { s = R.init(); g.sub.set(k2, s); } R.add(s, x); }
  }
  let entries = [...groups.entries()].map(([k, g]) => ({ key: k, value: R.out(g.total), sub: g.sub }));
  const sortByKey = spec.key?.kind === 'time' || spec.sort === 'key' || spec.key?.kind === 'bin';
  if (sortByKey) entries.sort((a, b) => collator.compare(a.key, b.key));
  else entries.sort((a, b) => (spec.sort === 'asc' ? a.value - b.value : b.value - a.value));
  let others = null;
  const topN = spec.topN || 0;
  if (topN && !sortByKey && entries.length > topN) {
    const rest = entries.slice(topN); entries = entries.slice(0, topN);
    others = { groups: rest.length };
    if (agg === 'sum' || agg === 'count') others.value = rest.reduce((a, e) => a + (e.value || 0), 0);
  }
  let seriesNames = null;
  if (kf2) {
    const tot = new Map();
    for (const e of entries) for (const [k2, a] of e.sub) tot.set(k2, (tot.get(k2) || 0) + Math.abs(R.out(a) || 0));
    seriesNames = [...tot.entries()].sort((a, b) => b[1] - a[1]).slice(0, spec.maxSeries || 8).map(x => x[0]);
  }
  const series = kf2
    ? seriesNames.map(s => ({ name: s, data: entries.map(e => { const a = e.sub.get(s); return a ? R.out(a) : null; }) }))
    : [{ name: spec.measure ? `${aggLabel(agg)} de ${spec.measure}` : 'Nombre de lignes', data: entries.map(e => e.value) }];
  return {
    categories: entries.map(e => e.key),
    series,
    others,
    meta: { agg, grain: spec.key?.resolvedGrain, totalRows: ds.store.n, filteredRows: rowsIdx.length, usedRows: used, excludedNoKey: noKey, excludedNoMeasure: noMeasure, groups: groups.size, seriesTruncated: kf2 ? Math.max(0, new Set([...groups.values()].flatMap(g => [...g.sub.keys()])).size - seriesNames.length) : 0 },
  };
}

export function aggLabel(a) { return ({ sum: 'Somme', avg: 'Moyenne', min: 'Minimum', max: 'Maximum', median: 'Médiane', count: 'Nombre' })[a] || a; }

export function histogram(ds, spec) {
  const rowsIdx = applyFilters(ds, spec.filters);
  const idx = ds.headers.indexOf(spec.col); const v = numCol(ds, idx);
  const xs = []; for (const i of rowsIdx) if (!Number.isNaN(v[i])) xs.push(v[i]);
  if (!xs.length) return { bins: [], meta: { usedRows: 0, filteredRows: rowsIdx.length } };
  xs.sort((a, b) => a - b);
  const n = xs.length, min = xs[0], max = xs[n - 1];
  const iqr = xs[Math.floor(0.75 * (n - 1))] - xs[Math.floor(0.25 * (n - 1))];
  let k = iqr > 0 ? Math.ceil((max - min) / (2 * iqr / Math.cbrt(n))) : Math.ceil(Math.log2(n) + 1);
  k = Math.max(5, Math.min(spec.bins || 40, k || 10));
  if (min === max) return { bins: [{ from: min, to: max, count: n }], meta: { usedRows: n, filteredRows: rowsIdx.length } };
  const w = (max - min) / k; const counts = new Array(k).fill(0);
  for (const x of xs) counts[Math.min(k - 1, Math.floor((x - min) / w))]++;
  const q = p => xs[Math.min(n - 1, Math.floor(p * (n - 1)))];
  return { bins: counts.map((c, i) => ({ from: min + i * w, to: min + (i + 1) * w, count: c })), box: { min, q1: q(0.25), median: q(0.5), q3: q(0.75), max }, meta: { usedRows: n, filteredRows: rowsIdx.length, excluded: rowsIdx.length - n } };
}

export function scatter(ds, spec) {
  const rowsIdx = applyFilters(ds, spec.filters);
  const xi = ds.headers.indexOf(spec.x), yi = ds.headers.indexOf(spec.y);
  const X = numCol(ds, xi), Y = numCol(ds, yi);
  const pts = []; let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, n = 0;
  for (const i of rowsIdx) { const x = X[i], y = Y[i]; if (Number.isNaN(x) || Number.isNaN(y)) continue; pts.push([x, y, i]); n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; }
  const r = n > 2 ? (n * sxy - sx * sy) / Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy)) : null;
  const max = spec.max || 5000; let sample = pts;
  if (pts.length > max) { const step = pts.length / max; sample = Array.from({ length: max }, (_, k) => pts[Math.floor(k * step)]); }
  return { points: sample, meta: { usedRows: n, shown: sample.length, filteredRows: rowsIdx.length, correlation: Number.isFinite(r) ? r : null } };
}

export function geoAggregate(ds, spec) {
  const rowsIdx = applyFilters(ds, spec.filters);
  const keys = territoryKeys(ds, spec.cand, spec.level);
  const mIdx = spec.measure ? ds.headers.indexOf(spec.measure) : -1;
  const vals = mIdx >= 0 ? numCol(ds, mIdx) : null;
  const agg = mIdx >= 0 ? (spec.agg || 'sum') : 'count';
  const R = reducer(agg); const groups = new Map(); const unmatched = new Map();
  let matched = 0, noMeasure = 0, nullKey = 0;
  const raw0 = spec.cand.idx[0];
  for (const i of rowsIdx) {
    const k = keys[i];
    if (k === null) {
      const rv = ['latlon', 'lambert', 'geopoint'].includes(spec.cand.kind) ? '(coordonnées hors territoire ou invalides)' : strVal(ds.store.get(i, raw0));
      if (rv === null) nullKey++; else unmatched.set(rv, (unmatched.get(rv) || 0) + 1);
      continue;
    }
    let x = 1; if (vals) { x = vals[i]; if (Number.isNaN(x)) { noMeasure++; continue; } }
    matched++;
    let g = groups.get(k); if (!g) { g = { a: R.init(), rows: 0 }; groups.set(k, g); }
    R.add(g.a, x); g.rows++;
  }
  const unmatchedRows = [...unmatched.values()].reduce((a, b) => a + b, 0);
  const data = [...groups.entries()].map(([code, g]) => {
    const o = { code, label: ds.geo.label(spec.level, code), value: R.out(g.a), rows: g.rows };
    if (spec.level === 'com') { const c = ds.geo.communes.get(code); if (c && c.lat !== null) { o.lat = c.lat; o.lon = c.lon; } }
    return o;
  });
  data.sort((a, b) => b.value - a.value);
  return {
    level: spec.level, data, agg,
    meta: {
      filteredRows: rowsIdx.length, matchedRows: matched, unmatchedRows, missingKeyRows: nullKey, excludedNoMeasure: noMeasure,
      matchRate: rowsIdx.length - nullKey ? matched / Math.max(1, rowsIdx.length - nullKey - noMeasure) : 0,
      unmatchedTop: [...unmatched.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([value, count]) => ({ value, count })),
      territories: data.length,
    },
  };
}

export function points(ds, spec) {
  const rowsIdx = applyFilters(ds, spec.filters);
  const mIdx = spec.measure ? ds.headers.indexOf(spec.measure) : -1;
  const vals = mIdx >= 0 ? numCol(ds, mIdx) : null;
  const labelIdx = spec.labelCol ? ds.headers.indexOf(spec.labelCol) : -1;
  const feats = []; let invalid = 0, outside = 0;
  for (const i of rowsIdx) {
    const p = pointOf(ds, spec.cand, i);
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) { invalid++; continue; }
    if (!inFrance(p.lat, p.lon)) outside++;
    const props = { r: i };
    if (vals && !Number.isNaN(vals[i])) props.v = vals[i];
    if (labelIdx >= 0) props.l = strVal(ds.store.get(i, labelIdx));
    feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [round6(p.lon), round6(p.lat)] }, properties: props });
  }
  const valid = feats.length; let shown = feats;
  const max = spec.max || 60000;
  if (feats.length > max) { const step = feats.length / max; shown = Array.from({ length: max }, (_, k) => feats[Math.floor(k * step)]); }
  return { geojson: { type: 'FeatureCollection', features: shown }, meta: { filteredRows: rowsIdx.length, valid, invalid, outsideFrance: outside, shown: shown.length } };
}
function round6(x) { return Math.round(x * 1e6) / 1e6; }

export function features(ds, spec) {
  const rowsIdx = applyFilters(ds, spec.filters);
  const idx = spec.cand.idx[0];
  const mIdx = spec.measure ? ds.headers.indexOf(spec.measure) : -1;
  const vals = mIdx >= 0 ? numCol(ds, mIdx) : null;
  const feats = []; let invalid = 0;
  for (const i of rowsIdx) {
    let g = ds.store.get(i, idx);
    if (typeof g === 'string') g = parseGeometryText(g);
    if (!g || !g.type) { invalid++; continue; }
    const props = { r: i }; if (vals && !Number.isNaN(vals[i])) props.v = vals[i];
    feats.push({ type: 'Feature', geometry: g, properties: props });
    if (feats.length >= (spec.max || 25000)) break;
  }
  return { geojson: { type: 'FeatureCollection', features: feats }, meta: { filteredRows: rowsIdx.length, valid: feats.length, invalid, truncated: feats.length >= (spec.max || 25000) } };
}

export function parseGeometryText(s) {
  s = s.trim();
  if (s.startsWith('{')) { try { const o = JSON.parse(s); return o.type === 'Feature' ? o.geometry : o; } catch { return null; } }
  const m = s.match(/^(MULTI)?(POINT|LINESTRING|POLYGON)\s*(.*)$/i); if (!m) return null;
  const body = m[3].trim();
  const nums = str => str.trim().split(/\s*,\s*/).map(p => p.trim().split(/\s+/).slice(0, 2).map(Number));
  const groups = str => { const out = []; let depth = 0, start = -1; for (let i = 0; i < str.length; i++) { if (str[i] === '(') { if (depth === 0) start = i + 1; depth++; } else if (str[i] === ')') { depth--; if (depth === 0) out.push(str.slice(start, i)); } } return out; };
  const type = (m[1] ? 'Multi' : '') + ({ POINT: 'Point', LINESTRING: 'LineString', POLYGON: 'Polygon' })[m[2].toUpperCase()];
  try {
    const inner = groups(body)[0] ?? '';
    if (type === 'Point') return { type, coordinates: nums(inner)[0] };
    if (type === 'LineString') return { type, coordinates: nums(inner) };
    if (type === 'Polygon') return { type, coordinates: groups(inner).map(nums) };
    if (type === 'MultiPoint') return { type, coordinates: inner.includes('(') ? groups(inner).map(x => nums(x)[0]) : nums(inner) };
    if (type === 'MultiLineString') return { type, coordinates: groups(inner).map(nums) };
    if (type === 'MultiPolygon') return { type, coordinates: groups(inner).map(p => groups(p).map(nums)) };
  } catch { return null; }
  return null;
}

export function page(ds, spec) {
  let idx = applyFilters(ds, spec.filters);
  if (spec.search) {
    const q = spec.search.toLowerCase();
    // recherche évaluée une fois par valeur distincte de chaque colonne
    const hits = ds.store.cols.map(C => { const ok = new Uint8Array(C.values.length); C.values.forEach((v, c) => { ok[c] = c > 0 && v !== null && typeof v !== 'object' && String(v).toLowerCase().includes(q) ? 1 : 0; }); return ok; });
    idx = idx.filter(i => ds.store.cols.some((C, j) => hits[j][C.codes.get(i)] === 1));
  }
  if (spec.sort?.col) {
    const c = ds.headers.indexOf(spec.sort.col); const p = colProfile(ds, c); const dir = spec.sort.dir === 'desc' ? -1 : 1;
    const arr = Array.from(idx);
    if (p && (p.physical === 'integer' || p.physical === 'decimal')) { const v = numCol(ds, c); arr.sort((a, b) => { const x = v[a], y = v[b]; if (Number.isNaN(x)) return 1; if (Number.isNaN(y)) return -1; return (x - y) * dir; }); }
    else if (p && (p.physical === 'date' || p.physical === 'datetime')) { const v = timeCol(ds, c); arr.sort((a, b) => { const x = v[a], y = v[b]; if (Number.isNaN(x)) return 1; if (Number.isNaN(y)) return -1; return (x - y) * dir; }); }
    else {
      // tri des valeurs distinctes une seule fois, puis tri des lignes par rang
      const C = ds.store.cols[c]; const order = C.values.map((v, k) => k).filter(k => k > 0).sort((a, b) => collator.compare(strVal(C.values[a]) ?? '', strVal(C.values[b]) ?? ''));
      const rank = new Uint32Array(C.values.length); order.forEach((k, r) => { rank[k] = r + 1; });
      arr.sort((a, b) => { const x = rank[C.codes.get(a)], y = rank[C.codes.get(b)]; if (!x) return 1; if (!y) return -1; return (x - y) * dir; });
    }
    idx = arr;
  }
  const size = Math.min(500, spec.size || 50); const pg = Math.max(1, spec.page || 1);
  const slice = Array.from(idx).slice((pg - 1) * size, pg * size);
  const geomCol = ds.headers.indexOf('__geometrie');
  return {
    rows: slice.map(i => ds.store.row(i).map((v, j) => (j === geomCol && v ? `[${v.type}]` : v instanceof Date ? v.toISOString().slice(0, 10) : v))),
    rowIndex: slice, total: idx.length, page: pg, size,
  };
}

export function exportRows(ds, spec) {
  let idx = applyFilters(ds, spec.filters);
  const cols = (spec.columns?.length ? spec.columns : ds.headers).filter(c => c !== '__geometrie');
  const ci = cols.map(c => ds.headers.indexOf(c));
  const rows = Array.from(idx).map(i => ci.map(j => { const v = ds.store.get(i, j); return v instanceof Date ? v.toISOString().slice(0, 10) : v; }));
  return { headers: cols, rows };
}

export function summary(ds, spec) {
  const rowsIdx = applyFilters(ds, spec.filters);
  const out = { filteredRows: rowsIdx.length, totalRows: ds.store.n, measures: {} };
  for (const m of spec.measures || []) {
    const v = numCol(ds, ds.headers.indexOf(m)); let s = 0, n = 0, mn = Infinity, mx = -Infinity;
    for (const i of rowsIdx) { const x = v[i]; if (Number.isNaN(x)) continue; s += x; n++; if (x < mn) mn = x; if (x > mx) mx = x; }
    out.measures[m] = { sum: s, count: n, mean: n ? s / n : null, min: n ? mn : null, max: n ? mx : null, missing: rowsIdx.length - n };
  }
  return out;
}

export function row(ds, spec) {
  const r = spec.i < ds.store.n ? ds.store.row(spec.i) : null;
  return { headers: ds.headers, row: r ? r.map(v => (v instanceof Date ? v.toISOString().slice(0, 10) : v && typeof v === 'object' ? `[${v.type || 'objet'}]` : v)) : null };
}
