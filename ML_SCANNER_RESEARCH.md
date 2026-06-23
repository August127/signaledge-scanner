# ML scanner research

Date reviewed: 2026-06-20

## Executive verdict

Do not turn the scanner into an auto-trading bot yet. The strongest upgrade is a machine-learning meta scorer that ranks existing scanner signals by probability of reaching TP1 before SL, conditioned by the top-down context: 1M, 1W, D1, then H4.

The current rules already encode useful market structure. ML should sit beside them as a confidence, risk, and ranking layer:

- Long-term regime: 1M trend, 1W trend, volatility regime, index/sector breadth.
- Medium-term setup: D1 structure, accumulation/distribution, relative strength.
- Execution timing: H4 Crystal/structure/volume/retest quality.
- Output: `mlConfidence`, `expectedR`, `riskBucket`, and short explanation, not a raw next-price prediction.

## Source review

### huseinzol05/Stock-Prediction-Models

URL: https://github.com/huseinzol05/Stock-Prediction-Models

Useful as a model zoo and research reference. It includes LSTM, GRU, seq2seq, attention, CNN sequence models, stacking, Monte Carlo, portfolio optimization, and many RL-style agents. It is archived/read-only, and the reported signal-prediction tests use a short last-30-day test window. Treat the high reported accuracy as inspiration only, not production evidence.

Applicable ideas:

- Use sequence models only after a proper feature store exists.
- Test stacking/tree models before deep learning; they are easier to explain and usually more stable on tabular scanner features.
- Reuse the idea of comparing multiple model families, but not the old notebooks directly.

Avoid:

- Directly training price forecasts and calling them buy/sell signals.
- Using old notebooks without purged walk-forward validation, transaction costs, and VN market liquidity rules.

### suenot/profitmaker

URL: https://github.com/suenot/profitmaker

Useful mostly for product architecture. It is a modular crypto terminal with API-first backend, REST/WebSocket control, PostgreSQL state, widget persistence, and headless operation. It is not the best ML reference, but it has a good pattern for separating UI, persistent user state, and automation APIs.

Applicable ideas:

- Keep scanner and insight API-first.
- Store model decisions and user overrides as auditable events.
- Add headless jobs for feature generation, backtest, and model scoring.

Avoid:

- Copying crypto-execution assumptions into VN equities.
- Introducing exchange/order management before the signal layer is proven.

### LTNMinh/TradingBotSSI

URL: https://github.com/LTNMinh/TradingBotSSI

Useful as a Vietnamese broker-integration reference because it uses SSI API credentials, ZMQ-style service separation, Docker, and Postgres/TimescaleDB. It is small, not an ML framework, and should be treated as a broker execution experiment.

Applicable ideas:

- Separate strategist, price feed, executor, and persistence services.
- Keep credentials out of the scanner runtime.

Avoid:

- Live order routing until paper trading, audit logs, account permissions, and kill-switches are complete.
- Mixing broker credentials into the scanner frontend.

### pskrunner14/trading-bot

URL: https://github.com/pskrunner14/trading-bot

Useful as a clean Deep Q-Learning learning example. It implements DQN variants and tests on GOOG, but the action space is simplified to buy/sell/hold for one stock with a narrow adjusted-close feature representation.

Applicable ideas:

- Build a research-only RL sandbox later to compare against rule-based exits.
- Use it to understand reward shaping and train/eval separation.

Avoid:

- Using DQN as the first production model.
- Letting RL choose live position size or order execution without a much richer simulator.

### crypto-code/Stock-Market-AI-GUI

URL: https://github.com/crypto-code/Stock-Market-AI-GUI

Useful as a UI/demo reference for an LSTM prediction screen and an evolution-strategy agent. The stack is old, Yahoo-Finance oriented, and not suited to the current scanner core.

Applicable ideas:

- A model lab screen can show prediction, confidence, and trading-agent simulation separately from the scanner.

Avoid:

- Reusing the old Django/TensorFlow/Yahoo stack.
- Making the primary UX about a single predicted price line.

## Backtest observations from current app

Command run after updating the evaluator to load all scanner timeframes:

```bash
npm.cmd run evaluate:scanner -- --url http://127.0.0.1:8787 --limit 25 --concurrency 2 --requestDelayMs 500 --stride 12 --horizon 10
```

Result summary:

- Evaluated: 16 symbols.
- Failed: 9 symbols.
- Main failure causes: young crypto names without enough 1M/1W history, provider cache misses, and one rate-limit event.
- VN stock A+: 1 signal, 0 TP1, 1 SL, expectancy -1.0R. Sample too small.
- VN stock A-watch: 21 signals, 23.81% TP1, 42.86% SL, expectancy 0.045R.
- VN stock Crystal arrow: 15 signals, 20% TP1, 46.67% SL, expectancy 0.0R.
- Crypto A+: 3 signals, 100% TP1, expectancy 1.6R. Sample too small.
- Crypto A-watch: 93 signals, 26.88% TP1, 40.86% SL, expectancy 0.036R.
- Crypto Crystal arrow: 48 signals, 39.58% TP1, 35.42% SL, expectancy 0.262R.

Research experiment:

```bash
npm.cmd run evaluate:experiments -- --url http://127.0.0.1:8787 --limit 25 --concurrency 2 --requestDelayMs 700 --stride 12 --horizon 10
```

Result summary:

- A+ production signals are currently too sparse for immediate supervised learning.
- For the tested sample, crypto A+ stayed positive under trend-strength and regime-align filters, but quality gate removed all A+ samples.
- VN A+ had no samples in this experiment subset, so ML should learn from A-watch/arrow candidates first, then promote the best candidates to A+.

Caveat: this is still a scanner-quality walk-forward harness. It does not include tax, fee, slippage, liquidity limits, or exact intrabar ordering beyond conservative SL-first handling.

## Recommended ML design

### Phase 1: Feature store

Create a reproducible dataset from current scanner output.

Rows should be one candidate signal per symbol per H4 bar.

Core features:

- Symbol, market, sector, venue, liquidity bucket.
- 1M/1W/D1/H4 trend direction and alignment.
- Score components: structure, momentum, entry.
- Evidence: Crystal state, bars to confirm, trend aligned, structure aligned, volume percentile, ATR percentile, body/ATR, EMA slope/ATR, retest quality, rejection, Spartan 123, liquidity sweep.
- Market context: VNINDEX trend, VN30 trend, BTC trend for crypto, relative strength against benchmark.
- Data quality: provider source, stale/blocked flags, missing timeframe flags.

Labels:

- `hitTp1BeforeSlWithin10H4`: classification target.
- `realizedR10H4`: regression target.
- `maxAdverseExcursionR` and `maxFavorableExcursionR`: risk diagnostics.

### Phase 2: Baseline ML

Start with explainable tabular models:

- Logistic regression as calibration baseline.
- Random Forest or Extra Trees for nonlinear feature interactions.
- Gradient boosting when the feature store is clean.
- Calibrated probabilities for `mlConfidence`.

Do not start with LSTM/DQN. The current sample needs stable labels and feature history first.

### Phase 3: Insight and scanner UI

Add ML as an optional confidence layer:

- Scanner column: `ML`, `Expected R`, `Risk`.
- Insight panel: "Vi sao diem ML cao/thap" with top factors.
- Signal detail: top-down strip from `1M -> 1W -> D1 -> H4`, then ML verdict.
- Alerts: only allow ML to tighten routing, never bypass execution gates.

Suggested UX language:

- `Strong setup`: rule score A/A+ and ML confidence >= calibrated threshold.
- `Watch only`: rule score good but ML sees poor regime/liquidity.
- `Avoid`: data quality incomplete, regime conflict, or negative expected R.

### Phase 4: Deep learning research lane

Only after Phase 1-3 are stable:

- Sequence model over multi-timeframe feature windows, not raw close-only prices.
- Compare LSTM/GRU/Temporal CNN against tabular baseline.
- Use purged walk-forward splits by date and symbol.
- Require improvement over tabular baseline after costs.

### Phase 5: Trading bot sandbox

Keep this separate from scanner production:

- Paper trading only.
- No broker credentials in frontend.
- Kill-switch, daily loss limit, max position, max order frequency.
- Full audit log with model version, feature snapshot, signal, order intent, and final order status.

## Acceptance criteria before production ML

- At least 1,000 labeled VN stock candidates and 1,000 crypto candidates.
- Walk-forward validation by time, with no leakage from future candles.
- Benchmark against current scanner rules.
- Include fee, tax, slippage, and liquidity assumptions.
- Probability calibration checked with Brier score or reliability curve.
- Drift monitoring by market regime and provider source.
- Model explanations available in UI for every score.

## Product decision

Build ML into the scanner as a decision-support layer first. The right next implementation is:

1. Extend the evaluator into a persistent feature export job.
2. Train a small tabular meta-scorer offline.
3. Display ML confidence in Scanner and Insight.
4. Backtest the combined rule-plus-ML ranking.
5. Only then explore LSTM/GRU or RL.

## Implementation update

Implemented on 2026-06-20:

- Added `meta-scorer-v0.1`, a rules-calibrated ML readiness layer that returns confidence, edge score, expected R, risk bucket, RR improvement plan, and explanatory factors.
- Exposed `ml` in scanner rows and workspace chart analysis.
- Added cockpit UI for ML confidence, expected R, RR improvement, and factor explanations.
- Added `npm run export:ml-features` to export JSONL feature rows from live API data for future supervised training.
- Tightened MTF semantics: `aligned` now means 1M/1W/D1/H4 agree with the current signal direction, not merely with each other.
- Added phase-2 baseline ML pipeline:
  - `server/ml-features.js` defines the shared tabular feature schema.
  - `npm run export:ml-training` exports labeled walk-forward H4 candidate rows with TP1-before-SL, realized R, MAE, and MFE labels.
  - `npm run train:ml-baseline` trains a dependency-free logistic-regression meta scorer and writes a server-side JSON artifact.
  - `ML_MODEL_PATH` lets the scanner use the trained artifact for `ml.confidence`; missing/invalid artifacts fall back to the rule-calibrated scorer.
  - The model artifact remains decision-support only and cannot bypass scanner executability gates.
- Added phase-3 scanner/insight UX:
  - Market Insight now separates strong ML setups, rule-vs-ML watch-only conflicts, and data-risk rows.
  - Insight reports LOW/MEDIUM/HIGH/DATA_RISK distribution and whether confidence comes from a trained artifact or the baseline meta scorer.
  - API load errors for missing long-timeframe provider cache are treated as market-data unavailable instead of internal server failures.
- Added rule-plus-ML ranking evaluation:
  - `npm run evaluate:ml-ranking` compares rule candidates, executable A+, Crystal arrows, ML confidence thresholds, positive expected-R, LOW/MEDIUM risk, and top-N edge ranking per H4 bar.
  - The evaluation is research-only and does not change production gates or alert routing.
  - This is the stability checkpoint before starting the deep-learning sequence-model research lane.
- Added final integration hardening for crypto data operations:
  - Crypto OHLCV now uses a failover chain: Binance Spot, OKX Spot, then Bitget Spot.
  - OKX and Bitget payloads are normalized into the same closed-candle OHLCV contract before ML features are computed.
  - `/api/data/series` and provider status expose the selected exchange per symbol/timeframe, so model drift can be audited by source.
  - The ML layer remains downstream of data-quality gates; missing or stale API data cannot be converted into an executable A+ signal by the model.
- Added SMC-aware ML schema `ml-tabular-features-v0.4`:
  - `orderBlockAligned`, `freshBosAligned`, `freshChochAgainstDirection`, and `structureEventFreshness` are now explicit feature inputs.
  - `fairValueGapAligned`, `fairValueGapFreshness`, and `fairValueGapAtr` capture closed-candle FVG confluence.
  - The baseline scorer uses those fields conservatively while older trained artifacts safely fall back until retrained.
  - External MT4/MT5 SMC repositories were reviewed in `SMC_INTEGRATION_REVIEW.md`; the approved path is reimplementation of auditable closed-candle features, not direct MQL runtime reuse.
- Added production-safety handling for trained ML artifacts:
  - `npm run train:ml-baseline` records validation warnings and `operatingPolicy.productionReady`.
  - Validation AUC must clear the default 0.55 floor before an artifact can be considered production-ready.
  - The scanner rejects research artifacts by default when `productionReady=false`; `ML_ALLOW_RESEARCH_MODEL=true` is required for sandbox-only loading.
  - This prevents a small smoke-test model from replacing the rules-calibrated scorer in operational runs.

Operational assessment after Scanner integration:

- Strength: ML confidence, expected R, risk bucket, and source telemetry are now visible at scanner/insight level without weakening the rule gates.
- Strength: The logistic artifact path is stable enough for continuous retraining experiments because feature schema, model version, and fallback behavior are explicit.
- Limitation: The current trained-model lane is a tabular baseline, not a deep sequence model. It is suitable for routing/ranking, not autonomous trading.
- Limitation: Production ML approval still requires larger labeled samples, walk-forward calibration, slippage/fee assumptions, and drift monitoring by provider source.
- Operating rule: treat ML as a second-opinion/risk router until it beats the rule baseline out-of-sample across both crypto and VN instruments.

Latest stability check on 2026-06-21:

- Exported `data/ml-training-smc-v0.4.jsonl` with 811 labeled rows from 91 symbols using eligible-only 1M/1W/D1/H4 filtering.
- Trained `models/ml-baseline-smc-v0.4.json`; training AUC was 0.7508, but validation AUC was only 0.3771.
- The artifact is therefore marked `productionReady=false` with `validation_auc_below_min:0.3771<0.55` and is blocked by the production loader unless `ML_ALLOW_RESEARCH_MODEL=true`.
- Ranking backtest over 40 evaluated symbols / 237 signals kept the built-in rule-calibrated scorer active:
  - Rule candidates: 0.064R expectancy.
  - ML confidence >= 60: 0.148R expectancy.
  - Crystal Arrow: 0.121R expectancy.
  - SMC OB/BOS aligned: 0.092R expectancy overall and 0.153R on crypto.
  - SMC confluence >= 3: 0.093R expectancy overall and 0.116R on crypto.
- Operational decision: keep SMC/FVG features enabled for ranking and research, but do not load the trained logistic artifact into production until walk-forward validation clears the quality floor.

Trainer hardening update:

- `train-ml-baseline` now auto-selects among conservative logistic-regression settings and records the chosen config.
- The artifact records sample distribution by market so VN/crypto imbalance is visible before deployment.
- Production readiness now requires the selected model to beat a constant train-positive-rate baseline on validation logloss and Brier score, not only pass AUC/sample-count checks.
- Retest result:
  - All-market auto-tuned artifact selected `epochs=1200`, `learningRate=0.02`, `l2=0.2`; validation AUC improved to 0.4178 but still failed the 0.55 floor and lost to the constant baseline.
  - Crypto-only artifact selected `epochs=900`, `learningRate=0.03`, `l2=0.12`; validation AUC was 0.2676 and also lost to the constant baseline.
  - Both artifacts are correctly blocked by the production loader.

Product hardening update:

- Added `GET /api/ml/status` as the product-facing model audit endpoint.
- Added `GET /api/ml/evaluation` to expose the latest saved rule-plus-ML ranking report.
- Insight now shows model mode, artifact version, validation AUC, baseline guard, and promotion decision.
- Insight also shows the latest evaluated routing filter, expectancy improvement, and evaluation coverage when `data/ml-evaluation-latest.json` exists.
- Security shows ML mode/status, runtime scored rows, SMC confluence coverage, and latest evaluation metadata.
- `predeploy:check` now fails if ML runtime status is unavailable, while still allowing the safe baseline mode when no production-ready artifact is configured.

Latest quick validation:

- `npm test`: 76/76 passed.
- `npm run build`: passed.
- Feature export sample: exported 3 rows, blocked 2 young crypto names without enough executable long-timeframe data.
- Quick backtest after MTF fix: VN A+ sample remains too small and weak; crypto A+/trendStrength/regimeAlign remained positive in the small tested sample.
- Crypto failover unit test: Binance unavailable, OKX valid history promoted to executable source.
- SMC/ML backtest sample after FVG integration:
  - Rule candidates: 54 signals, expectancy `0.117R`.
  - ML confidence >=60: 39 signals, expectancy `0.162R`.
  - SMC confluence >=3: 30 signals, expectancy `0.212R`.
  - Decision: keep FVG conservative; only reward FVG materially when paired with OB/BOS confluence.
