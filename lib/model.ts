// Token Radar model — every number on the board is derived here from the sealed snapshot alone.
//
// Method (no hardcoded names, no external data):
//   1. Universe funnel: all protocols -> records a token / records no token -> rankable pre-token
//      (the watchlist's own exclusion rule, minus its $50M floor: wrapped/staked/bridged/CEX
//      products and versioned re-listings are not launches still to come).
//   2. Conditional value: Huber-robust ridge regression  log10(mcap) ~ log10(TVL) + category
//      effects  fitted on the protocols that record both a token and a market cap. Category
//      effects are shrunk (ridge lambda = 16) so a category with one comparable cannot dominate;
//      Huber weights (delta = 1.345) stop a few giant mcaps from dragging the fit. A bounded
//      7-day momentum multiplier (half the clipped TVL change) is applied on top.
//   3. Launch odds (v2): ridge-penalised logistic regression for "records a token" on log TVL,
//      size percentile within category, fine age cohort, category, chain footprint (which
//      chains, shrunk), chain count and 7-day change. This is a peer-prevalence proxy for
//      "a token eventually exists", not a promise or a date.
//   4. Implied value = conditional value x launch odds (probability-weighted). Rank is by implied.
//   5. Honesty checks: repeated 5-fold cross-validation, out of sample, for both halves —
//      R2/MAE in log10 for value, Brier/log-loss against the base rate for odds. The dashboard
//      shows these numbers next to the board, and each row carries an 80% interval from the
//      out-of-sample residuals. A protocol "records no token" in DefiLlama; that is never
//      stated as proof it has none.

export interface SnapshotProtocol {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
export interface Snapshot { as_of: string; source: string; floor_usd: number; protocols: SnapshotProtocol[]; watchlist: string[]; }

export const RIDGE_LAMBDA = 16;     // category-effect shrinkage: cross-validation optimum plateau; a one-comp category moves value by at most ~x1.5
export const ODDS_SHRINK = 12;      // pseudo-count pulling displayed cohort rates toward the global rate
export const HUBER_DELTA = 1.345;   // standard Huber tuning constant for the value fit
const DAY_MS = 86_400_000;
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

export function recordsToken(p: SnapshotProtocol): boolean { return p.gecko_id !== null || p.symbol !== null; }
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const d = Math.round((Date.parse(asOf) - Date.parse(listedAt)) / DAY_MS);
  return Number.isFinite(d) ? Math.max(0, d) : null;
}
export function ageCohort(age: number | null): string {
  if (age === null) return 'age unknown';
  if (age < 90) return '<90d'; if (age < 365) return '90d-1y'; if (age < 730) return '1-2y'; return '2y+';
}
/** Why a no-token protocol is not a launch still to come, or null when it is rankable. */
export function exclusionReason(p: SnapshotProtocol): string | null {
  if (recordsToken(p)) return 'records a token';
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return 'wrapped/staked/bridged/CEX category';
  if (VERSIONED.test(p.name)) return 'versioned re-listing';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped/staked product name';
  if (EXCHANGE_PREFIX.test(p.name)) return 'exchange product';
  return null;
}
export function isRankable(p: SnapshotProtocol): boolean { return exclusionReason(p) === null; }
/** Peer universe for odds validation: protocols that could launch (or did), wrapped/staked/
 *  bridged/CEX products and versioned re-listings set aside whatever their token record. */
export function isPeer(p: SnapshotProtocol): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  return !VERSIONED.test(p.name) && !WRAPPED_WORD.test(p.name) && !EXCHANGE_PREFIX.test(p.name);
}
export function fineCohort(age: number | null): string {
  if (age === null) return 'age unknown';
  if (age < 90) return '<90d'; if (age < 180) return '90-180d'; if (age < 365) return '180d-1y';
  if (age < 730) return '1-2y'; if (age < 1095) return '2-3y'; return '3y+';
}

// ---------- small numeric helpers ----------
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const clip = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const logit = (q: number): number => Math.log(clip(q, 1e-6, 1 - 1e-6) / (1 - clip(q, 1e-6, 1 - 1e-6)));
const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));
function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const at = clip(q, 0, 1) * (sorted.length - 1), lo = Math.floor(at);
  return sorted[lo]! + (sorted[Math.min(lo + 1, sorted.length - 1)]! - sorted[lo]!) * (at - lo);
}
/** Deterministic PRNG so cross-validation folds are identical on every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function shuffled<T>(xs: T[], seed: number): T[] {
  const out = xs.slice(), rnd = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
}

// ---------- conditional value: ridge log-log fit with shrunk category effects ----------
export interface ValueFit {
  interceptAt10M: number; slope: number; categoryEffect: Map<string, number>;
  comps: number; compsByCategory: Map<string, number>; inSampleR2: number; residualSd: number;
}
const catOf = (p: SnapshotProtocol): string => p.category ?? 'Uncategorised';
function designRow(p: SnapshotProtocol, cats: string[]): number[] {
  const row = [1, Math.log10(Math.max(1, p.tvl_usd)) - 7]; // centred at $10M TVL for a readable intercept
  for (const c of cats) row.push(catOf(p) === c ? 1 : 0);
  return row;
}
function solveLinear(matrix: number[][], vector: number[]): number[] {
  const n = vector.length, a = matrix.map((row, i) => [...row, vector[i]!]);
  for (let i = 0; i < n; i++) {
    let piv = i; for (let r = i + 1; r < n; r++) if (Math.abs(a[r]![i]!) > Math.abs(a[piv]![i]!)) piv = r;
    [a[i], a[piv]] = [a[piv]!, a[i]!];
    const d = a[i]![i]! || 1e-12;
    for (let j = i; j <= n; j++) a[i]![j]! /= d;
    for (let r = 0; r < n; r++) if (r !== i) { const f = a[r]![i]!; for (let j = i; j <= n; j++) a[r]![j]! -= f * a[i]![j]!; }
  }
  return a.map((row) => row[n]!);
}
export function fitConditionalValue(comps: SnapshotProtocol[], lambda: number = RIDGE_LAMBDA): ValueFit {
  const cats = [...new Set(comps.map(catOf))].sort();
  const x = comps.map((p) => designRow(p, cats)), y = comps.map((p) => Math.log10(p.mcap_usd!));
  const n = cats.length + 2;
  const solveWeighted = (weights: number[]): number[] => {
    const gram = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) =>
      x.reduce((s, row, k) => s + weights[k]! * row[i]! * row[j]!, 0) + (i === j ? (i < 2 ? 1e-6 : lambda) : 0)));
    const rhs = Array.from({ length: n }, (_, i) => x.reduce((s, row, k) => s + weights[k]! * row[i]! * y[k]!, 0));
    return solveLinear(gram, rhs);
  };
  // Huber IRLS: down-weight protocols whose mcap is far from the size curve, so a handful of
  // giant outliers cannot drag the slope; scale from the MAD of residuals each round.
  let w = solveWeighted(y.map(() => 1));
  for (let iter = 0; iter < 30; iter++) {
    const resid0 = y.map((v, k) => v - x[k]!.reduce((s, val, i) => s + val * w[i]!, 0));
    const med = quantile(resid0.slice().sort((a, b) => a - b), 0.5);
    const mad = quantile(resid0.map((e) => Math.abs(e - med)).sort((a, b) => a - b), 0.5);
    const scale = 1.4826 * mad + 1e-9;
    const weights = resid0.map((e) => 1 / Math.max(1, Math.abs(e / (HUBER_DELTA * scale))));
    const next = solveWeighted(weights);
    const shift = Math.max(...next.map((v, i) => Math.abs(v - w[i]!)));
    w = next;
    if (shift < 1e-10) break;
  }
  const fitted = x.map((row) => row.reduce((s, v, i) => s + v * w[i]!, 0));
  const resid = y.map((v, i) => v - fitted[i]!);
  const ssTot = y.reduce((s, v) => s + (v - mean(y)) ** 2, 0);
  const compsByCategory = new Map<string, number>();
  for (const p of comps) compsByCategory.set(catOf(p), (compsByCategory.get(catOf(p)) ?? 0) + 1);
  return {
    interceptAt10M: w[0]!, slope: w[1]!,
    categoryEffect: new Map(cats.map((c, i) => [c, w[i + 2]!])),
    comps: comps.length, compsByCategory,
    inSampleR2: 1 - resid.reduce((s, e) => s + e * e, 0) / ssTot,
    residualSd: Math.sqrt(mean(resid.map((e) => e * e))),
  };
}
/** Bounded momentum: half the 7-day TVL change, clipped so one wild week cannot re-rank the board. */
export function growthMultiplier(change7d: number | null): number {
  if (change7d === null || !Number.isFinite(change7d)) return 1;
  return 1 + clip(change7d, -30, 60) / 200;
}
export function conditionalValue(p: SnapshotProtocol, fit: ValueFit): { base: number; categoryMult: number; growthMult: number; conditional: number } {
  const base = 10 ** (fit.interceptAt10M + fit.slope * (Math.log10(Math.max(1, p.tvl_usd)) - 7));
  const categoryMult = 10 ** (fit.categoryEffect.get(catOf(p)) ?? 0);
  const growthMult = growthMultiplier(p.change_7d);
  return { base, categoryMult, growthMult, conditional: base * categoryMult * growthMult };
}

// ---------- launch odds: ridge-penalised logistic regression on peer features ----------
// Features (all from the snapshot, encodings fitted inside each CV fold): log10 TVL, size
// percentile within category, log2 chain count, clipped 7-day change (+missing flag), fine age
// cohort, category, and chain footprint (multi-hot for chains carrying >= 10 protocols: being
// on old chains vs brand-new ones is a maturity signal). Penalties shrink thin categories and
// chains toward no effect. Displayed category/cohort rates stay as shrunk prevalence for the
// detail view; the odds themselves come from the logistic model.
export interface OddsModel {
  globalRate: number;
  byCategory: Map<string, { n: number; rate: number }>;
  byCohort: Map<string, { n: number; rate: number }>;
  weights: number[]; categories: string[]; chains: string[];
  categoryTvlLog: Map<string, number[]>; allTvlLog: number[];
}
const FINE_COHORTS = ['<90d', '90-180d', '180d-1y', '1-2y', '2-3y', '3y+', 'age unknown'];
function oddsDesign(p: SnapshotProtocol, asOf: string, m: Omit<OddsModel, 'weights' | 'globalRate' | 'byCategory' | 'byCohort'>): { row: number[]; penalty: number[] } {
  const lt = Math.log10(Math.max(1, p.tvl_usd));
  const cohort = fineCohort(ageDays(asOf, p.listed_at));
  const within = m.categoryTvlLog.get(catOf(p)) ?? m.allTvlLog;
  let below = 0; while (below < within.length && within[below]! < lt) below++;
  const row = [1, lt - 7, below / Math.max(1, within.length) - 0.5,
    Math.log2(Math.max(1, p.chains.length)),
    p.change_7d === null ? 0 : clip(p.change_7d, -30, 60) / 100,
    p.change_7d === null ? 1 : 0];
  const penalty = [1e-6, 1, 1, 1, 1, 1];
  for (const c of FINE_COHORTS.slice(1)) { row.push(cohort === c ? 1 : 0); penalty.push(2); }
  for (const c of m.categories) { row.push(catOf(p) === c ? 1 : 0); penalty.push(4); }
  for (const c of m.chains) { row.push(p.chains.includes(c) ? 1 : 0); penalty.push(8); }
  return { row, penalty };
}
export function fitLaunchOdds(all: SnapshotProtocol[], asOf: string): OddsModel {
  const globalRate = (all.filter(recordsToken).length + 1) / (all.length + 2);
  const tally = (key: (p: SnapshotProtocol) => string): Map<string, { n: number; rate: number }> => {
    const raw = new Map<string, { n: number; hits: number }>();
    for (const p of all) { const k = key(p), t = raw.get(k) ?? { n: 0, hits: 0 }; t.n++; if (recordsToken(p)) t.hits++; raw.set(k, t); }
    return new Map([...raw].map(([k, t]) => [k, { n: t.n, rate: (t.hits + ODDS_SHRINK * globalRate) / (t.n + ODDS_SHRINK) }]));
  };
  const chainCounts = new Map<string, number>();
  for (const p of all) for (const c of p.chains) chainCounts.set(c, (chainCounts.get(c) ?? 0) + 1);
  const categoryTvlLog = new Map<string, number[]>();
  for (const p of all) {
    const arr = categoryTvlLog.get(catOf(p)) ?? [];
    arr.push(Math.log10(Math.max(1, p.tvl_usd))); categoryTvlLog.set(catOf(p), arr);
  }
  for (const arr of categoryTvlLog.values()) arr.sort((a, b) => a - b);
  const scaffold = {
    categories: [...new Set(all.map(catOf))].sort(),
    chains: [...chainCounts].filter(([, n]) => n >= 10).map(([c]) => c).sort(),
    categoryTvlLog,
    allTvlLog: all.map((p) => Math.log10(Math.max(1, p.tvl_usd))).sort((a, b) => a - b),
  };
  const x = all.map((p) => oddsDesign(p, asOf, scaffold));
  const y = all.map((p) => (recordsToken(p) ? 1 : 0));
  const penalty = x[0]!.penalty, dim = penalty.length;
  let w = new Array(dim).fill(0);
  w[0] = logit(globalRate);
  for (let iter = 0; iter < 60; iter++) { // Newton steps on the penalised log-likelihood
    const grad = penalty.map((pen, i) => pen * w[i]!);
    const hess = Array.from({ length: dim }, (_, i) => Array.from({ length: dim }, (_, j) => (i === j ? penalty[i]! + 1e-9 : 0)));
    for (let k = 0; k < all.length; k++) {
      const row = x[k]!.row;
      const q = sigmoid(row.reduce((s, v, i) => s + v * w[i]!, 0));
      const wt = Math.max(q * (1 - q), 1e-9);
      for (let i = 0; i < dim; i++) {
        if (row[i] === 0) continue;
        grad[i]! += row[i]! * (q - y[k]!);
        for (let j = i; j < dim; j++) if (row[j] !== 0) hess[i]![j]! += wt * row[i]! * row[j]!;
      }
    }
    for (let i = 0; i < dim; i++) for (let j = 0; j < i; j++) hess[i]![j] = hess[j]![i]!;
    const step = solveLinear(hess, grad);
    w = w.map((v, i) => v - step[i]!);
    if (Math.max(...step.map(Math.abs)) < 1e-10) break;
  }
  return {
    globalRate, byCategory: tally(catOf),
    byCohort: tally((p) => fineCohort(ageDays(asOf, p.listed_at))),
    weights: w, ...scaffold,
  };
}
export function launchOdds(p: SnapshotProtocol, asOf: string, model: OddsModel): { odds: number; categoryRate: number; cohortRate: number; cohort: string } {
  const cohort = fineCohort(ageDays(asOf, p.listed_at));
  const { row } = oddsDesign(p, asOf, model);
  const odds = sigmoid(row.reduce((s, v, i) => s + v * model.weights[i]!, 0));
  return {
    odds: clip(odds, 0.005, 0.995),
    categoryRate: model.byCategory.get(catOf(p))?.rate ?? model.globalRate,
    cohortRate: model.byCohort.get(cohort)?.rate ?? model.globalRate,
    cohort,
  };
}

// ---------- out-of-sample validation (repeated deterministic 5-fold) ----------
export interface Validation {
  valueR2: number; valueMaeLog10: number; valueMedianFactor: number; intervalFactor80: number;
  brier: number; brierBase: number; logLoss: number; logLossBase: number; auc: number;
  peerBrier: number; peerAuc: number; peerN: number; folds: number;
}
function aucOf(pairs: { y: number; q: number }[]): number {
  const sorted = pairs.slice().sort((a, b) => a.q - b.q);
  let rankSum = 0, positives = 0;
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1]!.q === sorted[i]!.q) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) if (sorted[k]!.y === 1) { rankSum += avgRank; positives++; }
    i = j + 1;
  }
  const negatives = pairs.length - positives;
  return positives && negatives ? (rankSum - positives * (positives + 1) / 2) / (positives * negatives) : 0.5;
}
export function crossValidate(snapshot: Snapshot, comps: SnapshotProtocol[]): Validation {
  const repeats = 4, k = 5;
  const valueErr: number[] = [], yAll = comps.map((p) => Math.log10(p.mcap_usd!));
  for (let r = 0; r < repeats; r++) {
    const order = shuffled(comps.map((_, i) => i), 101 + r);
    for (let f = 0; f < k; f++) {
      const testIdx = new Set(order.filter((_, i) => i % k === f));
      const fit = fitConditionalValue(comps.filter((_, i) => !testIdx.has(i)));
      for (const i of testIdx) valueErr.push(yAll[i]! - Math.log10(conditionalValue(comps[i]!, { ...fit }).conditional / growthMultiplier(comps[i]!.change_7d)));
    }
  }
  let brier = 0, brierBase = 0, logLoss = 0, logLossBase = 0, n = 0;
  const oof: { y: number; q: number; peer: boolean }[] = [];
  for (let r = 0; r < repeats; r++) {
    const order = shuffled(snapshot.protocols.map((_, i) => i), 707 + r);
    for (let f = 0; f < k; f++) {
      const testIdx = new Set(order.filter((_, i) => i % k === f));
      const train = snapshot.protocols.filter((_, i) => !testIdx.has(i));
      const model = fitLaunchOdds(train, snapshot.as_of);
      for (const i of testIdx) {
        const p = snapshot.protocols[i]!, y = recordsToken(p) ? 1 : 0;
        const q = clip(launchOdds(p, snapshot.as_of, model).odds, 0.005, 0.995), g = model.globalRate;
        brier += (q - y) ** 2; brierBase += (g - y) ** 2;
        logLoss += -(y * Math.log(q) + (1 - y) * Math.log(1 - q));
        logLossBase += -(y * Math.log(g) + (1 - y) * Math.log(1 - g));
        oof.push({ y, q, peer: isPeer(p) });
        n++;
      }
    }
  }
  const absErr = valueErr.map(Math.abs).sort((a, b) => a - b);
  const ssTot = yAll.reduce((s, v) => s + (v - mean(yAll)) ** 2, 0) * repeats;
  return {
    valueR2: 1 - valueErr.reduce((s, e) => s + e * e, 0) / ssTot,
    valueMaeLog10: mean(absErr),
    valueMedianFactor: 10 ** quantile(absErr, 0.5),
    intervalFactor80: 10 ** quantile(absErr, 0.8),
    brier: brier / n, brierBase: brierBase / n, logLoss: logLoss / n, logLossBase: logLossBase / n,
    auc: aucOf(oof),
    peerBrier: mean(oof.filter((o) => o.peer).map((o) => (o.q - o.y) ** 2)),
    peerAuc: aucOf(oof.filter((o) => o.peer)),
    peerN: new Set(snapshot.protocols.filter(isPeer).map((p) => p.slug)).size,
    folds: repeats * k,
  };
}

// ---------- farm plans: concrete, category-aware, costed ----------
export interface FarmStep { action: string; cost: string; time: string; }
const CHAIN_GAS: Record<string, string> = {
  Ethereum: '$8-35 gas', Solana: '<$0.05 fees', Base: '$0.05-0.60 gas', Arbitrum: '$0.05-0.60 gas',
  Optimism: '$0.05-0.60 gas', Polygon: '$0.01-0.20 gas', Binance: '$0.10-0.80 gas', Avalanche: '$0.05-0.50 gas',
  Tron: '$1-4 fees', Bitcoin: '$2-15 fees',
};
const gasFor = (chain: string): string => CHAIN_GAS[chain] ?? '$0.05-2 gas';
export function capitalFor(tvl: number): number { return tvl >= 5e8 ? 2500 : tvl >= 1e8 ? 1000 : tvl >= 2e7 ? 500 : 250; }
function coreAction(p: SnapshotProtocol, capital: number, chain: string): { verb: string; second: string; risk: string } {
  const c = catOf(p), money = `$${capital.toLocaleString('en-US')}`;
  const table: Record<string, { verb: string; second: string; risk: string }> = {
    Dexs: { verb: `Provide ${money} of LP in a top pool on ${chain} and route 3-5 real swaps/week through ${p.name}`, second: 'Add a second pool pair or a limit/range order so activity is not one pool only', risk: 'Impermanent loss on the LP pair; swap volume with no LP may count for little' },
    Lending: { verb: `Supply ${money} of a major asset on ${p.name} (${chain}) and borrow ~30% against it, keeping health factor above 1.6`, second: 'Repay and re-borrow once, then leave the position seasoned rather than looping leverage', risk: 'Liquidation if collateral falls; borrow rate can exceed supply yield' },
    Derivatives: { verb: `Trade perps on ${p.name} with ${money} margin: several small positions/week, real open interest, no wash volume`, second: 'Hold one position overnight weekly and use a second market (e.g. BTC and ETH) for breadth', risk: 'Trading losses dwarf any future drop; funding and liquidation risk are real' },
    'Prediction Market': { verb: `Fund ${money} on ${p.name} and trade 5-10 markets you actually have a view on, sized $25-100 each`, second: 'Provide liquidity or trade a second category (politics, sports, crypto) for breadth', risk: 'Market losses are the cost; unresolved/voided markets can lock funds' },
    RWA: { verb: `Deposit ${money} into a ${p.name} RWA vault/product on ${chain} after reading its redemption terms`, second: 'Hold through one full yield/redemption cycle instead of depositing and exiting', risk: 'Redemption delays, issuer/custodian risk, possible KYC gates at claim time' },
    CDP: { verb: `Mint ~${money} of the ${p.name} stablecoin against over-collateralised collateral (ratio above 180%)`, second: 'Use the minted stablecoin in one partner pool so usage is visible beyond minting', risk: 'Depeg and liquidation risk; stablecoin yield may not cover borrow cost' },
    'Basis Trading': { verb: `Run the delta-neutral basis trade on ${p.name} with ${money}: long spot/yield leg, short perp leg, matched size`, second: 'Rebalance weekly to keep delta near zero and log funding received', risk: 'Funding flips negative; one leg can be liquidated or depeg' },
    Chain: { verb: `Bridge ${money} to ${p.name} and use 3+ native apps (swap, lend, mint) with weekly transactions`, second: 'Keep a balance on-chain and transact in separate weeks, not one burst', risk: 'Bridge risk; activity on a chain with no points programme may earn nothing' },
    Restaking: { verb: `Restake ${money} of ETH/LST through ${p.name} and delegate to an operator/AVS set`, second: 'Split across two operators or add a second restaked asset', risk: 'Slashing and lock-up; restaking points are heavily diluted' },
    'Collateral Markets': { verb: `Deposit ${money} of collateral into ${p.name} and secure one network/service with it`, second: 'Add a second collateral type or network so the position is not single-purpose', risk: 'Slashing conditions are new and untested; withdrawal queues can be long' },
  };
  if (table[c]) return table[c]!;
  if (/Curator|Allocator|Yield|Vault|Aggregator|Manager|Farming|Staking Pool/.test(c)) {
    return { verb: `Deposit ${money} into a flagship ${p.name} vault on ${chain} and leave it earning; avoid vault-hopping`, second: 'Add a second vault/strategy with a smaller amount so the account shows breadth', risk: 'Vault strategy and curator risk; yield is variable and points, if any, dilute fast' };
  }
  return { verb: `Use ${p.name}'s core product on ${chain} with ${money} of real capital, the way a genuine user would`, second: 'Use a second feature of the product and repeat activity in a later week', risk: 'No points programme may exist; capital is exposed to contract risk for an uncertain reward' };
}
export function farmPlan(p: SnapshotProtocol, age: number | null): { capital: number; weeks: number; steps: FarmStep[]; risks: string[] } {
  const chain = p.chains[0] ?? 'its main chain';
  const capital = capitalFor(p.tvl_usd);
  const weeks = age !== null && age < 180 ? 6 : 10;
  const act = coreAction(p, capital, chain);
  const steps: FarmStep[] = [
    { action: `Verify ${p.name}'s official app and contract addresses from two independent sources before connecting a wallet; use a fresh farming wallet, never your vault`, cost: '$0', time: '20 min once' },
    { action: `Fund that wallet on ${chain} with $${capital.toLocaleString('en-US')} plus a gas buffer; bridge only via the protocol's own or a major bridge`, cost: `${gasFor(chain)} + bridge fee`, time: '15-45 min' },
    { action: act.verb, cost: `${gasFor(chain)} per action`, time: '30-60 min setup' },
    { action: `${act.second}; spread actions over separate days so the account reads as a user, not a burst`, cost: `${gasFor(chain)} per action`, time: '15 min/week' },
    { action: `Hold the position at least ${weeks} weeks; check weekly for a points dashboard, quests or a snapshot announcement and screenshot your balance/points`, cost: '$0 (capital locked)', time: '10 min/week' },
    { action: 'Set an exit rule now: leave if TVL falls 40% from entry, a depeg/exploit hits, or no programme is announced within 6 months; keep the wallet funded for a possible claim', cost: `${gasFor(chain)} to exit`, time: '15 min' },
  ];
  const risks = [
    'No token or airdrop is promised: this protocol records no token in DefiLlama, which is not proof none exists or will launch.',
    act.risk + '.',
    p.change_7d !== null && Math.abs(p.change_7d) > 25
      ? `TVL moved ${p.change_7d.toFixed(1)}% in 7 days: momentum this sharp often reverses or reflects one whale.`
      : 'Points, if a programme exists, are usually diluted by late farmers; early size beats late volume.',
    'Smart-contract, bridge and phishing risk apply to every step; never sign an unlimited approval.',
  ];
  return { capital, weeks, steps, risks };
}
export const stepText = (s: FarmStep): string => `${s.action} (cost: ${s.cost}; time: ${s.time})`.slice(0, 600);

// ---------- board assembly ----------
export interface BoardRow {
  slug: string; name: string; rank: number; implied_value_usd: number; farm_steps: string[];
  category: string; chains: string[]; tvl_usd: number; change_7d: number | null; age_days: number | null;
  watchlist: boolean; conditional_value_usd: number; launch_odds: number; confidence: string;
}
export interface RadarRow extends Omit<BoardRow, 'farm_steps'> {
  base_usd: number; category_mult: number; growth_mult: number; category_rate: number; cohort_rate: number;
  cohort: string; comps_in_category: number; interval_lo_usd: number; interval_hi_usd: number;
  farm: { capital: number; weeks: number; steps: FarmStep[]; risks: string[] };
}
export interface RadarData {
  meta: Record<string, unknown>; rows: RadarRow[];
  fitPoints: { name: string; category: string; tvl: number; mcap: number }[];
  categoryEffects: { category: string; effect: number; comps: number; tokenRate: number; protocols: number }[];
  cohorts: { cohort: string; protocols: number; tokenRate: number }[];
}
function confidenceGrade(p: SnapshotProtocol, compsInCategory: number, age: number | null): string {
  let score = 0;
  if (compsInCategory >= 8) score += 2; else if (compsInCategory >= 3) score += 1;
  if (age !== null) score += 1;
  if (p.tvl_usd >= 1e8) score += 1;
  if (p.change_7d !== null && Math.abs(p.change_7d) <= 25) score += 1;
  return score >= 4 ? 'A' : score === 3 ? 'B' : score === 2 ? 'C' : 'D';
}
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const all = snapshot.protocols;
  const comps = all.filter((p) => recordsToken(p) && (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0);
  const fit = fitConditionalValue(comps);
  const oddsModel = fitLaunchOdds(all, snapshot.as_of);
  const validation = crossValidate(snapshot, comps);
  const watch = new Set(snapshot.watchlist);
  const rankable = all.filter(isRankable);
  const excluded: Record<string, number> = {};
  for (const p of all) { const r = exclusionReason(p); if (r && r !== 'records a token') excluded[r] = (excluded[r] ?? 0) + 1; }

  const scored = rankable.map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const v = conditionalValue(p, fit);
    const o = launchOdds(p, snapshot.as_of, oddsModel);
    const implied = Math.max(1000, Math.round(v.conditional * o.odds));
    const compsInCategory = fit.compsByCategory.get(catOf(p)) ?? 0;
    const row: RadarRow = {
      slug: p.slug, name: p.name, rank: 0, implied_value_usd: implied,
      category: catOf(p), chains: p.chains, tvl_usd: p.tvl_usd, change_7d: p.change_7d, age_days: age,
      watchlist: watch.has(p.slug), conditional_value_usd: Math.round(v.conditional),
      launch_odds: Math.round(o.odds * 1000) / 1000, confidence: confidenceGrade(p, compsInCategory, age),
      base_usd: Math.round(v.base), category_mult: Math.round(v.categoryMult * 1000) / 1000,
      growth_mult: Math.round(v.growthMult * 1000) / 1000,
      category_rate: Math.round(o.categoryRate * 1000) / 1000, cohort_rate: Math.round(o.cohortRate * 1000) / 1000,
      cohort: o.cohort, comps_in_category: compsInCategory,
      interval_lo_usd: Math.round(implied / validation.intervalFactor80),
      interval_hi_usd: Math.round(implied * validation.intervalFactor80),
      farm: farmPlan(p, age),
    };
    return row;
  }).sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || a.slug.localeCompare(b.slug));
  scored.forEach((row, i) => { row.rank = i + 1; });

  const board: BoardRow[] = scored.map((row) => ({
    slug: row.slug, name: row.name, rank: row.rank, implied_value_usd: row.implied_value_usd,
    farm_steps: row.farm.steps.map(stepText), category: row.category, chains: row.chains,
    tvl_usd: row.tvl_usd, change_7d: row.change_7d, age_days: row.age_days, watchlist: row.watchlist,
    conditional_value_usd: row.conditional_value_usd, launch_odds: row.launch_odds, confidence: row.confidence,
  }));

  const categoryEffects = [...fit.categoryEffect].map(([category, effect]) => ({
    category, effect: Math.round(effect * 1000) / 1000, comps: fit.compsByCategory.get(category) ?? 0,
    tokenRate: Math.round((oddsModel.byCategory.get(category)?.rate ?? oddsModel.globalRate) * 1000) / 1000,
    protocols: oddsModel.byCategory.get(category)?.n ?? 0,
  })).sort((a, b) => b.effect - a.effect);
  // Categories on the board with no comparable still matter for odds; surface them too.
  for (const row of scored) {
    if (!categoryEffects.some((c) => c.category === row.category)) {
      categoryEffects.push({ category: row.category, effect: 0, comps: 0, tokenRate: row.category_rate, protocols: oddsModel.byCategory.get(row.category)?.n ?? 0 });
    }
  }
  const cohortOrder = FINE_COHORTS;
  const radar: RadarData = {
    meta: {
      asOf: snapshot.as_of, source: snapshot.source, floorUsd: snapshot.floor_usd,
      funnel: {
        total: all.length, recordsToken: all.filter(recordsToken).length, compsWithMcap: comps.length,
        recordsNoToken: all.filter((p) => !recordsToken(p)).length, excluded, ranked: scored.length,
        watchlist: snapshot.watchlist.length, watchlistCovered: scored.filter((r) => r.watchlist).length,
      },
      fit: { interceptAt10M: fit.interceptAt10M, slope: fit.slope, lambda: RIDGE_LAMBDA, huberDelta: HUBER_DELTA, comps: fit.comps, inSampleR2: fit.inSampleR2, residualSd: fit.residualSd },
      odds: { globalRate: oddsModel.globalRate, shrink: ODDS_SHRINK, model: 'logistic-ridge', categories: oddsModel.categories.length, chains: oddsModel.chains.length },
      validation,
      medianImplied: quantile(scored.map((r) => r.implied_value_usd).sort((a, b) => a - b), 0.5),
      topImplied: scored[0]?.implied_value_usd ?? 0,
    },
    rows: scored,
    fitPoints: comps.map((p) => ({ name: p.name, category: catOf(p), tvl: p.tvl_usd, mcap: p.mcap_usd! })),
    categoryEffects,
    cohorts: cohortOrder.filter((c) => oddsModel.byCohort.has(c)).map((c) => ({
      cohort: c, protocols: oddsModel.byCohort.get(c)!.n, tokenRate: Math.round(oddsModel.byCohort.get(c)!.rate * 1000) / 1000,
    })),
  };
  return { board, radar };
}

/** Gate-shape self-check: returns the first problem, or null when the board is valid. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, gate wants 100-4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const byRank = board.slice().sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    const row = byRank[i]!;
    if (row.rank !== i + 1) return `ranks are not exactly 1..N (rank ${row.rank} at position ${i + 1})`;
    if (!slugs.has(row.slug)) return `slug ${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) return `${row.slug}: implied value not a positive whole number`;
    if (i > 0 && row.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `implied value rises at rank ${row.rank}`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug}: farm_steps count ${row.farm_steps.length}`;
    for (const s of row.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${row.slug}: farm step length ${s.trim().length}`;
  }
  for (const slug of snapshot.watchlist) if (!seen.has(slug)) return `watchlist slug ${slug} missing from board`;
  return null;
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist) || typeof raw.as_of !== 'string') {
    throw new Error('snapshot does not have the expected shape (as_of, protocols, watchlist)');
  }
  return raw;
}
export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
