[🇬🇧 English](../import-history.md) | [🇫🇷 Français](./import-history.md)

# Recréer l’historique de sa courbe de patrimoine (Finary, CSV, JSON)

Si vous migrez depuis **Finary**, un tableur (Excel / Google Sheets) ou un autre outil, vous pouvez importer votre historique directement dans Wealth Lens afin que la courbe d’évolution, les périodes (YTD, 1 an, 3 ans, Tout) et le tableau des relevés mensuels soient complets dès le premier jour.

---

## 1. Comment fonctionne la courbe dans le code source

Wealth Lens stocke l’historique patrimonial dans **deux tables SQLite** par profil (voir [`realSeries()`](../../src/patrimoine-model.js)) :

1. **`points` (points quotidiens / datés) :**
   - Structure : `{ date: "AAAA-MM-JJ", total: nombre, invested?: nombre | null, source?: "auto" | "import" | "manual" }`
   - Enregistré automatiquement chaque jour de bourse après la clôture (`source: "auto"`).
   - Donne la granularité journalière de la courbe (YTD, 1 an, 3 ans, Tout).
2. **`history` (relevés mensuels de fin de mois) :**
   - Structure : `{ month: "AAAA-MM", total: nombre, invested?: nombre | null, note?: string }`
   - Clôturé automatiquement à la fin de chaque mois à partir du dernier point daté du mois.
   - Alimente le tableau **Relevés mensuels**, la variation depuis le mois dernier et la courbe attendue / projection (`buildCurve()`).

- Un point enregistré à la clôture avec un cours en retard (fonds publiés un ou plusieurs jours après) est corrigé quand ce cours arrive, pendant 31 jours, avec le relevé mensuel tiré de ce point. Un point saisi ou importé n’est jamais modifié.

### Comment [`realSeries(history, points)`](../../src/patrimoine-model.js) fusionne les deux

- Chaque relevé mensuel de `history` est ancré au **dernier jour calendaire du mois** (ex. `2025-03` → `2025-03-31`).
- Chaque point daté de `points` est fusionné à sa date ISO exacte (`AAAA-MM-JJ`).
- Si les deux existent à la même date, le point daté est prioritaire ; si d’anciennes années n’ont que des relevés mensuels, ils forment le début de la courbe de manière parfaitement continue.
- Pour rester lisible, `thinSeries()` affiche un point par jour de bourse sur 1 an, puis échantillonne automatiquement à la semaine ou au mois sur des horizons plus longs.

---

## 2. Utiliser l’importateur intégré

Sur la version ordinateur, ouvrez **Synthèse → Importer l’historique** (bouton à côté de la courbe d’évolution) :

1. **Chargez un fichier `.csv` ou `.json`**, ou **collez** directement les données dans la zone de texte.
2. Choisissez le mode d’import :
   - **Fusionner (conserver les dates et mois existants)** — mode sûr par défaut : ajoute ou met à jour les dates importées sans effacer vos autres relevés.
   - **Remplacer les points quotidiens existants** — efface les anciens `points` du profil avant d’importer.
3. Laissez cochée l’option **« Compléter automatiquement les relevés mensuels manquants »** afin que Wealth Lens génère aussi les entrées dans `history` à partir du dernier point de chaque mois.
4. Cliquez sur **Aperçu** pour vérifier le nombre de points, la plage de dates et les premières/dernières valeurs, puis sur **Importer**.

### Formats pris en charge

#### CSV (séparateur `,`, `;` ou tabulation — en-tête optionnel)

```csv
date,total,invested
2023-01-31,42500,31000
2023-02-28,44120.50,32500
2023-03-31,45890,34000
```

Le format français/européen est reconnu nativement (point-virgule, dates `JJ/MM/AAAA`, espaces, symbole `€`, virgule décimale) :

```csv
Date;Patrimoine total;Investi
31/01/2023;42 500,00 €;31 000,00 €
28/02/2023;44 120,50 €;32 500,00 €
31/03/2023;45 890,00 €;34 000,00 €
```

Les lignes au format mois seul (`AAAA-MM`) sont également acceptées et placées en fin de mois :

```csv
mois,total
2022-06,28000
2022-07,29400
```

#### JSON (tableau d’objets, paires ou timeseries Finary)

```json
[
  { "date": "2024-01-31", "total": 68000, "invested": 52000 },
  { "date": "2024-02-29", "total": 71200, "invested": 54000 }
]
```

Ou paires `[date, valeur]` (dont le format `timeseries` de Finary) :

```json
{
  "result": {
    "timeseries": [
      ["2024-01-01", 65400],
      ["2024-01-02", 65820]
    ]
  }
}
```

---

## 3. Récupérer son historique depuis Finary

Finary ne propose pas toujours de bouton d’export CSV direct pour la courbe historique, mais les données sont chargées en JSON par le tableau de bord web :

### Méthode A — Copier directement le JSON `timeseries` de Finary

1. Connectez-vous sur **app.finary.com** dans Chrome ou Firefox, puis ouvrez votre **Synthèse** (sélectionnez la période **Tout** / **Max** sur le graphique).
2. Ouvrez les outils développeur (**F12** → onglet **Réseau / Network** → filtre **Fetch/XHR**).
3. Rechargez la page ou cliquez sur la période **Tout** (`all`).
4. Repérez la requête `timeseries` (ou `portfolio/timeseries`) et copiez le contenu JSON de l’onglet **Réponse**.
5. Dans Wealth Lens, ouvrez **Synthèse → Importer l’historique**, collez le JSON tel quel, cliquez sur **Aperçu**, puis sur **Importer** !
   Le parseur ([`src/history-import.js`](../../src/history-import.js)) reconnaît automatiquement les champs `timeseries`, `result.timeseries`, `data.timeseries`, `evolution`, ainsi que les tableaux `[timestamp, valeur]` (dates ISO ou timestamps Unix en secondes/millisecondes).

### Méthode B — Export depuis un tableur (Excel / Google Sheets / Portfolio Performance)

1. Exportez un fichier CSV à 2 ou 3 colonnes (`date,total` et optionnellement `invested`).
2. Chargez le fichier `.csv` dans **Synthèse → Importer l’historique** → **Aperçu** → **Importer**.

---

## 4. Import automatisé via l’API HTTP

Vous pouvez également injecter votre historique depuis un script :

```bash
curl -X POST http://127.0.0.1:3000/api/patrimoine/<id-profil>/import-history \
  -H 'Content-Type: application/json' \
  -d '{
    "text": "date,total,invested\n2024-01-31,50000,38000\n2024-02-29,52500,40000",
    "mode": "merge",
    "deriveMonthly": true
  }'
```

La route valide chaque date et chaque montant, écrit de façon atomique en SQLite et renvoie `{ pointsImported, monthsImported }`.
