# Market Insight Design Proposal

## Executive decision

Add **Insight** as a first-class market command center, positioned after **Cockpit** in the left rail.

The feature should answer two questions before the user opens any individual chart:

1. **Hom nay dong tien vao dau?**
2. **Vi sao VNIndex tang/giam?**

This is not a replacement for the scanner. The scanner finds symbols. Insight explains market flow, sector rotation, index drivers, and whether today's move is broad, narrow, foreign-led, proprietary-led, or only a few large caps pulling the tape.

All Insight and Scanner decisions should be read top-down:

1. **1M**: long-term regime.
2. **1W**: medium-term swing and rotation.
3. **D1**: tradable setup.
4. **H4**: entry trigger and alert timing.

## Product role

Current app behavior is symbol-first:

- Watchlist groups symbols by scanner state.
- Workspace focuses on one selected chart.
- Thesis panel explains one symbol.
- Analytics drawer summarizes scanner coverage and score state.

Market Insight should be market-first:

- Which sectors are receiving money.
- Which sectors are distributing.
- Which names explain VNIndex movement.
- Whether liquidity confirms price movement.
- Whether foreign investors and proprietary desks support or fade the move.
- Whether scanner signals align with the market tape.

## Recommended navigation

### Current rail

`Cockpit -> Scanner -> Charts -> Performance -> Journal -> Alerts -> Plans -> Security -> Settings`

### Recommended rail

`Cockpit -> Insight -> Scanner -> Charts -> Performance -> Journal -> Alerts -> Plans`

### Rationale

- **Insight** deserves rail placement because it answers the app's highest-level market question.
- **Performance** should move into Insight or the bottom analytics drawer because it is an analytical report, not a daily destination.
- **Journal** should become a tab inside the trade/chart workflow because it is attached to a decision or signal.
- **Plans** should stay because subscription remains a required commercial flow.
- **Security** and **Settings** can be hidden from the rail for now because they are operational/admin needs, not daily investor workflows.

This removes the last two operational rails while preserving subscription:

1. Understand market.
2. Find symbols.
3. Inspect chart.
4. Review performance/journal.
5. Set alert.
6. Manage subscription.

## Insight screen layout

Use the existing dense trading cockpit language: dark surface, small mono metrics, compact cards, tables, status chips, and no large marketing panels.

### Top market strip additions

Keep VNINDEX, VN30, BTCUSDT, ETHUSDT, and Market Regime. When Insight is active, add a compact context chip in the workspace header:

- `Breadth 247/162`
- `Value +18% vs 20D`
- `Foreign -420B`
- `Prop +85B`

If a data source is unavailable, show `NO FEED`, not an inferred value.

### Left panel: sector flow list

Replace the watchlist panel with a sector list when `activeRail === "Insight"`.

Columns:

- Sector
- Flow score
- Value vs 20D
- A/A+ count

Groups:

- **Money In**
- **Rotation Watch**
- **Distribution**
- **No Feed**

Each sector row should be clickable. Selecting a sector filters the center workspace and bottom drawer to that sector.

Recommended row content:

```text
Bank        86   +32%   7 A/A+
Securities 78   +41%   4 A
Steel       43   -12%   1 A
RealEstate 31   -28%   0
```

### Center workspace: market map

Default active tab: **Flow Map**.

Tabs:

- **Flow Map**
- **VNIndex Drivers**
- **Foreign / Prop**
- **Trend**
- **MTF Thesis**

#### MTF Thesis

Purpose: make the top-down decision explicit.

Rows:

- `1M Regime`: bull, bear, neutral, or unavailable.
- `1W Swing`: continuation, pullback, reversal, or unavailable.
- `D1 Setup`: watch, confirmed, failed, or unavailable.
- `H4 Entry`: wait, trigger, invalidated, or unavailable.

The final verdict should be one of:

- `HTF CONFIRMED, WAIT H4`
- `HTF CONFIRMED, H4 TRIGGERED`
- `D1 SETUP AGAINST 1W`
- `H4 SIGNAL AGAINST HTF`
- `NO VERIFIED FEED`

#### Flow Map

Purpose: answer "Hom nay dong tien vao dau?"

Main blocks:

- Sector heatmap sized by traded value and colored by flow score.
- Bar ranking of top inflow/outflow sectors.
- Breadth strip: advancing, declining, unchanged, new A/A+ signals.
- Liquidity confirmation: value vs 20D, volume percentile, turnover concentration.

Card states:

- `CONFIRMED INFLOW`: price up + value above 20D + breadth positive.
- `NARROW PULL`: sector index up but breadth weak or only 1-2 leaders.
- `DISTRIBUTION`: price down + value high + breadth negative.
- `NO FEED`: required sector or value data unavailable.

#### VNIndex Drivers

Purpose: answer "Vi sao VNIndex tang/giam?"

Main blocks:

- Waterfall-style driver list by contribution points.
- Sector contribution table.
- Market breadth vs index move.
- "Move quality" verdict.

Example verdict copy:

```text
VNIndex tang chu yeu do Bank va VN30 keo diem. Do rong thi truong chi trung binh,
thanh khoan cao hon 20D nhung dong tien tap trung vao tru. Day la phien keo diem
co xac nhan mot phan, chua phai lan toa toan thi truong.
```

Required metrics:

- VNIndex point change.
- Top positive contributors.
- Top negative contributors.
- Sector point contribution.
- Advancers / decliners.
- VN30 contribution share.
- Midcap/smallcap confirmation.

#### Foreign / Prop

Purpose: explain foreign and proprietary desk positioning.

Main blocks:

- Net foreign buy/sell by exchange.
- Net proprietary buy/sell by exchange.
- Top net buy/sell symbols.
- Sector-level foreign/prop flow.
- Divergence warnings.

Examples:

- `Foreign selling into Bank strength`
- `Prop buying Securities while retail flow expands`
- `Foreign sell concentrated in VHM/MSN, not broad market`

#### Trend

Purpose: turn many metrics into a daily market state.

States:

- `Risk-on`: index up, breadth strong, value above average, sectors rotating positively.
- `Selective rotation`: index positive but leadership narrow.
- `Distribution`: index down, value high, breadth weak.
- `Defensive`: money moves to low beta sectors while scanner A+ count falls.
- `No conclusion`: insufficient verified feed.

Trend panel should show evidence, not prediction:

- Breadth score.
- Liquidity score.
- Sector rotation score.
- Foreign/prop confirmation score.
- Scanner alignment score.

### Right panel: market thesis

When Insight is active, replace symbol thesis with market thesis.

Sections:

- **Market bias**: Risk-on, Neutral, Distribution, Defensive.
- **Why**: 3 evidence bullets.
- **What changed**: strongest sector and weakest sector.
- **Watch next**: trigger level or confirmation needed.
- **Data quality**: source freshness and missing feeds.

Keep the same compact right-panel structure as the current thesis/risk panel. Do not show a risk calculator in Insight.

### Bottom drawer: market analytics

Replace scanner-only analytics cards with market insight cards:

1. **Sector Flow**
   - top 5 inflow sectors
   - value vs 20D
   - A/A+ count

2. **Index Drivers**
   - top positive and negative contributors
   - VN30 share of move

3. **Foreign Flow**
   - net value
   - top buy/sell
   - sector concentration

4. **Proprietary Flow**
   - net value
   - top buy/sell
   - sector concentration

5. **Scanner Alignment**
   - A+ count
   - A count
   - bullish vs bearish scanner split
   - MTF alignment rate

## Data contract

Add a new endpoint:

```text
GET /api/market-insight?date=YYYY-MM-DD&universe=vn
```

Response should be signed like scanner/chart/workspace payloads.

Proposed shape:

```json
{
  "date": "2026-06-20",
  "market": {
    "symbol": "VNINDEX",
    "price": 1276.08,
    "change": 0.53,
    "pointChange": 6.72,
    "value": 18450000000000,
    "valueVs20d": 0.18,
    "advancers": 247,
    "decliners": 162,
    "unchanged": 71,
    "status": "verified"
  },
  "sectors": [
    {
      "id": "bank",
      "name": "Bank",
      "flowScore": 86,
      "priceChange": 1.12,
      "value": 5200000000000,
      "valueVs20d": 0.32,
      "advancers": 14,
      "decliners": 5,
      "scannerAPlus": 3,
      "scannerA": 4,
      "state": "confirmed_inflow"
    }
  ],
  "indexDrivers": {
    "positive": [
      { "symbol": "VCB", "points": 1.42, "sector": "Bank" }
    ],
    "negative": [
      { "symbol": "VHM", "points": -0.63, "sector": "Real Estate" }
    ],
    "sectorContribution": [
      { "sector": "Bank", "points": 3.15 }
    ],
    "vn30Share": 0.72,
    "verdict": "narrow_pull"
  },
  "foreignFlow": {
    "netValue": -420000000000,
    "topBuy": [],
    "topSell": [],
    "bySector": [],
    "status": "verified"
  },
  "proprietaryFlow": {
    "netValue": 85000000000,
    "topBuy": [],
    "topSell": [],
    "bySector": [],
    "status": "verified"
  },
  "trend": {
    "state": "selective_rotation",
    "breadthScore": 62,
    "liquidityScore": 74,
    "sectorRotationScore": 69,
    "foreignPropScore": 41,
    "scannerAlignmentScore": 66,
    "evidence": [
      "Bank and Securities lead value expansion",
      "VN30 contributes 72% of index move",
      "Foreign flow is negative and concentrated"
    ]
  },
  "sync": {
    "asOf": "2026-06-20T14:45:00+07:00",
    "sources": ["official_ohlcv", "market_breadth", "foreign_flow", "proprietary_flow"],
    "missing": [],
    "qualityScore": 91,
    "calculationVersion": "market-insight-v1"
  }
}
```

## Data source requirements

### Can reuse current data

- Scanner A/A+ count by sector if symbol metadata includes sector.
- VNINDEX and VN30 quote/change.
- Individual symbol price/change/volume where provider returns it.
- Data quality, sync, and feed status patterns.

### New required data

- Official or licensed sector classification.
- Market breadth by exchange.
- Intraday or end-of-day traded value by symbol and sector.
- Index constituent weights or contribution data.
- Foreign net buy/sell.
- Proprietary net buy/sell.

### Must not infer

- Foreign flow from price action.
- Proprietary flow from volume.
- VNIndex point attribution without constituent weights or official contribution data.
- Sector inflow without value/volume source.

If a feed is missing, the UI should show:

```text
NO VERIFIED FEED
```

not a placeholder number.

## MVP phases

### Phase 1: scanner-backed Insight shell

Can be built immediately from current scanner data.

- Add Insight rail.
- Add 1M/1W/D1/H4 scanner gate.
- Add Sector Flow List using symbol metadata and scanner scores.
- Add Scanner Alignment card.
- Add market thesis based on scanner distribution and VNINDEX/VN30 state.
- Mark foreign/prop/index attribution cards as `NO VERIFIED FEED`.

Purpose: validate UX without pretending full market-flow data exists.

### Phase 2: market breadth and sector value

- Add sector classification.
- Add value vs 20D by sector.
- Add advancing/declining counts.
- Enable "Hom nay dong tien vao dau" with real flow states.

### Phase 3: VNIndex attribution

- Add index weights or contribution source.
- Enable driver waterfall and sector contribution.
- Enable "Vi sao VNIndex tang/giam" with evidence.

### Phase 4: foreign and proprietary flow

- Add foreign net buy/sell.
- Add proprietary net buy/sell.
- Enable flow divergence warnings.

## Interaction design

- Clicking a sector selects that sector and filters sector cards, driver lists, and scanner alignment.
- Clicking a symbol in driver/top buy/top sell opens the existing chart workspace for that symbol.
- Clicking `NO FEED` opens System with the exact missing source diagnostics.
- The global search remains symbol-first.
- Insight should not create trade alerts directly. It can deep-link to Scanner or Chart.

## Visual rules

- Keep card radius at the existing compact 5-10 px range.
- Use the current green/red/cyan/orange semantic colors.
- Avoid large explanatory prose blocks in the main canvas.
- Use concise verdict chips: `CONFIRMED INFLOW`, `NARROW PULL`, `DISTRIBUTION`, `NO FEED`.
- Keep tables dense and scannable.
- Do not add landing-page hero sections, decorative gradients, or illustrative cards.

## Entitlement recommendation

Add feature flags:

```js
marketInsight: "free",
marketInsightAdvanced: "pro",
foreignFlow: "pro",
proprietaryFlow: "pro",
indexAttribution: "pro"
```

Rail access:

```js
Insight: "free"
```

Free users can see:

- VNINDEX/VN30 state.
- Basic sector/scanner alignment.
- Missing-feed labels.

Pro users can see:

- Advanced flow diagnostics.
- Foreign and proprietary flow.
- Index attribution.
- Trend evidence scoring.

## Implementation notes

Recommended component split:

- `MarketInsightView.jsx`
- `SectorFlowPanel.jsx`
- `MarketThesisPanel.jsx`
- `InsightAnalyticsDrawer.jsx`
- `server/market-insight.js`

API additions:

- `api.marketInsight(date, universe, options)`
- `GET /api/market-insight`

Subscription additions:

- `Insight` rail requirement.
- `marketInsight*` feature requirements.

i18n additions:

- `copy.insight`
- `copy.rail.insightTitle`

## Source classification

Verified execution candidates:

- Binance Spot for crypto OHLCV and quotes.
- SSI FastConnect FCData for licensed Vietnam OHLCV, daily/intraday, and index data.
- Licensed TradingView-compatible UDF upstreams, only when an explicit data contract exists.

Display or enrichment candidates:

- 24HMoney technical-filter and market pages can support quote/screener context, but should remain non-executable unless data rights and validation are confirmed.
- FireAnt can be used for product benchmarking and manual reference; no public production API contract has been verified.
- vnstock can be used as a Python research/enrichment adapter for historical, intraday, price-board, foreign-flow heatmap, market mover, and index-series experiments. It should stay server-side, cached, and source-labelled because its README states the package relies on public/private APIs.

Rejected for executable signals until official contract exists:

- TCBS/TCInvest reverse-engineered endpoints.
- FireAnt browser/session scraping.
- TradingView public website scraping.
- 24HMoney inferred sector or proprietary/foreign flow without licensed validation.

## vnstock enrichment plan

Treat vnstock as a bridge for missing Insight data while the official production contract is being decided.

Recommended mapping:

- `stock_historical_data`: historical OHLCV comparison and backfill research.
- `stock_intraday_data`: intraday/H4 context research.
- `price_board`: quote, liquidity, and breadth candidate table.
- `market_top_mover("ForeignTrading")`: foreign buy/sell candidate list.
- `fr_trade_heatmap`: foreign flow by sector candidate.
- `get_latest_indices` and `get_index_series`: VNIndex and market-index context.

Integration rules:

- Run from a Python sidecar or batch job, never directly from the browser.
- Normalize into the same OHLCV/flow schemas as SSI and Insight.
- Cache raw responses and derived tables with timestamps and source labels.
- Fail closed: if vnstock is unavailable, show `VNSTOCK RESEARCH UNAVAILABLE`, not replacement numbers.
- Keep A+ execution gated by validated 1M/1W/D1/H4 provider status.
- Promote any vnstock-derived field to production only after data rights, rate limits, and redistribution terms are approved.

## Success criteria

The feature is successful if a user can answer within 10 seconds:

- Is money entering or leaving the market?
- Which sectors lead and lag?
- Is VNIndex movement broad or narrow?
- Are foreign/proprietary flows confirming or opposing?
- Does scanner signal quality align with the market move?

The feature fails if it only shows more charts without a market-level conclusion.
