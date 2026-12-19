// Nombre de jeux de données dont la couverture déclarée est exactement un territoire (filtre « geozone » de l'API).
import { catalog } from '../api.js';
import { LIMITS } from '../config.js';
import { store } from '../util.js';
import { loadLevelGeo } from '../ui/map.js';

const running = {};
export function getZoneCounts(level, onUpdate) {
  const key = 'zc:' + level;
  const cached = store(key);
  if (cached && Date.now() - cached.t < LIMITS.geoCountsTtlMs && Object.keys(cached.counts).length) { onUpdate?.(cached.counts, true, cached.t); return Promise.resolve(cached); }
  if (running[level]) return running[level];
  running[level] = (async () => {
    const gj = await loadLevelGeo(level);
    const codes = gj.features.map(f => f.properties.code);
    const counts = {}; let i = 0; let failures = 0;
    const prefix = level === 'reg' ? 'fr:region:' : 'fr:departement:';
    async function worker() {
      while (i < codes.length) {
        const c = codes[i++];
        try { counts[c] = await catalog.countForZone(prefix + c); } catch { failures++; }
        if (Object.keys(counts).length % 10 === 0) onUpdate?.({ ...counts }, false);
      }
    }
    await Promise.all(Array.from({ length: 5 }, worker));
    const res = { t: Date.now(), counts, failures };
    if (!failures) store(key, res);
    onUpdate?.(counts, true, res.t);
    delete running[level];
    return res;
  })();
  return running[level];
}
