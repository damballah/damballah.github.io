// Référentiels territoriaux et normalisation des codes géographiques.
// Module pur : utilisable dans le navigateur, dans le worker et dans les tests Node.

export const REGION_CODES_CURRENT = new Set(['01', '02', '03', '04', '06', '11', '24', '27', '28', '32', '44', '52', '53', '75', '76', '84', '93', '94']);

export function normText(s) {
  return String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[’'`]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

export class GeoRef {
  constructor(raw) {
    this.meta = raw.meta;
    this.communes = new Map();
    this.byDep = new Map();
    for (const r of raw.communes) {
      const [code, nom, dep, reg, lat, lon, population, arr] = r;
      const c = { code, nom, dep, reg, lat, lon, population, arrondissement: !!arr };
      this.communes.set(code, c);
      if (!this.byDep.has(dep)) this.byDep.set(dep, []);
      this.byDep.get(dep).push(code);
    }
    this.anciens = new Map(Object.entries(raw.anciens || {}));
    this.postaux = new Map(Object.entries(raw.postaux || {}));
    this.deps = new Map(raw.departements.map(([code, nom, reg]) => [code, { code, nom, reg }]));
    this.regs = new Map(raw.regions.map(([code, nom]) => [code, { code, nom }]));
    this.depByName = new Map(); this.regByName = new Map();
    for (const d of this.deps.values()) { this.depByName.set(normText(d.nom), d.code); }
    for (const r of this.regs.values()) { this.regByName.set(normText(r.nom), r.code); }
    // quelques variantes d'écriture courantes
    const alias = { 'corse du sud': '2A', 'haute corse': '2B', 'reunion': '974', 'la reunion': '974', 'paris ville': '75' };
    for (const [k, v] of Object.entries(alias)) if (this.deps.has(v)) this.depByName.set(k, v);
    this.regByName.set('reunion', '04'); this.regByName.set('ile de france', '11');
    this.regByName.set('provence alpes cote d azur', '93'); this.regByName.set('paca', '93');
  }

  // Code département : « 1 », « 01 », « 1.0 », « 2a », « 971 »…
  normDep(v) {
    if (v === null || v === undefined) return null;
    let s = String(v).trim().toUpperCase();
    if (!s) return null;
    if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
    if (/^\d$/.test(s)) s = '0' + s;
    if (s === '2A' || s === '2B') return s;
    return this.deps.has(s) ? s : null;
  }

  normReg(v) {
    if (v === null || v === undefined) return null;
    let s = String(v).trim();
    if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
    if (/^\d$/.test(s)) s = '0' + s;
    return this.regs.has(s) ? s : null;
  }

  // Code commune INSEE (avec reprise des anciens codes et des communes déléguées).
  // Retourne { code, via } ou null.
  normCom(v) {
    if (v === null || v === undefined) return null;
    let s = String(v).trim().toUpperCase();
    if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
    if (/^\d{4}$/.test(s)) s = '0' + s;
    if (!/^(\d{5}|2[AB]\d{3})$/.test(s)) return null;
    if (this.communes.has(s)) return { code: s, via: 'actuel' };
    const n = this.anciens.get(s);
    if (n && this.communes.has(n)) return { code: n, via: 'ancien' };
    return null;
  }

  isPostal(v) {
    let s = String(v ?? '').trim();
    if (/^\d{4}$/.test(s)) s = '0' + s;
    return this.postaux.has(s) ? s : null;
  }

  // Code postal → commune uniquement si la correspondance est unique.
  postalToCommune(v) {
    const s = this.isPostal(v); if (!s) return null;
    const list = this.postaux.get(s);
    return list && list.length === 1 ? list[0] : null;
  }

  depFromName(v) { return this.depByName.get(normText(v)) || null; }
  regFromName(v) { return this.regByName.get(normText(v)) || null; }

  communeToDep(code) { return this.communes.get(code)?.dep || null; }
  communeToReg(code) { return this.communes.get(code)?.reg || null; }
  depToReg(code) { return this.deps.get(code)?.reg || null; }
  label(level, code) {
    if (level === 'dep') return this.deps.get(code)?.nom || code;
    if (level === 'reg') return this.regs.get(code)?.nom || code;
    if (level === 'com') return this.communes.get(code)?.nom || code;
    return code;
  }
}

// Conversion Lambert 93 (EPSG:2154) → WGS84 (EPSG:4326), formules IGN (NTG_71 / ALG0004).
export function lambert93ToWgs84(x, y) {
  const n = 0.7256077650532670, C = 11754255.426096, Xs = 700000, Ys = 12655612.049876;
  const e = 0.0818191910428158; // excentricité GRS80
  const lon0 = 3 * Math.PI / 180;
  const dx = x - Xs, dy = y - Ys;
  const R = Math.sqrt(dx * dx + dy * dy);
  const gamma = Math.atan(dx / -dy);
  const lon = lon0 + gamma / n;
  const L = -1 / n * Math.log(Math.abs(R / C));
  let phi = 2 * Math.atan(Math.exp(L)) - Math.PI / 2;
  for (let i = 0; i < 20; i++) {
    const es = e * Math.sin(phi);
    const next = 2 * Math.atan(Math.pow((1 + es) / (1 - es), e / 2) * Math.exp(L)) - Math.PI / 2;
    if (Math.abs(next - phi) < 1e-11) { phi = next; break; }
    phi = next;
  }
  return { lat: phi * 180 / Math.PI, lon: lon * 180 / Math.PI };
}

// Emprises plausibles : métropole + DROM + COM principales.
const BOXES = [
  [41.2, 51.2, -5.6, 9.8],     // métropole + Corse
  [15.8, 16.6, -61.9, -60.9],  // Guadeloupe
  [14.3, 14.95, -61.3, -60.75],// Martinique
  [2.0, 5.9, -54.7, -51.5],    // Guyane
  [-21.45, -20.85, 55.2, 55.9],// La Réunion
  [-13.1, -12.6, 44.9, 45.35], // Mayotte
  [46.7, 47.2, -56.5, -56.1],  // Saint-Pierre-et-Miquelon
  [17.85, 18.15, -63.2, -62.75],// Saint-Martin / Saint-Barthélemy
  [-28, -7, -155, -134],       // Polynésie
  [-23, -19.5, 163, 168.5],    // Nouvelle-Calédonie
  [-14.5, -13, -178.5, -175.9],// Wallis-et-Futuna
];
export function inFrance(lat, lon) {
  return BOXES.some(([a, b, c, d]) => lat >= a && lat <= b && lon >= c && lon <= d);
}
export function inMetropole(lat, lon) { const [a, b, c, d] = BOXES[0]; return lat >= a && lat <= b && lon >= c && lon <= d; }

// Point dans polygone (GeoJSON Polygon / MultiPolygon), pour le filtrage territorial de points.
export function pointInGeometry(lon, lat, geom) {
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  for (const poly of polys) {
    if (ringContains(poly[0], lon, lat) && !poly.slice(1).some(h => ringContains(h, lon, lat))) return true;
  }
  return false;
}
function ringContains(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
