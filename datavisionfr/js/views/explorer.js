// Recherche et découverte : API de recherche v2 de data.gouv.fr (réponses légères, filtres et comptages par filtre).
import { catalog, SEARCH_WINDOW } from '../api.js';
import { THEMES, LICENSES } from '../config.js';
import { esc, fmtNum, go, debounce } from '../util.js';
import { datasetCard, errorBox, skeletonList, zoneNameMap, MAP_ICON } from './common.js';
import { loadLevelGeo } from '../ui/map.js';
import { decorateMapBadges, mapScanner } from '../mapcheck.js';

const SORTS = [['', 'Pertinence'], ['titre', 'Ordre alphabétique (A → Z)'], ['-titre', 'Ordre alphabétique (Z → A)'], ['-last_update', 'Dernière mise à jour (récent d\'abord)'], ['last_update', 'Dernière mise à jour (ancien d\'abord)'], ['-created', 'Date de publication (récent d\'abord)'], ['created', 'Date de publication (ancien d\'abord)'], ['-views', 'Les plus consultés'], ['-reuses', 'Les plus réutilisés'], ['-followers', 'Les plus suivis']];
const MAJ = [['', 'Toutes les dates'], ['last_30_days', 'Ces 30 derniers jours'], ['last_12_months', 'Ces 12 derniers mois'], ['last_3_years', 'Ces 3 dernières années']];
const FAMILY = [['', 'Tous les types'], ['tabular', 'Tableaux (CSV, Excel…)'], ['geographical', 'Données géographiques'], ['machine_readable', 'Formats structurés (JSON, XML…)'], ['documents', 'Documents (PDF…)'], ['other', 'Autres']];
const GRAN = [['', 'Toutes les mailles'], ['fr:commune', 'Par commune'], ['fr:epci', 'Par intercommunalité'], ['fr:departement', 'Par département'], ['fr:region', 'Par région'], ['country', 'France entière'], ['fr:iris', 'Par IRIS (quartier)'], ['poi', 'Par lieu précis (adresse, point)']];
const LEVEL_FR = { 'fr:commune': 'commune', 'fr:departement': 'département', 'fr:region': 'région', 'fr:epci': 'intercommunalité', 'country': 'pays' };
// Tri alphabétique : l'API de recherche de data.gouv.fr ne sait pas trier par titre (et son autre API trie par code
// informatique : majuscules avant minuscules, lettres accentuées après Z). On charge donc TOUS les résultats et on les
// trie ici selon l'ordre du dictionnaire français, ce qui n'est possible que si la recherche n'est pas trop large.
export const ALPHA_MAX = 2000;
const ALPHA_SORTS = new Set(['titre', '-titre']);
const alphaCache = new Map();
const collator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true, ignorePunctuation: true });
const titleKey = d => String(d.title || '').replace(/^[\s"'«»“”‘’(\[\-–—.…]+/, '').trim();
async function alphaSorted(params, desc, onProgress) {
  const key = JSON.stringify(params);
  let all = alphaCache.get(key);
  if (!all) {
    all = []; const per = 500;
    const first = await catalog.search({ ...params, page: 1, page_size: per });
    all.push(...first.data); onProgress?.(all.length, first.total);
    const pages = Math.ceil(first.total / per);
    for (let pg = 2; pg <= pages; pg++) {
      const r = await catalog.search({ ...params, page: pg, page_size: per });
      all.push(...r.data); onProgress?.(all.length, first.total);
      if (!r.data.length) break;
    }
    const seen = new Set(); all = all.filter(d => !seen.has(d.id) && seen.add(d.id));
    all.sort((a, b) => collator.compare(titleKey(a), titleKey(b)) || String(a.title).localeCompare(String(b.title), 'fr'));
    alphaCache.set(key, all); if (alphaCache.size > 6) alphaCache.delete(alphaCache.keys().next().value);
  }
  return desc ? [...all].reverse() : all;
}

const PRODUCER = [['', 'Tous les producteurs'], ['public-service', 'Service public'], ['local-authority', 'Collectivité territoriale'], ['association', 'Association'], ['company', 'Entreprise'], ['user', 'Particulier'], ['not-specified', 'Non précisé']];

export default async function explorer(root, ctx) {
  const p = Object.fromEntries(ctx.params.entries());
  const page = Math.max(1, +p.page || 1);
  const theme = THEMES.find(t => t.id === p.theme);
  const [dep, reg] = await Promise.all([loadLevelGeo('dep'), loadLevelGeo('reg')]);
  const zoneOpts = [
    ...reg.features.map(f => [`fr:region:${f.properties.code}`, `Région — ${f.properties.nom}`]).sort((a, b) => a[1].localeCompare(b[1], 'fr')),
    ...dep.features.map(f => [`fr:departement:${f.properties.code}`, `${f.properties.code} — ${f.properties.nom}`]).sort((a, b) => a[0].localeCompare(b[0], 'fr', { numeric: true })),
  ];
  const years = []; for (let y = new Date().getFullYear() + 1; y >= 1990; y--) years.push(y);
  const sel = (name, opts, cur) => `<select name="${name}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${(cur || '') === v ? 'selected' : ''} data-label="${esc(l)}">${esc(l)}</option>`).join('')}</select>`;

  const nActive = ['carte', 'maj', 'famille', 'format', 'maille', 'producteur', 'zone', 'org', 'licence'].filter(k => p[k]).length + (p.from || p.to ? 1 : 0);
  root.innerHTML = `
  <div class="explorer">
    <aside class="filters card pad" aria-label="Filtres">
      <button type="button" class="btn filtertoggle" aria-expanded="false">⚙ Filtres et tri${nActive ? ` (${nActive})` : ''} <span aria-hidden="true">▾</span></button>
      <form id="ff">
        <label class="field">Mots-clés<input type="search" name="q" value="${esc(p.q || '')}" placeholder="titre, description, producteur…"></label>
        <label class="row mapfilter" style="flex-wrap:nowrap;gap:8px"><input type="checkbox" name="carte" value="1" ${p.carte ? 'checked' : ''}>Avec cartes</label>
        <label class="field">Trier par${sel('sort', SORTS, p.sort)}</label>
        <label class="field">Mis à jour${sel('maj', MAJ, p.maj)}</label>
        <label class="field">Type de données${sel('famille', FAMILY, p.famille)}</label>
        <label class="field">Format précis<select name="format"><option value="">Tous les formats</option>${p.format ? `<option value="${esc(p.format)}" selected>${esc(p.format.toUpperCase())}</option>` : ''}</select></label>
        <label class="field">Maille géographique des données${sel('maille', GRAN, p.maille)}</label>
        <label class="field">Type de producteur${sel('producteur', PRODUCER, p.producteur)}</label>
        <label class="field" style="position:relative">Producteur précis<input type="text" name="orgname" value="${esc(p.orgname || '')}" placeholder="ex. INSEE" autocomplete="off"><input type="hidden" name="org" value="${esc(p.org || '')}"><div id="orgsug" class="card" style="position:absolute;top:100%;left:0;right:0;z-index:30" hidden></div></label>
        <label class="field">Zone géographique déclarée<select name="zone"><option value="">Toutes</option>${zoneOpts.map(([v, l]) => `<option value="${v}" ${p.zone === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}${p.zone && !zoneOpts.some(z => z[0] === p.zone) ? `<option value="${esc(p.zone)}" selected>${esc(p.zlabel || p.zone)}</option>` : ''}</select></label>
        <div class="row" style="gap:8px">
          <label class="field" style="flex:1">Période couverte — de<select name="from"><option value="">—</option>${years.map(y => `<option ${+p.from === y ? 'selected' : ''}>${y}</option>`).join('')}</select></label>
          <label class="field" style="flex:1">à<select name="to"><option value="">—</option>${years.map(y => `<option ${+p.to === y ? 'selected' : ''}>${y}</option>`).join('')}</select></label>
        </div>
        <label class="field">Licence<select name="licence"><option value="">Toutes</option>${p.licence ? `<option value="${esc(p.licence)}" selected>${esc(LICENSES[p.licence] || p.licence)}</option>` : ''}</select></label>
        <div class="row" style="margin-top:6px"><button class="btn primary" type="submit">Appliquer</button><a class="btn ghost small" href="#/explorer">Réinitialiser</a></div>
      </form>
      <p class="xs muted" style="margin:0">Les nombres entre parenthèses indiquent combien de jeux correspondent à chaque choix pour la recherche en cours. « Période couverte » concerne les années décrites par les données, pas leur date de publication. data.gouv.fr ne propose pas de filtre par intervalle de dates de publication : utilisez le tri par date de publication.</p>
    </aside>
    <section>
      <div class="row" style="margin-bottom:10px"><h1 style="margin:0;font-size:1.4rem">${theme ? esc(theme.label) : p.q ? `Résultats pour « ${esc(p.q)} »` : 'Tous les jeux de données'}</h1><span class="spacer"></span><span id="total" class="muted small"></span></div>
      ${theme ? `<p class="xs muted" style="margin-top:-4px">Thème DataVision (non officiel) : recherche « ${esc(theme.q)} » dans le catalogue. Affinez avec les filtres à gauche.</p>` : ''}
      <div class="row" style="margin-bottom:10px;gap:6px"><span class="small muted">Trier :</span>${[['', 'Pertinence'], ['-last_update', 'Mis à jour récemment'], ['-created', 'Publiés récemment'], ['created', 'Plus anciens'], ['-views', 'Plus consultés'], ['titre', 'A → Z'], ['-titre', 'Z → A']].map(([v, l]) => `<button class="btn small ${(p.sort || '') === v ? 'primary' : ''}" data-sort="${v}">${l}</button>`).join('')}</div>
      <div id="placehint"></div>
      <div id="active" class="chips" style="margin-bottom:10px"></div>
      <div class="results" id="results">${skeletonList(5)}</div>
      <nav class="pager" id="pager" aria-label="Pagination des résultats"></nav>
    </section>
  </div>`;

  const form = root.querySelector('#ff');
  const ftog = root.querySelector('.filtertoggle');
  ftog.onclick = () => { const o = root.querySelector('.filters').classList.toggle('open'); ftog.setAttribute('aria-expanded', o); };
  const submit = (extra = {}) => {
    const fd = Object.fromEntries(new FormData(form).entries());
    if (!fd.orgname) fd.org = '';
    go('/explorer', { ...fd, theme: fd.q === theme?.q ? p.theme : '', zlabel: fd.zone ? (zoneOpts.find(z => z[0] === fd.zone)?.[1] || p.zlabel) : '', ...extra });
  };
  form.onsubmit = e => { e.preventDefault(); submit(); };
  form.querySelectorAll('select, input[type=checkbox]').forEach(s => s.addEventListener('change', () => submit()));
  root.querySelectorAll('[data-sort]').forEach(b => { b.onclick = () => go('/explorer', { ...p, page: '', sort: b.dataset.sort }); });

  // Suggestions d'organisations
  const orgInput = form.querySelector('[name=orgname]'); const sug = root.querySelector('#orgsug');
  orgInput.addEventListener('input', debounce(async () => {
    const q = orgInput.value.trim(); form.querySelector('[name=org]').value = '';
    if (q.length < 2) { sug.hidden = true; return; }
    try {
      const list = await catalog.suggestOrganizations(q);
      sug.innerHTML = list.map(o => `<button type="button" class="btn ghost small" style="display:block;width:100%;text-align:left;white-space:normal" data-id="${esc(o.id)}" data-name="${esc(o.name)}">${esc(o.name)}</button>`).join('') || '<div class="pad small muted">Aucune organisation</div>';
      sug.hidden = false;
      sug.querySelectorAll('[data-id]').forEach(b => { b.onclick = () => { form.querySelector('[name=org]').value = b.dataset.id; orgInput.value = b.dataset.name; sug.hidden = true; submit(); }; });
    } catch { sug.hidden = true; }
  }, 300));

  // Filtres actifs
  const lbl = (list, v) => list.find(x => x[0] === v)?.[1] || v;
  const active = [];
  if (p.carte) active.push(['carte', 'Avec cartes']);
  if (p.maj) active.push(['maj', `Mis à jour : ${lbl(MAJ, p.maj).toLowerCase()}`]);
  if (p.famille) active.push(['famille', `Type : ${lbl(FAMILY, p.famille)}`]);
  if (p.format) active.push(['format', `Format : ${p.format.toUpperCase()}`]);
  if (p.maille) active.push(['maille', `Maille : ${lbl(GRAN, p.maille).toLowerCase()}`]);
  if (p.producteur) active.push(['producteur', `Producteur : ${lbl(PRODUCER, p.producteur)}`]);
  if (p.zone) active.push(['zone', `Zone : ${p.zlabel || p.zone}`]);
  if (p.org) active.push(['org', `Producteur : ${p.orgname || p.org}`]);
  if (p.licence) active.push(['licence', `Licence : ${LICENSES[p.licence] || p.licence}`]);
  if (p.from || p.to) active.push(['from', `Période couverte : ${p.from || '…'} – ${p.to || '…'}`]);
  root.querySelector('#active').innerHTML = active.map(([k, l]) => `<span class="chip info">${esc(l)} <button aria-label="Retirer ce filtre" data-k="${k}">✕</button></span>`).join('');
  root.querySelectorAll('#active [data-k]').forEach(b => { b.onclick = () => { const np = { ...p, page: '' }; if (b.dataset.k === 'from') { np.from = ''; np.to = ''; } else np[b.dataset.k] = ''; if (b.dataset.k === 'org') np.orgname = ''; if (b.dataset.k === 'zone') np.zlabel = ''; go('/explorer', np); }; });

  // Comptages par filtre (facettes renvoyées par l'API)
  function applyFacets(f) {
    if (!f) return;
    const count = (facet, v) => { const it = (f[facet] || []).find(x => x.name === (v || 'all')); return it ? it.count : null; };
    const label = (name, facet) => f[facet] && form.querySelectorAll(`[name=${name}] option`).forEach(o => { if (!o.dataset.label) return; const c = count(facet, o.value); o.textContent = c === null ? `${o.dataset.label} (0)` : `${o.dataset.label} (${fmtNum(c)})`; });
    label('maj', 'last_update'); label('famille', 'format_family'); label('producteur', 'producer_type'); label('maille', 'granularity');
    const fmtSel = form.querySelector('[name=format]');
    fmtSel.innerHTML = '<option value="">Tous les formats</option>' + (f.format || []).filter(x => x.name !== 'all' && /^[a-z0-9.+ -]{1,20}$/.test(x.name)).slice(0, 30).map(x => `<option value="${esc(x.name)}" ${p.format === x.name ? 'selected' : ''}>${esc(x.name.toUpperCase())} (${fmtNum(x.count)})</option>`).join('') + (p.format && !(f.format || []).some(x => x.name === p.format) ? `<option value="${esc(p.format)}" selected>${esc(p.format.toUpperCase())}</option>` : '');
    const licSel = form.querySelector('[name=licence]');
    licSel.innerHTML = '<option value="">Toutes</option>' + (f.license || []).filter(x => x.name !== 'all').map(x => `<option value="${esc(x.name)}" ${p.licence === x.name ? 'selected' : ''}>${esc(LICENSES[x.name] || x.name)} (${fmtNum(x.count)})</option>`).join('');
  }

  const load = async () => {
    const alpha = ALPHA_SORTS.has(p.sort);
    const params = { q: p.q, page, page_size: 20, sort: alpha ? undefined : p.sort, last_update_range: p.maj, format_family: p.famille, format: p.format, granularity: p.maille, producer_type: p.producteur, geozone: p.zone, organization: p.org, license: p.licence };
    if (p.from || p.to) params.temporal_coverage = `${p.from || 1900}-01-01-${p.to || new Date().getFullYear() + 5}-12-31`;
    const resEl = root.querySelector('#results');
    try {
      if (p.carte) return loadMaps(params, alpha);
      if (alpha) return loadAlpha(params);
      const [r, names] = await Promise.all([catalog.search(params), zoneNameMap()]);
      applyFacets(r.facets);
      root.querySelector('#total').textContent = r.totalExact === false ? `plus de ${fmtNum(r.total)} jeux de données` : `${fmtNum(r.total)} jeu(x) de données`;
      resEl.innerHTML = r.data.length
        ? r.data.map(d => datasetCard(d, names)).join('')
        : `<div class="card empty"><div class="big">🔍</div><p><b>Aucun jeu de données trouvé.</b></p><p class="small">Essayez des mots-clés plus généraux, retirez un filtre ou vérifiez l'orthographe.</p></div>`;
      decorateMapBadges(resEl, r.data);
      const pages = Math.ceil(Math.min(r.total, SEARCH_WINDOW) / 20);
      const pg = root.querySelector('#pager');
      if (pages > 1) {
        const link = n => `#/explorer?${new URLSearchParams({ ...p, page: n })}`;
        pg.innerHTML = `${page > 1 ? `<a class="btn small" href="${link(page - 1)}">‹ Précédente</a>` : ''}<span class="small muted">Page ${page} / ${fmtNum(pages)}</span>${page < pages ? `<a class="btn small" href="${link(page + 1)}">Suivante ›</a>` : ''}${r.capped ? `<span class="xs muted" style="flex-basis:100%;text-align:center">Les ${fmtNum(SEARCH_WINDOW)} premiers résultats sont consultables page par page (limite de l'API de data.gouv.fr) : ajoutez des mots-clés ou des filtres pour atteindre les autres.</span>` : ''}`;
      }
    } catch (e) { resEl.innerHTML = errorBox(e, load); }
  };
  function pager(pages, extraNote = '') {
    const pg = root.querySelector('#pager');
    if (pages <= 1) { pg.innerHTML = extraNote; return; }
    const link = n => `#/explorer?${new URLSearchParams({ ...p, page: n })}`;
    pg.innerHTML = `${page > 1 ? `<a class="btn small" href="${link(page - 1)}">‹ Précédente</a>` : ''}<span class="small muted">Page ${page} / ${fmtNum(pages)}</span>${page < pages ? `<a class="btn small" href="${link(page + 1)}">Suivante ›</a>` : ''}${extraNote}`;
  }
  // Tri alphabétique exact (ordre du dictionnaire français), calculé ici sur l'ensemble des résultats
  async function loadAlpha(params) {
    const { page: _p, page_size: _s, sort: _o, ...base } = params;
    const resEl = root.querySelector('#results'); const tot = root.querySelector('#total');
    const [head, names] = await Promise.all([catalog.search({ ...base, page: 1, page_size: 1 }), zoneNameMap()]);
    applyFacets(head.facets);
    tot.textContent = head.totalExact === false ? `plus de ${fmtNum(head.total)} jeux de données` : `${fmtNum(head.total)} jeu(x) de données`;
    if (!head.total) { resEl.innerHTML = `<div class="card empty"><div class="big">🔍</div><p><b>Aucun jeu de données trouvé.</b></p><p class="small">Essayez des mots-clés plus généraux, retirez un filtre ou vérifiez l'orthographe.</p></div>`; root.querySelector('#pager').innerHTML = ''; return; }
    if (head.total > ALPHA_MAX || head.totalExact === false) {
      resEl.innerHTML = `<div class="notice info"><span class="ico">🔤</span><div><b>Trop de résultats pour un classement alphabétique exact (${head.totalExact === false ? 'plus de ' : ''}${fmtNum(head.total)}).</b>
        data.gouv.fr ne sait pas classer ses jeux par titre : DataVision les charge tous et les classe lui-même selon l'ordre du dictionnaire, ce qui est possible jusqu'à ${fmtNum(ALPHA_MAX)} résultats.
        Ajoutez un mot-clé ou un filtre (producteur, zone, format…) pour réduire la liste, ou choisissez un autre tri.</div></div>`;
      root.querySelector('#pager').innerHTML = ''; return;
    }
    resEl.innerHTML = `<div class="card pad small muted"><span class="spinner" style="width:12px;height:12px"></span> Chargement des ${fmtNum(head.total)} résultats pour les classer par ordre alphabétique… <span id="alphaprog"></span></div>`;
    const list = await alphaSorted(base, p.sort === '-titre', (n, t) => { const el = root.querySelector('#alphaprog'); if (el) el.textContent = `${fmtNum(n)} / ${fmtNum(t)}`; });
    const pages = Math.ceil(list.length / 20);
    const cur = list.slice((page - 1) * 20, page * 20);
    resEl.innerHTML = cur.length ? cur.map(d => datasetCard(d, names)).join('') : '<div class="card empty"><p>Cette page n\'existe pas.</p></div>';
    decorateMapBadges(resEl, cur);
    pager(pages);
  }
  // Filtre « Avec carte » : candidats probables, puis vérification de chacun ; seuls les jeux confirmés s'affichent.
  async function loadMaps(params, alpha) {
    const { page: _p, page_size: _s, ...base } = params;
    const resEl = root.querySelector('#results'); const tot = root.querySelector('#total'); const pg = root.querySelector('#pager');
    const scanner = mapScanner(base);
    const names = await zoneNameMap().catch(() => ({}));
    resEl.innerHTML = '';
    const step = async () => {
      pg.innerHTML = '<span class="small muted"><span class="spinner" style="width:12px;height:12px"></span> Vérification des jeux…</span>';
      try {
        const r = await scanner.next(20, st => { tot.textContent = `${fmtNum(st.found)} carte(s) confirmée(s) sur ${fmtNum(st.examined)} jeu(x) examiné(s)…`; });
        resEl.insertAdjacentHTML('beforeend', r.items.map(d => datasetCard(d, names)).join(''));
        decorateMapBadges(resEl, r.items);
        tot.textContent = `${fmtNum(r.found)} jeu(x) avec une carte vérifiée sur ${fmtNum(r.examined)} examiné(s)${r.candidatesTotal ? ` (environ ${fmtNum(r.candidatesTotal)} candidats)` : ''}`;
        if (!resEl.children.length) resEl.innerHTML = '<div class="card empty"><div class="big">🗺</div><p><b>Aucune carte confirmée</b> parmi les jeux examinés.</p><p class="small">Élargissez la recherche ou retirez des filtres.</p></div>';
        pg.innerHTML = (r.exhausted ? (r.limited ? '<span class="xs muted">Limite d\'examen atteinte : affinez la recherche pour trouver d\'autres jeux.</span>' : '') : '<button class="btn small" id="moremaps">Afficher plus de jeux avec carte</button>')
          + (alpha ? '<span class="xs muted" style="flex-basis:100%;text-align:center">Avec « Avec cartes », les jeux apparaissent au fur et à mesure de leur vérification : le tri alphabétique ne s\'applique pas.</span>' : '');
        pg.querySelector('#moremaps')?.addEventListener('click', step);
      } catch (e) { pg.innerHTML = ''; resEl.insertAdjacentHTML('beforeend', errorBox(e, step)); }
    };
    step();
  }
  load();

  // Nom de lieu reconnu (commune, département, région…) : on explique et on propose des pistes
  if (p.q && !p.zone) {
    catalog.suggestZones(p.q).then(zones => {
      const nq = p.q.trim().toLowerCase();
      const z = zones.find(x => String(x.name).toLowerCase() === nq) || null;
      if (!z) return;
      const lv = LEVEL_FR[z.level] || 'territoire';
      const dep = z.level === 'fr:commune' ? String(z.code).replace(/^(97\d|2[AB]|\d\d).*$/, '$1') : null;
      const depOpt = dep ? zoneOpts.find(o => o[0] === `fr:departement:${dep}`) : null;
      root.querySelector('#placehint').innerHTML = `<div class="notice info" style="margin-bottom:10px"><span class="ico">📍</span><div>
        <b>« ${esc(z.name)} » est un nom de ${lv}${z.code ? ` (code ${esc(z.code)})` : ''}.</b> La recherche ne trouve que les jeux qui citent ce nom dans leur titre ou leur description : souvent peu nombreux pour une ${lv === 'commune' ? 'commune' : 'zone'}. Les données qui la concernent sont aussi dans des jeux plus larges :
        <div class="row" style="margin-top:6px">
          <a class="btn small" href="#/explorer?${new URLSearchParams({ zone: z.id, zlabel: z.name })}">Jeux déclarant ${esc(z.name)} comme zone</a>
          ${depOpt ? `<a class="btn small" href="#/explorer?${new URLSearchParams({ zone: depOpt[0], zlabel: depOpt[1] })}">Jeux du département ${esc(depOpt[1])}</a>` : ''}
          ${z.level === 'fr:commune' ? `<a class="btn small" href="#/explorer?${new URLSearchParams({ maille: 'fr:commune', sort: '-views' })}">Jeux nationaux détaillés par commune</a>` : ''}
        </div>
        ${z.level === 'fr:commune' ? '<p class="xs muted" style="margin:6px 0 0">Dans un jeu détaillé par commune, ouvrez le Tableau et filtrez la colonne du nom ou du code de commune (ex. « =' + esc(z.code) + ' »), ou cliquez sur le département sur la carte.</p>' : ''}
      </div></div>`;
    }).catch(() => {});
  }
}
