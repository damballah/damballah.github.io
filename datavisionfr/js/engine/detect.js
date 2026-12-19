// Profilage et détection sémantique des colonnes.
// Entrée : { headers: string[], rows: any[][] } — valeurs brutes (texte le plus souvent).
// Sortie : un profil normalisé (types physiques, types sémantiques, scores de confiance, statistiques).
import { normText, inFrance, lambert93ToWgs84 } from './georef.js';

export const ENGINE_VERSION = 'moteur-1.0.0';

const MISSING = new Set(['', 'na', 'n/a', 'n.a.', 'null', 'none', 'nan', '#n/a', 'nd', 'n.d.', 'nc', 'n.c.', '-', '--', 'undefined']);
const MASKED = new Set(['s', 'secret', 'ss', 'c', 'confidentiel']); // secret statistique : manquant mais signalé à part

export function isMissing(v) {
  if (v === null || v === undefined) return true;
  if (typeof v === 'number') return Number.isNaN(v);
  if (typeof v !== 'string') return false;
  const s = v.trim().toLowerCase();
  return MISSING.has(s) || MASKED.has(s);
}
function isMasked(v) { return typeof v === 'string' && MASKED.has(v.trim().toLowerCase()); }

// ---------- Nombres ----------
const RE_EN = /^[-+]?(\d+\.\d+|\d+\.|\.\d+)([eE][-+]?\d+)?$/;
const RE_EN_THOUS = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/;
const RE_FR = /^[-+]?\d+,\d+$/;
const RE_FR_THOUS = /^[-+]?\d{1,3}([ \u00a0\u202f.]\d{3})+(,\d+)?$/;
const RE_INT = /^[-+]?\d+$/;
const RE_SCI = /^[-+]?\d+(\.\d+)?[eE][-+]?\d+$/;

function cleanNum(s) { return s.replace(/\s*(%|€|eur|euros?)$/i, '').trim(); }

export function parseNumber(v, fmt) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean' || v === null || v === undefined) return null;
  let s = cleanNum(String(v).trim());
  if (!s) return null;
  if (RE_INT.test(s)) return Number(s);
  if (fmt === 'fr') {
    if (RE_FR.test(s)) return Number(s.replace(',', '.'));
    if (RE_FR_THOUS.test(s)) return Number(s.replace(/[ \u00a0\u202f.]/g, '').replace(',', '.'));
    if (RE_EN.test(s) || RE_SCI.test(s)) return Number(s); // valeurs mixtes tolérées
    return null;
  }
  if (RE_EN.test(s) || RE_SCI.test(s)) return Number(s);
  if (RE_EN_THOUS.test(s)) return Number(s.replace(/,/g, ''));
  if (fmt !== 'en' && RE_FR.test(s)) return Number(s.replace(',', '.'));
  return null;
}

// ---------- Dates ----------
const RE_ISO_D = /^(\d{4})-(\d{2})-(\d{2})$/;
const RE_ISO_DT = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(:(\d{2}))?/;
const RE_FR_D = /^(\d{1,2})\/(\d{1,2})\/(\d{4})( (\d{1,2}):(\d{2}))?/;
const RE_YM = /^(\d{4})-(\d{1,2})$/;
const RE_MY = /^(\d{1,2})\/(\d{4})$/;
const RE_YMD8 = /^(19|20)\d{6}$/;

export function parseDate(v, fmt) {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  if (v === null || v === undefined) return null;
  const s = String(v).trim(); let m;
  const ok = (y, mo, d, hh = 0, mi = 0) => {
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1000 || y > 2200) return null;
    const t = Date.UTC(y, mo - 1, d, hh, mi); return Number.isNaN(t) ? null : t;
  };
  if ((m = s.match(RE_ISO_DT))) return ok(+m[1], +m[2], +m[3], +m[4], +m[5]);
  if ((m = s.match(RE_ISO_D))) return ok(+m[1], +m[2], +m[3]);
  if ((m = s.match(RE_FR_D))) return fmt === 'mdy' ? ok(+m[3], +m[1], +m[2]) : ok(+m[3], +m[2], +m[1], +(m[5] || 0), +(m[6] || 0));
  if ((m = s.match(RE_YM))) return ok(+m[1], +m[2], 1);
  if ((m = s.match(RE_MY))) return ok(+m[2], +m[1], 1);
  if (fmt === 'ymd8' && RE_YMD8.test(s)) return ok(+s.slice(0, 4), +s.slice(4, 6), +s.slice(6, 8));
  return null;
}

// ---------- Indices dans le nom des colonnes ----------
function tokens(name) { return normText(name).split(' ').filter(Boolean); }
const H = {
  dep: ['dep', 'dept', 'departement', 'dpt', 'coddep', 'codedep', 'depcode', 'numdep', 'code_dep', 'departements'],
  reg: ['reg', 'region', 'codreg', 'coderegion', 'regions'],
  com: ['insee', 'com', 'commune', 'codgeo', 'depcom', 'cog', 'codecommune', 'citycode', 'codcom', 'inseecom', 'code_insee', 'communes'],
  postal: ['postal', 'cp', 'codepostal', 'zip', 'postcode', 'codpos'],
  lat: ['lat', 'latitude', 'y_wgs84', 'lat_wgs84', 'ylat'],
  lon: ['lon', 'lng', 'long', 'longitude', 'x_wgs84', 'lon_wgs84', 'xlong'],
  x: ['x', 'coordx', 'coord_x', 'xl93', 'x_l93', 'lambert_x', 'coordonnee_x', 'x_lambert93'],
  y: ['y', 'coordy', 'coord_y', 'yl93', 'y_l93', 'lambert_y', 'coordonnee_y', 'y_lambert93'],
  year: ['annee', 'an', 'year', 'millesime', 'exercice', 'annees', 'yr'],
  date: ['date', 'jour', 'mois', 'periode', 'datetime', 'horodatage', 'timestamp', 'day', 'month'],
  id: ['id', 'identifiant', 'siret', 'siren', 'uid', 'uuid', 'numero', 'num', 'ref', 'reference', 'cle', 'key', 'fid', 'objectid', 'gid', 'finess', 'uai', 'rna', 'ident'],
  name: ['nom', 'libelle', 'lib', 'name', 'intitule', 'label', 'denomination'],
  geopoint: ['geo point 2d', 'geo point', 'geopoint', 'geo point 2d', 'coordonnees', 'coordinates', 'geolocalisation', 'position', 'point geo', 'coordonnees gps', 'geoloc', 'latlon', 'lat lon'],
  geometry: ['geo shape', 'geometry', 'geom', 'wkt', 'the geom', 'shape', 'geojson', 'geometrie', 'contour'],
  rate: ['taux', 'pourcentage', 'pct', 'part', 'ratio', 'moyenne', 'moy', 'prix', 'densite', 'indice', 'percent', 'rate', 'average', 'median', 'mediane', 'temperature', 'age', 'score', 'note'],
};
function hint(name, key) {
  const n = normText(name); const tk = n.split(' ');
  const compact = n.replace(/ /g, '');
  return H[key].some(k => { const kk = normText(k); return tk.includes(kk) || compact === kk.replace(/ /g, '') || n === kk || (kk.includes(' ') && n.includes(kk)); });
}
function hintStarts(name, key) {
  const tk = tokens(name);
  return H[key].some(k => tk.some(t => t.startsWith(normText(k)) && normText(k).length >= 3));
}

export function unitFromName(name) {
  const m = String(name).match(/\(([^)]{1,15})\)\s*$/) || String(name).match(/\ben\s+(%|€|euros?|km2?|m2|m3|kwh|mwh|gwh|tonnes?|kg|ha|habitants?)\b/i);
  if (m) return m[1];
  const n = normText(name);
  if (/\b(taux|pourcentage|pct|percent)\b/.test(n)) return '%';
  if (/\b(montant|euros?|prix|cout|budget|depense|recette)\b/.test(n)) return '€ (supposé)';
  return null;
}

// ---------- Profilage ----------
function sampleIndices(n, k) {
  if (n <= k) return Array.from({ length: n }, (_, i) => i);
  const step = n / k; const out = [];
  for (let i = 0; i < k; i++) out.push(Math.floor(i * step));
  return out;
}

export function profileTable(store, geo, opts = {}) {
  const n = store.n;
  const columns = store.headers.map((name, idx) => profileColumn(name, idx, store, geo, opts));
  disambiguate(columns);
  const geoInfo = detectGeoPairs(columns, store, geo);
  // doublons (lignes strictement identiques) : calculés sur les numéros de valeurs, jusqu'à 3 millions de lignes
  let duplicates = null;
  if (n <= 3000000) {
    duplicates = 0;
    const seen = new Set(); const w = store.cols.length; const codes = store.cols.map(c => c.codes);
    for (let i = 0; i < n; i++) {
      let k = ''; for (let j = 0; j < w; j++) k += codes[j].get(i) + ',';
      if (seen.has(k)) duplicates++; else seen.add(k);
    }
  }
  const warnings = [];
  if (duplicates) warnings.push(`${duplicates.toLocaleString('fr-FR')} ligne(s) strictement identique(s) à une autre (doublons potentiels).`);
  for (const c of columns) {
    if (c.masked) warnings.push(`Colonne « ${c.name} » : ${c.masked.toLocaleString('fr-FR')} valeur(s) masquée(s) (secret statistique ou confidentiel), traitées comme absentes.`);
    if (c.invalid && c.physical !== 'string') warnings.push(`Colonne « ${c.name} » : ${c.invalid.toLocaleString('fr-FR')} valeur(s) ne correspondant pas au type ${c.physical} détecté, exclues des calculs.`);
    if (c.dateAmbiguous) warnings.push(`Colonne « ${c.name} » : dates au format JJ/MM/AAAA supposé (aucune valeur ne permet de trancher avec MM/JJ/AAAA).`);
  }
  return { engineVersion: ENGINE_VERSION, computedAt: new Date().toISOString(), rowCount: n, columnCount: store.headers.length, duplicates, columns, geo: geoInfo, warnings };
}

// Profil d'une colonne à partir de son dictionnaire de valeurs distinctes et de leurs effectifs.
function profileColumn(name, idx, store, geo) {
  const n = store.n; const C = store.cols[idx]; const values = C.values;
  const counts = new Uint32Array(values.length);
  for (const ch of C.codes.chunks) { const lim = ch === C.codes.chunks[C.codes.chunks.length - 1] ? (C.codes.n & 0xffff) || 0x10000 : 0x10000; for (let i = 0; i < lim; i++) counts[ch[i]]++; }
  let missing = 0, masked = 0;
  const present = []; // [valeur, effectif] des valeurs non manquantes
  for (let c = 0; c < values.length; c++) {
    const k = counts[c]; if (!k) continue;
    const v = values[c];
    if (c === 0 || isMissing(v)) { missing += k; if (isMasked(v)) masked += k; continue; }
    present.push([v, k]);
  }
  const col = { name, index: idx, missing, masked, nonNull: n - missing, reasons: [], unit: unitFromName(name) };
  if (col.nonNull === 0) return Object.assign(col, { physical: 'empty', semantic: 'unknown', confidence: 1, distinct: 0, top: [], reasons: ['Colonne entièrement vide.'] });

  present.sort((a, b) => b[1] - a[1]);
  const distinct = present.length;
  // échantillon pondéré pour inférer le type : les 5000 valeurs les plus fréquentes + un échantillon régulier des autres
  const head = present.slice(0, 4000);
  const restStep = Math.max(1, Math.floor((present.length - 4000) / 1000));
  for (let k = 4000; k < present.length; k += restStep) head.push(present[k]);
  const sample = head.map(p => p[0]);
  const weights = head.map(p => p[1]);
  const W = weights.reduce((a, b) => a + b, 0);
  const strs = sample.map(v => (v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v).trim()));

  if (sample.every(v => v && typeof v === 'object' && !(v instanceof Date) && v.type && (v.coordinates || v.geometries))) {
    return Object.assign(col, { physical: 'geometry', semantic: 'geometry', confidence: 1, distinct: col.nonNull, top: [], reasons: ['Géométries natives.'] });
  }

  const cnt = { int: 0, en: 0, fr: 0, num: 0, bool: 0, date: 0, dateTime: 0, leadingZero: 0, url: 0, frDate: 0, frDateDayGt12: 0, frDateMonthGt12: 0, ymd8: 0 };
  const BOOL = new Set(['oui', 'non', 'vrai', 'faux', 'true', 'false', 'yes', 'no', 'o', 'n', 'y']);
  for (let k = 0; k < sample.length; k++) {
    const v = sample[k]; const s = strs[k]; const w = weights[k];
    if (typeof v === 'number') { cnt.num += w; if (Number.isInteger(v)) cnt.int += w; continue; }
    if (typeof v === 'boolean') { cnt.bool += w; continue; }
    if (v instanceof Date) { cnt.date += w; continue; }
    const c = cleanNum(s);
    if (RE_INT.test(c)) { cnt.int += w; cnt.num += w; if (/^0\d/.test(c)) cnt.leadingZero += w; if (RE_YMD8.test(c)) cnt.ymd8 += w; }
    else if (RE_FR.test(c) || RE_FR_THOUS.test(c)) { cnt.fr += w; cnt.num += w; }
    else if (RE_EN.test(c) || RE_SCI.test(c) || RE_EN_THOUS.test(c)) { cnt.en += w; cnt.num += w; }
    if (BOOL.has(s.toLowerCase())) cnt.bool += w;
    if (RE_ISO_DT.test(s)) { cnt.dateTime += w; cnt.date += w; }
    else if (RE_ISO_D.test(s) || RE_YM.test(s) || RE_MY.test(s)) cnt.date += w;
    else { const m = s.match(RE_FR_D); if (m) { cnt.date += w; cnt.frDate += w; if (+m[1] > 12) cnt.frDateDayGt12 += w; if (+m[2] > 12) cnt.frDateMonthGt12 += w; if (m[5]) cnt.dateTime += w; } }
    if (/^https?:\/\//i.test(s)) cnt.url += w;
  }
  const share = x => x / W;
  let physical = 'string'; let numberFormat = null; let dateFormat = null;
  const lzShare = cnt.int ? cnt.leadingZero / cnt.int : 0;
  if (share(cnt.date) >= 0.95 && share(cnt.num) < 0.5) {
    physical = cnt.dateTime / W > 0.5 ? 'datetime' : 'date';
    if (cnt.frDate) { dateFormat = cnt.frDateMonthGt12 > 0 && cnt.frDateDayGt12 === 0 ? 'mdy' : 'dmy'; col.dateAmbiguous = cnt.frDateDayGt12 === 0 && cnt.frDateMonthGt12 === 0; }
  } else if (share(cnt.num) >= 0.97 && lzShare < 0.05) {
    if (cnt.fr > cnt.en) numberFormat = 'fr'; else if (cnt.en > 0) numberFormat = 'en';
    physical = cnt.int === cnt.num ? 'integer' : 'decimal';
    if (cnt.ymd8 / W > 0.95 && (hint(name, 'date') || hintStarts(name, 'date'))) { physical = 'date'; dateFormat = 'ymd8'; }
  } else if (share(cnt.bool) >= 0.98 && new Set(strs.map(x => x.toLowerCase())).size <= 2) physical = 'boolean';

  // Statistiques exactes sur toutes les lignes (chaque valeur distincte n'est convertie qu'une fois)
  let invalid = 0; let dmin = null, dmax = null;
  if (physical === 'integer' || physical === 'decimal') {
    const nums = [];
    for (const [v, k] of present) { const x = parseNumber(v, numberFormat); if (x === null) invalid += k; else nums.push([x, k]); }
    nums.sort((a, b) => a[0] - b[0]);
    let cntN = 0, sum = 0, zeros = 0, neg = 0;
    for (const [x, k] of nums) { cntN += k; sum += x * k; if (x === 0) zeros += k; if (x < 0) neg += k; }
    const mean = cntN ? sum / cntN : null; let sq = 0;
    for (const [x, k] of nums) sq += k * (x - mean) ** 2;
    const q = p => { if (!cntN) return null; const target = p * (cntN - 1); let acc = 0; for (const [x, k] of nums) { acc += k; if (acc > target) return x; } return nums[nums.length - 1][0]; };
    col.stats = { count: cntN, min: cntN ? nums[0][0] : null, max: cntN ? nums[nums.length - 1][0] : null, sum, mean, median: q(0.5), q1: q(0.25), q3: q(0.75), std: cntN > 1 ? Math.sqrt(sq / (cntN - 1)) : 0, zeros, negatives: neg };
  } else if (physical === 'date' || physical === 'datetime') {
    for (const [v, k] of present) { const t = parseDate(v, dateFormat); if (t === null) invalid += k; else { if (dmin === null || t < dmin) dmin = t; if (dmax === null || t > dmax) dmax = t; } }
    if (dmin !== null) col.stats = { min: new Date(dmin).toISOString(), max: new Date(dmax).toISOString() };
  }
  const keyOf = v => (v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'object' ? JSON.stringify(v) : String(v).trim());
  const top = present.slice(0, 12).map(([v, k]) => ({ value: keyOf(v), count: k }));
  const weighted = present.slice(0, 3000).map(([v, k]) => [keyOf(v), k]);
  Object.assign(col, { physical, numberFormat, dateFormat, invalid, distinct, distinctCapped: false, top });
  classify(col, sample, strs, geo, cnt, lzShare, n, weighted);
  return col;
}

// Part des lignes (pondérée par les effectifs) dont la valeur satisfait fn.
function wRate(weighted, fn) {
  let ok = 0, tot = 0;
  for (const [v, c] of weighted) { tot += c; if (fn(v)) ok += c; }
  return tot ? ok / tot : 0;
}
function rateOf(values, fn) {
  if (!values.length) return 0;
  let ok = 0; for (const v of values) if (fn(v)) ok++;
  return ok / values.length;
}

function classify(col, sample, strs, geo, cnt, lzShare, n, weighted) {
  const { name, physical, distinct } = col;
  const nonNull = col.nonNull;
  const R = col.reasons;
  const set = (semantic, confidence, reason) => { col.semantic = semantic; col.confidence = Math.round(confidence * 100) / 100; if (reason) R.push(reason); };
  const distinctVals = col.top.length === distinct ? col.top.map(t => t.value) : [...new Set(strs)].slice(0, 3000);
  const isNumeric = physical === 'integer' || physical === 'decimal';
  const isStringish = physical === 'string' || physical === 'integer'; // les codes sont souvent stockés en entiers

  if (physical === 'date' || physical === 'datetime') return set('date', 0.95, `Valeurs au format date (${col.dateFormat === 'dmy' ? 'JJ/MM/AAAA' : col.dateFormat === 'ymd8' ? 'AAAAMMJJ' : 'ISO'}).`);
  if (physical === 'boolean') return set('boolean', 0.95, 'Deux valeurs de type oui/non.');

  // Géométrie WKT ou GeoJSON en texte
  if (physical === 'string') {
    const wkt = rateOf(strs.slice(0, 200), s => /^(MULTI)?(POINT|LINESTRING|POLYGON)\s*\(/i.test(s));
    const gj = rateOf(strs.slice(0, 200), s => /^\{.*"type"\s*:\s*"(Multi)?(Point|LineString|Polygon)"/.test(s));
    if (wkt > 0.9 || gj > 0.9) return set('geometry', hint(name, 'geometry') ? 0.95 : 0.85, `Géométries ${wkt > 0.9 ? 'WKT' : 'GeoJSON'} en texte.`);
    const gp = rateOf(strs.slice(0, 500), s => parseGeoPoint(s) !== null);
    if (gp > 0.9) return set('geopoint', hint(name, 'geopoint') ? 0.95 : 0.8, 'Couples « latitude, longitude » dans une même colonne.');
  }
  if (physical === 'string' && rateOf(strs.slice(0, 300), s => /^https?:\/\//i.test(s)) > 0.9) return set('url', 0.95, 'Adresses web.');

  const hYear = hint(name, 'year') || hintStarts(name, 'year');
  const hIdent = hint(name, 'id') || hintStarts(name, 'id');
  if (geo && (isStringish || physical === 'decimal') && weighted.length && !hYear) {
    const hCom = hint(name, 'com') || hintStarts(name, 'com'), hPostal = hint(name, 'postal'), hDep = hint(name, 'dep') || hintStarts(name, 'dep'), hReg = hint(name, 'reg') || hintStarts(name, 'reg');
    // un code sur 4 chiffres (zéro initial perdu) n'est accepté que si la colonne le dit explicitement
    const allow4 = hCom || hPostal;
    const comRate = wRate(weighted, v => (allow4 || !/^\d{4}$/.test(v.trim())) && geo.normCom(v) !== null);
    const postalRate = wRate(weighted, v => (allow4 || !/^\d{4}$/.test(v.trim())) && geo.isPostal(v) !== null);
    const depRate = wRate(weighted, v => geo.normDep(v) !== null);
    const regRate = wRate(weighted, v => geo.normReg(v) !== null);
    const len5 = wRate(weighted, v => /^(\d{5}|2[AB]\d{3})$/i.test(v.trim()) || (allow4 && /^\d{4}$/.test(v.trim())));
    const hName = hint(name, 'name') || hintStarts(name, 'name');
    col.geoRates = { commune: round2(comRate), postal: round2(postalRate), departement: round2(depRate), region: round2(regRate) };
    // Un entier sans nom explicite n'est pas considéré comme un code géographique (risque de confusion avec une mesure).
    const numericNoHint = physical !== 'string' && !hCom && !hPostal && !hDep && !hReg;
    if (len5 > 0.9 && !hName && !hIdent && !(numericNoHint && comRate < 0.98)) {
      if (hPostal && postalRate >= 0.8) return set('postal_code', 0.9 * postalRate + 0.1, `Codes postaux : ${pct(postalRate)} des valeurs reconnues dans la base La Poste/INSEE. Un code postal peut couvrir plusieurs communes.`);
      if (comRate >= 0.8 && (hCom || !hPostal) && comRate >= postalRate - 0.05) {
        const conf = hCom ? 0.6 + 0.4 * comRate : numericNoHint ? 0.55 : 0.45 + 0.4 * comRate;
        return set('commune_code', conf, `Codes commune INSEE : ${pct(comRate)} des valeurs reconnues dans le Code officiel géographique${hCom ? ' ; le nom de colonne le confirme' : ' ; nom de colonne non explicite'}.`);
      }
      if (postalRate >= 0.8) return set('postal_code', 0.5 + 0.3 * postalRate, `Codes postaux probables (${pct(postalRate)} reconnus).`);
    }
    if (!hName && !hIdent && distinct >= 2 && ((hDep && depRate >= 0.8) || (depRate >= 0.95 && physical === 'string' && wRate(weighted, v => /^(0\d|2[AB]|97\d)$/i.test(v.trim())) > 0.15 && distinct >= 5))) {
      return set('department_code', hDep ? 0.6 + 0.4 * depRate : 0.55, `Codes département : ${pct(depRate)} des valeurs reconnues${hDep ? ' ; le nom de colonne le confirme' : ' ; nom de colonne non explicite (confiance moyenne)'}.`);
    }
    if (!hName && !hIdent && regRate >= 0.85 && hReg && !hDep) return set('region_code', 0.6 + 0.4 * regRate, `Codes région INSEE : ${pct(regRate)} des valeurs reconnues.`);
    if (physical === 'string') {
      const depNameRate = wRate(weighted, v => geo.depFromName(v) !== null);
      const regNameRate = wRate(weighted, v => geo.regFromName(v) !== null);
      col.geoRates.nom_departement = round2(depNameRate); col.geoRates.nom_region = round2(regNameRate);
      if (regNameRate >= 0.85 && (hReg || regNameRate > depNameRate)) return set('region_name', 0.5 + 0.45 * regNameRate, `Noms de régions : ${pct(regNameRate)} reconnus (noms uniques, rapprochement possible).`);
      if (depNameRate >= 0.85) return set('department_name', 0.5 + 0.45 * depNameRate, `Noms de départements : ${pct(depNameRate)} reconnus (noms uniques, rapprochement possible).`);
      if (hCom || hint(name, 'name') && /commune|ville|localite/.test(normText(name))) {
        return set('commune_name', 0.7, 'Noms de communes : homonymes fréquents, aucun rapprochement automatique sur le seul nom.');
      }
    }
  }

  if (isNumeric) {
    const st = col.stats || {};
    const hLat = hint(name, 'lat') || hintStarts(name, 'lat'), hLon = hint(name, 'lon') || hintStarts(name, 'lon');
    if (hLat && st.min >= -90 && st.max <= 90) return set('latitude', 0.9, 'Latitudes (nom de colonne et plage de valeurs cohérents).');
    if (hLon && st.min >= -180 && st.max <= 180) return set('longitude', 0.9, 'Longitudes (nom de colonne et plage de valeurs cohérents).');
    if (hint(name, 'x') && st.min > 50000 && st.max < 1300000) return set('lambert_x', 0.75, 'Coordonnée X en Lambert 93 probable (plage de valeurs).');
    if (hint(name, 'y') && st.min > 6000000 && st.max < 7200000) return set('lambert_y', 0.75, 'Coordonnée Y en Lambert 93 probable (plage de valeurs).');
    if (physical === 'integer' && st.min >= 1800 && st.max <= 2100 && distinct <= 300) {
      if (hint(name, 'year') || hintStarts(name, 'year')) return set('year', 0.95, 'Années (nom de colonne et valeurs entre 1800 et 2100).');
      if (st.min >= 1900 && distinct <= 80 && !hint(name, 'id')) return set('year', 0.6, 'Années probables (valeurs entre 1900 et 2100, nom de colonne non explicite).');
    }
    const hId = hint(name, 'id') || hintStarts(name, 'id') || /^code\b/.test(normText(name));
    if (hId && distinct >= 0.9 * nonNull) return set('identifier', 0.85, 'Identifiant (valeurs quasi uniques et nom de colonne explicite) : exclu des calculs de mesures.');
    if (hId && !hint(name, 'rate')) return set('identifier', 0.6, 'Code ou identifiant numérique probable : exclu des mesures par prudence.');
    if (distinct <= 1) return set('constant', 0.9, 'Valeur unique sur toute la colonne.');
    if (physical === 'integer' && distinct <= 12 && n > 50 && !hint(name, 'rate')) {
      col.alsoCategory = true;
    }
    return set('measure', hint(name, 'rate') ? 0.85 : 0.8, hint(name, 'rate')
      ? 'Mesure numérique de type taux / moyenne / prix : à agréger par moyenne plutôt que par somme.'
      : 'Mesure numérique.');
  }

  // Texte
  const avgLen = strs.reduce((a, s) => a + s.length, 0) / Math.max(1, strs.length);
  if (distinct >= 0.95 * nonNull && nonNull > 20) {
    if (hint(name, 'id') || hintStarts(name, 'id') || avgLen < 30) return set('identifier', 0.75, 'Valeurs (quasi) toutes différentes : identifiant ou libellé unique.');
    return set('text', 0.8, 'Texte libre (valeurs presque toutes différentes).');
  }
  if (distinct <= 1) return set('constant', 0.9, 'Valeur unique sur toute la colonne.');
  if (distinct <= Math.max(60, 0.05 * nonNull) && avgLen <= 80) return set('category', distinct <= 60 ? 0.9 : 0.7, `Catégorie : ${distinct} valeur(s) distincte(s).`);
  if (avgLen > 80) return set('text', 0.85, 'Texte long.');
  return set('category', 0.5, `Variable qualitative à forte cardinalité (${distinct} valeurs distinctes) : graphiques limités aux valeurs les plus fréquentes.`);
}

// Si plusieurs colonnes revendiquent le même rôle (ex. dep + nom de dep), on garde tout mais on hiérarchise.
function disambiguate(columns) {
  const lat = columns.filter(c => c.semantic === 'latitude'); const lon = columns.filter(c => c.semantic === 'longitude');
  if (lat.length && !lon.length) lat.forEach(c => { c.semantic = 'measure'; c.reasons.push('Aucune longitude associée : traitée comme mesure.'); });
  if (lon.length && !lat.length) lon.forEach(c => { c.semantic = 'measure'; c.reasons.push('Aucune latitude associée : traitée comme mesure.'); });
}

export function parseGeoPoint(s) {
  if (s === null || s === undefined) return null;
  if (typeof s === 'object' && !Array.isArray(s)) {
    const la = +(s.lat ?? s.latitude), lo = +(s.lon ?? s.lng ?? s.longitude);
    return Number.isFinite(la) && Number.isFinite(lo) ? { lat: la, lon: lo } : null;
  }
  const str = String(s).trim();
  const m = str.match(/^\[?\(?\s*(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)\s*\)?\]?$/);
  if (m) {
    const a = +m[1], b = +m[2];
    if (Math.abs(a) <= 90 && Math.abs(b) <= 180) return { lat: a, lon: b };
    return null;
  }
  const p = str.match(/^POINT\s*\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\)$/i);
  if (p) return { lat: +p[2], lon: +p[1] };
  if (str.startsWith('{')) { try { const o = JSON.parse(str); if (o.type === 'Point') return { lat: o.coordinates[1], lon: o.coordinates[0] }; if (o.lat !== undefined) return parseGeoPoint(o); } catch { /* */ } }
  return null;
}

// Détection des couples de coordonnées et synthèse géographique.
function detectGeoPairs(columns, store, geo) {
  const cands = [];
  const by = s => columns.filter(c => c.semantic === s);
  const sIdx = sampleIndices(store.n, 3000);
  const testPair = (latC, lonC, conv) => {
    let ok = 0, tot = 0, swapped = 0;
    for (const i of sIdx) {
      let a = parseNumber(store.get(i, latC.index), latC.numberFormat), b = parseNumber(store.get(i, lonC.index), lonC.numberFormat);
      if (a === null || b === null) continue;
      tot++;
      if (conv) { const p = lambert93ToWgs84(a, b); a = p.lat; b = p.lon; }
      if (inFrance(a, b)) ok++; else if (!conv && inFrance(b, a)) swapped++;
    }
    return { rate: tot ? ok / tot : 0, swapped: tot ? swapped / tot : 0, tot };
  };
  for (const la of by('latitude')) for (const lo of by('longitude')) {
    const t = testPair(la, lo);
    if (t.tot) cands.push({ kind: 'latlon', columns: [la.name, lo.name], idx: [la.index, lo.index], matchRate: round2(t.rate), confidence: round2(Math.min(la.confidence, lo.confidence) * (0.3 + 0.7 * t.rate)), reasons: [`${pct(t.rate)} des points échantillonnés tombent sur le territoire français.${t.swapped > 0.5 ? ' Attention : latitude et longitude semblent inversées.' : ''}`] });
  }
  for (const x of by('lambert_x')) for (const y of by('lambert_y')) {
    const t = testPair(x, y, true);
    if (t.tot) cands.push({ kind: 'lambert', columns: [x.name, y.name], idx: [x.index, y.index], matchRate: round2(t.rate), confidence: round2(0.75 * (0.3 + 0.7 * t.rate)), reasons: [`Coordonnées Lambert 93 converties en WGS84 : ${pct(t.rate)} des points en France.`] });
  }
  // couples non nommés : deux décimaux dans les plages de la métropole
  if (!cands.length) {
    const dec = columns.filter(c => c.semantic === 'measure' && c.physical === 'decimal' && c.stats);
    const la = dec.find(c => c.stats.min >= 41 && c.stats.max <= 51.5);
    const lo = dec.find(c => c !== la && c.stats.min >= -5.5 && c.stats.max <= 10);
    if (la && lo) { const t = testPair(la, lo); if (t.rate > 0.9) cands.push({ kind: 'latlon', columns: [la.name, lo.name], idx: [la.index, lo.index], matchRate: round2(t.rate), confidence: 0.55, reasons: ['Deux colonnes décimales dans les plages latitude/longitude de la métropole, sans nom explicite : confiance moyenne.'] }); }
  }
  for (const c of by('geopoint')) cands.push({ kind: 'geopoint', columns: [c.name], idx: [c.index], confidence: c.confidence, reasons: c.reasons.slice(-1) });
  for (const c of by('geometry')) cands.push({ kind: 'geometry', columns: [c.name], idx: [c.index], confidence: c.confidence, reasons: c.reasons.slice(-1) });
  const map = { commune_code: 'com', department_code: 'dep', region_code: 'reg', department_name: 'depname', region_name: 'regname', postal_code: 'postal' };
  for (const c of columns) if (map[c.semantic]) cands.push({ kind: map[c.semantic], columns: [c.name], idx: [c.index], confidence: c.confidence, matchRate: c.geoRates ? ({ com: c.geoRates.commune, dep: c.geoRates.departement, reg: c.geoRates.region, depname: c.geoRates.nom_departement, regname: c.geoRates.nom_region, postal: c.geoRates.postal })[map[c.semantic]] : null, reasons: c.reasons.slice(-1) });
  const order = { geometry: 7, latlon: 6, lambert: 5, geopoint: 5, com: 4, dep: 3, depname: 3, reg: 2, regname: 2, postal: 1 };
  cands.sort((a, b) => (b.confidence >= 0.7) - (a.confidence >= 0.7) || order[b.kind] - order[a.kind] || b.confidence - a.confidence);
  return { candidates: cands, usable: cands.filter(c => c.confidence >= 0.5 && c.kind !== 'postal') };
}

function round2(x) { return Math.round(x * 100) / 100; }
function pct(x) { return `${Math.round(x * 100)} %`; }

// Classe de confiance selon le cahier des charges : élevée / moyenne / faible.
export function confidenceLevel(c) { return c >= 0.8 ? 'élevée' : c >= 0.5 ? 'moyenne' : 'faible'; }
