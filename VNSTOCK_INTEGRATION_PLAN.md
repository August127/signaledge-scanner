# vnstock Integration Plan

## Decision

Use `vnstock` as a research and enrichment adapter for Market Insight, not as a default executable scanner source.

The package is useful because it exposes Vietnam-market helpers for historical OHLCV, intraday data, price boards, foreign trading, foreign heatmaps, latest indices, and index series. The package README also says it relies on public/private APIs, so production use must wait for data-rights approval.

## Target Insight Gaps

### Today money flow

Candidate inputs:

- price board for market-wide price, volume, and value context
- foreign heatmap for sector-level foreign buy/sell pressure
- market top movers for foreign trading leader/laggard lists

Derived panels:

- sector inflow/outflow candidate table
- breadth and liquidity candidate summary
- foreign-flow divergence warning

### Why VNIndex moved

Candidate inputs:

- latest indices for index snapshot
- index series for VNIndex/VN30 trend context
- scanner MTF alignment for market quality

Still required before full answer:

- constituent weights or official point contribution
- exchange-level breadth
- sector classification with traded value
- proprietary trading feed

## Architecture

1. Python sidecar or scheduled batch imports `vnstock`.
2. Sidecar writes normalized JSON into a cache directory or service endpoint.
3. Node API reads only normalized, timestamped records.
4. Market Insight displays source status per panel.
5. Scanner execution continues to require validated 1M/1W/D1/H4 OHLCV from the approved provider gate.

## Normalized Tables

### `vnstock_ohlcv`

- `symbol`
- `timeframe`
- `time`
- `open`
- `high`
- `low`
- `close`
- `volume`
- `source`
- `fetchedAt`

### `vnstock_foreign_flow`

- `date`
- `symbol`
- `sector`
- `buyVolume`
- `sellVolume`
- `buyValue`
- `sellValue`
- `netValue`
- `source`
- `fetchedAt`

### `vnstock_index_context`

- `indexCode`
- `time`
- `open`
- `high`
- `low`
- `close`
- `volume`
- `source`
- `fetchedAt`

## UI Labels

- `VNSTOCK RESEARCH`: data loaded but not licensed as executable.
- `VNSTOCK STALE`: cache older than the allowed freshness window.
- `VNSTOCK UNAVAILABLE`: sidecar or source failed.
- `PROMOTED VERIFIED`: only after legal/source approval and validation.

## Promotion Checklist

- Data rights confirmed.
- Redistribution terms confirmed.
- Rate limits documented.
- Retry/circuit-breaker behavior implemented.
- Cache freshness thresholds defined.
- Field-level validation added.
- `/api/system/status` reports vnstock separately.
- Insight panel shows source/freshness.
- A+ gate remains fail-closed unless source is explicitly promoted.
