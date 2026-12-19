// « Mon espace » : jeux suivis (avec alerte de mise à jour), historique et tableau de bord personnel partageable.
import { esc, fmtDate, relDate, truncate, toast, download, slugify } from '../util.js';
import { favorites, toggleFavorite, checkFavoriteUpdates, markSeen, history as getHistory, clearHistory, board, unpin, moveTile, setBoard } from '../space.js';
import { renderTile, encodeSpec, decodeSpec, specTitle, sourceLine } from '../ui/widgets.js';
import { chartPngBlob } from '../ui/charts.js';
import { embedDialog } from './embedcode.js';

const TABS = [['suivis', 'Jeux suivis'], ['historique', 'Récemment consultés'], ['tableau', 'Tableau de bord']];

export default async function mySpace(root, ctx) {
  const shared = ctx.params.get('b') ? decodeSpec(ctx.params.get('b')) : null;
  let tab = shared ? 'tableau' : (ctx.params.get('tab') || 'suivis');
  const cleanups = [];
  root.innerHTML = `<h1>Mon espace</h1><p class="muted" style="max-width:820px">Tout ce qui est ici reste dans ce navigateur : aucun compte, rien n'est envoyé. Les données des vignettes sont relues sur data.gouv.fr à chaque visite, elles sont donc toujours à jour.</p>
    <div class="tabs" role="tablist">${TABS.map(([id, l]) => `<button role="tab" data-tab="${id}" aria-selected="${id === tab}">${l}</button>`).join('')}</div><div id="pane"></div>`;
  const pane = root.querySelector('#pane');
  root.querySelector('.tabs').onclick = e => { const b = e.target.closest('[data-tab]'); if (!b) return; tab = b.dataset.tab; root.querySelectorAll('[role=tab]').forEach(x => x.setAttribute('aria-selected', x.dataset.tab === tab)); history.replaceState?.(null, '', `#/mon-espace?tab=${tab}`); show(); };

  function show() {
    cleanups.splice(0).forEach(f => f());
    if (tab === 'suivis') return showFavs();
    if (tab === 'historique') return showHistory();
    return showBoard(shared && tab === 'tableau' ? shared : null);
  }

  async function showFavs() {
    const draw = () => {
      const list = favorites();
      if (!list.length) { pane.innerHTML = '<div class="card empty"><div class="big">☆</div><p>Vous ne suivez aucun jeu de données.</p><p class="small">Sur la fiche d\'un jeu, cliquez sur « ☆ Suivre » : vous serez prévenu ici et sur l\'accueil quand il sera mis à jour.</p></div>'; return; }
      pane.innerHTML = `<div class="row" style="margin-bottom:10px"><span class="small muted">${list.length} jeu(x) suivi(s)</span><span class="spacer"></span><button class="btn small" id="recheck">Vérifier les mises à jour</button></div>
        <div class="grid" style="gap:8px">${list.map(f => `<div class="card pad row favrow ${f.updated ? 'upd' : ''}" style="flex-wrap:nowrap">
          <div style="flex:1;min-width:0"><a href="#/jeu/${encodeURIComponent(f.id)}"><b>${esc(f.title)}</b></a><div class="xs muted">${esc(f.org)} · suivi depuis le ${esc(fmtDate(f.added))}${f.currentUpdate ? ` · dernière mise à jour ${esc(relDate(f.currentUpdate))}` : ''}</div>
          ${f.updated ? '<div class="small" style="color:var(--good);font-weight:600">● Mis à jour depuis votre dernière consultation</div>' : ''}${f.error ? `<div class="xs" style="color:var(--bad)">${esc(f.error)}</div>` : ''}</div>
          ${f.updated ? `<button class="btn small" data-seen="${esc(f.id)}">Marquer comme vu</button>` : ''}<button class="btn small" data-unfav="${esc(f.id)}" title="Ne plus suivre">✕</button></div>`).join('')}</div>`;
      pane.querySelector('#recheck').onclick = async e => { e.target.disabled = true; e.target.textContent = 'Vérification…'; await checkFavoriteUpdates({ force: true }); draw(); };
      pane.querySelectorAll('[data-unfav]').forEach(b => { b.onclick = () => { toggleFavorite({ id: b.dataset.unfav }); draw(); }; });
      pane.querySelectorAll('[data-seen]').forEach(b => { b.onclick = () => { const f = favorites().find(x => x.id === b.dataset.seen); markSeen(f.id, f.currentUpdate); draw(); }; });
    };
    draw();
    await checkFavoriteUpdates(); if (tab === 'suivis') draw();
  }

  function showHistory() {
    const list = getHistory();
    pane.innerHTML = list.length ? `<div class="row" style="margin-bottom:10px"><span class="small muted">${list.length} jeu(x) consulté(s) récemment</span><span class="spacer"></span><button class="btn small ghost" id="clearh">Effacer l'historique</button></div>
      <ul class="histlist">${list.map(x => `<li><a href="#/jeu/${encodeURIComponent(x.id)}">${esc(x.title)}</a> <span class="xs muted">— ${esc(x.org)} · ${esc(relDate(x.at))}</span></li>`).join('')}</ul>`
      : '<div class="card empty"><div class="big">🕘</div><p>Aucun jeu consulté pour l\'instant.</p></div>';
    pane.querySelector('#clearh')?.addEventListener('click', () => { clearHistory(); showHistory(); });
  }

  async function showBoard(sharedList) {
    const list = sharedList || board();
    const ro = !!sharedList;
    if (!list.length) { pane.innerHTML = '<div class="card empty"><div class="big">📌</div><p>Votre tableau de bord est vide.</p><p class="small">Sur la fiche d\'un jeu, cliquez sur « 📌 » au-dessus d\'un graphique ou sur « 📌 Épingler » à côté de la carte : la vignette apparaîtra ici.</p></div>'; return; }
    pane.innerHTML = `${ro ? `<div class="notice info" style="margin-bottom:12px"><span class="ico">ⓘ</span><div><b>Tableau de bord partagé</b> (${list.length} vignette(s)). <button class="btn small primary" id="adopt">Copier dans mon tableau de bord</button></div></div>` : ''}
      <div class="row" style="margin-bottom:12px"><span class="small muted">${list.length} vignette(s)</span><span class="spacer"></span>${ro ? '' : '<button class="btn small primary" id="shareb">🔗 Partager ce tableau de bord</button>'}</div>
      <div class="board" id="board"></div>`;
    pane.querySelector('#adopt')?.addEventListener('click', () => { setBoard([...board(), ...list.map(t => ({ ...t, pinId: Math.random().toString(36).slice(2) }))].slice(0, 24)); toast('Vignettes copiées dans votre tableau de bord.'); location.hash = '#/mon-espace?tab=tableau'; });
    pane.querySelector('#shareb')?.addEventListener('click', () => {
      const url = `${location.origin}${location.pathname}#/mon-espace?b=${encodeSpec(list.map(({ pinId, pinnedAt, ...t }) => t))}`;
      navigator.clipboard?.writeText(url).then(() => toast('Lien du tableau de bord copié.'), () => prompt('Lien du tableau de bord :', url));
    });
    const grid = pane.querySelector('#board');
    for (const spec of list) {
      const card = document.createElement('div'); card.className = 'card pad tile';
      card.innerHTML = `<div class="tiletools">${ro ? '' : `<button class="btn small ghost" data-mv="-1" title="Monter">↑</button><button class="btn small ghost" data-mv="1" title="Descendre">↓</button>`}<button class="btn small ghost" data-png title="Exporter en PNG">PNG</button><button class="btn small ghost" data-emb title="Intégrer dans un autre site">&lt;/&gt;</button>${ro ? '' : '<button class="btn small ghost" data-rm title="Retirer">✕</button>'}</div><div class="tilein"></div>`;
      grid.append(card);
      const t = renderTile(card.querySelector('.tilein'), spec, { height: 300 });
      t.then(o => cleanups.push(o.cleanup));
      card.querySelector('[data-rm]')?.addEventListener('click', () => { unpin(spec.pinId); showBoard(); });
      card.querySelectorAll('[data-mv]').forEach(b => { b.onclick = () => { moveTile(spec.pinId, +b.dataset.mv); showBoard(); }; });
      card.querySelector('[data-emb]').onclick = () => embedDialog(spec);
      card.querySelector('[data-png]').onclick = async () => {
        const o = await t;
        if (o.chart) download(slugify(specTitle(spec)) + '.png', await chartPngBlob(o.chart, { title: specTitle(spec), source: sourceLine(spec) }));
        else if (o.mu) download(slugify(specTitle(spec)) + '.png', await o.mu.exportPng({ title: specTitle(spec), source: sourceLine(spec) }));
      };
    }
  }

  show();
  void truncate;
  return { cleanup: () => cleanups.forEach(f => f()) };
}
