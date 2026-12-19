// Éléments partagés entre les vues.
import { esc, fmtDate, relDate, stripMd, truncate, fmtNum } from '../util.js';
import { describeResource, planAccess } from '../access.js';
import { LICENSES } from '../config.js';
import { loadLevelGeo } from '../ui/map.js';

let zoneNames = null;
export async function zoneNameMap() {
  if (zoneNames) return zoneNames;
  const [d, r] = await Promise.all([loadLevelGeo('dep'), loadLevelGeo('reg')]);
  zoneNames = new Map();
  d.features.forEach(f => zoneNames.set(`fr:departement:${f.properties.code}`, f.properties.nom));
  r.features.forEach(f => zoneNames.set(`fr:region:${f.properties.code}`, f.properties.nom));
  return zoneNames;
}
export function zoneLabel(z, names) {
  if (names?.has(z)) return names.get(z);
  const m = String(z).match(/^(?:fr|country):?(\w+)?:?(.*)$/);
  if (z === 'country:fr' || z === 'fr:country:fr') return 'France';
  if (/^fr:commune:/.test(z)) return `Commune ${z.split(':').pop()}`;
  if (/^fr:epci:/.test(z)) return `EPCI ${z.split(':').pop()}`;
  if (/country-group|country-subset/.test(z)) return 'France (ensemble)';
  return m ? z.split(':').slice(1).join(' ') : z;
}
const GRAN = { 'fr:commune': 'commune', 'fr:departement': 'département', 'fr:region': 'région', 'fr:epci': 'intercommunalité', country: 'pays', 'fr:iris': 'IRIS', 'fr:canton': 'canton', poi: 'point d\'intérêt', other: 'autre', 'fr:collectivite': 'collectivité' };
export const granularityLabel = g => GRAN[g] || g;
export const licenseLabel = l => LICENSES[l] || l || 'non précisée';

export function resourcesSummary(ds) {
  // réponse de l'API v2 : les ressources ne sont pas détaillées, seul leur nombre est connu
  if (ds.resources && !Array.isArray(ds.resources)) return { res: [], count: ds.resources.total ?? 0, formats: [], usable: null, tab: false, geoFmt: false };
  const res = (ds.resources || []).map(describeResource);
  const formats = [...new Set(res.map(r => r.format).filter(Boolean))].slice(0, 6);
  const usable = res.filter(r => planAccess(r).strategy !== 'none');
  const tab = res.some(r => r.tabularReady);
  const geoFmt = res.some(r => ['geojson', 'shp'].includes(r.format) || r.service);
  return { res, count: res.length, formats, usable: usable.length, tab, geoFmt };
}

// ---------- Jeux « cartographiables » ----------
// Mailles fines déclarées par le producteur, ou fichiers de format géographique (GeoJSON, Shapefile, KML…).
export const MAP_GRANULARITIES = ['fr:commune', 'fr:departement', 'fr:region', 'fr:epci', 'poi', 'fr:iris', 'fr:canton', 'fr:arrondissement', 'fr:collectivite'];
const GEO_FORMATS = /^(geojson|shp|shapefile|shp\.zip|kml|kmz|gpx|gpkg|geopackage|gml|wfs|wms|ogc:wfs|ogc:wms|arcgis geoservices rest api|geojson\.gz|topojson)$/i;
const GEO_TAGS = /^(geospatial|geo|sig|gis|cartographie|carte|geojson|shapefile|inspire|geolocalisation|donnees-geographiques)$/i;
export function mapInfo(ds) {
  if (ds._mapWhy) return ds._mapWhy;
  const g = ds.spatial?.granularity;
  if (MAP_GRANULARITIES.includes(g)) return g === 'poi' ? 'lieux localisés (points)' : `détaillé par ${granularityLabel(g)}`;
  if (Array.isArray(ds.resources)) { const f = ds.resources.map(r => (r.format || '').toLowerCase()).find(x => GEO_FORMATS.test(x)); if (f) return `fichier ${f.toUpperCase()}`; }
  if ((ds.tags || []).some(t => GEO_TAGS.test(t))) return 'données géographiques';
  return null;
}
// Carte de voyage pliée en trois, avec une épingle.
export const MAP_ICON = `<svg class="mapicon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
  <path d="M2.5 6.2 8.5 3.6l7 2.6 6-2.6v14.2l-6 2.6-7-2.6-6 2.6z" fill="#f3e6c4" stroke="#7a5a2b" stroke-width="1.1" stroke-linejoin="round"/>
  <path d="M8.5 3.6v14.2M15.5 6.2v14.2" stroke="#7a5a2b" stroke-width="1" opacity=".7"/>
  <path d="M8.5 3.6l7 2.6v14.2l-7-2.6z" fill="#e6d3a3"/>
  <path d="M3.4 14.6c1.6-.9 2.8.4 4.2-.4" stroke="#4f8fc6" stroke-width="1.2" fill="none" stroke-linecap="round"/>
  <path d="M10 15.2c1.3.7 2.6-.6 4 .2" stroke="#6aa84f" stroke-width="1.2" fill="none" stroke-linecap="round" stroke-dasharray="1.6 1.4"/>
  <path d="M18.4 6.1a2.9 2.9 0 0 0-2.9 2.9c0 2.2 2.9 5 2.9 5s2.9-2.8 2.9-5a2.9 2.9 0 0 0-2.9-2.9z" fill="#e0453a" stroke="#8f1f18" stroke-width=".8"/>
  <circle cx="18.4" cy="9" r="1.05" fill="#fff"/>
</svg>`;
// Emplacement de l'icône : elle n'apparaît que si la vérification (mapcheck.js) confirme une carte.
export function mapBadge(ds, { link = true } = {}) {
  return link
    ? `<a class="mapbadge" data-mapcheck="${esc(ds.id)}" hidden>${MAP_ICON}<span class="sr"></span></a>`
    : `<span class="mapbadge" data-mapcheck="${esc(ds.id)}" hidden>${MAP_ICON}<span class="sr"></span></span>`;
}

export function datasetCard(ds, names) {
  const s = resourcesSummary(ds);
  const org = ds.organization || ds.owner;
  const logo = ds.organization?.logo_thumbnail;
  const zones = ds.spatial?.zones || [];
  const desc = ds.description_short || stripMd(ds.description);
  return `<article class="card result">
    ${logo ? `<img class="org" src="${esc(logo)}" alt="" loading="lazy">` : '<div class="org" aria-hidden="true"></div>'}
    <div>
      <h3>${mapBadge(ds)}<a href="#/jeu/${encodeURIComponent(ds.id)}">${esc(ds.title)}</a></h3>
      <div class="meta">
        <span>${esc(org?.name || [org?.first_name, org?.last_name].filter(Boolean).join(' ') || 'Producteur non renseigné')}</span>
        <span>Publié le ${esc(fmtDate(ds.created_at))}</span>
        <span title="${esc(fmtDate(ds.last_update, true))}">Mis à jour ${esc(relDate(ds.last_update))}</span>
        <span>${s.count} ressource(s)</span>
        <span>${esc(licenseLabel(ds.license))}</span>
        ${zones.length ? `<span>📍 ${esc(zones.slice(0, 2).map(z => zoneLabel(z, names)).join(', '))}${zones.length > 2 ? '…' : ''}</span>` : ds.spatial?.granularity && ds.spatial.granularity !== 'other' ? `<span>📍 maille ${esc(granularityLabel(ds.spatial.granularity))}</span>` : ''}
      </div>
      <p>${esc(truncate(desc, 240))}</p>
      <div class="chips">
        ${s.formats.map(f => `<span class="chip fmt">${esc(f)}</span>`).join('')}
        ${s.usable === null ? '' : s.usable ? `<span class="chip ok" title="Estimation d'après les métadonnées (format, autorisation de lecture, API tabulaire) ; confirmée à l'ouverture.">${s.usable} exploitable(s)</span>` : '<span class="chip warn" title="Aucune ressource lisible d\'après les métadonnées">Aucune ressource lisible</span>'}
        ${s.tab ? '<span class="chip info" title="Au moins une ressource est convertie par l\'API tabulaire de data.gouv.fr">API tabulaire</span>' : ''}
        ${s.geoFmt ? '<span class="chip info">Données géographiques</span>' : ''}
        ${ds.metrics?.views ? `<span class="chip">${fmtNum(ds.metrics.views, { compact: true })} vues</span>` : ''}
      </div>
    </div>
  </article>`;
}

export function miniCard(ds) {
  const org = ds.organization || ds.owner;
  return `<a class="card dscard" href="#/jeu/${encodeURIComponent(ds.id)}">
    <span class="t">${mapBadge(ds, { link: false })}${esc(truncate(ds.title, 110))}</span>
    <span class="o">${esc(org?.name || 'Producteur non renseigné')}</span>
    <span class="meta"><span>${esc(relDate(ds.last_update))}</span><span>${Array.isArray(ds.resources) ? ds.resources.length : ds.resources?.total ?? 0} ressource(s)</span></span>
  </a>`;
}

export function errorBox(e, retry) {
  const id = 'r' + Math.random().toString(36).slice(2);
  setTimeout(() => { const b = document.getElementById(id); if (b && retry) b.onclick = retry; });
  return `<div class="notice bad"><span class="ico">⚠</span><div><b>${e.code === 'remote_unavailable' || e.code === 'timeout' || e.code === 'network' ? 'Erreur temporaire de la source distante.' : 'Impossible de charger ces informations.'}</b><br>${esc(e.message)}${retry ? `<br><button class="btn small" id="${id}" style="margin-top:6px">Réessayer</button>` : ''}</div></div>`;
}

export function skeletonList(n = 4) { return Array.from({ length: n }, () => '<div class="card skeleton" style="height:110px"></div>').join(''); }
