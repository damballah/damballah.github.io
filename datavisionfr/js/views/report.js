// Rapport imprimable (ou à enregistrer en PDF depuis la fenêtre d'impression du navigateur) :
// logo, jeu de données, filtres, chiffres clés, graphiques, carte, profil des colonnes, sources et méthode.
import { esc, fmtNum, fmtDate, truncate, h, toast, stripMd } from '../util.js';
import { licenseLabel } from './common.js';
import { APP } from '../config.js';
import { logoUrl } from '../brand.js';
import { queryChart, drawMap } from '../ui/widgets.js';
import { mountChart, chartPngBlob, withLightRendering } from '../ui/charts.js';
import { createMap } from '../ui/map.js';
import { aggLabel } from '../engine/aggregate.js';

const SEM = { measure: 'mesure', category: 'catégorie', date: 'date', year: 'année', identifier: 'identifiant', text: 'texte', boolean: 'oui/non', department_code: 'code département', region_code: 'code région', commune_code: 'code commune', postal_code: 'code postal', department_name: 'nom de département', region_name: 'nom de région', commune_name: 'nom de commune', latitude: 'latitude', longitude: 'longitude', geometry: 'géométrie' };

export function buildReport(ctx) {
  // les images du rapport sont dessinées en couleurs claires (papier blanc) sans toucher au thème de la page
  return withLightRendering(() => buildReportInner(ctx));
}

async function buildReportInner(ctx) {
  const { ds, cur, res, filters, filtersFor, mapCfg, engineId, builder } = ctx;
  const p = res.profile;
  const wait = h('<div class="reportwait card pad"><span class="spinner"></span> Préparation du rapport (graphiques et carte)…</div>');
  document.body.append(wait);
  const urls = [];
  const imgOf = async blob => { const u = URL.createObjectURL(blob); urls.push(u); return u; };
  const off = h('<div style="position:fixed;left:-12000px;top:0;width:900px"></div>'); document.body.append(off);
  try {
    const recs = res.recommendations.filter(r => r.kind !== 'map');
    const groups = new Set(); const top = [];
    for (const r of recs) { if (groups.has(r.group)) continue; groups.add(r.group); top.push(r); if (top.length >= 4) break; }
    const fl = filtersFor();
    const charts = [];
    for (const rec of top) {
      try {
        const { built } = await queryChart(engineId, rec, fl);
        if (!built) continue;
        const el = h('<div style="width:860px;height:380px"></div>'); off.append(el);
        const ch = mountChart(el, { ...built, option: { ...built.option, animation: false } });
        await new Promise(r => setTimeout(r, 60));
        charts.push({ title: rec.title, why: rec.reason, src: await imgOf(await chartPngBlob(ch, { title: '', source: '', pixelRatio: 2, brand: false })) });
        ch._dvCleanup?.();
      } catch { /* graphique ignoré */ }
    }
    let mapImg = null; let mapTitle = '';
    if (mapCfg && p.geo.usable.length) {
      const el = h('<div style="width:900px;height:560px;position:relative"></div>'); off.append(el);
      const mu = createMap(el, { domJump: false });
      if (mu) {
        try {
          await drawMap(mu, engineId, mapCfg, filters.map(({ label, names, ...f }) => f));
          mapTitle = mapCfg.mode === 'choropleth' ? `${mapCfg.measure ? `${aggLabel(mapCfg.agg)} de ${mapCfg.measure}` : 'Nombre de lignes'} par ${({ dep: 'département', reg: 'région', com: 'commune' })[mapCfg.level]}` : 'Enregistrements localisés';
          mapImg = await imgOf(await mu.exportPng({ title: '', brand: false, source: `Source : ${ds.organization?.name || 'data.gouv.fr'}` }));
        } catch { /* carte ignorée */ }
        mu.destroy();
      }
    }
    const timeCol = p.columns.find(c => (c.semantic === 'date' || c.semantic === 'year') && c.stats);
    const now = new Date();
    const rep = h(`<div id="printroot" class="report">
      <header class="rhead"><img src="${logoUrl('small', { forLight: true })}" alt="" width="56" height="56"><div><div class="rbrand">DataVision France</div><div class="xs">Rapport généré le ${esc(fmtDate(now.toISOString(), true))} · données publiques de data.gouv.fr</div></div></header>
      <h1>${esc(ds.title)}</h1>
      <p class="rmeta">${esc(ds.organization?.name || 'Producteur non renseigné')} · Licence : ${esc(licenseLabel(ds.license))} · Mise à jour : ${esc(fmtDate(ds.last_update))}<br>Ressource analysée : « ${esc(cur.title)} » (${esc((cur.format || '?').toUpperCase())})<br><span class="xs">${esc(ds.page)}</span></p>
      ${filters.length ? `<p class="rfilters"><b>Filtres appliqués :</b> ${esc(filters.map(f => f.label).join(' ; '))}</p>` : ''}
      <div class="rkpis"><div><b>${fmtNum(res.tabularTotal ?? p.rowCount)}</b><span>lignes</span></div><div><b>${p.columnCount}</b><span>colonnes</span></div><div><b>${timeCol ? esc(String(timeCol.semantic === 'year' ? timeCol.stats.min : fmtDate(timeCol.stats.min))) + ' → ' + esc(String(timeCol.semantic === 'year' ? timeCol.stats.max : fmtDate(timeCol.stats.max))) : '—'}</b><span>période</span></div><div><b>${esc(p.geo.usable[0]?.columns.join(' / ') || '—')}</b><span>information géographique</span></div></div>
      ${ds.description ? `<h2>Description</h2><p class="rdesc">${esc(truncate(stripMd(ds.description), 900))}</p>` : ''}
      ${charts.length ? `<h2>Visualisations</h2>${charts.map(c => `<figure><figcaption><b>${esc(c.title)}</b><br><span class="xs">${esc(c.why || '')}</span></figcaption><img src="${c.src}" alt="${esc(c.title)}"></figure>`).join('')}` : ''}
      ${mapImg ? `<h2>Carte</h2><figure><figcaption><b>${esc(mapTitle)}</b></figcaption><img src="${mapImg}" alt="Carte"></figure>` : ''}
      ${builder ? '<p class="xs">Un graphique construit manuellement figure dans la vue partagée en ligne (lien ci-dessous).</p>' : ''}
      <h2>Profil des colonnes</h2>
      <table class="rtable"><thead><tr><th>Colonne</th><th>Type</th><th>Rôle détecté</th><th>Remplissage</th><th>Valeurs distinctes</th></tr></thead><tbody>${p.columns.slice(0, 60).map(c => `<tr><td>${esc(c.name)}</td><td>${esc(c.physical)}</td><td>${esc(SEM[c.semantic] || c.semantic)}</td><td>${p.rowCount ? Math.round((1 - c.missing / p.rowCount) * 100) : 0} %</td><td>${fmtNum(c.distinct)}</td></tr>`).join('')}</tbody></table>
      ${p.columns.length > 60 ? `<p class="xs">… et ${p.columns.length - 60} autres colonnes.</p>` : ''}
      <h2>Sources et méthode</h2>
      <ul class="xs"><li>Données lues le ${esc(fmtDate(p.source.retrievedAt, true))} depuis ${esc(cur.url)}${p.partial ? ' — lecture arrêtée avant la fin (mémoire du navigateur)' : ' — fichier lu en entier'}.</li>
      <li>Format lu : ${esc(p.read?.format || '?')}${p.read?.encoding ? ` · encodage ${esc(p.read.encoding)}` : ''}${p.read?.delimiter ? ` · séparateur « ${esc(p.read.delimiter)} »` : ''}.</li>
      <li>Types, rôles et rapprochements géographiques détectés automatiquement par DataVision France (${esc(APP.engineVersion)}) ; une valeur absente n'est jamais comptée comme zéro.</li>
      <li>Les données restent celles de leur producteur, sous leur licence ; DataVision France ne les modifie pas.</li></ul>
      <footer class="rfoot"><img src="${logoUrl('small', { forLight: true })}" alt="" width="22" height="22"> DataVision France · ${esc(location.origin + location.pathname)}</footer>
    </div>`);
    document.body.append(rep);
    await Promise.all([...rep.querySelectorAll('img')].map(i => (i.complete ? null : new Promise(r => { i.onload = i.onerror = r; }))));
    wait.remove();
    const done = () => { rep.remove(); urls.forEach(u => URL.revokeObjectURL(u)); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(() => window.print(), 50);
  } catch (e) {
    toast('Rapport impossible : ' + e.message, 'bad');
  } finally { wait.remove(); off.remove(); }
}
