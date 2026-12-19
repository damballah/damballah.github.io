// DataVision France — configuration centrale.
// Toutes les limites sont ici pour pouvoir être ajustées sans toucher au reste du code.

export const APP = {
  name: 'DataVision France',
  version: '1.2.0',
  engineVersion: 'moteur-1.0.0', // version des règles de détection, conservée dans chaque profil
};

export const API = {
  catalog: 'https://www.data.gouv.fr/api/1',
  tabular: 'https://tabular-api.data.gouv.fr/api',
  site: 'https://www.data.gouv.fr',
  sheetjsCdn: 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js', // chargé seulement pour les vieux .xls
};

export const LIMITS = {
  requestTimeoutMs: 20000,       // délai max d'un appel API
  downloadTimeoutMs: 120000,     // délai max d'un téléchargement de fichier
  retries: 2,                    // nouvelles tentatives sur erreur réseau / 5xx / 429
  // Les fichiers sont lus en entier, en flux. Seul garde-fou : la mémoire d'une page web.
  // 300 millions de cellules ≈ 1,2 Go de mémoire ; au-delà, la lecture s'arrête et le site le dit clairement.
  maxCells: 300 * 1000 * 1000,
  zipMaxEntries: 20000,
  bigFileWarnBytes: 200 * 1024 * 1024, // au-delà, on prévient que la lecture complète peut être longue
  maxPoints: 60000,              // points affichés sur la carte
  maxFeatures: 25000,            // géométries affichées sur la carte
  scatterMaxPoints: 5000,
  pieMaxCategories: 8,
  barTopN: 25,
  cacheTtlMs: 10 * 60 * 1000,
  geoCountsTtlMs: 24 * 60 * 60 * 1000,
};

// Hôtes dont on sait qu'ils répondent avec CORS ouvert (vérifié dans les métadonnées data.gouv.fr).
export const CORS_FRIENDLY_HOSTS = ['static.data.gouv.fr', 'object.files.data.gouv.fr', 'tabular-api.data.gouv.fr'];

// Fonds de carte (gratuits, sans clé). Si indisponibles, la carte passe sur un fond vierge.
export const BASEMAPS = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

// Classification thématique propre à DataVision (non officielle) : chaque thème lance une recherche.
export const THEMES = [
  { id: 'population', label: 'Population & démographie', q: 'population', icon: '👥' },
  { id: 'economie', label: 'Économie & entreprises', q: 'entreprises', icon: '🏢' },
  { id: 'emploi', label: 'Emploi & travail', q: 'emploi', icon: '💼' },
  { id: 'education', label: 'Éducation', q: 'éducation', icon: '🎓' },
  { id: 'sante', label: 'Santé', q: 'santé', icon: '🩺' },
  { id: 'environnement', label: 'Environnement', q: 'environnement', icon: '🌿' },
  { id: 'energie', label: 'Énergie', q: 'énergie', icon: '⚡' },
  { id: 'transports', label: 'Transports & mobilité', q: 'transport', icon: '🚆' },
  { id: 'logement', label: 'Logement & urbanisme', q: 'logement', icon: '🏠' },
  { id: 'agriculture', label: 'Agriculture & alimentation', q: 'agriculture', icon: '🌾' },
  { id: 'securite', label: 'Sécurité', q: 'sécurité', icon: '🛡️' },
  { id: 'administration', label: 'Administration & État', q: 'administration', icon: '🏛️' },
  { id: 'collectivites', label: 'Collectivités', q: 'commune', icon: '🗺️' },
  { id: 'culture', label: 'Culture & patrimoine', q: 'culture', icon: '🎭' },
  { id: 'tourisme', label: 'Tourisme', q: 'tourisme', icon: '🧳' },
  { id: 'finances', label: 'Finances publiques', q: 'budget', icon: '💶' },
  { id: 'elections', label: 'Élections', q: 'élections', icon: '🗳️' },
  { id: 'eau', label: 'Eau & milieux', q: 'eau', icon: '💧' },
];

export const LICENSES = {
  'lov2': 'Licence Ouverte v2.0',
  'fr-lo': 'Licence Ouverte v1.0',
  'odc-odbl': 'ODbL',
  'odc-by': 'ODC-BY',
  'odc-pddl': 'ODC-PDDL',
  'cc-by': 'CC-BY',
  'cc-by-sa': 'CC-BY-SA',
  'cc-zero': 'CC0',
  'notspecified': 'Licence non précisée',
  'other-open': 'Autre licence ouverte',
  'other-at': 'Autre (attribution)',
  'other-pd': 'Autre (domaine public)',
  'other-closed': 'Licence non ouverte',
  'mit': 'MIT',
};

export const FREQUENCIES = {
  continuous: 'En continu', daily: 'Quotidienne', weekly: 'Hebdomadaire', monthly: 'Mensuelle',
  quarterly: 'Trimestrielle', semiannual: 'Semestrielle', annual: 'Annuelle', biennial: 'Tous les 2 ans',
  punctual: 'Ponctuelle', irregular: 'Irrégulière', unknown: 'Inconnue', hourly: 'Horaire',
  biweekly: 'Toutes les 2 semaines', bimonthly: 'Tous les 2 mois', notPlanned: 'Non planifiée', never: 'Jamais',
  other: 'Autre', triennial: 'Tous les 3 ans', quinquennial: 'Tous les 5 ans', decennial: 'Tous les 10 ans',
};
