// Point d'entrée : navigation, thème, recherche globale.
import { updateFavicon } from './brand.js';
import { $, hashParams, go, store, esc, loadVizLibs } from './util.js';

const routes = {
  '/': () => import('./views/home.js'),
  '/explorer': () => import('./views/explorer.js'),
  '/jeu': () => import('./views/dataset.js'),
  '/carte': () => import('./views/carte.js'),
  '/comparer': () => import('./views/compare.js'),
  '/commune': () => import('./views/commune.js'),
  '/mon-espace': () => import('./views/myspace.js'),
  '/integrer': () => import('./views/embed.js'),
  '/a-propos': () => import('./views/about.js'),
};

let current = null; // { cleanup }
let renderToken = 0;

async function render() {
  const { path, params } = hashParams();
  const my = ++renderToken;
  const key = Object.keys(routes).find(r => r === path) || (path.startsWith('/jeu/') ? '/jeu' : path.startsWith('/commune/') ? '/commune' : null);
  document.body.classList.toggle('embed', key === '/integrer');
  const main = $('#main');
  document.querySelectorAll('nav.main a').forEach(a => a.classList.toggle('on', a.dataset.route === key || (key === '/jeu' && a.dataset.route === '/explorer')));
  $('#nav').classList.remove('open');
  try { current?.cleanup?.(); } catch { /* */ }
  current = null;
  if (!key) { main.innerHTML = '<div class="empty"><div class="big">🧭</div><h1>Page introuvable</h1><p><a href="#/">Retour à l\'accueil</a></p></div>'; return; }
  const needsLibs = ['/jeu', '/carte', '/comparer', '/commune', '/mon-espace', '/integrer'].includes(key);
  if (needsLibs && !window.echarts) main.innerHTML = '<div class="loading"><span class="spinner"></span> Chargement des outils de visualisation…</div>';
  const [mod] = await Promise.all([routes[key](), needsLibs ? loadVizLibs().catch(() => null) : null]);
  if (my !== renderToken) return;
  main.innerHTML = '';
  const ctx = { path, params, id: path.startsWith('/jeu/') ? decodeURIComponent(path.slice(5)) : path.startsWith('/commune/') ? decodeURIComponent(path.slice(9)) : null };
  try {
    current = (await mod.default(main, ctx)) || null;
  } catch (e) {
    console.error(e);
    main.innerHTML = `<div class="notice bad"><span class="ico">⚠</span><div><b>Une erreur inattendue est survenue.</b><br>${esc(e.message || e)}<br><a href="#/">Retour à l'accueil</a></div></div>`;
  }
  if (!ctx.keepScroll) window.scrollTo({ top: 0 });
}

function setTheme(t) {
  document.documentElement.dataset.theme = t; store('mode', t); updateFavicon();
  // les graphiques et cartes lisent les couleurs au rendu : on redessine la page
  render();
}

// habillage : aperçu des propositions de thème
updateFavicon();
const skinSel = $('#skinsel');
skinSel.value = document.documentElement.dataset.skin || '';
skinSel.onchange = () => { const v = skinSel.value; if (v) document.documentElement.dataset.skin = v; else delete document.documentElement.dataset.skin; store('skin', v); updateFavicon(); render(); };

$('#themebtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
$('#menubtn').onclick = () => { const n = $('#nav'); n.classList.toggle('open'); $('#menubtn').setAttribute('aria-expanded', n.classList.contains('open')); };
$('#topsearch').onsubmit = e => { e.preventDefault(); go('/explorer', { q: $('#topq').value.trim() }); $('#topq').blur(); };
// Tout lien vers un autre site s'ouvre dans un nouvel onglet (les liens internes « #/… » restent dans l'onglet courant).
const markExternal = a => {
  if (!a || a.hasAttribute('download') || a.dataset.sameTab !== undefined) return;
  const href = a.getAttribute('href') || '';
  if (!/^(https?:)?\/\//i.test(href)) return;
  let u; try { u = new URL(href, location.href); } catch { return; }
  if (u.origin === location.origin && u.pathname === location.pathname) return;
  a.target = '_blank';
  const rel = new Set((a.rel || '').split(/\s+/).filter(Boolean)); rel.add('noopener'); rel.add('noreferrer'); a.rel = [...rel].join(' ');
};
document.addEventListener('click', e => markExternal(e.target.closest?.('a[href]')), true);
document.addEventListener('auxclick', e => markExternal(e.target.closest?.('a[href]')), true);
new MutationObserver(muts => { for (const m of muts) for (const n of m.addedNodes) { if (n.nodeType !== 1) continue; if (n.matches('a[href]')) markExternal(n); n.querySelectorAll?.('a[href]').forEach(markExternal); } })
  .observe(document.body, { childList: true, subtree: true });
document.querySelectorAll('a[href]').forEach(markExternal);
document.addEventListener('keydown', e => { if (e.key === '/' && !/input|textarea|select/i.test(document.activeElement.tagName)) { e.preventDefault(); $('#topq').focus(); } });

// Une navigation qui change seulement les paramètres de la fiche (onglet, ressource) est gérée par la vue elle-même.
let lastPath = null;
window.addEventListener('hashchange', () => {
  const { path, params } = hashParams();
  if (path === lastPath && current?.onParams) { current.onParams(params); return; }
  lastPath = path; render();
});
lastPath = hashParams().path;
window.__dvStarted = true;
render();
