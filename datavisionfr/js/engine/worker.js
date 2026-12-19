// Worker d'analyse : téléchargement en flux, lecture complète, profilage, requêtes.
// Les données restent ici ; l'interface ne reçoit que des résultats agrégés ou paginés.
import { GeoRef } from './georef.js';
import { readTable, ParseError } from './parse.js';
import { readerChunks, collect } from './sources.js';
import { profileTable } from './detect.js';
import { recommend } from './recommend.js';
import { wfsTypeNames, wmsLayers } from './xml.js';
import * as Q from './aggregate.js';

const datasets = new Map();
const controllers = new Map();
let geo = null; let shapes = null; let initPromise = null;

function init() {
  if (!initPromise) {
    initPromise = (async () => {
      const base = new URL('../../data/geo/', import.meta.url);
      const [ref, dep, reg] = await Promise.all(['referentiel.json', 'departements.geojson', 'regions.geojson'].map(f => fetch(new URL(f, base)).then(r => { if (!r.ok) throw new Error('référentiel ' + f); return r.json(); })));
      geo = new GeoRef(ref); shapes = Q.buildShapes(dep, reg);
    })();
  }
  return initPromise;
}

class LoadError extends Error { constructor(m, code, extra = {}) { super(m); this.code = code; Object.assign(this, extra); } }

function checkUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new LoadError('Adresse de ressource invalide.', 'invalid_url'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new LoadError('Protocole non autorisé (seuls http et https sont acceptés).', 'invalid_url');
  const h = u.hostname;
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[::1\]|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.endsWith('.local') || h.endsWith('.internal')) throw new LoadError('Adresse réseau privée refusée.', 'private_address');
  if (u.protocol === 'http:') u.protocol = 'https:'; // une page https ne peut pas lire du http (contenu mixte)
  return u.toString();
}

// Ouvre un flux réseau ; la progression est envoyée à l'interface pendant la lecture.
async function openStream(url, { timeout, reqId }) {
  const ctrl = new AbortController(); controllers.set(reqId, ctrl);
  let timedOut = false;
  // le délai ne porte que sur la première réponse : un gros fichier peut prendre le temps qu'il faut
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout);
  let res;
  try { res = await fetch(url, { signal: ctrl.signal, redirect: 'follow' }); }
  catch {
    clearTimeout(timer);
    if (timedOut) throw new LoadError('Le serveur du producteur met trop de temps à répondre.', 'timeout');
    if (ctrl.signal.aborted) throw new LoadError('Chargement annulé.', 'aborted');
    throw new LoadError('Le navigateur n\'a pas pu lire ce fichier : le serveur qui l\'héberge n\'autorise probablement pas la lecture depuis un autre site (CORS), ou il est injoignable.', 'cors_or_network');
  }
  clearTimeout(timer);
  if (!res.ok) throw new LoadError(`Le serveur a répondu « HTTP ${res.status} » : ressource indisponible.`, 'http_' + res.status);
  const total = Number(res.headers.get('content-length')) || null;
  let loaded = 0; let lastPost = 0;
  const chunks = readerChunks(res.body.getReader(), n => {
    loaded += n;
    if (Date.now() - lastPost > 200) { lastPost = Date.now(); postMessage({ type: 'progress', reqId, phase: 'stream', loaded, total, rows: state.rows }); }
  });
  const state = { rows: 0 };
  return { chunks, total, finalUrl: res.url, contentType: res.headers.get('content-type') || '', ctrl, state, loadedRef: () => loaded };
}

function wrapAbort(ctrl, err) {
  if (ctrl?.signal.aborted) return new LoadError('Chargement annulé.', 'aborted');
  if (err instanceof LoadError) return err;
  if (err instanceof ParseError) return new LoadError(err.message, err.code, { docKind: err.docKind });
  if (err && /memory|allocation|Invalid array length|Invalid string length/i.test(String(err.message || err))) return new LoadError('Le navigateur manque de mémoire pour ce fichier. Fermez d\'autres onglets et réessayez, ou utilisez un navigateur 64 bits récent.', 'memory');
  return new LoadError(`Lecture impossible : ${err?.message || err}`, 'parse_error');
}

function finish(id, res, info) {
  const { store, meta } = res;
  if (!store.headers.length || !store.n) throw new LoadError('La ressource ne contient aucune ligne de données exploitable.', 'empty');
  const drop = store.headers.indexOf('__id');
  if (drop >= 0 && info.mode === 'tabular') store.dropColumn(drop);
  const profile = profileTable(store, geo);
  profile.partial = !!meta.memoryStop;
  if (meta.memoryStop) profile.partialReason = meta.notes.find(x => x.startsWith('Lecture arrêtée'));
  profile.source = info;
  profile.read = meta;
  if (meta.badProjection) profile.geo.usable = profile.geo.usable.filter(c => c.kind !== 'geometry');
  const ds = { id, headers: store.headers, store, profile, geo, shapes };
  datasets.set(id, ds);
  return { profile, recommendations: recommend(profile) };
}

async function readFromStream(msg, src, name, declared, info) {
  postMessage({ type: 'progress', reqId: msg.reqId, phase: 'stream', loaded: 0, total: src.total });
  const res = await readTable(src.chunks, {
    name, declared, entry: msg.entry, sheet: msg.sheet, maxCells: msg.limits.maxCells, zipMaxEntries: msg.limits.zipMaxEntries,
    onRows: n => { src.state.rows = n; postMessage({ type: 'progress', reqId: msg.reqId, phase: 'stream', loaded: src.loadedRef(), total: src.total, rows: n }); },
  });
  postMessage({ type: 'progress', reqId: msg.reqId, phase: 'profile', rows: res.store.n });
  return finish(msg.id, res, { ...info, bytesRead: src.loadedRef(), totalBytes: src.total, retrievedAt: new Date().toISOString() });
}

const handlers = {
  async init() { await init(); return { ok: true, communes: geo.communes.size }; },

  async loadUrl(msg) {
    await init();
    const url = checkUrl(msg.url);
    let src;
    try {
      src = await openStream(url, { timeout: msg.limits.requestTimeoutMs * 2, reqId: msg.reqId });
      return await readFromStream(msg, src, msg.name || url, msg.declared || '', { mode: 'direct', url, finalUrl: src.finalUrl, contentType: src.contentType });
    } catch (e) { throw wrapAbort(src?.ctrl || controllers.get(msg.reqId), e); }
    finally { controllers.delete(msg.reqId); }
  },

  async loadTabularCsv(msg) {
    await init();
    let src;
    try {
      src = await openStream(checkUrl(msg.url), { timeout: msg.limits.requestTimeoutMs * 3, reqId: msg.reqId });
      return await readFromStream(msg, src, 'donnees.csv', 'csv', { mode: 'tabular', url: msg.url, expectedRows: msg.expectedRows });
    } catch (e) { throw wrapAbort(src?.ctrl || controllers.get(msg.reqId), e); }
    finally { controllers.delete(msg.reqId); }
  },

  // Fichier choisi sur l'ordinateur : lu en flux depuis le disque, archives comprises.
  async loadFile(msg) {
    await init();
    const f = msg.file; let loaded = 0; let lastPost = 0;
    const state = { rows: 0 };
    const src = {
      chunks: readerChunks(f.stream().getReader(), n => { loaded += n; if (Date.now() - lastPost > 200) { lastPost = Date.now(); postMessage({ type: 'progress', reqId: msg.reqId, phase: 'read-local', loaded, total: f.size, rows: state.rows }); } }),
      total: f.size, state, loadedRef: () => loaded,
    };
    try { return await readFromStream(msg, src, f.name, '', { mode: 'local', url: f.name, fileName: f.name }); }
    catch (e) { throw wrapAbort(null, e); }
  },

  async loadService(msg) {
    await init();
    let url = msg.url; let layers = null;
    if (msg.kind === 'wfs' && msg.capabilities) {
      // flux WFS sans nom de couche : on lit la liste des couches et on prend la demandée (ou la première)
      const src = await openStream(checkUrl(msg.capabilities), { timeout: msg.limits.requestTimeoutMs, reqId: msg.reqId });
      layers = wfsTypeNames(new TextDecoder().decode(await collect(src.chunks)));
      if (!layers.length) throw new LoadError('Le service WFS ne décrit aucune couche.', 'service_error');
      const layer = (msg.sheet && layers.find(l => l.name === msg.sheet)) || layers[0];
      const u = new URL(msg.capabilities);
      url = `${u.origin}${u.pathname}?${new URLSearchParams({ service: 'WFS', version: '2.0.0', request: 'GetFeature', typeNames: layer.name, outputFormat: 'application/json', srsName: 'EPSG:4326' })}`;
      msg.sheet = layer.name;
    }
    let src;
    try {
      src = await openStream(checkUrl(url), { timeout: msg.limits.requestTimeoutMs * 3, reqId: msg.reqId });
      const res = await readTable(src.chunks, { name: 'service.json', declared: 'json', maxCells: msg.limits.maxCells, onRows: n => postMessage({ type: 'progress', reqId: msg.reqId, phase: 'stream', rows: n }) });
      res.meta.format = msg.kind === 'arcgis' ? 'service ArcGIS (GeoJSON)' : 'service WFS (GeoJSON)';
      if (layers) { res.meta.sheets = layers.map(l => ({ name: l.name, title: l.title })); res.meta.sheet = msg.sheet; if (layers.length > 1) res.meta.notes.push(`Service de ${layers.length} couches : « ${msg.sheet} » affichée (modifiable).`); }
      if (msg.kind === 'arcgis' && res.store.n >= 2000) res.meta.notes.push('Les services ArcGIS renvoient souvent 2 000 objets au plus par requête : vérifiez le nombre total sur le site du producteur.');
      return finish(msg.id, res, { mode: 'service', url, retrievedAt: new Date().toISOString() });
    } catch (e) { throw wrapAbort(src?.ctrl, e); }
  },

  async wmsLayers(msg) {
    const src = await openStream(checkUrl(msg.url), { timeout: msg.limits.requestTimeoutMs, reqId: msg.reqId });
    return wmsLayers(new TextDecoder().decode(await collect(src.chunks)));
  },

  // Fiche d'une commune (référentiel embarqué) et populations de référence pour les taux par habitant.
  async geoInfo(msg) {
    await init();
    if (msg.search) {
      const q = msg.search.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
      if (!q) return [];
      const out = [];
      if (/^\d{5}$/.test(q) && geo.postaux.has(q)) for (const c of geo.postaux.get(q)) out.push(geo.communes.get(c));
      if (/^[0-9][0-9ab]\d{3}$/i.test(q) && geo.communes.has(q.toUpperCase())) out.push(geo.communes.get(q.toUpperCase()));
      for (const c of geo.communes.values()) {
        if (c.arrondissement) continue;
        const n = c.nom.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        if (n.startsWith(q) || n.replace(/[-']/g, ' ') .startsWith(q.replace(/[-']/g, ' '))) out.push(c);
        if (out.length > 40) break;
      }
      const seen = new Set();
      return out.filter(c => c && !seen.has(c.code) && seen.add(c.code)).sort((a, b) => (b.population || 0) - (a.population || 0)).slice(0, 12)
        .map(c => ({ code: c.code, nom: c.nom, dep: c.dep, depNom: geo.deps.get(c.dep)?.nom || c.dep, population: c.population }));
    }
    const code = geo.normCom ? (geo.normCom(msg.code)?.code || msg.code) : msg.code;
    const c = geo.communes.get(code);
    if (!c) return null;
    let depPop = 0, regPop = 0, frPop = 0;
    for (const x of geo.communes.values()) { if (x.arrondissement) continue; frPop += x.population || 0; if (x.dep === c.dep) depPop += x.population || 0; if (x.reg === c.reg) regPop += x.population || 0; }
    const postal = []; for (const [cp, list] of geo.postaux) if (list.includes(c.code)) postal.push(cp);
    return { ...c, depNom: geo.deps.get(c.dep)?.nom, regNom: geo.regs.get(c.reg)?.nom, depPop, regPop, frPop, postal: postal.sort(), refSource: geo.meta?.source };
  },

  async query(msg) {
    const ds = datasets.get(msg.id);
    if (!ds) throw new LoadError('Données plus disponibles en mémoire : rechargez la ressource.', 'not_loaded');
    const fn = { groupBy: Q.groupBy, histogram: Q.histogram, scatter: Q.scatter, geoAggregate: Q.geoAggregate, points: Q.points, features: Q.features, page: Q.page, exportRows: Q.exportRows, summary: Q.summary, row: Q.row }[msg.op];
    if (!fn) throw new LoadError('Opération inconnue.', 'bad_op');
    return fn(ds, msg.spec || {});
  },

  async drop(msg) { datasets.delete(msg.id); return { ok: true }; },
  async cancel(msg) { controllers.get(msg.target)?.abort(); return { ok: true }; },
};

self.onmessage = async (e) => {
  const msg = e.data; const t0 = performance.now();
  try {
    const result = await handlers[msg.type](msg);
    postMessage({ type: 'result', reqId: msg.reqId, result, ms: Math.round(performance.now() - t0) });
  } catch (err) {
    postMessage({ type: 'error', reqId: msg.reqId, error: { message: err.message || String(err), code: err.code || 'error', docKind: err.docKind } });
  }
};
