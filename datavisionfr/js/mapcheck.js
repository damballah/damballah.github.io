// Vérification « ce jeu peut vraiment s'afficher sur une carte » :
// on ne se fie pas à ce que le producteur déclare, on regarde les ressources elles-mêmes.
//  - fichier géographique lisible (GeoJSON, Shapefile, KML, GPX, GeoPackage) ou service cartographique ;
//  - ou tableau converti par data.gouv.fr dont une colonne est reconnue comme code commune / postal /
//    département / région, ou couple latitude-longitude (profil calculé par l'API tabulaire).
// Résultat mis en cache (par jeu et date de mise à jour) : chaque jeu n'est vérifié qu'une fois.
import { API } from './config.js';
import { store, esc } from './util.js';
import { describeResource, planAccess } from './access.js';
import { catalog } from './api.js';

const GEO_FILE = /^(geojson|json-geojson|shp|shapefile|shp\.zip|kml|kmz|gpx|gpkg|geopackage|topojson|geojson\.gz)$/i;
const CODE_FORMATS = { code_commune_insee: 'code commune', code_postal: 'code postal', code_departement: 'code département', code_region: 'code région', geojson: 'géométrie GeoJSON', json_geojson: 'géométrie GeoJSON', latlon_wgs: 'coordonnées', lonlat_wgs: 'coordonnées' };
const LAT = /^latitude_(wgs|wgs_fr_metropole|l93)$/, LON = /^longitude_(wgs|wgs_fr_metropole|l93)$/;
const VERSION = 2;

const mem = new Map();
const cacheKey = ds => `mapv${VERSION}:${ds.id}:${ds.last_update || ''}`;

async function getJSON(url) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 15000);
  try { const r = await fetch(url, { signal: ctrl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}

function fromProfile(prof) {
  const f = prof?.profile?.formats || {};
  for (const [fmt, label] of Object.entries(CODE_FORMATS)) if (f[fmt]?.length) return { col: f[fmt][0], label };
  const lat = Object.keys(f).find(k => LAT.test(k)), lon = Object.keys(f).find(k => LON.test(k));
  if (lat && lon) return { col: `${f[lat][0]} / ${f[lon][0]}`, label: 'latitude et longitude' };
  return null;
}

async function check(ds) {
  const list = Array.isArray(ds.resources) ? ds.resources : (await getJSON(`${API.site}/api/2/datasets/${encodeURIComponent(ds.id)}/resources/?page_size=50`)).data;
  const descs = (list || []).map(describeResource).map(d => ({ d, plan: planAccess(d) }));
  // 1) fichiers géographiques et services, lisibles par le navigateur
  for (const { d, plan } of descs) {
    if (plan.strategy === 'service' || plan.strategy === 'wms') return { ok: true, rid: d.id, why: `service cartographique « ${d.title} »` };
    if (GEO_FILE.test(d.format || '') && (plan.strategy === 'direct' || plan.strategy === 'tabular')) return { ok: true, rid: d.id, why: `fichier ${(d.format || '').toUpperCase()} « ${d.title} »` };
  }
  // 2) tableaux convertis par data.gouv.fr : colonnes géographiques reconnues
  const tab = descs.filter(x => x.d.tabularReady && ['direct', 'tabular'].includes(x.plan.strategy)).slice(0, 4);
  for (const { d } of tab) {
    try {
      const geo = fromProfile(await getJSON(`${API.tabular}/resources/${encodeURIComponent(d.id)}/profile/`));
      if (geo) return { ok: true, rid: d.id, why: `colonne « ${geo.col} » (${geo.label}) dans « ${d.title} »` };
    } catch { /* profil indisponible : ressource suivante */ }
  }
  return { ok: false };
}

export function verifyMap(ds) {
  const k = cacheKey(ds);
  if (mem.has(k)) return mem.get(k);
  const saved = store(k);
  if (saved) { const p = Promise.resolve(saved); mem.set(k, p); return p; }
  const p = check(ds).then(r => { store(k, r); return r; }, () => ({ ok: false, error: true }));
  mem.set(k, p);
  return p;
}

// File d'attente : au plus 4 vérifications en parallèle, pour ne pas surcharger data.gouv.fr.
const queue = []; let running = 0;
function schedule(fn) { return new Promise((res, rej) => { queue.push({ fn, res, rej }); pump(); }); }
function pump() {
  while (running < 4 && queue.length) {
    const { fn, res, rej } = queue.shift(); running++;
    fn().then(res, rej).finally(() => { running--; pump(); });
  }
}

// Marque, dans un conteneur, les jeux dont la carte est confirmée (les autres ne reçoivent rien).
export function decorateMapBadges(root, datasets) {
  const byId = new Map(datasets.map(d => [d.id, d]));
  root.querySelectorAll('[data-mapcheck]').forEach(el => {
    const ds = byId.get(el.dataset.mapcheck);
    if (!ds || el.dataset.done) return;
    el.dataset.done = '1';
    schedule(() => verifyMap(ds)).then(r => {
      if (!r.ok || !el.isConnected) { el.remove(); return; }
      el.hidden = false;
      el.title = `Carte vérifiée : ${r.why}. Cliquer pour l'ouvrir.`;
      el.querySelector('.sr').textContent = `Carte vérifiée (${r.why})`;
      if (el.tagName === 'A') el.href = `#/jeu/${encodeURIComponent(ds.id)}?r=${encodeURIComponent(r.rid)}&tab=carte`;
    });
  });
}

export const verifyQueued = ds => schedule(() => verifyMap(ds));
void esc;

// Parcours « avec carte » : candidats probables (fichiers géographiques, mailles fines), puis vérification
// de chacun ; seuls les jeux dont la carte est confirmée sont rendus, dans l'ordre des candidats.
export function mapScanner(params, { pageSize = 20, maxPages = 15 } = {}) {
  let page = 0, buffer = [], done = false, examined = 0, found = 0, candidatesTotal = null;
  const ready = []; const seen = new Set();
  async function next(n, onProgress) {
    const out = [];
    while (out.length < n) {
      while (ready.length && out.length < n) out.push(ready.shift());
      if (out.length >= n) break;
      if (!buffer.length) {
        if (done || page >= maxPages) break;
        page++;
        const r = await catalog.searchMappable({ ...params, page, page_size: pageSize });
        candidatesTotal = r.total;
        buffer = r.data.filter(d => !seen.has(d.id)); r.data.forEach(d => seen.add(d.id));
        if (!r.data.length || page * pageSize >= r.total) done = true;
        if (!buffer.length) continue;
      }
      const batch = buffer.splice(0, buffer.length);
      const res = await Promise.all(batch.map(d => verifyQueued(d).then(v => ({ d, v }))));
      for (const { d, v } of res) { examined++; if (v.ok) { found++; d._mapCheck = v; ready.push(d); } }
      onProgress?.({ examined, found, candidatesTotal });
    }
    return { items: out, exhausted: !ready.length && !buffer.length && (done || page >= maxPages), limited: page >= maxPages && !done, examined, found, candidatesTotal };
  }
  return { next };
}
