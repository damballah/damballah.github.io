// Accueil léger : la liste des jeux de données s'affiche immédiatement ; un clic ouvre le jeu et lance son analyse.
// Aucune bibliothèque graphique ni carte n'est chargée ici.
import { catalog, SEARCH_WINDOW } from '../api.js';
import { THEMES } from '../config.js';
import { esc, fmtNum, fmtDate, go, store } from '../util.js';
import { datasetCard, errorBox, skeletonList, zoneNameMap, MAP_ICON } from './common.js';
import { checkFavoriteUpdates } from '../space.js';
import { decorateMapBadges, mapScanner } from '../mapcheck.js';

const SORTS = [['-last_update', 'Récemment mis à jour'], ['-created', 'Nouveaux'], ['-views', 'Les plus consultés'], ['-reuses', 'Les plus réutilisés'], ['carte', 'Avec carte']];

export default async function home(root, ctx) {
  const lastVisit = store('lastVisit');
  store('lastVisit', new Date().toISOString());
  let sort = ctx.params.get('tri') || '-last_update';
  if (!SORTS.some(s => s[0] === sort)) sort = '-last_update';
  let page = 1;

  checkFavoriteUpdates().then(up => {
    const el = root.querySelector('#favupd');
    if (el && up.length) el.innerHTML = `<div class="notice ok" style="margin-bottom:8px"><span class="ico">★</span><div><b>${up.length} jeu(x) que vous suivez ${up.length > 1 ? 'ont' : 'a'} été mis à jour :</b> ${up.slice(0, 5).map(f => `<a href="#/jeu/${encodeURIComponent(f.id)}">${esc(f.title)}</a>`).join(' · ')}${up.length > 5 ? ` · <a href="#/mon-espace">et ${up.length - 5} autre(s)</a>` : ''}</div></div>`;
  }).catch(() => {});
  root.innerHTML = `
    <div style="max-width:980px;margin:0 auto">
      <h1 style="margin-bottom:4px">Les données publiques françaises, en un clic</h1>
      <p class="muted" style="margin-top:0">Tout le catalogue de data.gouv.fr, en direct. Cliquez sur un jeu de données pour l'ouvrir : aperçu, graphiques et carte sont générés à ce moment-là.</p>
      <form class="bigsearch" id="hs" role="search">
        <label class="sr" for="hq">Rechercher</label>
        <input id="hq" type="search" placeholder="Rechercher : population, qualité de l'air, budget, accidents…" autocomplete="off">
        <button class="btn primary" type="submit">Rechercher</button>
      </form>
      <div class="chips" style="margin:6px 0 14px">${THEMES.map(t => `<a class="chip" href="#/explorer?q=${encodeURIComponent(t.q)}&theme=${t.id}">${t.icon} ${esc(t.label)}</a>`).join('')}</div>
      <div id="favupd"></div><div id="newsince"></div>
      <div class="row" style="margin:8px 0 10px">
        <div class="row" role="tablist" aria-label="Ordre de la liste">${SORTS.map(([v, l]) => `<button class="btn small ${v === sort ? 'primary' : ''} ${v === 'carte' ? 'withicon' : ''}" data-s="${v}" role="tab" aria-selected="${v === sort}">${v === 'carte' ? MAP_ICON : ''}${l}</button>`).join('')}</div>
        <span class="spacer"></span><span class="small muted" id="total"></span>
      </div>
      <div class="results" id="list">${skeletonList(6)}</div>
      <div class="row" style="justify-content:center;margin-top:14px"><button class="btn" id="more" hidden>Afficher 20 jeux de plus</button></div>
    </div>`;

  root.querySelector('#hs').onsubmit = e => { e.preventDefault(); go('/explorer', { q: root.querySelector('#hq').value.trim() }); };
  root.querySelectorAll('[data-s]').forEach(b => { b.onclick = () => go('/', { tri: b.dataset.s }); });

  const list = root.querySelector('#list'); const more = root.querySelector('#more');
  let names = null;
  const namesP = zoneNameMap().then(n => { names = n; }).catch(() => {});

  let scanner = null;
  async function load() {
    more.disabled = true;
    if (sort === 'carte') return loadMaps();
    try {
      const [r] = await Promise.all([catalog.search({ sort, page, page_size: 20 }), namesP]);
      if (page === 1) list.innerHTML = '';
      list.insertAdjacentHTML('beforeend', r.data.map(d => datasetCard(d, names)).join(''));
      decorateMapBadges(list, r.data);
      root.querySelector('#total').textContent = r.totalExact === false ? `plus de ${fmtNum(r.total)} jeux de données` : `${fmtNum(r.total)} jeux de données`;
      root.querySelector('#total').title = 'Nombre de jeux publiés sur data.gouv.fr, tel que compté par son moteur de recherche à l\'instant.';
      more.hidden = page * 20 >= Math.min(r.total, SEARCH_WINDOW); more.disabled = false;
    } catch (e) {
      if (page === 1) list.innerHTML = errorBox(e, load);
      else { more.disabled = false; }
    }
  }
  // Onglet « Avec carte » : seuls les jeux dont la carte a été vérifiée sont affichés.
  async function loadMaps() {
    const tot = root.querySelector('#total');
    scanner ||= mapScanner({ sort: '-views' });
    try {
      await namesP;
      const r = await scanner.next(20, st => { tot.textContent = `Vérification des jeux… ${fmtNum(st.found)} carte(s) confirmée(s) sur ${fmtNum(st.examined)} jeu(x) examiné(s)`; });
      if (page === 1) list.innerHTML = '';
      list.insertAdjacentHTML('beforeend', r.items.map(d => datasetCard(d, names)).join(''));
      decorateMapBadges(list, r.items);
      tot.textContent = `${fmtNum(r.found)} jeu(x) avec une carte vérifiée, parmi les ${fmtNum(r.examined)} plus consultés examinés`;
      if (!r.found && page === 1) list.innerHTML = '<div class="card empty"><p>Aucune carte confirmée parmi les jeux examinés.</p></div>';
      more.hidden = r.exhausted; more.disabled = false;
    } catch (e) { if (page === 1) list.innerHTML = errorBox(e, loadMaps); more.disabled = false; }
  }
  more.onclick = () => { page++; load(); };
  load();

  // Nouveautés depuis la dernière visite (une seule requête légère)
  if (lastVisit) {
    catalog.search({ sort: '-created', page_size: 50 }).then(r => {
      const n = r.data.filter(d => new Date(d.created_at) > new Date(lastVisit)).length;
      if (n) root.querySelector('#newsince').innerHTML = `<div class="notice ok" style="margin-bottom:8px"><span class="ico">✦</span><div><b>${n >= 50 ? 'Plus de 50' : n} nouveau(x) jeu(x) de données</b> depuis votre dernière visite (${esc(fmtDate(lastVisit, true))}). <a href="#/?tri=-created">Les voir</a></div></div>`;
    }).catch(() => {});
  }
}
