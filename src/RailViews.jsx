import { Bell, ChartLineUp, CheckCircle, Clock, Prohibit, WarningCircle } from "@phosphor-icons/react";

const formatDateTime = (value) => value ? new Date(value).toLocaleString("vi-VN") : "--";

const formatShortTime = (value) => value ? new Date(value).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "--:--";
const formatExpectedR = (value) => Number.isFinite(value) ? `${value >= 0 ? "+" : ""}${value.toFixed(2)}R` : "--";
const formatMetric = (value, digits = 4) => Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "--";
const formatBillion = (value) => Number.isFinite(Number(value)) ? `${Number(value) >= 0 ? "+" : ""}${Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 })} ty` : "--";
const formatVolume = (value) => Number.isFinite(Number(value)) ? Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(Number(value)) : "--";
const formatFlowValue = (value, unit) => unit === "shares" ? formatVolume(value) : formatBillion(value);

function SummaryCards({ items }) {
  return <div className="tab-summary">{items.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>;
}

function OperationsSync({ sync, label }) {
  const status = sync?.status ?? "loading";
  return <div className={`operations-sync ${status}`}>
    <span><Clock size={13} /> {label}</span>
    <strong>{status.toUpperCase()}</strong>
    <small>{sync?.error ? sync.error : `Server file store · ${formatShortTime(sync?.fetchedAt)}`}</small>
  </div>;
}

function insightStageClass(stage) {
  if (stage.state === "confirmed") return "confirmed";
  if (stage.state === "blocked") return "blocked";
  return "watch";
}

function flowClass(item) {
  if (!item?.available) return "missing";
  if (item.tone === "positive") return "positive";
  if (item.tone === "negative") return "negative";
  return "neutral";
}

function FlowBars({ rows }) {
  const validRows = rows.filter((row) => Number.isFinite(Number(row.value)));
  const max = Math.max(1, ...validRows.map((row) => Math.abs(Number(row.value))));
  if (!validRows.length) return <div className="flow-chart empty"><span>NO FEED</span></div>;
  return <div className="flow-chart">
    {validRows.map((row) => {
      const value = Number(row.value);
      const tone = value > 0 ? "positive" : value < 0 ? "negative" : "neutral";
      return <div className="flow-bar-row" key={row.label}>
        <span>{row.label}</span>
        <div><i className={tone} style={{ width: `${Math.max(4, Math.min(100, Math.abs(value) / max * 100))}%` }} /></div>
        <b>{formatBillion(value)}</b>
      </div>;
    })}
  </div>;
}

function FlowTopBars({ rows, valueKey = "netBillion", unit = "billion", title = "Top buy" }) {
  const validRows = rows.filter((row) => Number.isFinite(Number(row[valueKey]))).slice(0, 5);
  const max = Math.max(1, ...validRows.map((row) => Math.abs(Number(row[valueKey]))));
  if (!validRows.length) return <div className="flow-chart empty"><span>NO SYMBOL FLOW</span></div>;
  return <div className="flow-top-chart">
    <strong>{title}</strong>
    {validRows.map((row) => {
      const value = Number(row[valueKey]);
      const tone = value >= 0 ? "positive" : "negative";
      return <div className="flow-top-row" key={row.symbol}>
        <span>{row.symbol}</span>
        <div><i className={tone} style={{ width: `${Math.max(5, Math.min(100, Math.abs(value) / max * 100))}%` }} /></div>
        <b>{formatFlowValue(value, unit)}</b>
      </div>;
    })}
  </div>;
}

function FlowCard({ item, kind }) {
  const metrics = item?.metrics ?? {};
  const topRows = item?.topNetBuy ?? [];
  const chartRows = kind === "foreign"
    ? [
      { label: "Buy", value: metrics.buyValueBillion },
      { label: "Sell", value: -Math.abs(Number(metrics.sellValueBillion)) },
      { label: "Net", value: metrics.netValueBillion },
    ]
    : [
      { label: "Matched", value: metrics.matchedNetBillion },
      { label: "Deal", value: metrics.negotiatedNetBillion },
      { label: "Net", value: metrics.totalNetBillion },
    ];
  return <section className={`flow-card ${flowClass(item)}`}>
    <header>
      <span>{item?.label ?? "Feed"}</span>
      <strong>{item?.bias ?? "NO FEED"}</strong>
    </header>
    <FlowBars rows={chartRows} />
    <div className="flow-metric-grid">
      {kind === "foreign" ? <>
        <div><span>Mua</span><b>{formatBillion(metrics.buyValueBillion)}</b></div>
        <div><span>Ban</span><b>{formatBillion(metrics.sellValueBillion)}</b></div>
        <div><span>Rong</span><b>{formatBillion(metrics.netValueBillion)}</b></div>
        <div><span>KL mua/ban</span><b>{formatVolume(metrics.buyVolume)} / {formatVolume(metrics.sellVolume)}</b></div>
      </> : <>
        <div><span>Khop lenh</span><b>{formatBillion(metrics.matchedNetBillion)}</b></div>
        <div><span>Thoa thuan</span><b>{formatBillion(metrics.negotiatedNetBillion)}</b></div>
        <div><span>Tong rong</span><b>{formatBillion(metrics.totalNetBillion)}</b></div>
        <div><span>So ma doc duoc</span><b>{item?.rowCount ?? "--"}</b></div>
      </>}
    </div>
    <FlowTopBars rows={topRows} valueKey={kind === "foreign" ? "netVolume" : "netBillion"} unit={kind === "foreign" ? "shares" : "billion"} title={kind === "foreign" ? "Top foreign buy" : "Top proprietary buy"} />
    <small>{item?.updatedAtText ?? item?.tradeDateText ?? item?.note ?? "Research enrichment only"}</small>
  </section>;
}

function FlowHistoryStrip({ history }) {
  const windows = history?.windows?.length ? history.windows : [
    { key: "1D", coverage: "0/1" },
    { key: "7D", coverage: "0/7" },
    { key: "28D", coverage: "0/28" },
  ];
  return <div className="flow-history-panel">
    <header>
      <span>Daily money-flow history</span>
      <strong>{history?.totalSnapshots ?? 0} snapshots</strong>
    </header>
    <div>
      {windows.map((window) => <article key={window.key}>
        <b>{window.key}</b>
        <span>Khoi ngoai <strong>{formatBillion(window.foreignNetBillion)}</strong></span>
        <span>Tu doanh <strong>{formatBillion(window.proprietaryNetBillion)}</strong></span>
        <small>{window.coverage ?? "0/0"} observed · {window.startDate ?? "--"} → {window.endDate ?? "--"}</small>
      </article>)}
    </div>
    <p>{history?.note ?? "SignalEdge se tich luy snapshot moi ngay de co 7D/28D that, khong tao du lieu gia."}</p>
  </div>;
}

export function PerformanceView({ analytics, scanner, copy }) {
  return <div className="tab-view rail-view market-insight-view">
    <div className="view-heading"><div><h2>{copy.rail.performanceTitle}</h2><p>{copy.rail.performanceDesc}</p></div></div>
    <SummaryCards items={[
      ["Assets live", analytics.total],
      ["Average score", analytics.averageScore],
      ["MTF aligned", analytics.aligned],
      ["Arrow confirmed", analytics.confirmed],
      ["A+ executable", analytics.executable],
    ]} />
    <div className="data-table"><div className="data-row performance ml-performance head"><span>Symbol</span><span>Market</span><span>Score</span><span>ML</span><span>Exp R</span><span>Class</span></div>
      {scanner.map((row) => <div className="data-row performance ml-performance" key={row.symbol}><span>{row.symbol}</span><span>{row.market}</span><span>{row.score}</span><span>{row.ml?.confidence ?? "--"}</span><span>{Number.isFinite(row.ml?.expectedR) ? `${row.ml.expectedR >= 0 ? "+" : ""}${row.ml.expectedR}R` : "--"}</span><span>{row.classification}</span></div>)}
    </div>
  </div>;
}

export function MarketInsightView({ analytics, diagnostics, mlStatus, mlEvaluation, enrichment, copy }) {
  const vn = analytics.universes.find((item) => item.key === "vn") ?? analytics.universes[0];
  const ml = analytics.ml ?? {};
  const model = mlStatus?.model;
  const artifact = model?.artifact;
  const validation = artifact?.validation;
  const baseline = artifact?.baseline?.validation;
  const hasBaselineGuard = Number.isFinite(Number(validation?.logLoss)) && Number.isFinite(Number(baseline?.logLoss));
  const baselineGuard = hasBaselineGuard ? validation.logLoss < baseline.logLoss ? "PASS" : "BLOCK" : "N/A";
  const evaluationSummary = mlEvaluation?.summary;
  const bestVariant = evaluationSummary?.bestVariants?.[0];
  const vnstock = diagnostics?.researchEnrichment?.vnstock;
  const insightEnrichment = enrichment ?? diagnostics?.researchEnrichment?.marketInsight;
  const foreignFlow = insightEnrichment?.foreignFlow;
  const proprietaryFlow = insightEnrichment?.proprietaryFlow;
  const vietstock = insightEnrichment?.vietstock;
  const enrichmentScore = insightEnrichment?.confidence?.score;
  const history = insightEnrichment?.history;
  const bias = analytics.bullish > analytics.bearish ? "RISK-ON" : analytics.bearish > analytics.bullish ? "RISK-OFF" : "MIXED";
  const alignmentRate = analytics.total ? Math.round(analytics.aligned / analytics.total * 100) : 0;
  const confirmedRate = analytics.total ? Math.round(analytics.confirmed / analytics.total * 100) : 0;
  const htfConfirmed = alignmentRate >= 55 && analytics.averageScore >= 55;
  const h4Triggered = htfConfirmed && analytics.confirmed > 0;
  const verdict = h4Triggered ? "HTF CONFIRMED, H4 TRIGGERED" : htfConfirmed ? "HTF CONFIRMED, WAIT H4" : bias === "MIXED" ? "NO CLEAR MARKET EDGE" : "HTF MIXED";
  const mtfStages = [
    { timeframe: "1M", role: "Regime", state: htfConfirmed ? "confirmed" : "watch", value: bias, detail: "Long-term market filter" },
    { timeframe: "1W", role: "Swing", state: alignmentRate >= 55 ? "confirmed" : "watch", value: `${alignmentRate}% aligned`, detail: "Medium-term rotation" },
    { timeframe: "D1", role: "Setup", state: confirmedRate >= 20 ? "confirmed" : "watch", value: `${confirmedRate}% confirmed`, detail: "Daily tradable setup" },
    { timeframe: "H4", role: "Entry", state: h4Triggered ? "confirmed" : "blocked", value: h4Triggered ? "TRIGGERED" : "WAIT", detail: "Entry timing and alerts" },
  ];
  const sourceReadiness = [
    ["Scanner MTF", "LIVE", `${analytics.aligned}/${analytics.total} aligned`],
    ["ML confidence", ml.modelSources?.includes("trained-artifact") ? "TRAINED" : "BASELINE", `${ml.rows ?? 0} scored rows`],
    ["Foreign flow", foreignFlow?.available ? "RESEARCH LIVE" : "NO FEED", foreignFlow?.available ? `${foreignFlow.bias} ${formatBillion(foreignFlow.metrics?.netValueBillion)}` : "24HMoney optional"],
    ["Proprietary", proprietaryFlow?.available ? "RESEARCH LIVE" : "NO FEED", proprietaryFlow?.available ? `${proprietaryFlow.bias} ${formatBillion(proprietaryFlow.metrics?.totalNetBillion)}` : "24HMoney optional"],
    ["Vietstock", vietstock?.available ? "RESEARCH LIVE" : vnstock?.connected ? "SIDECAR LIVE" : "RESEARCH WAIT", vietstock?.available ? "Public finance portal reachable" : vnstock?.connected ? `${vnstock.id} cache ${vnstock.cacheEntries ?? 0}` : "DataFeed contract recommended"],
  ];
  const renderMlRow = (row) => <div className="ml-routing-row" key={row.symbol}>
    <span><b>{row.symbol}</b><small>{row.market}</small></span>
    <strong>{row.ml?.confidence ?? "--"}</strong>
    <em>{formatExpectedR(row.ml?.expectedR)}</em>
    <i>{row.ml?.riskBucket ?? "--"}</i>
  </div>;
  return <div className="tab-view rail-view market-insight-view">
    <div className="view-heading">
      <div>
        <h2>Market Insight</h2>
        <p>Money-flow cockpit: khoi ngoai, tu doanh, Vietstock context, va lich su 1D/7D/28D.</p>
      </div>
      <strong>{bias}</strong>
    </div>
    <SummaryCards items={[
      ["Flow feed", Number.isFinite(enrichmentScore) ? `${enrichmentScore}/100` : "WAIT"],
      ["Foreign today", foreignFlow?.bias ?? "WAIT"],
      ["Proprietary", proprietaryFlow?.bias ?? "WAIT"],
      ["History", `${history?.totalSnapshots ?? 0} days`],
      ["Mode", "CONTEXT"],
    ]} />
    <div className="insight-separation">
      <section><span>Market Insight</span><strong>CONTEXT ONLY</strong><p>Doc dong tien va nguon research de hieu boi canh thi truong.</p></section>
      <section><span>Scanner Filter</span><strong>SEPARATE ENGINE</strong><p>Khong lay feed 24HMoney/Vietstock lam dieu kien scan hay cham diem tin hieu.</p></section>
    </div>
    <div className="flow-insight-grid">
      <FlowCard item={foreignFlow} kind="foreign" />
      <FlowCard item={proprietaryFlow} kind="proprietary" />
      <section className={`flow-card ${vietstock?.available ? "neutral" : "missing"}`}>
        <header><span>Vietstock</span><strong>{vietstock?.available ? "ONLINE" : "WAIT"}</strong></header>
        <p>{vietstock?.note ?? "Dung lam nguon doi chieu cho nganh, ban do thi truong va DataFeed sau nay."}</p>
        <div className="flow-metric-grid compact">
          <div><span>Source</span><b>{vietstock?.source ?? "vietstock-public"}</b></div>
          <div><span>Mode</span><b>Research</b></div>
        </div>
        <small>{insightEnrichment?.policy ?? "Scanner scoring khong phu thuoc vao feed enrichment."}</small>
      </section>
    </div>
    <FlowHistoryStrip history={history} />
    <div className={`model-audit ${mlStatus?.status ?? "baseline"}`}>
      <section>
        <header><span>Model audit</span><strong>{mlStatus?.status?.toUpperCase() ?? "BASELINE"}</strong></header>
        <div className="model-audit-grid">
          <div><span>Runtime</span><strong>{model?.loaderActive ? "TRAINED" : "BASELINE"}</strong><small>{mlStatus?.runtime?.probabilitySources?.join(", ") || "rule-calibrated"}</small></div>
          <div><span>Artifact</span><strong>{artifact?.modelVersion ?? "NONE"}</strong><small>{model?.path ?? "ML_MODEL_PATH empty"}</small></div>
          <div><span>Validation AUC</span><strong>{formatMetric(validation?.auc)}</strong><small>floor {artifact?.operatingPolicy?.minValidationAuc ?? "0.55"}</small></div>
          <div><span>Baseline guard</span><strong>{baselineGuard}</strong><small>logloss {formatMetric(validation?.logLoss, 3)} / {formatMetric(baseline?.logLoss, 3)}</small></div>
        </div>
      </section>
      <section>
        <header><span>Decision</span><strong>{artifact?.operatingPolicy?.productionReady ? "PROMOTABLE" : "RESEARCH ONLY"}</strong></header>
        <p>{mlStatus?.recommendation ?? "Rules-calibrated scorer is active."}</p>
        {model?.issues?.length ? <small>{model.issues.slice(0, 3).join(" · ")}</small> : <small>No blocking issue reported.</small>}
      </section>
    </div>
    <div className={`evaluation-audit ${mlEvaluation?.status ?? "missing"}`}>
      <section>
        <header><span>Latest evaluation</span><strong>{mlEvaluation?.status?.toUpperCase() ?? "MISSING"}</strong></header>
        <div className="model-audit-grid">
          <div><span>Best variant</span><strong>{bestVariant?.name ?? "NO REPORT"}</strong><small>{bestVariant ? `${bestVariant.signals} signals` : mlEvaluation?.path ?? "run evaluate"}</small></div>
          <div><span>Expectancy</span><strong>{formatExpectedR(bestVariant?.expectancyR)}</strong><small>rule {formatExpectedR(evaluationSummary?.ruleExpectancyR)}</small></div>
          <div><span>Improvement</span><strong>{formatExpectedR(evaluationSummary?.bestImprovementR)}</strong><small>{mlEvaluation?.samples?.modelMode ?? "--"}</small></div>
          <div><span>Coverage</span><strong>{mlEvaluation?.evaluatedSymbols ?? "--"}</strong><small>{mlEvaluation?.samples?.totalSignals ?? 0} signals</small></div>
        </div>
      </section>
      <section>
        <header><span>Evaluation decision</span><strong>{bestVariant ? "ROUTING FILTER" : "WAIT REPORT"}</strong></header>
        <p>{evaluationSummary?.promotionDecision ?? "Run ML ranking evaluation to publish a product report."}</p>
        <small>{mlEvaluation?.generatedAt ? `Generated ${formatDateTime(mlEvaluation.generatedAt)}` : mlEvaluation?.reason ?? "No report yet"}</small>
      </section>
    </div>
    <div className="insight-decision">
      <section>
        <header><span>Top-down thesis</span><strong>{verdict}</strong></header>
        <div className="insight-mtf">
          {mtfStages.map((stage) => <article className={`insight-stage ${insightStageClass(stage)}`} key={stage.timeframe}>
            <span>{stage.timeframe}</span>
            <b>{stage.role}</b>
            <strong>{stage.value}</strong>
            <small>{stage.detail}</small>
          </article>)}
        </div>
      </section>
      <section>
        <header><span>Today questions</span><strong>DATA GATES</strong></header>
        <div className="insight-questions">
          <div><span>Hom nay dong tien vao dau?</span><b>{foreignFlow?.available || proprietaryFlow?.available ? "FLOW FEED ONLINE" : analytics.aligned ? "Scanner alignment only" : "NO CLEAR FLOW"}</b><small>{foreignFlow?.available ? `Khoi ngoai ${foreignFlow.bias.toLowerCase()} ${formatBillion(foreignFlow.metrics?.netValueBillion)}` : "Needs sector value and breadth to graduate from scanner proxy."}</small></div>
          <div><span>Tu doanh dang lam gi?</span><b>{proprietaryFlow?.available ? proprietaryFlow.bias : "NO VERIFIED FEED"}</b><small>{proprietaryFlow?.available ? `Tong rong ${formatBillion(proprietaryFlow.metrics?.totalNetBillion)}; top mua: ${(proprietaryFlow.topNetBuy ?? []).slice(0, 3).map((row) => row.symbol).join(", ") || "--"}` : "Needs proprietary flow feed."}</small></div>
        </div>
      </section>
    </div>
    <div className="ml-routing-panel">
      <section>
        <header><span>ML routing</span><strong>{ml.modelSources?.includes("trained-artifact") ? "TRAINED ARTIFACT" : "BASELINE META"}</strong></header>
        <div className="ml-risk-strip">
          {(ml.riskBuckets ?? []).map((item) => <div className={item.bucket.toLowerCase()} key={item.bucket}><span>{item.bucket}</span><strong>{item.total}</strong></div>)}
        </div>
      </section>
      <section>
        <header><span>Strong setup</span><strong>EDGE FIRST</strong></header>
        <div className="ml-routing-list">{ml.strongSetups?.length ? ml.strongSetups.map(renderMlRow) : <div className="empty-state compact">No positive expected-R setup</div>}</div>
      </section>
      <section>
        <header><span>Watch only</span><strong>RULE VS ML</strong></header>
        <div className="ml-routing-list">{ml.watchOnly?.length ? ml.watchOnly.map(renderMlRow) : <div className="empty-state compact">No conflict now</div>}</div>
      </section>
      <section>
        <header><span>Data risk</span><strong>DO NOT PROMOTE</strong></header>
        <div className="ml-routing-list">{ml.dataRisk?.length ? ml.dataRisk.map(renderMlRow) : <div className="empty-state compact">No data-risk ML rows</div>}</div>
      </section>
    </div>
    <div className="data-table insight-market-table">
      <div className="data-row performance head"><span>Bucket</span><span>Assets</span><span>Aligned</span><span>Avg</span><span>Read</span></div>
      {analytics.markets.map((row) => {
        const state = row.aligned > row.count * 0.55 && row.average >= 60 ? "FLOW WATCH" : row.average >= 50 ? "NEUTRAL" : "WEAK";
        return <div className="data-row performance" key={row.market}><span>{row.market}</span><span>{row.count}</span><span>{row.aligned}</span><span>{row.average}</span><span>{state}</span></div>;
      })}
    </div>
    <div className="source-readiness">
      {sourceReadiness.map(([label, status, note]) => <article key={label} className={status.includes("NO") ? "missing" : status.includes("LIVE") ? "live" : "planned"}>
        <span>{label}</span>
        <strong>{status}</strong>
        <small>{note}</small>
      </article>)}
    </div>
    <div className="status-note warning">
      <strong>Data policy</strong>
      <span>Khong suy dien khoi ngoai, tu doanh, dong tien nganh hay dong gop diem VNIndex neu chua co nguon du lieu xac thuc. Vnstock chi nen la adapter nghien cuu cho den khi ro quyen du lieu.</span>
    </div>
  </div>;
}

export function AlertsView({ alerts, onDisable, onOpenSymbol, sync, copy }) {
  const armed = alerts.filter((item) => item.enabled).length;
  const confirmed = alerts.filter((item) => item.enabled && item.mode === "confirmed").length;
  const watch = alerts.filter((item) => item.enabled && item.mode === "watch").length;
  const latest = alerts[0]?.createdAt;
  return <div className="tab-view rail-view">
    <div className="view-heading operations-heading">
      <div><h2>{copy.rail.alertTitle}</h2><p>{copy.rail.alertDesc}</p></div>
      <OperationsSync sync={sync} label="Alert sync" />
    </div>
    <SummaryCards items={[["Total", alerts.length], ["Armed", armed], ["Confirmed", confirmed], ["Watch", watch], ["Latest", formatShortTime(latest)]]} />
    <div className="operations-grid">
      <section className="operations-panel">
        <header><span>Active Routing</span><strong>{armed ? "MONITORING" : "NO ARMED ALERTS"}</strong></header>
        <div className="operation-states">
          <div><Bell size={16} /><span>Confirmed policy</span><strong>ARROW+BOS+ATR+MTF</strong><small>{confirmed} armed</small></div>
          <div><WarningCircle size={16} /><span>Watch policy</span><strong>CIRCLE ONLY</strong><small>{watch} armed</small></div>
          <div><CheckCircle size={16} /><span>Delivery</span><strong>APP / TELEGRAM</strong><small>per alert channel</small></div>
        </div>
      </section>
      <section className="operations-panel">
        <header><span>New user read</span><strong>WHAT HAPPENS NEXT</strong></header>
        <p className="operations-copy">Confirmed alerts wait for executable market data and full MTF signal policy. Watch alerts track early Circle conditions only. Disabled alerts remain in the audit trail.</p>
      </section>
    </div>
    <div className="data-table operations-table">
      <div className="data-row alerts head"><span>Symbol</span><span>Policy</span><span>Channels</span><span>Created</span><span>Status</span><span>Actions</span></div>
      {alerts.length ? alerts.map((alert) => <div className={`data-row alerts ${alert.enabled ? "armed" : "disabled"}`} key={alert.id}>
        <span><b>{alert.symbol}</b><small>{alert.mode?.toUpperCase()}</small></span>
        <span>{alert.policy}</span>
        <span>{alert.channels?.join(" / ")}</span>
        <span>{formatDateTime(alert.createdAt)}</span>
        <span className={alert.enabled ? "bull" : "muted"}>{alert.enabled ? "ARMED" : "DISABLED"}</span>
        <span className="row-actions">
          <button className="icon-table-action" title={`Open ${alert.symbol} chart`} onClick={() => onOpenSymbol?.(alert.symbol)}><ChartLineUp size={14} /></button>
          <button className="icon-table-action danger" title="Disable alert" disabled={!alert.enabled} onClick={() => onDisable(alert.id)}><Prohibit size={14} /></button>
        </span>
      </div>) : <div className="empty-state">{copy.rail.noAlerts}</div>}
    </div>
  </div>;
}

export function AdminView({ plans, profile }) {
  const tiers = plans?.tiers ?? [];
  const allEntitlements = [...new Set(tiers.flatMap((tier) => tier.entitlements ?? []))].sort();
  return <div className="tab-view rail-view admin-view">
    <div className="view-heading admin-heading">
      <div>
        <h2>Admin Console</h2>
        <p>Quyền cao nhất: chỉnh chức năng, phân quyền subscription và kiểm soát rollout. Bản beta hiển thị cấu hình từ backend; production sẽ ghi vào PostgreSQL và audit log.</p>
      </div>
      <strong>{profile?.tierName ?? "Admin"}</strong>
    </div>
    <SummaryCards items={[
      ["Active tiers", tiers.length],
      ["Max users", plans?.capacity?.targetMaxUsers ?? "--"],
      ["Model", plans?.capacity?.currentModel ?? "--"],
      ["Admin", profile?.displayName ?? "--"],
    ]} />
    <div className="admin-grid">
      {tiers.map((tier) => <section className={`admin-tier ${tier.id}`} key={tier.id}>
        <header><span>{tier.name}</span><strong>{tier.capacity}</strong></header>
        <p>{tier.description}</p>
        <small>{tier.condition}</small>
        <div>{(tier.entitlements ?? []).map((item) => <b key={item}>{item.replaceAll("_", " ")}</b>)}</div>
      </section>)}
    </div>
    <div className="data-table entitlement-table">
      <div className="data-row entitlement head"><span>Entitlement</span>{tiers.map((tier) => <span key={tier.id}>{tier.id.toUpperCase()}</span>)}</div>
      {allEntitlements.map((entitlement) => <div className="data-row entitlement" key={entitlement}><span>{entitlement.replaceAll("_", " ")}</span>{tiers.map((tier) => <span className={tier.entitlements?.includes(entitlement) ? "bull" : "muted"} key={tier.id}>{tier.entitlements?.includes(entitlement) ? "ON" : "--"}</span>)}</div>)}
    </div>
  </div>;
}

export function SubscriptionView({ copy }) {
  const tiers = copy.plans.tiers;
  return <div className="tab-view rail-view subscription-view">
    <div className="view-heading subscription-heading">
      <div>
        <h2>{copy.plans.title}</h2>
        <p>{copy.plans.desc}</p>
      </div>
    </div>
    <div className="subscription-grid">
      {tiers.map((tier) => <section className={`plan-card ${tier.accent}`} key={tier.name}>
        <div className="plan-title"><span>{tier.name}</span><strong>{tier.price}</strong><small>{tier.audience}</small></div>
        <div className="plan-list"><b>{copy.plans.benefits}</b>{tier.benefits.map((item) => <p key={item}>✓ {item}</p>)}</div>
        <div className="plan-list muted-list"><b>{copy.plans.conditions}</b>{tier.limits.map((item) => <p key={item}>• {item}</p>)}</div>
        <button className="plan-cta">{tier.cta}</button>
      </section>)}
    </div>
    <div className="conversion-panel">
      <section><h3>{copy.plans.funnelTitle}</h3><p>{copy.plans.funnel}</p></section>
      <section><h3>{copy.plans.communityTitle}</h3><p>{copy.plans.zalo}: <b>{copy.plans.updateLater}</b></p><p>{copy.plans.youtube}: <b>{copy.plans.updateChannel}</b></p><p>{copy.plans.tiktok}: <b>{copy.plans.updateChannel}</b></p></section>
      <section><h3>{copy.plans.operatingTitle}</h3><p>{copy.plans.operating}</p></section>
    </div>
  </div>;
}

function providerRows(status) {
  const equity = status?.provider?.providers?.equities;
  if (!equity) return [];
  const providers = equity.providers ?? {};
  return Object.values(providers).map((provider, index) => ({
    layer: index + 1,
    id: provider.id,
    configured: provider.configured !== false,
    connected: Boolean(provider.connected),
    executable: provider.executableSeries ?? 0,
    quality: provider.quality?.status ?? "unknown",
  }));
}

export function SecurityView({ status, diagnostics, mlStatus, mlEvaluation, loading, copy }) {
  const scale = status?.scale;
  const providers = providerRows(status);
  const quoteSummary = diagnostics?.quoteSummary;
  const seriesSummary = diagnostics?.seriesSummary ?? [];
  const integrity = status?.scannerDataIntegrity;
  const auth = status?.authHardening;
  return <div className="tab-view rail-view">
    <div className="view-heading"><div><h2>{copy.rail.securityTitle}</h2><p>{copy.rail.securityDesc}</p></div></div>
    {loading ? <div className="loading-inline">{copy.rail.loadingSystem}</div> : <>
      <SummaryCards items={[
        ["System", status?.status?.toUpperCase() ?? "UNKNOWN"],
        ["Data quality", status?.provider?.quality?.status?.toUpperCase() ?? "UNKNOWN"],
        ["Synthetic data", status?.dataPolicy?.syntheticAllowed ? "ALLOWED" : "BLOCKED"],
        ["Production safe", status?.dataPolicy?.productionSafe === false ? "BLOCKED" : "YES"],
      ]} />
      <SummaryCards items={[
        ["Real data only", integrity?.realDataOnly ? "YES" : "NO"],
        ["Fixture rows", integrity?.fixtureRows ?? "--"],
        ["Scanner rows", integrity ? `${integrity.executableRows}/${integrity.totalRows}` : "--"],
        ["Unavailable", integrity?.unavailableRows ?? "--"],
      ]} />
      <SummaryCards items={[
        ["Admin TTL", auth?.adminSessionTtlSeconds ? `${Math.round(auth.adminSessionTtlSeconds / 60)}m` : "--"],
        ["Session bind", auth?.sessionBindingMode ? `${auth.sessionBindingMode}${auth.sessionBindingRequired ? " required" : ""}` : "--"],
        ["MFA", auth?.adminMfaConfigured ? "CONFIGURED" : "WAIT"],
        ["Activation limit", auth?.activationRateLimitPerMinute ? `${auth.activationRateLimitPerMinute}/min` : "--"],
      ]} />
      <SummaryCards items={[
        ["Quotes returned", quoteSummary ? `${quoteSummary.returned}/${quoteSummary.requested}` : "--"],
        ["Index quotes", quoteSummary?.indices ?? "--"],
        ["Quote sources", quoteSummary?.sources?.join(", ") || "--"],
        ["Diagnostics", diagnostics?.status?.toUpperCase() ?? "UNKNOWN"],
      ]} />
      <SummaryCards items={[
        ["VNStock sidecar", diagnostics?.researchEnrichment?.vnstock?.connected ? "LIVE" : "WAIT"],
        ["VNStock mode", diagnostics?.researchEnrichment?.vnstock?.mode ?? "--"],
        ["VNStock cache", diagnostics?.researchEnrichment?.vnstock?.cacheEntries ?? "--"],
        ["Executable", diagnostics?.researchEnrichment?.vnstock?.executable ? "YES" : "NO"],
      ]} />
      <SummaryCards items={[
        ["ML mode", mlStatus?.model?.loaderActive ? "TRAINED" : "BASELINE"],
        ["ML status", mlStatus?.status?.toUpperCase() ?? "UNKNOWN"],
        ["ML rows", mlStatus?.runtime?.rows ?? "--"],
        ["SMC confluence", mlStatus?.runtime?.smcConfluenceRows ?? "--"],
      ]} />
      <SummaryCards items={[
        ["ML eval", mlEvaluation?.status?.toUpperCase() ?? "UNKNOWN"],
        ["Eval symbols", mlEvaluation?.evaluatedSymbols ?? "--"],
        ["Eval signals", mlEvaluation?.samples?.totalSignals ?? "--"],
        ["Best filter", mlEvaluation?.summary?.bestVariants?.[0]?.name ?? "--"],
      ]} />
      {integrity?.realDataOnly === false ? <div className="status-note warning"><strong>Data integrity alert</strong><span>Scanner snapshot contains synthetic/fixture rows or failed integrity checks. Do not promote signals until this is resolved.</span></div> : null}
      <div className="data-table"><div className="data-row providers head"><span>Layer</span><span>Provider</span><span>Configured</span><span>Connected</span><span>Series</span><span>Quality</span></div>
        {providers.map((provider) => <div className="data-row providers" key={provider.id}><span>L{provider.layer}</span><span>{provider.id}</span><span>{provider.configured ? "YES" : "NO"}</span><span>{provider.connected ? "YES" : "NO"}</span><span>{provider.executable}</span><span>{provider.quality}</span></div>)}
      </div>
      <div className="data-table diagnostics-table"><div className="data-row diagnostics head"><span>Timeframe</span><span>Total</span><span>Live</span><span>Executable</span><span>Unavailable</span></div>
        {seriesSummary.map((row) => <div className="data-row diagnostics" key={row.timeframe}><span>{row.timeframe}</span><span>{row.total}</span><span>{row.live}</span><span>{row.executable}</span><span>{row.unavailable}</span></div>)}
      </div>
      {scale?.blockers?.length ? <div className="status-note warning"><strong>{copy.rail.scaleNotReady}</strong><span>{scale.blockers.join(" · ")}</span></div> : null}
    </>}
  </div>;
}

export function SettingsView({ status, readable, onReadableChange, refreshSeconds, onRefreshChange, copy }) {
  const priority = status?.provider?.providers?.equities?.priority ?? [];
  return <div className="tab-view rail-view">
    <div className="view-heading"><div><h2>{copy.rail.settingsTitle}</h2><p>{copy.rail.settingsDesc}</p></div></div>
    <div className="settings-grid">
      <section><h3>{copy.rail.interface}</h3><label><span>{copy.rail.readableTypography}</span><button className={`setting-toggle ${readable ? "active" : ""}`} onClick={() => onReadableChange(!readable)}>{readable ? "ON" : "OFF"}</button></label><label><span>{copy.rail.workspaceRefresh}</span><select value={refreshSeconds} onChange={(event) => onRefreshChange(Number(event.target.value))}><option value={15}>15 seconds</option><option value={30}>30 seconds</option><option value={60}>60 seconds</option></select></label></section>
      <section><h3>{copy.rail.vietnamPriority}</h3>{priority.map((provider, index) => <div className="provider-priority" key={provider}><b>L{index + 1}</b><span>{provider}</span></div>)}<small>{copy.rail.udfNote}</small></section>
      <section><h3>{copy.rail.runtime}</h3><div className="setting-readonly"><span>{copy.rail.calculation}</span><b>{status?.calculationVersion ?? "--"}</b></div><div className="setting-readonly"><span>{copy.rail.cacheEntries}</span><b>{status?.cache?.entries ?? 0}</b></div><div className="setting-readonly"><span>{copy.rail.serverTime}</span><b>{formatDateTime(status?.serverTime)}</b></div></section>
    </div>
  </div>;
}
