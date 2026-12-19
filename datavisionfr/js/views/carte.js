// Carte du catalogue : jeux de données par territoire déclaré, exploration par clic.
import { catalog } from '../api.js';
import { esc, fmtNum, fmtDate, go } from '../util.js';
import { createMap } from '../ui/map.js';
import { miniCard, errorBox } from './common.js';
import { getZoneCounts } from './zonecounts.js';

export default async function carte(root, ctx) {
  let level = ctx.params.get('niveau') === 'reg' ? 'reg' : 'dep';
  root.innerHTML = `<div class="row" style="margin-bottom:6px"><h1 style="margin:0">Carte des données publiques</h1><span class="spacer"></span>
    <div class="row" role="radiogroup" aria-label="Niveau géographique"><button class="btn small" data-l="dep" aria-pressed="${level === 'dep'}">Départements</button><button class="btn small" data-l="reg" aria-pressed="${level === 'reg'}">Régions</button></div></div>
    <p class="muted small" style="max-width:900px">Chaque territoire est coloré selon le nombre de jeux de données dont la <b>couverture géographique déclarée</b> par le producteur est précisément ce territoire (les jeux nationaux ne sont pas comptés). Cliquez sur un territoire pour voir ses jeux de données. Les données détaillées de chaque jeu se cartographient ensuite depuis sa fiche.</p>
    <div class="maplayout"><div><div class="mapwrap" id="cmap" style="height:620px"></div><p class="xs muted" id="cstat"></p></div><aside class="card pad sidepanel" id="cside" style="max-height:620px"><p class="muted">Sélectionnez un territoire sur la carte.</p></aside></div>`;
  root.querySelectorAll('[data-l]').forEach(b => { b.onclick = () => go('/carte', { niveau: b.dataset.l }); });
  const mu = createMap(root.querySelector('#cmap'));
  const stat = root.querySelector('#cstat'); const side = root.querySelector('#cside');
  const prefix = level === 'reg' ? 'fr:region:' : 'fr:departement:';
  const onClick = async (code, nom) => {
    side.innerHTML = `<h2>${esc(nom)}</h2><div class="loading"><span class="spinner"></span></div>`;
    try {
      const r = await catalog.searchDatasets({ geozone: prefix + code, page_size: 12, sort: '-last_update' });
      side.innerHTML = `<h2>${esc(nom)}</h2><p class="small muted">${fmtNum(r.total)} jeu(x) de données déclarant ce territoire, du plus récemment mis à jour au plus ancien.</p><div class="grid" style="gap:8px">${r.data.map(miniCard).join('') || '<p class="muted">Aucun jeu.</p>'}</div>
        <div class="row" style="margin-top:10px"><a class="btn small primary" href="#/explorer?${new URLSearchParams({ zone: prefix + code, zlabel: nom })}">Tous les jeux de ce territoire</a><a class="btn small" href="#/explorer?${new URLSearchParams({ q: nom })}">Recherche « ${esc(nom)} »</a></div>`;
    } catch (e) { side.innerHTML = `<h2>${esc(nom)}</h2>` + errorBox(e, () => onClick(code, nom)); }
  };
  const draw = (counts, done, t) => {
    const data = Object.entries(counts).map(([code, value]) => ({ code, value, rows: value, label: code }));
    stat.innerHTML = done ? `Source : API data.gouv.fr (filtre « geozone »), comptage du ${esc(fmtDate(new Date(t || Date.now()).toISOString(), true))}, mis en cache 24 h.` : `<span class="spinner" style="width:12px;height:12px"></span> Interrogation du catalogue : ${data.length} territoires comptés…`;
    mu?.choropleth({ level, data, title: 'Jeux de données', rowsLabel: null, onClick });
  };
  if (mu) getZoneCounts(level, draw).catch(e => { stat.textContent = e.message; });
  return { cleanup: () => mu?.destroy() };
}
