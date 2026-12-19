// Lecteur CSV en flux : le texte arrive par morceaux, les lignes partent directement dans le stockage.
// Gère les guillemets (y compris sur plusieurs lignes), les séparateurs ; , tabulation |, les lignes de titre.

export function uniqueHeaders(raw) {
  const seen = new Map();
  return raw.map((h, i) => {
    let name = (h === null || h === undefined || String(h).trim() === '') ? `colonne_${i + 1}` : String(h).replace(/\s+/g, ' ').trim();
    const k = name.toLowerCase();
    if (seen.has(k)) { const c = seen.get(k) + 1; seen.set(k, c); name = `${name}_${c}`; } else seen.set(k, 1);
    return name;
  });
}

// Repère la ligne d'en-tête (certains fichiers ont des lignes de titre avant le tableau).
export function findHeaderRow(matrix) {
  const look = matrix.slice(0, 40);
  const filled = r => r.filter(v => v !== null && v !== undefined && String(v).trim() !== '').length;
  const widths = look.map(filled);
  const sorted = [...widths].sort((a, b) => a - b); const modal = sorted[Math.floor(sorted.length * 0.75)] || 0;
  if (modal < 2) return 0;
  for (let i = 0; i < look.length; i++) if (widths[i] >= Math.max(2, modal * 0.8)) return i;
  return 0;
}

// Découpe du texte en lignes/champs. Renvoie les lignes complètes et le reste à reprendre au morceau suivant.
export function parseChunk(s, delimCode, final) {
  const rows = []; const n = s.length; let i = 0; let rowStart = 0; let row = [];
  const incomplete = () => ({ rows, rest: s.slice(rowStart) });
  while (i < n) {
    let field;
    if (s.charCodeAt(i) === 34) {
      let j = i + 1; let buf = '';
      for (;;) {
        const q = s.indexOf('"', j);
        if (q < 0) { if (final) { buf += s.slice(j); i = n; break; } return incomplete(); }
        if (q + 1 < n && s.charCodeAt(q + 1) === 34) { buf += s.slice(j, q + 1); j = q + 2; continue; }
        if (q + 1 >= n && !final) return incomplete();
        buf += s.slice(j, q); i = q + 1; break;
      }
      let k = i; while (k < n) { const c = s.charCodeAt(k); if (c === delimCode || c === 10 || c === 13) break; k++; }
      field = k > i ? buf + s.slice(i, k) : buf; i = k;
    } else {
      let k = i; while (k < n) { const c = s.charCodeAt(k); if (c === delimCode || c === 10 || c === 13) break; k++; }
      field = s.slice(i, k); i = k;
    }
    row.push(field);
    if (i >= n) { if (final) { rows.push(row); row = []; rowStart = n; break; } return incomplete(); }
    const c = s.charCodeAt(i);
    if (c === delimCode) { i++; if (i >= n) { if (final) { row.push(''); rows.push(row); rowStart = n; } else return incomplete(); } continue; }
    i++; if (c === 13 && i < n && s.charCodeAt(i) === 10) i++;
    rows.push(row); row = []; rowStart = i;
  }
  return { rows, rest: s.slice(rowStart) };
}

export function guessDelimiter(sample) {
  const cands = [';', ',', '\t', '|'];
  let best = null; let bestScore = 0;
  for (const d of cands) {
    const { rows } = parseChunk(sample, d.charCodeAt(0), false);
    const lines = rows.filter(r => r.length > 1 || (r[0] || '').trim() !== '').slice(0, 60);
    if (!lines.length) continue;
    const counts = lines.map(r => r.length);
    const freq = new Map(); for (const c of counts) freq.set(c, (freq.get(c) || 0) + 1);
    const [mode, times] = [...freq.entries()].sort((a, b) => b[1] - a[1])[0];
    if (mode < 2) continue;
    const score = (times / lines.length) * Math.log2(mode + 1);
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best || ',';
}

// Lecteur incrémental : feed(texte) / end(). Appelle onHeader(headers) puis onRow(row) pour chaque ligne.
export class CsvStream {
  constructor({ onHeader, onRow, meta }) {
    this.onHeader = onHeader; this.onRow = onRow; this.meta = meta;
    this.buf = ''; this.delim = null; this.pending = []; this.width = 0; this.headerDone = false;
    this.malformed = 0; this.firstBad = null; this.rowNo = 0; this.empty = 0;
  }
  feed(text, final = false) {
    this.buf += text;
    if (!this.delim) {
      if (this.buf.length < 65536 && !final) return;
      this.delim = guessDelimiter(this.buf.slice(0, 262144));
      this.meta.delimiter = this.delim === '\t' ? 'tabulation' : this.delim;
    }
    const { rows, rest } = parseChunk(this.buf, this.delim.charCodeAt(0), final);
    this.buf = rest;
    for (const r of rows) this.take(r);
    if (final && !this.headerDone) this.flushHeader();
  }
  end() { this.feed('', true); }
  take(r) {
    this.rowNo++;
    if (r.length === 1 && r[0].trim() === '') { this.empty++; return; }
    if (!this.headerDone) { this.pending.push(r); if (this.pending.length >= 60) this.flushHeader(); return; }
    this.emit(r);
  }
  flushHeader() {
    this.headerDone = true;
    if (!this.pending.length) { this.onHeader([]); return; }
    const hi = findHeaderRow(this.pending);
    if (hi > 0) (this.meta.notes ||= []).push(`${hi} ligne(s) de titre ignorée(s) avant l'en-tête.`);
    const head = this.pending[hi];
    const after = this.pending.slice(hi + 1);
    const lens = after.map(r => r.length).sort((a, b) => a - b);
    const modal = lens.length ? lens[Math.floor(lens.length / 2)] : head.length;
    this.width = Math.max(head.length, modal);
    this.onHeader(uniqueHeaders(Array.from({ length: this.width }, (_, i) => head[i])));
    for (const r of after) this.emit(r);
    this.pending = null;
  }
  emit(r) {
    if (r.length !== this.width) {
      // ligne plus courte : cellules manquantes ; ligne plus longue : signalée (souvent un séparateur dans un champ non protégé)
      if (r.length > this.width) { this.malformed++; if (!this.firstBad) this.firstBad = this.rowNo; }
      if (r.length < this.width) { const x = r.slice(); while (x.length < this.width) x.push(null); r = x; }
      else r = r.slice(0, this.width);
    }
    this.onRow(r);
  }
  finishNotes() {
    if (this.malformed) (this.meta.notes ||= []).push(`${this.malformed.toLocaleString('fr-FR')} ligne(s) comportent plus de champs que l'en-tête (première : ligne ${this.firstBad}) : champs en trop ignorés.`);
  }
}
