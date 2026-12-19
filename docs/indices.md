# Indices: sources and data rules

[Français](./fr/indices.md)

These rules are enforced in code (paths in brackets) and covered by `test/index-sources.test.js`.

## Default list

Settings > Index data shows by default: MSCI World, MSCI ACWI, MSCI Emerging Markets, MSCI World Momentum, MSCI USA,
S&P 500, Nasdaq-100, EURO STOXX 50, STOXX Europe 600, FTSE Global All Cap and the Indépendance AM funds.

[`catalog.yaml`](../catalog.yaml) holds only these. Any other index is added by the user (below).

## Adding or removing an index

**Add an index** creates an index from a name and its data source:

- the daily holdings of a physical ETF replicating it (CSV, XLSX or JSON link; Xtrackers product pages are
  converted to their holdings file automatically; private hosts are refused). The form warns, in both
  languages, when the link is an iShares one: iShares blocks servers, so the index would not load on a VPS;
- for an MSCI index, its MSCI code: fallback source (name and weight only), and it marks the index as
  MSCI-classified.

A default index removed from the list can be added back from the same panel.

Choices are stored in SQLite (`index_list` table, [`src/indices-data.js`](../src/indices-data.js)) and survive
restarts and updates. **Remove from the list** hides a default index or deletes a user-added one. An index whose rebalances are tracked must have tracking disabled first. Custom indices can be linked to
positions for look-through.

## Sources, in order

For each index, sources are tried in order and the first one that answers is used:

1. **Physical ETF daily holdings from Xtrackers (DWS) or SPDR (State Street), then Amundi.** They answer from
   servers and carry each company's country and sector. Where two providers replicate the index, the second one
   is the fallback. Amundi's product API (EURO STOXX 50, STOXX Europe 600) is called with POST and a JSON body
   (`body` in catalog.yaml); only its physical funds qualify, its Nasdaq-100 ETFs are synthetic.
   FTSE Global All Cap comes from the Vanguard FTSE Global All-Cap UCITS ETF (VGLA) through the GraphQL API of
   Vanguard's product page (POST, `x-consumer-id` header). It answers from servers but publishes month-end
   holdings only (about 7,000 lines), 1,500 lines per page: `paginate: lastItemKey` fetches every page.
   Sectors are GICS, countries ISO codes; cash, futures, FX and swaps are dropped. There is no fallback.
2. **MSCI's public constituents tool**, last: name and weight only, and it can lag live rebalances by months.

There is no iShares source: iShares blocks requests from servers / VPS (HTTP 403, datacenter IP ranges
are refused by its anti-bot protection). The Invesco API (HTTP 406), Slickcharts (HTTP 403) and the Nasdaq weighting
service (empty answers) are not used for the same reason, so Nasdaq-100 has no fallback for now. Check every source from the server with `node src/cli.js check`.

## Source alerts

Every live download records which source answered and which ones failed before it
(`src/index-source-status.js`, table `index_source_status`). This happens on index pages, in the
look-through and in the scheduled rebalance check. When the first source of the chain failed, the default profile gets an
alert in the app (and a push notification if enabled):

- warning: an ETF provider did not answer, so the data comes from a fallback source;
- alert: no source answered, so the app shows the last data it kept.

The alert closes on its own once the first source answers again. Removed indices raise no alert.

## One classification per company, MSCI first

- A source replicating an MSCI index is marked `classification: msci`.
- The country / sector reference (`reference-snapshot.json.gz` in the data directory, built from the `reference`
  list of `catalog.yaml` on boot, refreshed every 30 days) keeps MSCI-classified rows first
  ([`src/reference.js`](../src/reference.js), `buildReference` in [`src/portfolio.js`](../src/portfolio.js)).
- When a company is identified without ambiguity in the reference (ISIN, normalized name or known alias), its
  country, sector and display name come from the reference, whatever index is displayed. So the same company
  never shows two countries or sectors across indices, and when MSCI and S&P / STOXX disagree, MSCI wins.
  The only exception: an MSCI-classified line is never overridden by a non-MSCI reference row.
- Companies missing from the reference keep their source's classification, completed by a looser name match.

To rebuild the reference from files downloaded by hand: `node src/cli.js reference msci:ACWI.csv ITOT.csv`
(`msci:` marks a file whose classification is MSCI's).

## Same company, different names

Each issuer writes names its own way (`NVIDIA`, `NVIDIA CORP`, `NVIDIA Corporation`). Companies are matched by
ISIN, then by a normalized name key that ignores legal forms, share classes and common abbreviations
([`src/normalize.js`](../src/normalize.js)), then by known aliases for renamed companies
([`src/aliases.js`](../src/aliases.js)), US tickers, and a strict fuzzy match between different sources
([`src/portfolio.js`](../src/portfolio.js)). Display names drop trailing legal forms, and use the reference name
when there is one, so a company reads the same in every index.

## Caches and rebalance tracking

Providers are called once a day per index, not on every view:

- **Daily download** (10:00 Paris, `refreshAll` in [`src/indices-data.js`](../src/indices-data.js), scheduled by
  `runPeriodicJobs`): every index of the list is downloaded once, one after the other. Holdings go to SQLite
  (`index_holdings`), the computed composition to `index_composition_cache`. If every source of an index
  fails, the previous copy stays.
- **Look-through**: `/api/compute` reads `index_holdings`. An index never downloaded (just added) is downloaded
  once, then stored. The portfolio composition is recomputed after the daily download, and in the background
  after each change to positions, movements or targets (`src/lens-cache.js`).
- **Index pages** read `index_composition_cache`. **Sync** forces a download of that index.
- **Rebalances**: each daily download is compared with the previous snapshot of the same index
  (`checkFetched` in [`src/rebalances.js`](../src/rebalances.js)), with no second download. Every index of the
  list is tracked automatically (active funds excepted); turning tracking off for one index is remembered.
  A change is recorded when companies enter or leave the index. Weight moves caused by market prices are
  not a rebalance: between two consecutive downloads, turnover must exceed 5 % to count, and one or two
  tiny lines (< 0.08 % in total) appearing or disappearing in an ETF file are ignored as sampling noise.
  Both snapshots are compared company by company, with the same grouping as the detail page (share
  classes, aliases, abbreviated names): a company whose label the issuer rewrites is neither an entry nor
  an exit. Near-zero lines (< 0.001 %, leftovers of a delisting) are ignored, and outside an index review
  an exit matched by an entry at the same weight (within 5 %) is a rename or identifier change. Snapshots
  keep each line's ISIN when the source gives one: a line whose ISIN was there the day before under another
  label keeps the old label (same security). Descriptions of stapled securities ("… Stapled Secs Cons of
  1 Sh …") are dropped from names. Outside a review, in a physical ETF file, entries and exits below
  0.005 % are the fund's sampling (lines bought or sold), not index moves, and are not counted.
  **Turnover** shown for a composition change is the share of the index that entered or left (½ of the
  weights in + out); for a rebalance it is the total weight change (½ Σ |differences|), which also contains
  the day's price moves (often 1–2 % on a broad index).
  Off-review, more than 8 entries/exits between two close snapshots means the source file is incomplete
  or was reformatted (e.g. all REITs missing): no event, the file only becomes the next comparison point
  (stored snapshots of that kind are removed once at startup).
  Such a download does not replace the stored composition either (look-through, index pages), and the
  next download is still compared with the last good one; after 3 suspect downloads in a row the new
  composition is accepted as a new starting point, without an event.
  A company missing from a single file and back the next time (9 → 10 Dec 2026: Welltower, Simon
  Property, Segro in MSCI World Momentum) is neither an exit nor an entry: each change is also checked
  against the snapshot before its "before" and the one after its "after" (`flickerTest`, off-review,
  within 18 days). Outside a review, an exit and an entry with
  close names (same, abbreviated or fewer words, e.g. "Shopify Subordinate Voting" / "Shopify") and
  weights within ×1.5 are a relabel.
  **What is reported** (alert, notification, list on the index page) depends on the index
  (`rebalance_tracking` in catalog.yaml, otherwise from the name): broad indices (`entries`, default)
  only report a company entering at ≥ 0.25 % of the index; smart beta (`changes`: momentum, quality,
  value, min vol, dividend…) also report a rebalance with turnover ≥ 5 %. Active funds keep their
  monthly report events. Every change is still stored.
  A change is only called a **rebalance** when an index review took effect between the two snapshots
  (MSCI: close of the last business day of February, May, August and November; S&P 500, Nasdaq-100,
  STOXX and others: close of the third Friday of March, June, September and December, `reviewBetween`),
  or when turnover exceeds 5 % from one snapshot to the next. Otherwise it is a **composition change**
  (merger, takeover, spin-off, delisting…).
- **Active funds** (Indépendance AM): right before the daily download, the server looks for a new monthly
  report on the manager's site and stores it, so the same day's download uses it. Their changes are the
  manager's moves, compared report to report on the fund page, not index rebalances.
- **Alerts**: a rebalance, or a new monthly report of an active fund (with the manager's entries and exits), is
  recorded in `index_events` and shown as an in-app alert (and push) on the default profile, in the instance
  language (`indexEventConditions` in [`src/index-source-status.js`](../src/index-source-status.js)).
- Cash, futures, FX forwards and other non-equity lines of an ETF file are dropped
  ([`src/normalize.js`](../src/normalize.js)); weights are rescaled to 100 % of the companies kept.
- Cached compositions record the rules version (`COMPOSITION_RULES_VERSION`); one computed with older rules is
  recomputed on next view.
- Rebalance tracking compares two snapshots only when they come from the same source. When the source changes
  (for example MSCI tool → physical ETF), a new baseline is recorded instead of a false rebalance
  ([`src/rebalances.js`](../src/rebalances.js), `sourceChanged`).

## ETF tracking difference (real gap, fees included)

Each index page (Settings → Index Data & Sources, desktop and mobile) has an **ETFs tracking this index** card.
The **⇄ Compare ETFs** button of the index list and the **Measure the gap vs its index** button of a position
open it directly. Computed by [`src/tracking-difference.js`](../src/tracking-difference.js)
(`GET /api/indices/:key/tracking`), shown by [`public/tracking-ui.js`](../public/tracking-ui.js).

- **ETFs compared**, in this order: the profile's lines linked to the index (one per ISIN, with their quote
  symbol and leverage), the index's default list, then ISINs added on the card. The default list is
  `tracking_etfs` in [`catalog.yaml`](../catalog.yaml) for a default index (the main UCITS ETFs of each issuer,
  accumulating share classes first, leveraged ones flagged), or the ETF of the composition source for an index
  you added (ISIN read from its URL). A default ETF can be hidden and shown again; added ISINs (checked with
  their check digit) and hidden ones are stored for the whole instance in the SQLite `meta` table, keys
  `tracking:<index>` and `tracking-hidden:<index>`. An ISIN is looked up on Yahoo Finance (symbol and name), with
  justETF as fallback. iShares ETFs are fine here: only their holdings files block servers.
- **Prices**: daily prices adjusted for distributions, in euros (`fetchHistory`), so every cost of the fund
  is included (fees, swap or lending costs, withholding tax on dividends). Cached for the day. Yahoo's adjusted
  prices sometimes miss the dividends of a European distributing share class, which is why the default lists
  prefer accumulating classes.
- **Index**: the daily backtest series (MSCI net in euros, S&P 500 gross total return, Nasdaq-100 price plus
  estimated dividend). S&P 500 and Nasdaq-100 are flagged: European ETFs track the net S&P 500, so the gap shown
  is about 0.2 to 0.3 %/yr worse than the issuer's, but right for the backtest, which uses the same gross series.
  For a daily leveraged ETF, the index is rebuilt day by day like the backtest:
  `L × index return − (L − 1) × €STR × days/360`. An index without a series (EURO STOXX 50, STOXX Europe 600,
  FTSE Global All Cap, active funds) compares the ETFs with the one that has the longest history.
- **Periods**: each ETF is measured over 1, 3, 5 and 10 years up to its last price, and since its launch. A young
  ETF therefore never shortens the period of the others: it shows "too recent" for the periods it does not cover,
  and two ETFs compare in the same column. Rows are sorted with my lines first, then from best to worst over the
  longest period both have.
- **Figures**: gap = ETF annualised return − index annualised return (negative: the ETF did worse); tracking
  error = standard deviation of monthly return differences × √12 (6 months minimum), over 5 years or the longest
  period available; cumulative gap since launch (chart); gap per calendar year.
- **Use in the backtest**: saves the 5-year gap (else 3 years, else since launch if at least one year) as the
  tracking difference of the "My target" strategy for this index and leverage (profile setting `backtestTd`, key `index|leverage`). The value saved is the continuous lag
  `−ln(cumulative ratio) / years`, the form the backtest removes day by day, which is the yearly gap divided by
  (1 + index return).
