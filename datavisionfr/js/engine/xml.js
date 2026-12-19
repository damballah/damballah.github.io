// Mini-analyseur XML (le Web Worker n'a pas de DOMParser) + lecteurs KML, GPX, XML tabulaire, ODS, capacités WFS/WMS.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENT[e] ?? m;
  });
}

// Arbre : { name (sans préfixe d'espace de noms), qname, attrs, children[], text }
export function parseXml(src) {
  const root = { name: '#root', qname: '#root', attrs: {}, children: [], text: '' };
  const stack = [root]; let i = 0; const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { appendText(stack[stack.length - 1], src.slice(i)); break; }
    if (lt > i) appendText(stack[stack.length - 1], src.slice(i, lt));
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt + 9); const t = src.slice(lt + 9, e < 0 ? n : e); stack[stack.length - 1].text += t; i = e < 0 ? n : e + 3; continue; }
    if (src[lt + 1] === '?' || src[lt + 1] === '!') { const e = src.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
    const gt = findTagEnd(src, lt);
    const raw = src.slice(lt + 1, gt);
    i = gt + 1;
    if (raw[0] === '/') { const nm = raw.slice(1).trim(); while (stack.length > 1) { const top = stack.pop(); if (top.qname === nm) break; } continue; }
    const selfClose = raw.endsWith('/');
    const body = selfClose ? raw.slice(0, -1) : raw;
    const m = body.match(/^([^\s/>]+)/); if (!m) continue;
    const qname = m[1];
    const el = { name: qname.includes(':') ? qname.split(':').pop() : qname, qname, attrs: parseAttrs(body.slice(qname.length)), children: [], text: '' };
    stack[stack.length - 1].children.push(el);
    if (!selfClose) stack.push(el);
  }
  return root;
}
function findTagEnd(s, from) {
  let q = null;
  for (let k = from + 1; k < s.length; k++) { const c = s[k]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') return k; }
  return s.length - 1;
}
function parseAttrs(s) {
  const out = {}; const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g; let m;
  while ((m = re.exec(s))) { const k = m[1].includes(':') && !m[1].startsWith('xmlns') ? m[1].split(':').pop() : m[1]; out[k] = decodeEntities(m[3] ?? m[4]); }
  return out;
}
function appendText(el, t) { if (t.trim()) el.text += decodeEntities(t); }

export const kids = (el, name) => el.children.filter(c => c.name === name);
export const kid = (el, name) => el.children.find(c => c.name === name);
export function textOf(el) { if (!el) return ''; return (el.text + el.children.map(textOf).join(' ')).trim(); }
export function* walk(el) { yield el; for (const c of el.children) yield* walk(c); }
function findAll(el, name) { const out = []; for (const x of walk(el)) if (x.name === name) out.push(x); return out; }

// ---------- KML ----------
const kmlCoords = s => s.trim().split(/\s+/).map(t => t.split(',').slice(0, 2).map(Number)).filter(p => p.length === 2 && p.every(Number.isFinite));
function kmlGeometry(el) {
  const geoms = [];
  for (const c of el.children) {
    if (c.name === 'Point') { const p = kmlCoords(textOf(kid(c, 'coordinates')))[0]; if (p) geoms.push({ type: 'Point', coordinates: p }); }
    else if (c.name === 'LineString') geoms.push({ type: 'LineString', coordinates: kmlCoords(textOf(kid(c, 'coordinates'))) });
    else if (c.name === 'Polygon') {
      const ring = b => kmlCoords(textOf(kid(kid(b, 'LinearRing') || b, 'coordinates')));
      const outer = kid(c, 'outerBoundaryIs'); const inner = kids(c, 'innerBoundaryIs');
      if (outer) geoms.push({ type: 'Polygon', coordinates: [ring(outer), ...inner.map(ring)] });
    } else if (c.name === 'MultiGeometry') { const g = kmlGeometry(c); if (g) geoms.push(g); }
  }
  if (!geoms.length) return null;
  if (geoms.length === 1) return geoms[0];
  return { type: 'GeometryCollection', geometries: geoms };
}
export function kmlToGeojson(text) {
  const doc = parseXml(text);
  const feats = [];
  for (const pm of findAll(doc, 'Placemark')) {
    const props = {};
    const nm = kid(pm, 'name'); if (nm) props.nom = textOf(nm);
    const ds = kid(pm, 'description'); if (ds) props.description = textOf(ds).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const ext = kid(pm, 'ExtendedData');
    if (ext) {
      for (const d of findAll(ext, 'Data')) props[d.attrs.name || 'donnee'] = textOf(kid(d, 'value'));
      for (const d of findAll(ext, 'SimpleData')) props[d.attrs.name || 'donnee'] = textOf(d);
    }
    feats.push({ type: 'Feature', properties: props, geometry: kmlGeometry(pm) });
  }
  return { type: 'FeatureCollection', features: feats };
}

// ---------- GPX ----------
export function gpxToGeojson(text) {
  const doc = parseXml(text); const feats = [];
  const pt = p => [Number(p.attrs.lon), Number(p.attrs.lat)];
  const props = (el, type) => { const o = { type }; for (const k of ['name', 'desc', 'ele', 'time', 'cmt', 'sym']) { const c = kid(el, k); if (c) o[k === 'name' ? 'nom' : k] = textOf(c); } return o; };
  for (const w of findAll(doc, 'wpt')) feats.push({ type: 'Feature', properties: props(w, 'point'), geometry: { type: 'Point', coordinates: pt(w) } });
  for (const t of findAll(doc, 'trk')) {
    const segs = kids(t, 'trkseg').map(s => kids(s, 'trkpt').map(pt));
    feats.push({ type: 'Feature', properties: props(t, 'trace'), geometry: segs.length === 1 ? { type: 'LineString', coordinates: segs[0] } : { type: 'MultiLineString', coordinates: segs } });
  }
  for (const r of findAll(doc, 'rte')) feats.push({ type: 'Feature', properties: props(r, 'itinéraire'), geometry: { type: 'LineString', coordinates: kids(r, 'rtept').map(pt) } });
  return { type: 'FeatureCollection', features: feats };
}

// ---------- XML générique → tableau ----------
// On cherche l'élément le plus répété dont les enfants sont des feuilles : chaque occurrence devient une ligne.
export function xmlToRecords(text) {
  const doc = parseXml(text);
  const stats = new Map();
  for (const el of walk(doc)) {
    if (el === doc || !el.children.length) continue;
    const leafy = el.children.filter(c => !c.children.length || c.children.every(g => !g.children.length)).length / el.children.length;
    if (leafy < 0.6) continue;
    const s = stats.get(el.qname) || { count: 0, name: el.qname }; s.count++; stats.set(el.qname, s);
  }
  const best = [...stats.values()].sort((a, b) => b.count - a.count)[0];
  if (!best || best.count < 2) return null;
  const recs = [];
  for (const el of walk(doc)) {
    if (el.qname !== best.name) continue;
    const o = {};
    for (const [k, v] of Object.entries(el.attrs)) if (!k.startsWith('xmlns')) o['@' + k] = v;
    for (const c of el.children) {
      if (!c.children.length) o[c.name] = c.text.trim() || Object.values(c.attrs)[0] || null;
      else for (const g of c.children) o[`${c.name}.${g.name}`] = g.text.trim();
    }
    recs.push(o);
  }
  return { element: best.name, records: recs };
}

// ---------- Capacités WFS / WMS ----------
export function wfsTypeNames(text) { const d = parseXml(text); return findAll(d, 'FeatureType').map(f => ({ name: textOf(kid(f, 'Name')), title: textOf(kid(f, 'Title')) })).filter(x => x.name); }
export function wmsLayers(text) {
  const d = parseXml(text);
  return findAll(d, 'Layer').map(l => {
    const g = kid(l, 'EX_GeographicBoundingBox'); const ll = kid(l, 'LatLonBoundingBox');
    let bbox = null;
    if (g) bbox = ['westBoundLongitude', 'southBoundLatitude', 'eastBoundLongitude', 'northBoundLatitude'].map(k => Number(textOf(kid(g, k))));
    else if (ll) bbox = ['minx', 'miny', 'maxx', 'maxy'].map(k => Number(ll.attrs[k]));
    if (bbox && bbox.some(x => !Number.isFinite(x))) bbox = null;
    return { name: textOf(kid(l, 'Name')), title: textOf(kid(l, 'Title')), bbox };
  }).filter(x => x.name);
}

// ---------- Tableur OpenDocument (.ods) ----------
export function odsSheets(contentXml) {
  const doc = parseXml(contentXml); const sheets = [];
  for (const t of findAll(doc, 'table')) {
    if (!t.qname.startsWith('table:')) continue;
    const rows = []; let emptyRun = 0;
    for (const r of findAll(t, 'table-row')) {
      const rep = Math.min(Number(r.attrs['number-rows-repeated'] || 1), 100000);
      const cells = [];
      for (const c of r.children) {
        if (c.name !== 'table-cell' && c.name !== 'covered-table-cell') continue;
        const crep = Math.min(Number(c.attrs['number-columns-repeated'] || 1), 2000);
        const type = c.attrs['value-type'];
        let v = null;
        if (type === 'float' || type === 'percentage' || type === 'currency') v = Number(c.attrs.value);
        else if (type === 'date') v = c.attrs['date-value'] || null;
        else if (type === 'boolean') v = c.attrs['boolean-value'];
        else { const ps = kids(c, 'p'); v = ps.length ? ps.map(textOf).join('\n') : null; }
        for (let k = 0; k < crep; k++) cells.push(v);
      }
      while (cells.length && (cells[cells.length - 1] === null || cells[cells.length - 1] === '')) cells.pop();
      if (!cells.length) { emptyRun += rep; continue; }
      for (let k = 0; k < emptyRun; k++) rows.push([]);
      emptyRun = 0;
      for (let k = 0; k < rep; k++) rows.push(cells);
    }
    sheets.push({ sheet: t.attrs.name || `Feuille ${sheets.length + 1}`, data: rows });
  }
  return sheets;
}
