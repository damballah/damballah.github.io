// Vignettes autonomes (graphique ou carte) décrites par un objet sérialisable :
// utilisées par le tableau de bord, l'intégration dans un autre site et le rapport.
// Les données sont rechargées depuis data.gouv.fr à chaque affichage : la vignette reste à jour.
import { esc, fmtNum, fmtDate, truncate } from '../util.js';
import { LIMITS } from '../config.js';
import { loadResource } from '../loader.js';
import { engine, engineEpoch } from '../engine/client.js';
import { aggLabel } from '../engine/aggregate.js';
import { buildOption, mountChart } from './charts.js';
import { createMap } from './map.js';

const loads = new Map(); let epoch = -1;
export function loadTileResource(spec) {
  if (epoch !== engineEpoch()) { loads.clear(); epoch = engineEpoch(); }
  const key = 'tile-' + spec.resource.id;
  if (!loads.has(key)) loads.set(key, loadResource(spec.resource, key).then(res => ({ res, key })).catch(e => { loads.delete(key); throw e; }));
  return loads.get(key);
}

// Description sérialisable d'un graphique / d'une carte de la fiche d'un jeu.
export function makeSpec({ type, ds, desc, rec, mapCfg, filters, filterLabels, title }) {
  const resource = { id: desc.id, title: desc.title, url: desc.url, format: desc.format, size: desc.size, type: desc.type, cors: desc.cors, tabularReady: desc.tabularReady, service: desc.service, declaredFormat: desc.declaredFormat, mime: desc.mime, available: desc.available, lastModified: desc.lastModified };
  const spec = { v: 1, type, datasetId: ds.id, datasetTitle: ds.title, org: ds.organization?.name || '', page: ds.page, resource, filters: filters || [], filterLabels: filterLabels || [], title };
  if (type === 'chart') spec.rec = { kind: rec.kind, title: rec.title, params: rec.params };
  else { const { cand, ...m } = mapCfg; spec.map = { ...m, cand: { kind: cand.kind, columns: cand.columns } }; }
  return spec;
}

export async function queryChart(engineId, rec, filters) {
  const pr = rec.params;
  let result;
  if (rec.kind === 'hist') result = await engine.query(engineId, 'histogram', { col: pr.col, filters });
  else if (rec.kind === 'scatter') result = await engine.query(engineId, 'scatter', { x: pr.x, y: pr.y, filters, max: LIMITS.scatterMaxPoints });
  else result = await engine.query(engineId, 'groupBy', { key: pr.key, key2: pr.key2, measure: pr.measure, agg: pr.agg, filters, topN: rec.kind === 'pie' ? LIMITS.pieMaxCategories - 1 : pr.topN || (pr.key?.kind === 'category' ? LIMITS.barTopN : 0), sort: pr.sort, maxSeries: rec.kind === 'line' ? 6 : 8 });
  const empty = rec.kind === 'hist' ? !result.bins.length : rec.kind === 'scatter' ? !result.points.length : !result.categories.length;
  const built = empty ? null : buildOption(rec.kind === 'line' && result.categories.length < 3 ? 'bar' : rec.kind, result, { ...pr, stacked: pr.stacked });
  return { result, built };
}

export function resolveMapCfg(profile, m) {
  const cand = profile.geo.usable.find(c => c.kind === m.cand.kind && c.columns.join('|') === m.cand.columns.join('|'));
  if (!cand) throw new Error('La colonne géographique de cette carte n\'existe plus dans la ressource.');
  return { ...m, cand };
}

export async function drawMap(mu, engineId, cfg, filters, onTerritory) {
  if (cfg.mode === 'points') {
    const r = await engine.query(engineId, 'points', { cand: cfg.cand, filters, max: LIMITS.maxPoints, measure: cfg.measure });
    await mu.points({ geojson: r.geojson, title: 'Enregistrements localisés', valueLabel: cfg.measure });
    return { r, note: `${fmtNum(r.meta.valid)} point(s)` };
  }
  if (cfg.mode === 'features') {
    const r = await engine.query(engineId, 'features', { cand: cfg.cand, filters, max: LIMITS.maxFeatures, measure: cfg.measure });
    await mu.features({ geojson: r.geojson, title: 'Géométries' });
    return { r, note: `${fmtNum(r.meta.valid)} objet(s)` };
  }
  const terr = filters.find(f => f.op === 'territory' && f.level === cfg.level);
  const r = await engine.query(engineId, 'geoAggregate', { cand: cfg.cand, level: cfg.level, measure: cfg.measure, agg: cfg.agg, filters: filters.filter(f => f.op !== 'territory') });
  await mu.choropleth({ level: cfg.level, data: r.data, title: cfg.measure ? `${aggLabel(r.agg)} de ${cfg.measure}` : 'Nombre de lignes', selected: terr ? terr.code : [], onClick: onTerritory });
  return { r, note: `rapprochement ${(r.meta.matchRate * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} % · ${fmtNum(r.meta.territories)} territoire(s)` };
}

export function specTitle(spec) { return spec.title || (spec.type === 'chart' ? spec.rec.title : 'Carte'); }
export function sourceLine(spec, extra = '') {
  return `Source : ${spec.org ? spec.org + ' — ' : ''}« ${spec.datasetTitle} » (data.gouv.fr)${spec.filterLabels?.length ? ` · filtres : ${spec.filterLabels.join(' ; ')}` : ''}${extra ? ' · ' + extra : ''}`;
}

// Rendu d'une vignette dans un élément. Renvoie { chart, built, mu, cleanup }.
export async function renderTile(el, spec, { height = 340, header = true } = {}) {
  el.innerHTML = `${header ? `<header class="tilehead"><h3>${esc(specTitle(spec))}</h3><a class="xs" href="#/jeu/${encodeURIComponent(spec.datasetId)}?r=${encodeURIComponent(spec.resource.id)}" target="_top">${esc(truncate(spec.datasetTitle, 70))}</a></header>` : ''}
    <div class="tilebody" style="height:${height}px"><div class="loading"><span class="spinner"></span> Lecture des données…</div></div><div class="trace tiletrace"></div>`;
  const body = el.querySelector('.tilebody'); const trace = el.querySelector('.tiletrace');
  const out = { chart: null, built: null, mu: null, cleanup: () => { out.chart?._dvCleanup?.(); out.mu?.destroy(); } };
  try {
    const { res, key } = await loadTileResource(spec);
    if (spec.type === 'chart') {
      const { result, built } = await queryChart(key, spec.rec, spec.filters);
      if (!built) { body.innerHTML = '<div class="empty small">Aucune donnée avec ces filtres.</div>'; return out; }
      body.innerHTML = ''; out.built = built; out.chart = mountChart(body, built);
      trace.textContent = `${sourceLine(spec)} · ${fmtNum(result.meta.usedRows ?? result.meta.filteredRows)} ligne(s) · lu le ${fmtDate(res.profile.source.retrievedAt, true)}`;
    } else {
      body.innerHTML = ''; body.classList.add('mapwrap');
      out.mu = createMap(body, { domJump: false, cooperative: true });
      const cfg = resolveMapCfg(res.profile, spec.map);
      const { note } = await drawMap(out.mu, key, cfg, spec.filters);
      trace.textContent = `${sourceLine(spec)} · ${note} · lu le ${fmtDate(res.profile.source.retrievedAt, true)}`;
    }
  } catch (e) {
    body.innerHTML = `<div class="notice bad small" style="margin:10px"><span class="ico">⚠</span><div>${esc(e.message)}</div></div>`;
  }
  return out;
}

// Encodage d'une ou plusieurs vignettes dans une adresse (partage, intégration).
export function encodeSpec(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj)); let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decodeSpec(s) {
  try { const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/')); return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)))); } catch { return null; }
}
