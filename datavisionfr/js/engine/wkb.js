// Décodage des géométries binaires WKB / EWKB (GeoPackage, GeoParquet, bases SQLite).

export function parseWkb(bytes, offset = 0) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = offset;
  function geom() {
    const le = dv.getUint8(o) === 1; o += 1;
    let type = dv.getUint32(o, le); o += 4;
    let dims = 2;
    if (type & 0x80000000) dims++;            // EWKB Z
    if (type & 0x40000000) dims++;            // EWKB M
    if (type & 0x20000000) { o += 4; }        // EWKB SRID
    type &= 0x0fffffff;
    if (type >= 3000) { dims = 4; type -= 3000; } else if (type >= 2000) { dims = 3; type -= 2000; } else if (type >= 1000) { dims = 3; type -= 1000; }
    const pt = () => { const x = dv.getFloat64(o, le), y = dv.getFloat64(o + 8, le); o += 8 * dims; return [x, y]; };
    const pts = () => { const n = dv.getUint32(o, le); o += 4; const a = new Array(n); for (let i = 0; i < n; i++) a[i] = pt(); return a; };
    const rings = () => { const n = dv.getUint32(o, le); o += 4; const a = new Array(n); for (let i = 0; i < n; i++) a[i] = pts(); return a; };
    const multi = () => { const n = dv.getUint32(o, le); o += 4; const a = []; for (let i = 0; i < n; i++) a.push(geom()); return a; };
    switch (type) {
      case 1: return { type: 'Point', coordinates: pt() };
      case 2: return { type: 'LineString', coordinates: pts() };
      case 3: return { type: 'Polygon', coordinates: rings() };
      case 4: return { type: 'MultiPoint', coordinates: multi().map(g => g.coordinates) };
      case 5: return { type: 'MultiLineString', coordinates: multi().map(g => g.coordinates) };
      case 6: return { type: 'MultiPolygon', coordinates: multi().map(g => g.coordinates) };
      case 7: return { type: 'GeometryCollection', geometries: multi() };
      default: throw new Error('type de géométrie WKB non pris en charge : ' + type);
    }
  }
  return geom();
}

// En-tête GeoPackage (« GP ») puis WKB.
export function parseGpkgGeometry(bytes) {
  if (!bytes || bytes.length < 8 || bytes[0] !== 0x47 || bytes[1] !== 0x50) return null;
  const flags = bytes[3];
  if (flags & 0x10) return null; // géométrie vide
  const env = (flags >> 1) & 0x07;
  const envSize = [0, 32, 48, 48, 64][env] || 0;
  return parseWkb(bytes, 8 + envSize);
}
