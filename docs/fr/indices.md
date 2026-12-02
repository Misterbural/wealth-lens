# Indices : sources et règles des données

[English](../indices.md)

Ces règles sont appliquées dans le code (chemins entre crochets) et vérifiées par `test/index-sources.test.js`.

## Liste par défaut

Réglages > Données des indices affiche par défaut : MSCI World, MSCI ACWI, MSCI Emerging Markets,
MSCI World Momentum, S&P 500, Nasdaq-100, EURO STOXX 50, STOXX Europe 600 et les fonds Indépendance AM.

Les autres indices du catalogue (`default: false` dans [`catalog.yaml`](../../catalog.yaml) : MSCI World Quality,
MSCI USA, MSCI USA Quality, MSCI USA Quality Advanced Target Select, CAC 40) restent disponibles via
**Ajouter un indice**, et les positions ou cibles déjà liées à l'un d'eux continuent de fonctionner.

## Ajouter ou retirer un indice

**Ajouter un indice** propose les indices du catalogue, ou crée un indice personnalisé avec sa propre source :

- les positions du jour d'un ETF physique qui le réplique (lien CSV, XLSX ou JSON ; les pages produit iShares
  et Xtrackers sont converties automatiquement ; les adresses privées sont refusées) ;
- éventuellement un code d'indice MSCI, utilisé en secours (nom et poids seulement).

Les choix sont enregistrés en base SQLite (table `index_list`, [`src/indices-data.js`](../../src/indices-data.js))
et survivent aux redémarrages et mises à jour. **Retirer de la liste** masque un indice du catalogue (il peut
être rajouté) ou supprime un indice personnalisé. Pour un indice dont les rebalancements sont suivis, il faut
d'abord désactiver le suivi. Un indice personnalisé peut être relié à une position pour la transparence.

## Sources, dans l'ordre

Pour chaque indice, les sources sont essayées dans l'ordre et la première qui répond est utilisée :

1. **Positions du jour d'un ETF physique Xtrackers (DWS) ou SPDR (State Street).** Elles répondent depuis un
   serveur et donnent le pays et le secteur de chaque société.
2. **iShares**, en secours. iShares refuse la plupart des serveurs / VPS (HTTP 403), mais répond depuis une
   connexion personnelle.
3. **L'outil public des constituants MSCI**, en dernier : nom et poids seulement, avec parfois plusieurs mois de
   retard sur les rebalancements.

Pour tester toutes les sources depuis le serveur : `node src/cli.js check`.

## Une seule classification par société, MSCI d'abord

- Une source qui réplique un indice MSCI est marquée `classification: msci`.
- La référence pays / secteurs (`reference-snapshot.json.gz` dans le dossier de données, construite au démarrage
  depuis la liste `reference` de `catalog.yaml`, rafraîchie tous les 30 jours) place les lignes classées par MSCI
  en premier ([`src/reference.js`](../../src/reference.js), `buildReference` dans
  [`src/portfolio.js`](../../src/portfolio.js)).
- Quand une société est identifiée sans ambiguïté dans la référence (ISIN, nom normalisé ou alias connu), son
  pays, son secteur et son nom affiché viennent de la référence, quel que soit l'indice affiché. Une même société
  n'a donc jamais deux pays ou deux secteurs selon l'indice, et quand MSCI et S&P / STOXX ne sont pas d'accord,
  c'est MSCI qui l'emporte. Seule exception : une ligne classée par MSCI n'est jamais remplacée par une ligne de
  référence qui ne l'est pas.
- Une société absente de la référence garde la classification de sa source, complétée par un rapprochement de
  noms plus souple.

Pour reconstruire la référence à partir de fichiers téléchargés à la main :
`node src/cli.js reference msci:ACWI.csv ITOT.csv` (`msci:` indique un fichier classé par MSCI).

## Même société, noms différents

Chaque émetteur écrit les noms à sa façon (`NVIDIA`, `NVIDIA CORP`, `NVIDIA Corporation`). Les sociétés sont
rapprochées par ISIN, puis par une clé de nom normalisée qui ignore formes juridiques, classes d'actions et
abréviations courantes ([`src/normalize.js`](../../src/normalize.js)), puis par les alias connus des sociétés
renommées ([`src/aliases.js`](../../src/aliases.js)), le code boursier américain, et un rapprochement souple
strict entre sources différentes ([`src/portfolio.js`](../../src/portfolio.js)). Le nom affiché perd sa forme
juridique finale et reprend celui de la référence quand il existe : une société s'écrit pareil dans tous les indices.

## Caches et suivi des rebalancements

- Les compositions en cache portent la version des règles (`COMPOSITION_RULES_VERSION`) : une composition
  calculée avec des règles plus anciennes est recalculée à l'affichage suivant.
- Le suivi des rebalancements ne compare que deux relevés de la même source. Quand la source change (par exemple
  outil MSCI → ETF physique), un nouveau point de départ est enregistré au lieu d'un faux rebalancement
  ([`src/rebalances.js`](../../src/rebalances.js), `sourceChanged`).
