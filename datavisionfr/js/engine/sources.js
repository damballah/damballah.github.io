// Sources d'octets en flux : réseau, fichier local, décompression gzip / zip au fil de l'eau, décodage du texte.
import { Gunzip, Unzip, UnzipInflate } from '../../vendor/dv-libs.js';

// File d'attente asynchrone : un producteur pousse, un consommateur itère.
function queue() {
  const items = []; let waiting = null; let done = false; let error = null;
  return {
    push(x) { if (waiting) { const w = waiting; waiting = null; w(); } items.push(x); },
    end() { done = true; if (waiting) { const w = waiting; waiting = null; w(); } },
    fail(e) { error = e; this.end(); },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (items.length) { yield items.shift(); continue; }
        if (error) throw error;
        if (done) return;
        await new Promise(r => { waiting = r; });
      }
    },
  };
}

export async function* readerChunks(reader, onBytes) {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    onBytes?.(value.length);
    yield value;
  }
}

// Décompression gzip en flux.
export async function* gunzipStream(chunks) {
  const out = []; const g = new Gunzip((data) => { out.push(data); });
  for await (const c of chunks) {
    g.push(c, false);
    while (out.length) yield out.shift();
  }
  g.push(new Uint8Array(0), true);
  while (out.length) yield out.shift();
}

// Décompression en flux d'un fichier précis d'une archive ZIP déjà en mémoire (format compressé).
export async function* zipEntryStream(bytes, rawName) {
  const out = []; let found = false; let finished = false; let err = null;
  const uz = new Unzip(file => {
    if (file.name !== rawName) return;
    found = true;
    file.ondata = (e, data, final) => { if (e) { err = e; return; } out.push(data); if (final) finished = true; };
    file.start();
  });
  uz.register(UnzipInflate);
  const step = 1 << 20;
  for (let i = 0; i < bytes.length; i += step) {
    uz.push(bytes.subarray(i, i + step), i + step >= bytes.length);
    if (err) throw err;
    while (out.length) yield out.shift();
    if (finished) break;
  }
  if (err) throw err;
  while (out.length) yield out.shift();
  if (!found) throw new Error(`Fichier « ${rawName} » introuvable dans l'archive.`);
}

// Rassemble tous les morceaux (pour les formats qui exigent le fichier entier).
export async function collect(chunks) {
  const parts = []; let n = 0;
  for await (const c of chunks) { parts.push(c); n += c.length; }
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Lecture des premiers octets sans les perdre : renvoie [début, flux complet reconstitué].
export async function peek(chunks, min = 8192) {
  const it = chunks[Symbol.asyncIterator]();
  const head = []; let n = 0; let ended = false;
  while (n < min) { const { done, value } = await it.next(); if (done) { ended = true; break; } head.push(value); n += value.length; }
  const first = new Uint8Array(n); let o = 0; for (const h of head) { first.set(h, o); o += h.length; }
  async function* rest() { if (first.length) yield first; if (ended) return; for (;;) { const { done, value } = await it.next(); if (done) return; yield value; } }
  return [first, rest()];
}

// Détermine l'encodage sur le début du flux, puis décode tout le flux en texte.
export async function* decodeStream(chunks, meta) {
  const [head, all] = await peek(chunks, 1 << 20);
  let enc = 'utf-8'; let skip = 0;
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) { enc = 'utf-8'; skip = 3; meta.encoding = 'UTF-8 (BOM)'; }
  else if (head[0] === 0xff && head[1] === 0xfe) { enc = 'utf-16le'; skip = 2; meta.encoding = 'UTF-16'; }
  else {
    try { new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true }); meta.encoding = 'UTF-8'; }
    catch { enc = 'windows-1252'; meta.encoding = 'Windows-1252 (Latin)'; }
  }
  const dec = new TextDecoder(enc);
  let first = true;
  for await (let c of all) {
    if (first && skip) { c = c.subarray(skip); first = false; }
    yield dec.decode(c, { stream: true });
  }
  const tail = dec.decode();
  if (tail) yield tail;
}

export { queue };
