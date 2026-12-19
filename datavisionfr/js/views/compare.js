// Comparateur : confronte des séries issues de jeux différents, après vérification de leur compatibilité.
import { esc, fmtNum, store, fmtDate, truncate, toast } from '../util.js';
import { loadResource } from '../loader.js';
import { engine, engineEpoch } from '../engine/client.js';
import { aggLabel, levelsFor } from '../engine/aggregate.js';
import { catalog } from '../api.js';
import { describeResource } from '../access.js';
import { SUGGESTIONS } from './suggestions.js';
import { buildOption, mountChart, miniTable, exportChart, palette } from '../ui/charts.js';
import { createMap } from '../ui/map.js';
import { download, slugify } from '../util.js';

const loaded = new Map(); // id d'élément → promesse de chargement
let loadedEpoch = 0;     // si le moteur a été réinitialisé (annulation), on recharge
const LEVEL = { dep: 'département', reg: 'région', com: 'commune' };

// Plusieurs séries tirées du même fichier partagent un seul chargement.
const keyOf = it => it.engineKey || it.id;
const eid = it => 'cmp-' + keyOf(it);
function ensureLoaded(item) {
  if (loadedEpoch !== engineEpoch()) { loaded.clear(); loadedEpoch = engineEpoch(); }
  const k = keyOf(item);
  if (!loaded.has(k)) loaded.set(k, loadResource(item.resource, 'cmp-' + k).catch(e => { loaded.delete(k); throw e; }));
  return loaded.get(k);
}
function release(item, list) {
  const k = keyOf(item);
  if (list.some(x => x.id !== item.id && keyOf(x) === k)) return;
  loaded.delete(k); engine.drop('cmp-' + k).catch(() => {});
}

// Construit les séries d'une comparaison suggérée : le fichier est chargé, puis les colonnes
// sont retrouvées par leur nom (les producteurs peuvent renommer légèrement une colonne).
async function buildSuggestion(sug, onStep) {
  const items = [];
  const cache = new Map();
  for (const [n, rec] of sug.series.entries()) {
    onStep?.(`Série ${n + 1}/${sug.series.length} : lecture de « ${rec.label} »…`);
    const ck = rec.dataset + '|' + rec.resource;
    if (!cache.has(ck)) {
      const ds = await catalog.dataset(rec.dataset);
      const r = (ds.resources || []).find(x => x.id === rec.resource);
      if (!r) throw new Error(`La ressource attendue n'existe plus dans « ${ds.title} ».`);
      const desc = describeResource(r);
      const key = 'sug-' + rec.resource;
      const res = await (loaded.get(key) || (() => { const p = loadResource(desc, 'cmp-' + key); loaded.set(key, p); loadedEpoch = engineEpoch(); return p; })());
      cache.set(ck, { ds, desc, res, key });
    }
    const { ds, desc, res, key } = cache.get(ck);
    const cols = res.profile.columns;
    const find = re => { const rx = new RegExp(re, 'i'); const c = cols.find(x => rx.test(x.name)); if (!c) throw new Error(`Colonne introuvable (${re}) dans « ${ds.title} » : le fichier a peut-être changé.`); return c.name; };
    const measure = find(rec.measure);
    const filters = (rec.filters || []).map(f => ({ col: find(f.col), op: f.op || 'eq', value: f.value }));
    let params;
    if (rec.kind === 'map') {
      const cand = res.profile.geo.usable.find(c => levelsFor(c).includes(rec.level));
      if (!cand) throw new Error(`Aucune colonne géographique au niveau ${LEVEL[rec.level]} détectée dans « ${ds.title} ».`);
      params = { mode: 'choropleth', cand, level: rec.level, measure, agg: rec.agg || 'sum' };
    } else {
      params = { key: { kind: 'time', col: find(rec.time), grain: 'year' }, measure, agg: rec.agg || 'sum' };
    }
    items.push({
      id: Math.random().toString(36).slice(2), engineKey: key, added: new Date().toISOString(),
      datasetId: ds.id, datasetTitle: ds.title, resource: desc, kind: rec.kind, title: rec.label, params,
      unit: rec.unit || res.profile.columns.find(c => c.name === measure)?.unit || null, measureName: measure,
      filters, filterLabels: filters.map(f => `${f.col} ${f.op === 'contains' ? 'contient' : '='} ${f.value}`),
    });
  }
  return items;
}

export default async function compare(root) {
  const charts = [];
  const render = async () => {
    charts.forEach(c => c?._dvCleanup?.()); charts.length = 0;
    const list = store('compare') || [];
    root.innerHTML = `<h1>Comparer</h1><p class="muted" style="max-width:820px">Ajoutez des séries depuis les graphiques d'évolution (bouton « + Comparer ») ou depuis la carte d'un jeu de données. Avant toute comparaison, DataVision vérifie les axes (temps ou territoire), les unités, les périodes couvertes et les agrégations ; si la comparaison n'est pas fiable, il l'explique au lieu de produire un résultat trompeur.</p>
      <details class="card pad sugbox" ${list.length ? '' : 'open'}><summary><b>Comparaisons prêtes à essayer</b> <span class="small muted">— des jeux réels de data.gouv.fr, choisis parce qu'ils se comparent vraiment</span></summary><div class="sugs">${SUGGESTIONS.map((g, i) => `<div class="card sug"><div class="row" style="gap:6px">${g.tags.map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div><h3>${esc(g.title)}</h3><p class="small muted">${esc(g.why)}</p><ul class="xs">${g.series.map(x => `<li>${esc(x.label)}</li>`).join('')}</ul><button class="btn small primary" data-sug="${i}">Lancer cette comparaison</button><div class="xs" data-sugst="${i}"></div></div>`).join('')}</div>
        <p class="xs muted" style="margin:10px 0 0">Les fichiers sont lus en entier depuis data.gouv.fr : comptez quelques secondes à une minute selon la connexion. La comparaison remplace le contenu actuel du comparateur.</p></details>
      <div id="items" class="grid" style="gap:8px;margin:14px 0"></div><div id="similar"></div><div id="out"></div>`;
    root.querySelectorAll('[data-sug]').forEach(b => {
      b.onclick = async () => {
        const st = root.querySelector(`[data-sugst="${b.dataset.sug}"]`);
        root.querySelectorAll('[data-sug]').forEach(x => { x.disabled = true; });
        try {
          const built = await buildSuggestion(SUGGESTIONS[+b.dataset.sug], m => { st.innerHTML = `<span class="spinner" style="width:12px;height:12px"></span> ${esc(m)}`; });
          (store('compare') || []).forEach(x => release(x, []));
          store('compare', built); toast('Comparaison chargée.'); render();
        } catch (e) { st.innerHTML = `<span style="color:var(--bad)">⚠ ${esc(e.message)}</span>`; root.querySelectorAll('[data-sug]').forEach(x => { x.disabled = false; }); }
      };
    });
    const items = root.querySelector('#items');
    if (!list.length) { items.innerHTML = '<div class="card empty"><div class="big">⚖</div><p>Le comparateur est vide.</p><p class="small">Lancez une comparaison prête ci-dessus, ou <a href="#/explorer">explorez un jeu de données</a>, ouvrez l\'onglet Graphiques ou Carte et cliquez sur « + Comparer ».</p></div>'; return; }
    similar(root.querySelector('#similar'), list);
    const pal = palette();
    items.innerHTML = list.map((it, i) => `<div class="card cmpitem"><span class="swatch" style="background:${pal[i % 8]}"></span><div style="flex:1;min-width:0"><b>${esc(it.title)}</b><div class="xs muted">${esc(truncate(it.datasetTitle, 90))} · ${esc(truncate(it.resource.title, 60))}${it.filterLabels?.length ? ` · filtres : ${esc(it.filterLabels.join(' ; '))}` : ''} · ajouté le ${esc(fmtDate(it.added))}</div><div class="xs" id="st-${it.id}"><span class="spinner" style="width:12px;height:12px"></span> chargement…</div></div><a class="btn small" href="#/jeu/${encodeURIComponent(it.datasetId)}?r=${encodeURIComponent(it.resource.id)}">Ouvrir</a><button class="btn small" data-del="${esc(it.id)}" aria-label="Retirer">✕</button></div>`).join('') + '<div class="row"><button class="btn small ghost" id="clearall">Vider le comparateur</button></div>';
    items.querySelectorAll('[data-del]').forEach(b => { b.onclick = () => { const it = list.find(x => x.id === b.dataset.del); release(it, list); store('compare', list.filter(x => x.id !== b.dataset.del)); render(); }; });
    root.querySelector('#clearall').onclick = () => { list.forEach(x => release(x, [])); store('compare', []); render(); };

    // Calcul de chaque série
    const results = await Promise.all(list.map(async (it, i) => {
      const st = root.querySelector(`#st-${it.id}`);
      try {
        await ensureLoaded(it);
        let r;
        if (it.kind === 'map') r = await engine.query(eid(it), 'geoAggregate', { cand: it.params.cand, level: it.params.level, measure: it.params.measure, agg: it.params.agg, filters: it.filters });
        else r = await engine.query(eid(it), 'groupBy', { key: it.params.key, measure: it.params.measure, agg: it.params.agg, filters: it.filters });
        if (st) st.innerHTML = '<span style="color:var(--good)">✓ prêt</span>';
        return { it, r, i };
      } catch (e) { if (st) st.innerHTML = `<span style="color:var(--bad)">⚠ ${esc(e.message)}</span>`; return { it, error: e, i }; }
    }));
    const ok = results.filter(x => x.r);
    const out = root.querySelector('#out');
    if (ok.length < 2) { out.innerHTML = '<div class="notice info"><span class="ico">ⓘ</span><div>Il faut au moins deux séries chargées pour comparer.</div></div>'; return; }

    // Regroupement par type d'axe
    const axisOf = x => (x.it.kind === 'map' ? `terr:${x.it.params.level}` : 'time');
    const groups = {}; ok.forEach(x => { (groups[axisOf(x)] ||= []).push(x); });
    const html = [];
    const blocks = Object.entries(groups);
    if (blocks.length > 1) html.push(`<div class="notice warn" style="margin-bottom:12px"><span class="ico">⚠</span><div><b>Séries de natures différentes.</b> Certaines sont temporelles, d'autres territoriales (ou à des niveaux géographiques différents) : elles sont comparées par groupe homogène uniquement.</div></div>`);
    out.innerHTML = html.join('');
    for (const [axis, xs] of blocks) {
      const box = document.createElement('div'); box.className = 'card pad'; box.style.marginBottom = '16px'; out.append(box);
      if (xs.length < 2) { box.innerHTML = `<p class="small muted">« ${esc(xs[0].it.title)} » est seule de son type (${axis === 'time' ? 'évolution temporelle' : `par ${LEVEL[axis.split(':')[1]]}`}) : rien à comparer.</p>`; continue; }
      if (axis === 'time') await timeBlock(box, xs); else await terrBlock(box, xs, axis.split(':')[1]);
    }
  };

  async function timeBlock(box, xs) {
    // homogénéisation du pas de temps
    const grains = new Set(xs.map(x => x.r.meta.grain));
    let note = '';
    if (grains.size > 1) {
      note = `Pas de temps différents (${[...grains].join(', ')}) : toutes les séries sont ramenées à l'année.`;
      for (const x of xs) x.r = await engine.query(eid(x.it), 'groupBy', { key: { ...x.it.params.key, grain: 'year' }, measure: x.it.params.measure, agg: x.it.params.agg, filters: x.it.filters });
    }
    const checks = compatChecks(xs);
    const keys = [...new Set(xs.flatMap(x => x.r.categories))].sort();
    const common = keys.filter(k => xs.every(x => x.r.categories.includes(k)));
    if (!common.length) checks.push(['bad', 'Aucune période commune entre les séries : la comparaison n\'est pas possible.']);
    else if (common.length < keys.length) checks.push(['warn', `Périodes communes : ${common[0]} → ${common[common.length - 1]} (${common.length} sur ${keys.length}). Les périodes non partagées sont affichées mais ne doivent pas être comparées.`]);
    if (note) checks.push(['info', note]);
    const units = new Set(xs.map(x => x.it.unit || '?'));
    const scales = xs.map(x => Math.max(...x.r.series[0].data.map(v => Math.abs(v || 0))));
    const ratio = Math.max(...scales) / Math.max(1e-9, Math.min(...scales));
    const indexDefault = units.size > 1 || ratio > 20;
    box.innerHTML = `<h2 style="font-size:1.1rem">Évolution comparée</h2>${checksHtml(checks)}
      <div class="row" style="margin:8px 0"><label class="row small" style="gap:6px"><input type="checkbox" id="idx" ${indexDefault ? 'checked' : ''}> Indice base 100 (première période commune)</label><span class="xs muted">${indexDefault ? 'Activé car les séries ont des unités ou des ordres de grandeur différents : on compare des évolutions, pas des niveaux (jamais de double axe).' : ''}</span><span class="spacer"></span><button class="btn small" data-x="png">PNG</button><button class="btn small" data-x="csv">CSV</button></div>
      <div class="chart" style="height:400px"></div><div class="tview"></div>`;
    if (checks.some(c => c[0] === 'bad')) { box.querySelector('.chart').remove(); return; }
    let ch = null;
    const draw = () => {
      const idx = box.querySelector('#idx').checked;
      const base = common[0];
      const series = xs.map(x => {
        const m = new Map(x.r.categories.map((k, j) => [k, x.r.series[0].data[j]]));
        const b0 = m.get(base);
        return { name: truncate(x.it.title, 50), data: keys.map(k => { const v = m.get(k); if (v === undefined || v === null) return null; return idx ? (b0 ? Math.round(v / b0 * 10000) / 100 : null) : v; }) };
      });
      const built = buildOption('line', { categories: keys, series });
      ch?._dvCleanup?.();
      const el = box.querySelector('.chart'); el.innerHTML = '';
      ch = mountChart(el, built); charts.push(ch);
      box.querySelector('.tview').innerHTML = `<details style="margin-top:8px"><summary class="small">Données comparées</summary>${miniTable(built.table)}</details>`;
      box.querySelectorAll('[data-x]').forEach(b => { b.onclick = () => exportChart(ch, built, 'comparaison', b.dataset.x, { title: 'Comparaison', source: 'Sources : jeux de données data.gouv.fr comparés' }); });
    };
    box.querySelector('#idx').onchange = draw; draw();
  }

  async function terrBlock(box, xs, level) {
    const checks = compatChecks(xs);
    const maps = xs.map(x => new Map(x.r.data.map(d => [d.code, d])));
    const codes = [...new Set(xs.flatMap(x => x.r.data.map(d => d.code)))];
    const common = codes.filter(c => maps.every(m => m.has(c)));
    if (common.length < 3) checks.push(['bad', `Seulement ${common.length} ${LEVEL[level]}(s) en commun : comparaison non pertinente.`]);
    else if (common.length < codes.length) checks.push(['warn', `${common.length} ${LEVEL[level]}s couverts par toutes les séries sur ${codes.length}.`]);
    for (const x of xs) if (x.r.meta.matchRate < 0.95) checks.push(['warn', `« ${truncate(x.it.title, 50)} » : seulement ${(x.r.meta.matchRate * 100).toFixed(0)} % des lignes rapprochées d'un territoire.`]);
    box.innerHTML = `<h2 style="font-size:1.1rem">Comparaison par ${LEVEL[level]}</h2>${checksHtml(checks)}<div id="tb"></div>`;
    if (checks.some(c => c[0] === 'bad')) return;
    const label = c => xs[0].r.data.find(d => d.code === c)?.label || maps.find(m => m.has(c))?.get(c)?.label || c;
    const rows = common.map(c => [c, label(c), ...maps.map(m => m.get(c).value)]);
    const headers = ['Code', LEVEL[level], ...xs.map(x => truncate(x.it.title, 40))];
    let extra = '';
    if (xs.length === 2) {
      const a = rows.map(r => r[2]), b = rows.map(r => r[3]);
      const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
      let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
      const r = sab / Math.sqrt(saa * sbb);
      extra = `<p class="small">Corrélation de Pearson entre les deux séries sur ${n} ${LEVEL[level]}s : <b>r = ${Number.isFinite(r) ? r.toLocaleString('fr-FR', { maximumFractionDigits: 3 }) : '—'}</b>. Une corrélation ne prouve pas un lien de cause à effet ; des séries liées à la taille des territoires (population) sont souvent corrélées pour cette seule raison.</p><div class="chart" style="height:380px"></div>`;
    }
    box.querySelector('#tb').innerHTML = (xs.length === 2 ? '<div id="cross"></div>' : '') + extra + miniTable({ headers, rows }, 400);
    if (xs.length === 2) {
      const built = buildOption('scatter', { points: rows.map(r => [r[2], r[3]]) }, { x: headers[2], y: headers[3] });
      built.option.tooltip.formatter = p => `<b>${esc(rows[p.dataIndex][1])}</b><br>${esc(headers[2])} : ${fmtNum(p.value[0])}<br>${esc(headers[3])} : ${fmtNum(p.value[1])}`;
      charts.push(mountChart(box.querySelector('.chart'), built));
      crossBlock(box.querySelector('#cross'), xs, rows, level);
    }
  }

  // Croisement de deux séries territoriales : ratio A ÷ B (ex. cambriolages pour 1 000 habitants).
  function crossBlock(el, xs, rows, level) {
    const [A, B] = xs.map(x => x.it);
    // par défaut, on divise par la série qui ressemble à une population
    const popLike = it => /pop|habitant/i.test(`${it.title} ${it.measureName} ${it.unit || ''}`);
    let dir = popLike(A) && !popLike(B) ? 'ba' : 'ab';
    let mult = popLike(A) || popLike(B) ? 1000 : 1;
    el.innerHTML = `<div class="card pad" style="margin:0 0 14px;background:var(--surface-2)">
      <h3 style="margin-top:0">Croiser les deux jeux</h3>
      <form class="row small" id="xform" style="align-items:flex-end">
        <label class="field">Calcul<select name="dir"><option value="ab">${esc(truncate(A.title, 45))} ÷ ${esc(truncate(B.title, 45))}</option><option value="ba">${esc(truncate(B.title, 45))} ÷ ${esc(truncate(A.title, 45))}</option></select></label>
        <label class="field">Exprimé<select name="mult"><option value="1">tel quel</option><option value="100">pour 100</option><option value="1000">pour 1 000</option><option value="10000">pour 10 000</option><option value="100000">pour 100 000</option></select></label>
        <button class="btn small" type="button" id="xcsv">CSV</button><button class="btn small" type="button" id="xpng">PNG de la carte</button>
      </form>
      <p class="xs muted" id="xnote"></p>
      <div class="maplayout" style="grid-template-columns:minmax(0,1fr) 300px"><div class="mapwrap" id="xmap" style="height:460px"></div><aside class="card pad sidepanel" id="xside" style="max-height:460px"></aside></div></div>`;
    const form = el.querySelector('#xform'); form.dir.value = dir; form.mult.value = String(mult);
    const mu = createMap(el.querySelector('#xmap'), {});
    let cur = [];
    const draw = async () => {
      dir = form.dir.value; mult = +form.mult.value;
      const [N, D] = dir === 'ab' ? [A, B] : [B, A];
      const [iN, iD] = dir === 'ab' ? [2, 3] : [3, 2];
      cur = rows.filter(r => r[iD]).map(r => ({ code: r[0], label: r[1], value: r[iN] / r[iD] * mult, rows: 1 }));
      const skipped = rows.length - cur.length;
      const unit = `${N.unit || N.measureName}${mult > 1 ? ` pour ${mult.toLocaleString('fr-FR')} ${D.unit || D.measureName}` : ` par ${D.unit || D.measureName}`}`;
      el.querySelector('#xnote').textContent = `${cur.length} ${LEVEL[level]}s croisés${skipped ? ` (${skipped} exclus : dénominateur nul)` : ''}. Résultat en ${unit}. Le croisement n'a de sens que si les deux séries portent sur la même période et le même champ.`;
      if (mu) await mu.choropleth({ level, data: cur, title: unit, rowsLabel: '' });
      const sorted = cur.slice().sort((a, b) => b.value - a.value);
      el.querySelector('#xside').innerHTML = `<h3>Classement</h3><p class="xs muted">${esc(unit)}</p><ol class="small" style="padding-left:20px">${sorted.slice(0, 12).map(d => `<li>${esc(d.label)} — <b>${fmtNum(d.value, { digits: 2 })}</b></li>`).join('')}</ol>${sorted.length > 12 ? `<p class="xs muted">… et ${sorted.length - 12} autres (voir CSV). Plus faible : ${esc(sorted[sorted.length - 1].label)} (${fmtNum(sorted[sorted.length - 1].value, { digits: 2 })}).</p>` : ''}`;
      el._unit = unit;
    };
    form.onchange = draw; draw();
    el.querySelector('#xcsv').onclick = async () => { const { toCsv } = await import('../ui/charts.js'); download('croisement.csv', toCsv(['Code', LEVEL[level], el._unit], cur.map(d => [d.code, d.label, d.value])), 'text/csv;charset=utf-8'); };
    el.querySelector('#xpng').onclick = async () => { if (mu) download(slugify('croisement') + '.png', await mu.exportPng({ title: el._unit, source: `Sources : « ${A.datasetTitle} » et « ${B.datasetTitle} » via data.gouv.fr` })); };
    charts.push({ _dvCleanup: () => mu?.destroy() });
  }

  // Jeux qui ont des chances de se comparer aux séries présentes : même maille géographique, ou séries annuelles.
  async function similar(el, list) {
    const map = list.find(x => x.kind === 'map');
    const gran = map ? { dep: 'fr:departement', reg: 'fr:region', com: 'fr:commune' }[map.params.level] : null;
    const params = gran ? { granularity: gran, format_family: 'tabular', sort: '-views', page_size: 8 } : { q: 'évolution annuelle', format_family: 'tabular', sort: '-views', page_size: 8 };
    el.innerHTML = '';
    try {
      const r = await catalog.search(params);
      const have = new Set(list.map(x => x.datasetId));
      const ds = (r.data || []).filter(d => !have.has(d.id)).slice(0, 6);
      if (!ds.length) return;
      el.innerHTML = `<details class="card pad" style="margin-bottom:14px"><summary><b>Autres jeux qui peuvent s'y comparer</b> <span class="small muted">— ${gran ? `détaillés par ${LEVEL[map.params.level]}, comme votre carte` : 'séries suivies dans le temps'}</span></summary>
        <p class="xs muted">Ouvrez-en un, choisissez une représentation (carte par ${gran ? LEVEL[map.params.level] : 'territoire'} ou courbe d'évolution) puis cliquez sur « + Comparer ».</p>
        <ul class="small">${ds.map(d => `<li><a href="#/jeu/${encodeURIComponent(d.id)}">${esc(d.title)}</a> <span class="xs muted">— ${esc(d.organization?.name || '')}</span></li>`).join('')}</ul></details>`;
    } catch { /* suggestion facultative */ }
  }

  function compatChecks(xs) {
    const c = [];
    const units = [...new Set(xs.map(x => x.it.unit).filter(Boolean))];
    if (units.length > 1) c.push(['warn', `Unités différentes (${units.join(', ')}) : les niveaux ne sont pas comparables directement.`]);
    const aggs = [...new Set(xs.map(x => x.r.agg || x.r.meta.agg))];
    if (aggs.length > 1) c.push(['warn', `Agrégations différentes (${aggs.map(aggLabel).join(', ')}) : vérifiez que les définitions sont équivalentes.`]);
    const partial = xs.filter(x => loaded.get(x.it.id) && x.r && x.partial);
    void partial;
    if (xs.some(x => x.it.filters?.length)) c.push(['info', 'Certaines séries sont filtrées (voir leur description) : la comparaison porte sur ces sous-ensembles.']);
    c.push(['info', 'Vérifiez aussi que les définitions et méthodes de calcul des producteurs sont équivalentes (champ, mode de collecte).']);
    return c;
  }
  const checksHtml = cs => cs.map(([l, m]) => `<div class="notice ${l === 'bad' ? 'bad' : l === 'warn' ? 'warn' : 'info'} small" style="margin:4px 0"><span class="ico">${l === 'bad' ? '⊘' : l === 'warn' ? '⚠' : 'ⓘ'}</span><div>${esc(m)}</div></div>`).join('');

  await render();
  void toast;
  return { cleanup: () => charts.forEach(c => c?._dvCleanup?.()) };
}
