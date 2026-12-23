[🇬🇧 English](./import-history.md) | [🇫🇷 Français](./fr/import-history.md)

# Recreating Your Net Worth Curve & Importing Historical Data

When migrating from **Finary**, a spreadsheet, or another wealth tracker, you can import your past net worth history directly into Wealth Lens so your evolution curve, YTD/1Y/3Y/All charts, and monthly snapshot table start fully populated from day one.

---

## 1. How the Wealth Lens Curve Works Under the Hood

Wealth Lens stores historical wealth in **two SQLite tables** per profile (see [`realSeries()`](../src/patrimoine-model.js)):

1. **`points` (daily / dated observations):**
   - Schema: `{ date: "YYYY-MM-DD", total: number, invested?: number | null, source?: "auto" | "import" | "manual" }`
   - Recorded automatically once per trading day after market close (`source: "auto"`).
   - Provides fine-grained daily resolution for the chart (YTD, 1Y, 3Y, All).
2. **`history` (monthly end-of-month snapshots):**
   - Schema: `{ month: "YYYY-MM", total: number, invested?: number | null, note?: string }`
   - Closed automatically at the end of each month from the last known dated point of that month.
   - Powers the **Monthly Snapshots** table, monthly delta chips, and the theoretical/projection curve (`buildCurve()`).

- A point recorded at the close with a late quote (funds published one or more days later) is corrected when that quote arrives, for 31 days, along with the monthly snapshot taken from it. A point you entered or imported is never changed.

### How [`realSeries(history, points)`](../src/patrimoine-model.js) Combines Both

- Every monthly snapshot in `history` is anchored at the **last calendar day of its month** (e.g. `2025-03` → `2025-03-31`).
- Every dated point in `points` is merged in by exact ISO date (`YYYY-MM-DD`).
- If both exist for the same date, the dated point takes precedence; if a month only has a monthly snapshot (e.g. older years where you only tracked end-of-month totals), it seamlessly forms the start of the curve.
- For visual readability, `thinSeries()` displays daily points over 1 year and thins longer horizons to weekly/monthly density without losing turning points.

---

## 2. Using the Built-In Curve Importer

On Desktop, open **Overview → Import history** (button next to the evolution chart):

1. **Upload a `.csv` or `.json` file**, or **paste** the raw text directly into the textarea.
2. Choose your import mode:
   - **Merge (keep existing dates & months)** — safe default; adds/updates imported dates without erasing existing snapshots.
   - **Replace existing daily points** — clears previous `points` for the profile before importing.
3. Keep **"Automatically create missing monthly snapshots"** checked so Wealth Lens derives each month's end-of-month entry in `history` from the latest dated point in that month.
4. Click **Preview** to verify the parsed point count, date range, and first/last values, then click **Import**.

### Supported Input Formats

#### CSV (`,`, `;`, or Tab delimiter — header optional)

```csv
date,total,invested
2023-01-31,42500,31000
2023-02-28,44120.50,32500
2023-03-31,45890,34000
```

European CSV formatting is supported out of the box (semicolon separator, `DD/MM/YYYY` dates, spaces/currency symbols, comma decimal separator):

```csv
Date;Patrimoine total;Investi
31/01/2023;42 500,00 €;31 000,00 €
28/02/2023;44 120,50 €;32 500,00 €
31/03/2023;45 890,00 €;34 000,00 €
```

Month-only rows (`YYYY-MM`) are also accepted and anchored to month-end automatically:

```csv
month,total
2022-06,28000
2022-07,29400
```

#### JSON (Array of Objects, Pairs, or Finary Timeseries)

```json
[
  { "date": "2024-01-31", "total": 68000, "invested": 52000 },
  { "date": "2024-02-29", "total": 71200, "invested": 54000 }
]
```

Or `[date, value]` pairs (including Finary's `timeseries` format):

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

## 3. Recreating History from Finary

Finary does not always expose a one-click CSV button for the historical net worth curve, but the curve data is loaded as JSON by the Finary web dashboard:

### Method A — Copy the Finary Timeseries JSON Directly

1. Log in to **app.finary.com** in Chrome or Firefox and open your **Dashboard** (select **All** / **Max** timeframe on the net worth chart).
2. Open Browser DevTools (**F12** → **Network** tab → filter by **Fetch/XHR**).
3. Reload the page or switch the chart timeframe to **All** (`all`).
4. Locate the timeseries request (typically `timeseries` or `portfolio/timeseries`) and copy the JSON **Response** body.
5. In Wealth Lens, open **Overview → Import history**, paste the JSON directly, click **Preview**, and **Import**!
   Wealth Lens's parser ([`src/history-import.js`](../src/history-import.js)) automatically recognizes `timeseries`, `result.timeseries`, `data.timeseries`, `evolution`, and `[timestamp, value]` arrays (both ISO dates and Unix timestamps in seconds/milliseconds).

### Method B — Export from a Spreadsheet (Excel / Google Sheets / Portfolio Performance)

1. Export a 2-column or 3-column CSV with columns `date,total` (and optionally `invested`).
2. Upload the `.csv` file in **Overview → Import history** → **Preview** → **Import**.

---

## 4. Importing Programmatically via HTTP API

You can also push historical points from a custom script:

```bash
curl -X POST http://127.0.0.1:3000/api/patrimoine/<profile-id>/import-history \
  -H 'Content-Type: application/json' \
  -d '{
    "text": "date,total,invested\n2024-01-31,50000,38000\n2024-02-29,52500,40000",
    "mode": "merge",
    "deriveMonthly": true
  }'
```

The endpoint validates every date and amount, writes atomically to SQLite, and returns `{ pointsImported, monthsImported }`.
