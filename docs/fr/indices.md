# Indices : sources et règles des données

[English](../indices.md)

Ces règles sont appliquées dans le code (chemins entre crochets) et vérifiées par `test/index-sources.test.js`.

## Liste par défaut

Réglages > Données des indices affiche par défaut : MSCI World, MSCI ACWI, MSCI Emerging Markets,
MSCI World Momentum, MSCI USA, S&P 500, Nasdaq-100, EURO STOXX 50, STOXX Europe 600, FTSE Global All Cap et les fonds
Indépendance AM.

[`catalog.yaml`](../../catalog.yaml) ne contient que ceux-là. Tout autre indice est ajouté par l'utilisateur (ci-dessous).

## Ajouter ou retirer un indice

**Ajouter un indice** crée un indice à partir d'un nom et de sa source :

- les positions du jour d'un ETF physique qui le réplique (lien CSV, XLSX ou JSON ; les pages produit Xtrackers
  sont converties automatiquement ; les adresses privées sont refusées). Le formulaire affiche un
  avertissement, en français et en anglais, si le lien est un lien iShares : iShares bloque les serveurs, l'indice
  ne se chargerait pas sur un VPS ;
- pour un indice MSCI, son code MSCI : source de secours (nom et poids seulement), et l'indice est alors
  considéré comme classé par MSCI.

Un indice par défaut retiré de la liste peut être rajouté depuis le même panneau.

Les choix sont enregistrés en base SQLite (table `index_list`, [`src/indices-data.js`](../../src/indices-data.js))
et survivent aux redémarrages et mises à jour. **Retirer de la liste** masque un indice par défaut ou supprime un
indice ajouté. Pour un indice dont les rebalancements sont suivis, il faut
d'abord désactiver le suivi. Un indice personnalisé peut être relié à une position pour la transparence.

## Sources, dans l'ordre

Pour chaque indice, les sources sont essayées dans l'ordre et la première qui répond est utilisée :

1. **Positions du jour d'un ETF physique Xtrackers (DWS) ou SPDR (State Street), puis Amundi.** Elles répondent
   depuis un serveur et donnent le pays et le secteur de chaque société. Quand deux fournisseurs répliquent
   l'indice, le second sert de secours. L'API produit d'Amundi (EURO STOXX 50, STOXX Europe 600) est appelée en
   POST avec un corps JSON (`body` dans catalog.yaml) ; seuls ses fonds physiques conviennent, ses ETF
   Nasdaq-100 sont synthétiques.
   Le FTSE Global All Cap vient du Vanguard FTSE Global All-Cap UCITS ETF (VGLA), via l'API GraphQL de la page
   produit Vanguard (POST, en-tête `x-consumer-id`). Elle répond depuis un serveur mais ne publie que les positions
   de fin de mois (environ 7 000 lignes), par pages de 1 500 lignes : `paginate: lastItemKey` récupère toutes les
   pages. Secteurs GICS, pays en code ISO ; liquidités, futures, change et swaps sont retirés. Pas de secours.
2. **L'outil public des constituants MSCI**, en dernier : nom et poids seulement, avec parfois plusieurs mois de
   retard sur les rebalancements.

Il n'y a aucune source iShares : iShares bloque les requêtes venant d'un serveur / VPS (HTTP 403, les plages
d'adresses des hébergeurs sont refusées par sa protection anti-bot). L'API Invesco (HTTP 406), Slickcharts (HTTP 403)
et le service de pondérations Nasdaq (réponses vides) ne sont pas utilisés pour la même raison : le Nasdaq-100
n'a donc pas de source de secours pour l'instant. Pour tester toutes les sources depuis le serveur : `node src/cli.js check`.

## Alertes de source

Chaque téléchargement enregistre la source qui a répondu et celles qui ont échoué avant elle
(`src/index-source-status.js`, table `index_source_status`). Cela vaut pour les fiches d'indice, le
look-through et la vérification planifiée des rebalancements. Si la première source de la chaîne a
échoué, le patrimoine par défaut reçoit une alerte dans l'app (et une notification push si elle est
activée) :

- avertissement : un fournisseur d'ETF n'a pas répondu, les données viennent d'une source de secours ;
- alerte : aucune source n'a répondu, l'app affiche les dernières données conservées.

L'alerte se ferme d'elle-même quand la première source répond de nouveau. Un indice retiré ne
déclenche pas d'alerte.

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

Les fournisseurs sont appelés une fois par jour et par indice, pas à chaque affichage :

- **Téléchargement quotidien** (10 h, heure de Paris, `refreshAll` dans
  [`src/indices-data.js`](../../src/indices-data.js), planifié par `runPeriodicJobs`) : chaque indice de la liste
  est téléchargé une fois, l'un après l'autre. Les positions vont en base (`index_holdings`), la composition
  calculée dans `index_composition_cache`. Si toutes les sources d'un indice échouent, la copie précédente reste.
- **Look-through** : `/api/compute` lit `index_holdings`. Un indice jamais téléchargé (ajouté à l'instant) est
  téléchargé une fois puis enregistré. La composition du patrimoine est recalculée après le téléchargement
  quotidien, et en arrière-plan après chaque changement des lignes, des mouvements ou de la cible
  (`src/lens-cache.js`).
- **Fiches d'indice** : elles lisent `index_composition_cache`. **Synchroniser** force le téléchargement de l'indice.
- **Rebalancements** : chaque téléchargement quotidien est comparé au relevé précédent du même indice
  (`checkFetched` dans [`src/rebalances.js`](../../src/rebalances.js)), sans second téléchargement. Tous les indices
  de la liste sont suivis automatiquement (sauf les fonds actifs) ; désactiver le suivi d'un indice est mémorisé.
  Un changement est enregistré quand des sociétés entrent ou sortent de l'indice. Les variations de poids dues
  aux cours ne sont pas un rebalancement : entre deux téléchargements consécutifs, la rotation doit dépasser 5 %
  pour compter, et une ou deux toutes petites lignes (moins de 0,08 % au total) qui apparaissent ou disparaissent
  d'un fichier d'ETF sont ignorées comme bruit d'échantillonnage.
  Les deux relevés sont comparés société par société, avec le même regroupement que la page de détail
  (classes d'actions, alias, noms abrégés) : une société dont l'émetteur réécrit le libellé n'est ni une
  entrée ni une sortie. Les lignes à poids quasi nul (moins de 0,001 %, reliquat d'une radiation) sont
  ignorées, et hors revue d'indice une sortie suivie d'une entrée au même poids (à 5 % près) est un
  changement de nom ou d'identifiant. Les relevés gardent l'ISIN de chaque ligne quand la source le donne :
  une ligne dont l'ISIN figurait la veille sous un autre libellé reprend l'ancien libellé (même titre). Les
  descriptions de titres jumelés (« … Stapled Secs Cons of 1 Sh … ») sont retirées des noms. Hors revue,
  dans un fichier d'ETF physique, les entrées et sorties de moins de 0,005 % sont l'échantillonnage du fonds
  (lignes achetées ou vendues), pas des mouvements de l'indice, et ne comptent pas.
  La **rotation** affichée pour un changement de composition est la part de l'indice entrée ou sortie (½ des
  poids entrés + sortis) ; pour un rebalancement, c'est l'écart total des poids (½ Σ |écarts|), qui contient
  aussi l'évolution des cours de la séance (souvent 1 à 2 % sur un indice large).
  Hors revue, plus de 8 entrées / sorties entre deux relevés rapprochés signifient un fichier source
  incomplet ou reformaté (toutes les foncières absentes, par exemple) : pas d'événement, le fichier sert
  seulement de point de comparaison suivant (les relevés de ce type déjà enregistrés sont retirés une fois
  au démarrage).
  Un tel téléchargement ne remplace pas non plus la composition enregistrée (transparence, fiches des
  indices), et le suivant est encore comparé au dernier bon relevé ; après 3 téléchargements suspects de
  suite, la nouvelle composition est acceptée comme nouveau point de départ, sans événement.
  Une société absente d'un seul fichier et revenue au suivant (9 → 10 décembre 2026 : Welltower, Simon
  Property, Segro dans le MSCI World Momentum) n'est ni sortie ni entrée : chaque changement est aussi
  vérifié avec le relevé qui précède son « avant » et celui qui suit son « après » (`flickerTest`, hors
  revue, à moins de 18 jours). Hors revue, une sortie et une entrée aux noms voisins (mêmes mots, abrégés ou en moins :
  « Shopify Subordinate Voting » / « Shopify ») et aux poids proches (×1,5 au plus) sont un changement de libellé.
  **Ce qui est signalé** (alerte, notification, liste de la fiche de l'indice) dépend de l'indice
  (`rebalance_tracking` dans catalog.yaml, sinon d'après son nom) : les indices larges (`entries`, par défaut)
  ne signalent que l'entrée d'une société à 0,25 % de l'indice ou plus ; le smart beta (`changes` : momentum,
  quality, value, min vol, dividende…) signale aussi un rebalancement dont la rotation atteint 5 %. Les
  fonds actifs gardent leurs événements de rapport mensuel. Tous les changements restent enregistrés.
  Un changement n'est appelé **rebalancement** que si une revue de l'indice a pris effet entre les deux
  relevés (MSCI : clôture du dernier jour ouvré de février, mai, août et novembre ; S&P 500, Nasdaq-100,
  STOXX et autres : clôture du troisième vendredi de mars, juin, septembre et décembre, `reviewBetween`),
  ou si la rotation dépasse 5 % d'un relevé au suivant. Sinon, c'est un **changement de composition**
  (fusion, rachat, scission, radiation…).
- **Fonds actifs** (Indépendance AM) : juste avant le téléchargement quotidien, le serveur cherche un nouveau
  rapport mensuel sur le site du gérant et l'enregistre, pour que le téléchargement du jour l'utilise. Leurs
  changements sont les mouvements du gérant, comparés d'un rapport à l'autre sur la fiche du fonds, pas des
  rebalancements d'indice.
- **Alertes** : un rebalancement, ou un nouveau rapport mensuel d'un fonds actif (avec les entrées et sorties du
  gérant), est enregistré dans `index_events` et affiché en alerte dans l'app (et en push) sur le patrimoine par
  défaut, dans la langue de l'instance (`indexEventConditions` dans
  [`src/index-source-status.js`](../../src/index-source-status.js)).
- Les lignes de liquidités, futures, changes à terme et autres lignes hors actions d'un fichier d'ETF sont
  écartées ([`src/normalize.js`](../../src/normalize.js)) ; les poids sont ramenés à 100 % des sociétés gardées.
- Les compositions en cache portent la version des règles (`COMPOSITION_RULES_VERSION`) : une composition
  calculée avec des règles plus anciennes est recalculée à l'affichage suivant.
- Le suivi des rebalancements ne compare que deux relevés de la même source. Quand la source change (par exemple
  outil MSCI → ETF physique), un nouveau point de départ est enregistré au lieu d'un faux rebalancement
  ([`src/rebalances.js`](../../src/rebalances.js), `sourceChanged`).

## Écart de suivi des ETF (écart réel, frais compris)

Chaque fiche d'indice (Paramètres → Données d'indices & sources, sur ordinateur et mobile) a une carte
**ETF qui le répliquent**. Le bouton **⇄ Comparer des ETF** de la liste des indices et le bouton
**Mesurer l'écart à son indice** d'une ligne l'ouvrent directement. Calcul :
[`src/tracking-difference.js`](../../src/tracking-difference.js) (`GET /api/indices/:key/tracking`), affichage :
[`public/tracking-ui.js`](../../public/tracking-ui.js).

- **ETF comparés**, dans cet ordre : les lignes du profil reliées à l'indice (une par ISIN, avec leur code de
  cotation et leur levier), la liste par défaut de l'indice, puis les ISIN ajoutés sur la carte. La liste par
  défaut est `tracking_etfs` dans [`catalog.yaml`](../../catalog.yaml) pour un indice par défaut (les principaux
  ETF UCITS de chaque émetteur, parts capitalisantes d'abord, ETF à levier signalés), ou l'ETF de la source de
  composition pour un indice que vous avez ajouté (ISIN lu dans son adresse). Un ETF de la liste peut être masqué
  puis réaffiché ; les ISIN ajoutés (vérifiés par leur clé de contrôle) et les ETF masqués sont enregistrés pour
  toute l'instance dans la table SQLite `meta`, clés `tracking:<indice>` et `tracking-hidden:<indice>`. Un ISIN est
  cherché sur Yahoo Finance (symbole et nom), avec justETF en secours. Les ETF iShares sont acceptés ici : seuls
  leurs fichiers de composition bloquent les serveurs.
- **Cours** : cours quotidiens ajustés des distributions, en euros (`fetchHistory`) : tous les frais du fonds sont
  inclus (frais courants, coûts de swap ou de prêt de titres, retenues à la source sur les dividendes). Mis en
  cache pour la journée. Les cours ajustés de Yahoo oublient parfois les dividendes d'une part distribuante
  européenne : les listes par défaut privilégient donc les parts capitalisantes.
- **Indice** : la série quotidienne du backtest (MSCI net en euros, S&P 500 rendement global brut, Nasdaq-100
  cours plus dividende estimé). S&P 500 et Nasdaq-100 sont signalés : les ETF européens suivent le S&P 500 net,
  donc l'écart affiché est plus défavorable d'environ 0,2 à 0,3 %/an que celui de l'émetteur, mais juste pour le
  backtest, qui utilise la même série brute. Pour un ETF à levier journalier, l'indice est reconstitué jour par
  jour comme dans le backtest : `L × rendement de l'indice − (L − 1) × €STR × jours/360`. Un indice sans série
  (EURO STOXX 50, STOXX Europe 600, FTSE Global All Cap, fonds actifs) compare les ETF à celui qui a l'historique
  le plus long.
- **Périodes** : chaque ETF est mesuré sur 1, 3, 5 et 10 ans jusqu'à son dernier cours, et depuis son lancement.
  Un ETF récent ne raccourcit donc jamais la période des autres : il affiche « trop récent » pour les périodes
  qu'il ne couvre pas, et deux ETF se comparent dans la même colonne. Tri : mes lignes d'abord, puis du meilleur
  au moins bon sur la plus longue période qu'ils ont tous les deux.
- **Chiffres** : écart = rendement annualisé de l'ETF − rendement annualisé de l'indice (négatif : l'ETF a fait
  moins bien) ; tracking error = écart-type des écarts de rendement mensuels × √12 (6 mois minimum), sur 5 ans ou
  la plus longue période disponible ; écart cumulé depuis le lancement (courbe) ; écart par année civile.
- **Utiliser dans le backtest** : enregistre l'écart sur 5 ans (sinon 3 ans, sinon depuis le lancement s'il a au
  moins un an) comme écart de suivi de la stratégie « Ma cible » pour cet indice et ce levier (réglage du profil `backtestTd`, clé `indice|levier`). La valeur enregistrée est le retard
  continu `−ln(écart cumulé) / années`, la forme que le backtest retire jour après jour, soit l'écart annuel divisé
  par (1 + rendement de l'indice).
