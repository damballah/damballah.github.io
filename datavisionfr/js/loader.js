// Chargement d'une ressource dans le moteur d'analyse, selon le plan d'accès (avec repli automatique).
import { LIMITS } from './config.js';
import { planAccess } from './access.js';
import { call } from './engine/client.js';
import { tabular } from './api.js';

export async function loadResource(desc, engineId, onProgress = () => {}, opts = {}) {
  const plan = planAccess(desc);
  const attempts = [];
  const tryTabular = async () => {
    onProgress({ phase: 'tabular-profile' });
    let prof = null; let total = null;
    try { prof = await tabular.profile(desc.id); total = prof?.profile?.total_lines ?? null; } catch (e) { attempts.push(`API tabulaire : ${e.message}`); throw Object.assign(new Error('Cette ressource n\'est pas disponible dans l\'API tabulaire de data.gouv.fr.'), { code: 'tabular_unavailable' }); }
    const res = await call('loadTabularCsv', { id: engineId, url: tabular.csvUrl(desc.id, ''), expectedRows: total, limits: LIMITS }, onProgress);
    res.mode = 'tabular'; res.tabularTotal = total;
    if (total && res.profile.rowCount < total && !res.profile.partial) res.profile.warnings.unshift(`L'API tabulaire annonce ${total.toLocaleString('fr-FR')} lignes, ${res.profile.rowCount.toLocaleString('fr-FR')} ont été reçues.`);
    return res;
  };
  if (['none', 'link', 'preview', 'wms'].includes(plan.strategy)) {
    const err = new Error(plan.reasons.join(' ')); err.code = plan.code || plan.strategy; err.plan = plan; throw err;
  }
  try {
    if (plan.strategy === 'tabular') return { ...(await tryTabular()), plan };
    if (plan.strategy === 'service') {
      const res = await call('loadService', { id: engineId, url: desc.service.url, capabilities: desc.service.url ? null : desc.service.capabilities, kind: desc.service.kind, sheet: opts.sheet, limits: LIMITS }, onProgress);
      return { ...res, mode: 'service', plan };
    }
    const res = await call('loadUrl', { id: engineId, url: desc.url, name: desc.url, declared: desc.format, entry: opts.entry, sheet: opts.sheet, limits: LIMITS }, onProgress);
    res.mode = 'direct';
    return { ...res, plan };
  } catch (e) {
    const canFallback = desc.tabularReady && plan.strategy !== 'tabular' && ['cors_or_network', 'http_403', 'http_404', 'parse_error', 'timeout', 'memory', 'module_unavailable'].includes(e.code);
    if (canFallback) {
      attempts.push(`Lecture directe : ${e.message}`);
      const res = await tryTabular();
      res.profile.warnings.unshift(`Lecture directe impossible (${e.message}) : données obtenues via l'API tabulaire de data.gouv.fr.`);
      return { ...res, plan: { ...plan, strategy: 'tabular', reasons: [...plan.reasons, 'Repli automatique sur l\'API tabulaire.'] } };
    }
    e.plan = plan; e.attempts = attempts; throw e;
  }
}

// Analyse d'un fichier choisi sur l'ordinateur (ex. archive téléchargée depuis data.gouv.fr).
export async function loadLocalFile(file, engineId, onProgress = () => {}, opts = {}) {
  const res = await call('loadFile', { id: engineId, file, entry: opts.entry, sheet: opts.sheet, limits: LIMITS }, onProgress);
  res.mode = 'local';
  return res;
}

// Modes d'affichage des résultats pour l'utilisateur.
export function modeLabel(res) {
  return ({ direct: 'Fichier lu directement', tabular: 'API tabulaire data.gouv.fr', service: 'Service géographique (GeoJSON)', local: `Fichier de votre ordinateur (« ${res.profile?.source?.fileName || ''} »)` })[res.mode] || res.mode;
}
