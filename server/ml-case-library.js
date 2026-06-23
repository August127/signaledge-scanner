export const CASE_LIBRARY_VERSION = "real-data-case-library-v0.1";

export function classifyMlCase(analysis = {}) {
  const score = analysis.score ?? {};
  const evidence = score.evidence ?? {};
  const tags = [];
  const direction = score.direction === "bear" ? "bear" : "bull";
  const mf = analysis.moneyFlow?.summary ?? {};

  if (score.classification === "A+") tags.push("rule_a_plus");
  if (score.classification === "A") tags.push("rule_a_watch");
  if (analysis.aligned) tags.push("mtf_aligned");
  if (analysis.mtfPolicy?.monthlyFallbackToWeekly) tags.push("weekly_htf_fallback");
  if (evidence.crystal === "confirmed") tags.push("crystal_confirmed");
  if (evidence.structureAligned) tags.push("structure_aligned");
  if (analysis.orderBlock?.valid) tags.push("order_block_valid");
  if ((analysis.fairValueGaps ?? []).some((zone) => !zone.mitigatedAt && zone.direction === direction)) tags.push("fvg_unmitigated_aligned");
  if ((analysis.liquiditySweeps ?? []).some((event) => event.direction === direction)) tags.push("liquidity_sweep_aligned");
  if (mf.bias === "accumulation") tags.push("mdcx_accumulation");
  if (mf.bias === "distribution") tags.push("mdcx_distribution");
  if ((mf.hotMoney ?? 0) >= 65) tags.push("hot_money_high");
  if ((mf.bigBoy ?? 0) >= 65) tags.push("big_boy_flow_high");
  if ((mf.retail ?? 0) >= 65) tags.push("retail_pressure_high");

  return {
    version: CASE_LIBRARY_VERSION,
    tags,
    primary: tags[0] ?? "unclassified",
    mdcx: {
      bias: mf.bias ?? "neutral",
      hotMoney: mf.hotMoney ?? 0,
      bigBoy: mf.bigBoy ?? 0,
      retail: mf.retail ?? 0,
      net: mf.net ?? 50,
      source: analysis.moneyFlow?.source ?? "derived-real-ohlcv",
      executable: false,
    },
  };
}
