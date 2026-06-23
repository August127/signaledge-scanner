# SMC Integration Review - 2026-06-20

## Executive decision

Use both repositories as research references, not as direct runtime dependencies.

The current scanner already has closed-candle BOS/CHOCH, liquidity sweep, order block, Spartan 1-2-3, Crystal HA, MTF gates, ATR filters, and ML routing. The right integration path is to extract auditable SMC features into the existing JavaScript engine and ML feature schema, then validate them with walk-forward tests. Do not embed MQL4/MQL5 execution code, broker logic, chart-object code, or account-management logic in the scanner core.

## Source review

### laohuangsk8/SMC-OB-FVG-Reversal-UT-Bot-Hull-Suite-MT4-version

Source: https://github.com/laohuangsk8/SMC-OB-FVG-Reversal-UT-Bot-Hull-Suite-MT4-version

Observed facts:

- Language: MQL4.
- Repository size is small and contains one large `.mq4` indicator file plus README.
- README describes it as a simple MT4 port because the original code cannot directly run on MT4.
- Implemented concepts include BOS/CHOCH, HH/LH/HL/LL labels, auto fibs, rolling H4/D1 high-low, sessions, UT Bot, Hull Suite, FVG, order blocks, three-bar reversal, and reversal signals.
- No license was exposed in GitHub repository metadata during review.

Strong points:

- Rich confluence map: structure, FVG, OB, sessions, Hull trend, UT trailing signal, 3BR, and reversal levels in one workflow.
- Useful object lifecycle ideas for FVG/OB mitigation and zone caps.
- H4/D1 rolling high-low and session-state ideas fit Market Insight well.

Weak points and risks:

- It is an MT4 chart indicator, not a server-side scanner library.
- Platform-specific object drawing and MT4 series indexing make a direct port risky.
- README says several parts are approximate due to MT4 limitations.
- License is unclear, so code copying is not approved.
- It mixes many indicators, which can inflate confluence without proving out-of-sample edge.

Recommendation:

- Do not copy code.
- Reimplement only the concepts that improve scanner explainability: FVG zones with mitigation, OB mitigation state, rolling H4/D1 levels, and session tags.
- Use as a checklist for feature parity, not as authoritative trading logic.

### KVignesh122/MT5-SMC-trading-bot

Source: https://github.com/KVignesh122/MT5-SMC-trading-bot

Observed facts:

- Language: MQL5.
- License: Apache-2.0.
- Repository contains `EA_Script.mq5`, README, and license.
- README describes a research/learning EA using Order Blocks, Fair Value Gaps, Break of Structure, adaptive ATR/session/regime filters, equity protection, and multiple strategy modes.
- Code includes OB, FVG, BOS, ATR displacement, ADX/Efficiency Ratio regime filter, session filter, spread gate, one-trade-per-bar guard, and ATR SL/TP.

Strong points:

- Cleaner operational framing than the MT4 source because it separates strategy modes, filters, and risk controls.
- ATR displacement and regime filter are directly relevant to scanner scoring and ML features.
- Apache-2.0 license makes idea-level adaptation easier, subject to attribution if code is reused.

Weak points and risks:

- It is an execution EA for MT5, while this scanner is a decision-support and alerting system.
- The README includes aggressive return claims that should not be treated as evidence.
- Session rules target FX/CFD behavior, not necessarily VN equities or all crypto venues.
- Position sizing and equity bagging should stay outside the scanner core until a paper-trading sandbox exists.

Recommendation:

- Use as the preferred reference for SMC signal semantics.
- Port ideas, not broker execution.
- Candidate concepts for scanner integration: ATR displacement strength, FVG minimum gap by ATR, ADX/Efficiency regime, session/liquidity window tags, and one-signal-per-bar de-duplication for alerts.

## Fit with current scanner

Good fit:

- BOS/CHOCH: already implemented; can be enhanced with event freshness and displacement quality.
- Order Block: already implemented; should add mitigation state, zone age, and distance-to-zone.
- Liquidity Sweep: already implemented; should remain closed-candle only.
- FVG: missing in current engine; useful as a non-execution confluence feature and ML input.
- Regime filter: current scanner uses EMA/ATR/MTF; adding ADX/Efficiency Ratio can improve chop avoidance.
- Session tags: useful for crypto and FX-like assets, but should be market-specific and disabled for VN daily/session bars unless calibrated.

Poor fit:

- Direct broker order execution.
- Equity bagging in scanner core.
- MT4/MT5 chart object rendering.
- Any unverified return claims.
- Repainting or intrabar signals that are not reproducible from closed OHLCV.

## Proposed integration phases

### Phase SMC-1: Safe feature extraction

- Add closed-candle FVG detection with mitigation state.
- Extend order block output with age, mitigation, and distance-to-zone.
- Add ATR displacement metrics to BOS/CHOCH and FVG.
- Add ADX or Efficiency Ratio as a regime feature.
- Extend `ml-features` with SMC feature fields and retrain the tabular baseline.

### Phase SMC-2: Scanner and Insight UX

- Show FVG/OB/BOS confluence as explainable tags, not as automatic A+ promotion.
- Add a Market Insight section for SMC regime: trending, displacement, liquidity sweep, zone retest.
- Keep fail-closed data gates unchanged.

### Phase SMC-3: Research validation

- Run `evaluate:ml-ranking` with and without each SMC feature group.
- Require improvement in expectancy, drawdown proxy, and false-positive rate before promoting a feature.
- Track metrics separately for crypto, VN equities, and VN indices.

### Phase SMC-4: Paper-trading sandbox only

- If SMC features pass validation, use them for paper-trading experiments.
- Keep order placement out of production scanner until kill-switches, account limits, broker audit logs, and paper/live separation are implemented.

## Current implementation update

- ML schema was upgraded to include SMC confluence features:
  - `orderBlockAligned`
  - `freshBosAligned`
  - `freshChochAgainstDirection`
  - `structureEventFreshness`
- FVG closed-candle detection was added with mitigation tracking and operator tuning through `fvgMinAtr`.
- The rule-calibrated ML scorer now gives small, conservative weight to aligned OB/BOS and penalizes fresh CHOCH against the trade direction.
- FVG receives meaningful ML weight only when it appears with OB or fresh BOS; FVG alone is treated as weak context.
- Existing trained artifacts with older feature schemas safely fall back to the baseline scorer until retrained.

## Backtest checkpoint

Sample command:

```bash
npm run evaluate:ml-ranking -- --url http://127.0.0.1:8787 --limit 32 --stride 24 --horizon 8 --concurrency 2 --requestDelayMs 500 --topN 3
```

Result summary:

- Evaluated symbols: 19; failed symbols: 13, mostly expected `503 market_data_unavailable` for young crypto names without enough 1M history.
- Baseline rule candidates: 54 signals, expectancy `0.117R`.
- `mlConfidence60`: 39 signals, expectancy `0.162R`.
- `smcFvgAligned`: 31 signals, expectancy `0.110R`; crypto positive, VN weak.
- `smcObBosAligned`: 25 signals, expectancy `0.135R`; crypto `0.247R`, VN weak.
- `smcConfluence3`: 30 signals, expectancy `0.212R`; crypto `0.252R`, VN `0.131R`.

Operating decision:

- Keep `fvgMinAtr=0.22` in production-conservative mode.
- Use SMC confluence as a ranking/risk-routing feature, not an A+ gate.
- Do not promote FVG alone; require at least three SMC supports for stronger routing: OB, fresh BOS, FVG, sweep, Spartan.
