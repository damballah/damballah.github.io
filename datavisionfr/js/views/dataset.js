// Fiche d'un jeu de données : métadonnées, choix de la ressource, analyse automatique et six espaces d'exploration.
import { catalog, tabular, tabularParams } from '../api.js';
import { LIMITS, FREQUENCIES, APP } from '../config.js';
import { esc, fmtNum, fmtBytes, fmtDate, relDate, mdLite, stripMd, truncate, h, go, toast, store, debounce, download, slugify } from '../util.js';
import { describeResource, planAccess, strategyLabel, sortResources } from '../access.js';
import { loadResource, loadLocalFile, modeLabel } from '../loader.js';
import { engine, call, resetEngine } from '../engine/client.js';
import { confidenceLevel } from '../engine/detect.js';
import { recommend, defaultAgg } from '../engine/recommend.js';
import { levelsFor, aggLabel } from '../engine/aggregate.js';
import { buildOption, mountChart, exportChart, miniTable, palette } from '../ui/charts.js';
import { createMap, quantileBreaks } from '../ui/map.js';
import { createTable } from '../ui/table.js';
import { exportTable } from '../ui/export.js';
import { makeSpec } from '../ui/widgets.js';
import { isFavorite, toggleFavorite, pushHistory, markSeen, pin } from '../space.js';
import { embedDialog } from './embedcode.js';
import { buildReport } from './report.js';
import { reportProblem } from './problem.js';
import { licenseLabel, zoneLabel, zoneNameMap, granularityLabel, errorBox } from './common.js';

const TABS = [['apercu', 'Vue d\'ensemble'], ['graphiques', 'Graphiques'], ['carte', 'Carte'], ['tableau', 'Tableau'], ['ressources', 'Ressources'], ['infos', 'Informations']];
const SEM = {
  measure: 'mesure', category: 'catégorie', identifier: 'identifiant', text: 'texte libre', date: 'date', year: 'année', boolean: 'oui/non',
  department_code: 'code département', region_code: 'code région', commune_code: 'code commune INSEE', postal_code: 'code postal', department_name: 'nom de département',
  region_name: 'nom de région', commune_name: 'nom de commune', latitude: 'latitude', longitude: 'longitude', lambert_x: 'X Lambert 93', lambert_y: 'Y Lambert 93',
  geopoint: 'point GPS', geometry: 'géométrie', url: 'lien web', constant: 'constante', unknown: 'indéterminé',
};
const LEVEL = { dep: 'département', reg: 'région', com: 'commune' };
const CAND = { com: 'Code commune INSEE', dep: 'Code département', reg: 'Code région', depname: 'Nom de département', regname: 'Nom de région', postal: 'Code postal', latlon: 'Latitude / longitude', lambert: 'Coordonnées Lambert 93', geopoint: 'Point GPS', geometry: 'Géométries' };
let engineSeq = 0;

// Vue partagée : JSON → UTF-8 → base64 « url » (sans + / =)
function encodeView(v) {
  const bytes = new TextEncoder().encode(JSON.stringify(v)); let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decodeView(s) {
  if (!s) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
}

export default async function datasetView(root, ctx) {
  const S = {
    params: ctx.params, ds: null, descs: [], cur: null, res: null, engineId: null, filters: [], tab: ctx.params.get('tab') || 'apercu',
    charts: [], mapUi: null, table: null, dirty: new Set(TABS.map(t => t[0])), loadReq: null, token: 0, names: null, mapCfg: null,
    view: { table: null, builder: null, map: null }, pending: decodeView(ctx.params.get('v')),
  };
  root.innerHTML = `<div class="crumbs"><a href="#/explorer">Explorer</a> › <span>Jeu de données</span></div><div id="head"><div class="card skeleton" style="height:140px"></div></div>
    <div id="respick"></div><input type="file" id="localfile" hidden><div id="status"></div><div class="tabs" role="tablist" id="tabs"></div><div class="filterbar" id="fbar" aria-live="polite"></div><div id="panes"></div>`;
  const $ = s => root.querySelector(s);

  // ---------- Chargement des métadonnées ----------
  try {
    [S.ds, S.names] = await Promise.all([catalog.dataset(ctx.id), zoneNameMap()]);
  } catch (e) {
    $('#head').innerHTML = errorBox(e, () => go('/jeu/' + encodeURIComponent(ctx.id)));
    return;
  }
  const ds = S.ds;
  document.title = `${ds.title} — DataVision France`;
  S.descs = sortResources((ds.resources || []).map(describeResource));
  pushHistory(ds); markSeen(ds.id, ds.last_update);
  renderHead();

  $('#tabs').innerHTML = TABS.map(([id, l]) => `<button role="tab" id="tab-${id}" aria-controls="pane-${id}" aria-selected="${id === S.tab}" tabindex="${id === S.tab ? 0 : -1}" data-tab="${id}">${l}${id === 'ressources' ? `<span class="count">${S.descs.length}</span>` : ''}</button>`).join('');
  $('#panes').innerHTML = TABS.map(([id]) => `<section role="tabpanel" id="pane-${id}" aria-labelledby="tab-${id}" ${id === S.tab ? '' : 'hidden'}></section>`).join('');
  $('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) setParam('tab', b.dataset.tab); });
  $('#tabs').addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const i = TABS.findIndex(t => t[0] === S.tab); const n = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length][0];
    setParam('tab', n); setTimeout(() => $(`#tab-${n}`).focus());
  });

  function setParam(k, v) {
    const p = new URLSearchParams(S.params); if (v) p.set(k, v); else p.delete(k);
    history.replaceState(null, '', `#/jeu/${encodeURIComponent(ctx.id)}?${p}`);
    S.params = p; onParams(p);
  }

  function onParams(p) {
    S.params = p;
    const tab = p.get('tab') || 'apercu';
    const r = p.get('r');
    if (p.get('v')) { S.pending = decodeView(p.get('v')); selectResource(r || S.cur?.id); }
    else if (r && r !== S.cur?.id) { selectResource(r); }
    if (tab !== S.tab) { S.tab = tab; showTab(); }
  }

  function showTab() {
    root.querySelectorAll('[role=tab]').forEach(b => { const on = b.dataset.tab === S.tab; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
    root.querySelectorAll('[role=tabpanel]').forEach(p => { p.hidden = p.id !== `pane-${S.tab}`; });
    renderTab(S.tab);
  }

  // ---------- En-tête ----------
  function renderHead() {
    const org = ds.organization || ds.owner;
    const zones = ds.spatial?.zones || [];
    const tc = ds.temporal_coverage;
    $('#head').innerHTML = `
      <div class="dshead stack">
        <div>
          <h1>${esc(ds.title)}</h1>
          <div class="meta" style="font-size:.88rem">
            <span>${org?.logo_thumbnail ? `<img src="${esc(org.logo_thumbnail)}" alt="" style="width:18px;height:18px;vertical-align:-4px;border-radius:4px"> ` : ''}${esc(org?.name || [org?.first_name, org?.last_name].filter(Boolean).join(' ') || 'Producteur non renseigné')}</span>
            <span>Publié le ${esc(fmtDate(ds.created_at))}</span><span>Mis à jour ${esc(relDate(ds.last_update))}</span>
            <span>${esc(licenseLabel(ds.license))}</span>
          </div>
          <p class="muted" style="margin:8px 0 0;max-width:900px">${esc(truncate(ds.description_short || stripMd(ds.description), 320))}</p>
        </div>
        <div class="row headtools"><button class="btn" type="button" id="fav" aria-pressed="${isFavorite(ds.id)}">${isFavorite(ds.id) ? '★ Suivi' : '☆ Suivre'}</button><button class="btn primary" type="button" id="share">🔗 Partager cette vue</button><button class="btn" type="button" id="report" title="Rapport imprimable ou en PDF">🖨 Rapport PDF</button><button class="btn" type="button" id="problem" title="Signaler un problème au producteur">⚑ Signaler un problème</button><a class="btn" href="${esc(ds.page)}" target="_blank" rel="noopener">Fiche originale sur data.gouv.fr ↗</a></div>
      </div>
      <div class="synth">
        <div><div class="l">Ressources</div><div class="v">${S.descs.length} (${S.descs.filter(d => ['direct', 'tabular', 'service'].includes(planAccess(d).strategy)).length} de données)</div></div>
        <div><div class="l">Formats</div><div class="v">${esc([...new Set(S.descs.map(d => d.format).filter(Boolean))].slice(0, 5).join(', ') || '—')}</div></div>
        <div><div class="l">Période couverte</div><div class="v">${tc ? `${esc(tc.start ? fmtDate(tc.start) : '…')} → ${esc(tc.end ? fmtDate(tc.end) : '…')}` : '<span class="muted">non déclarée</span>'}</div></div>
        <div><div class="l">Couverture géographique</div><div class="v">${zones.length ? esc(zones.slice(0, 3).map(z => zoneLabel(z, S.names)).join(', ')) + (zones.length > 3 ? '…' : '') : '<span class="muted">non déclarée</span>'}${ds.spatial?.granularity && ds.spatial.granularity !== 'other' ? `<div class="xs muted">maille : ${esc(granularityLabel(ds.spatial.granularity))}</div>` : ''}</div></div>
        <div><div class="l">Fréquence</div><div class="v">${esc(FREQUENCIES[ds.frequency] || ds.frequency || '—')}</div></div>
        <div id="synth-rows"><div class="l">Lignes / colonnes</div><div class="v muted">après analyse</div></div>
      </div>`;
    const usable = S.descs.filter(d => ['direct', 'tabular', 'service'].includes(planAccess(d).strategy));
    $('#respick').innerHTML = S.descs.length ? `<div class="respick">
      <label for="rsel" class="small" style="font-weight:600">Ressource explorée</label>
      <select id="rsel">${S.descs.map(d => { const p = planAccess(d); return `<option value="${esc(d.id)}">${p.strategy === 'none' ? '⊘ ' : ''}${esc(truncate(d.title, 90))} — ${esc((d.format || '?').toUpperCase())}${d.size ? ', ' + fmtBytes(d.size) : ''}${d.type !== 'main' ? ` (${esc(d.type)})` : ''}</option>`; }).join('')}</select>
      <span class="xs muted">${usable.length} fichier(s) de données sur ${S.descs.length} ressource(s) ; les autres s'affichent en aperçu ou en lien</span></div>` : '';
    $('#rsel')?.addEventListener('change', e => setParam('r', e.target.value));
    $('#share').onclick = openShare;
    $('#fav').onclick = () => { const on = toggleFavorite(ds); $('#fav').textContent = on ? '★ Suivi' : '☆ Suivre'; $('#fav').setAttribute('aria-pressed', on); toast(on ? 'Jeu suivi : vous serez prévenu de ses mises à jour (Mon espace).' : 'Ce jeu n\'est plus suivi.'); };
    $('#report').onclick = () => { if (!S.res) { toast('Attendez la fin de l\'analyse pour produire le rapport.', 'bad'); return; } buildReport(reportCtx()); };
    $('#problem').onclick = () => reportProblem({ ds, cur: S.cur, res: S.res, error: S.error });
  }

  // ---------- Sélection et analyse d'une ressource ----------
  async function selectResource(rid) {
    const d = S.descs.find(x => x.id === rid) || S.descs.find(x => ['direct', 'tabular', 'service'].includes(planAccess(x).strategy)) || S.descs.find(x => planAccess(x).strategy !== 'none') || S.descs[0];
    if (!d) { $('#status').innerHTML = '<div class="notice warn"><span class="ico">ⓘ</span><div>Ce jeu de données ne contient aucune ressource.</div></div>'; S.res = null; markAllDirty(); showTab(); return; }
    if ($('#rsel')) $('#rsel').value = d.id;
    S.cur = d; S.res = null; S.filters = []; S.mapCfg = null; S.view = { table: null, builder: null, map: null }; renderFilterBar();
    if (!S.keepLocal) S.localFile = null;
    stopLoading(false);
    if (S.engineId) engine.drop(S.engineId).catch(() => {});
    const my = ++S.token;
    S.engineId = `ds${++engineSeq}`;
    markAllDirty(); showTab();
    const plan = planAccess(d);
    $('#synth-rows').innerHTML = '<div class="l">Lignes / colonnes</div><div class="v muted">…</div>';
    S.viewer = null; destroyViewerMap();
    if (['preview', 'wms', 'link'].includes(plan.strategy)) { S.error = null; S.progress = null; S.viewer = { kind: plan.strategy === 'preview' ? plan.kind : plan.strategy, url: d.url, desc: d, plan }; renderStatus(); markAllDirty(); showTab(); return; }
    if (plan.strategy === 'none') { S.error = Object.assign(new Error(plan.reasons.join(' ')), { code: plan.code, plan }); renderStatus(); markAllDirty(); showTab(); return; }
    S.error = null; S.progress = { phase: 'start' }; S.loading = true; renderStatus();
    try {
      const p = loadResource(d, S.engineId, pr => { if (my === S.token) { S.progress = pr; renderStatus(); } }, S.loadOpts);
      const res = await p;
      if (my !== S.token) return;
      S.res = res; S.progress = null; S.loading = false;
      applyPending();
      await applyCommune();
    } catch (e) {
      if (my !== S.token) return;
      S.loading = false;
      if (e.code === 'document' || e.code === 'wms') S.viewer = { kind: e.code === 'wms' ? 'wms' : (e.docKind === 'html' ? 'link' : e.docKind || 'link'), url: d.url, desc: d, note: e.message };
      else S.error = e;
      S.progress = null;
    }
    renderStatus(); markAllDirty(); showTab();
  }

  // ---------- Fichier téléchargé sur l'ordinateur (archive acceptée telle quelle) ----------
  $('#localfile').addEventListener('change', e => { const f = e.target.files[0]; if (f) loadLocal(f, S.pickRid); S.pickRid = null; });
  function pickLocal(rid) {
    const inp = $('#localfile');
    inp.value = ''; S.pickRid = rid || null;
    inp.click();
  }
  async function loadLocal(file, rid, opts = {}) {
    if (rid && rid !== S.cur?.id) { const d = S.descs.find(x => x.id === rid); if (d) { S.cur = d; if ($('#rsel')) $('#rsel').value = d.id; } }
    stopLoading(false);
    if (S.engineId) engine.drop(S.engineId).catch(() => {});
    const my = ++S.token;
    S.viewer = null; destroyViewerMap();
    S.engineId = `ds${++engineSeq}`; S.localFile = file; S.res = null; S.filters = []; S.mapCfg = null; S.view = { table: null, builder: null, map: null }; renderFilterBar();
    S.error = null; S.progress = { phase: 'read-local', total: file.size }; S.loading = true; renderStatus(); markAllDirty(); showTab();
    try {
      const p = loadLocalFile(file, S.engineId, pr => { if (my === S.token) { S.progress = pr; renderStatus(); } }, opts);
      const res = await p;
      if (my !== S.token) return;
      S.res = res; S.progress = null; S.loading = false;
      applyPending();
    } catch (e) {
      if (my !== S.token) return;
      S.loading = false;
      if (e.code === 'document' && ['pdf', 'image'].includes(e.docKind)) { S.viewer = { kind: e.docKind, url: URL.createObjectURL(file), local: true, desc: { id: null, title: file.name, format: (file.name.split('.').pop() || '').toLowerCase() }, note: e.message }; }
      else { S.error = e; S.error.local = true; }
      S.progress = null;
    }
    renderStatus(); markAllDirty(); showTab();
  }
  const localHelp = () => `<span class="xs muted">Téléchargez le fichier, puis choisissez-le sur votre ordinateur : archives .zip et .gz acceptées telles quelles, le site les décompresse lui-même.</span>`;

  // ---------- Visualiseur : PDF, images, documents, pages web, couches WMS ----------
  function destroyViewerMap() { S.viewerMap?.destroy(); S.viewerMap = null; }
  const OFFICE = ['doc', 'docx', 'xls', 'ppt', 'pptx', 'odt', 'odp'];
  function renderViewer(el) {
    const v = S.viewer; const d = v.desc || S.cur; const fmt = (d?.format || '').toLowerCase();
    $('#synth-rows').innerHTML = `<div class="l">Type</div><div class="v">${v.kind === 'wms' ? 'couche cartographique' : 'document'}</div>`;
    const open = `<a class="btn small" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">Ouvrir dans un nouvel onglet ↗</a>`;
    const other = S.descs.filter(x => x.id !== d?.id && ['direct', 'tabular', 'service'].includes(planAccess(x).strategy)).length;
    const otherTxt = other ? `<span class="small muted">Ce jeu contient ${other} autre(s) ressource(s) de données : choisissez-la ci-dessus pour obtenir graphiques et carte.</span>` : '';
    let body = '';
    if (v.kind === 'pdf') body = `<iframe class="docview" src="${esc(v.url)}" title="Aperçu du document PDF"></iframe><p class="xs muted">Si l'aperçu reste vide, le serveur du producteur interdit l'affichage intégré : utilisez « Ouvrir dans un nouvel onglet ».</p>`;
    else if (v.kind === 'image') body = `<div class="imgview"><img src="${esc(v.url)}" alt="${esc(d?.title || 'Image de la ressource')}"></div>`;
    else if (v.kind === 'wms') body = `<div class="row small" id="wmsbar" style="margin-bottom:8px"><span class="spinner"></span> Lecture des couches du service…</div><div id="wmsmap" class="mapwrap"></div>`;
    else if (OFFICE.includes(fmt) && !v.local) body = `<iframe class="docview" src="https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(v.url)}" title="Aperçu du document"></iframe><p class="xs muted">Aperçu fourni par le visualiseur en ligne de Microsoft Office ; il ne fonctionne que si le fichier est accessible publiquement.</p>`;
    else body = `<p>${d?.type === 'api' || fmt === 'api' ? 'Cette ressource est une <b>API</b> : un service que les programmes interrogent. Sa documentation et ses données se consultent chez le producteur.' : fmt === '7z' || fmt === 'rar' ? 'Archive <b>' + esc(fmt.toUpperCase()) + '</b> : ce format de compression ne peut pas être ouvert par un navigateur. Décompressez-la sur votre ordinateur, puis choisissez le fichier de données obtenu avec « Analyser le fichier téléchargé ».' : 'Cette ressource est une <b>page web ou un document</b> publié par le producteur, pas un fichier de données.'}</p>`;
    el.innerHTML = `<div class="card pad" style="margin-bottom:14px"><div class="row" style="margin-bottom:8px"><b>${esc(d?.title || 'Ressource')}</b><span class="chip fmt">${esc(fmt || v.kind)}</span><span class="spacer"></span>${open}<button class="btn small" id="pickloc">📂 Analyser un fichier téléchargé…</button></div>
      ${v.note ? `<p class="small muted">${esc(v.note)}</p>` : ''}${body}<div class="row" style="margin-top:8px">${otherTxt}</div></div>`;
    $('#pickloc').addEventListener('click', () => pickLocal());
    if (v.kind === 'wms') mountWms(v, d);
  }
  async function mountWms(v, d) {
    const svc = d?.service?.kind === 'wms' ? d.service : (() => { try { const u = new URL(v.url); return { base: `${u.origin}${u.pathname}`, layers: [...u.searchParams].find(([k]) => k.toLowerCase() === 'layers')?.[1] || null, capabilities: `${u.origin}${u.pathname}?SERVICE=WMS&REQUEST=GetCapabilities` }; } catch { return null; } })();
    const bar = $('#wmsbar');
    if (!svc) { bar.textContent = 'Adresse de service WMS invalide.'; return; }
    let layers = svc.layers ? svc.layers.split(',').map(n => ({ name: n, title: n })) : [];
    try { const caps = await call('wmsLayers', { url: svc.capabilities, limits: LIMITS }); if (caps?.length) layers = svc.layers ? layers.map(l => caps.find(c => c.name === l.name) || l) : caps; }
    catch (e) { if (!layers.length) { bar.innerHTML = `<span>Le service n'a pas pu être interrogé depuis le navigateur (${esc(e.message)}). Ouvrez-le chez le producteur.</span>`; return; } }
    if (!S.viewer || S.viewer !== v) return;
    destroyViewerMap();
    S.viewerMap = createMap($('#wmsmap'), {});
    if (!S.viewerMap) return;
    const show = async name => {
      await S.viewerMap.wms(svc.base, name);
      const l = layers.find(x => x.name === name);
      if (l?.bbox) S.viewerMap.map.fitBounds([[l.bbox[0], l.bbox[1]], [l.bbox[2], l.bbox[3]]], { padding: 20, maxZoom: 14 });
    };
    bar.innerHTML = `${layers.length > 1 ? `Couche : <select id="wmssel">${layers.map(l => `<option value="${esc(l.name)}">${esc(l.title || l.name)}</option>`).join('')}</select>` : `Couche : <b>${esc(layers[0]?.title || layers[0]?.name || '?')}</b>`}<span class="xs muted" style="margin-left:8px">Image fournie par le serveur du producteur (${layers.length} couche(s) disponible(s)).</span>`;
    $('#wmssel')?.addEventListener('change', e => show(e.target.value));
    if (layers[0]) show(layers[0].name);
  }

  // ---------- Encart « ma commune » : commune / département / France ----------
  async function renderCommuneBox(el) {
    const c = S.commune;
    if (!c.cand) { el.innerHTML = `<div class="notice warn" style="margin-bottom:14px"><span class="ico">📍</span><div>Ce jeu ne contient pas de colonne de code commune exploitable : impossible d'y situer <b>${esc(c.nom)}</b>. Les chiffres ci-dessous portent sur l'ensemble du fichier.</div></div>`; return; }
    el.innerHTML = `<div class="card pad communebox" style="margin-bottom:16px"><h2 style="font-size:1.1rem;margin:0 0 4px">📍 ${esc(c.nom)} comparée à ${esc(c.depNom)} et à la France</h2><div class="loading"><span class="spinner"></span> Calcul…</div></div>`;
    const box = el.firstElementChild;
    const base = filtersFor().filter(f => f.op !== 'territory');
    const ms = S.res.profile.columns.filter(x => x.semantic === 'measure').slice(0, 4);
    const rows = [];
    try {
      const specs = [{ name: null, agg: 'count', label: 'Nombre de lignes' }, ...ms.map(m => ({ name: m.name, agg: defaultAgg(m).agg, label: m.name }))];
      const hasDep = levelsFor(c.cand).includes('dep');
      for (const sp of specs) {
        const com = await engine.query(S.engineId, 'geoAggregate', { cand: c.cand, level: 'com', measure: sp.name, agg: sp.agg, filters: base });
        const dep = hasDep ? await engine.query(S.engineId, 'geoAggregate', { cand: c.cand, level: 'dep', measure: sp.name, agg: sp.agg, filters: base }) : null;
        const fr = await engine.query(S.engineId, 'summary', { filters: base, measures: sp.name ? [sp.name] : [] });
        const vc = com.data.find(d => d.code === c.code)?.value ?? null;
        const vd = dep?.data.find(d => d.code === c.dep)?.value ?? null;
        const vf = sp.agg === 'count' ? fr.filteredRows : sp.agg === 'avg' ? fr.measures[sp.name]?.mean : fr.measures[sp.name]?.sum;
        rows.push({ ...sp, vc, vd, vf, perHab: sp.agg === 'sum' || sp.agg === 'count' });
      }
    } catch (e) { box.innerHTML += `<p class="small" style="color:var(--bad)">${esc(e.message)}</p>`; return; }
    const ph = (v, pop) => (v === null || !pop ? '—' : fmtNum(v / pop * 1000));
    box.querySelector('.loading').remove();
    box.insertAdjacentHTML('beforeend', `<p class="xs muted" style="margin:0 0 8px">Populations INSEE : ${esc(c.nom)} ${fmtNum(c.population)} hab., ${esc(c.depNom)} ${fmtNum(c.depPop)} hab., France ${fmtNum(c.frPop)} hab. Le « pour 1 000 habitants » rend comparables des territoires de tailles différentes.</p>
      <div class="tablewrap" style="max-height:none"><table class="data"><thead><tr><th>Indicateur</th><th>Agrégation</th><th class="n">${esc(c.nom)}</th><th class="n">${esc(c.depNom)}</th><th class="n">France (fichier entier)</th><th class="n">${esc(c.nom)} /1 000 hab.</th><th class="n">${esc(c.depNom)} /1 000 hab.</th><th class="n">France /1 000 hab.</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td>${esc(r.label)}</td><td>${esc(aggLabel(r.agg))}</td><td class="n">${r.vc === null ? '<span class="muted">absente</span>' : fmtNum(r.vc)}</td><td class="n">${fmtNum(r.vd)}</td><td class="n">${fmtNum(r.vf)}</td>${r.perHab ? `<td class="n"><b>${ph(r.vc, c.population)}</b></td><td class="n">${ph(r.vd, c.depPop)}</td><td class="n">${ph(r.vf, c.frPop)}</td>` : '<td class="n muted" colspan="3">sans objet (moyenne)</td>'}</tr>`).join('')}</tbody></table></div>
      ${rows.every(r => r.vc === null) ? `<p class="small" style="color:var(--warn)">${esc(c.nom)} n'apparaît pas dans ce fichier (avec les filtres actuels).</p>` : ''}
      <p class="xs muted" style="margin:6px 0 0">« France » = total du fichier : si le jeu ne couvre qu'une partie du territoire, le taux national est sous-estimé. Les graphiques, la carte et le tableau sont filtrés sur ${esc(c.nom)} (filtre retirable ci-dessus).</p>`);
  }

  // ---------- Vignettes : tableau de bord, intégration ----------
  function guardLocal() {
    if (S.res?.mode === 'local') { toast('Ce graphique vient d\'un fichier de votre ordinateur : il ne peut pas être relu ailleurs. Utilisez la ressource en ligne.', 'bad'); return false; }
    return true;
  }
  const chartSpec = rec => makeSpec({ type: 'chart', ds, desc: S.cur, rec, filters: filtersFor(), filterLabels: S.filters.map(f => f.label), title: rec.title });
  const mapSpec = () => makeSpec({ type: 'map', ds, desc: S.cur, mapCfg: S.mapCfg, filters: S.filters.map(({ label, names, ...f }) => f), filterLabels: S.filters.map(f => f.label), title: `${S.mapCfg.measure ? `${aggLabel(S.mapCfg.agg)} de ${S.mapCfg.measure}` : 'Nombre de lignes'}${S.mapCfg.level ? ` par ${LEVEL[S.mapCfg.level]}` : ''}` });
  function pinSpec(spec) {
    if (!guardLocal()) return;
    const r = pin(spec);
    toast(r.ok ? `Épinglé dans votre tableau de bord (${r.count} vignette(s)) — Mon espace › Tableau de bord.` : r.message, r.ok ? undefined : 'bad');
  }
  function reportCtx() {
    return { ds, cur: S.cur, res: S.res, filters: S.filters, filtersFor, mapCfg: S.mapCfg, engineId: S.engineId, builder: S.view.builder, commune: S.commune };
  }

  // ---------- Partage de la vue exacte ----------
  function currentView() {
    const v = { r: S.cur?.id };
    if (S.filters.length) v.f = S.filters;
    if (S.mapCfg) { const { cand, ...m } = S.mapCfg; v.m = { ...m, cand: cand ? { kind: cand.kind, columns: cand.columns } : null }; }
    if (S.view.map) v.mv = S.view.map;
    if (S.view.builder) v.b = S.view.builder;
    if (S.table) S.view.table = S.table.snapshot();
    const t = S.view.table;
    if (t && (t.page > 1 || t.size !== 50 || t.sort || Object.keys(t.colFilters).length || t.search || t.hidden.some(n => n !== '__geometrie'))) v.t = t;
    return v;
  }
  function shareUrl() {
    const p = new URLSearchParams();
    if (S.cur) p.set('r', S.cur.id);
    p.set('tab', S.tab);
    const v = currentView();
    if (Object.keys(v).length > 1) p.set('v', encodeView(v));
    return `${location.origin}${location.pathname}#/jeu/${encodeURIComponent(ctx.id)}?${p}`;
  }
  // Arrivée depuis « Ma commune » (?commune=INSEE) : filtre sur la commune et comparaison département / France.
  async function applyCommune() {
    const code = S.params.get('commune');
    S.commune = null;
    if (!code || !S.res) return;
    let info = null; try { info = await call('geoInfo', { code }); } catch { /* */ }
    if (!info) return;
    const cand = S.res.profile.geo.usable.find(c => levelsFor(c).includes('com'));
    S.commune = { ...info, cand: cand || null };
    if (cand && !S.filters.some(f => f.op === 'territory')) {
      S.filters.push({ op: 'territory', cand: { kind: cand.kind, idx: cand.idx, columns: cand.columns }, level: 'com', code: [info.code], names: { [info.code]: info.nom }, label: `commune : ${info.nom}` });
      renderFilterBar();
    }
  }

  function applyPending() {
    const v = S.pending; S.pending = null;
    if (!v || !S.res || (v.r && v.r !== S.cur?.id)) return;
    const p = S.res.profile; const names = new Set(p.columns.map(c => c.name));
    S.filters = (v.f || []).filter(f => (f.op === 'territory' ? f.cand?.columns?.every(c => names.has(c)) && Array.isArray(f.code) : names.has(f.col)));
    if (v.m) {
      const cand = v.m.cand && p.geo.candidates.find(c => c.kind === v.m.cand.kind && c.columns.join('|') === v.m.cand.columns.join('|'));
      if (cand) S.mapCfg = { ...v.m, cand };
    }
    S.view = { table: v.t || null, builder: v.b || null, map: v.mv || null };
    // le lien a été appliqué : on le retire de l'adresse pour qu'il ne soit pas réappliqué
    const q = new URLSearchParams(S.params); q.delete('v'); history.replaceState(null, '', `#/jeu/${encodeURIComponent(ctx.id)}?${q}`); S.params = q;
    renderFilterBar();
    const lost = (v.f || []).length - S.filters.length;
    toast(lost > 0 ? `Vue partagée restaurée (${lost} filtre(s) ne correspondent plus aux données et ont été ignorés).` : 'Vue partagée restaurée.');
  }
  function openShare() {
    const url = shareUrl();
    const items = [`le jeu « ${S.ds.title} »`];
    if (S.cur) items.push(`la ressource « ${S.cur.title} »`);
    items.push(`l'onglet « ${(TABS.find(t => t[0] === S.tab) || [, ''])[1]} »`);
    if (S.filters.length) items.push(`${S.filters.length} filtre(s) : ${S.filters.map(f => f.label).join(' ; ')}`);
    if (S.mapCfg) items.push('les réglages de la carte' + (S.view.map ? ' et son cadrage (zoom, position)' : ''));
    if (S.view.builder) items.push('le graphique construit');
    const t = S.view.table;
    if (t && (t.sort || Object.keys(t.colFilters).length || t.search || t.page > 1)) items.push('le tableau (tri, filtres de colonnes, page)');
    const dlg = h(`<dialog class="sharedlg" aria-labelledby="shtitle"><form method="dialog">
      <div class="row" style="flex-wrap:nowrap;gap:10px;margin-bottom:6px"><span class="brandmark" aria-hidden="true"></span><h2 id="shtitle" style="margin:0">Partager cette vue</h2></div>
      <p class="small muted">Toute personne qui ouvre ce lien arrive exactement ici. Les données sont rechargées depuis data.gouv.fr : elle verra leur version du moment.</p>
      <div class="row" style="flex-wrap:nowrap"><input type="text" readonly value="${esc(url)}" aria-label="Lien de partage" style="flex:1;min-width:0"><button class="btn primary" type="button" id="shcopy">Copier</button></div>
      <p class="small" style="margin:12px 0 4px"><b>Le lien ouvre :</b></p><ul class="small">${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>
      ${S.res?.mode === 'local' ? '<div class="notice warn small"><span class="ico">⚠</span><div>Vous analysez un fichier de votre ordinateur : il n\'est pas envoyé. Le lien ouvrira la ressource en ligne correspondante, que la personne devra éventuellement télécharger elle aussi.</div></div>' : ''}
      ${url.length > 2000 ? '<p class="xs muted">Lien long : certaines messageries peuvent le couper. Copiez-le en entier.</p>' : ''}
      <div class="row" style="justify-content:flex-end;margin-top:12px">${navigator.share ? '<button class="btn" type="button" id="shnative">Envoyer…</button>' : ''}<button class="btn" value="close">Fermer</button></div>
    </form></dialog>`);
    document.body.append(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    const inp = dlg.querySelector('input');
    dlg.querySelector('#shcopy').onclick = async () => {
      try { await navigator.clipboard.writeText(url); } catch { inp.select(); document.execCommand('copy'); }
      dlg.querySelector('#shcopy').textContent = 'Copié ✓';
    };
    dlg.querySelector('#shnative')?.addEventListener('click', () => navigator.share({ title: S.ds.title, url }).catch(() => {}));
    dlg.showModal(); inp.focus(); inp.select();
  }

  // Annulation : on arrête net le moteur d'analyse (le téléchargement en cours est coupé avec lui).
  function stopLoading(showMsg) {
    if (!S.loading) return;
    S.loading = false; S.token++;
    resetEngine();
    S.engineId = null; S.progress = null; S.res = null;
    if (showMsg) {
      S.error = Object.assign(new Error('Le téléchargement et la lecture ont été arrêtés. Vous pouvez relancer l\'analyse ou choisir une autre ressource.'), { code: 'aborted' });
      if (S.localFile) S.error.local = true;
      renderStatus(); markAllDirty(); showTab();
    }
  }

  function markAllDirty() { TABS.forEach(t => S.dirty.add(t[0])); S.charts.forEach(c => c?._dvCleanup?.()); S.charts = []; }

  function renderStatus() {
    const el = $('#status');
    if (S.progress) {
      const pr = S.progress;
      const pct = pr.total ? Math.min(100, Math.round(pr.loaded / pr.total * 100)) : null;
      const rowsTxt = pr.rows ? ` · ${fmtNum(pr.rows)} lignes lues` : '';
      const label = ({ stream: `Lecture complète de la ressource${pr.loaded ? ` : ${fmtBytes(pr.loaded)}${pr.total ? ` sur ${fmtBytes(pr.total)}` : ''}` : '…'}${rowsTxt}`, download: `Téléchargement de la ressource${pr.loaded ? ` : ${fmtBytes(pr.loaded)}${pr.total ? ` sur ${fmtBytes(pr.total)}` : ''}` : '…'}`, parse: 'Lecture du fichier et détection du format…', profile: 'Profilage des colonnes, détection des dates, catégories et codes géographiques…', 'tabular-profile': 'Interrogation de l\'API tabulaire de data.gouv.fr…', 'read-local': `Lecture complète du fichier de votre ordinateur${pr.loaded ? ` : ${fmtBytes(pr.loaded)}` : ''}${pr.total ? ` sur ${fmtBytes(pr.total)}` : ''}${rowsTxt}` })[pr.phase] || 'Préparation de l\'analyse…';
      el.innerHTML = `<div class="card pad" style="margin-bottom:14px"><div class="row"><span class="spinner"></span><b>Ressource en cours d'analyse</b><span class="spacer"></span><button class="btn small" id="cancel">Annuler</button></div><p class="small muted" style="margin:6px 0">${esc(label)}</p><div class="progress"><i style="width:${pct ?? 15}%"></i></div></div>`;
      $('#cancel').onclick = () => stopLoading(true);
      return;
    }
    if (S.viewer) return renderViewer(el);
    if (S.error) {
      $('#synth-rows').innerHTML = '<div class="l">Lignes / colonnes</div><div class="v muted">non analysée</div>';
      const e = S.error; const plan = e.plan || planAccess(S.cur);
      el.innerHTML = `<div class="notice ${e.code === 'aborted' ? 'info' : 'warn'}" style="margin-bottom:14px"><span class="ico">${e.code === 'aborted' ? 'ⓘ' : '⊘'}</span><div>
        <b>${e.code === 'aborted' ? 'Analyse annulée.' : plan.strategy === 'none' ? 'Ressource non exploitable dans le navigateur' : 'Analyse impossible pour cette ressource'}</b><br>${esc(e.message)}
        ${e.attempts?.length ? `<ul class="small">${e.attempts.map(a => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
        <div class="row" style="margin-top:8px">${(!['unsupported_format', 'api', 'cors', 'too_large', 'service_unusable'].includes(e.code) && !e.local) || e.code === 'aborted' ? `<button class="btn small" id="retry">${e.code === 'aborted' ? 'Relancer l\'analyse' : 'Réessayer'}</button>` : ''}<button class="btn small primary" id="pickloc">📂 Analyser le fichier téléchargé…</button><a class="btn small" href="${esc(S.cur.url)}" target="_blank" rel="noopener noreferrer">Ouvrir / télécharger le fichier d'origine ↗</a>${S.cur.preview ? `<a class="btn small" href="${esc(S.cur.preview)}" target="_blank" rel="noopener">Aperçu sur explore.data.gouv.fr ↗</a>` : ''}
        ${S.descs.filter(x => x.id !== S.cur.id && planAccess(x).strategy !== 'none').length ? '<span class="small muted">ou choisissez une autre ressource ci-dessus.</span>' : ''}</div><div style="margin-top:6px">${localHelp()}</div></div></div>`;
      $('#retry')?.addEventListener('click', () => (e.local && S.localFile ? loadLocal(S.localFile) : selectResource(S.cur.id)));
      $('#pickloc').addEventListener('click', () => pickLocal());
      return;
    }
    if (S.res) {
      const p = S.res.profile;
      $('#synth-rows').innerHTML = `<div class="l">Lignes / colonnes</div><div class="v num">${fmtNum(S.res.tabularTotal ?? p.rowCount)} × ${p.columnCount}</div>${p.partial ? `<div class="xs muted">${fmtNum(p.rowCount)} analysées</div>` : ''}`;
      const notes = [...(p.read?.notes || [])];
      el.innerHTML = `${p.partial ? `<div class="notice warn" style="margin-bottom:10px"><span class="ico">◐</span><div><b>Lecture arrêtée avant la fin.</b> ${esc(p.partialReason || '')}${S.res.mode !== 'local' ? `<div class="row" style="margin-top:6px"><button class="btn small" id="pickloc2">📂 Analyser plutôt le fichier téléchargé…</button>${localHelp()}</div>` : ''}</div></div>` : ''}
        <div class="notice ok" style="margin-bottom:12px"><span class="ico">✓</span><div><b>Analyse terminée</b> — ${esc(modeLabel(S.res))} · ${fmtNum(p.rowCount)} lignes, ${p.columnCount} colonnes${p.read?.format ? ` · format lu : ${esc(p.read.format)}` : ''}${p.read?.encoding ? ` · ${esc(p.read.encoding)}` : ''}${p.read?.delimiter ? ` · séparateur « ${esc(p.read.delimiter)} »` : ''}.
        ${notes.length ? `<details class="small"><summary>${notes.length} remarque(s) de lecture</summary><ul>${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></details>` : ''}
        ${p.read?.sheets?.length > 1 ? `<div class="row small" style="margin-top:6px">${/sqlite|gpkg|geopackage/i.test(p.read.format || '') ? 'Table' : /service/i.test(p.read.format || '') ? 'Couche' : 'Feuille'} : <select id="sheetsel">${p.read.sheets.map(s => `<option value="${esc(s.name)}" ${s.name === p.read.sheet ? 'selected' : ''}>${esc(s.title && s.title !== s.name ? `${s.title} (${s.name})` : s.name)}</option>`).join('')}</select></div>` : ''}
        ${p.read?.zipCandidates?.filter(c => c.ok).length > 1 ? `<div class="row small" style="margin-top:6px">Fichier de l'archive : <select id="zipsel">${p.read.zipCandidates.filter(c => c.ok).map(c => `<option ${c.name === p.read.zipEntry ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>` : ''}
        </div></div>`;
      $('#pickloc2')?.addEventListener('click', () => pickLocal());
      $('#sheetsel')?.addEventListener('change', e => { if (S.res.mode === 'local') loadLocal(S.localFile, null, { sheet: e.target.value }); else { S.loadOpts = { sheet: e.target.value }; selectResource(S.cur.id); } });
      $('#zipsel')?.addEventListener('change', e => { if (S.res.mode === 'local') loadLocal(S.localFile, null, { entry: e.target.value }); else { S.loadOpts = { entry: e.target.value }; selectResource(S.cur.id); } });
      return;
    }
    el.innerHTML = '';
  }

  // ---------- Filtres croisés ----------
  function renderFilterBar() {
    const el = $('#fbar');
    if (!S.filters.length) { el.innerHTML = S.res ? '<span class="xs muted">Astuce : cliquez sur un territoire de la carte ou sur une barre d\'un graphique pour filtrer toute la ressource.</span>' : ''; return; }
    el.innerHTML = `<span class="small" style="font-weight:600">Filtres actifs :</span>${S.filters.map((f, i) => `<span class="chip info">${esc(f.label)} <button data-i="${i}" aria-label="Retirer le filtre ${esc(f.label)}">✕</button></span>`).join('')}<button class="btn small ghost" id="clearf">Tout effacer</button>`;
    el.querySelectorAll('[data-i]').forEach(b => { b.onclick = () => { S.filters.splice(+b.dataset.i, 1); filtersChanged(); }; });
    $('#clearf').onclick = () => { S.filters = []; filtersChanged(); };
  }
  function filtersChanged() {
    renderFilterBar();
    TABS.forEach(t => { if (['apercu', 'graphiques', 'carte', 'tableau'].includes(t[0])) S.dirty.add(t[0]); });
    S.charts.forEach(c => c?._dvCleanup?.()); S.charts = [];
    renderTab(S.tab, true);
  }
  function addCategoryFilter(col, value) {
    if (value === undefined || value === null || String(value).startsWith('Autres (')) return;
    const i = S.filters.findIndex(f => f.col === col && f.op === 'eq');
    const f = { col, op: 'eq', value: String(value), label: `${col} = ${value}` };
    if (i >= 0) S.filters[i] = f; else S.filters.push(f);
    filtersChanged(); toast(`Filtre ajouté : ${f.label}`);
  }
  function toggleTerritory(cand, level, code, label) {
    let f = S.filters.find(x => x.op === 'territory');
    if (f && (f.level !== level || f.cand.kind !== cand.kind)) { S.filters = S.filters.filter(x => x !== f); f = null; }
    if (!f) { f = { op: 'territory', cand: { kind: cand.kind, idx: cand.idx, columns: cand.columns }, level, code: [], names: {} }; S.filters.push(f); }
    const i = f.code.indexOf(code);
    if (i >= 0) { f.code.splice(i, 1); delete f.names[code]; } else { f.code.push(code); f.names[code] = label; }
    if (!f.code.length) S.filters = S.filters.filter(x => x !== f);
    f.label = `${LEVEL[level]} : ${f.code.map(c => f.names[c]).join(', ')}`;
    filtersChanged();
  }
  const filtersFor = () => S.filters.map(({ label, names, ...f }) => f);

  // ---------- Rendu des onglets ----------
  function renderTab(tab, force) {
    if (!S.dirty.has(tab) && !force) return;
    S.dirty.delete(tab);
    const pane = $(`#pane-${tab}`);
    if (tab === 'ressources') return renderResources(pane);
    if (tab === 'infos') return renderInfos(pane);
    if (!S.res) {
      if (S.viewer) { pane.innerHTML = `<div class="card empty"><div class="big">▤</div><p>Cette ressource est ${S.viewer.kind === 'wms' ? 'une couche cartographique' : 'un document'}, pas un tableau de données : elle est affichée ci-dessus.</p><p class="small"><a href="#" data-goto="ressources">Voir les autres ressources du jeu</a></p></div>`; pane.querySelector('[data-goto]').addEventListener('click', e => { e.preventDefault(); setParam('tab', 'ressources'); }); return; }
      if (S.progress) pane.innerHTML = '<div class="loading"><span class="spinner"></span> Analyse en cours…</div>';
      else if (S.error) pane.innerHTML = `<div class="card empty"><div class="big">⊘</div><p>${tab === 'carte' ? 'Carte indisponible' : tab === 'tableau' ? 'Tableau indisponible' : 'Visualisations indisponibles'} : la ressource n'a pas pu être analysée (voir le message ci-dessus).</p><p class="small"><a href="#" data-goto="ressources">Voir toutes les ressources</a></p></div>`;
      else pane.innerHTML = '';
      pane.querySelector('[data-goto]')?.addEventListener('click', e => { e.preventDefault(); setParam('tab', 'ressources'); });
      return;
    }
    if (tab === 'apercu') return renderOverview(pane);
    if (tab === 'graphiques') return renderCharts(pane);
    if (tab === 'carte') return renderMap(pane);
    if (tab === 'tableau') return renderTable(pane);
  }

  // ---------- Vue d'ensemble ----------
  function renderOverview(pane) {
    const p = S.res.profile;
    const recs = S.res.recommendations;
    const timeCol = p.columns.find(c => (c.semantic === 'date' || c.semantic === 'year') && c.stats);
    const best = p.geo.usable[0];
    const measures = p.columns.filter(c => c.semantic === 'measure');
    const missingPct = p.columns.reduce((a, c) => a + c.missing, 0) / Math.max(1, p.rowCount * p.columnCount);
    const groups = new Set(); const top = [];
    for (const r of recs) { if (r.kind === 'map' || groups.has(r.group)) continue; groups.add(r.group); top.push(r); if (top.length >= 4) break; }
    const mapRec = recs.find(r => r.kind === 'map');
    pane.innerHTML = `${S.commune ? '<div id="communebox"></div>' : ''}
      <div class="grid g4">
        <div class="card kpi"><div class="v num">${fmtNum(S.res.tabularTotal ?? p.rowCount)}</div><div class="l">lignes${p.partial ? ` (${fmtNum(p.rowCount)} analysées)` : ''}</div></div>
        <div class="card kpi"><div class="v num">${p.columnCount}</div><div class="l">colonnes · ${measures.length} mesure(s) numérique(s)</div></div>
        <div class="card kpi"><div class="v" style="font-size:1.1rem">${timeCol ? `${esc(String(timeCol.semantic === 'year' ? timeCol.stats.min : fmtDate(timeCol.stats.min)))} → ${esc(String(timeCol.semantic === 'year' ? timeCol.stats.max : fmtDate(timeCol.stats.max)))}` : '—'}</div><div class="l">${timeCol ? `période (colonne « ${esc(timeCol.name)} »)` : 'aucune colonne temporelle détectée'}</div></div>
        <div class="card kpi"><div class="v" style="font-size:1.1rem">${best ? esc(CAND[best.kind]) : '—'}</div><div class="l">${best ? `géographie · confiance ${confidenceLevel(best.confidence)}` : 'aucune donnée géographique fiable'}</div></div>
      </div>
      <p class="xs muted" style="margin:6px 0 0">Cellules vides : ${(missingPct * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} % · doublons stricts : ${fmtNum(p.duplicates)}. Une cellule vide est une valeur absente, jamais un zéro.</p>
      ${p.warnings.length ? `<details class="notice warn" style="margin-top:12px;display:block"><summary><b>${p.warnings.length} avertissement(s) sur les données</b></summary><ul class="small">${p.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
      <div class="section"><h2>Visualisations recommandées</h2><span class="xs muted">Proposées d'après la structure réellement détectée. <a href="#" data-goto="graphiques">Toutes les visualisations et le constructeur →</a></span></div>
      ${top.length || mapRec ? `<div class="grid g2" id="ovcharts"></div>` : '<div class="card empty"><p>Aucune visualisation pertinente n\'a pu être déduite de cette ressource (pas de mesure numérique, de catégorie exploitable ni de colonne temporelle). Le <a href="#" data-goto="tableau">tableau</a> reste disponible.</p></div>'}
      <div class="section"><h2>Colonnes détectées</h2><span class="xs muted">Type, rôle et score de confiance de chaque détection.</span></div>
      <div class="colgrid">${p.columns.map(colCard).join('')}</div>`;
    if (S.commune) renderCommuneBox(pane.querySelector('#communebox'));
    pane.querySelectorAll('[data-goto]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); setParam('tab', a.dataset.goto); }));
    const grid = pane.querySelector('#ovcharts');
    if (grid) {
      for (const r of top) chartCard(grid, r);
      if (mapRec) {
        const card = h(`<div class="card chartcard"><header><div><h3>${esc(mapRec.title)}</h3><p class="why">${esc(mapRec.reason)}</p></div><div class="tools"><button class="btn small" data-goto="carte">Ouvrir la carte</button></div></header><div class="mapwrap" style="height:320px"></div><div class="trace"></div></div>`);
        grid.append(card);
        card.querySelector('[data-goto]').onclick = () => setParam('tab', 'carte');
        const mu = createMap(card.querySelector('.mapwrap'), { cooperative: true, domJump: false });
        S.charts.push({ _dvCleanup: () => mu?.destroy() });
        drawMapRec(mu, mapRec.params, card.querySelector('.trace'));
      }
    }
  }

  function colCard(c) {
    const fill = 1 - c.missing / Math.max(1, c.missing + c.nonNull);
    let detail = '';
    if (c.stats && c.stats.count !== undefined) detail = `min ${fmtNum(c.stats.min)} · médiane ${fmtNum(c.stats.median)} · max ${fmtNum(c.stats.max)}${c.stats.count > 1 ? ` · moyenne ${fmtNum(c.stats.mean)}` : ''}`;
    else if (c.stats?.min) detail = `du ${fmtDate(c.stats.min)} au ${fmtDate(c.stats.max)}`;
    else if (c.top?.length && c.semantic !== 'geometry') detail = 'fréquents : ' + c.top.slice(0, 4).map(t => `${esc(truncate(t.value, 24))} (${fmtNum(t.count)})`).join(', ');
    return `<div class="card colcard"><div class="row" style="gap:6px"><span class="n">${esc(c.name)}</span><span class="spacer"></span><span class="chip ${c.confidence >= 0.8 ? 'ok' : c.confidence >= 0.5 ? 'warn' : 'bad'}" title="Score de confiance ${Math.round((c.confidence || 0) * 100)} %">${esc(SEM[c.semantic] || c.semantic)}</span></div>
      <div class="xs muted">${esc(c.physical)}${c.numberFormat === 'fr' ? ' (format français)' : ''} · ${fmtNum(c.distinct)}${c.distinctCapped ? '+' : ''} valeur(s) distincte(s)${c.unit ? ` · unité : ${esc(c.unit)}` : ''}</div>
      <div class="bar" title="Taux de remplissage"><i style="width:${(fill * 100).toFixed(1)}%"></i></div>
      <div class="xs muted">${(fill * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} % rempli${c.missing ? ` · ${fmtNum(c.missing)} vide(s)` : ''}${c.masked ? ` dont ${fmtNum(c.masked)} masquée(s)` : ''}</div>
      ${detail ? `<div class="xs" style="margin-top:4px">${detail}</div>` : ''}
      <div class="xs muted" style="margin-top:4px">${esc(c.reasons.join(' '))}</div></div>`;
  }

  // ---------- Cartes de graphiques ----------
  function traceText(meta, extra = '') {
    const p = S.res.profile;
    const parts = [`Source : « ${truncate(S.cur.title, 60)} »`, `${fmtNum(meta.usedRows ?? meta.matchedRows ?? meta.valid ?? 0)} ligne(s) utilisée(s) sur ${fmtNum(meta.filteredRows)}${meta.filteredRows !== p.rowCount ? ` (filtrées parmi ${fmtNum(p.rowCount)})` : ''}`];
    if (meta.excludedNoKey) parts.push(`${fmtNum(meta.excludedNoKey)} sans valeur de regroupement exclue(s)`);
    if (meta.excludedNoMeasure) parts.push(`${fmtNum(meta.excludedNoMeasure)} sans valeur numérique exclue(s)`);
    if (S.filters.length) parts.push(`filtres : ${S.filters.map(f => f.label).join(' ; ')}`);
    if (p.partial) parts.push('analyse partielle');
    parts.push(`récupéré le ${fmtDate(p.source.retrievedAt, true)}`);
    if (S.cur.lastModified) parts.push(`ressource mise à jour le ${fmtDate(S.cur.lastModified)}`);
    return esc(parts.join(' · ') + (extra ? ' · ' + extra : ''));
  }

  async function chartCard(container, rec, opts = {}) {
    const card = h(`<div class="card chartcard ${opts.tall ? 'tall' : ''}"><header><div><h3>${esc(rec.title)}</h3><p class="why">${esc(rec.reason || '')}</p></div>
      <div class="tools"><button class="btn small" data-x="table" aria-pressed="false" title="Afficher les données du graphique">Données</button><button class="btn small" data-x="png" title="Exporter en PNG">PNG</button><button class="btn small" data-x="svg" title="Exporter en SVG">SVG</button><button class="btn small" data-x="csv" title="Exporter les données en CSV">CSV</button>${opts.compare ? '<button class="btn small" data-x="cmp" title="Ajouter au comparateur">+ Comparer</button>' : ''}<button class="btn small" data-x="pin" title="Épingler dans mon tableau de bord">📌</button><button class="btn small" data-x="emb" title="Intégrer dans un autre site">&lt;/&gt;</button></div></header>
      <div class="chart" role="img" aria-label="${esc(rec.title)}"><div class="loading"><span class="spinner"></span></div></div><div class="tview" hidden></div><div class="trace"></div></div>`);
    container.append(card);
    const chartEl = card.querySelector('.chart');
    let built = null, chart = null, result = null;
    const filters = filtersFor();
    try {
      const pr = rec.params;
      if (rec.kind === 'hist') result = await engine.query(S.engineId, 'histogram', { col: pr.col, filters });
      else if (rec.kind === 'scatter') result = await engine.query(S.engineId, 'scatter', { x: pr.x, y: pr.y, filters, max: LIMITS.scatterMaxPoints });
      else result = await engine.query(S.engineId, 'groupBy', { key: pr.key, key2: pr.key2, measure: pr.measure, agg: pr.agg, filters, topN: rec.kind === 'pie' ? LIMITS.pieMaxCategories - 1 : pr.topN || (pr.key?.kind === 'category' ? LIMITS.barTopN : 0), sort: pr.sort, maxSeries: rec.kind === 'line' ? 6 : 8 });
      const empty = rec.kind === 'hist' ? !result.bins.length : rec.kind === 'scatter' ? !result.points.length : !result.categories.length;
      if (empty) { chartEl.innerHTML = '<div class="empty small">Aucune donnée à représenter avec les filtres actuels.</div>'; card.querySelector('.trace').innerHTML = traceText(result.meta); card.querySelectorAll('.tools .btn').forEach(b => { b.disabled = true; }); return; }
      built = buildOption(rec.kind === 'line' && result.categories.length < 3 ? 'bar' : rec.kind, result, { ...pr, stacked: pr.stacked });
      chartEl.innerHTML = '';
      chart = mountChart(chartEl, built);
      S.charts.push(chart);
      // clic sur une barre / un secteur → filtre croisé
      if (chart && (rec.kind === 'bar' || rec.kind === 'pie') && pr.key?.kind === 'category') chart.on('click', e => addCategoryFilter(pr.key.col, e.name));
      let extra = '';
      if (rec.kind === 'line' || rec.kind === 'bar' || rec.kind === 'pie') {
        extra = `${aggLabel(result.meta.agg)}${pr.measure ? ` de « ${pr.measure} »` : ' de lignes'}${result.meta.grain ? ` par ${({ year: 'année', month: 'mois', day: 'jour' })[result.meta.grain]}` : ''}${result.others ? ` · ${result.others.groups} catégorie(s) regroupée(s) dans « Autres »` : ''}${result.meta.seriesTruncated ? ` · ${result.meta.seriesTruncated} série(s) non affichée(s)` : ''}`;
      }
      if (rec.kind === 'scatter') extra = `corrélation de Pearson r = ${result.meta.correlation === null ? '—' : result.meta.correlation.toLocaleString('fr-FR', { maximumFractionDigits: 3 })}${result.meta.shown < result.meta.usedRows ? ` · ${fmtNum(result.meta.shown)} points affichés (échantillon régulier)` : ''}`;
      if (rec.kind === 'hist') extra = `médiane ${fmtNum(result.box.median)} · Q1 ${fmtNum(result.box.q1)} · Q3 ${fmtNum(result.box.q3)}`;
      card.querySelector('.trace').innerHTML = traceText(result.meta, extra);
    } catch (e) {
      chartEl.innerHTML = `<div class="notice bad small"><span class="ico">⚠</span><div>${esc(e.message)}</div></div>`;
      return;
    }
    card.querySelector('.tools').addEventListener('click', ev => {
      const b = ev.target.closest('[data-x]'); if (!b || !built) return;
      const k = b.dataset.x;
      if (k === 'table') { const tv = card.querySelector('.tview'); const show = tv.hidden; tv.hidden = !show; b.setAttribute('aria-pressed', show); if (show) tv.innerHTML = miniTable(built.table); }
      else if (k === 'cmp') addToCompare(rec);
      else if (k === 'pin') pinSpec(chartSpec(rec));
      else if (k === 'emb') { if (guardLocal()) embedDialog(chartSpec(rec)); }
      else exportChart(chart, built, `${S.ds.title}-${rec.title}`, k, { title: rec.title, source: `Source : ${S.ds.organization?.name || 'data.gouv.fr'} — « ${S.ds.title} » via data.gouv.fr` });
    });
  }

  // ---------- Onglet Graphiques ----------
  function renderCharts(pane) {
    const p = S.res.profile;
    const recs = S.res.recommendations.filter(r => r.kind !== 'map');
    const cols = p.columns;
    const keyCols = cols.filter(c => ['category', 'boolean', 'date', 'year', 'department_code', 'region_code', 'commune_code', 'department_name', 'region_name', 'commune_name', 'postal_code'].includes(c.semantic) || c.alsoCategory || (c.semantic === 'identifier' && c.distinct <= 2000));
    const meas = cols.filter(c => c.semantic === 'measure');
    pane.innerHTML = `
      <div class="card pad" style="margin-bottom:16px"><h2 style="font-size:1.1rem">Construire un graphique</h2>
        <div class="builder"><form class="controls" id="bform">
          <label class="field">Type<select name="kind"><option value="bar">Barres</option><option value="stack">Barres empilées</option><option value="line">Courbe (évolution)</option><option value="pie">Secteurs (parts)</option><option value="hist">Histogramme (distribution)</option><option value="scatter">Nuage de points</option></select></label>
          <label class="field" data-for="x">Regrouper par (axe)<select name="x">${keyCols.map(c => `<option value="${esc(c.name)}">${esc(c.name)} — ${esc(SEM[c.semantic] || c.semantic)}</option>`).join('')}</select></label>
          <label class="field" data-for="m">Mesure<select name="m"><option value="">Nombre de lignes</option>${meas.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('')}</select></label>
          <label class="field" data-for="agg">Agrégation<select name="agg"><option value="sum">Somme</option><option value="avg">Moyenne</option><option value="median">Médiane</option><option value="min">Minimum</option><option value="max">Maximum</option></select></label>
          <label class="field" data-for="s">Séparer en séries par<select name="s"><option value="">—</option>${cols.filter(c => (c.semantic === 'category' || c.semantic === 'boolean' || c.alsoCategory) && c.distinct <= 60).map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('')}</select></label>
          <label class="field" data-for="grain">Pas de temps<select name="grain"><option value="auto">Automatique</option><option value="year">Année</option><option value="month">Mois</option><option value="day">Jour</option></select></label>
          <label class="field" data-for="y">Mesure en ordonnée<select name="y">${meas.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('')}</select></label>
          <label class="field" data-for="top">Nombre de catégories affichées<select name="top"><option>10</option><option selected>25</option><option>50</option><option value="100">100</option></select></label>
          <div id="bmsg" class="small" aria-live="polite"></div>
          <button class="btn primary" type="submit">Générer le graphique</button>
        </form><div id="bout"><div class="empty small muted">Choisissez les paramètres puis « Générer ». Les combinaisons incohérentes sont signalées avant le calcul.</div></div></div>
      </div>
      <div class="section" style="margin-top:8px"><h2>Toutes les visualisations proposées</h2><span class="xs muted">${recs.length} proposition(s)</span></div>
      <div class="grid g2" id="allcharts">${recs.length ? '' : '<div class="card empty"><p>Aucune visualisation automatique pertinente pour cette ressource.</p></div>'}</div>`;
    const grid = pane.querySelector('#allcharts');
    // rendu paresseux au défilement
    const io = new IntersectionObserver(entries => { for (const en of entries) if (en.isIntersecting) { io.unobserve(en.target); const r = recs[+en.target.dataset.i]; en.target.remove(); chartCardAt(grid, r, +en.target.dataset.i); } }, { rootMargin: '300px' });
    recs.forEach((r, i) => { const ph = h(`<div class="card skeleton" style="height:380px;order:${i}" data-i="${i}"></div>`); grid.append(ph); io.observe(ph); });
    S.charts.push({ _dvCleanup: () => io.disconnect() });
    async function chartCardAt(g, r, i) { const wrap = h(`<div style="order:${i};min-width:0"></div>`); g.append(wrap); await chartCard(wrap, r, { compare: isComparable(r) }); }

    const form = pane.querySelector('#bform');
    const sync = () => {
      const k = form.kind.value; const show = (f, on) => { form.querySelector(`[data-for=${f}]`).hidden = !on; };
      const xcol = cols.find(c => c.name === form.x.value);
      const isTime = xcol && (xcol.semantic === 'date' || xcol.semantic === 'year');
      show('x', !['hist', 'scatter'].includes(k)); show('m', k !== 'scatter'); show('agg', !['hist', 'scatter'].includes(k) && !!form.m.value);
      show('s', ['bar', 'stack', 'line'].includes(k)); show('grain', isTime && ['line', 'bar', 'stack'].includes(k)); show('y', k === 'scatter'); show('top', ['bar', 'stack'].includes(k) && !isTime);
      form.querySelector('[data-for=m] select').options[0].hidden = k === 'hist';
      if (k === 'hist' && !form.m.value && meas[0]) form.m.value = meas[0].name;
      const msgs = validate(); const box = pane.querySelector('#bmsg');
      box.innerHTML = msgs.map(([lvl, m]) => `<div class="notice ${lvl === 'err' ? 'bad' : 'warn'}" style="padding:6px 10px;margin-top:4px"><span>${esc(m)}</span></div>`).join('');
      form.querySelector('[type=submit]').disabled = msgs.some(m => m[0] === 'err');
    };
    function validate() {
      const k = form.kind.value; const out = [];
      const x = cols.find(c => c.name === form.x.value); const m = cols.find(c => c.name === form.m.value);
      if (!['hist', 'scatter'].includes(k) && !x) out.push(['err', 'Aucune colonne de regroupement disponible.']);
      if (k === 'line' && x && !['date', 'year'].includes(x.semantic)) out.push(['err', 'Une courbe d\'évolution demande une colonne de date ou d\'année en abscisse. Utilisez des barres pour des catégories.']);
      if (k === 'hist' && !m) out.push(['err', 'Un histogramme demande une mesure numérique.']);
      if (k === 'scatter') { if (meas.length < 2) out.push(['err', 'Un nuage de points demande deux mesures numériques.']); else if (form.m.value === form.y.value) out.push(['err', 'Choisissez deux mesures différentes.']); if (!form.m.value) out.push(['err', 'Choisissez la mesure en abscisse.']); }
      if (k === 'pie') {
        if (m && form.agg.value !== 'sum') out.push(['err', 'Des parts n\'ont de sens que pour une somme (ou un nombre de lignes).']);
        if (m && m.stats?.negatives) out.push(['err', 'La mesure contient des valeurs négatives : une représentation en parts serait trompeuse.']);
        if (x && x.distinct > 8) out.push(['warn', `${x.distinct} catégories : seules les 7 plus importantes seront affichées, le reste regroupé dans « Autres ».`]);
      }
      if (m && form.agg.value === 'sum' && defaultAgg(m).agg === 'avg') out.push(['warn', `« ${m.name} » ressemble à un taux, un prix ou une moyenne : la somme risque de ne pas avoir de sens, préférez la moyenne.`]);
      if (k === 'stack' && m && form.agg.value !== 'sum') out.push(['warn', 'Empiler des moyennes ou des extrêmes n\'a pas de sens : seule la somme s\'additionne.']);
      if (['bar', 'stack'].includes(k) && x && x.distinct > 2000) out.push(['warn', 'Très nombreuses valeurs : seules les plus importantes sont affichées.']);
      return out;
    }
    form.addEventListener('change', sync); sync();
    form.onsubmit = e => {
      e.preventDefault(); if (validate().some(m => m[0] === 'err')) return;
      S.view.builder = Object.fromEntries(['kind', 'x', 'm', 'agg', 's', 'grain', 'y', 'top'].map(k => [k, form[k].value]));
      const k = form.kind.value; const x = cols.find(c => c.name === form.x.value);
      const isTime = x && (x.semantic === 'date' || x.semantic === 'year');
      let rec;
      if (k === 'hist') rec = { kind: 'hist', title: `Distribution de ${form.m.value}`, reason: 'Graphique construit manuellement.', params: { col: form.m.value } };
      else if (k === 'scatter') rec = { kind: 'scatter', title: `${form.y.value} en fonction de ${form.m.value}`, reason: 'Graphique construit manuellement.', params: { x: form.m.value, y: form.y.value } };
      else {
        const geoKinds = { department_code: 'dep', region_code: 'reg', commune_code: 'com' };
        const key = isTime ? { kind: 'time', col: x.name, grain: form.grain.value } : { kind: 'category', col: x.name };
        rec = { kind: k === 'stack' ? 'bar' : k, title: `${form.m.value || 'Nombre de lignes'} par ${x.name}${form.s.value ? `, par ${form.s.value}` : ''}`, reason: 'Graphique construit manuellement.',
          params: { key, key2: form.s.value && k !== 'pie' ? { kind: 'category', col: form.s.value } : undefined, measure: form.m.value || null, agg: form.m.value ? form.agg.value : 'count', topN: isTime ? 0 : +form.top.value, stacked: k === 'stack' } };
        if (isTime && k !== 'line') rec.params.sort = 'key';
        void geoKinds;
      }
      const out = pane.querySelector('#bout'); out.innerHTML = '';
      chartCard(out, rec, { tall: true, compare: isComparable(rec) });
    };
    // graphique construit restauré (retour sur l'onglet ou lien partagé)
    if (S.view.builder) {
      const b = S.view.builder;
      for (const k of ['kind', 'x', 'm', 'agg', 's', 'grain', 'y', 'top']) if (b[k] !== undefined && [...form[k].options].some(o => o.value === b[k])) form[k].value = b[k];
      sync();
      if (!form.querySelector('[type=submit]').disabled) form.requestSubmit();
    }
  }

  // ---------- Onglet Carte ----------
  function isComparable(rec) { return rec.kind === 'line' && rec.params?.key?.kind === 'time' && !rec.params.key2; }

  async function drawMapRec(mu, cfg, traceEl, onTerritory) {
    if (!mu) return null;
    const filters = filtersFor();
    try {
      if (cfg.mode === 'points') {
        const label = S.res.profile.columns.find(c => c.semantic === 'category' || c.semantic === 'identifier' || c.semantic === 'text');
        const r = await engine.query(S.engineId, 'points', { cand: cfg.cand, filters, max: LIMITS.maxPoints, measure: cfg.measure, labelCol: label?.name });
        await mu.points({ geojson: r.geojson, title: 'Enregistrements localisés', valueLabel: cfg.measure, onPoint: (i, ll) => rowPopup(mu, i, ll) });
        traceEl.innerHTML = traceText({ valid: r.meta.valid, filteredRows: r.meta.filteredRows }, `${fmtNum(r.meta.invalid)} ligne(s) sans coordonnées valides${r.meta.outsideFrance ? ` · ${fmtNum(r.meta.outsideFrance)} point(s) hors du territoire français (affichés)` : ''}${r.meta.shown < r.meta.valid ? ` · ${fmtNum(r.meta.shown)} points affichés (échantillon régulier)` : ''}`);
        return r;
      }
      if (cfg.mode === 'features') {
        const r = await engine.query(S.engineId, 'features', { cand: cfg.cand, filters, max: LIMITS.maxFeatures, measure: cfg.measure });
        await mu.features({ geojson: r.geojson, title: 'Géométries', onPoint: (i, ll) => rowPopup(mu, i, ll) });
        traceEl.innerHTML = traceText({ valid: r.meta.valid, filteredRows: r.meta.filteredRows }, `${r.meta.invalid ? `${fmtNum(r.meta.invalid)} géométrie(s) invalide(s) ignorée(s)` : ''}${r.meta.truncated ? ` · limité à ${fmtNum(LIMITS.maxFeatures)} objets` : ''}`);
        return r;
      }
      const r = await engine.query(S.engineId, 'geoAggregate', { cand: cfg.cand, level: cfg.level, measure: cfg.measure, agg: cfg.agg, filters: filters.filter(f => f.op !== 'territory') });
      const tf = S.filters.find(f => f.op === 'territory' && f.level === cfg.level);
      await mu.choropleth({ level: cfg.level, data: r.data, title: `${cfg.measure ? `${aggLabel(r.agg)} de ${cfg.measure}` : 'Nombre de lignes'}`, selected: tf ? tf.code : [], onClick: onTerritory });
      traceEl.innerHTML = traceText({ matchedRows: r.meta.matchedRows, filteredRows: r.meta.filteredRows, excludedNoMeasure: r.meta.excludedNoMeasure }, `taux de rapprochement ${(r.meta.matchRate * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} % · ${fmtNum(r.meta.territories)} territoire(s)`);
      return r;
    } catch (e) { traceEl.innerHTML = `<span style="color:var(--bad)">${esc(e.message)}</span>`; return null; }
  }

  async function rowPopup(mu, i, ll) {
    try {
      const { headers, row } = await engine.query(S.engineId, 'row', { i });
      if (!row) return;
      const items = headers.map((h2, k) => [h2, row[k]]).filter(([h2, v]) => h2 !== '__geometrie' && v !== null && v !== '' && v !== undefined).slice(0, 14);
      mu.showPopup(ll, `<div class="popscroll"><b>Ligne n° ${(i + 1).toLocaleString('fr-FR')}</b>${items.map(([k, v]) => `<div><span class="muted">${esc(k)} :</span> ${esc(truncate(String(v), 500))}</div>`).join('')}</div>`);
    } catch { /* */ }
  }

  function renderMap(pane) {
    S.mapUi?.destroy(); S.mapUi = null;
    const p = S.res.profile;
    const cands = p.geo.candidates;
    const usable = p.geo.usable;
    if (!usable.length) {
      pane.innerHTML = `<div class="card pad"><div class="notice info"><span class="ico">ⓘ</span><div><b>Carte indisponible faute de données géographiques fiables.</b><br>Aucune colonne ne permet de situer les données avec une confiance suffisante (codes INSEE, codes ou noms de départements/régions, coordonnées, géométries). Aucune carte approximative n'est affichée pour ne pas induire en erreur.
        ${cands.length ? `<ul class="small">${cands.map(c => `<li>${esc(c.columns.join(' / '))} : ${esc(CAND[c.kind])}, confiance ${confidenceLevel(c.confidence)} (${Math.round(c.confidence * 100)} %)${c.kind === 'postal' ? ' — un code postal ne correspond pas toujours à une seule commune : pas de rapprochement automatique' : ''}. ${esc(c.reasons.join(' '))}</li>`).join('')}</ul>` : ''}
        ${p.columns.some(c => c.semantic === 'commune_name') ? '<p class="small">Des noms de communes sont présents, mais les homonymes sont trop nombreux pour un rapprochement fiable sur le seul nom.</p>' : ''}</div></div></div>`;
      return;
    }
    const meas = p.columns.filter(c => c.semantic === 'measure');
    const rec = S.res.recommendations.find(r => r.kind === 'map');
    if (!S.mapCfg) S.mapCfg = rec ? { ...rec.params } : { mode: 'choropleth', cand: usable[0], level: levelsFor(usable[0])[0], measure: null, agg: 'count' };
    const cfg = S.mapCfg;
    const candKey = c => `${c.kind}|${c.idx.join(',')}`;
    pane.innerHTML = `
      <form class="row" id="mform" style="margin-bottom:10px;align-items:flex-end">
            <label class="field">Information géographique<select name="cand">${cands.map(c => `<option value="${esc(candKey(c))}" ${c.confidence < 0.5 || c.kind === 'postal' ? 'disabled' : ''} ${candKey(c) === candKey(cfg.cand) ? 'selected' : ''}>${esc(c.columns.join(' / '))} — ${esc(CAND[c.kind])} (confiance ${confidenceLevel(c.confidence)})</option>`).join('')}</select></label>
            <label class="field">Représentation<select name="mode"></select></label>
            <label class="field">Mesure<select name="measure"><option value="">Nombre de lignes</option>${meas.map(c => `<option ${c.name === cfg.measure ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
            <label class="field" data-agg>Agrégation<select name="agg">${['sum', 'avg', 'median', 'min', 'max'].map(a => `<option value="${a}" ${a === cfg.agg ? 'selected' : ''}>${aggLabel(a)}</option>`).join('')}</select></label>
            <button class="btn small" type="button" id="mpng">Exporter PNG</button>
          </form>
      <div class="maplayout">
        <div>
          <div id="manim" class="row small animbar" hidden></div>
          <div class="mapwrap" id="bigmap"></div>
          <div class="trace xs muted" id="mtrace" style="margin-top:6px"></div>
        </div>
        <aside class="card pad sidepanel" id="mside"></aside>
      </div>`;
    const form = pane.querySelector('#mform');
    const fillModes = () => {
      const c = cands.find(x => candKey(x) === form.cand.value) || cfg.cand;
      const opts = [];
      if (['latlon', 'lambert', 'geopoint'].includes(c.kind)) opts.push(['points', 'Points']);
      if (c.kind === 'geometry') opts.push(['features', 'Géométries']);
      for (const l of levelsFor(c)) opts.push([`choro-${l}`, l === 'com' ? 'Par commune (cercles)' : `Par ${LEVEL[l]} (aplats)`]);
      const curv = cfg.mode === 'choropleth' ? `choro-${cfg.level}` : cfg.mode;
      form.mode.innerHTML = opts.map(([v, l]) => `<option value="${v}" ${v === curv ? 'selected' : ''}>${l}</option>`).join('');
    };
    fillModes();
    const mu = createMap(pane.querySelector('#bigmap'));
    S.mapUi = mu;
    pane.querySelector('#mpng').onclick = async e => {
      const btn = e.currentTarget; btn.disabled = true;
      try { const blob = await mu.exportPng({ title: S.ds.title, source: `Source : ${S.ds.organization?.name || 'data.gouv.fr'} via data.gouv.fr` }); download(slugify(`${S.ds.title}-carte`) + '.png', blob); }
      catch (err) { toast('Export impossible : ' + err.message); }
      finally { btn.disabled = false; }
    };
    const side = pane.querySelector('#mside');
    const apply = async () => {
      const c = cands.find(x => candKey(x) === form.cand.value) || cfg.cand;
      const mode = form.mode.value || 'points';
      Object.assign(cfg, { cand: c, mode: mode.startsWith('choro-') ? 'choropleth' : mode, level: mode.startsWith('choro-') ? mode.slice(6) : null, measure: form.measure.value || null, agg: form.measure.value ? form.agg.value : 'count' });
      form.querySelector('[data-agg]').hidden = !cfg.measure || cfg.mode !== 'choropleth';
      side.innerHTML = '<div class="loading"><span class="spinner"></span></div>';
      const r = await drawMapRec(mu, cfg, pane.querySelector('#mtrace'), (code, label) => toggleTerritory(cfg.cand, cfg.level, code, label));
      renderSide(side, cfg, r);
    };
    form.addEventListener('change', e => { if (e.target.name === 'cand') fillModes(); stopAnim(); apply().then(setupAnim); });

    // ---------- Carte animée : une image par année, même légende pour toutes ----------
    const timeCols = p.columns.filter(c => (c.semantic === 'year' || c.semantic === 'date') && c.stats);
    const anim = { timer: null, frames: null, i: 0 };
    const bar = pane.querySelector('#manim');
    function stopAnim() { clearInterval(anim.timer); anim.timer = null; anim.frames = null; const b = bar.querySelector('#aplay'); if (b) b.textContent = '▶ Lire'; }
    S.charts.push({ _dvCleanup: stopAnim });
    const yearFilters = (col, y) => (col.semantic === 'year' || col.physical === 'integer' || col.physical === 'decimal')
      ? [{ col: col.name, op: 'gt', value: String(y) }, { col: col.name, op: 'lt', value: String(y) }]
      : [{ col: col.name, op: 'gt', value: `${y}-01-01` }, { col: col.name, op: 'lt', value: `${y + 1}-01-01`, strict: true }];
    function setupAnim() {
      if (!timeCols.length || cfg.mode !== 'choropleth') { bar.hidden = true; return; }
      bar.hidden = false;
      bar.innerHTML = `<b>Évolution dans le temps</b><select id="acol" aria-label="Colonne de temps">${timeCols.map(c => `<option>${esc(c.name)}</option>`).join('')}</select><button class="btn small primary" type="button" id="aplay">▶ Lire</button><input type="range" id="aslider" min="0" max="0" value="0" disabled aria-label="Année affichée" style="flex:1;min-width:120px"><b id="ayear" class="num" style="min-width:3em"></b><span class="xs muted" id="anote">Une image par année, avec la même échelle de couleurs pour toutes.</span>`;
      bar.querySelector('#acol').onchange = () => { stopAnim(); };
      bar.querySelector('#aplay').onclick = async () => {
        if (anim.timer) { clearInterval(anim.timer); anim.timer = null; bar.querySelector('#aplay').textContent = '▶ Lire'; return; }
        if (!anim.frames) { if (!(await buildFrames())) return; }
        bar.querySelector('#aplay').textContent = '⏸ Pause';
        if (anim.i >= anim.frames.length - 1) anim.i = -1;
        const step = () => { anim.i++; if (anim.i >= anim.frames.length) { clearInterval(anim.timer); anim.timer = null; bar.querySelector('#aplay').textContent = '↻ Rejouer'; anim.i = anim.frames.length - 1; return; } showFrame(anim.i); };
        step(); anim.timer = setInterval(step, 1300);
      };
      bar.querySelector('#aslider').oninput = e => { if (anim.frames) { anim.i = +e.target.value; showFrame(anim.i); } };
    }
    async function buildFrames() {
      const col = timeCols.find(c => c.name === bar.querySelector('#acol').value) || timeCols[0];
      const note = bar.querySelector('#anote'); note.textContent = 'Calcul des années…';
      const base = filtersFor().filter(f => f.op !== 'territory');
      const years = await engine.query(S.engineId, 'groupBy', { key: { kind: 'time', col: col.name, grain: 'year' }, measure: null, agg: 'count', filters: base });
      const ys = years.categories.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
      if (ys.length < 2) { note.textContent = 'Moins de deux années dans les données : rien à animer.'; return false; }
      if (ys.length > 60) ys.splice(0, ys.length - 60);
      const frames = [];
      for (const y of ys) {
        note.textContent = `Calcul de ${y}… (${frames.length + 1}/${ys.length})`;
        const r = await engine.query(S.engineId, 'geoAggregate', { cand: cfg.cand, level: cfg.level, measure: cfg.measure, agg: cfg.agg, filters: [...base, ...yearFilters(col, y)] });
        frames.push({ y, data: r.data });
      }
      const all = frames.flatMap(f => f.data.map(d => d.value)).filter(Number.isFinite);
      anim.breaks = quantileBreaks(all); anim.range = [Math.min(...all), Math.max(...all)];
      anim.frames = frames; anim.i = -1;
      const sl = bar.querySelector('#aslider'); sl.max = frames.length - 1; sl.disabled = false;
      note.textContent = `${ys[0]} → ${ys[ys.length - 1]} · échelle commune à toutes les années (${fmtNum(anim.range[0])} à ${fmtNum(anim.range[1])}).`;
      await mu.choropleth({ level: cfg.level, data: frames[0].data, title: cfg.measure ? `${aggLabel(cfg.agg)} de ${cfg.measure}` : 'Nombre de lignes', breaks: anim.breaks, range: anim.range, caption: String(frames[0].y), onClick: (code, label) => toggleTerritory(cfg.cand, cfg.level, code, label) });
      return true;
    }
    function showFrame(i) {
      const f = anim.frames[i]; bar.querySelector('#ayear').textContent = f.y; bar.querySelector('#aslider').value = i;
      mu.choropleth({ level: cfg.level, data: f.data, title: cfg.measure ? `${aggLabel(cfg.agg)} de ${cfg.measure}` : 'Nombre de lignes', breaks: anim.breaks, range: anim.range, caption: String(f.y), fast: true });
    }
    const wanted = S.view.map;
    apply().then(() => {
      setupAnim();
      if (wanted && mu) setTimeout(() => { mu.map.jumpTo({ center: wanted.c, zoom: wanted.z }); }, 700);
      setTimeout(() => mu?.map.on('moveend', () => { const c = mu.map.getCenter(); S.view.map = { c: [+c.lng.toFixed(4), +c.lat.toFixed(4)], z: +mu.map.getZoom().toFixed(2) }; }), wanted ? 900 : 700);
    });
  }

  function renderSide(side, cfg, r) {
    if (!r) { side.innerHTML = ''; return; }
    const c = cfg.cand;
    let html = `<h3>Rapprochement géographique</h3><p class="small">Colonne(s) : <b>${esc(c.columns.join(' / '))}</b><br>${esc(CAND[c.kind])} · confiance ${confidenceLevel(c.confidence)} (${Math.round(c.confidence * 100)} %)</p><p class="xs muted">${esc(c.reasons.join(' '))}</p>`;
    if (cfg.mode === 'choropleth') {
      const m = r.meta;
      html += `<dl class="kv small" style="grid-template-columns:1fr auto"><dt>Lignes rapprochées</dt><dd class="num">${fmtNum(m.matchedRows)}</dd><dt>Taux de rapprochement</dt><dd class="num"><b>${(m.matchRate * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %</b></dd><dt>Lignes non rapprochées</dt><dd class="num">${fmtNum(m.unmatchedRows)}</dd><dt>Sans valeur géographique</dt><dd class="num">${fmtNum(m.missingKeyRows)}</dd>${m.excludedNoMeasure ? `<dt>Sans valeur numérique</dt><dd class="num">${fmtNum(m.excludedNoMeasure)}</dd>` : ''}<dt>Territoires</dt><dd class="num">${fmtNum(m.territories)}</dd></dl>`;
      if (m.unmatchedTop.length) html += `<details class="small"><summary>Valeurs non reconnues (${m.unmatchedTop.length})</summary><ul>${m.unmatchedTop.map(u => `<li><span class="mono">${esc(truncate(u.value, 40))}</span> — ${fmtNum(u.count)} ligne(s)</li>`).join('')}</ul><p class="xs muted">Ces lignes sont conservées dans le tableau mais exclues de la carte.</p></details>`;
      const tf = S.filters.find(f => f.op === 'territory' && f.level === cfg.level);
      html += `<hr class="sep"><h3>Territoires sélectionnés</h3>`;
      if (tf && tf.code.length) {
        const sel = r.data.filter(d => tf.code.includes(d.code));
        html += `<p class="xs muted">Les graphiques et le tableau sont filtrés sur cette sélection. Cliquez à nouveau un territoire pour le retirer.</p><div id="cmpchart" style="height:${Math.max(120, sel.length * 34 + 40)}px"></div>`;
        side.innerHTML = html;
        const built = buildOption('bar', { categories: sel.map(d => d.label), series: [{ name: cfg.measure ? `${aggLabel(r.agg)} de ${cfg.measure}` : 'Nombre de lignes', data: sel.map(d => d.value) }] });
        const ch = mountChart(side.querySelector('#cmpchart'), built); S.charts.push(ch);
        return;
      }
      html += '<p class="small muted">Cliquez sur un ou plusieurs territoires pour filtrer toute la ressource et les comparer.</p>';
      html += `<h3 style="margin-top:12px">Classement</h3><ol class="small" style="padding-left:20px">${r.data.slice(0, 15).map(d => `<li>${esc(d.label)} — <b>${fmtNum(d.value)}</b></li>`).join('')}</ol>`;
    } else {
      const m = r.meta;
      html += `<dl class="kv small" style="grid-template-columns:1fr auto"><dt>Objets valides</dt><dd class="num">${fmtNum(m.valid)}</dd><dt>Invalides / sans coordonnées</dt><dd class="num">${fmtNum(m.invalid)}</dd>${m.outsideFrance !== undefined ? `<dt>Hors territoire français</dt><dd class="num">${fmtNum(m.outsideFrance)}</dd>` : ''}</dl><p class="small muted">Cliquez sur un point pour voir la ligne correspondante. Pour une vue par territoire, choisissez « Par département ».</p>`;
    }
    side.innerHTML = html;
  }

  // ---------- Onglet Tableau ----------
  function renderTable(pane) {
    const p = S.res.profile;
    const server = !!S.res.serverTable;
    const columns = p.columns.map(c => ({ name: c.name, physical: c.physical, semanticLabel: SEM[c.semantic] && !['measure', 'category', 'text', 'unknown'].includes(c.semantic) ? SEM[c.semantic] : '' }));
    const terrUnsupported = server && S.filters.some(f => f.op === 'territory' && !serverTerritory(f));
    pane.innerHTML = `<div class="row" style="margin-bottom:10px"><span class="small muted">${server ? `Tableau complet (${fmtNum(S.res.tabularTotal ?? p.rowCount)} lignes) servi page par page par l'API tabulaire de data.gouv.fr.` : `${fmtNum(p.rowCount)} lignes en mémoire${p.partial ? ' (lecture arrêtée avant la fin)' : ' : le fichier complet'}.`}</span><span class="spacer"></span>
      <span class="small">Exporter (filtres appliqués) :</span><button class="btn small" data-e="csv">CSV</button><button class="btn small" data-e="json">JSON</button><button class="btn small" data-e="xlsx">Excel</button></div>
      ${terrUnsupported ? '<div class="notice warn small" style="margin-bottom:8px"><span class="ico">ⓘ</span><div>Le filtre territorial ne peut pas être transmis à l\'API tabulaire pour ce type de colonne : le tableau serveur l\'ignore (graphiques et carte l\'appliquent).</div></div>' : ''}
      <div id="tbl"></div>`;
    const fetchPage = server
      ? async ({ page, size, sort, filters }) => {
        const fs = filters.map(f => (f.op === 'territory' ? serverTerritory(f) : f)).filter(Boolean);
        const r = await tabular.page(S.cur.id, tabularParams({ page, pageSize: size, sort, filters: fs }));
        const hdr = p.columns.map(c => c.name);
        return { rows: r.data.map(o => hdr.map(h2 => o[h2] ?? null)), total: r.meta.total };
      }
      : spec => engine.query(S.engineId, 'page', spec);
    S.table = createTable(pane.querySelector('#tbl'), { columns, fetchPage, externalFilters: filtersFor, allowSearch: !server, note: server ? 'Recherche globale indisponible en mode serveur : utilisez les filtres de colonnes.' : '', initial: S.view.table, onState: st => { S.view.table = st; } });
    pane.querySelectorAll('[data-e]').forEach(b => {
      b.onclick = async () => {
        const kind = b.dataset.e; const filters = S.table.currentFilters();
        if (server && kind === 'csv' && !filters.some(f => f.op === 'territory' && !serverTerritory(f))) {
          const fs = filters.map(f => (f.op === 'territory' ? serverTerritory(f) : f)).filter(Boolean);
          const qs = tabularParams({ filters: fs, columns: S.table.visibleColumns() }).replace(/(^|&)page=1&page_size=50/, '');
          window.open(tabular.csvUrl(S.cur.id, qs), '_blank', 'noopener');
          toast('Export complet généré par l\'API tabulaire de data.gouv.fr.'); return;
        }
        b.disabled = true;
        try {
          const r = await engine.query(S.engineId, 'exportRows', { filters, columns: S.table.visibleColumns() });
          exportTable(kind, `${S.ds.title}-${S.cur.title}`, r.headers, r.rows);
          toast(`${fmtNum(r.rows.length)} ligne(s) exportée(s)${p.partial ? ' (lignes lues avant l\'arrêt)' : ''}.`);
        } catch (e) { toast(e.message, 'bad'); } finally { b.disabled = false; }
      };
    });
  }

  // traduction d'un filtre territorial vers l'API tabulaire (codes bruts de la colonne)
  function serverTerritory(f) {
    const col = f.cand.columns[0];
    if (f.cand.kind === 'dep' && f.level === 'dep') return { col, op: 'in', value: f.code.flatMap(c => [c, c.replace(/^0/, '')]) };
    if (f.cand.kind === 'reg' && f.level === 'reg') return { col, op: 'in', value: f.code.flatMap(c => [c, c.replace(/^0/, '')]) };
    if (f.cand.kind === 'com' && f.level === 'com') return { col, op: 'in', value: f.code };
    return null;
  }

  // ---------- Onglet Ressources ----------
  function renderResources(pane) {
    pane.innerHTML = `<div class="notice info small" style="margin-bottom:10px"><span class="ico">📂</span><div>Un fichier trop gros ou illisible en ligne ? Téléchargez-le, puis utilisez « Mon fichier téléchargé » : les archives .zip et .gz sont acceptées sans les décompresser.</div></div><div class="reslist">${S.descs.map(d => {
      const plan = planAccess(d);
      return `<div class="card resitem ${d.id === S.cur?.id ? 'cur' : ''}"><div>
        <div class="row" style="gap:8px"><b>${esc(d.title)}</b><span class="chip fmt">${esc(d.format || '?')}</span>${d.type !== 'main' ? `<span class="chip">${esc(d.type)}</span>` : ''}<span class="chip ${plan.strategy === 'none' ? 'bad' : ['direct', 'tabular', 'service'].includes(plan.strategy) ? 'ok' : 'info'}">${esc(strategyLabel(plan.strategy))}</span></div>
        <div class="meta" style="margin-top:4px"><span>${d.size ? fmtBytes(d.size) : 'taille inconnue'}</span><span>Mise à jour ${esc(fmtDate(d.lastModified))}</span>
          <span>${d.available === false ? '<span style="color:var(--bad)">indisponible au dernier contrôle</span>' : d.available ? 'disponible au dernier contrôle' : 'disponibilité non contrôlée'}${d.checkedAt ? ` (${esc(fmtDate(d.checkedAt))})` : ''}</span>
          <span>Lecture navigateur (CORS) : ${d.cors === 'open' ? 'autorisée' : d.cors === 'restricted' ? 'refusée par le serveur' : 'inconnue'}</span>
          <span>API tabulaire : ${d.tabularReady ? 'oui' : d.tabularError ? 'échec de conversion' : 'non'}</span>${d.mime ? `<span>MIME : ${esc(d.mime)}</span>` : ''}</div>
        <p class="xs muted" style="margin:4px 0 0">${esc(plan.reasons.join(' '))}</p></div>
        <div class="row" style="align-items:flex-start">${plan.strategy !== 'none' ? `<button class="btn small ${d.id === S.cur?.id ? '' : 'primary'}" data-r="${esc(d.id)}">${d.id === S.cur?.id ? 'Affichée' : ['preview', 'wms', 'link'].includes(plan.strategy) ? 'Afficher' : 'Explorer'}</button>` : ''}<a class="btn small" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">Télécharger ↗</a><button class="btn small" data-local="${esc(d.id)}" title="Choisir ce fichier une fois téléchargé (archive acceptée)">📂 Mon fichier téléchargé</button></div></div>`;
    }).join('') || '<div class="card empty">Aucune ressource.</div>'}</div>`;
    pane.querySelectorAll('[data-local]').forEach(b => { b.onclick = () => { setParam('tab', 'apercu'); pickLocal(b.dataset.local); }; });
    pane.querySelectorAll('[data-r]').forEach(b => { b.onclick = () => { const p = new URLSearchParams(S.params); p.set('r', b.dataset.r); p.set('tab', 'apercu'); history.replaceState(null, '', `#/jeu/${encodeURIComponent(ctx.id)}?${p}`); onParams(p); }; });
  }

  // ---------- Onglet Informations ----------
  function renderInfos(pane) {
    const org = ds.organization || ds.owner;
    const p = S.res?.profile;
    const tc = ds.temporal_coverage;
    pane.innerHTML = `<div class="grid g2">
      <div class="card pad"><h2>Métadonnées</h2><dl class="kv">
        <dt>Titre</dt><dd>${esc(ds.title)}</dd>
        <dt>Producteur</dt><dd>${org?.page ? `<a href="${esc(org.page)}" target="_blank" rel="noopener">${esc(org.name || org.slug)}</a>` : esc(org?.name || '—')}</dd>
        <dt>Licence</dt><dd>${esc(licenseLabel(ds.license))}</dd>
        <dt>Publication</dt><dd>${esc(fmtDate(ds.created_at, true))}</dd>
        <dt>Dernière mise à jour</dt><dd>${esc(fmtDate(ds.last_update, true))}</dd>
        <dt>Fréquence</dt><dd>${esc(FREQUENCIES[ds.frequency] || ds.frequency || '—')}</dd>
        <dt>Couverture temporelle</dt><dd>${tc ? `${esc(tc.start || '…')} → ${esc(tc.end || '…')}` : 'non déclarée'}</dd>
        <dt>Couverture géographique</dt><dd>${(ds.spatial?.zones || []).map(z => esc(zoneLabel(z, S.names))).join(', ') || 'non déclarée'}${ds.spatial?.granularity ? ` (maille : ${esc(granularityLabel(ds.spatial.granularity))})` : ''}</dd>
        <dt>Mots-clés</dt><dd>${(ds.tags || []).map(t => `<a class="chip" href="#/explorer?q=${encodeURIComponent(t)}">${esc(t)}</a>`).join(' ') || '—'}</dd>
        <dt>Identifiant</dt><dd class="mono">${esc(ds.id)}</dd>
        <dt>Liens</dt><dd><a href="${esc(ds.page)}" target="_blank" rel="noopener">Fiche data.gouv.fr ↗</a> · <a href="${esc(ds.uri)}" target="_blank" rel="noopener">API ↗</a></dd>
      </dl><h3 style="margin-top:16px">Description du producteur</h3><div class="desc" id="desc">${mdLite(ds.description) || '<p class="muted">Aucune description.</p>'}</div><button class="btn small ghost" id="more">Afficher tout</button></div>
      <div class="card pad"><h2>Provenance et traçabilité</h2>${p ? `<dl class="kv">
        <dt>Ressource analysée</dt><dd>${esc(S.cur.title)}</dd>
        <dt>Adresse lue</dt><dd class="mono" style="font-size:.75rem">${esc(p.source.url)}</dd>
        <dt>Mode d'accès</dt><dd>${esc(modeLabel(S.res))}${S.res.plan?.reasons?.length ? `<div class="xs muted">${esc(S.res.plan.reasons.join(' '))}</div>` : ''}</dd>
        <dt>Récupéré le</dt><dd>${esc(fmtDate(p.source.retrievedAt, true))}</dd>
        <dt>Mise à jour connue</dt><dd>${esc(fmtDate(S.cur.lastModified, true))}</dd>
        ${p.source.bytesRead ? `<dt>Volume lu</dt><dd>${fmtBytes(p.source.bytesRead)}${p.source.truncated ? ' (lecture interrompue à la limite)' : ''}</dd>` : ''}
        ${S.cur.checksum ? `<dt>Somme de contrôle</dt><dd class="mono" style="font-size:.75rem">${esc(S.cur.checksum)}</dd>` : ''}
        <dt>Format lu</dt><dd>${esc(p.read?.format || '—')}${p.read?.encoding ? ` · ${esc(p.read.encoding)}` : ''}${p.read?.delimiter ? ` · séparateur « ${esc(p.read.delimiter)} »` : ''}${p.read?.sheet ? ` · feuille « ${esc(p.read.sheet)} »` : ''}${p.read?.zipEntry ? ` · fichier « ${esc(p.read.zipEntry)} »` : ''}</dd>
        <dt>Lignes analysées</dt><dd>${fmtNum(p.rowCount)}${S.res.tabularTotal ? ` sur ${fmtNum(S.res.tabularTotal)}` : ''}${p.partial ? ' — lecture arrêtée avant la fin (mémoire)' : ' — ressource lue en entier'}</dd>
        <dt>Moteur</dt><dd>${esc(APP.name)} ${esc(APP.version)}, règles ${esc(p.engineVersion)}, profil calculé le ${esc(fmtDate(p.computedAt, true))}</dd>
      </dl>
      ${p.read?.notes?.length ? `<h3 style="margin-top:12px">Transformations de lecture</h3><ul class="small">${p.read.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
      ${p.warnings.length ? `<h3>Limites constatées</h3><ul class="small">${p.warnings.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}` : '<p class="muted">Aucune ressource analysée pour le moment.</p>'}
      <h3 style="margin-top:12px">Méthode</h3><ul class="small">
        <li>Les types de colonnes et leur rôle (mesure, catégorie, date, code géographique…) sont déduits des valeurs réelles, avec un score de confiance.</li>
        <li>Une valeur vide ou masquée (« s », « secret », « NA »…) est comptée comme absente, jamais comme zéro.</li>
        <li>Les rapprochements géographiques n'utilisent que des identifiants normalisés (codes INSEE, codes et noms officiels uniques de départements et régions, coordonnées). Les noms de communes et les codes postaux ne sont pas joints automatiquement.</li>
        <li>Chaque graphique indique la source, les lignes utilisées, les exclusions, les filtres et l'agrégation appliquée.</li>
        <li>DataVision ne modifie jamais les données d'origine : il les lit, les profile et les agrège dans votre navigateur.</li></ul>
      </div></div>`;
    pane.querySelector('#more').onclick = e => { pane.querySelector('#desc').classList.toggle('open'); e.target.textContent = pane.querySelector('#desc').classList.contains('open') ? 'Réduire' : 'Afficher tout'; };
  }

  // ---------- Comparateur ----------
  function addToCompare(rec) {
    if (S.res?.mode === 'local') { toast('Le comparateur recharge les données depuis data.gouv.fr : il ne peut pas utiliser un fichier de votre ordinateur.', 'bad'); return; }
    const list = store('compare') || [];
    if (list.length >= 6) { toast('Le comparateur contient déjà 6 séries : retirez-en une avant d\'en ajouter.', 'bad'); return; }
    const m = S.res.profile.columns.find(c => c.name === rec.params.measure);
    list.push({
      id: Math.random().toString(36).slice(2), added: new Date().toISOString(),
      datasetId: ds.id, datasetTitle: ds.title, resource: { id: S.cur.id, title: S.cur.title, url: S.cur.url, format: S.cur.format, size: S.cur.size, type: S.cur.type, cors: S.cur.cors, tabularReady: S.cur.tabularReady, service: S.cur.service, declaredFormat: S.cur.declaredFormat, mime: S.cur.mime, available: S.cur.available },
      kind: rec.kind, title: rec.title, params: rec.params, unit: m?.unit || null, measureName: rec.params.measure || 'Nombre de lignes',
      filters: filtersFor(), filterLabels: S.filters.map(f => f.label),
    });
    store('compare', list);
    toast(`Ajouté au comparateur (${list.length} série(s)). Ouvrez l'onglet « Comparer » pour les confronter.`);
  }

  // Ajout de la carte au comparateur (séries territoriales)
  S.addMapToCompare = () => {
    const cfg = S.mapCfg; if (!cfg || cfg.mode !== 'choropleth') return;
    addToCompare({ kind: 'map', title: `${cfg.measure || 'Nombre de lignes'} par ${LEVEL[cfg.level]}`, params: { ...cfg } });
  };

  // ---------- Démarrage ----------
  onParamsInit();
  function onParamsInit() { selectResource(S.params.get('r')); }

  // bouton comparateur de la carte (ajouté après rendu)
  const obs = new MutationObserver(() => {
    const f = root.querySelector('#mform');
    if (f && !f.querySelector('#mcmp')) {
      const b = h('<button class="btn small" type="button" id="mcmp">+ Comparer</button>'); b.onclick = () => S.addMapToCompare(); f.append(b);
      const p2 = h('<button class="btn small" type="button" id="mpin" title="Épingler dans mon tableau de bord">📌 Épingler</button>'); p2.onclick = () => S.mapCfg && pinSpec(mapSpec()); f.append(p2);
      const e2 = h('<button class="btn small" type="button" id="memb" title="Intégrer dans un autre site">&lt;/&gt; Intégrer</button>'); e2.onclick = () => S.mapCfg && guardLocal() && embedDialog(mapSpec()); f.append(e2);
    }
  });
  obs.observe(root, { childList: true, subtree: true });

  return {
    onParams,
    cleanup: () => { obs.disconnect(); markAllDirty(); S.mapUi?.destroy(); stopLoading(false); if (S.engineId) engine.drop(S.engineId).catch(() => {}); },
  };
}
