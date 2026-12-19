// Comparaisons prêtes à lancer, construites sur des jeux réels de data.gouv.fr dont les colonnes ont été vérifiées
// (décembre 2026). Les colonnes sont retrouvées par expression régulière au chargement : si un producteur renomme
// légèrement une colonne, la comparaison continue de fonctionner ; s'il la supprime, un message clair s'affiche.

const DELINQ = { dataset: '621df2954fa5a3b5a023e23c', resource: '2b27a675-e3bf-41ef-a852-5fb9ab483967' }; // SSMSI, base départementale
const ORE = { dataset: '65f1185fbb16ea436d7ba548', resource: 'a4739ec7-ea2a-4807-b685-dcf11a6a72eb' };     // Agence ORE, conso. électricité/gaz

const IND = '^indicateur$', AN = '^ann[ée]e$';
const ind = v => ({ col: IND, op: 'eq', value: v });
const an = v => ({ col: AN, op: 'eq', value: String(v) });
const POP = (year) => ({ ...DELINQ, kind: 'map', level: 'dep', label: `Population ${year} (INSEE) par département`, measure: '^insee_pop$', agg: 'sum', filters: [ind('Homicides'), an(year)], unit: 'habitants' });

export const SUGGESTIONS = [
  {
    title: 'Cambriolages et population par département (2025)',
    tags: ['Carte', 'Même source'],
    why: 'Les départements les plus peuplés comptent mécaniquement plus de cambriolages : le croisement donne un taux pour 1 000 habitants, comparable d\'un département à l\'autre.',
    series: [
      { ...DELINQ, kind: 'map', level: 'dep', label: 'Cambriolages de logement en 2025 par département', measure: '^nombre$', agg: 'sum', filters: [ind('Cambriolages de logement'), an(2025)], unit: 'infractions' },
      POP(2025),
    ],
  },
  {
    title: 'Consommation d\'électricité et population par département (2024)',
    tags: ['Carte', 'Deux producteurs'],
    why: 'Deux jeux de producteurs différents (Agence ORE et ministère de l\'Intérieur) reliés par le code département : on obtient la consommation par habitant.',
    series: [
      { ...ORE, kind: 'map', level: 'dep', label: 'Consommation d\'électricité 2024 (MWh) par département', measure: '^conso[ _]totale[ _]\\(?mwh\\)?$', agg: 'sum', filters: [{ col: '^fili[eè]re$', op: 'contains', value: 'lectricit' }, an(2024)], unit: 'MWh' },
      POP(2024),
    ],
  },
  {
    title: 'Cambriolages et vols de véhicules depuis 2016',
    tags: ['Évolution', 'Même source'],
    why: 'Deux indicateurs de la même base, mesurés de la même façon chaque année : leurs évolutions se comparent directement (en indice base 100 si les niveaux diffèrent).',
    series: [
      { ...DELINQ, kind: 'line', time: AN, label: 'Cambriolages de logement (France)', measure: '^nombre$', agg: 'sum', filters: [ind('Cambriolages de logement')], unit: 'infractions' },
      { ...DELINQ, kind: 'line', time: AN, label: 'Vols de véhicule (France)', measure: '^nombre$', agg: 'sum', filters: [ind('Vols de véhicule')], unit: 'véhicules' },
    ],
  },
  {
    title: 'Violences intrafamiliales et hors cadre familial depuis 2016',
    tags: ['Évolution', 'Même source'],
    why: 'Deux indicateurs de victimes de violences physiques, même unité de compte : on voit si leurs évolutions divergent.',
    series: [
      { ...DELINQ, kind: 'line', time: AN, label: 'Violences physiques intrafamiliales (victimes)', measure: '^nombre$', agg: 'sum', filters: [ind('Violences physiques intrafamiliales')], unit: 'victimes' },
      { ...DELINQ, kind: 'line', time: AN, label: 'Violences physiques hors cadre familial (victimes)', measure: '^nombre$', agg: 'sum', filters: [ind('Violences physiques hors cadre familial')], unit: 'victimes' },
    ],
  },
  {
    title: 'Électricité et gaz : consommation annuelle depuis 2011',
    tags: ['Évolution', 'Même source'],
    why: 'Les deux énergies, dans la même unité (MWh) et le même fichier : on compare les niveaux et les tendances.',
    series: [
      { ...ORE, kind: 'line', time: AN, label: 'Consommation d\'électricité (MWh, France)', measure: '^conso[ _]totale[ _]\\(?mwh\\)?$', agg: 'sum', filters: [{ col: '^fili[eè]re$', op: 'contains', value: 'lectricit' }], unit: 'MWh' },
      { ...ORE, kind: 'line', time: AN, label: 'Consommation de gaz (MWh, France)', measure: '^conso[ _]totale[ _]\\(?mwh\\)?$', agg: 'sum', filters: [{ col: '^fili[eè]re$', op: 'eq', value: 'Gaz' }], unit: 'MWh' },
    ],
  },
];
