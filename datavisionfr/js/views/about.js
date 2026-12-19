// À propos : méthode, sources, limites connues.
import { APP, LIMITS } from '../config.js';
import { esc } from '../util.js';

export default function about(root) {
  const mo = b => Math.round(b / 1048576);
  root.innerHTML = `<div style="max-width:900px">
  <h1>À propos de DataVision France</h1>
  <p class="lead muted">Une couche d'exploration au-dessus de <a href="https://www.data.gouv.fr" target="_blank" rel="noopener">data.gouv.fr</a> : chercher, cliquer, comprendre, visualiser, approfondir. DataVision complète le portail sans le remplacer ; il ne modifie jamais les données et renvoie toujours vers la fiche d'origine, le producteur et la licence.</p>
  <div class="card pad" style="margin:16px 0"><h2>Comment ça marche</h2><ol>
    <li><b>Catalogue en direct.</b> Les recherches, les fiches et les chiffres interrogent l'API publique du catalogue à chaque visite : un jeu publié ce matin apparaît immédiatement, sans mise à jour du site. L'accueil signale les jeux publiés depuis votre dernière visite.</li>
    <li><b>Choix de la méthode de lecture.</b> Pour chaque ressource, DataVision lit les contrôles effectués par data.gouv.fr (disponibilité, autorisation de lecture depuis un autre site, conversion par l'API tabulaire, taille) et choisit : lecture directe du fichier, API tabulaire de data.gouv.fr, service géographique (ArcGIS, WFS) ou explication du blocage.</li>
    <li><b>Vérification du contenu.</b> Le format n'est jamais déduit de la seule extension : les premiers octets sont examinés (ZIP, gzip, Parquet, Excel, PDF, page web, JSON, texte), puis l'encodage, le séparateur et la ligne d'en-tête sont détectés.</li>
    <li><b>Profilage.</b> Chaque colonne reçoit un type (entier, décimal, date, texte…), un rôle (mesure, catégorie, identifiant, date, année, code commune, code département, coordonnées…) et un score de confiance avec son explication. Valeurs vides, masquées (secret statistique) et invalides sont comptées à part ; une valeur absente n'est jamais un zéro.</li>
    <li><b>Recommandations.</b> Les graphiques proposés découlent de la structure détectée (date + mesure → courbe ; catégorie + mesure → barres ; peu de catégories → secteurs ; deux mesures → nuage de points ; code géographique fiable → carte). Les taux, prix et moyennes sont agrégés par moyenne, pas par somme.</li>
    <li><b>Carte.</b> Les rapprochements utilisent uniquement des identifiants normalisés : codes INSEE (anciens codes inclus), codes et noms officiels des départements et régions, coordonnées GPS ou Lambert 93, géométries. Le taux de rapprochement et les valeurs non reconnues sont affichés. Sans donnée fiable, aucune carte n'est dessinée.</li>
    <li><b>Traçabilité.</b> Chaque graphique indique la ressource, les lignes utilisées et exclues, les filtres, l'agrégation, la date de récupération et la date de mise à jour connue.</li></ol></div>
  <div class="card pad" style="margin:16px 0"><h2>Sources</h2><ul>
    <li>API catalogue : <span class="mono">https://www.data.gouv.fr/api/1/</span></li>
    <li>API tabulaire : <span class="mono">https://tabular-api.data.gouv.fr/api/</span></li>
    <li>Référentiel des communes, départements et régions : Code officiel géographique de l'INSEE via le paquet <span class="mono">@etalab/decoupage-administratif</span> 6.1.0 ; centroïdes des communes calculés à partir des contours IGN ADMIN EXPRESS (projet france-geojson), Licence Ouverte.</li>
    <li>Contours des départements et régions (DROM inclus) : IGN ADMIN EXPRESS via france-geojson, simplifiés pour le web, Licence Ouverte.</li>
    <li>Fond de carte : OpenFreeMap / OpenStreetMap (© contributeurs OpenStreetMap). Si le fond est indisponible, la carte s'affiche sur fond neutre.</li>
    <li>Bibliothèques : Apache ECharts (Apache-2.0), MapLibre GL JS (BSD-3), PapaParse, hyparquet, fflate, read-excel-file (MIT), shapefile (BSD-3), sql.js (MIT, pour GeoPackage et SQLite). L'ancien format Excel .xls est lu à la demande avec SheetJS chargé depuis cdn.sheetjs.com.</li></ul></div>
  <div class="card pad" style="margin:16px 0"><h2>Limites connues</h2><ul>
    <li><b>Lecture complète</b> : chaque fichier est lu en entier, en flux (téléchargement, décompression et lecture se font au fil de l'eau), quelle que soit sa taille. Le seul garde-fou est la mémoire de la page web : au-delà d'environ ${Math.round(LIMITS.maxCells / 1e6)} millions de cellules (lignes × colonnes), la lecture s'arrête et le site l'annonce clairement, avec le nombre de lignes lues. Un très gros fichier peut demander plusieurs minutes.</li>
    <li><b>Autorisation de lecture (CORS)</b> : certains producteurs hébergent leurs fichiers sur des serveurs qui interdisent la lecture depuis un autre site. Ces fichiers sont alors lus via l'API tabulaire de data.gouv.fr (données complètes), ou après téléchargement : le bouton « Analyser le fichier téléchargé » accepte le fichier tel quel, archive .zip ou .gz comprise.</li>
    <li><b>Formats lus</b> : CSV/TSV/TXT (tous séparateurs et encodages), JSON, JSON Lines, GeoJSON, Excel (.xlsx, .xls), OpenDocument (.ods), Parquet et GeoParquet, Shapefile, KML/KMZ, GPX, XML et GML, GeoPackage, SQLite, archives ZIP (même imbriquées) et GZ ; services ArcGIS, WFS (choix de la couche) et WMS (affiché comme couche sur la carte). Les PDF et images s'affichent en aperçu, les documents Office via le visualiseur en ligne de Microsoft, les pages web et les API en lien. Les archives 7z et RAR ne peuvent pas être ouvertes par un navigateur.</li>
    <li>Les communes créées après la version du référentiel embarqué peuvent ne pas être placées sur la carte (elles restent comptées dans les rapprochements départementaux si leur code est connu) ; les arrondissements de Paris, Lyon et Marseille n'ont pas de position propre.</li>
    <li>Les comptages de la carte d'accueil reposent sur la couverture géographique <i>déclarée</i> : un jeu national ou mal renseigné n'y figure pas.</li>
    <li>Les catégories thématiques de l'accueil sont une classification propre à DataVision, pas une classification officielle.</li>
    <li>Il n'y a pas de compte : jeux suivis, historique, tableau de bord et comparateur sont gardés dans votre navigateur (stockage local). Changer de navigateur ou effacer ses données les fait disparaître ; le lien de partage du tableau de bord permet de les transmettre.</li>
    <li>Les comparaisons prêtes à lancer dépendent de jeux précis de data.gouv.fr : si un producteur supprime une colonne ou une ressource, la comparaison l'indique au lieu d'afficher un résultat faux.</li></ul></div>
  <div class="card pad" style="margin:16px 0"><h2>Auteurs</h2>
    <p style="margin:0">Conceptualisé par <b>Damballah</b> (<a href="https://github.com/damballah" target="_blank" rel="noopener">github.com/damballah</a>), réalisé avec <b>Claude Opus 5.5</b>.</p>
    <p class="small muted" style="margin:8px 0 0">Logiciel libre sous licence MIT — © 2026 Damballah Oueddo. Projet indépendant, ni édité ni validé par data.gouv.fr ou la DINUM.</p></div>
  <p class="small muted">${esc(APP.name)} ${esc(APP.version)} · règles de détection ${esc(APP.engineVersion)}.</p></div>`;
}
