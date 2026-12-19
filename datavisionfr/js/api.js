// Connecteurs vers les API publiques de data.gouv.fr (catalogue + API tabulaire).
// Gestion : délais, nouvelles tentatives, cache court, annulation, erreurs normalisées.
import { API, LIMITS } from './config.js';

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'network', url = '' } = {}) {
    super(message); this.status = status; this.code = code; this.url = url;
  }
}

const memCache = new Map();

function cacheGet(key) {
  const hit = memCache.get(key);
  if (hit && Date.now() - hit.t < LIMITS.cacheTtlMs) return hit.v;
  try {
    const s = sessionStorage.getItem('dvc:' + key);
    if (s) { const o = JSON.parse(s); if (Date.now() - o.t < LIMITS.cacheTtlMs) { memCache.set(key, o); return o.v; } }
  } catch { /* ignore */ }
  return undefined;
}
function cacheSet(key, v) {
  const o = { t: Date.now(), v };
  memCache.set(key, o);
  try { const s = JSON.stringify(o); if (s.length < 400000) sessionStorage.setItem('dvc:' + key, s); } catch { /* quota */ }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function fetchJSON(url, { signal, cache = true, timeout = LIMITS.requestTimeoutMs } = {}) {
  if (!/^https:\/\//.test(url)) throw new ApiError('Adresse refusée (seul https est autorisé).', { code: 'invalid_url', url });
  if (cache) { const c = cacheGet(url); if (c !== undefined) return c; }
  let lastErr;
  for (let attempt = 0; attempt <= LIMITS.retries; attempt++) {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
      if (res.status === 404) throw new ApiError('Élément introuvable sur data.gouv.fr.', { status: 404, code: 'not_found', url });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new ApiError(`Le service distant est momentanément indisponible (HTTP ${res.status}).`, { status: res.status, code: 'remote_unavailable', url });
        await sleep(600 * (attempt + 1) * (res.status === 429 ? 3 : 1));
        continue;
      }
      if (!res.ok) throw new ApiError(`Requête refusée par le service (HTTP ${res.status}).`, { status: res.status, code: 'http_error', url });
      const data = await res.json();
      if (cache) cacheSet(url, data);
      return data;
    } catch (e) {
      if (e instanceof ApiError && e.code !== 'remote_unavailable') throw e;
      if (signal?.aborted) throw new ApiError('Requête annulée.', { code: 'aborted', url });
      lastErr = e instanceof ApiError ? e : new ApiError(ctrl.signal.aborted
        ? 'Le service distant met trop de temps à répondre.'
        : 'Impossible de joindre le service distant (réseau ou blocage du navigateur).', { code: ctrl.signal.aborted ? 'timeout' : 'network', url });
      await sleep(500 * (attempt + 1));
    } finally {
      clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
    }
  }
  throw lastErr;
}

const qs = obj => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();

// ---------- Catalogue ----------
export const catalog = {
  site: (o) => fetchJSON(`${API.catalog}/site/`, o),
  searchDatasets: (params, o) => fetchJSON(`${API.catalog}/datasets/?${qs({ page_size: 20, ...params })}`, o),
  // API v2 : réponses légères (ressources non détaillées), filtres supplémentaires et comptages par filtre (facettes)
  search: async (params, o) => withTrueTotal(await fetchJSON(`${API.site}/api/2/datasets/search/?${qs({ page_size: 20, ...params })}`, o)),
  dataset: (id, o) => fetchJSON(`${API.catalog}/datasets/${encodeURIComponent(id)}/`, o),
  organization: (id, o) => fetchJSON(`${API.catalog}/organizations/${encodeURIComponent(id)}/`, o),
  suggestZones: (q, o) => fetchJSON(`${API.catalog}/spatial/zones/suggest/?${qs({ q, size: 5 })}`, o),
  suggestOrganizations: (q, o) => fetchJSON(`${API.catalog}/organizations/suggest/?${qs({ q, size: 8 })}`, o),
  countForZone: async (geozone, o) => (await fetchJSON(`${API.catalog}/datasets/?${qs({ geozone, page_size: 1 })}`, o)).total,
  searchMappable: (params, o) => searchMappable(params, o),
};

// ---------- Total exact d'une recherche ----------
// L'API de recherche plafonne « total » à 10 000 (limite de son moteur) ; le nombre réel de résultats
// figure dans les comptages par filtre (entrée « all »). On l'utilise pour ne jamais afficher un chiffre faux.
export const SEARCH_WINDOW = 10000;
function withTrueTotal(r) {
  if (!r || typeof r.total !== 'number') return r;
  const alls = Object.values(r.facets || {}).map(list => (Array.isArray(list) ? list.find(x => x.name === 'all')?.count : null)).filter(Number.isFinite);
  const real = alls.length ? Math.max(...alls) : null;
  if (r.total >= SEARCH_WINDOW) {
    if (real && real > r.total) { r.total = real; r.totalExact = true; }
    else r.totalExact = false; // pas de comptage exact disponible : au moins 10 000
    r.capped = true;           // seuls les 10 000 premiers résultats sont consultables page par page
  } else r.totalExact = true;
  return r;
}

// ---------- Recherche « avec carte » ----------
// L'API ne sait pas combiner « format géographique OU maille commune OU maille département… » en une requête :
// on interroge chaque source, on fusionne selon le tri demandé et on retire les doublons.
const MAP_GRANS = ['fr:commune', 'fr:departement', 'fr:region', 'fr:epci', 'poi', 'fr:iris', 'fr:canton', 'fr:arrondissement', 'fr:collectivite'];
const GRAN_FR = { 'fr:commune': 'commune', 'fr:departement': 'département', 'fr:region': 'région', 'fr:epci': 'intercommunalité', poi: 'lieux localisés', 'fr:iris': 'quartier (IRIS)', 'fr:canton': 'canton', 'fr:arrondissement': 'arrondissement', 'fr:collectivite': 'collectivité' };
const SORT_KEY = {
  '-last_update': d => -Date.parse(d.last_update || 0), '-created': d => -Date.parse(d.created_at || 0), created: d => Date.parse(d.created_at || 0),
  '-views': d => -(d.metrics?.views || 0), '-reuses': d => -(d.metrics?.reuses || 0), '-followers': d => -(d.metrics?.followers || 0),
};
async function searchMappable(params, o) {
  const { page = 1, page_size = 20, ...base } = params;
  for (const k of Object.keys(base)) if (base[k] === undefined || base[k] === '' || base[k] === null) delete base[k];
  // sources selon les filtres déjà choisis
  let sources;
  if (base.granularity) sources = MAP_GRANS.includes(base.granularity) ? [{ p: base, why: null }] : [{ p: { ...base, format_family: 'geographical' }, why: 'fichier géographique' }];
  else if (base.format_family === 'geographical') sources = [{ p: base, why: 'fichier géographique' }];
  else if (base.format_family) sources = MAP_GRANS.map(g => ({ p: { ...base, granularity: g }, why: g }));
  else sources = [{ p: { ...base, format_family: 'geographical' }, why: 'fichier géographique' }, ...MAP_GRANS.map(g => ({ p: { ...base, granularity: g }, why: g }))];
  // une requête légère donne les comptages par maille : les sources vides sont ignorées
  let facets = null;
  if (sources.length > 1) {
    const probe = await fetchJSON(`${API.site}/api/2/datasets/search/?${qs({ ...base, page_size: 1 })}`, o);
    facets = probe.facets || null;
    const gr = Object.fromEntries((facets?.granularity || []).map(x => [x.name, x.count]));
    const ff = Object.fromEntries((facets?.format_family || []).map(x => [x.name, x.count]));
    if (Object.keys(gr).length || Object.keys(ff).length) sources = sources.filter(sc => (sc.p.granularity && !base.granularity ? (gr[sc.p.granularity] || 0) > 0 : sc.p.format_family === 'geographical' && !base.format_family ? (ff.geographical || 0) > 0 : true));
  }
  if (!sources.length) return { data: [], total: 0, page, page_size, approx: false, facets };
  const need = page * page_size;
  const per = Math.min(100, need);
  const pagesPer = Math.ceil(need / per);
  const results = await Promise.all(sources.map(async sc => {
    const items = []; let total = 0;
    for (let pg = 1; pg <= pagesPer; pg++) {
      const r = withTrueTotal(await fetchJSON(`${API.site}/api/2/datasets/search/?${qs({ ...sc.p, page: pg, page_size: per })}`, o));
      total = r.total; items.push(...r.data.map((d, i) => ({ d, rank: (pg - 1) * per + i, why: sc.why })));
      if (items.length >= total) break;
    }
    return { items, total };
  }));
  const key = SORT_KEY[base.sort];
  let merged = results.flatMap(r => r.items);
  merged.sort((a, b) => (key ? key(a.d) - key(b.d) : 0) || a.rank - b.rank); // pertinence : entrelacement par rang
  const seen = new Set(); const uniq = [];
  for (const m of merged) {
    if (seen.has(m.d.id)) continue; seen.add(m.d.id);
    const g = m.why && m.why !== 'fichier géographique' ? m.why : m.d.spatial?.granularity;
    m.d._mapWhy = m.why === 'fichier géographique' ? 'fichier géographique (GeoJSON, Shapefile, KML…)' : g === 'poi' ? 'lieux localisés (points)' : `détaillé par ${GRAN_FR[g] || g}`;
    uniq.push(m.d);
  }
  const total = results.reduce((a, r) => a + r.total, 0);
  return { data: uniq.slice((page - 1) * page_size, page * page_size), total, page, page_size, approx: sources.length > 1, facets, sources: sources.length };
}

// ---------- API tabulaire ----------
export const tabular = {
  meta: (rid, o) => fetchJSON(`${API.tabular}/resources/${rid}/`, o),
  profile: (rid, o) => fetchJSON(`${API.tabular}/resources/${rid}/profile/`, o),
  page: (rid, params, o) => fetchJSON(`${API.tabular}/resources/${rid}/data/?${params}`, { ...o, cache: false }),
  csvUrl: (rid, params) => `${API.tabular}/resources/${rid}/data/csv/?${params}`,
  aggregationAllowed: async (rid, o) => {
    try { const list = await fetchJSON(`${API.tabular}/aggregation-exceptions/`, o); return Array.isArray(list) && list.includes(rid); }
    catch { return false; }
  },
};

// Traduit nos filtres internes vers la syntaxe de l'API tabulaire.
export function tabularParams({ page = 1, pageSize = 50, sort, filters = [], columns } = {}) {
  const p = new URLSearchParams();
  p.set('page', page); p.set('page_size', Math.min(200, pageSize));
  if (columns?.length) p.set('columns', columns.join(','));
  if (sort?.col) p.set(`${sort.col}__sort`, sort.dir === 'desc' ? 'desc' : 'asc');
  for (const f of filters) {
    const op = f.strict && (f.op === 'gt' || f.op === 'lt') ? (f.op === 'gt' ? 'strictly_greater' : 'strictly_less') : { eq: 'exact', contains: 'contains', gt: 'greater', lt: 'less', in: 'in', neq: 'differs' }[f.op];
    if (f.op === 'isnull') p.set(`${f.col}__isnull`, '');
    else if (f.op === 'notnull') p.set(`${f.col}__isnotnull`, '');
    else if (op) p.set(`${f.col}__${op}`, Array.isArray(f.value) ? f.value.join(',') : f.value);
  }
  return p.toString();
}
