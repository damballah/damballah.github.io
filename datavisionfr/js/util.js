// Outils communs à toute l'interface (aucune dépendance).

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function esc(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[&<>"']/g, c => ESC[c]);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

const nf0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
const nfCompact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });

export function fmtNum(v, opts = {}) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  if (typeof v !== 'number') return esc(v);
  if (opts.compact && Math.abs(v) >= 10000) return nfCompact.format(v);
  if (Number.isInteger(v)) return nf0.format(v);
  if (Math.abs(v) >= 1000) return nf0.format(v);
  return nf2.format(v);
}

export function fmtBytes(b) {
  if (b === null || b === undefined || Number.isNaN(b)) return 'taille inconnue';
  const u = ['o', 'Ko', 'Mo', 'Go'];
  let i = 0; let x = b;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${x.toFixed(i ? 1 : 0).replace('.', ',')} ${u[i]}`;
}

export function fmtDate(iso, withTime = false) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return d.toLocaleDateString('fr-FR', withTime
    ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short', year: 'numeric' });
}

export function relDate(iso) {
  if (!iso) return '';
  const d = new Date(iso); const s = (Date.now() - d.getTime()) / 1000;
  if (Number.isNaN(s)) return '';
  if (s < 3600) return `il y a ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  if (s < 86400 * 30) return `il y a ${Math.round(s / 86400)} j`;
  return fmtDate(iso);
}

export function debounce(fn, ms = 300) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function truncate(s, n = 220) {
  if (!s) return '';
  s = String(s);
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

// Texte brut à partir du markdown de data.gouv.fr (pour les résumés).
export function stripMd(md) {
  if (!md) return '';
  return String(md)
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#*_`>|~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Markdown « léger » et sûr : on échappe tout, puis on réintroduit quelques balises connues.
export function mdLite(md) {
  if (!md) return '';
  const lines = esc(md).replace(/&lt;br\s*\/?&gt;/g, '\n').split(/\r?\n/);
  const out = []; let inList = false; let inCode = false;
  for (let raw of lines) {
    if (raw.trim().startsWith('```')) { out.push(inCode ? '</pre>' : '<pre class="code">'); inCode = !inCode; continue; }
    if (inCode) { out.push(raw); continue; }
    let line = raw
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|\s)\*([^*]+)\*(?=\s|$)/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\\([_*&:])/g, '$1');
    const m = line.match(/^\s*[*-]\s+(.*)$/);
    if (m) { if (!inList) { out.push('<ul>'); inList = true; } out.push(`<li>${m[1]}</li>`); continue; }
    if (inList) { out.push('</ul>'); inList = false; }
    const hm = line.match(/^(#{1,6})\s+(.*)$/);
    if (hm) { out.push(`<h4>${hm[2]}</h4>`); continue; }
    if (line.trim() === '') out.push('<br>'); else out.push(`<p>${line}</p>`);
  }
  if (inList) out.push('</ul>');
  if (inCode) out.push('</pre>');
  return out.join('').replace(/(<br>){2,}/g, '<br>');
}

export function download(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
}

export function slugify(s) {
  return String(s || 'export').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60) || 'export';
}

export function store(key, value) {
  try {
    if (value === undefined) { const v = localStorage.getItem('dv:' + key); return v ? JSON.parse(v) : null; }
    if (value === null) localStorage.removeItem('dv:' + key); else localStorage.setItem('dv:' + key, JSON.stringify(value));
  } catch { /* stockage indisponible (navigation privée, quota) : on continue sans */ }
  return null;
}

export function toast(msg, kind = 'info') {
  let box = document.getElementById('toasts');
  if (!box) { box = h('<div id="toasts" role="status" aria-live="polite"></div>'); document.body.append(box); }
  const t = h(`<div class="toast ${kind}">${esc(msg)}</div>`);
  box.append(t); setTimeout(() => t.classList.add('out'), 4200); setTimeout(() => t.remove(), 4800);
}

export function hashParams() {
  const hash = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = hash.split('?');
  return { path, params: new URLSearchParams(qs || '') };
}

export function go(path, params) {
  const qs = params ? new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString() : '';
  location.hash = '#' + path + (qs ? '?' + qs : '');
}

// Chargement à la demande des grosses bibliothèques (graphiques, carte) : uniquement quand une page en a besoin.
const libCache = {};
export function loadScript(src) {
  if (!libCache[src]) {
    libCache[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script'); s.src = src; s.async = true;
      s.onload = resolve; s.onerror = () => { delete libCache[src]; reject(new Error('Impossible de charger ' + src)); };
      document.head.append(s);
    });
  }
  return libCache[src];
}
export function loadCss(href) {
  if (!document.querySelector(`link[href="${href}"]`)) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.append(l); }
}
export function loadVizLibs() {
  loadCss('vendor/maplibre-gl.css');
  return Promise.all([loadScript('vendor/echarts.min.js'), loadScript('vendor/maplibre-gl.js')]);
}
