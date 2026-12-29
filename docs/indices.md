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
- **Index pages** read `index_composition_cache`. **Sync** forces a download of that index. The page detail is
  kept in memory until the composition, its sync date, the rebalances or the catalog entry change, and is
  rebuilt for every index after the 10:00 download and in the nightly warm-up (`warmIndexDetails`). The page
  shows as soon as the composition is read; the detail of the latest rebalance or fund report loads afterwards. The
  rebalance history (snapshots) is read once, then kept in memory until a snapshot is added or changed.
- **Nightly warm-up** (from 05:00 Paris, or at the first pass after a restart; `warmIndexPages` in
  [`src/server.js`](../src/server.js), run in the background by `runPeriodicJobs`): reads the list of indices (and
  so the rebalance history), then computes the ETF tracking card of each index for the default profile, one index
  at a time, so Yahoo price histories (kept for the day) and justETF profiles (kept a week) are already there.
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

A light panel of its own (side panel on desktop, bottom sheet on mobile) that never loads the index composition.
Three ways in: the **Gap vs its index (fees included)** button of a position (ETF lines only, not active or
employee-savings funds) shows that line alone: gap per year, fees and beyond fees in large figures, the
cumulative gap curve, **Use in the backtest**, the rest folded, and **Compare with other ETFs of this index**;
**‹ <line>** goes back to the position. The **Tracking ETFs** button of an index page (not on active funds) and
**⇄ Compare ETFs** of the index list open the comparison directly, over the page, which stays where it was.
Nothing is loaded until the panel opens. Computed by [`src/tracking-difference.js`](../src/tracking-difference.js)
(`GET /api/indices/:key/tracking?selected=<ids>`), ETF profiles by [`src/etf-info.js`](../src/etf-info.js),
shown by [`public/tracking-ui.js`](../public/tracking-ui.js).

- **UCITS only**, for now: the catalog lists, justETF's list and the ISINs you add keep only ETFs domiciled in
  the European Economic Area (ISIN starting with IE, LU, FR, DE…; `isUcitsIsin`). The FTSE Global All Cap uses
  the Vanguard FTSE Global All-Cap UCITS ETF (VGLA, IE000VAHT5T0), not the American VT.
- **ETF list**: the profile's lines linked to the index (one per ISIN; a sold line, 0 units, stays shown but is not
  selected), the index's list, then ETFs added on the card. Only ETFs: a line of the profile that is not one (an
  employee-savings fund with a French `QS…` code, or an ISIN justETF does not know, remembered a week in
  `etf_info`) is left out, even when linked to the index. Comparing an active fund is for the Performance tab. The list is `tracking_etfs` in
  [`catalog.yaml`](../catalog.yaml) for a default index (ISIN, name, PEA eligibility, Yahoo symbol, leverage and
  the leveraged index's currency, `since` when earlier data is unusable, `note` for a peculiarity shown on selection), or the ETF of the composition source for an index you
  added (ISIN read from its URL). Assets under management and fees are market data, read live (below), not stored
  in the repository; a fee is written in the catalog only for an ETF justETF does not list yet.
- **Cards**: one full-width line per ETF (ticker, name, ISIN, first price used for the measure, assets, unit price with its currency, fees, PEA and
  ×2 badges), selected by a click (coloured outline, same colour as its curve), grouped PEA
  eligible / not PEA eligible, by assets under management. Shown: my lines, the 3 largest PEA-eligible and the 3
  largest other ETFs of the list, and the ETFs I added; an ETF without price history is not shown (unless I added it). **+ Add an ETF** opens the other ETFs of
  the index (the rest of the list, then every ETF justETF lists for the index, catalog key `justetf`), with a
  search, or takes any ISIN (check digit verified). An ETF added from there is pinned on the card; added ETFs are
  stored for the whole instance in the SQLite `meta` table, key `tracking:<index>`, and only those can be removed.
- **Selection**: my lines are selected by default; without any, the largest non-leveraged ETF only. Selecting or
  deselecting reloads the comparison over the **longest period shared by the selected ETFs** (the youngest sets the
  start). Summary: total gap over the period, gap per year, fees (TER) and **beyond fees** = gap per year + fees
  (negative: the fund lost more than its stated fees; positive: securities lending or withholding-tax gains),
  tracking error; large figures when one ETF is selected, a table otherwise. Chart: cumulative gap of each selected
  ETF, same colour as its card, smoothed with a centred moving average (7 months over 4 years or more, 5 from 18
  months, 3 below; the window narrows at both ends, so the curve starts at 0 and ends on the real gap). A single-day jump of the official net asset value (0.25 % or more,
  and that lasts: XDEM, +0.34 % on 3 April 2018) keeps its sharp step, with its date written under the chart. Under it, folded: gap per year over 1, 3, 5, 10 years and since launch of every
  ETF shown (each over its own periods), and year by year for the selected ETFs.
- **Leveraged indices**: MSCI World ×2, MSCI ACWI ×2, MSCI USA ×2 and Nasdaq-100 ×2 (`leveraged_indices` in
  [`catalog.yaml`](../catalog.yaml), key `<base>_x2`) have their own page right after their base index, with their
  own ETF list (LWLD, SC2X, CL2, LQQ). Same companies as the base index: the page shows the base composition and sources,
  with no download or rebalance tracking of its own. A position stays linked to the base index with its leverage
  (CL2: MSCI USA, ×2) and shows on the ×2 page, not on the base page; its "Measure the gap" button opens the ×2
  page. MSCI does not publish its leveraged index levels for free (the public end-of-day tool returns nothing for
  them, e.g. MSCI USA Leveraged 2x, code 137619), so the index is rebuilt from the base series (below).
- **ETF profiles**: justETF French profile page (`etf-profile.html?isin=`): name, ticker, PEA eligibility, TER,
  fund size, launch date, replication, distribution, fund currency and listings (exchange, currency, ticker →
  Yahoo symbol). Cached a week in the SQLite table `etf_info` (stale copy kept when justETF does not answer); the
  index list page is cached a week in `meta` (`justetf-list:<page>`).
- **Net asset values first**: for an accumulating Amundi (or former Lyxor) ETF, the measure uses its official net
  asset values, from the public service behind Amundi's fund pages (`amundiEtfNav` in
  [`src/quotes.js`](../src/quotes.js): POST, no key, about 10 years, cached for the day; no answer: market prices,
  new try after 30 minutes). They are struck on the same closes and the same exchange rate as the index, so the gap
  is right to a few hundredths of a point without any smoothing. A day when the index has no level (holiday) is ignored. A value in dollars is converted at the index's own
  rate (below), a share consolidation (CL2, 300 for 1, October 2023) is undone, and market prices take over before
  the first value. The catalog's `since` drops the years when a class now accumulating still paid dividends
  (UST until July 2019, MSE until December 2020). The panel says which basis each figure uses.
  Accumulating Xtrackers ETFs do the same with the public chart of their fund page, from launch
  ([`src/xtrackers.js`](../src/xtrackers.js)).
- **Market prices otherwise**: Yahoo Finance daily prices adjusted for distributions (cached for the day): the line's
  symbol, the catalog symbol, then the euro listings of the profile, then a Yahoo search by ISIN. A series must be up
  to date (last price within 10 days, not frozen) to be used; otherwise justETF's total-return series is used for the
  measure only (never for valuations: it is forward-adjusted and rounded; its weekend and holiday copies of the last
  price are dropped). Cleaning before measuring: runs of 5 or more identical prices keep only the first; the first 20
  sessions of a listing are skipped; one-day spikes that come back within 3 sessions are dropped; a jump of ×2.5 or
  more (unit change) is rescaled, to the nearest round split ratio when it is within 1 %. The size of such a jump is
  the median ETF / index ratio over the 5 sessions after minus the 5 sessions before, so one wrong first print does
  not shift every later price. When a listing switched between dollars and euros without conversion (several iShares
  and Invesco ETFs on Xetra from 2008 to early 2011), everything before the last switch is dropped.
- **Smoothing**: Paris closes at 17:30, the index uses each market's close and the 4 pm London exchange rate. On market
  prices the ETF / index ratio therefore moves by 0.3 to 0.5 % from one day to the next for no reason of the fund's.
  Both ends use the trimmed mean of the ratio over the last 20 sessions (without the 4 highest and the 4 lowest): the
  **same window at the start and at the end**, so the first measurable date is the 20th usable session. Checked
  against official net asset values, the error over one year falls from about 0.3 to 0.12 points (0.4 for emerging
  markets, whose exchanges close hours earlier). Under 40 sessions of market prices, nothing is shown.
- **Period**: the end is the last session on which every selected ETF really has a price, no later than the index's
  last date; today's unfinished session is never used.
- **Index**: the daily backtest series, net dividends reinvested, with its level in euros and in dollars. MSCI indices
  come from MSCI in both currencies. S&P 500: price plus 70 % of the dividend (the 30 % withholding tax of the net
  index European ETFs track). Nasdaq-100: price plus a net dividend estimated year by year (flagged: right to about
  0.05 points a year). If MSCI refuses the server (HTTP 403, seen in December 2026), the World, ACWI,
  USA, Emerging Markets and World Momentum series go on with the official dollar levels published by the Xtrackers ETF on
  the same index (same base, about a week late). The fixing rate comes from the MSCI ACWI: in dollars at Xtrackers, and in
  euros by solving its ×2 version (SC2X) backwards. Checked over seven weeks: within 0.0001 % of MSCI's levels. Europe and
  World Quality keep their last points. The panel flags a series more than three weeks late. As soon as MSCI answers, its
  levels replace the others. Both are converted at the exchange rate implied by MSCI's two levels, the 4 pm London fixing ETFs
  use too; ECB reference rate if MSCI is missing.
- **Leveraged ETFs**: the index is rebuilt day by day, `L × index return − (L − 1) × overnight rate × days/360`, in the
  currency its leveraged index is computed in: euros with the €STR (CL2), or dollars with the Fed funds rate then the
  SOFR, converted to euros once (LWLD, LQQ). Return and conversion both come from the index's two official levels, so
  no market exchange rate comes in. The rate series (`usd_rate`) comes from the New York Fed, else Yahoo's 13-week T-bill
  (^IRX), up to 0.4 points a year apart in 2022. The currency comes from the catalog (`leverage_base`, checked against net
  asset values), else from the one that fits the ETF best day by day (not the fund's currency: LQQ is a euro class
  on a dollar index). The backtest does the same (`LEVERAGE_BASE` in
  [`src/backtest-engine.js`](../src/backtest-engine.js)). MSCI "Select" versions (`leverage_rule: select`, MSCI ACWI ×2
  tracked by SC2X) have another published rule: the day's leverage is multiplied by [LI(t−2) ÷ EI(t−2)] ÷ [LI(t−1) ÷
  EI(t−1)] (LI: leveraged index, EI: its base index), with no margin on the €STR. Checked against the 107 levels Xtrackers
  publishes: identical, where the plain ×2 ends 0.18 points too high over five months.
- **Without an index series** (EURO STOXX 50, STOXX Europe 600, FTSE Global All Cap, active funds) the ETFs are compared
  with one of them: accumulating, non-leveraged, at least 3 years of history, with official net asset values if
  possible, then the longest history and the largest. Such a gap says which ETF did better, not how far each is
  from the index.
- **Figures**: everything comes from the ETF / index ratio. Total gap = end ratio ÷ start ratio − 1. Gap per year =
  (1 + total gap)^(1/years) − 1, so compounding it over the period gives the total gap back (negative: the ETF did
  worse); subtracting the two annualised returns would depend on the index level and would not. No gap per year under
  6 months, only the total; tracking error = standard deviation of monthly gaps × √12 (6 months minimum).
- **Use in the backtest**: saves the 5-year gap (else 3 years, else since launch if at least one year) as the
  tracking difference of the "My target" strategy for this index and leverage (profile setting `backtestTd`, key
  `index|leverage`). The value saved is the continuous lag `−ln(cumulative ratio) / years`, the form the backtest
  removes day by day (barely different from the yearly gap). A saved value does not change by itself: press the
  button again to refresh it.
