// Décide comment lire une ressource, d'après ses métadonnées réelles (jamais d'après l'extension seule).
import { LIMITS, CORS_FRIENDLY_HOSTS } from './config.js';

const FILE_FORMATS = ['csv', 'csv.gz', 'tsv', 'txt', 'json', 'jsonl', 'ndjson', 'geojson', 'xlsx', 'xls', 'ods', 'parquet', 'zip', 'gz', 'shp', 'kml', 'kmz', 'gpx', 'xml', 'gml', 'gpkg', 'geopackage', 'sqlite', 'db', 'rdf', 'sql'];
const PREVIEW = { pdf: 'pdf', png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', svg: 'image', webp: 'image' };
const LINK_ONLY = ['html', 'web page', 'page web', 'site internet', 'site web', 'url', 'doc', 'docx', 'odt', 'ppt', 'pptx', 'odp', 'mp4', 'mp3', 'tif', 'tiff', 'dwg', 'dxf', '7z', '7-zip', 'rar', 'esri rest', 'api', 'odata', 'google sheets'];

export function normFormat(r) {
  let f = String(r.format || '').toLowerCase().trim();
  const path = (() => { try { return new URL(r.url).pathname.toLowerCase(); } catch { return ''; } })();
  if (!f || f === 'other' || f === 'bin') {
    const m = path.match(/\.([a-z0-9]+(\.gz)?)$/); f = m ? m[1] : f;
  }
  if (f === 'csv' && path.endsWith('.csv.gz')) f = 'csv.gz';
  if (f === 'excel' || f === 'xlsm') f = 'xlsx';
  if (f === 'json-ld' || f === 'jsonld') f = 'json';
  if (/geo\s*json/.test(f)) f = 'geojson';
  if (/shape|shp/.test(f)) f = 'shp';
  return f;
}

export function serviceOf(r) {
  const url = r.url || ''; const f = String(r.format || '').toLowerCase();
  if (/service=wms/i.test(url) || /\bwms\b/.test(f)) {
    try {
      const u = new URL(url); const p = new URLSearchParams([...u.searchParams].map(([k, v]) => [k.toLowerCase(), v]));
      return { kind: 'wms', base: `${u.origin}${u.pathname}`, layers: p.get('layers') || null, capabilities: `${u.origin}${u.pathname}?SERVICE=WMS&REQUEST=GetCapabilities` };
    } catch { return { kind: 'wms', url: null, problem: 'Adresse de service WMS invalide.' }; }
  }
  if (/\/(FeatureServer|MapServer)\/\d+\/?$/i.test(url) || f.includes('arcgis')) {
    const base = url.replace(/\/?$/, '').replace(/\/query$/i, '');
    if (/\/\d+$/.test(base)) return { kind: 'arcgis', url: `${base}/query?where=1%3D1&outFields=*&f=geojson&resultRecordCount=5000` };
    return { kind: 'arcgis', url: null, problem: 'Service ArcGIS sans couche précise : impossible de choisir automatiquement les données.' };
  }
  if (/service=wfs/i.test(url) || /wfs/.test(f)) {
    try {
      const u = new URL(url); const p = new URLSearchParams([...u.searchParams].map(([k, v]) => [k.toLowerCase(), v]));
      const type = p.get('typename') || p.get('typenames') || p.get('layers');
      if (!type) return { kind: 'wfs', url: null, capabilities: `${u.origin}${u.pathname}?SERVICE=WFS&REQUEST=GetCapabilities` };
      const q = new URLSearchParams({ service: 'WFS', version: '2.0.0', request: 'GetFeature', typeNames: type, outputFormat: 'application/json', srsName: 'EPSG:4326' });
      return { kind: 'wfs', url: `${u.origin}${u.pathname}?${q}` };
    } catch { return { kind: 'wfs', url: null, problem: 'Adresse de service WFS invalide.' }; }
  }
  return null;
}

export function describeResource(r) {
  const ex = r.extras || {};
  const format = normFormat(r);
  let host = ''; try { host = new URL(r.url).hostname; } catch { /* */ }
  const size = r.filesize || ex['analysis:content-length'] || ex['check:headers:content-length'] || null;
  const corsHeader = ex['check:cors:allow-origin'];
  const cors = corsHeader === '*' || CORS_FRIENDLY_HOSTS.includes(host) ? 'open' : corsHeader ? 'restricted' : 'unknown';
  const tabularReady = !!ex['analysis:parsing:parsing_table'] && !ex['analysis:parsing:error'];
  return {
    id: r.id, title: r.title || '(sans titre)', type: r.type, url: r.url, latest: r.latest, host, format, declaredFormat: r.format,
    mime: r.mime || ex['analysis:mime-type'] || null, size: size ? Number(size) : null,
    available: ex['check:available'], httpStatus: ex['check:status'], checkedAt: ex['check:date'],
    cors, corsHeader, tabularReady, tabularError: ex['analysis:parsing:error'] || null,
    lastModified: r.last_modified, created: r.created_at, description: r.description, schema: r.schema?.name || null,
    service: serviceOf(r), preview: r.preview_url, checksum: r.checksum?.value || ex['analysis:checksum'] || null,
  };
}

// Plan de lecture. Renvoie { strategy, reasons[], fallback? }.
// strategies : direct | tabular | service | wms | preview | link | none
export function planAccess(d) {
  const reasons = [];
  if (d.available === false) reasons.push(`Lors du dernier contrôle de data.gouv.fr${d.checkedAt ? ` (${new Date(d.checkedAt).toLocaleDateString('fr-FR')})` : ''}, la ressource était indisponible${d.httpStatus ? ` (HTTP ${d.httpStatus})` : ''}.`);
  if (d.service?.kind === 'wms') return { strategy: 'wms', reasons: [...reasons, 'Service cartographique WMS : affiché comme couche sur la carte.'] };
  if (d.service) {
    if (!d.service.url && !d.service.capabilities) return { strategy: d.tabularReady ? 'tabular' : 'link', code: 'service_unusable', reasons: [d.service.problem] };
    if (d.cors === 'restricted') return { strategy: 'link', code: 'cors', reasons: ['Le service géographique n\'autorise pas la lecture depuis un autre site (CORS) : consultez-le chez le producteur.'] };
    return { strategy: 'service', reasons: [...reasons, `Service ${d.service.kind === 'arcgis' ? 'ArcGIS' : 'WFS'} interrogé en GeoJSON.`] };
  }
  if (PREVIEW[d.format] || /^image\//.test(d.mime || '') || d.mime === 'application/pdf') return { strategy: 'preview', kind: PREVIEW[d.format] || (d.mime === 'application/pdf' ? 'pdf' : 'image'), reasons: ['Document affiché en aperçu (ce n\'est pas un tableau de données).'] };
  const supported = FILE_FORMATS.includes(d.format) || /csv|json|excel|spreadsheet|parquet|zip|gzip|geo\+json|xml|kml|gpx|sqlite|geopackage/.test(d.mime || '') || !d.format;
  if (!supported) {
    if (d.tabularReady) return { strategy: 'tabular', reasons: [...reasons, 'Format converti en tableau par l\'API tabulaire de data.gouv.fr.'] };
    if (d.type === 'api' || LINK_ONLY.includes(d.format)) return { strategy: 'link', code: 'not_data', reasons: [...reasons, d.type === 'api' ? 'Cette ressource est une API ou un service en ligne : elle se consulte chez le producteur.' : `Ressource « ${d.declaredFormat || d.format} » : ce n'est pas un fichier de données ; elle s'ouvre chez le producteur.`] };
    // format inconnu : on tente quand même, le contenu réel décidera
    reasons.push(`Format déclaré « ${d.declaredFormat || d.format} » inhabituel : le contenu du fichier sera examiné.`);
  }
  if (d.cors !== 'restricted') {
    reasons.push(d.cors === 'open' ? 'Fichier lu directement et en entier depuis le navigateur.' : 'Autorisation de lecture inconnue : tentative de lecture directe.');
    return { strategy: 'direct', reasons, fallback: d.tabularReady ? 'tabular' : null };
  }
  if (d.tabularReady) return { strategy: 'tabular', reasons: [...reasons, 'Le serveur d\'origine n\'autorise pas la lecture directe : les données complètes sont lues via l\'API tabulaire de data.gouv.fr.'] };
  return { strategy: 'none', code: 'cors', reasons: [...reasons, 'Le serveur qui héberge ce fichier n\'autorise pas sa lecture depuis un autre site (règle CORS), et l\'API tabulaire de data.gouv.fr ne l\'a pas converti. Téléchargez-le puis ouvrez-le avec « Analyser le fichier téléchargé ».'] };
}

export function strategyLabel(s) {
  return ({ direct: 'Lecture directe', tabular: 'API tabulaire', service: 'Service géographique', wms: 'Couche cartographique', preview: 'Aperçu du document', link: 'Lien externe', none: 'Après téléchargement' })[s] || s;
}

// Ordre d'affichage : ressources principales et exploitables d'abord.
export function sortResources(list) {
  const score = d => { const st = planAccess(d).strategy; return (d.type === 'main' ? 0 : d.type === 'update' ? 1 : 3) + (st === 'none' || st === 'link' ? 6 : st === 'preview' ? 4 : 0); };
  return list.slice().sort((a, b) => score(a) - score(b) || new Date(b.lastModified || 0) - new Date(a.lastModified || 0));
}
