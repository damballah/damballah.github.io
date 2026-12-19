// Rendu des graphiques (Apache ECharts) + exports PNG / SVG / CSV + vue tableau accessible.
import { esc, fmtNum, download, slugify } from '../util.js';
import { drawBrandHeader, drawSourceFooter, logoDataUri } from '../brand.js';

// Palette catégorielle validée (ordre fixe, jamais recyclé) — clair / sombre.
const CAT = {
  light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
  dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
};
export const SEQ = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
export const OTHER_COLOR = { light: '#b5b9bf', dark: '#5b5f66' };

// Rendu « papier » (rapport) : couleurs du mode clair appliquées aux seules images produites,
// sans changer l'apparence de la page.
let OVERRIDE = null;
const VARS = ['--bg', '--surface', '--surface-2', '--border', '--border-strong', '--text', '--text-2', '--text-3', '--accent', '--accent-2', '--accent-soft', '--grid', '--axis', '--good', '--warn', '--bad', '--seq-1', '--seq-2', '--seq-3', '--seq-4', '--seq-5', '--seq-6', '--seq-7'];
export async function withLightRendering(fn) {
  const root = document.documentElement; const prev = root.dataset.theme;
  // lecture des valeurs claires du thème choisi : bascule et retour dans la même tâche, donc rien n'est affiché
  root.dataset.theme = 'light';
  const cs = getComputedStyle(root); const vars = Object.fromEntries(VARS.map(v => [v, cs.getPropertyValue(v).trim()]));
  root.dataset.theme = prev;
  OVERRIDE = vars;
  try { return await fn(); } finally { OVERRIDE = null; }
}
export function themeName() { return OVERRIDE ? 'light' : document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'; }
export function cssVar(v) { return OVERRIDE && v in OVERRIDE ? OVERRIDE[v] : getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
const css = cssVar;
export function palette() { return CAT[themeName()]; }

const axisNum = v => (Math.abs(v) >= 1e9 ? (v / 1e9).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' Md'
  : Math.abs(v) >= 1e6 ? (v / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' M'
    : Math.abs(v) >= 1e4 ? (v / 1e3).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' k'
      : v.toLocaleString('fr-FR', { maximumFractionDigits: 2 }));

function base() {
  const t = { text: css('--text'), text2: css('--text-2'), grid: css('--grid'), axis: css('--axis'), surface: css('--surface') };
  return {
    t,
    opt: {
      backgroundColor: 'transparent', color: palette(), animationDuration: 400,
      textStyle: { fontFamily: css('--font'), color: t.text2 },
      grid: { left: 8, right: 16, top: 28, bottom: 8, containLabel: true },
      tooltip: { backgroundColor: t.surface, borderColor: css('--border-strong'), textStyle: { color: t.text, fontSize: 12 }, confine: true, valueFormatter: v => (v === null || v === undefined ? '—' : fmtNum(v)) },
    },
  };
}
const valAxis = t => ({ type: 'value', axisLabel: { color: t.text2, formatter: axisNum }, splitLine: { lineStyle: { color: t.grid } }, axisLine: { show: false } });
const catAxis = (t, data, extra = {}) => ({ type: 'category', data, axisLabel: { color: t.text2, hideOverlap: true, formatter: s => (String(s).length > 28 ? String(s).slice(0, 27) + '…' : s) }, axisLine: { lineStyle: { color: t.axis } }, axisTick: { show: false }, ...extra });

// Construit les options ECharts + un tableau « données du graphique » pour la vue tableau / CSV.
export function buildOption(kind, result, spec = {}) {
  const { t, opt } = base();
  const pal = palette();
  if (kind === 'line') {
    const cats = result.categories;
    const many = cats.length > 40;
    const series = result.series.map((s, i) => ({ name: s.name, type: 'line', data: s.data, showSymbol: !many, symbolSize: 7, lineStyle: { width: 2 }, emphasis: { focus: 'series' }, connectNulls: false, itemStyle: { color: pal[i % 8] } }));
    if (result.series.length === 1) series[0].areaStyle = { opacity: 0.08 };
    Object.assign(opt, {
      xAxis: catAxis(t, cats, { boundaryGap: false }), yAxis: valAxis(t), series,
      tooltip: { ...opt.tooltip, trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: t.axis } } },
      legend: result.series.length > 1 ? { top: 0, type: 'scroll', textStyle: { color: t.text2 } } : undefined,
      dataZoom: cats.length > 60 ? [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 0 }] : undefined,
    });
    if (cats.length > 60) opt.grid.bottom = 30;
    if (result.series.length > 1) opt.grid.top = 36;
    return { option: opt, table: tableFromGroups(result) };
  }
  if (kind === 'bar') {
    const cats = [...result.categories]; const data = [...result.series[0].data];
    const colors = cats.map(() => pal[0]);
    if (result.others && result.others.value !== undefined) { cats.push(`Autres (${result.others.groups})`); data.push(result.others.value); colors.push(OTHER_COLOR[themeName()]); }
    const long = cats.some(c => String(c).length > 12) || cats.length > 10;
    const multi = result.series.length > 1;
    const series = multi
      ? result.series.map((s, i) => ({ name: s.name, type: 'bar', stack: spec.stacked ? 'tot' : undefined, data: s.data, itemStyle: { color: pal[i % 8], borderRadius: long ? [0, 3, 3, 0] : [3, 3, 0, 0] }, barMaxWidth: 28 }))
      : [{ name: result.series[0].name, type: 'bar', data: data.map((v, i) => ({ value: v, itemStyle: { color: colors[i] } })), itemStyle: { borderRadius: long ? [0, 4, 4, 0] : [4, 4, 0, 0] }, barMaxWidth: 32, barCategoryGap: '25%' }];
    Object.assign(opt, long
      ? { yAxis: catAxis(t, multi ? result.categories : cats, { inverse: true }), xAxis: valAxis(t) }
      : { xAxis: catAxis(t, multi ? result.categories : cats), yAxis: valAxis(t) });
    opt.series = series;
    opt.tooltip = { ...opt.tooltip, trigger: 'axis', axisPointer: { type: 'shadow' } };
    if (multi) { opt.legend = { top: 0, type: 'scroll', textStyle: { color: t.text2 } }; opt.grid.top = 36; }
    return { option: opt, table: tableFromGroups(result), height: long ? Math.max(320, Math.min(900, cats.length * 24 + 60)) : null };
  }
  if (kind === 'pie') {
    const items = result.categories.map((c, i) => ({ name: c, value: result.series[0].data[i] }));
    if (result.others && result.others.value) items.push({ name: `Autres (${result.others.groups})`, value: result.others.value, itemStyle: { color: OTHER_COLOR[themeName()] } });
    const total = items.reduce((a, b) => a + (b.value || 0), 0);
    Object.assign(opt, {
      tooltip: { ...opt.tooltip, trigger: 'item', formatter: p => `${esc(p.name)}<br><b>${fmtNum(p.value)}</b> (${p.percent.toLocaleString('fr-FR')} %)` },
      legend: { type: 'scroll', orient: 'vertical', right: 0, top: 'middle', textStyle: { color: t.text2 } },
      series: [{ type: 'pie', radius: ['45%', '72%'], center: ['38%', '52%'], data: items, itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 4 },
        label: { color: t.text, formatter: p => (p.percent >= 4 ? `${p.percent.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %` : '') }, labelLine: { length: 6, length2: 6 } }],
    });
    return { option: opt, table: { headers: ['Catégorie', 'Valeur', 'Part (%)'], rows: items.map(i => [i.name, i.value, total ? Math.round(i.value / total * 1000) / 10 : null]) } };
  }
  if (kind === 'hist') {
    const labels = result.bins.map(b => `${axisNum(b.from)} – ${axisNum(b.to)}`);
    Object.assign(opt, {
      xAxis: catAxis(t, labels, { axisLabel: { color: t.text2, hideOverlap: true, rotate: labels.length > 12 ? 30 : 0 } }), yAxis: { ...valAxis(t), name: 'lignes', nameTextStyle: { color: t.text2 } },
      tooltip: { ...opt.tooltip, trigger: 'axis', axisPointer: { type: 'shadow' } },
      series: [{ type: 'bar', name: 'Nombre de lignes', data: result.bins.map(b => b.count), barCategoryGap: '4%', itemStyle: { color: pal[0], borderRadius: [3, 3, 0, 0] } }],
    });
    return { option: opt, table: { headers: ['De', 'À', 'Nombre de lignes'], rows: result.bins.map(b => [b.from, b.to, b.count]) } };
  }
  if (kind === 'scatter') {
    Object.assign(opt, {
      xAxis: { ...valAxis(t), name: spec.x, nameLocation: 'middle', nameGap: 28, nameTextStyle: { color: t.text2 }, scale: true },
      yAxis: { ...valAxis(t), name: spec.y, nameTextStyle: { color: t.text2, align: 'left' }, scale: true },
      tooltip: { ...opt.tooltip, trigger: 'item', formatter: p => `${esc(spec.x)} : <b>${fmtNum(p.value[0])}</b><br>${esc(spec.y)} : <b>${fmtNum(p.value[1])}</b>` },
      series: [{ type: 'scatter', symbolSize: 8, data: result.points.map(p => [p[0], p[1]]), itemStyle: { color: pal[0], opacity: result.points.length > 1500 ? 0.45 : 0.75, borderColor: t.surface, borderWidth: 1 } }],
    });
    opt.grid.bottom = 26;
    return { option: opt, table: { headers: [spec.x, spec.y], rows: result.points.map(p => [p[0], p[1]]) } };
  }
  return { option: opt, table: { headers: [], rows: [] } };
}

function tableFromGroups(r) {
  const headers = ['Clé', ...r.series.map(s => s.name)];
  const rows = r.categories.map((c, i) => [c, ...r.series.map(s => s.data[i])]);
  if (r.others && r.others.value !== undefined && r.series.length === 1) rows.push([`Autres (${r.others.groups} valeurs)`, r.others.value]);
  return { headers, rows };
}

export function mountChart(el, built) {
  if (!window.echarts) { el.innerHTML = '<div class="notice bad">Bibliothèque graphique indisponible.</div>'; return null; }
  if (built.height) el.style.height = built.height + 'px';
  const chart = window.echarts.init(el, null, { renderer: 'canvas' });
  chart.setOption(built.option);
  const ro = new ResizeObserver(() => chart.resize()); ro.observe(el);
  chart._dvCleanup = () => { ro.disconnect(); chart.dispose(); };
  return chart;
}

// Image PNG d'un graphique avec titre, source et bandeau DataVision (logo) : exports, rapport, tableau de bord.
export async function chartPngBlob(chart, { title = '', source = '', pixelRatio = 2, brand = true } = {}) {
  const url = chart.getDataURL({ type: 'png', pixelRatio, backgroundColor: css('--surface') });
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const dpr = pixelRatio; const pad = 16 * dpr; const head = brand ? 64 * dpr : 8 * dpr; const foot = source ? 30 * dpr : 10 * dpr;
  const c = document.createElement('canvas'); c.width = img.width + 2 * pad; c.height = img.height + head + foot;
  const g = c.getContext('2d'); const font = getComputedStyle(document.body).fontFamily;
  g.fillStyle = css('--surface'); g.fillRect(0, 0, c.width, c.height);
  if (brand) await drawBrandHeader(g, { x: pad, y: 8 * dpr, h: head - 12 * dpr, width: c.width - 2 * pad, dpr, font, title, color: css('--text'), muted: css('--text-2') });
  g.drawImage(img, pad, head);
  if (source) drawSourceFooter(g, { x: pad, y: head + img.height, h: foot, width: c.width - 2 * pad, dpr, font, color: css('--text-2'), text: source });
  return new Promise(res => c.toBlob(res, 'image/png'));
}

async function chartSvg(chart, built, { title = '', source = '' }) {
  const w = chart.getWidth(), hgt = chart.getHeight();
  const div = document.createElement('div'); div.style.cssText = `position:fixed;left:-9999px;width:${w}px;height:${hgt}px`;
  document.body.append(div);
  const c2 = window.echarts.init(div, null, { renderer: 'svg' });
  c2.setOption({ ...built.option, animation: false, backgroundColor: 'transparent' });
  const inner = c2.renderToSVGString().replace(/^<\?xml[^>]*>/, '');
  c2.dispose(); div.remove();
  let logo = '';
  try { logo = await logoDataUri('small'); } catch { /* sans logo */ }
  const head = 64, foot = source ? 30 : 10, W = w + 32, H = hgt + head + foot;
  const font = esc(getComputedStyle(document.body).fontFamily);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${font}">
<rect width="100%" height="100%" fill="${css('--surface')}"/>
${logo ? `<image x="16" y="10" width="48" height="48" href="${logo}" xlink:href="${logo}"/>` : ''}
<text x="${logo ? 76 : 16}" y="${title ? 28 : 40}" font-size="${title ? 11 : 16}" font-weight="700" fill="${title ? css('--text-2') : css('--text')}">DataVision France</text>
${title ? `<text x="${logo ? 76 : 16}" y="50" font-size="16" font-weight="600" fill="${css('--text')}">${esc(title)}</text>` : ''}
<g transform="translate(16 ${head})">${inner}</g>
${source ? `<text x="16" y="${head + hgt + 20}" font-size="11" fill="${css('--text-2')}">${esc(source)}</text>` : ''}
</svg>`;
}

export async function exportChart(chart, built, name, kind, meta = {}) {
  const file = slugify(name);
  const opts = { title: meta.title ?? name, source: meta.source || '' };
  if (kind === 'png') download(file + '.png', await chartPngBlob(chart, opts));
  else if (kind === 'svg') download(file + '.svg', await chartSvg(chart, built, opts), 'image/svg+xml');
  else if (kind === 'csv') download(file + '.csv', toCsv(built.table.headers, built.table.rows), 'text/csv;charset=utf-8');
}

export function toCsv(headers, rows, sep = ';') {
  const q = v => {
    if (v === null || v === undefined) return '';
    let s = typeof v === 'number' ? String(v).replace('.', ',') : String(v);
    if (/^[=+\-@\t\r]/.test(s) && typeof v !== 'number') s = "'" + s; // neutralise les formules dans un tableur
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\ufeff' + [headers, ...rows].map(r => r.map(q).join(sep)).join('\r\n');
}

export function miniTable(table, max = 200) {
  const rows = table.rows.slice(0, max);
  return `<div class="datatable-mini tablewrap"><table class="data"><thead><tr>${table.headers.map(h => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${
    rows.map(r => `<tr>${r.map(v => (typeof v === 'number' ? `<td class="n">${fmtNum(v)}</td>` : v === null || v === undefined ? '<td class="null">vide</td>' : `<td>${esc(v)}</td>`)).join('')}</tr>`).join('')}</tbody></table></div>${table.rows.length > max ? `<p class="xs muted">${max} premières lignes sur ${table.rows.length}.</p>` : ''}`;
}
