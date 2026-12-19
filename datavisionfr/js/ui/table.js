// Tableau interactif : pagination, tri, filtres par colonne, colonnes visibles, redimensionnement.
// La source de données est abstraite : fetchPage({ page, size, sort, filters, search }) → { rows, total }.
import { esc, fmtNum, debounce, h } from '../util.js';

const TYPE_LABEL = { integer: 'entier', decimal: 'décimal', date: 'date', datetime: 'date-heure', boolean: 'oui/non', string: 'texte', empty: 'vide', geometry: 'géométrie' };

// Filtre saisi dans l'en-tête : « >10 », « <5 », « =Nord », « vide », « non vide », sinon « contient ».
export function parseColumnFilter(col, text) {
  const s = text.trim(); if (!s) return null;
  if (/^(vide|null|∅)$/i.test(s)) return { col, op: 'isnull' };
  if (/^(non vide|!vide)$/i.test(s)) return { col, op: 'notnull' };
  let m;
  // « > » strict, « >= » inclusif (idem pour « < »)
  if ((m = s.match(/^>(=?)\s*(.+)$/))) return { col, op: 'gt', value: m[2], strict: !m[1] };
  if ((m = s.match(/^<(=?)\s*(.+)$/))) return { col, op: 'lt', value: m[2], strict: !m[1] };
  if ((m = s.match(/^=\s*(.+)$/))) return { col, op: 'eq', value: m[1] };
  if ((m = s.match(/^!=\s*(.+)$/))) return { col, op: 'neq', value: m[1] };
  return { col, op: 'contains', value: s };
}

export function createTable(el, { columns, fetchPage, externalFilters = () => [], allowSearch = true, note = '', initial = null, onState = () => {} }) {
  const state = { page: 1, size: 50, sort: null, colFilters: {}, search: '', hidden: new Set(columns.filter(c => c.name === '__geometrie').map(c => c.name)) };
  // état de départ (lien partagé, ou retour sur l'onglet) : seules les colonnes existantes sont reprises
  if (initial) {
    const names = new Set(columns.map(c => c.name));
    if (initial.page > 0) state.page = initial.page;
    if ([25, 50, 100, 200].includes(initial.size)) state.size = initial.size;
    if (initial.sort && names.has(initial.sort.col)) state.sort = { col: initial.sort.col, dir: initial.sort.dir === 'desc' ? 'desc' : 'asc' };
    for (const [c, t] of Object.entries(initial.colFilters || {})) if (names.has(c) && t) state.colFilters[c] = String(t);
    if (allowSearch && initial.search) state.search = String(initial.search);
    if (Array.isArray(initial.hidden)) state.hidden = new Set(initial.hidden.filter(n => names.has(n)));
  }
  const snapshot = () => ({ page: state.page, size: state.size, sort: state.sort, colFilters: Object.fromEntries(Object.entries(state.colFilters).filter(([, t]) => t)), search: state.search, hidden: [...state.hidden] });
  el.innerHTML = '';
  const bar = h(`<div class="row" style="margin-bottom:8px">
    ${allowSearch ? '<input type="search" class="tsearch" placeholder="Rechercher dans toutes les colonnes…" style="min-width:240px" aria-label="Rechercher dans le tableau">' : ''}
    <details class="colsel"><summary class="btn small">Colonnes visibles</summary><div class="card pad" style="position:absolute;z-index:20;max-height:320px;overflow:auto;margin-top:4px"></div></details>
    <span class="spacer"></span><span class="tinfo small muted" aria-live="polite"></span>
  </div>`);
  const help = h(`<p class="xs muted" style="margin:0 0 6px">Filtres de colonne : texte (contient), <span class="mono">&gt;10</span>, <span class="mono">&gt;=10</span>, <span class="mono">&lt;5</span>, <span class="mono">=valeur</span>, <span class="mono">vide</span>, <span class="mono">non vide</span>. Cliquez sur un en-tête pour trier. ${esc(note)}</p>`);
  const wrap = h('<div class="tablewrap"></div>');
  const pager = h('<div class="pager"></div>');
  el.append(bar, help, wrap, pager);
  const colsBox = bar.querySelector('.colsel .card');
  colsBox.innerHTML = columns.map(c => `<label class="row small" style="gap:6px"><input type="checkbox" value="${esc(c.name)}" ${state.hidden.has(c.name) ? '' : 'checked'}> ${esc(c.name)}</label>`).join('');
  colsBox.addEventListener('change', e => { if (e.target.checked) state.hidden.delete(e.target.value); else state.hidden.add(e.target.value); render(lastData); onState(snapshot()); });
  const search = bar.querySelector('.tsearch');
  if (search) search.value = state.search;
  if (search) search.addEventListener('input', debounce(() => { state.search = search.value; state.page = 1; load(); }, 350));

  let lastData = null; let token = 0;
  async function load() {
    const my = ++token;
    bar.querySelector('.tinfo').innerHTML = '<span class="spinner"></span>';
    const filters = [...externalFilters(), ...Object.entries(state.colFilters).map(([c, t]) => parseColumnFilter(c, t)).filter(Boolean)];
    try {
      const data = await fetchPage({ page: state.page, size: state.size, sort: state.sort, filters, search: state.search });
      if (my !== token) return;
      lastData = data; render(data); onState(snapshot());
    } catch (e) {
      if (my !== token) return;
      wrap.innerHTML = `<div class="notice bad" style="margin:10px"><span class="ico">⚠</span><div>Impossible de charger cette page du tableau : ${esc(e.message)}</div></div>`;
      bar.querySelector('.tinfo').textContent = '';
    }
  }

  function render(data) {
    if (!data) return;
    const vis = columns.map((c, i) => ({ ...c, i })).filter(c => !state.hidden.has(c.name));
    const from = data.total ? (state.page - 1) * state.size + 1 : 0;
    bar.querySelector('.tinfo').textContent = data.total ? `Lignes ${from.toLocaleString('fr-FR')}–${Math.min(data.total, state.page * state.size).toLocaleString('fr-FR')} sur ${data.total.toLocaleString('fr-FR')}` : 'Aucune ligne';
    const sortMark = c => (state.sort?.col === c ? (state.sort.dir === 'asc' ? ' ▲' : ' ▼') : '');
    const numeric = c => c.physical === 'integer' || c.physical === 'decimal';
    wrap.innerHTML = `<table class="data"><thead><tr><th scope="col" class="rowno">#</th>${vis.map(c => `<th scope="col" class="resizable" aria-sort="${state.sort?.col === c.name ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}">
        <div class="h" data-sort="${esc(c.name)}" tabindex="0" role="button" title="${esc(c.name)} — trier">${esc(c.name)}${sortMark(c.name)}</div>
        <div class="t">${esc(TYPE_LABEL[c.physical] || c.physical || '')}${c.semanticLabel ? ' · ' + esc(c.semanticLabel) : ''}</div>
        <input type="text" data-f="${esc(c.name)}" value="${esc(state.colFilters[c.name] || '')}" placeholder="filtrer" aria-label="Filtrer ${esc(c.name)}"></th>`).join('')}</tr></thead>
      <tbody>${data.rows.length ? data.rows.map((r, k) => `<tr><td class="rowno">${(from + k).toLocaleString('fr-FR')}</td>${vis.map(c => {
        const v = r[c.i];
        if (v === null || v === undefined || v === '') return '<td class="null">vide</td>';
        if (numeric(c) && typeof v === 'number') return `<td class="n">${fmtNum(v)}</td>`;
        if (numeric(c)) return `<td class="n">${esc(v)}</td>`;
        const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return /^https?:\/\//.test(s) ? `<td><a href="${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(s)}</a></td>` : `<td title="${esc(s.length > 60 ? s : '')}">${esc(s)}</td>`;
      }).join('')}</tr>`).join('') : `<tr><td colspan="${vis.length + 1}"><div class="empty">Aucune ligne ne correspond aux filtres.</div></td></tr>`}</tbody></table>`;
    wrap.querySelectorAll('[data-sort]').forEach(d => {
      const act = () => { const c = d.dataset.sort; state.sort = state.sort?.col === c ? (state.sort.dir === 'asc' ? { col: c, dir: 'desc' } : null) : { col: c, dir: 'asc' }; state.page = 1; load(); };
      d.onclick = act; d.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } };
    });
    wrap.querySelectorAll('[data-f]').forEach(inp => inp.addEventListener('input', debounce(() => {
      state.colFilters[inp.dataset.f] = inp.value; state.page = 1;
      const pos = inp.selectionStart; const name = inp.dataset.f;
      load().then(() => { const n = wrap.querySelector(`[data-f="${CSS.escape(name)}"]`); if (n) { n.focus(); n.setSelectionRange(pos, pos); } });
    }, 450)));
    const pages = Math.max(1, Math.ceil(data.total / state.size));
    pager.innerHTML = `<button class="btn small" data-p="1" ${state.page <= 1 ? 'disabled' : ''} aria-label="Première page">«</button>
      <button class="btn small" data-p="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''}>‹ Préc.</button>
      <span class="small">Page <input type="number" min="1" max="${pages}" value="${state.page}" style="width:70px" aria-label="Numéro de page"> / ${pages.toLocaleString('fr-FR')}</span>
      <button class="btn small" data-p="${state.page + 1}" ${state.page >= pages ? 'disabled' : ''}>Suiv. ›</button>
      <select aria-label="Lignes par page">${[25, 50, 100, 200].map(n => `<option ${n === state.size ? 'selected' : ''}>${n}</option>`).join('')}</select>`;
    pager.querySelectorAll('[data-p]').forEach(b => { b.onclick = () => { state.page = +b.dataset.p; load(); }; });
    pager.querySelector('input').onchange = e => { state.page = Math.min(pages, Math.max(1, +e.target.value || 1)); load(); };
    pager.querySelector('select').onchange = e => { state.size = +e.target.value; state.page = 1; load(); };
  }

  load();
  return { reload: () => { state.page = 1; load(); }, state, snapshot, currentFilters: () => [...externalFilters(), ...Object.entries(state.colFilters).map(([c, t]) => parseColumnFilter(c, t)).filter(Boolean)], visibleColumns: () => columns.filter(c => !state.hidden.has(c.name)).map(c => c.name) };
}
