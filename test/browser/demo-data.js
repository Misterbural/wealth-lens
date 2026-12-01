// Patrimoine fictif pour le test navigateur de l'appli (/app) et ses captures d'écran.
// Rien de réel : montants inventés, dates calées sur aujourd'hui pour que les courbes,
// les périodes (YTD, 1 an…) et la variation du jour aient toujours de quoi s'afficher.

const DAY = 86_400_000;
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * DAY);
const round = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;

/** Suite pseudo-aléatoire reproductible (les captures ne changent pas d'un lancement à l'autre). */
function rng(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

// Lignes cotées : cours d'aujourd'hui, variation du jour (%) et hausse annuelle moyenne (%).
const QUOTED = [
  { envelope: 'PEA', label: 'iShares MSCI World Swap PEA', isin: 'IE0002XZSHO1', pocket: 'MSCI World', indexKey: 'msci_world', quantity: 5200, price: 6.42, day: 0.62, yearly: 11 },
  { envelope: 'PEA', label: 'Amundi PEA Nasdaq-100', isin: 'FR0011871110', pocket: 'Nasdaq-100', indexKey: 'nasdaq100', quantity: 150, price: 88.3, day: 1.18, yearly: 16 },
  { envelope: 'PEA', label: 'Amundi Nasdaq-100 Daily 2x', isin: 'FR0010342592', pocket: 'World x2', indexKey: 'msci_world', leverage: 2, quantity: 520, price: 24.6, day: 1.21, yearly: 19 },
  { envelope: 'CTO', label: 'iShares MSCI World Momentum', isin: 'IE00BP3QZ825', pocket: 'Momentum', indexKey: 'msci_world_momentum', quantity: 95, price: 84.1, day: -0.44, yearly: 14 },
  { envelope: 'PEA-PME', label: 'Indépendance Europe Small', isin: 'LU0131510165', pocket: 'Europe Small', indexKey: 'independance_europe_small', quoteSymbol: '0P00000DEMO.F', quantity: 9, price: 742, day: 0, yearly: 9 },
  { envelope: 'CTO', label: 'iShares Euro Govt Bond 1-3yr', isin: 'IE00B14X4Q57', pocket: 'Court terme', assetClass: 'Obligations', quantity: 28, price: 144.2, day: 0.03, yearly: 2.5 },
  { envelope: 'Ledger', label: 'Bitcoin', isin: '', pocket: 'Bitcoin', assetClass: 'Crypto', quoteSymbol: 'bitcoin', quantity: 0.085, price: 91250, day: -2.35, yearly: 35 },
];

/** Données d'import (format de /api/patrimoine-import) et cours du jour, pour une date donnée. */
export function demoData(now = new Date()) {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const rand = rng(42);
  const start = addDays(today, -3 * 365);

  // Cours quotidiens de chaque ligne sur trois ans : marche aléatoire qui finit au cours du jour.
  const prices = [];
  const priceAt = new Map();
  for (const q of QUOTED) {
    const key = `${q.envelope.toLowerCase()}|${(q.isin || q.label).toLowerCase()}`;
    const days = Math.round((today - start) / DAY);
    let p = q.price / (1 + q.yearly / 100) ** 3;
    const drift = (q.price / p) ** (1 / days);
    const series = [];
    for (let i = 0; i <= days; i++) {
      const d = addDays(start, i);
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) series.push({ date: iso(d), raw: p });
      p *= drift * (1 + (rand() - 0.5) * (q.assetClass === 'Crypto' ? 0.05 : 0.016));
    }
    // Recalage : la série passe exactement par le cours du jour.
    const k = q.price / series.at(-1).raw;
    for (const s of series) {
      const price = round(s.raw * k, 4);
      prices.push({ key, date: s.date, price, source: 'demo' });
      priceAt.set(`${q.isin || q.label}|${s.date}`, price);
    }
  }
  const lastPrice = (q, date) => {
    for (let i = 0; i < 6; i++) {
      const v = priceAt.get(`${q.isin || q.label}|${iso(addDays(new Date(`${date}T00:00:00Z`), -i))}`);
      if (v) return v;
    }
    return q.price;
  };

  // Journal : position de départ il y a trois ans, puis un achat par mois jusqu'à la quantité du jour.
  const movements = [];
  for (const q of QUOTED) {
    const months = 30;
    const first = round(q.quantity * 0.4, 4);
    const step = (q.quantity - first) / months;
    const d0 = iso(addDays(start, 3));
    movements.push({ date: d0, type: 'reprise', envelope: q.envelope, label: q.label, isin: q.isin, quantity: first, price: lastPrice(q, d0), amount: null, fees: 0, note: 'Position de départ' });
    let bought = first;
    for (let m = 1; m <= months; m++) {
      const date = iso(addDays(start, 3 + Math.round((m * (3 * 365 - 20)) / months)));
      const quantity = m === months ? round(q.quantity - bought, 4) : (q.assetClass === 'Crypto' ? round(step, 4) : Math.floor(step)) || round(step * 0.99, 4);
      if (!(quantity > 0)) continue;
      bought = round(bought + quantity, 4);
      movements.push({ date, type: 'achat', envelope: q.envelope, label: q.label, isin: q.isin, quantity, price: lastPrice(q, date), amount: null, fees: 0, note: '' });
    }
    // Arrondis : la dernière ligne ramène le total à la quantité détenue.
    const diff = round(q.quantity - bought, 4);
    if (Math.abs(diff) > 0.00005) movements.at(-1).quantity = round(movements.at(-1).quantity + diff, 4);
  }
  movements.push({ date: iso(addDays(today, -200)), type: 'dividende', envelope: 'CTO', label: 'iShares Euro Govt Bond 1-3yr', isin: 'IE00B14X4Q57', quantity: null, price: null, amount: 42.5, fees: 0, note: 'Coupon' });
  movements.sort((a, b) => a.date.localeCompare(b.date));

  const positions = [
    ...QUOTED.map((q) => ({
      envelope: q.envelope, label: q.label, isin: q.isin, pocket: q.pocket, assetClass: q.assetClass || 'Actions', scope: 'invest',
      quantity: q.quantity, price: q.price, value: null, indexKey: q.indexKey || '', leverage: q.leverage || null, comment: '',
      quoteSymbol: q.quoteSymbol || '', priceDate: iso(today),
    })),
    { envelope: 'Assurance-vie', label: 'SCPI Pierre Démo', isin: '', pocket: 'SCPI', assetClass: 'SCPI', scope: 'invest', quantity: 40, price: 204, value: null, indexKey: '', leverage: null, comment: '', quoteSymbol: 'manuel', priceDate: iso(addDays(today, -40)) },
    { envelope: 'Assurance-vie', label: 'Fonds euros', isin: '', pocket: 'Fonds euros', assetClass: 'Fonds euros', scope: 'invest', quantity: null, price: null, value: 6400, indexKey: '', leverage: null, comment: '' },
    { envelope: 'PEA', label: 'Espèces PEA', isin: '', pocket: 'Liquidités', assetClass: 'Liquidités', scope: 'invest', quantity: null, price: null, value: 310, indexKey: '', leverage: null, comment: '' },
    { envelope: 'Livret A', label: 'Livret A', isin: '', pocket: 'Précaution', assetClass: 'Liquidités', scope: 'securite', quantity: null, price: null, value: 11800, indexKey: '', leverage: null, comment: '' },
    { envelope: 'Compte courant', label: 'Compte courant', isin: '', pocket: 'Compte courant', assetClass: 'Liquidités', scope: 'securite', quantity: null, price: null, value: 2350, indexKey: '', leverage: null, comment: '' },
    { envelope: 'Livret Voyage', label: 'Livret voyage', isin: '', pocket: 'Projet voyage', assetClass: 'Liquidités', scope: 'projet', quantity: null, price: null, value: 2600, indexKey: '', leverage: null, comment: '', goal: 'voyage' },
  ];
  const total = positions.reduce((s, p) => s + (p.value ?? p.quantity * p.price), 0);

  // Relevés mensuels et points quotidiens : patrimoine qui monte vers le total du jour.
  const points = [];
  const history = [];
  const days = 3 * 365;
  let v = total * 0.52;
  const drift = (total / v) ** (1 / days);
  const raw = [];
  for (let i = 0; i <= days; i++) {
    raw.push({ d: addDays(start, i), v });
    v *= drift * (1 + (rand() - 0.5) * 0.012);
  }
  const k = total / raw.at(-1).v;
  for (const [i, r] of raw.entries()) {
    const value = Math.round(r.v * k);
    const next = raw[i + 1]?.d;
    if (r.d.getUTCDay() !== 0 && r.d.getUTCDay() !== 6 && i < raw.length - 1) points.push({ date: iso(r.d), total: value, source: 'auto' });
    if (next && next.getUTCMonth() !== r.d.getUTCMonth()) history.push({ month: iso(r.d).slice(0, 7), total: value, note: '' });
  }

  const startMonth = iso(start).slice(0, 7);
  const goalYear = today.getUTCFullYear() + 13;
  const data = {
    version: 1,
    people: {
      alice: {
        positions,
        movements,
        prices,
        history,
        points,
        targets: [
          { kind: 'class', name: 'Actions', pct: 78 },
          { kind: 'class', name: 'Obligations', pct: 5 },
          { kind: 'class', name: 'SCPI', pct: 6 },
          { kind: 'class', name: 'Crypto', pct: 6 },
          { kind: 'class', name: 'Fonds euros', pct: 5 },
          { kind: 'pocket', name: 'MSCI World', pct: 40 },
          { kind: 'pocket', name: 'Nasdaq-100', pct: 15 },
          { kind: 'pocket', name: 'World x2', pct: 15, min: 11, max: 19 },
          { kind: 'pocket', name: 'Momentum', pct: 15 },
          { kind: 'pocket', name: 'Europe Small', pct: 15 },
        ],
        todos: [
          { text: 'Faire le versement du mois sur le PEA', amount: 1500, due: iso(addDays(today, 6)), done: false },
          { text: 'Renforcer Europe Small', amount: 800, due: null, done: false },
          { text: 'Ouvrir le PEA-PME', amount: null, due: null, done: true },
        ],
        notes: [{ title: 'Règle du levier', body: 'World x2 entre 11 % et 19 % de la partie actions. Au-delà, vendre vers MSCI World.' }],
        goals: [{ key: 'voyage', name: 'Voyage au Japon', target: 6000, due: `${today.getUTCFullYear() + 1}-09`, initial: 1000, monthly: 200, start: iso(addDays(today, -240)).slice(0, 7), comment: '' }],
        accounts: [
          { name: 'PEA', kind: 'PEA', broker: 'Saxo Bank', logo: 'saxo', opened: iso(addDays(start, -900)), contributions: 38000 },
          { name: 'PEA-PME', kind: 'PEA-PME', broker: 'BoursoBank', logo: 'boursobank', opened: iso(addDays(start, -100)), contributions: 6000 },
          { name: 'CTO', kind: 'CTO', broker: 'Saxo Bank', logo: 'saxo', opened: iso(addDays(start, -400)), contributions: null },
          { name: 'Assurance-vie', kind: 'AV', broker: 'CNP Assurances', logo: 'cnp', opened: iso(addDays(start, -1500)), contributions: 13000, fee: 0.6 },
          { name: 'Ledger', kind: 'Crypto', broker: 'Ledger', logo: 'ledger', opened: null, contributions: null },
        ],
        settings: {
          driftThreshold: 5,
          profile: {
            birthDate: `${goalYear - 45}-09-12`,
            household: 'single',
            taxParts: 1,
            dependents: 0,
            tmi: 30,
            annualGrossIncome: 58000,
            monthlyNetBeforeTax: 3750,
            withholdingRatePct: 10.5,
            retirementAge: 62,
            riskProfile: 'dynamique',
            safetyNetMonths: 6,
            monthlyEssentialOverride: null,
          },
          budget: { cycleStartDay: 1, alertPriceChange: true },
          projection: {
            startMonth, startCapital: Math.round(total * 0.52), contributions: [{ until: null, monthly: 1500 }], extraYearly: 2000,
            returns: { Actions: 7.5, Obligations: 3, SCPI: 5, Immobilier: 4, Crypto: 8, 'Fonds euros': 2.5, Liquidités: 2, Autre: 3 },
            goalMonth: `${goalYear}-09`, goalLabel: 'Age 45',
          },
          rente: { birthMonth: `${goalYear - 45}-09`, incomeMonthly: 2000, inflation: 2.5, withdrawalRate: 3.5, tax: 20, returnNominal: 5, endAge: 105, reserveYears: 4 },
        },
      },
    },
  };

  // Cours du jour rendus par la fausse source de cours (dernier cours et clôture de la veille).
  const quotes = new Map(QUOTED.map((q) => [q.isin || q.label, { price: q.price, prev: round(q.price / (1 + q.day / 100), 4), symbol: q.quoteSymbol || 'DEMO.PA' }]));
  return { data, quotes, total };
}

/** Seed a realistic synthetic MSCI World rebalance snapshot diff into SQLite for demos/screenshots. */
export async function seedDemoRebalances(server, now = new Date()) {
  const store = await server.patrimoineStore();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dBase = iso(addDays(today, -90));
  const dBefore = iso(addDays(today, -15));
  const dAfter = iso(addDays(today, -14));

  const before = [
    ['NVIDIA', 5.2], ['APPLE', 4.7], ['MICROSOFT CORP', 4.3], ['AMAZON.COM INC', 2.8],
    ['ALPHABET A', 2.9], ['META PLATFORMS CLASS A', 1.9], ['BROADCOM INC', 1.6],
    ['TESLA INC', 1.5], ['JPMORGAN CHASE & CO', 1.2], ['ELI LILLY', 1.1],
    ['VISA CLASS A', 0.9], ['EXXON MOBIL CORP', 0.85], ['JOHNSON & JOHNSON', 0.75],
    ['ASML HOLDING', 0.65], ['LEGACY RETAIL CORP', 0.35], ['OLD ENERGY INC', 0.25],
  ];
  const after = [
    ['NVIDIA', 5.6], ['APPLE', 4.5], ['MICROSOFT CORP', 4.2], ['AMAZON.COM INC', 2.9],
    ['ALPHABET A', 2.95], ['META PLATFORMS CLASS A', 2.1], ['BROADCOM INC', 1.9],
    ['TESLA INC', 1.4], ['JPMORGAN CHASE & CO', 1.25], ['ELI LILLY', 1.15],
    ['VISA CLASS A', 0.9], ['EXXON MOBIL CORP', 0.8], ['JOHNSON & JOHNSON', 0.7],
    ['ASML HOLDING', 0.7], ['PALANTIR TECHNOLOGIES CLASS A', 0.55], ['APP LOVIN CORP', 0.42],
    ['MICROSTRATEGY INC', 0.38],
  ];

  // Ensure rebalance tables exist.
  await fetch(`http://127.0.0.1:${server.address().port}/api/rebalances`);
  const ins = store.db.prepare(
    'INSERT OR REPLACE INTO rebalance_snapshots (index_key, date, role, label, index_code, fetched_at, count, constituents) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  ins.run('msci_world', dBase, 'baseline', 'MSCI World', '990100', `${dBase}T07:00:00Z`, before.length, JSON.stringify(before));
  ins.run('msci_world', dBefore, 'before', 'MSCI World', '990100', `${dBefore}T07:00:00Z`, before.length, JSON.stringify(before));
  ins.run('msci_world', dAfter, 'after', 'MSCI World', '990100', `${dAfter}T07:00:00Z`, after.length, JSON.stringify(after));
}

/** Alimente des données budgétaires réalistes (cycles passés + courant, PDNG, transferts, abonnements, enveloppes). */
export async function seedDemoBudget(server, now = new Date()) {
  const budget = await server.patrimoineBudget();
  const bStore = budget.store;
  const engine = budget.engine;
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const curY = today.getUTCFullYear();
  const curM = today.getUTCMonth() + 1;
  const ym = (offset) => {
    const idx = curY * 12 + (curM - 1) + offset;
    return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
  };
  const dOf = (offset, day) => `${ym(offset)}-${String(Math.min(day, 28)).padStart(2, '0')}`;
  const todayIso = iso(today);

  const cc = bStore.saveManualAccount('alice', { name: 'Compte courant', kind: 'CACC' });
  const livret = bStore.saveManualAccount('alice', { name: 'Livret A', kind: 'SVGS' });
  const salaire = bStore.categoryBySlug('alice', 'salaire');
  const loyer = bStore.categoryBySlug('alice', 'loyer');
  const courses = bStore.categoryBySlug('alice', 'courses');
  const alim = bStore.categoryBySlug('alice', 'alimentation');
  const num = bStore.categoryBySlug('alice', 'services-numeriques');
  const loisirs = bStore.categoryBySlug('alice', 'loisirs');

  // 3 mois précédents complets + mois en cours (dates <= todayIso).
  for (const off of [-3, -2, -1, 0]) {
    const add = (day, amount, merchantLabel, categoryId, accId = cc.id) => {
      const date = dOf(off, day);
      if (date > todayIso) return;
      bStore.createManualTransaction('alice', { date, amount, merchantLabel, manualAccountId: accId, categoryId });
    };
    add(1, 3350, 'VIR SEPA EMPLOYEUR DEMO', salaire.id);
    add(2, -980, 'PRLV LOYER APPARTEMENT', loyer.id);
    add(3, -450, 'Virement Livret A', null, cc.id);
    add(3, 450, 'Virement depuis Compte courant', null, livret.id);
    add(4, -82.4, 'CB CARREFOUR MARKET PARIS', null);
    add(6, -15.99, 'NETFLIX', loisirs.id);
    add(8, -68.5, 'CB MONOPRIX', null);
    add(10, -42.0, 'CB EDF PARTICULIERS', null);
    add(12, -34.0, 'CB RESTAU DU QUARTIER', loisirs.id);
  }
  // Opération en attente (PDNG) + opération non catégorisée (pour tester triage & Word Picker).
  bStore.upsertBankTransactions('alice', null, [{
    externalId: 'demo-pdng-1',
    date: todayIso,
    amount: -27.9,
    currency: 'EUR',
    status: 'PDNG',
    counterparty: 'CB CARREFOUR CITY',
    description: 'Paiement carte en attente',
  }], { now, complete: false });
  bStore.createManualTransaction('alice', { date: todayIso, amount: -19.5, merchantLabel: 'ATELIER CAFE TORREFACTEUR', manualAccountId: cc.id });

  bStore.saveEnvelope('alice', { categoryId: alim.id, amount: 450 });
  bStore.saveEnvelope('alice', { categoryId: loisirs.id, amount: 200 });
  engine.processAfterSync('alice', todayIso);
  // Assure au moins une série confirmée pour les écrans Abonnements.
  if (!bStore.listRecurring('alice').some((r) => r.status === 'confirmed')) {
    bStore.saveRecurring('alice', { label: 'Netflix', amount: 15.99, cadence: 'monthly', direction: 'expense', nextDueDate: todayIso, categoryId: loisirs.id, status: 'confirmed' });
  }
  void courses;
  void num;
}

/** Fausse source de cours du serveur : rend les cours du jour de demoData, sans réseau. */
export function demoQuotes(quotes, date = new Date().toISOString().slice(0, 10)) {
  return async (list) =>
    list.flatMap((p, index) => {
      const q = quotes.get(p.isin || p.label);
      return q ? [{ index, symbol: q.symbol, price: q.price, date, prev: q.prev }] : [];
    });
}

// Composition fictive des indices : quelques sociétés, poids par indice (le reste en « Autres sociétés »).
const COMPANIES = [
  ['NVIDIA', 'États-Unis', 'Technologies de l’information', { msci_world: 5.4, nasdaq100: 9.1, msci_world_momentum: 6.2 }],
  ['APPLE', 'États-Unis', 'Technologies de l’information', { msci_world: 4.6, nasdaq100: 8.3 }],
  ['MICROSOFT CORP', 'États-Unis', 'Technologies de l’information', { msci_world: 4.2, nasdaq100: 7.6, msci_world_momentum: 3.1 }],
  ['AMAZON.COM INC', 'États-Unis', 'Consommation cyclique', { msci_world: 2.7, nasdaq100: 5.4 }],
  ['ALPHABET A', 'États-Unis', 'Communication', { msci_world: 2.9, nasdaq100: 5.2, msci_world_momentum: 2.4 }],
  ['BROADCOM INC', 'États-Unis', 'Technologies de l’information', { msci_world: 1.7, nasdaq100: 4.9, msci_world_momentum: 4.4 }],
  ['META PLATFORMS CLASS A', 'États-Unis', 'Communication', { msci_world: 1.9, nasdaq100: 3.6, msci_world_momentum: 3.8 }],
  ['TESLA INC', 'États-Unis', 'Consommation cyclique', { msci_world: 1.5, nasdaq100: 3.4 }],
  ['JPMORGAN CHASE & CO', 'États-Unis', 'Finance', { msci_world: 1.1, msci_world_momentum: 3.3 }],
  ['ELI LILLY', 'États-Unis', 'Santé', { msci_world: 1.0, msci_world_momentum: 2.1 }],
  ['VISA CLASS A', 'États-Unis', 'Finance', { msci_world: 0.8, msci_world_momentum: 1.4 }],
  ['NETFLIX', 'États-Unis', 'Communication', { msci_world: 0.6, nasdaq100: 2.6, msci_world_momentum: 2.2 }],
  ['COSTCO WHOLESALE CORP', 'États-Unis', 'Consommation de base', { msci_world: 0.6, nasdaq100: 2.3 }],
  ['PALANTIR TECHNOLOGIES CLASS A', 'États-Unis', 'Technologies de l’information', { msci_world: 0.5, nasdaq100: 2.0, msci_world_momentum: 2.6 }],
  ['EXXON MOBIL CORP', 'États-Unis', 'Énergie', { msci_world: 0.8 }],
  ['JOHNSON & JOHNSON', 'États-Unis', 'Santé', { msci_world: 0.7 }],
  ['ASML HOLDING', 'Pays-Bas', 'Technologies de l’information', { msci_world: 0.6, nasdaq100: 0.9 }],
  ['TOYOTA MOTOR', 'Japon', 'Consommation cyclique', { msci_world: 0.5 }],
  ['SONY GROUP', 'Japon', 'Consommation cyclique', { msci_world: 0.3, msci_world_momentum: 0.9 }],
  ['NESTLE SA', 'Suisse', 'Consommation de base', { msci_world: 0.4 }],
  ['HSBC HOLDINGS PLC', 'Royaume-Uni', 'Finance', { msci_world: 0.4, msci_world_momentum: 1.2 }],
  ['SAP', 'Allemagne', 'Technologies de l’information', { msci_world: 0.4, msci_world_momentum: 1.1 }],
  ['SIEMENS N AG', 'Allemagne', 'Industrie', { msci_world: 0.3 }],
  ['LVMH', 'France', 'Consommation cyclique', { msci_world: 0.3 }],
  ['SCHNEIDER ELECTRIC', 'France', 'Industrie', { msci_world: 0.25 }],
  ['ROYAL BANK OF CANADA', 'Canada', 'Finance', { msci_world: 0.3 }],
  ['TRIGANO', 'France', 'Consommation cyclique', { independance_europe_small: 4.8 }],
  ['KONTRON', 'Allemagne', 'Technologies de l’information', { independance_europe_small: 4.1 }],
  ['ELIS', 'France', 'Industrie', { independance_europe_small: 3.9 }],
  ['DANIELI', 'Italie', 'Industrie', { independance_europe_small: 3.6 }],
  ['VISCOFAN', 'Espagne', 'Consommation de base', { independance_europe_small: 3.2 }],
  ['SOPRA STERIA', 'France', 'Technologies de l’information', { independance_europe_small: 3.0 }],
  ['BUZZI', 'Italie', 'Matériaux', { independance_europe_small: 2.8 }],
  ['ID LOGISTICS', 'France', 'Industrie', { independance_europe_small: 2.5 }],
];
const INDEX_LABELS = { msci_world: 'MSCI World', nasdaq100: 'Nasdaq-100', msci_world_momentum: 'MSCI World Momentum', independance_europe_small: 'Indépendance Europe Small' };

/** Fausse réponse de /api/compute pour le corps envoyé par l'appli (positions et candidats par clé d'indice). */
export function demoCompute(body) {
  const label = (k) => INDEX_LABELS[k] || k;
  const total = (k) => COMPANIES.reduce((s, c) => s + (c[3][k] || 0), 0);
  const positions = (body.positions || []).map((p) => ({ key: p.key, label: label(p.key), amount: Number(p.value) }));
  const candidates = (body.candidates || []).map((p) => ({ key: p.key, label: label(p.key), amount: 0 }));
  const all = [...positions, ...candidates];
  const rows = COMPANIES.filter((c) => all.some((p) => c[3][p.key])).map(([company, country, sector, w]) => ({
    company, tickers: [], country, sector, market: 'Développés', region: country === 'États-Unis' ? 'Amérique du Nord' : country === 'Japon' ? 'Asie-Pacifique' : 'Europe', currency: 'EUR',
    weights: Object.fromEntries(all.filter((p) => w[p.key]).map((p) => [p.label, w[p.key] / total(p.key)])),
  }));
  return { positions, candidates, rows, candidateRows: [], warning: null };
}
