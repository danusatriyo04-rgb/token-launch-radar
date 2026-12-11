# Token Radar — make.fun `token-radar-01` entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/danusatriyo04-rgb/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/danusatriyo04-rgb/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Built for the [make.fun token launch radar bounty](https://make.fun/bounty/token-radar-01).

A launch radar for protocols that record no token yet: **every rankable pre-token protocol in the
sealed DefiLlama snapshot is ranked** (198 of 758; the 40-protocol watchlist is covered 40/40 and
treated as a floor, never a ceiling), each with a probability-weighted implied value and a concrete,
costed farm plan.

![Board](screenshots/1-board.png)

## The model

Implied value is this entry's own estimate, built only from the snapshot's figures — no hardcoded
names, no external data:

```
implied value = conditional value × launch odds

conditional   = 10^(6.70 + 0.51·(log10 TVL − 7)) × category effect × momentum
launch odds   = age-cohort × category token prevalence, shrunk, logit-combined
momentum      = 1 + clip(7-day TVL change, −30%, +60%) / 200
```

1. **Universe funnel.** 758 protocols → 416 record a token (128 also carry a market cap: the fit
   set) → 342 record no token → 144 set aside as wrapped/staked/bridged/CEX products or versioned
   re-listings (the watchlist's own exclusion rule, minus its $50M floor) → **198 ranked**.
2. **Conditional value** — "if a token launched at today's record, what market cap would peers
   suggest?" Ridge regression of `log10(mcap)` on `log10(TVL)` plus category effects over the 128
   protocols recording both a token and a market cap. Category effects are shrunk (λ = 16, chosen
   on the cross-validation plateau) so a category with one comparable moves value by at most ~×1.5.
   Slope 0.51: doubling TVL multiplies expected mcap by ×1.43, not ×2 — size helps, with
   diminishing returns. This is why giant Risk Curators ($2.8B TVL) do not top the board: their
   category rarely launches its own token (13% token rate), so the odds half discounts them.
3. **Launch odds** — "how often do peers like this have a token at all?" Token prevalence by age
   cohort (<90d: 35% · 90d–1y: 36% · 1–2y: 39% · 2y+: 67% · age unknown: 77%) and by category,
   each shrunk toward the 55% global rate (k = 12 pseudo-counts) and combined in logit space.
   It is a cohort-prevalence proxy, never a launch date or a promise.
4. **Farm plans** are category-aware (LP + swaps for DEXs, supply/borrow for lending, vault
   deposits for curators/allocators, real trades for derivatives and prediction markets, minting
   for CDPs, delta-neutral legs for basis trading…), sized by TVL tier ($250–$2,500), costed with
   per-chain gas ranges, and given a holding period, weekly cadence, and an explicit exit rule.

## Honest error bars

Repeated deterministic 5-fold cross-validation (20 folds), out of sample, on the snapshot itself:

| Metric | Model | Baseline |
|---|---|---|
| Value R² (log₁₀ mcap) | 0.16 | 0 (mean) |
| Value MAE (log₁₀) | 0.69 | — |
| Median \|error\| factor | ×3.7 | — |
| 80% interval factor | ×/÷ 11.3 | — |
| Launch-odds Brier | 0.202 | 0.248 (base rate) |
| Launch-odds log-loss | 0.590 | 0.690 (base rate) |

Token market cap is only weakly tied to TVL, and the dashboard says so next to the board: every
protocol detail shows its 80% interval. The odds half beats the base rate clearly. Use the board
to decide where to look and farm first — not as a price target. "Records no token" is DefiLlama's
record, not proof that none exists.

Top of the board on this snapshot: Polymarket International ($27.3M implied = $43.0M conditional ×
64% odds), Defi Saver Asset Management ($18.8M), Bittensor dTAO ($17.0M). Median implied value
$3.2M.

## The dashboard

Static, offline, no framework, no network (`dashboard/index.html` + `app.css` + `app.js`, ~41 KB
total so the dossier shows the source whole):

- **Board** — sortable columns, search, category + chain filters, watchlist toggle, odds bars,
  confidence grades, funnel and validation stats in the header.
- **Detail drawer** per protocol — value waterfall (base fit → category → momentum → odds),
  cohort explanation, step-by-step farm plan with cost and time per step, risks, same-category peers.
- **Model view** — log-log fit scatter (128 fit points + top-12 board protocols), category
  shrinkage table, age cohorts, the validation table, and a **weight sandbox**: sliders for odds /
  category / momentum exponents re-rank the board live (odds weight 0 shows the naive
  conditional-value ranking and how different it looks).
- Hash routes make every view linkable: `#/board`, `#/model`, `#/p/<slug>`,
  `#/board?watch=1`, `#/board?cat=Dexs&chain=Solana`.

## Run it

Node 22+, standard library only, nothing to install:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
# writes out/board.json, out/data.js, out/dashboard/, out/screenshots/, out/dossier.json
```

In the grader's container it reads `/input/snapshot.json` and writes `/output` with no flags.
`main.ts` self-checks the board against the gate shape (100–4,000 rows, ranks 1..N, implied value
non-increasing, watchlist fully covered, 3–12 farm steps of 20–600 chars) and refuses to write a
board that would fail. `dossier.json` is written last via `buildDossier` from
`vendor/makefun-board.ts` (the make.fun library, copied verbatim as instructed).

## Layout

```
main.ts                  entrypoint: snapshot in, board + dashboard + dossier out
lib/model.ts             funnel, ridge fit, launch odds, cross-validation, farm plans
dashboard/               index.html, app.css, app.js (static, offline)
screenshots/             1-board.png, 2-detail.png, 3-filtered.png (1440×900, real renders)
vendor/makefun-board.ts  make.fun dossier library (verbatim)
LICENSE                  MIT
```

## Caveats

Implied values are model estimates, not financial advice and not a promise that any token or
airdrop will exist. TVL can be rented or one whale deep; 7-day change is noisy; category is a
single label; market cap is not FDV. Farming puts real capital at smart-contract, market and
phishing risk for an uncertain reward — verify contracts before signing anything.
