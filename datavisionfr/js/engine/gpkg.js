// GeoPackage et bases SQLite : lecture avec sql.js (SQLite compilé en WebAssembly), chargé seulement si besoin.
import { parseGpkgGeometry, parseWkb } from './wkb.js';
import { lambert93ToWgs84 } from './georef.js';

let SQL = null;
async function sqlite() {
  if (!SQL) {
    const { initSqlJs } = await import('../../vendor/dv-sql.js');
    SQL = await initSqlJs({ locateFile: f => new URL(`../../vendor/${f}`, import.meta.url).href });
  }
  return SQL;
}

function mapCoords(c, fn) { return typeof c[0] === 'number' ? fn(c) : c.map(x => mapCoords(x, fn)); }
function reproject(g, fn) {
  if (!g) return g;
  if (g.type === 'GeometryCollection') return { ...g, geometries: g.geometries.map(x => reproject(x, fn)) };
  return { ...g, coordinates: mapCoords(g.coordinates, fn) };
}

// Renvoie { tables:[{name, kind, rows}], headers, rows (itérable), meta }
export async function readSqlite(bytes, wanted, meta) {
  const S = await sqlite();
  const db = new S.Database(bytes);
  try {
    const q = (sql, p) => { const r = db.exec(sql, p); return r.length ? r[0] : { columns: [], values: [] }; };
    const isGpkg = q("SELECT name FROM sqlite_master WHERE type='table' AND name='gpkg_contents'").values.length > 0;
    let tables;
    if (isGpkg) {
      tables = q('SELECT table_name, data_type FROM gpkg_contents').values.map(([name, kind]) => ({ name, kind }));
      meta.format = 'geopackage';
    } else {
      tables = q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").values.map(([name]) => ({ name, kind: 'table' }));
      meta.format = 'sqlite';
    }
    for (const t of tables) t.rows = q(`SELECT COUNT(*) FROM "${t.name.replace(/"/g, '""')}"`).values[0][0];
    if (!tables.length) throw new Error('Base vide.');
    meta.sheets = tables.map(t => ({ name: t.name, rows: t.rows }));
    const pick = (wanted && tables.find(t => t.name === wanted)) || tables.filter(t => t.kind === 'features').sort((a, b) => b.rows - a.rows)[0] || tables.sort((a, b) => b.rows - a.rows)[0];
    meta.sheet = pick.name;
    if (tables.length > 1) meta.notes.push(`Base de ${tables.length} tables : « ${pick.name} » analysée (modifiable).`);
    let geomCol = null; let conv = null;
    if (isGpkg && pick.kind === 'features') {
      const g = q('SELECT column_name, srs_id FROM gpkg_geometry_columns WHERE table_name = ?', [pick.name]).values[0];
      if (g) {
        geomCol = g[0];
        const srs = g[1];
        if (srs === 2154) { conv = ([x, y]) => { const p = lambert93ToWgs84(x, y); return [p.lon, p.lat]; }; meta.notes.push('Coordonnées Lambert 93 (EPSG:2154) converties en WGS84.'); }
        else if (srs !== 4326 && srs !== 4171 && srs !== 0 && srs !== -1) { meta.notes.push(`Système de coordonnées EPSG:${srs} non pris en charge : géométries non affichées.`); meta.badProjection = true; }
      }
    }
    const stmt = db.prepare(`SELECT * FROM "${pick.name.replace(/"/g, '""')}"`);
    const cols = stmt.getColumnNames();
    const gi = geomCol ? cols.indexOf(geomCol) : -1;
    const headers = cols.filter((c, i) => i !== gi);
    if (gi >= 0 && !meta.badProjection) headers.push('__geometrie');
    const rows = [];
    let bad = 0;
    while (stmt.step()) {
      const v = stmt.get();
      const row = v.filter((x, i) => i !== gi).map(x => (x instanceof Uint8Array ? null : x));
      if (gi >= 0 && !meta.badProjection) {
        let g = null;
        try { g = parseGpkgGeometry(v[gi]) || (v[gi] instanceof Uint8Array ? parseWkb(v[gi]) : null); if (g && conv) g = reproject(g, conv); } catch { bad++; }
        row.push(g);
      }
      rows.push(row);
    }
    stmt.free();
    if (bad) meta.notes.push(`${bad} géométrie(s) illisible(s).`);
    return { headers, rows };
  } finally { db.close(); }
}
