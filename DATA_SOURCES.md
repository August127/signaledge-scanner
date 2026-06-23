# Market Data Source Policy

## Selected production path

### Crypto: exchange failover

- Priority 1, Binance Spot: `GET /api/v3/klines` and `GET /api/v3/ticker/24hr`.
- Priority 2, OKX Spot: `GET /api/v5/market/history-candles` / `GET /api/v5/market/candles` and `GET /api/v5/market/ticker`.
- Priority 3, Bitget Spot: `GET /api/v2/spot/market/candles` and `GET /api/v2/spot/market/tickers`.
- Used for closed 1M/1W/D1/H4 scanner candles. H4 remains the entry timeframe; 1M/1W/D1 provide top-down context.
- Current unclosed candles are excluded before indicator calculation.
- Each adapter applies timeout, quality validation, revision invalidation, fallback isolation, and a circuit breaker.
- The failover layer selects the first exchange with a live validated series for each symbol/timeframe and exposes the chosen source through `/api/data/series`.
- Documentation:
  - https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints
  - https://app.okx.com/docs-v5/en/
  - https://www.bitget.com/api-doc/spot/market/Get-Candle-Data
  - https://www.bitget.com/api-doc/spot/market/Get-Tickers

### Vietnam equities: SSI FastConnect FCData

- Official REST base: `https://fc-data.ssi.com.vn/`.
- Authentication: `POST api/v2/Market/AccessToken`; access tokens are cached below the documented eight-hour lifetime.
- Historical endpoints: `api/v2/Market/DailyOhlc` and `api/v2/Market/IntradayOhlc`.
- Credentials are obtained from SSI iBoard API Service Management and stay server-side.
- Intraday records are normalized in `Asia/Ho_Chi_Minh`; H4 combines the complete Vietnam trading session across the lunch break into one candle.
- In-progress candles are excluded; the session H4/D1 candle closes at 15:00 Vietnam time.
- Repeated failures open a per-series circuit; expired circuits retry and return to executable state only after OHLCV validation succeeds.
- Official SDK: https://github.com/SSI-Securities-Corporation/node-fcdata
- Credential management: https://iboard.ssi.com.vn/support/api-service/management

## Sources not selected

### TCBS

No supported public developer contract comparable to SSI FastConnect was verified. Undocumented web endpoints may change without notice and are not used in the scanner core.

### TradingView UDF

TradingView Advanced Charts defines UDF as a simple HTTP datafeed protocol. It is a chart/datafeed interface, not a general market-data license or a free TradingView upstream feed.

The application now exposes a read-only UDF-compatible local datafeed at `/udf`:

- `/udf/config`
- `/udf/search`
- `/udf/symbols`
- `/udf/history`
- `/udf/time`
- `/udf/quotes`

TradingView Charting Library can use it with:

```js
new Datafeeds.UDFCompatibleDatafeed("/udf")
```

For an externally licensed UDF upstream, configure `TRADINGVIEW_UDF_URL`. The upstream adapter validates `/config`, resolves `/symbols`, then requests `/history` with `countback` and normalized `D`/`240` resolutions.

For the top-down scanner, the local UDF bridge now advertises `1M`, `1W`, `1D`, and `240`. A third-party UDF upstream may be used only when it is explicitly licensed and returns validated OHLCV for those resolutions.

Documentation: https://www.tradingview.com/charting-library-docs/latest/connecting_data/UDF/

### FireAnt

FireAnt is useful as a product/data reference for Vietnam-market dashboards, watchlists, community context, and potentially paid desktop/Excel workflows. No public developer API contract has been verified for production scanner execution.

Allowed until a contract is verified:

- visual/product benchmarking
- manual cross-checking
- user-side reference

Not allowed for executable signals:

- reverse-engineered API calls
- browser-session scraping
- inferred foreign/proprietary flow
- unlicensed redistribution

### 24HMoney

24HMoney exposes public market-data pages such as market overview, VN-INDEX overview, industry-group data, technical analysis, technical signal filters, and stock boards. The current code uses the 24HMoney technical-filter layer as quote/screener support only.

Allowed:

- quote/screener enrichment when the endpoint is reachable and clearly marked non-executable
- RS, volume, valuation, and market-board context
- missing-data fallback labels

Not allowed:

- treating quote/screener data as validated OHLCV
- using it alone for A+ execution
- deriving sector inflow without traded-value validation

### vnstock

`vnstock` is a Python research package for Vietnam market data extraction from TCBS and SSI. Its README describes historical OHLCV, intraday data, price boards, market movers, foreign trading heatmaps, latest indices, and index series helpers. It is useful for prototyping the missing Insight feeds:

- historical OHLCV validation and backfill research
- intraday context for H4 analysis
- price-board liquidity context
- foreign trading and sector heatmap research
- VNIndex/index-series research

Important limitation: the project README states that it relies on public/private APIs. Until data rights, redistribution terms, rate limits, and operational stability are approved, `vnstock` must remain a research/enrichment adapter and cannot become a default executable scanner source.

Allowed:

- server-side experiments in a separate Python sidecar
- cached enrichment for non-executable Insight panels
- schema mapping and data-quality comparison against SSI FastConnect
- explicit source labels such as `VNSTOCK RESEARCH`

Implemented sidecar integration:

- Default local sidecar URL: `http://127.0.0.1:8501`.
- Controls: `VNSTOCK_SIDECAR_ENABLED`, `VNSTOCK_SIDECAR_URL`, `VNSTOCK_SIDECAR_TIMEOUT_MS`, `VNSTOCK_SIDECAR_TTL_MS`.
- API: `GET /api/insight/vnstock/:symbol` returns overview/FA/TA enrichment for Vietnam instruments only.
- Telemetry: `/api/data/diagnostics` reports `researchEnrichment.vnstock`.
- Guardrails: cached requests, timeout-bounded fetches, `executable=false`, and no scanner gate promotion.

Not allowed:

- browser-side calls
- using `vnstock` alone for A+ executability
- hiding source/rights uncertainty from the UI
- replacing the licensed SSI/official-provider gate without approval

### TCBS / TCInvest

TCInvest is a JavaScript application and no stable public developer API contract has been verified from the accessible web surface. TCBS-related data can be considered only if an official partner/API agreement, documented endpoints, authentication terms, rate limits, and redistribution rights are available.

Until then, TCBS is not a production scanner provider.

### Investing.com

No official public quote/OHLC developer API was verified for this integration. HTML scraping or reverse-engineered endpoints are excluded for stability, licensing, and operational-risk reasons.

## Fail-safe policy

- Missing credentials, stale feeds, insufficient history, invalid OHLC, gaps outside scheduled sessions, and provider errors are visible in `/api/system/status`.
- Fixture data may keep research screens available, but any affected asset fails the `marketData` execution gate and cannot be classified A+.
- A scanner result becomes executable only when 1M, 1W, D1, and H4 are all live and validated from the selected official provider or a licensed upstream.
- `/api/data/series` exposes the actual source and every required timeframe gate for operations and incident diagnosis.
