// Côté interface : dialogue avec le worker d'analyse (promesses, progression, annulation).
let worker = null; let seq = 0; let epoch = 0;
const pending = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data; const p = pending.get(m.reqId); if (!p) return;
    if (m.type === 'progress') { p.onProgress?.(m); return; }
    pending.delete(m.reqId);
    if (m.type === 'result') p.resolve(m.result);
    else { const err = new Error(m.error.message); err.code = m.error.code; err.docKind = m.error.docKind; p.reject(err); }
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) { const err = new Error('Le moteur d\'analyse s\'est arrêté : ' + (e.message || 'erreur inconnue')); err.code = 'worker_crash'; p.reject(err); }
    pending.clear(); worker = null; epoch++;
  };
  return worker;
}

export function call(type, payload = {}, onProgress) {
  const reqId = ++seq;
  const promise = new Promise((resolve, reject) => { pending.set(reqId, { resolve, reject, onProgress }); });
  getWorker().postMessage({ ...payload, type, reqId });
  promise.reqId = reqId;
  promise.cancel = () => { getWorker().postMessage({ type: 'cancel', target: reqId, reqId: ++seq }); };
  return promise;
}

// Arrêt immédiat : le worker est détruit (téléchargement, décompression et lecture s'arrêtent net),
// puis recréé à la demande suivante. Les données qu'il gardait en mémoire sont perdues.
export function resetEngine() {
  if (worker) { worker.terminate(); worker = null; }
  epoch++;
  for (const p of pending.values()) { const err = new Error('Analyse annulée.'); err.code = 'aborted'; p.reject(err); }
  pending.clear();
}
export const engineEpoch = () => epoch;

export const engine = {
  init: () => call('init'),
  query: (id, op, spec) => call('query', { id, op, spec }),
  drop: (id) => call('drop', { id }),
};
