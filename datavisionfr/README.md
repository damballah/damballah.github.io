# DataVision France

![DataVision France : explorer, comprendre et visualiser les jeux de données de data.gouv.fr](img/presentation.png)

**Explorer · Comprendre · Visualiser** les jeux de données publics de [data.gouv.fr](https://www.data.gouv.fr).

👉 **Utiliser le site : [damballah.github.io/datavisionfr](https://damballah.github.io/datavisionfr/)**

DataVision France est un site web qui rend les données publiques françaises lisibles en un clic. Vous cherchez un sujet (« accidents », « écoles », « eau potable », le nom de votre commune…), vous ouvrez un jeu de données, et le site télécharge le fichier, le lit **en entier**, en décrit chaque colonne, propose des graphiques adaptés et, quand les données s'y prêtent, une **carte de France interactive**.

Rien à installer, pas de compte, pas de clé d'API : le site interroge directement les API publiques de data.gouv.fr. Tout le catalogue est accessible, **plus de 78 000 jeux de données**, et un jeu publié ce matin est trouvable tout de suite.

---

## Sommaire

1. [Utiliser le site en ligne](#1-utiliser-le-site-en-ligne)
2. [Ce que fait le site](#2-ce-que-fait-le-site)
3. [Utiliser DataVision en interne](#3-utiliser-datavision-en-interne)
4. [Publier votre propre copie sur GitHub Pages](#4-publier-votre-propre-copie-sur-github-pages)
5. [Fiabilité : ce que le site affiche, et ce qu'il n'affiche pas](#5-fiabilité--ce-que-le-site-affiche-et-ce-quil-naffiche-pas)
6. [Architecture](#6-architecture)
7. [Tests](#7-tests)
8. [Limites connues](#8-limites-connues)
9. [Licences](#9-licences)

---

## 1. Utiliser le site en ligne

Ouvrez **https://damballah.github.io/datavisionfr/** dans un navigateur récent (Chrome, Edge, Firefox, Safari), sur ordinateur, tablette ou téléphone.

### Prise en main en 4 étapes

1. **Cherchez** : tapez un mot-clé dans la barre de recherche en haut, ou parcourez l'accueil (jeux récents, les plus consultés, les plus réutilisés, « Avec carte »).
2. **Affinez** dans **Explorer** : filtres (mise à jour, type de données, format, maille géographique, producteur, zone, période couverte, licence, « Avec cartes ») et tris (pertinence, dates, popularité, ordre alphabétique A → Z / Z → A). Chaque choix affiche son nombre de résultats.
3. **Ouvrez un jeu** : le site lit la ressource principale et affiche six onglets : *Vue d'ensemble*, *Graphiques*, *Carte*, *Tableau*, *Ressources*, *Informations*. Changez de ressource avec la liste en haut de la fiche.
4. **Exploitez** : filtrez, cliquez sur un département de la carte pour filtrer toute la ressource, exportez (PNG, SVG, CSV, JSON, Excel), partagez la vue exacte par lien, éditez un rapport PDF.

### Astuces

- **Ma commune** : tapez un nom de commune ou un code postal (ex. Marseille, 13001, Lyon) pour voir ses chiffres clés et tous les jeux qui la concernent, y compris les jeux nationaux filtrés sur elle.
- **Thème** : le sélecteur 🎨 en haut à droite propose cinq habillages (Standard, Atlas, Terminal, Journal, Pop), chacun en mode jour et nuit (bouton ☾ à côté). On peut aussi imposer un habillage par l'adresse : `…/datavisionfr/?habillage=terminal`.
- **Mon espace** : suivez des jeux (☆ Suivre) pour être prévenu de leurs mises à jour, retrouvez votre historique et épinglez graphiques et cartes dans un tableau de bord partageable. Tout est enregistré **dans votre navigateur**, rien n'est envoyé ailleurs.
- **Fichier déjà téléchargé** : sur la fiche d'un jeu, « 📂 Analyser le fichier téléchargé » lit un fichier de votre ordinateur (archives .zip et .gz comprises). Le fichier ne quitte pas votre machine.

---

## 2. Ce que fait le site

| Page | Contenu |
|---|---|
| **Accueil** | Recherche, nombre réel de jeux du catalogue, carte de France des jeux par département, thèmes, onglets *Mis à jour*, *Nouveaux*, *Plus consultés*, *Plus réutilisés*, *Avec carte*, et alerte sur les jeux suivis mis à jour. |
| **Explorer** | Recherche plein texte, filtres avec comptages, tris (dont alphabétique), pagination. |
| **Fiche d'un jeu** | Synthèse, profil de chaque colonne (type, rôle, remplissage, statistiques), graphiques recommandés et constructeur de graphiques, carte (aplats département/région, cercles par commune, points GPS, géométries, couches WMS), carte animée année par année, tableau complet avec tri et filtres, ressources, informations, exports, partage, intégration `<iframe>`, rapport PDF, signalement d'un problème au producteur. |
| **Carte** | Le catalogue par département ou par région. |
| **Comparer** | Séries issues de jeux différents (contrôle des unités, des périodes communes, indice base 100, jamais de double axe), comparaisons prêtes à lancer sur des jeux réels, croisement de deux jeux (ratio, par exemple pour 1 000 habitants) avec carte et classement. |
| **Ma commune** | Chiffres clés (population, part du département, de la région, de la France), jeux de la commune, de son département et de sa région, jeux nationaux détaillés par commune, historique des communes consultées (supprimable). |
| **Mon espace** | Jeux suivis, récemment consultés, tableau de bord. |
| **À propos** | Méthode, sources, formats, limites. |

**Formats lus** : CSV/TSV/TXT, JSON, JSON Lines, GeoJSON, Excel (.xlsx, .xls), OpenDocument (.ods), Parquet et GeoParquet, Shapefile, KML/KMZ, GPX, XML/GML, GeoPackage, SQLite, ZIP (même imbriqués), GZ ; services ArcGIS, WFS et WMS. PDF et images en aperçu, documents Office via le visualiseur en ligne de Microsoft, pages web et API en lien. Les archives 7z et RAR ne peuvent pas s'ouvrir dans un navigateur.

---

## 3. Utiliser DataVision en interne

« En interne », c'est faire tourner **votre propre copie** du site : sur votre PC pour l'essayer ou le modifier, ou sur un serveur de votre organisation (intranet). Le site est entièrement **statique** : de simples fichiers HTML, CSS et JavaScript, sans base de données, sans compilation, sans dépendance à installer.

### 3.1 Récupérer le site

- Sur la page du dépôt GitHub : bouton **Code › Download ZIP**, puis décompressez l'archive ;
- ou en ligne de commande : `git clone https://github.com/damballah/datavisionfr.git`

> ⚠ Ouvrir `index.html` par un double-clic **ne fonctionne pas** : les navigateurs bloquent alors les modules JavaScript par sécurité (le site affiche un message explicatif). Il faut passer par un petit serveur web, comme expliqué ci-dessous.

### 3.2 Sur votre ordinateur

Il faut [Python 3](https://www.python.org/downloads/) (déjà présent sur macOS et la plupart des Linux).

**Windows** : double-cliquez sur **`lancer.bat`**. Le navigateur s'ouvre sur `http://localhost:8000`. Laissez la fenêtre noire ouverte pendant l'utilisation ; fermez-la pour arrêter le site.

**macOS / Linux** : dans un terminal, depuis le dossier du site :

```
python3 serveur.py
```

puis ouvrez `http://localhost:8000`. Pour un autre port : `python3 serveur.py 8080`.

`serveur.py` est un serveur minimal qui désactive le cache du navigateur : chaque modification des fichiers est visible au simple rechargement de la page, ce qui est pratique pour adapter le site.

### 3.3 Sur un serveur de votre organisation (intranet)

Copiez le dossier tel quel sur n'importe quel serveur de fichiers statiques : **Apache, Nginx, IIS, Caddy**, un partage web… Aucune configuration particulière n'est nécessaire. Seule vérification : le serveur doit envoyer les fichiers `.js` avec le type `text/javascript` (c'est le cas par défaut sur les serveurs récents) et les fichiers `.wasm` avec le type `application/wasm` (utile seulement pour lire les GeoPackage et SQLite).

Exemple Nginx :

```nginx
server {
    listen 80;
    server_name datavision.intranet.local;
    root /var/www/datavisionfr;
    index index.html;
}
```

Le site peut être placé à la racine d'un domaine ou dans un sous-dossier : tous les chemins sont relatifs.

### 3.4 Accès réseau nécessaire

Même installé en interne, le site lit les données **en direct** sur Internet. Les postes des utilisateurs (pas le serveur) doivent pouvoir joindre :

| Adresse | Usage |
|---|---|
| `www.data.gouv.fr` | Catalogue, recherche, fiches des jeux |
| `tabular-api.data.gouv.fr` | Fichiers convertis par data.gouv.fr, profils des colonnes |
| `static.data.gouv.fr` et les sites des producteurs | Téléchargement des fichiers de données |
| `tiles.openfreemap.org` | Fond de carte |
| `cdn.sheetjs.com` | Lecture des anciens fichiers Excel `.xls` uniquement |
| `view.officeapps.live.com` | Aperçu des documents Word/PowerPoint uniquement |

Derrière un proxy d'entreprise, ces adresses doivent être autorisées. Sans accès à Internet, seule l'analyse de fichiers locaux (« 📂 Analyser le fichier téléchargé ») reste possible, sans fond de carte.

### 3.5 Vos données restent chez vous

Le site n'a ni serveur applicatif, ni statistiques de visite, ni cookies. Les favoris, l'historique, le tableau de bord et les réglages sont stockés dans le navigateur de chaque utilisateur (`localStorage`). Un fichier analysé depuis l'ordinateur est lu dans le navigateur et n'est envoyé nulle part.

---

## 4. Publier votre propre copie sur GitHub Pages

C'est ainsi qu'est publié le site officiel.

1. Créez un dépôt nommé **`datavisionfr`** et déposez-y le contenu du dossier (avec `index.html` à la racine du dépôt).
2. Dans le dépôt : **Settings › Pages**, *Source* : « Deploy from a branch », branche `main`, dossier `/ (root)`, puis **Save**.
3. Après une à deux minutes, le site est en ligne sur `https://<votre-compte>.github.io/datavisionfr/`.

Variante : placer le dossier `datavisionfr/` dans votre dépôt `<votre-compte>.github.io` donne la même adresse.

Aucune clé d'API, aucune action GitHub, aucune compilation. Les mises à jour se font en remplaçant les fichiers.

---

## 5. Fiabilité : ce que le site affiche, et ce qu'il n'affiche pas

Le site n'invente rien : chaque chiffre vient des données ou des API de data.gouv.fr, et ce qui n'est pas vérifiable est signalé comme tel.

- **Lecture complète** : aucun fichier n'est tronqué ni échantillonné. La seule limite est la mémoire du navigateur : au-delà d'environ 300 millions de cellules, la lecture s'arrête et le site l'annonce, avec le nombre de lignes lues.
- **Nombre de jeux** : l'API de recherche plafonne son total à 10 000. Le site affiche le vrai nombre, tiré d'un autre champ de la même réponse, ou « plus de 10 000 » s'il n'est pas disponible. L'API ne permet de parcourir que les 10 000 premiers résultats d'une recherche, ce que le site indique sous la pagination.
- **Icône de carte** : elle n'apparaît que si une ressource lisible contient réellement de quoi cartographier (fichier géographique, service cartographique, ou colonne reconnue comme commune, code postal, département, région ou coordonnées). La zone déclarée par le producteur ne suffit pas.
- **Tri alphabétique** : data.gouv.fr ne sait pas classer ses jeux par titre. DataVision charge tous les résultats et les classe lui-même dans l'ordre du dictionnaire, ce qu'il fait jusqu'à 2 000 résultats ; au-delà, il demande d'affiner plutôt que d'afficher un ordre faux.
- **Rapprochements géographiques** : le site affiche le taux de lignes reconnues et la liste des valeurs non reconnues.

---

## 6. Architecture

Le site est statique : le travail qu'aurait fait un serveur est réalisé dans le navigateur, dans un *Web Worker* qui ne bloque pas l'interface, et le plus lourd est délégué à l'API tabulaire de data.gouv.fr.

```
datavisionfr/
├── index.html          page unique (navigation par #/…)
├── lancer.bat          lancement local sous Windows
├── serveur.py          serveur local sans cache
├── css/                styles, habillages, polices
├── img/logo/           logos et icônes d'onglet par habillage
├── js/                 code de l'application
├── data/geo/           référentiel des communes, départements, régions et contours
├── vendor/             bibliothèques incluses (aucun téléchargement à l'installation)
└── tests/              tests du moteur de lecture
```

| Module | Rôle |
|---|---|
| `js/api.js` | Connecteurs aux API catalogue et tabulaire (délais, nouvelles tentatives, cache, annulation, nombre réel de résultats) |
| `js/access.js`, `js/loader.js` | Choix de la méthode de lecture d'une ressource d'après ses métadonnées réelles, repli automatique sur l'API tabulaire |
| `js/mapcheck.js` | Vérification des jeux réellement cartographiables (avec cache) |
| `js/engine/parse.js`, `csvstream.js`, `sources.js` | Lecture en flux de tous les formats, décompression zip/gzip, détection d'encodage |
| `js/engine/store.js` | Stockage en colonnes avec dictionnaire de valeurs (mémoire réduite) |
| `js/engine/xml.js`, `wkb.js`, `gpkg.js` | KML, GPX, XML, ODS, services WMS/WFS ; géométries binaires ; GeoPackage et SQLite |
| `js/engine/detect.js` | Profilage des colonnes et détection de leur rôle, avec scores de confiance |
| `js/engine/georef.js` | Référentiels territoriaux, codes communes (anciens codes compris), Lambert 93 → WGS84 |
| `js/engine/aggregate.js`, `recommend.js` | Filtres, regroupements, agrégations ; recommandation de graphiques justifiés |
| `js/engine/worker.js` | Worker : téléchargement, lecture, profilage, requêtes |
| `js/ui/*` | Graphiques (ECharts), carte (MapLibre), tableau, exports, tuiles du tableau de bord |
| `js/views/*` | Les pages du site |

Stratégie de lecture d'une ressource :

1. lecture directe et complète si le serveur du producteur l'autorise ;
2. sinon, export CSV complet de l'API tabulaire de data.gouv.fr, lu en flux ;
3. documents en aperçu, couches WMS sur la carte, pages web et API en lien ;
4. sinon, explication claire et proposition d'analyser le fichier téléchargé.

---

## 7. Tests

Avec [Node.js](https://nodejs.org/) 18 ou plus, depuis le dossier du site :

```
node tests/engine.test.mjs
node tests/formats.test.mjs
```

Ils couvrent la normalisation des codes territoriaux, la conversion Lambert 93, les CSV « à la française » (point-virgule, virgule décimale, Latin-1, lignes de titre), les séries temporelles, les jointures départementales, communales et GPS, le JSON imbriqué, le GeoJSON, les garde-fous (page HTML au lieu de données, ZIP piégé), la distinction valeur absente / zéro, un CSV de 200 000 lignes lu par morceaux, ainsi que KML, KMZ, GPX, XML et ODS. GeoPackage et SQLite se vérifient dans le navigateur.

---

## 8. Limites connues

- Certains fichiers ne peuvent pas être lus depuis un navigateur : leur serveur l'interdit et l'API tabulaire ne les a pas convertis. Le site l'explique et propose de les analyser après téléchargement.
- Un fichier énorme est limité par la mémoire du navigateur (arrêt annoncé clairement).
- La recherche ne parcourt que les 10 000 premiers résultats (limite de l'API de data.gouv.fr) ; le tri alphabétique est limité à 2 000 résultats.
- Les favoris, l'historique et le tableau de bord sont propres à chaque navigateur : ils ne se synchronisent pas d'un appareil à l'autre.
- Les archives 7z et RAR ne sont pas lisibles.

---

## 9. Licences

- **Auteurs** : conceptualisé par Damballah ([github.com/damballah](https://github.com/damballah)), réalisé avec Claude Opus 5.5.
- **Code** : licence MIT, © 2026 Damballah Oueddo (voir `LICENSE`).
- **Bibliothèques incluses** dans `vendor/` : Apache ECharts (Apache-2.0), MapLibre GL JS (BSD-3-Clause), PapaParse, hyparquet, hyparquet-compressors, fflate, read-excel-file, sql.js (MIT), shapefile (BSD-3-Clause) ; polices Fraunces, IBM Plex, VT323, Archivo, Source Serif 4, Space Grotesk (SIL Open Font License).
- **Référentiels géographiques** : INSEE et IGN, Licence Ouverte.
- **Fond de carte** : OpenFreeMap, © contributeurs OpenStreetMap.
- **Données** : elles restent celles de leurs producteurs, sous leurs propres licences, indiquées sur chaque fiche.

DataVision France est un projet indépendant : il n'est ni édité ni validé par data.gouv.fr ou la DINUM.
