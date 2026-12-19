// Recommandation de visualisations à partir du profil réel de la ressource.
// Chaque proposition est justifiée (raison lisible) et porte un score de confiance.
import { normText } from './georef.js';
import { levelsFor } from './aggregate.js';

const RATE = /\b(taux|pourcentage|pct|part|ratio|moyenne|moy|prix|densite|indice|percent|rate|average|mediane|median|temperature|age|score|note|tarif|cout unitaire)\b/;
const PREFERRED = /\b(population|nombre|nb|total|montant|effectif|valeur|quantite|count|somme|consommation|production|surface|superficie|depense|recette|volume|emission|ventes?|chiffre)\b/;

export function defaultAgg(col) {
  const n = normText(col.name);
  if (RATE.test(n) || col.unit === '%') return { agg: 'avg', why: 'moyenne (la colonne ressemble à un taux, un prix ou une moyenne : l\'additionner n\'aurait pas de sens)' };
  return { agg: 'sum', why: 'somme' };
}

function measureScore(c) {
  let s = c.confidence || 0.5;
  if (PREFERRED.test(normText(c.name))) s += 0.3;
  s -= (c.missing / Math.max(1, c.missing + c.nonNull)) * 0.5;
  if (c.stats && c.stats.std === 0) s -= 1;
  return s;
}

export function recommend(profile) {
  const cols = profile.columns;
  const measures = cols.filter(c => c.semantic === 'measure' && c.stats && c.stats.count > 0).sort((a, b) => measureScore(b) - measureScore(a));
  const times = cols.filter(c => (c.semantic === 'date' || c.semantic === 'year') && c.distinct >= 2);
  const cats = cols.filter(c => (c.semantic === 'category' || c.semantic === 'boolean' || (c.semantic === 'measure' && c.alsoCategory)) && c.distinct >= 2 && c.distinct <= 2000)
    .sort((a, b) => scoreCat(a) - scoreCat(b));
  const out = [];
  const push = r => out.push({ id: `r${out.length + 1}`, ...r });

  // 1. Évolution dans le temps
  for (const t of times.slice(0, 1)) {
    if (t.distinct < 3) continue;
    for (const m of measures.slice(0, 2)) {
      const { agg, why } = defaultAgg(m);
      push({ kind: 'line', group: 'Évolution dans le temps', title: `${m.name} selon ${t.name}`, confidence: Math.min(t.confidence, m.confidence),
        reason: `« ${t.name} » contient ${t.distinct} ${t.semantic === 'year' ? 'années' : 'dates'} distinctes et « ${m.name} » est une mesure numérique : ${why} par période.`,
        params: { key: { kind: 'time', col: t.name, grain: 'auto' }, measure: m.name, agg } });
    }
    push({ kind: 'line', group: 'Évolution dans le temps', title: `Nombre de lignes selon ${t.name}`, confidence: t.confidence * 0.9,
      reason: `Nombre d'enregistrements par période de « ${t.name} ».`, params: { key: { kind: 'time', col: t.name, grain: 'auto' }, measure: null, agg: 'count' } });
    const c = cats.find(x => x.distinct >= 2 && x.distinct <= 12);
    if (c && measures[0]) {
      const { agg } = defaultAgg(measures[0]);
      push({ kind: 'line', group: 'Évolution dans le temps', title: `${measures[0].name} selon ${t.name}, par ${c.name}`, confidence: 0.75,
        reason: `Comparaison des ${Math.min(8, c.distinct)} principales valeurs de « ${c.name} » au fil du temps.`,
        params: { key: { kind: 'time', col: t.name, grain: 'auto' }, key2: { kind: 'category', col: c.name }, measure: measures[0].name, agg } });
    }
  }

  // 2. Répartition par catégorie
  for (const c of cats.slice(0, 2)) {
    const m = measures[0];
    if (m) {
      const { agg, why } = defaultAgg(m);
      push({ kind: 'bar', group: 'Répartition par catégorie', title: `${m.name} par ${c.name}`, confidence: Math.min(c.confidence, m.confidence),
        reason: `« ${c.name} » compte ${c.distinct} valeur(s) distincte(s) ; ${why} de « ${m.name} » pour chacune${c.distinct > 25 ? ' (25 premières affichées, le reste regroupé)' : ''}.`,
        params: { key: { kind: 'category', col: c.name }, measure: m.name, agg, topN: 25 } });
    }
    push({ kind: 'bar', group: 'Répartition par catégorie', title: `Nombre de lignes par ${c.name}`, confidence: c.confidence * 0.9,
      reason: `Fréquence de chaque valeur de « ${c.name} ».`, params: { key: { kind: 'category', col: c.name }, measure: null, agg: 'count', topN: 25 } });
    if (c.distinct >= 2 && c.distinct <= 8) {
      const usable = !m || (m.stats.negatives === 0 && defaultAgg(m).agg === 'sum');
      push({ kind: 'pie', group: 'Parts', title: `Part de chaque ${c.name}${usable && m ? ` dans ${m.name}` : ''}`, confidence: 0.7,
        reason: `${c.distinct} catégories seulement : une représentation en parts reste lisible.${m && !usable ? ' La mesure n\'est pas additive (ou contient des négatifs) : parts calculées sur le nombre de lignes.' : ''}`,
        params: { key: { kind: 'category', col: c.name }, measure: usable && m ? m.name : null, agg: usable && m ? 'sum' : 'count' } });
    }
  }

  // 3. Distribution
  for (const m of measures.slice(0, 2)) {
    if (m.distinct < 8) continue;
    push({ kind: 'hist', group: 'Distribution', title: `Distribution de ${m.name}`, confidence: 0.8,
      reason: `${m.stats.count.toLocaleString('fr-FR')} valeurs numériques : histogramme et boîte à moustaches (médiane ${fmt(m.stats.median)}, min ${fmt(m.stats.min)}, max ${fmt(m.stats.max)}).`,
      params: { col: m.name } });
  }

  // 4. Relation entre deux mesures
  if (measures.length >= 2 && profile.rowCount >= 15) {
    push({ kind: 'scatter', group: 'Relation entre mesures', title: `${measures[1].name} en fonction de ${measures[0].name}`, confidence: 0.6,
      reason: 'Deux mesures numériques : nuage de points avec coefficient de corrélation (une corrélation n\'implique pas de causalité).',
      params: { x: measures[0].name, y: measures[1].name } });
  }

  // 5. Cartes
  const geo = profile.geo?.usable || [];
  const best = geo[0];
  if (best) {
    const m = measures[0];
    const lv = levelsFor(best);
    if (['latlon', 'lambert', 'geopoint'].includes(best.kind)) {
      push({ kind: 'map', group: 'Carte géographique', title: 'Localisation des enregistrements', confidence: best.confidence,
        reason: `Coordonnées détectées (${best.columns.join(' / ')}). ${best.reasons[0] || ''}`, params: { mode: 'points', cand: best, measure: m?.name || null } });
    } else if (best.kind === 'geometry') {
      push({ kind: 'map', group: 'Carte géographique', title: 'Géométries', confidence: best.confidence, reason: `Géométries détectées dans « ${best.columns[0]} ».`, params: { mode: 'features', cand: best, measure: m?.name || null } });
    } else if (lv.length) {
      const level = lv[0];
      const { agg, why } = m ? defaultAgg(m) : { agg: 'count', why: 'nombre de lignes' };
      push({ kind: 'map', group: 'Carte géographique', title: `${m ? m.name : 'Nombre de lignes'} par ${({ dep: 'département', reg: 'région', com: 'commune' })[level]}`, confidence: best.confidence,
        reason: `Rapprochement sur « ${best.columns[0]} » (${({ com: 'code commune INSEE', dep: 'code département', reg: 'code région', depname: 'nom de département', regname: 'nom de région', postal: 'code postal' })[best.kind]}) ; ${why}${m ? ` de « ${m.name} »` : ''} par territoire.`,
        params: { mode: 'choropleth', cand: best, level, measure: m?.name || null, agg } });
    }
  }
  return out;
}

function scoreCat(c) {
  // on préfère les catégories ni trop petites ni trop grandes, avec peu de valeurs manquantes
  const d = c.distinct;
  return (d < 3 ? 6 : d <= 15 ? 0 : d <= 60 ? 2 : 8) + (c.missing / Math.max(1, c.nonNull + c.missing)) * 5 + (c.semantic === 'boolean' ? 3 : 0) + (c.alsoCategory ? 2 : 0);
}
function fmt(x) { return x === null || x === undefined ? '—' : Number(x).toLocaleString('fr-FR', { maximumFractionDigits: 2 }); }
