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
  Le détail de la fiche est gardé en mémoire tant que la composition, sa date de synchronisation, les
  rebalancements ou l'entrée du catalogue ne changent pas, et il est reconstruit pour chaque indice après le
  téléchargement de 10 h et au préchargement nocturne (`warmIndexDetails`). La fiche s'affiche dès la composition lue ; le détail du dernier rebalancement ou rapport du gérant arrive
  ensuite. L'historique des rebalancements (relevés) est lu une fois, puis gardé en mémoire jusqu'à l'ajout ou la
  modification d'un relevé.
- **Préchargement nocturne** (à partir de 5 h, heure de Paris, ou au premier passage après un redémarrage ;
  `warmIndexPages` dans [`src/server.js`](../../src/server.js), lancé en arrière-plan par `runPeriodicJobs`) : il lit
  la liste des indices (donc l'historique des rebalancements), puis calcule la carte des ETF de chaque indice pour
  le profil par défaut, un indice à la fois : les cours Yahoo (gardés la journée) et les fiches justETF (gardées
  une semaine) sont déjà là à l'ouverture.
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

Un panneau léger à part (volet latéral sur ordinateur, panneau du bas sur mobile) qui ne charge jamais la
composition de l'indice. Trois entrées : le bouton **Écart à son indice (frais compris)** d'une ligne (ETF
seulement, pas les fonds actifs ni d'épargne salariale) montre cette ligne seule : écart par an, frais et hors
frais en grand, courbe de l'écart cumulé, **Utiliser dans le backtest**, le reste replié, et **Comparer à
d'autres ETF de cet indice** ; **‹ <ligne>** ramène à la ligne. Le bouton **ETF qui répliquent** d'une fiche
d'indice (pas sur les fonds actifs) et **⇄ Comparer des ETF** de la liste des indices ouvrent directement la
comparaison, par-dessus la page, qui reste où elle était. Rien n'est chargé avant l'ouverture du panneau. Calcul :
[`src/tracking-difference.js`](../../src/tracking-difference.js) (`GET /api/indices/:key/tracking?selected=<ids>`),
fiches ETF : [`src/etf-info.js`](../../src/etf-info.js), affichage : [`public/tracking-ui.js`](../../public/tracking-ui.js).

- **ETF UCITS seulement**, pour l'instant : listes du catalogue, liste justETF et ISIN ajoutés ne gardent que les
  ETF domiciliés dans l'Espace économique européen (ISIN commençant par IE, LU, FR, DE… ; `isUcitsIsin`). Le FTSE
  Global All Cap s'appuie sur le Vanguard FTSE Global All-Cap UCITS ETF (VGLA, IE000VAHT5T0), pas sur le VT américain.
- **Liste d'ETF** : les lignes du profil reliées à l'indice (une par ISIN ; une ligne vendue, à 0 part, reste
  affichée mais n'est pas sélectionnée), la liste de l'indice, puis les ETF ajoutés sur la carte. Seulement des
  ETF : une ligne du profil qui n'en est pas un (fonds d'épargne salariale à code français `QS…`, ou ISIN inconnu
  de justETF, retenu une semaine dans `etf_info`) est écartée, même reliée à l'indice. Comparer un fonds actif
  relève de l'onglet Performance. La liste est
  `tracking_etfs` dans [`catalog.yaml`](../../catalog.yaml) pour un indice par défaut (ISIN, nom, éligibilité PEA,
  symbole Yahoo, levier et devise de l'indice à levier, `since` quand les données d'avant sont inutilisables, `note`
  pour une particularité dite à la sélection), ou l'ETF de la source de
  composition pour un indice que vous avez ajouté (ISIN lu dans son adresse). Encours et frais sont des données de
  marché, lues en direct (plus bas), pas enregistrées dans le dépôt ; des frais ne sont écrits dans le catalogue que
  pour un ETF que justETF ne référence pas encore.
- **Fiches** : une ligne pleine largeur par ETF (ticker, nom, ISIN, premier cours retenu pour la mesure, encours, prix de la part avec sa devise, frais,
  badges PEA et ×2), sélectionnée d'un clic (contour de la couleur de sa courbe),
  groupées éligibles au PEA / hors PEA, par encours. Affichées : mes lignes, les 3 plus gros ETF éligibles au PEA
  et les 3 plus gros autres de la liste, et ceux que j'ai ajoutés ; un ETF sans historique de cours n'est pas affiché (sauf si je l'ai ajouté). **+ Ajouter un ETF** propose les
  autres ETF de l'indice (le reste de la liste, puis tous ceux que justETF référence pour l'indice, clé `justetf`
  du catalogue), avec une recherche, ou n'importe quel ISIN (clé de contrôle vérifiée). Un ETF ajouté depuis là est
  épinglé sur la carte ; les ajouts sont enregistrés pour toute l'instance dans la table SQLite `meta`, clé
  `tracking:<indice>`, et seuls eux peuvent être retirés.
- **Sélection** : mes lignes sont sélectionnées par défaut ; sans ligne, le plus gros ETF sans levier seulement. Sélectionner
  ou décocher recalcule la comparaison sur la **plus longue période commune des ETF sélectionnés** (le plus jeune fixe le
  départ). Résumé : écart total sur la période, écart par an, frais (TER) et **hors frais** = écart par an + frais
  (négatif : le fonds a perdu plus que ses frais affichés ; positif : prêt de titres ou fiscalité des dividendes
  plus favorable), tracking error ; en grand quand un seul ETF est sélectionné, en tableau sinon. Courbe : écart cumulé
  de chaque ETF sélectionné, de la couleur de sa fiche, lissé par une moyenne glissante centrée (7 mois sur 4 ans et
  plus, 5 dès 18 mois, 3 en dessous ; la fenêtre se resserre aux deux bouts : la courbe part de 0 et finit sur
  l'écart réel). Un saut d'une seule séance de la valeur liquidative officielle (0,25 % ou plus, et qui reste : XDEM,
  +0,34 % le 03/04/2018) garde sa marche nette et sa date est écrite sous la courbe. Dessous, repliés : écart par an sur 1, 3, 5, 10 ans et depuis le
  lancement de chaque ETF affiché (chacun sur ses propres périodes), et année par année pour les ETF sélectionnés.
- **Indices à levier** : MSCI World ×2, MSCI ACWI ×2, MSCI USA ×2 et Nasdaq-100 ×2 (`leveraged_indices` dans
  [`catalog.yaml`](../../catalog.yaml), clé `<base>_x2`) ont leur propre fiche, juste après leur indice de base, avec
  leur liste d'ETF (LWLD, SC2X, CL2, LQQ). Mêmes sociétés que l'indice de base : la fiche reprend sa composition et ses
  sources, sans téléchargement ni suivi des rebalancements propres. Une ligne reste rattachée à l'indice de base avec
  son levier (CL2 : MSCI USA, ×2) et apparaît sur la fiche ×2, plus sur celle de base ; son bouton « Mesurer
  l'écart » ouvre la fiche ×2. MSCI ne publie pas gratuitement les niveaux de ses indices à levier (l'outil public de
  fin de journée ne renvoie rien pour eux, ex. MSCI USA Leveraged 2x, code 137619) : l'indice est reconstitué à
  partir de la série de base (plus bas).
- **Fiches ETF** : page justETF en français (`etf-profile.html?isin=`) : nom, ticker, éligibilité PEA, TER, taille
  du fonds, date de lancement, réplication, distribution, devise du fonds et cotations (place, devise, ticker →
  symbole Yahoo). En cache une semaine dans la table SQLite `etf_info` (l'ancienne copie reste servie si justETF ne
  répond pas) ; la page de liste de l'indice est en cache une semaine dans `meta` (`justetf-list:<page>`).
- **Valeurs liquidatives d'abord** : pour un ETF Amundi (ou ex-Lyxor) capitalisant, la mesure prend ses valeurs
  liquidatives officielles, au service public qui alimente les fiches de fonds d'Amundi (`amundiEtfNav` dans
  [`src/quotes.js`](../../src/quotes.js) : POST, sans clé, 10 ans environ, en cache pour la journée ; sans réponse :
  cours de bourse, nouvel essai après 30 minutes). Elles sont calculées sur les mêmes clôtures et au même change que
  l'indice : l'écart est juste à quelques centièmes de point près, sans aucun lissage. Un jour où l'indice
  n'a pas de niveau (férié) est ignoré. Une valeur en dollars est
  convertie au change de l'indice lui-même (plus bas), un regroupement de parts (CL2, 300 pour 1, octobre 2023) est
  annulé, et les cours de bourse prennent le relais avant la première valeur. `since`, dans le catalogue, écarte les
  années où une part aujourd'hui capitalisante versait encore des dividendes (UST jusqu'en juillet 2019, MSE jusqu'en
  décembre 2020). Le panneau dit sur quoi repose chaque chiffre. Les ETF
  Xtrackers capitalisants font de même avec le graphique public de leur fiche, depuis leur lancement
  ([`src/xtrackers.js`](../../src/xtrackers.js)).
- **Cours de bourse sinon** : cours quotidiens Yahoo Finance ajustés des distributions (en cache pour la journée) : le
  symbole de la ligne, celui du catalogue, puis les cotations en euros de la fiche, puis une recherche Yahoo par ISIN.
  Une série doit être à jour (dernier cours à moins de 10 jours, non figé) ; sinon la série de rendement global de
  justETF sert à la mesure seulement (jamais aux valorisations : elle est ajustée vers l'avant et arrondie ; ses
  copies du dernier cours les week-ends et jours fériés sont retirées). Nettoyage avant la mesure : à partir de 5 cours
  identiques d'affilée, seul le premier est gardé ; les 20 premières séances d'une cotation sont écartées ; un pic d'un
  jour qui revient en 3 séances est écarté ; un saut de ×2,5 ou plus (changement d'unité) est remis à l'échelle, au
  rapport de parts rond le plus proche s'il en est à moins de 1 %. La taille d'un tel saut est le rapport ETF / indice
  médian des 5 séances d'après moins celui des 5 d'avant : un premier cours faux ne décale pas tous les suivants. Quand
  une cotation est passée du dollar à l'euro sans conversion (plusieurs ETF iShares et Invesco de Xetra, de 2008 à début
  2011), tout ce qui précède le dernier passage est abandonné.
- **Lissage** : Paris clôture à 17 h 30, l'indice prend la clôture de chaque marché et le change de 16 h à Londres. Sur des
  cours de bourse, le rapport ETF / indice varie donc de 0,3 à 0,5 % d'un jour à l'autre sans que le fonds y soit pour
  rien. Les deux extrémités prennent la moyenne tronquée du rapport sur les 20 dernières séances (sans les 4 plus hautes
  ni les 4 plus basses) : la **même fenêtre au départ et à l'arrivée**, si bien que la première date mesurable est la
  20e séance utilisable. Vérifiée face aux valeurs liquidatives officielles, l'erreur sur un an passe de 0,3 à 0,12 point
  environ (0,4 pour les pays émergents, dont les bourses ferment des heures plus tôt). Sous 40 séances de cours de
  bourse, rien n'est affiché.
- **Période** : la fin est la dernière séance où chaque ETF sélectionné a réellement un cours, au plus tard à la dernière
  date de l'indice ; la séance du jour, inachevée, n'est jamais prise.
- **Indice** : la série quotidienne du backtest, dividendes nets réinvestis, avec son niveau en euros et en dollars. Les
  indices MSCI viennent de MSCI dans les deux devises. S&P 500 : cours plus 70 % du dividende (la retenue de 30 % de
  l'indice net que suivent les ETF européens). Nasdaq-100 : cours plus dividende net estimé année par année (signalé :
  juste à environ 0,05 point par an). Si MSCI refuse le serveur (HTTP 403, vu en décembre 2026), les séries World,
  ACWI, USA, Emerging Markets et World Momentum se prolongent avec les niveaux officiels en dollars que publie l'ETF
  Xtrackers du même indice (même base, avec une semaine de retard environ). Le change du fixing vient du MSCI ACWI :
  en dollars chez Xtrackers, et en euros par calcul inverse de sa version ×2 (SC2X). Vérifié sur sept semaines : à
  0,0001 % des niveaux de MSCI. Europe et World Quality gardent leurs derniers points. Une série en retard de plus de
  trois semaines est signalée dans le panneau. Dès que MSCI répond, ses niveaux remplacent les autres. Les deux sont convertis au change que donnent les deux niveaux de MSCI, le fixing de
  16 h à Londres, celui des ETF aussi ; cours de référence BCE si MSCI manque.
- **ETF à levier** : l'indice est reconstitué jour par jour, `L × rendement de l'indice − (L − 1) × taux au jour le jour ×
  jours/360`, dans la devise où son indice à levier est calculé : en euros avec l'€STR (CL2), ou en dollars avec les Fed
  funds puis le SOFR, converti en euros une seule fois (LWLD, LQQ). Le rendement et la conversion viennent des deux
  niveaux officiels de l'indice : aucun change de marché n'intervient. Le taux (`usd_rate`) vient de la Fed de New York,
  sinon des bons du Trésor à 13 semaines de Yahoo (^IRX), jusqu'à 0,4 point par an de différence en 2022. La devise vient du
  catalogue (`leverage_base`, vérifiée sur les valeurs liquidatives), sinon de celle qui colle le mieux à l'ETF au jour
  le jour (pas de la devise du fonds : LQQ est une part en euros d'un indice en dollars). Le backtest fait de même
  (`LEVERAGE_BASE` dans [`src/backtest-engine.js`](../../src/backtest-engine.js)). Les versions « Select » de MSCI
  (`leverage_rule: select`, MSCI ACWI ×2 suivi par SC2X) ont une autre règle publiée : le levier du jour est multiplié
  par [LI(t−2) ÷ EI(t−2)] ÷ [LI(t−1) ÷ EI(t−1)] (LI : indice à levier, EI : son indice de base), sans marge sur l'€STR.
  Vérifié sur les 107 niveaux publiés par Xtrackers : identique, là où le ×2 simple finit 0,18 point trop haut en cinq mois.
- **Sans série d'indice** (EURO STOXX 50, STOXX Europe 600, FTSE Global All Cap, fonds actifs), les ETF sont comparés à
  l'un d'eux : capitalisant, sans levier, au moins 3 ans d'historique, avec ses valeurs liquidatives officielles si
  possible, puis l'historique le plus long et le plus gros. Un tel écart dit quel ETF a fait mieux, pas à quelle
  distance chacun est de l'indice.
- **Chiffres** : tout part du rapport ETF / indice. Écart total = rapport de fin ÷ rapport de départ − 1. Écart par an =
  (1 + écart total)^(1/années) − 1 : composé sur la période, il redonne l'écart total (négatif : l'ETF a fait moins
  bien) ; soustraire les deux rendements annualisés dépendrait du niveau de l'indice et ne le redonnerait pas. Pas
  d'écart par an sous 6 mois, seulement le total ; tracking error = écart-type des écarts mensuels × √12 (6 mois
  minimum).
- **Utiliser dans le backtest** : enregistre l'écart sur 5 ans (sinon 3 ans, sinon depuis le lancement s'il a au
  moins un an) comme écart de suivi de la stratégie « Ma cible » pour cet indice et ce levier (réglage du profil
  `backtestTd`, clé `indice|levier`). La valeur enregistrée est le retard continu `−ln(écart cumulé) / années`, la
  forme que le backtest retire jour après jour (à peine différente de l'écart par an). Une valeur enregistrée ne change
  pas toute seule : touchez de nouveau le bouton pour la mettre à jour.
