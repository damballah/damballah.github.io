// Carte interactive de France (MapLibre GL) : choroplèthes, points (regroupés), géométries.
import { BASEMAPS } from '../config.js';
import { esc, fmtNum, h } from '../util.js';
import { SEQ, palette, themeName, cssVar } from './charts.js';
import { drawBrandHeader, drawSourceFooter } from '../brand.js';

const geoCache = {};
export async function loadLevelGeo(level) {
  const file = level === 'reg' ? 'regions' : 'departements';
  if (!geoCache[file]) geoCache[file] = fetch(`data/geo/${file}.geojson`).then(r => r.json());
  return geoCache[file];
}

const DOM = [
  { name: 'Métropole', bounds: [[-5.3, 41.3], [9.7, 51.2]] },
  { name: 'Guadeloupe', bounds: [[-61.85, 15.8], [-60.95, 16.55]] },
  { name: 'Martinique', bounds: [[-61.25, 14.38], [-60.8, 14.9]] },
  { name: 'Guyane', bounds: [[-54.6, 2.1], [-51.6, 5.8]] },
  { name: 'La Réunion', bounds: [[55.2, -21.4], [55.85, -20.85]] },
  { name: 'Mayotte', bounds: [[44.95, -13.05], [45.32, -12.62]] },
];

const css = v => cssVar(v);

// Fond de secours (si le fond de carte distant est indisponible) : contours des départements embarqués.
function blankStyle() {
  return {
    version: 8,
    sources: { 'dv-base': { type: 'geojson', data: new URL('data/geo/departements.geojson', location.href).href } },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': css('--surface-2') } },
      { id: 'dv-base-fill', type: 'fill', source: 'dv-base', paint: { 'fill-color': css('--surface'), 'fill-opacity': 0.9 } },
      { id: 'dv-base-line', type: 'line', source: 'dv-base', paint: { 'line-color': css('--axis'), 'line-width': 0.6 } },
    ],
  };
}

export function quantileBreaks(values, k = 7) {
  const v = values.filter(x => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return [];
  const br = [];
  for (let i = 1; i < k; i++) br.push(v[Math.floor(i * v.length / k)]);
  return [...new Set(br)].filter(b => b > v[0]);
}

export function createMap(el, opts = {}) {
  if (!window.maplibregl) { el.innerHTML = '<div class="notice bad">Bibliothèque cartographique indisponible.</div>'; return null; }
  el.innerHTML = '';
  const mapDiv = h('<div class="map" role="region" aria-label="Carte interactive"></div>');
  el.append(mapDiv);
  const map = new window.maplibregl.Map({
    container: mapDiv, style: BASEMAPS[themeName()], center: [2.4, 46.5], zoom: 4.4, minZoom: 1.5,
    canvasContextAttributes: { preserveDrawingBuffer: true }, attributionControl: { compact: true }, cooperativeGestures: !!opts.cooperative,
  });
  map.addControl(new window.maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.fitBounds(DOM[0].bounds, { padding: 10, duration: 0 });
  let usedFallback = false;
  const ready = new Promise(resolve => {
    let done = false;
    const ok = () => { if (!done) { done = true; resolve(); } };
    map.once('load', ok);
    const fallback = () => { if (done || usedFallback) return; usedFallback = true; map.setStyle(blankStyle()); map.once('styledata', () => { ok(); }); };
    setTimeout(() => { if (!map.isStyleLoaded()) fallback(); }, 7000);
    map.on('error', e => { if (!done && /style|Failed to fetch|NetworkError/i.test(String(e?.error?.message || e?.error || ''))) fallback(); });
  });
  if (opts.domJump !== false) {
    const jump = h('<div class="domjump" aria-label="Aller vers un territoire"></div>');
    for (const d of DOM) { const b = h(`<button type="button">${esc(d.name)}</button>`); b.onclick = () => map.fitBounds(d.bounds, { padding: 20 }); jump.append(b); }
    el.append(jump);
  }
  const legend = h('<div class="maplegend" hidden></div>'); el.append(legend);
  let legendSpec = null; // { title, ramp?, min?, max?, note }
  // bulle de survol (suit la souris) et fiche épinglée au clic (reste ouverte, défilable, se ferme avec ✕ ou un clic ailleurs)
  const popup = new window.maplibregl.Popup({ closeButton: false, closeOnClick: false, maxWidth: '280px', className: 'dv-hover' });
  const pinned = new window.maplibregl.Popup({ closeButton: true, closeOnClick: true, closeOnMove: false, focusAfterOpen: false, maxWidth: '360px', className: 'dv-pinned' });
  pinned.on('open', () => popup.remove());
  const layers = new Set(); const sources = new Set(); const handlers = [];

  function clear() {
    for (const [ev, layer, fn] of handlers) map.off(ev, layer, fn);
    handlers.length = 0;
    if (map.style) { // la carte a pu être détruite entre-temps (changement de page rapide)
      for (const l of layers) if (map.getLayer(l)) map.removeLayer(l);
      for (const s of sources) if (map.getSource(s)) map.removeSource(s);
    }
    layers.clear(); sources.clear(); legend.hidden = true; legendSpec = null; popup.remove(); pinned.remove();
  }
  function on(ev, layer, fn) { map.on(ev, layer, fn); handlers.push([ev, layer, fn]); }
  function addLayer(def, before) { map.addLayer(def, before); layers.add(def.id); }
  function addSource(id, def) { map.addSource(id, def); sources.add(id); }
  // Fond de carte allégé sous les données : routes, voies ferrées, bâtiments, points d'intérêt et noms secondaires
  // sont masqués ; les noms de lieux restent au-dessus des couleurs, avec un contour net pour rester lisibles.
  const KEEP_LABEL = /^label_(city|city_capital|town|country)/; // villes et pays seulement (pas de noms de régions : ils doublent nos limites)
  const HIDE_LINE = /road|highway|transport|rail|tunnel|bridge|path|aeroway|pier|boundary_3|boundary_disputed/i;
  const HIDE_FILL = /building|landuse|landcover|aeroway|road_area|park/i;
  let simplified = false;
  function simplifyBasemap() {
    const style = map.getStyle(); if (!style?.layers) return;
    const text = css('--text'), halo = css('--surface');
    for (const l of style.layers) {
      if (l.id.startsWith('dv-')) continue;
      try {
        if (l.type === 'symbol') {
          if (!KEEP_LABEL.test(l.id)) { map.setLayoutProperty(l.id, 'visibility', 'none'); continue; }
          // noms en français quand la tuile les fournit
          map.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:fr'], ['get', 'name']]);
          map.setPaintProperty(l.id, 'text-color', text);
          map.setPaintProperty(l.id, 'text-halo-color', halo);
          map.setPaintProperty(l.id, 'text-halo-width', 2);
          map.setPaintProperty(l.id, 'text-halo-blur', 0);
        } else if ((l.type === 'line' && HIDE_LINE.test(l.id)) || ((l.type === 'fill' || l.type === 'fill-extrusion') && HIDE_FILL.test(l.id))) {
          map.setLayoutProperty(l.id, 'visibility', 'none');
        }
      } catch { /* couche sans ces propriétés */ }
    }
    simplified = true;
  }
  map.on('style.load', () => { simplified = false; simplifyBasemap(); });
  const firstSymbol = () => { if (!simplified) simplifyBasemap(); return map.getStyle().layers.find(l => l.type === 'symbol' && !l.id.startsWith('dv-') && map.getLayoutProperty(l.id, 'visibility') !== 'none')?.id; };

  // breaks / range : classes et bornes imposées (animation : la même légende pour toutes les années).
  // fast : simple mise à jour des valeurs si la couche existe déjà (pas de clignotement).
  async function choropleth({ level, data, title, onClick, selected = [], rowsLabel = 'ligne(s)', breaks: fixed, range, caption = '', fast = false }) {
    await ready;
    const pal = SEQ.map((c, i) => css(`--seq-${i + 1}`) || c);
    const vals = data.map(d => d.value);
    const breaks = fixed || quantileBreaks(vals);
    if (fast && level !== 'com' && map.getSource('dv-zone')) {
      const colorF = v => { if (!Number.isFinite(v)) return null; let i = 0; while (i < breaks.length && v >= breaks[i]) i++; return pal[Math.min(pal.length - 1, Math.round(i * (pal.length - 1) / Math.max(1, breaks.length)))]; };
      const byC = new Map(data.map(d => [d.code, d]));
      const gj = await loadLevelGeo(level);
      map.getSource('dv-zone').setData({ type: 'FeatureCollection', features: gj.features.map(f => { const d = byC.get(f.properties.code); return { ...f, properties: { code: f.properties.code, nom: f.properties.nom, value: d ? d.value : null, rows: d ? d.rows : 0, color: d ? colorF(d.value) : null, sel: selected.includes(f.properties.code) ? 1 : 0 } }; }) });
      const cap = legend.querySelector('.cap'); if (cap) cap.textContent = caption;
      if (legendSpec) legendSpec.title = caption ? `${title} — ${caption}` : title;
      return;
    }
    clear();
    const colorFor = v => { if (!Number.isFinite(v)) return null; let i = 0; while (i < breaks.length && v >= breaks[i]) i++; return pal[Math.min(pal.length - 1, Math.round(i * (pal.length - 1) / Math.max(1, breaks.length)))]; };
    const byCode = new Map(data.map(d => [d.code, d]));
    if (level === 'com') {
      const fc = { type: 'FeatureCollection', features: data.filter(d => d.lat !== undefined).map(d => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [d.lon, d.lat] }, properties: { code: d.code, label: d.label, value: d.value, rows: d.rows, color: colorFor(d.value) || '#999' } })) };
      addSource('dv-com', { type: 'geojson', data: fc });
      addLayer({ id: 'dv-com', type: 'circle', source: 'dv-com', paint: { 'circle-color': ['get', 'color'], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 2.5, 8, 5, 12, 9], 'circle-stroke-width': 0.6, 'circle-stroke-color': css('--surface') } });
      hover('dv-com', p => `<b>${esc(p.label)}</b> <span class="mono">${esc(p.code)}</span><br>${esc(title)} : <b>${fmtNum(+p.value)}</b>${rowsLabel ? `<br><span class="muted">${fmtNum(+p.rows)} ${rowsLabel}</span>` : ''}`);
      if (onClick) on('click', 'dv-com', e => onClick(e.features[0].properties.code, e.features[0].properties.label));
    } else {
      const gj = await loadLevelGeo(level);
      const fc = { type: 'FeatureCollection', features: gj.features.map(f => { const d = byCode.get(f.properties.code); return { ...f, properties: { code: f.properties.code, nom: f.properties.nom, value: d ? d.value : null, rows: d ? d.rows : 0, color: d ? colorFor(d.value) : null, sel: selected.includes(f.properties.code) ? 1 : 0 } }; }) };
      addSource('dv-zone', { type: 'geojson', data: fc, promoteId: 'code' });
      const before = firstSymbol();
      addLayer({ id: 'dv-fill', type: 'fill', source: 'dv-zone', paint: { 'fill-color': ['coalesce', ['get', 'color'], css('--surface-2')], 'fill-opacity': ['case', ['==', ['get', 'color'], null], 0.6, 1] } }, before);
      addLayer({ id: 'dv-line', type: 'line', source: 'dv-zone', paint: { 'line-color': css('--surface'), 'line-width': ['case', ['boolean', ['feature-state', 'hover'], false], 2.5, 0.8] } }, before);
      addLayer({ id: 'dv-sel', type: 'line', source: 'dv-zone', filter: ['==', ['get', 'sel'], 1], paint: { 'line-color': css('--text'), 'line-width': 2.5 } }, before);
      let hovered = null;
      on('mousemove', 'dv-fill', e => { const id = e.features[0].id; if (hovered !== null && hovered !== id) map.setFeatureState({ source: 'dv-zone', id: hovered }, { hover: false }); hovered = id; map.setFeatureState({ source: 'dv-zone', id }, { hover: true }); });
      on('mouseleave', 'dv-fill', () => { if (hovered !== null) map.setFeatureState({ source: 'dv-zone', id: hovered }, { hover: false }); hovered = null; });
      hover('dv-fill', p => `<b>${esc(p.nom)}</b> <span class="mono">${esc(p.code)}</span><br>${p.value === null || p.value === 'null' || p.value === undefined ? '<span class="muted">Aucune donnée rapprochée</span>' : `${esc(title)} : <b>${fmtNum(+p.value)}</b>${rowsLabel ? `<br><span class="muted">${fmtNum(+p.rows)} ${rowsLabel}</span>` : ''}`}`);
      if (onClick) on('click', 'dv-fill', e => onClick(e.features[0].properties.code, e.features[0].properties.nom));
    }
    const mn = range ? range[0] : Math.min(...vals.filter(Number.isFinite)), mx = range ? range[1] : Math.max(...vals.filter(Number.isFinite));
    legend.innerHTML = `<div><b>${esc(title)}</b>${caption || fast ? ` <span class="cap" style="font-weight:700;color:var(--accent)">${esc(caption)}</span>` : ''}</div><div class="ramp">${pal.map(c => `<i style="background:${c}"></i>`).join('')}</div><div class="ends num"><span>${fmtNum(mn, { compact: true })}</span><span>${fmtNum(mx, { compact: true })}</span></div><div class="muted" style="margin-top:4px">Classes par quantiles${level !== 'com' ? ' · <span class="swatch" style="background:' + css('--surface-2') + ';border:1px solid var(--border)"></span> sans donnée' : ''}</div>`;
    legend.hidden = !data.length;
    legendSpec = data.length ? { title: caption ? `${title} — ${caption}` : title, ramp: pal, min: fmtNum(mn, { compact: true }), max: fmtNum(mx, { compact: true }), note: 'Classes par quantiles' } : null;
  }

  function hover(layer, html) {
    on('mouseenter', layer, () => { map.getCanvas().style.cursor = 'pointer'; });
    on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; popup.remove(); });
    on('mousemove', layer, e => { if (pinned.isOpen()) return; popup.setLngLat(e.lngLat).setHTML(html(e.features[0].properties)).addTo(map); });
  }

  async function points({ geojson, title, onPoint, valueLabel }) {
    await ready; clear();
    const pal = palette();
    addSource('dv-pts', { type: 'geojson', data: geojson, cluster: geojson.features.length > 2000, clusterRadius: 40, clusterMaxZoom: 13 });
    addLayer({ id: 'dv-clu', type: 'circle', source: 'dv-pts', filter: ['has', 'point_count'], paint: { 'circle-color': pal[0], 'circle-opacity': 0.75, 'circle-radius': ['step', ['get', 'point_count'], 12, 50, 16, 500, 22, 5000, 28], 'circle-stroke-width': 2, 'circle-stroke-color': css('--surface') } });
    addLayer({ id: 'dv-clu-n', type: 'symbol', source: 'dv-pts', filter: ['has', 'point_count'], layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-size': 11, 'text-font': ['Noto Sans Regular'] }, paint: { 'text-color': '#ffffff' } });
    addLayer({ id: 'dv-pt', type: 'circle', source: 'dv-pts', filter: ['!', ['has', 'point_count']], paint: { 'circle-color': pal[0], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 3, 10, 5, 14, 7], 'circle-stroke-width': 1, 'circle-stroke-color': css('--surface') } });
    on('click', 'dv-clu', async e => { const f = e.features[0]; const z = await map.getSource('dv-pts').getClusterExpansionZoom(f.properties.cluster_id); map.easeTo({ center: f.geometry.coordinates, zoom: z }); });
    on('mouseenter', 'dv-clu', () => { map.getCanvas().style.cursor = 'pointer'; });
    on('mouseleave', 'dv-clu', () => { map.getCanvas().style.cursor = ''; });
    hover('dv-pt', p => `${p.l ? `<b>${esc(p.l)}</b><br>` : ''}${p.v !== undefined ? `${esc(valueLabel || 'Valeur')} : <b>${fmtNum(+p.v)}</b><br>` : ''}<span class="muted">Ligne n° ${(+p.r + 1).toLocaleString('fr-FR')} — cliquez pour le détail</span>`);
    if (onPoint) on('click', 'dv-pt', e => onPoint(+e.features[0].properties.r, e.lngLat));
    legend.innerHTML = `<div><b>${esc(title)}</b></div><div class="muted">${fmtNum(geojson.features.length)} point(s) affiché(s)${geojson.features.length > 2000 ? ' · regroupés selon le zoom' : ''}</div>`;
    legend.hidden = false;
    legendSpec = { title, dot: pal[0], note: `${fmtNum(geojson.features.length)} point(s)` };
    fitTo(geojson);
  }

  async function features({ geojson, title, onPoint }) {
    await ready; clear();
    const pal = palette();
    addSource('dv-feat', { type: 'geojson', data: geojson });
    const before = firstSymbol();
    addLayer({ id: 'dv-ff', type: 'fill', source: 'dv-feat', filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], paint: { 'fill-color': pal[0], 'fill-opacity': 0.35 } }, before);
    addLayer({ id: 'dv-fl', type: 'line', source: 'dv-feat', filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon', 'LineString', 'MultiLineString'], true, false], paint: { 'line-color': pal[0], 'line-width': 1.5 } }, before);
    addLayer({ id: 'dv-fp', type: 'circle', source: 'dv-feat', filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false], paint: { 'circle-color': pal[0], 'circle-radius': 5, 'circle-stroke-width': 1, 'circle-stroke-color': css('--surface') } });
    for (const l of ['dv-ff', 'dv-fp', 'dv-fl']) {
      hover(l, p => `<span class="muted">Objet n° ${(+p.r + 1).toLocaleString('fr-FR')} — cliquez pour le détail</span>`);
      if (onPoint) on('click', l, e => onPoint(+e.features[0].properties.r, e.lngLat));
    }
    legend.innerHTML = `<div><b>${esc(title)}</b></div><div class="muted">${fmtNum(geojson.features.length)} objet(s)</div>`; legend.hidden = false;
    legendSpec = { title, note: `${fmtNum(geojson.features.length)} objet(s)` };
    fitTo(geojson);
  }

  function fitTo(gj) {
    // si la grande majorité des objets est en métropole, on cadre la métropole (les DROM restent accessibles par les boutons)
    const pts = [];
    const walk = x => { if (typeof x[0] === 'number') { if (Math.abs(x[0]) <= 180 && Math.abs(x[1]) <= 90) pts.push(x); } else x.forEach(walk); };
    for (const f of gj.features.slice(0, 20000)) if (f.geometry) walk(f.geometry.coordinates);
    if (!pts.length) return;
    const metro = pts.filter(([x, y]) => x > -5.6 && x < 9.8 && y > 41.2 && y < 51.2);
    const use = metro.length >= 0.8 * pts.length ? metro : pts;
    let a = 180, b = 90, c = -180, d = -90;
    for (const [x, y] of use) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
    map.fitBounds([[a, b], [c, d]], { padding: 40, maxZoom: 13, duration: 600 });
  }

  // Export PNG : l'image est copiée juste après un rendu complet, puis composée avec titre, légende et source.
  async function exportPng({ title = '', source = '', brand = true } = {}) {
    await ready;
    await new Promise(res => { if (map.loaded()) res(); else map.once('idle', res); setTimeout(res, 6000); });
    const shot = await new Promise(res => { map.once('render', () => { const c = map.getCanvas(); const o = document.createElement('canvas'); o.width = c.width; o.height = c.height; o.getContext('2d').drawImage(c, 0, 0); res(o); }); map.triggerRepaint(); });
    const dpr = shot.width / map.getCanvas().clientWidth || 1;
    const pad = 16 * dpr, head = brand ? 64 * dpr : 0, foot = 30 * dpr;
    const out = document.createElement('canvas'); out.width = shot.width; out.height = shot.height + head + foot;
    const g = out.getContext('2d');
    const font = getComputedStyle(document.body).fontFamily;
    g.fillStyle = css('--surface'); g.fillRect(0, 0, out.width, out.height);
    if (brand) await drawBrandHeader(g, { x: pad, y: 8 * dpr, h: head - 12 * dpr, width: out.width - 2 * pad, dpr, font, title, color: css('--text'), muted: css('--text-2') });
    g.drawImage(shot, 0, head);
    if (legendSpec) {
      const L = legendSpec; const w = 230 * dpr, hgt = (L.ramp ? 70 : 48) * dpr; const x = pad, y = head + shot.height - hgt - pad;
      g.fillStyle = css('--surface'); g.globalAlpha = 0.94; g.fillRect(x, y, w, hgt); g.globalAlpha = 1;
      g.strokeStyle = css('--border-strong'); g.lineWidth = dpr; g.strokeRect(x, y, w, hgt);
      g.fillStyle = css('--text'); g.font = `600 ${12 * dpr}px ${font}`; g.textBaseline = 'top'; g.fillText(L.title, x + 10 * dpr, y + 8 * dpr, w - 20 * dpr);
      let yy = y + 28 * dpr;
      if (L.ramp) {
        const sw = (w - 20 * dpr) / L.ramp.length;
        L.ramp.forEach((c, i) => { g.fillStyle = c; g.fillRect(x + 10 * dpr + i * sw, yy, sw, 10 * dpr); });
        g.fillStyle = css('--text-2'); g.font = `${11 * dpr}px ${font}`; yy += 14 * dpr;
        g.fillText(L.min, x + 10 * dpr, yy); const mw = g.measureText(L.max).width; g.fillText(L.max, x + w - 10 * dpr - mw, yy);
        yy += 15 * dpr;
      } else if (L.dot) { g.fillStyle = L.dot; g.beginPath(); g.arc(x + 15 * dpr, yy + 6 * dpr, 5 * dpr, 0, 7); g.fill(); }
      g.fillStyle = css('--text-2'); g.font = `${11 * dpr}px ${font}`; g.fillText(L.note || '', x + (L.dot && !L.ramp ? 26 : 10) * dpr, yy);
    }
    drawSourceFooter(g, { x: pad, y: head + shot.height, h: foot, width: out.width - 2 * pad, dpr, font, color: css('--text-2'), text: `${source ? source + ' · ' : ''}Fond : © OpenStreetMap, OpenFreeMap` });
    return new Promise(res => out.toBlob(res, 'image/png'));
  }

  function showPopup(lngLat, html) { popup.remove(); pinned.setLngLat(lngLat).setHTML(html).addTo(map); }

  // Couche d'un service WMS, demandée tuile par tuile au serveur du producteur.
  async function wms(base, layer, { version = '1.3.0', format = 'image/png', opacity = 0.85 } = {}) {
    await ready; clear();
    const q = new URLSearchParams({ SERVICE: 'WMS', VERSION: version, REQUEST: 'GetMap', LAYERS: layer, STYLES: '', FORMAT: format, TRANSPARENT: 'true', WIDTH: '256', HEIGHT: '256', [version === '1.3.0' ? 'CRS' : 'SRS']: 'EPSG:3857' });
    const url = `${base}?${q}&BBOX={bbox-epsg-3857}`;
    addSource('dv-wms', { type: 'raster', tiles: [url], tileSize: 256 });
    addLayer({ id: 'dv-wms', type: 'raster', source: 'dv-wms', paint: { 'raster-opacity': opacity } }, firstSymbol());
    return url;
  }

  return {
    map, ready, choropleth, points, features, wms, clear, showPopup, isFallback: () => usedFallback,
    exportPng,
    destroy: () => { try { map.remove(); } catch { /* */ } },
  };
}
