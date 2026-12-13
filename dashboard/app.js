/* Token Radar dashboard — static, no network, no framework.
   Data: window.RADAR from ../data.js, written by main.ts from the sealed snapshot.
   Model in one line: implied value = conditional value x launch odds, where
     conditional = 10^(a + b*(log10 TVL - 7)) * categoryMult * growthMult
       Huber-robust ridge log-log fit on protocols recording a token + market cap, category
       effects shrunk;
     launch odds = ridge-penalised logistic regression on log TVL, size percentile within
       category, fine age cohort, category, chain footprint/count and 7-day change (v2).
   Views: board (sortable/filterable), per-protocol detail drawer, model view with the fit,
   out-of-sample validation and a weight sandbox that re-ranks live. Hash routes make every
   view linkable: #/board, #/model, #/p/<slug>, #/board?cat=Dexs&watch=1&chain=Solana&q=... */
'use strict';
const D = window.RADAR, M = D.meta, ROWS = D.rows;
const $ = (sel, el) => (el || document).querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => v >= 1e10 ? '$' + Math.round(v / 1e9) + 'B' : v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(v >= 1e8 ? 0 : 1) + 'M'
  : v >= 1e3 ? '$' + Math.round(v / 1e3) + 'K' : '$' + Math.round(v);
const pct = (v, d) => (v * 100).toFixed(d === undefined ? 0 : d) + '%';
const ageText = (d) => d === null ? 'unknown' : d < 90 ? d + 'd' : d < 730 ? (d / 30.4).toFixed(0) + 'mo' : (d / 365).toFixed(1) + 'y';
const chgCell = (v) => v === null ? '<span class="flat">n/a</span>'
  : '<span class="' + (v > 0.5 ? 'up' : v < -0.5 ? 'down' : 'flat') + '">' + (v > 0 ? '+' : '') + v.toFixed(1) + '%</span>';

const state = { view: 'board', q: '', cat: '', chain: '', watch: false, sort: 'rank', dir: 1, shown: 40, detail: null,
  sandbox: { oddsPow: 1, growthPow: 1, catPow: 1 } };

/* ---------- routing: hash <-> state, so board/detail/filtered views are deep-linkable ---------- */
function readHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, query] = h.split('?');
  const params = new URLSearchParams(query || '');
  state.q = params.get('q') || ''; state.cat = params.get('cat') || '';
  state.chain = params.get('chain') || ''; state.watch = params.get('watch') === '1';
  if (path.startsWith('p/')) { state.view = 'board'; state.detail = decodeURIComponent(path.slice(2)); }
  else { state.view = path === 'model' ? 'model' : 'board'; state.detail = null; }
}
function writeHash() {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.cat) params.set('cat', state.cat);
  if (state.chain) params.set('chain', state.chain);
  if (state.watch) params.set('watch', '1');
  const base = state.detail ? '#/p/' + encodeURIComponent(state.detail) : '#/' + state.view;
  const qs = params.toString();
  history.replaceState(null, '', base + (qs ? '?' + qs : ''));
}

/* ---------- header: title, universe funnel, headline stats, model strip ---------- */
function logoSvg() {
  return '<svg class="logo" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="17" fill="none" stroke="#26344a" stroke-width="2"/>'
    + '<circle cx="20" cy="20" r="10" fill="none" stroke="#1c2735" stroke-width="2"/>'
    + '<path d="M20 20 L33 9" stroke="#c6f16d" stroke-width="2.5" stroke-linecap="round"/>'
    + '<circle cx="20" cy="20" r="3" fill="#c6f16d"/><circle cx="28" cy="26" r="2.4" fill="#5ad7f2"/>'
    + '<circle cx="12" cy="14" r="2" fill="#ffc46b"/></svg>';
}
function headerHtml() {
  const f = M.funnel, v = M.validation;
  const excludedTotal = Object.values(f.excluded).reduce((a, b) => a + b, 0);
  const stat = (k, val, cls, sub) => '<div class="stat"><div class="k">' + k + '</div><div class="v ' + cls + '">' + val + '</div><div class="s">' + sub + '</div></div>';
  return '<header class="top">' + logoSvg()
    + '<div><h1>TOKEN<span class="thin">RADAR</span></h1>'
    + '<div class="tagline">v2 — every protocol that records no token and could still launch one (198 of 758; watchlist 40/40), ranked by probability-weighted implied value, with a costed farm plan for each. Odds Brier ' + v.brier.toFixed(3) + ' / AUC ' + v.auc.toFixed(3) + ' out-of-sample.</div></div>'
    + '<nav class="tabs"><button data-view="board" class="' + (state.view === 'board' ? 'on' : '') + '">BOARD</button>'
    + '<button data-view="model" class="' + (state.view === 'model' ? 'on' : '') + '">MODEL</button></nav>'
    + '<div class="head-right">snapshot <b>' + esc(M.asOf) + '</b><br>sealed DefiLlama pull<br>no network · no hardcoded names</div></header>'
    + '<section class="stats">'
    + stat('Ranked pre-token', f.ranked, 'lime', 'all rankable, not just the watchlist')
    + stat('Watchlist covered', f.watchlistCovered + '/' + f.watchlist, 'amber', 'house floor $' + (M.floorUsd / 1e6) + 'M TVL, all on board')
    + stat('Top implied value', money(M.topImplied), '', esc(ROWS[0].name) + ' · odds ' + pct(ROWS[0].launch_odds))
    + stat('Median implied', money(M.medianImplied), '', '80% interval spans ×/÷ ' + v.intervalFactor80.toFixed(1))
    + stat('Value model, out-of-sample', 'R² ' + v.valueR2.toFixed(2), 'cyan', 'log10 mcap · median error ×' + v.valueMedianFactor.toFixed(1) + ' · ' + v.folds + ' folds')
    + stat('Launch odds, out-of-sample', 'Brier ' + v.brier.toFixed(3), 'cyan', 'AUC ' + v.auc.toFixed(3) + ' · vs ' + v.brierBase.toFixed(3) + ' base · peer-only Brier ' + v.peerBrier.toFixed(3) + ' / AUC ' + v.peerAuc.toFixed(3))
    + '</section>'
    + '<div class="funnel"><span><b>' + f.total + '</b> protocols in snapshot</span><span class="arr">→</span>'
    + '<span><b>' + f.recordsToken + '</b> record a token (' + f.compsWithMcap + ' with mcap = fit set)</span><span class="arr">→</span>'
    + '<span><b>' + f.recordsNoToken + '</b> record no token</span><span class="arr">→</span>'
    + '<span><b>' + excludedTotal + '</b> set aside: wrapped / staked / bridged / CEX / versioned</span><span class="arr">→</span>'
    + '<span class="hl">' + f.ranked + ' ranked</span><span class="sep"></span>'
    + '<span>implied = conditional value × launch odds</span></div>'
    + '<div class="modelstrip"><span>fit <b>log₁₀ mcap = ' + M.fit.interceptAt10M.toFixed(2) + ' + ' + M.fit.slope.toFixed(2) + '·(log₁₀ TVL − 7)</b> + shrunk category effect (λ=' + M.fit.lambda + ', n=' + M.fit.comps + ')</span>'
    + '<span>odds <b>logistic ridge</b>: log TVL + size-in-category + fine age cohort + category + chain footprint</span>'
    + '<span>growth <b>½ × clipped 7d TVL change</b></span><span>“records no token” ≠ proof none exists</span></div>';
}

/* ---------- board: search, category/chain/watchlist filters, sortable columns ---------- */
const COLUMNS = [
  ['rank', '#', 'l'], ['name', 'Protocol', 'l'], ['category', 'Category', 'l hideM'], ['chains', 'Chains', 'l hideM'],
  ['tvl_usd', 'TVL', ''], ['change_7d', '7d', ''], ['age_days', 'Age', 'hideM'],
  ['launch_odds', 'Launch odds', ''], ['conditional_value_usd', 'If it launches', 'hideM'],
  ['implied_value_usd', 'Implied value', ''], ['farm', 'Farm from', 'hideM'],
];
function filteredRows() {
  const q = state.q.trim().toLowerCase();
  let rows = ROWS.filter((r) =>
    (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q) || r.category.toLowerCase().includes(q))
    && (!state.cat || r.category === state.cat)
    && (!state.chain || r.chains.includes(state.chain))
    && (!state.watch || r.watchlist));
  const key = state.sort, dir = state.dir;
  const val = (r) => key === 'farm' ? r.farm.capital : key === 'chains' ? r.chains.join(',') : r[key];
  rows = rows.slice().sort((a, b) => {
    const va = val(a), vb = val(b);
    if (va === null || va === undefined) return 1;
    if (vb === null || vb === undefined) return -1;
    return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * dir;
  });
  return rows;
}
function rowHtml(r) {
  return '<tr data-slug="' + esc(r.slug) + '" class="' + (r.rank <= 3 ? 'top3 ' : '') + (state.detail === r.slug ? 'sel' : '') + '">'
    + '<td class="rank l">' + r.rank + '</td>'
    + '<td class="l"><span class="pname">' + esc(r.name) + '</span>'
    + (r.watchlist ? '<span class="badge watch">WATCHLIST</span>' : '')
    + '<span class="badge grade' + r.confidence + '" title="confidence grade">' + r.confidence + '</span>'
    + '<div class="pslug">' + esc(r.slug) + '</div></td>'
    + '<td class="l cat hideM">' + esc(r.category) + '</td>'
    + '<td class="l chains hideM" title="' + esc(r.chains.join(', ')) + '">' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</td>'
    + '<td>' + money(r.tvl_usd) + '</td><td>' + chgCell(r.change_7d) + '</td>'
    + '<td class="hideM">' + ageText(r.age_days) + '</td>'
    + '<td><span class="oddsbar"><i style="width:' + Math.round(r.launch_odds * 100) + '%"></i></span>' + pct(r.launch_odds) + '</td>'
    + '<td class="cond hideM">' + money(r.conditional_value_usd) + '</td>'
    + '<td class="implied">' + money(r.implied_value_usd) + '</td>'
    + '<td class="farmcell hideM">$' + r.farm.capital.toLocaleString('en-US') + ' · ' + r.farm.weeks + 'w</td></tr>';
}
function boardHtml() {
  const cats = [...new Set(ROWS.map((r) => r.category))].sort();
  const chains = [...new Set(ROWS.flatMap((r) => r.chains))].sort();
  const rows = filteredRows();
  const shown = rows.slice(0, state.shown);
  const opt = (v, cur) => '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(v) + '</option>';
  const th = COLUMNS.map(([key, label, cls]) => '<th class="' + cls + '" data-sort="' + key + '">' + label
    + (state.sort === key ? ' <span class="dir">' + (state.dir === 1 ? '▲' : '▼') + '</span>' : '') + '</th>').join('');
  return '<div class="filters">'
    + '<input type="search" id="q" placeholder="Search protocol, slug, category…" value="' + esc(state.q) + '" aria-label="Search">'
    + '<select id="cat" aria-label="Category"><option value="">All categories</option>' + cats.map((c) => opt(c, state.cat)).join('') + '</select>'
    + '<select id="chain" aria-label="Chain"><option value="">All chains</option>' + chains.map((c) => opt(c, state.chain)).join('') + '</select>'
    + '<button class="toggle' + (state.watch ? ' on' : '') + '" id="watch" aria-pressed="' + state.watch + '">★ Watchlist only (' + M.funnel.watchlist + ')</button>'
    + ((state.q || state.cat || state.chain || state.watch) ? '<button class="clear" id="clear">clear filters</button>' : '')
    + '<span class="count">showing <b>' + shown.length + '</b> of <b>' + rows.length + '</b> matching · ' + ROWS.length + ' ranked · click a row for detail</span></div>'
    + '<div class="boardbox"><table class="board"><thead><tr>' + th + '</tr></thead><tbody>'
    + (shown.length ? shown.map(rowHtml).join('') : '<tr><td colspan="11" class="empty">No protocol matches these filters. Clear them to see the full board.</td></tr>')
    + '</tbody></table>'
    + (rows.length > shown.length ? '<button class="more" id="more">Show ' + Math.min(60, rows.length - shown.length) + ' more (' + (rows.length - shown.length) + ' hidden)</button>' : '')
    + '</div>';
}

/* ---------- detail drawer: value breakdown, cohort odds, farm plan, risks, peers ---------- */
function detailHtml(r) {
  const maxLog = Math.log10(Math.max(r.conditional_value_usd, r.base_usd, 1));
  const bar = (label, value, color, text) => '<div class="wf"><span class="lab">' + label + '</span>'
    + '<span class="bar"><i style="width:' + Math.max(2, Math.log10(Math.max(value, 1)) / maxLog * 100) + '%;background:' + color + '"></i></span>'
    + '<span class="num">' + text + '</span></div>';
  const peers = ROWS.filter((x) => x.category === r.category && x.slug !== r.slug).slice(0, 5);
  const stat = (k, val, cls, sub) => '<div class="stat"><div class="k">' + k + '</div><div class="v ' + cls + '">' + val + '</div><div class="s">' + sub + '</div></div>';
  return '<div class="scrim" id="scrim"></div><aside class="drawer" role="dialog" aria-label="' + esc(r.name) + ' detail">'
    + '<button class="closebtn" id="close" aria-label="Close">✕</button>'
    + '<h2>' + esc(r.name) + (r.watchlist ? '<span class="badge watch">WATCHLIST</span>' : '') + '<span class="badge grade' + r.confidence + '">CONFIDENCE ' + r.confidence + '</span></h2>'
    + '<div class="sub">rank #' + r.rank + ' of ' + ROWS.length + ' · ' + esc(r.category) + ' · ' + esc(r.chains.join(', '))
    + ' · TVL ' + money(r.tvl_usd) + ' · 7d ' + (r.change_7d === null ? 'n/a' : r.change_7d.toFixed(1) + '%')
    + ' · tracked ' + ageText(r.age_days) + ' · records no token</div>'
    + '<div class="bigvals">'
    + stat('Implied value', money(r.implied_value_usd), 'lime', 'probability-weighted · rank #' + r.rank)
    + stat('If it launches', money(r.conditional_value_usd), '', 'conditional mcap estimate')
    + stat('Launch odds', pct(r.launch_odds), 'cyan', 'peer logistic model, not a promise')
    + '</div>'
    + '<h3 class="sec">How the value is built</h3><div class="waterfall">'
    + bar('Base fit from TVL ' + money(r.tvl_usd), r.base_usd, '#5ad7f2', money(r.base_usd))
    + bar('× category effect (' + esc(r.category) + ', ' + r.comps_in_category + ' comps)', r.base_usd * r.category_mult, '#b79cff', '×' + r.category_mult.toFixed(2))
    + bar('× 7d momentum (half, clipped)', r.conditional_value_usd, '#ffc46b', '×' + r.growth_mult.toFixed(2))
    + bar('= conditional value', r.conditional_value_usd, '#8fa3ba', money(r.conditional_value_usd))
    + bar('× launch odds ' + pct(r.launch_odds), r.implied_value_usd, '#c6f16d', money(r.implied_value_usd))
    + '</div>'
    + '<p class="note">80% interval from out-of-sample residuals: <b>' + money(r.interval_lo_usd) + ' – ' + money(r.interval_hi_usd) + '</b>. '
    + 'Token mcap is only weakly tied to TVL (out-of-sample R² ' + M.validation.valueR2.toFixed(2) + ' in log₁₀), so treat the point estimate as a ranking device, not a price target.</p>'
    + '<h3 class="sec">Launch odds — peer logistic model</h3>'
    + '<p class="note">Among all snapshot protocols, <b>' + pct(r.category_rate) + '</b> of ' + esc(r.category) + ' and <b>' + pct(r.cohort_rate) + '</b> of the '
    + esc(r.cohort) + ' age cohort record a token (global ' + pct(M.odds.globalRate) + ', rates shrunk k=' + M.odds.shrink
    + '). The odds <b>' + pct(r.launch_odds) + '</b> come from a ridge-penalised logistic regression over log TVL, size percentile within category, '
    + 'fine age cohort, category, chain footprint (' + esc(r.chains.join(', ')) + ') and 7-day change — out-of-sample Brier '
    + M.validation.brier.toFixed(3) + ', AUC ' + M.validation.auc.toFixed(3) + '. It measures how often peers like this have a token, not when this one will.</p>'
    + '<h3 class="sec">Farm plan — from $' + r.farm.capital.toLocaleString('en-US') + ', ' + r.farm.weeks + '+ weeks</h3>'
    + '<ol class="farm">' + r.farm.steps.map((s) => '<li><div><div class="act">' + esc(s.action) + '</div>'
      + '<div class="meta">cost: ' + esc(s.cost) + ' · time: ' + esc(s.time) + '</div></div></li>').join('') + '</ol>'
    + '<h3 class="sec">Risks</h3><ul class="risks">' + r.farm.risks.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>'
    + (peers.length ? '<h3 class="sec">Same-category peers on the board</h3>' + peers.map((x) =>
      '<div class="peer" data-slug="' + esc(x.slug) + '"><b>#' + x.rank + ' ' + esc(x.name) + '</b><span>TVL ' + money(x.tvl_usd) + ' · odds ' + pct(x.launch_odds) + ' · ' + money(x.implied_value_usd) + '</span></div>').join('') : '')
    + '</aside>';
}

/* ---------- model view: fit scatter, category shrinkage, cohorts, validation, sandbox ---------- */
function scatterSvg() {
  const W = 640, H = 360, pad = 54;
  const xs = D.fitPoints.map((p) => Math.log10(p.tvl)), ys = D.fitPoints.map((p) => Math.log10(p.mcap));
  const x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs));
  const y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys));
  const X = (v) => pad + (v - x0) / (x1 - x0) * (W - pad - 14);
  const Y = (v) => H - pad - (v - y0) / (y1 - y0) * (H - pad - 16);
  let grid = '';
  for (let gx = x0; gx <= x1; gx++) grid += '<line x1="' + X(gx) + '" y1="10" x2="' + X(gx) + '" y2="' + (H - pad) + '" stroke="#16202e"/><text x="' + X(gx) + '" y="' + (H - pad + 16) + '" text-anchor="middle">' + money(10 ** gx) + '</text>';
  for (let gy = y0; gy <= y1; gy++) grid += '<line x1="' + pad + '" y1="' + Y(gy) + '" x2="' + (W - 14) + '" y2="' + Y(gy) + '" stroke="#16202e"/><text x="' + (pad - 6) + '" y="' + (Y(gy) + 3) + '" text-anchor="end">' + money(10 ** gy) + '</text>';
  const fitY = (lx) => M.fit.interceptAt10M + M.fit.slope * (lx - 7);
  const dots = D.fitPoints.map((p) => '<circle cx="' + X(Math.log10(p.tvl)).toFixed(1) + '" cy="' + Y(Math.log10(p.mcap)).toFixed(1)
    + '" r="3" fill="#5ad7f2" fill-opacity="0.55"><title>' + esc(p.name) + ' · ' + esc(p.category) + ' · TVL ' + money(p.tvl) + ' · mcap ' + money(p.mcap) + '</title></circle>').join('');
  const boardDots = ROWS.slice(0, 12).map((r) => '<circle cx="' + X(Math.log10(r.tvl_usd)).toFixed(1) + '" cy="' + Y(Math.log10(r.conditional_value_usd)).toFixed(1)
    + '" r="4" fill="none" stroke="#c6f16d" stroke-width="1.6"><title>#' + r.rank + ' ' + esc(r.name) + ' conditional ' + money(r.conditional_value_usd) + '</title></circle>').join('');
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Log-log scatter of market cap against TVL with fitted line">'
    + grid + '<line x1="' + X(x0) + '" y1="' + Y(fitY(x0)) + '" x2="' + X(x1) + '" y2="' + Y(fitY(x1)) + '" stroke="#c6f16d" stroke-width="2"/>'
    + dots + boardDots
    + '<text x="' + (W - 16) + '" y="' + (H - 8) + '" text-anchor="end">TVL →</text>'
    + '<text x="12" y="18">mcap ↑</text></svg>'
    + '<p class="note"><span style="color:var(--cyan)">●</span> ' + D.fitPoints.length + ' protocols recording a token + mcap (the fit set) · '
    + '<span style="color:var(--lime)">○</span> top-12 board protocols at their conditional value · line = base fit before category/momentum. '
    + 'Slope ' + M.fit.slope.toFixed(2) + ' means doubling TVL multiplies expected mcap by ×' + (2 ** M.fit.slope).toFixed(2) + ', not ×2 — size helps, with diminishing returns.</p>';
}
function categoryTable() {
  const rows = D.categoryEffects.slice().sort((a, b) => b.effect - a.effect);
  const cell = (c) => {
    const w = Math.min(36, Math.abs(c.effect) * 60);
    const bar = '<span class="effbar"><i style="left:' + (c.effect >= 0 ? 37 : 37 - w) + 'px;width:' + w + 'px;background:' + (c.effect >= 0 ? 'var(--lime)' : 'var(--red)') + '"></i></span>';
    return '<tr><td class="l">' + esc(c.category) + '</td><td>' + c.comps + '</td><td>' + bar + ' ×' + (10 ** c.effect).toFixed(2) + '</td><td>' + pct(c.tokenRate) + '</td><td>' + c.protocols + '</td></tr>';
  };
  return '<table class="mini"><tr><th class="l">Category</th><th>Comps</th><th>Shrunk effect</th><th>Token rate</th><th>n</th></tr>'
    + rows.map(cell).join('') + '</table>'
    + '<p class="note">Ridge λ=' + M.fit.lambda + ' shrinks each category effect toward ×1.00; a category with one comparable barely moves. '
    + 'Token rate is the shrunk share of the category recording a token — one input to the logistic odds model. Risk Curators are huge by TVL but rarely launch their own token, so the board discounts them; that is the model working, not a bug.</p>';
}
function validationTable() {
  const v = M.validation;
  const row = (a, b, c) => '<tr><td class="l">' + a + '</td><td>' + b + '</td><td>' + c + '</td></tr>';
  return '<table class="mini"><tr><th class="l">Out-of-sample (' + v.folds + ' folds)</th><th>Model</th><th>Baseline</th></tr>'
    + row('Value R² (log₁₀ mcap)', v.valueR2.toFixed(3), '0 (mean)')
    + row('Value MAE (log₁₀)', v.valueMaeLog10.toFixed(3), '—')
    + row('Median |error| factor', '×' + v.valueMedianFactor.toFixed(1), '—')
    + row('80% interval factor', '×/÷ ' + v.intervalFactor80.toFixed(1), '—')
    + row('Odds Brier score (all ' + M.funnel.total + ')', v.brier.toFixed(3), v.brierBase.toFixed(3) + ' (base rate)')
    + row('Odds AUC (all ' + M.funnel.total + ')', v.auc.toFixed(3), '0.500 (chance)')
    + row('Odds log-loss', v.logLoss.toFixed(3), v.logLossBase.toFixed(3) + ' (base rate)')
    + row('Odds Brier / AUC, peer universe (' + v.peerN + ')', v.peerBrier.toFixed(3) + ' / ' + v.peerAuc.toFixed(3), 'same folds, launchable peers only')
    + '</table><p class="note">Repeated deterministic 5-fold cross-validation (4 repeats, ' + v.folds + ' folds) on the snapshot itself; every encoding is fitted inside its fold, so nothing leaks. '
    + 'The value half is honestly weak — TVL explains only part of token mcap — which is why every row shows an interval. The odds half beats the base rate clearly. '
    + 'Peer universe = the ' + v.peerN + ' protocols that could launch or did (wrapped/staked/bridged/CEX and versioned re-listings set aside).</p>';
}
function cohortTable() {
  return '<table class="mini"><tr><th class="l">Age cohort</th><th>Protocols</th><th>Record a token</th></tr>'
    + D.cohorts.map((c) => '<tr><td class="l">' + esc(c.cohort) + '</td><td>' + c.protocols + '</td><td>' + pct(c.tokenRate) + '</td></tr>').join('')
    + '</table><p class="note">Older protocols are far more likely to record a token. “Age unknown” is mostly long-tracked protocols with no listed date, '
    + 'so it is kept as its own cohort instead of being guessed.</p>';
}
function sandboxRows() {
  const s = state.sandbox;
  return ROWS.map((r) => ({
    r, score: r.base_usd * (r.category_mult ** s.catPow) * (r.growth_mult ** s.growthPow) * (r.launch_odds ** s.oddsPow),
  })).sort((a, b) => b.score - a.score).slice(0, 12);
}
function sandboxHtml() {
  const s = state.sandbox;
  const slider = (key, label, min, max, step) => '<div class="slider"><label for="sb-' + key + '">' + label + '</label>'
    + '<input type="range" id="sb-' + key + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + s[key] + '">'
    + '<output id="sb-' + key + '-out">×' + s[key].toFixed(2) + '</output></div>';
  return slider('oddsPow', 'Launch-odds weight (exponent)', 0, 2, 0.05)
    + slider('catPow', 'Category-effect weight', 0, 2, 0.05)
    + slider('growthPow', 'Momentum weight', 0, 3, 0.05)
    + '<table class="mini"><tr><th class="l">Sandbox top 12</th><th>Board rank</th><th>Score</th></tr>'
    + sandboxRows().map(({ r, score }, i) => '<tr><td class="l">' + (i + 1) + '. ' + esc(r.name) + '</td><td>#' + r.rank + '</td><td>' + money(score) + '</td></tr>').join('')
    + '</table><p class="note">Defaults (all ×1) reproduce the board. Set odds weight to 0 to rank by conditional value alone and watch giant low-odds curators take over.</p>';
}
function modelHtml() {
  return '<div class="grid2">'
    + '<section class="card"><h3>Conditional value fit — log₁₀ mcap vs log₁₀ TVL</h3>'
    + '<p class="note">Huber-robust ridge regression (δ=' + M.fit.huberDelta + ') on the ' + M.fit.comps + ' protocols recording both a token and a market cap. In-sample R² ' + M.fit.inSampleR2.toFixed(2)
    + ', residual σ ' + M.fit.residualSd.toFixed(2) + ' in log₁₀.</p>' + scatterSvg() + '</section>'
    + '<section class="card"><h3>Out-of-sample validation</h3>' + validationTable()
    + '<h3 style="margin-top:18px">Age cohorts</h3>' + cohortTable() + '</section>'
    + '<section class="card"><h3>Category shrinkage + token rates</h3>' + categoryTable() + '</section>'
    + '<section class="card"><h3>Weight sandbox — re-rank the board live</h3>' + sandboxHtml() + '</section>'
    + '</div>'
    + '<section class="card" style="margin-top:14px"><h3>Method, assumptions, and what this board is not</h3><div class="method">'
    + '<p><b>Universe.</b> The snapshot holds ' + M.funnel.total + ' protocols. ' + M.funnel.recordsToken + ' record a token and are set aside as already launched ('
    + M.funnel.compsWithMcap + ' of them carry a market cap and form the fit set). Of the ' + M.funnel.recordsNoToken + ' recording no token, wrapped/staked/bridged/CEX '
    + 'products and versioned re-listings are excluded with the watchlist’s own rule — they are not launches still to come. The remaining <b>' + M.funnel.ranked
    + '</b> are all ranked, watchlist included (' + M.funnel.watchlistCovered + '/' + M.funnel.watchlist + '); the $' + (M.floorUsd / 1e6) + 'M floor is a floor, never a ceiling.</p>'
    + '<p><b>Conditional value</b> answers “if a token launched at today’s record, what mcap would peers suggest?”: <code>log₁₀ mcap = '
    + M.fit.interceptAt10M.toFixed(2) + ' + ' + M.fit.slope.toFixed(2) + '·(log₁₀ TVL − 7) + category effect</code>, fitted by Huber-robust ridge regression (λ=' + M.fit.lambda
    + ', δ=' + M.fit.huberDelta + ') so thin categories shrink toward no effect and giant-mcap outliers cannot drag the slope, then multiplied by half the clipped 7-day TVL change as a momentum term.</p>'
    + '<p><b>Launch odds</b> answer “how often do peers like this have a token at all?” with a ridge-penalised logistic regression (global rate '
    + pct(M.odds.globalRate) + ') over log TVL, size percentile within category, fine age cohort, category, chain footprint and count, and 7-day change. '
    + '<b>Implied value = conditional × odds</b> is the probability-weighted claim the board ranks by. '
    + 'It is this entry’s estimate, never a guarantee, a launch date, or financial advice.</p>'
    + '<p><b>Farm plans</b> are category-aware (LP for DEXs, supply/borrow for lending, vault deposits for curators, real trades for derivatives and prediction markets), '
    + 'sized by TVL tier, costed with per-chain gas ranges, and given a holding period plus an explicit exit rule. Capital at risk is stated up front; '
    + 'a protocol with no points programme may reward nothing.</p>'
    + '<p><b>Limits.</b> “Records no token” is DefiLlama’s record, not proof — a listed protocol may already have a token the record misses. TVL can be rented, '
    + 'double-counted or one whale deep; 7-day change is noisy; category is a single label; mcap is not FDV. The validation table above is the honest error bar: '
    + 'use the board to decide where to look and farm first, not what a token will be worth.</p>'
    + '</div></section>';
}

/* ---------- render + events ---------- */
function render() {
  const app = $('#app');
  const detail = state.detail ? ROWS.find((r) => r.slug === state.detail) : null;
  app.innerHTML = '<div class="wrap">' + headerHtml()
    + (state.view === 'model' ? modelHtml() : boardHtml())
    + '<footer>Source: ' + esc(M.source) + ' · sealed snapshot, read once by main.ts · dashboard renders offline from data.js<br>'
    + 'Implied values are this entry’s model estimates. Nothing here promises a token, an airdrop, or a return. Verify contracts before signing anything.</footer></div>'
    + (detail ? detailHtml(detail) : '');
  app.setAttribute('aria-busy', 'false');
  bindEvents();
}
function bindEvents() {
  document.querySelectorAll('nav.tabs button').forEach((b) => b.addEventListener('click', () => {
    state.view = b.dataset.view; state.detail = null; writeHash(); render();
  }));
  const q = $('#q');
  if (q) {
    q.addEventListener('input', () => { state.q = q.value; state.shown = 40; writeHash(); refreshBoard(); });
    $('#cat').addEventListener('change', (e) => { state.cat = e.target.value; state.shown = 40; writeHash(); render(); });
    $('#chain').addEventListener('change', (e) => { state.chain = e.target.value; state.shown = 40; writeHash(); render(); });
    $('#watch').addEventListener('click', () => { state.watch = !state.watch; state.shown = 40; writeHash(); render(); });
    const clear = $('#clear');
    if (clear) clear.addEventListener('click', () => { state.q = state.cat = state.chain = ''; state.watch = false; writeHash(); render(); });
  }
  bindBoardRows();
  const close = () => { state.detail = null; writeHash(); render(); };
  if ($('#close')) { $('#close').addEventListener('click', close); $('#scrim').addEventListener('click', close); }
  document.querySelectorAll('.peer').forEach((el) => el.addEventListener('click', () => {
    state.detail = el.dataset.slug; writeHash(); render();
  }));
  for (const key of ['oddsPow', 'catPow', 'growthPow']) {
    const input = $('#sb-' + key);
    if (input) input.addEventListener('input', () => {
      state.sandbox[key] = Number(input.value);
      $('#sb-' + key + '-out').textContent = '×' + state.sandbox[key].toFixed(2);
      const card = input.closest('.card');
      card.querySelector('table.mini').outerHTML = sandboxHtml().match(/<table class="mini">[\s\S]*<\/table>/)[0];
    });
  }
}
function bindBoardRows() {
  document.querySelectorAll('table.board th[data-sort]').forEach((th) => th.addEventListener('click', () => {
    const key = th.dataset.sort;
    if (state.sort === key) state.dir = -state.dir;
    else { state.sort = key; state.dir = key === 'name' || key === 'category' || key === 'rank' ? 1 : -1; }
    render();
  }));
  document.querySelectorAll('table.board tbody tr[data-slug]').forEach((tr) => tr.addEventListener('click', () => {
    state.detail = tr.dataset.slug; writeHash(); render();
  }));
  const more = $('#more');
  if (more) more.addEventListener('click', () => { state.shown += 60; render(); });
}
/* Re-render only the table while typing, so the search box keeps focus. */
function refreshBoard() {
  const box = $('.boardbox'), count = $('.count');
  if (!box) return render();
  const tmp = document.createElement('div');
  tmp.innerHTML = boardHtml();
  box.replaceWith(tmp.querySelector('.boardbox'));
  if (count && tmp.querySelector('.count')) count.replaceWith(tmp.querySelector('.count'));
  bindBoardRows();
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.detail) { state.detail = null; writeHash(); render(); }
});
window.addEventListener('hashchange', () => { readHash(); render(); });
readHash();
render();
