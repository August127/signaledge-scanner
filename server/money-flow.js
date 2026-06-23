const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const round = (value, digits = 2) => Number.isFinite(value) ? Number(value.toFixed(digits)) : 0;

function sma(values, index, period) {
  const start = Math.max(0, index - period + 1);
  const window = values.slice(start, index + 1).filter(Number.isFinite);
  return window.length ? window.reduce((sum, value) => sum + value, 0) / window.length : 0;
}

function emaStep(previous, value, period) {
  const multiplier = 2 / (period + 1);
  return Number.isFinite(previous) ? value * multiplier + previous * (1 - multiplier) : value;
}

function normalizeWindow(values, index, period, value) {
  const start = Math.max(0, index - period + 1);
  const window = values.slice(start, index + 1).filter(Number.isFinite);
  if (!window.length) return 50;
  const min = Math.min(...window);
  const max = Math.max(...window);
  if (Math.abs(max - min) < 1e-9) return 50;
  return clamp((value - min) / (max - min) * 100, 0, 100);
}

export function calculateMoneyFlow(rows = [], { period = 34, volumePeriod = 20 } = {}) {
  const validRows = rows
    .map((row, index) => ({
      index,
      time: Number(row.time),
      open: Number(row.open),
      high: Number(row.high),
      low: Number(row.low),
      close: Number(row.close),
      volume: Number(row.volume ?? 0),
    }))
    .filter((row) => [row.time, row.open, row.high, row.low, row.close, row.volume].every(Number.isFinite));

  const rawComposite = [];
  const rawHot = [];
  const rawBigBoy = [];
  const rawRetail = [];
  let compositeEma = null;
  let hotEma = null;
  let bigBoyEma = null;
  let retailEma = null;

  for (let index = 0; index < validRows.length; index += 1) {
    const row = validRows[index];
    const previous = validRows[index - 1] ?? row;
    const range = Math.max(row.high - row.low, Math.abs(row.close) * 0.00001, 0.00001);
    const closeLocation = clamp((row.close - row.low) / range, 0, 1);
    const signedCloseLocation = (closeLocation - 0.5) * 2;
    const priceChange = (row.close - previous.close) / Math.max(Math.abs(previous.close), 0.00001);
    const volumeAverage = Math.max(sma(validRows.map((item) => item.volume), index, volumePeriod), 1);
    const volumeSurge = clamp(row.volume / volumeAverage, 0, 4);
    const turnover = row.close * row.volume;
    const positivePressure = Math.max(0, signedCloseLocation) * volumeSurge + Math.max(0, priceChange) * 80;
    const negativePressure = Math.max(0, -signedCloseLocation) * volumeSurge + Math.max(0, -priceChange) * 80;
    const compositePressure = (positivePressure - negativePressure) * turnover;
    const hotPressure = Math.max(0, compositePressure) * clamp(volumeSurge / 1.6, 0, 2);
    const bigBoyPressure = Math.max(0, signedCloseLocation * turnover) * clamp(volumeSurge / 1.25, 0, 2);
    const retailPressure = Math.max(0, negativePressure * turnover) + Math.max(0, (1.05 - volumeSurge) * turnover * 0.08);

    compositeEma = emaStep(compositeEma, compositePressure, period);
    hotEma = emaStep(hotEma, hotPressure, Math.max(8, Math.round(period / 2)));
    bigBoyEma = emaStep(bigBoyEma, bigBoyPressure, period);
    retailEma = emaStep(retailEma, retailPressure, period);

    rawComposite.push(compositeEma);
    rawHot.push(hotEma);
    rawBigBoy.push(bigBoyEma);
    rawRetail.push(retailEma);
  }

  const points = validRows.map((row, index) => {
    const hotMoney = normalizeWindow(rawHot, index, period, rawHot[index]);
    const bigBoy = normalizeWindow(rawBigBoy, index, period, rawBigBoy[index]);
    const retail = normalizeWindow(rawRetail, index, period, rawRetail[index]);
    const net = clamp(50 + (normalizeWindow(rawComposite, index, period, rawComposite[index]) - 50), 0, 100);
    const bias = bigBoy >= 62 && hotMoney >= 58 && net >= 55
      ? "accumulation"
      : retail >= 62 && net <= 45
        ? "distribution"
        : "neutral";
    return {
      time: row.time,
      hotMoney: round(hotMoney),
      bigBoy: round(bigBoy),
      retail: round(retail),
      net: round(net),
      volumeSurge: round(row.volume / Math.max(sma(validRows.map((item) => item.volume), index, volumePeriod), 1), 3),
      bias,
    };
  });

  const latest = points.at(-1) ?? null;
  const previous = points.at(-2) ?? latest;
  const history = points.slice(-period);
  const accumulationBars = history.filter((item) => item.bias === "accumulation").length;
  const distributionBars = history.filter((item) => item.bias === "distribution").length;
  return {
    id: "mdcx-style-money-flow-v0.1",
    label: "MDCX-style Hot Money",
    source: "derived-real-ohlcv",
    executable: false,
    period,
    points,
    latest,
    summary: {
      bias: latest?.bias ?? "neutral",
      hotMoney: latest?.hotMoney ?? 0,
      bigBoy: latest?.bigBoy ?? 0,
      retail: latest?.retail ?? 0,
      net: latest?.net ?? 50,
      hotMoneyRising: latest && previous ? latest.hotMoney > previous.hotMoney : false,
      bigBoyRising: latest && previous ? latest.bigBoy > previous.bigBoy : false,
      accumulationBars,
      distributionBars,
      sampleSize: points.length,
    },
  };
}
