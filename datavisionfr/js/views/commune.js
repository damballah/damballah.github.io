// « Ma commune » : chiffres clés, carte, et tous les jeux de données qui la concernent
// (la commune elle-même, son département, sa région, et les jeux nationaux détaillés par commune).
import { esc, fmtNum, store, debounce, go } from '../util.js';
import { catalog } from '../api.js';
import { call } from '../engine/client.js';
import { createMap } from '../ui/map.js';
import { miniCard, zoneNameMap, skeletonList } from './common.js';
import { decorateMapBadges } from '../mapcheck.js';

export default async function communeView(root, ctx) {
  const code = ctx.id;
  if (!code) return searchPage(root);
  root.innerHTML = '<div class="loading"><span class="spinner"></span> Chargement de la commune…</div>';
  let info;
  try { info = await call('geoInfo', { code }); } catch (e) { info = null; }
  if (!info) { root.innerHTML = `<div class="notice bad"><span class="ico">⚠</span><div>Commune « ${esc(code)} » introuvable dans le référentiel INSEE embarqué. <a href="#/commune">Chercher une autre commune</a></div></div>`; return; }
  const recent = (store('communes') || []).filter(c => c.code !== info.code);
  store('communes', [{ code: info.code, nom: info.nom, depNom: info.depNom }, ...recent].slice(0, 8));
  document.title = `${info.nom} — DataVision France`;
  const share = (v, tot) => (tot ? (v / tot * 100).toLocaleString('fr-FR', { maximumFractionDigits: v / tot < 0.01 ? 2 : 1 }) : '—');
  root.innerHTML = `<div class="crumbs"><a href="#/commune">Ma commune</a> › <span>${esc(info.nom)}</span></div>
    <div class="dshead"><div><h1>${esc(info.nom)}</h1>
      <div class="meta small"><span>Code INSEE <b class="mono">${esc(info.code)}</b></span>${info.postal.length ? `<span>Code(s) postal(aux) ${esc(info.postal.join(', '))}</span>` : ''}<span>${esc(info.depNom)} (${esc(info.dep)})</span><span>${esc(info.regNom || '')}</span></div></div>
      <div class="row"><a class="btn" href="#/explorer?zone=${encodeURIComponent('fr:commune:' + info.code)}&zlabel=${encodeURIComponent(info.nom)}">Tous ses jeux dans l'explorateur</a></div></div>
    <div class="grid g4" style="margin:16px 0">
      <div class="card kpi"><div class="v num">${fmtNum(info.population)}</div><div class="l">habitants (population municipale)</div></div>
      <div class="card kpi"><div class="v num">${share(info.population, info.depPop)} %</div><div class="l">de la population de ${esc(info.depNom)} (${fmtNum(info.depPop)} hab.)</div></div>
      <div class="card kpi"><div class="v num">${share(info.population, info.regPop)} %</div><div class="l">de la population de la région (${fmtNum(info.regPop)} hab.)</div></div>
      <div class="card kpi"><div class="v num">${share(info.population, info.frPop)} %</div><div class="l">de la population française (${fmtNum(info.frPop)} hab.)</div></div>
    </div>
    <p class="xs muted">Populations : Code officiel géographique de l'INSEE, via ${esc(info.refSource || 'le référentiel embarqué')}. Les jeux nationaux ouverts depuis cette page se placent sur ${esc(info.nom)} et la comparent à son département et à la France.</p>
    <div class="maplayout" style="margin:14px 0 22px"><div class="mapwrap" id="cmap" style="height:360px"></div>
      <aside class="card pad sidepanel" style="max-height:360px"><h3>Sur cette page</h3><ul class="small"><li><a href="#sec-com">Jeux qui concernent ${esc(info.nom)}</a></li><li><a href="#sec-nat">Jeux nationaux détaillés par commune</a></li><li><a href="#sec-dep">Jeux de ${esc(info.depNom)}</a></li><li><a href="#sec-reg">Jeux de la région ${esc(info.regNom || '')}</a></li></ul>
      <p class="xs muted">Astuce : un jeu national ouvert depuis la section dédiée est automatiquement filtré sur ${esc(info.nom)}.</p></aside></div>
    ${section('sec-com', `Jeux qui concernent ${info.nom}`, 'Couverture déclarée par le producteur : la commune elle-même.')}
    ${section('sec-nat', 'Jeux nationaux détaillés par commune', `Ouverts ici, ils sont filtrés sur ${info.nom} et comparés au département et à la France.`)}
    ${section('sec-dep', `Jeux de ${info.depNom}`, 'Couverture déclarée : le département.')}
    ${section('sec-reg', `Jeux de la région ${info.regNom || ''}`, 'Couverture déclarée : la région.')}`;
  root.querySelectorAll('.sidepanel a[href^="#sec-"]').forEach(a => { a.onclick = e => { e.preventDefault(); root.querySelector(a.getAttribute('href')).scrollIntoView({ behavior: 'smooth' }); }; });

  // carte : la commune au milieu de son département
  const mu = createMap(root.querySelector('#cmap'), { domJump: false });
  if (mu) {
    Promise.resolve().then(() => mu.points({ geojson: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [info.lon, info.lat] }, properties: { r: 0, l: info.nom } }] }, title: info.nom }))
      .then(() => setTimeout(() => mu.map.flyTo({ center: [info.lon, info.lat], zoom: 9.5, duration: 900 }), 400)).catch(() => {});
  }
  const names = await zoneNameMap().catch(() => ({}));
  void names;
  fill('sec-com', { geozone: `fr:commune:${info.code}` });
  fill('sec-nat', { granularity: 'fr:commune', format_family: 'tabular', sort: '-views' }, ds => `#/jeu/${encodeURIComponent(ds.id)}?commune=${encodeURIComponent(info.code)}&tab=apercu`);
  fill('sec-dep', { geozone: `fr:departement:${info.dep}` });
  fill('sec-reg', { geozone: `fr:region:${info.reg}` });

  function section(id, title, sub) {
    return `<section id="${id}" style="margin:22px 0"><div class="section"><h2>${esc(title)}</h2><span class="xs muted" data-count></span></div><p class="small muted" style="margin:-4px 0 10px">${esc(sub)}</p><div class="grid g3" data-list>${skeletonList(3)}</div><div class="row" data-more style="margin-top:10px"></div></section>`;
  }
  async function fill(id, params, href) {
    const sec = root.querySelector('#' + id); const list = sec.querySelector('[data-list]');
    let page = 1;
    const load = async () => {
      try {
        const r = await catalog.search({ ...params, page, page_size: 9 });
        if (page === 1) list.innerHTML = '';
        sec.querySelector('[data-count]').textContent = r.totalExact === false ? `plus de ${fmtNum(r.total)} jeux` : `${fmtNum(r.total)} jeu(x)`;
        if (!r.total) { list.innerHTML = '<p class="small muted">Aucun jeu déclaré pour ce territoire.</p>'; return; }
        for (const ds of r.data) {
          const el = document.createElement('div'); el.innerHTML = miniCard(ds); const card = el.firstElementChild; list.append(card);
          if (href) card.href = href(ds);
        }
        decorateMapBadges(list, r.data);
        const more = sec.querySelector('[data-more]');
        more.innerHTML = page * 9 < r.total ? '<button class="btn small">Afficher plus</button>' : '';
        more.querySelector('button')?.addEventListener('click', () => { page++; load(); });
      } catch (e) { list.innerHTML = `<p class="small" style="color:var(--bad)">${esc(e.message)}</p>`; }
    };
    load();
  }
  return { cleanup: () => mu?.destroy() };
}

function searchPage(root) {
  root.innerHTML = `<h1>Ma commune</h1><p class="muted" style="max-width:760px">Tapez le nom de votre commune ou son code postal : vous obtenez ses chiffres clés et tous les jeux de données qui la concernent, y compris les jeux nationaux, filtrés sur elle et comparés à son département et à la France.</p>
    <div class="bigsearch" style="max-width:640px"><input type="search" id="cq" placeholder="Ex. Marseille, 13001, Lyon…" aria-label="Nom ou code postal de la commune" autocomplete="off"></div>
    <div id="cres" class="grid" style="gap:6px;max-width:640px"></div>
    <div id="crecent"></div>`;
  const drawRecent = () => {
    const list = store('communes') || [];
    const box = root.querySelector('#crecent');
    box.innerHTML = list.length ? `<div class="row" style="margin-top:24px;align-items:baseline"><h2 style="margin:0">Consultées récemment</h2><button class="btn small" id="cclear">Effacer l'historique</button></div>
      <div class="chips" style="margin-top:8px">${list.map(c => `<span class="chip"><a href="#/commune/${encodeURIComponent(c.code)}">${esc(c.nom)} <span class="muted">(${esc(c.depNom)})</span></a><button data-del="${esc(c.code)}" aria-label="Retirer ${esc(c.nom)} de l'historique" title="Retirer de l'historique">✕</button></span>`).join('')}</div>` : '';
    box.querySelector('#cclear')?.addEventListener('click', () => { store('communes', null); drawRecent(); });
    box.querySelectorAll('[data-del]').forEach(b => { b.onclick = () => { store('communes', (store('communes') || []).filter(c => c.code !== b.dataset.del)); drawRecent(); }; });
  };
  drawRecent();
  const inp = root.querySelector('#cq'); const res = root.querySelector('#cres');
  let sel = -1, items = [];
  const show = () => { res.innerHTML = items.map((c, i) => `<a class="card pad row cres ${i === sel ? 'sel' : ''}" href="#/commune/${encodeURIComponent(c.code)}" style="padding:10px 14px"><b>${esc(c.nom)}</b><span class="small muted">${esc(c.depNom)} (${esc(c.dep)}) · ${fmtNum(c.population)} hab. · INSEE ${esc(c.code)}</span></a>`).join('') || (inp.value.trim().length > 1 ? '<p class="small muted">Aucune commune trouvée.</p>' : ''); };
  inp.addEventListener('input', debounce(async () => { items = await call('geoInfo', { search: inp.value }).catch(() => []); sel = items.length ? 0 : -1; show(); }, 200));
  inp.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); show(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); show(); e.preventDefault(); }
    else if (e.key === 'Enter' && items[sel]) go('/commune/' + items[sel].code);
  });
  inp.focus();
}
