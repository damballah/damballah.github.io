// Stockage colonnaire compact : chaque colonne garde un dictionnaire de ses valeurs distinctes
// et, pour chaque ligne, un simple numéro (4 octets) qui renvoie au dictionnaire.
// Un fichier de plusieurs millions de lignes tient ainsi en mémoire sans troncature.

const CHUNK = 1 << 16;

class Codes {
  constructor() { this.chunks = []; this.n = 0; }
  push(v) {
    const c = this.n >>> 16;
    if (c === this.chunks.length) this.chunks.push(new Uint32Array(CHUNK));
    this.chunks[c][this.n & 0xffff] = v; this.n++;
  }
  get(i) { return this.chunks[i >>> 16][i & 0xffff]; }
}

export class Column {
  constructor() {
    this.map = new Map();      // clé texte → numéro
    this.values = [null];      // numéro 0 = valeur absente
    this.codes = new Codes();
    this.objects = 0;
  }
  add(v) {
    if (v === null || v === undefined || v === '') { this.codes.push(0); return; }
    let key;
    if (typeof v === 'string') key = v;
    else if (typeof v === 'number' || typeof v === 'boolean') key = '\u0001' + v;
    else if (typeof v === 'bigint') { v = Number(v); key = '\u0001' + v; }
    else if (v instanceof Date) key = '\u0002' + v.getTime();
    else { // objet (géométrie…) : pas de déduplication
      this.values.push(v); this.codes.push(this.values.length - 1); this.objects++; return;
    }
    let code = this.map.get(key);
    if (code === undefined) { code = this.values.length; this.values.push(v); this.map.set(key, code); }
    this.codes.push(code);
  }
}

export class ColumnStore {
  constructor(headers) {
    this.headers = headers;
    this.cols = headers.map(() => new Column());
    this.n = 0;
  }
  push(row) {
    const w = this.cols.length;
    for (let j = 0; j < w; j++) this.cols[j].add(row[j]);
    this.n++;
  }
  get(i, j) { const c = this.cols[j]; return c.values[c.codes.get(i)]; }
  code(i, j) { return this.cols[j].codes.get(i); }
  row(i) { return this.cols.map(c => c.values[c.codes.get(i)]); }
  // Libère les tables de correspondance une fois la lecture finie (gain de mémoire).
  seal() { for (const c of this.cols) c.map = null; }
  // Retire une colonne (ex. colonne technique) avant le profilage.
  dropColumn(j) { this.headers.splice(j, 1); this.cols.splice(j, 1); }
  cellCount() { return this.n * this.cols.length; }
}

// Petit adaptateur : construit un ColumnStore à partir d'une matrice classique (tests, petits formats).
export function storeFromRows(headers, rows) {
  const s = new ColumnStore(headers);
  for (const r of rows) s.push(r);
  s.seal();
  return s;
}
