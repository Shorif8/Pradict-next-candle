import type { Candle, IndicatorSnapshot, PatternSummary } from '../types/trading.ts';

export interface IndicatorSeries {
  ema9: Array<number | null>;
  ema21: Array<number | null>;
  ema50: Array<number | null>;
  ema200: Array<number | null>;
  rsi14: Array<number | null>;
  macdLine: Array<number | null>;
  macdSignal: Array<number | null>;
  macdHist: Array<number | null>;
  atr14: Array<number | null>;
  bbUpper: Array<number | null>;
  bbMiddle: Array<number | null>;
  bbLower: Array<number | null>;
  volSma20: Array<number | null>;
  volumeAvailable: boolean;
}

export const FEATURE_NAMES = [
  'bodyRatioSigned',
  'upperWickRatio',
  'lowerWickRatio',
  'return1Atr',
  'return3Atr',
  'return5Atr',
  'streakSigned',
  'engulfingSignal',
  'pinBarSignal',
  'dojiFlag',
  'strongCandleSignal',
  'ema9DistAtr',
  'ema21DistAtr',
  'ema50DistAtr',
  'ema200DistAtr',
  'emaStackScore',
  'rsiNorm',
  'rsiSlope',
  'macdHistAtr',
  'macdHistSlopeAtr',
  'bbPercentB',
  'bbBandwidth',
  'distSupportAtr',
  'distResistanceAtr',
  'structureAndSweep',
] as const;

export const FEATURE_LABELS: Record<string, string> = {
  bodyRatioSigned: 'Candle Body Momentum',
  upperWickRatio: 'Upper Rejection Wick',
  lowerWickRatio: 'Lower Rejection Wick',
  return1Atr: '1-Bar Price Impulse (ATR)',
  return3Atr: '3-Bar Momentum (ATR)',
  return5Atr: '5-Bar Drift (ATR)',
  streakSigned: 'Consecutive Candle Streak',
  engulfingSignal: 'Engulfing Pattern',
  pinBarSignal: 'Pin Bar / Rejection',
  dojiFlag: 'Doji Indecision',
  strongCandleSignal: 'Strong Momentum Candle',
  ema9DistAtr: 'EMA 9 Distance',
  ema21DistAtr: 'EMA 21 Distance',
  ema50DistAtr: 'EMA 50 Distance',
  ema200DistAtr: 'EMA 200 Trend Distance',
  emaStackScore: 'EMA 9/21/50/200 Alignment',
  rsiNorm: 'RSI (14) Level',
  rsiSlope: 'RSI (14) Slope',
  macdHistAtr: 'MACD Histogram',
  macdHistSlopeAtr: 'MACD Momentum Slope',
  bbPercentB: 'Bollinger %B Position',
  bbBandwidth: 'Bollinger Volatility Width',
  distSupportAtr: 'Support Zone Proximity',
  distResistanceAtr: 'Resistance Zone Proximity',
  structureAndSweep: 'Market Structure & Liquidity Sweep',
};

function computeEMA(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function computeRSI(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    if (avgLoss === 0) {
      out[i] = 100;
    } else {
      const rs = avgGain / avgLoss;
      out[i] = 100 - 100 / (1 + rs);
    }
  }
  return out;
}

function computeATR(candles: Candle[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;

  const tr: number[] = new Array(candles.length).fill(0);
  tr[0] = candles[0].high - candles[0].low;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    tr[i] = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
  }

  let atrSum = 0;
  for (let i = 1; i <= period; i++) atrSum += tr[i];
  let atr = atrSum / period;
  out[period] = atr;

  for (let i = period + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = atr;
  }
  return out;
}

export function computeIndicatorSeries(candles: Candle[]): IndicatorSeries {
  const closes = candles.map((c) => c.close);
  const ema9 = computeEMA(closes, 9);
  const ema21 = computeEMA(closes, 21);
  const ema50 = computeEMA(closes, 50);
  const ema200 = computeEMA(closes, 200);
  const rsi14 = computeRSI(closes, 14);
  const atr14 = computeATR(candles, 14);

  // MACD (12, 26, 9)
  const ema12 = computeEMA(closes, 12);
  const ema26 = computeEMA(closes, 26);
  const macdLine: Array<number | null> = new Array(candles.length).fill(null);
  const validMacdVals: number[] = [];
  const validMacdIndices: number[] = [];

  for (let i = 0; i < candles.length; i++) {
    const e12 = ema12[i];
    const e26 = ema26[i];
    if (e12 !== null && e26 !== null) {
      const m = e12 - e26;
      macdLine[i] = m;
      validMacdVals.push(m);
      validMacdIndices.push(i);
    }
  }
  const macdSignalRaw = computeEMA(validMacdVals, 9);
  const macdSignal: Array<number | null> = new Array(candles.length).fill(null);
  const macdHist: Array<number | null> = new Array(candles.length).fill(null);
  for (let k = 0; k < validMacdIndices.length; k++) {
    const idx = validMacdIndices[k];
    const sig = macdSignalRaw[k];
    macdSignal[idx] = sig;
    if (sig !== null && macdLine[idx] !== null) {
      macdHist[idx] = macdLine[idx]! - sig;
    }
  }

  // Bollinger Bands (20, 2)
  const bbUpper: Array<number | null> = new Array(candles.length).fill(null);
  const bbMiddle: Array<number | null> = new Array(candles.length).fill(null);
  const bbLower: Array<number | null> = new Array(candles.length).fill(null);
  const bbPeriod = 20;
  for (let i = bbPeriod - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - bbPeriod + 1; j <= i; j++) sum += closes[j];
    const mean = sum / bbPeriod;
    let sq = 0;
    for (let j = i - bbPeriod + 1; j <= i; j++) {
      const d = closes[j] - mean;
      sq += d * d;
    }
    const std = Math.sqrt(sq / bbPeriod);
    bbMiddle[i] = mean;
    bbUpper[i] = mean + 2 * std;
    bbLower[i] = mean - 2 * std;
  }

  // Volume SMA 20 (only meaningful if non-zero volume exists)
  const nonZeroVol = candles.filter((c) => c.volume > 0).length;
  const volumeAvailable = nonZeroVol > Math.max(5, candles.length * 0.1);
  const volSma20: Array<number | null> = new Array(candles.length).fill(null);
  if (volumeAvailable) {
    for (let i = 19; i < candles.length; i++) {
      let s = 0;
      for (let j = i - 19; j <= i; j++) s += candles[j].volume;
      volSma20[i] = s / 20;
    }
  }

  return {
    ema9,
    ema21,
    ema50,
    ema200,
    rsi14,
    macdLine,
    macdSignal,
    macdHist,
    atr14,
    bbUpper,
    bbMiddle,
    bbLower,
    volSma20,
    volumeAvailable,
  };
}

/**
 * Strictly causal price action & pattern analyzer at bar index `i` (uses ONLY bars `<= i`).
 */
export function analyzeBarPriceAction(
  candles: Candle[],
  series: IndicatorSeries,
  i: number
): PatternSummary {
  const c = candles[i];
  const prev = i > 0 ? candles[i - 1] : c;
  const range = Math.max(c.high - c.low, 1e-9);
  const body = Math.abs(c.close - c.open);
  const bodyRatio = body / range;
  const upperWick = c.high - Math.max(c.open, c.close);
  const lowerWick = Math.min(c.open, c.close) - c.low;
  const upperWickRatio = upperWick / range;
  const lowerWickRatio = lowerWick / range;

  const isBull = c.close > c.open;
  const isBear = c.close < c.open;
  const atr = series.atr14[i] ?? range;

  const candlestickPatterns: string[] = [];

  // Doji
  if (bodyRatio <= 0.12) {
    candlestickPatterns.push('Doji Indecision');
  }

  // Strong momentum candle
  if (bodyRatio >= 0.68 && body >= atr * 0.9) {
    candlestickPatterns.push(isBull ? 'Strong Bullish Momentum' : 'Strong Bearish Momentum');
  }

  // Pin bar / rejection candles
  if (lowerWickRatio >= 0.58 && bodyRatio <= 0.28 && upperWickRatio <= 0.18) {
    candlestickPatterns.push('Bullish Pin Bar (Lower Wick Rejection)');
  } else if (upperWickRatio >= 0.58 && bodyRatio <= 0.28 && lowerWickRatio <= 0.18) {
    candlestickPatterns.push('Bearish Pin Bar (Upper Wick Rejection)');
  }

  // Engulfing
  if (i > 0) {
    const prevBull = prev.close > prev.open;
    const prevBear = prev.close < prev.open;
    if (isBull && prevBear && c.close >= prev.open && c.open <= prev.close && body > Math.abs(prev.close - prev.open)) {
      candlestickPatterns.push('Bullish Engulfing');
    } else if (
      isBear &&
      prevBull &&
      c.open >= prev.close &&
      c.close <= prev.open &&
      body > Math.abs(prev.close - prev.open)
    ) {
      candlestickPatterns.push('Bearish Engulfing');
    }
  }

  // Consecutive candle counts
  let consecutiveBullish = 0;
  let consecutiveBearish = 0;
  for (let j = i; j >= Math.max(0, i - 10); j--) {
    if (candles[j].close > candles[j].open) {
      if (consecutiveBearish > 0) break;
      consecutiveBullish++;
    } else if (candles[j].close < candles[j].open) {
      if (consecutiveBullish > 0) break;
      consecutiveBearish++;
    } else {
      break;
    }
  }

  // Causal swing highs/lows (lookback window up to i, pivot confirmed at pivotIdx <= i - 2)
  const lookbackStart = Math.max(2, i - 90);
  const swingHighs: Array<{ idx: number; price: number }> = [];
  const swingLows: Array<{ idx: number; price: number }> = [];

  for (let p = lookbackStart; p <= i - 2; p++) {
    const h = candles[p].high;
    const l = candles[p].low;
    if (h > candles[p - 1].high && h > candles[p - 2].high && h >= candles[p + 1].high && h >= candles[p + 2].high) {
      swingHighs.push({ idx: p, price: h });
    }
    if (l < candles[p - 1].low && l < candles[p - 2].low && l <= candles[p + 1].low && l <= candles[p + 2].low) {
      swingLows.push({ idx: p, price: l });
    }
  }

  // Market Structure (HH/HL vs LH/LL)
  let marketStructure: PatternSummary['marketStructure'] = 'Consolidation / Range';
  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const h1 = swingHighs[swingHighs.length - 2].price;
    const h2 = swingHighs[swingHighs.length - 1].price;
    const l1 = swingLows[swingLows.length - 2].price;
    const l2 = swingLows[swingLows.length - 1].price;
    if (h2 > h1 && l2 > l1) {
      marketStructure = 'HH/HL Uptrend';
    } else if (h2 < h1 && l2 < l1) {
      marketStructure = 'LH/LL Downtrend';
    }
  }

  // Nearest Support & Resistance from recent swings
  const supportsBelow = swingLows.map((s) => s.price).filter((p) => p <= c.close * 1.0005);
  const resistancesAbove = swingHighs.map((s) => s.price).filter((p) => p >= c.close * 0.9995);
  const nearestSupport = supportsBelow.length ? Math.max(...supportsBelow.slice(-4)) : null;
  const nearestResistance = resistancesAbove.length ? Math.min(...resistancesAbove.slice(-4)) : null;

  // Supply & Demand Zones (last impulsive candle base)
  let demandZone: { low: number; high: number } | null = null;
  let supplyZone: { low: number; high: number } | null = null;
  for (let j = i - 1; j >= Math.max(1, i - 45); j--) {
    const bar = candles[j];
    const barBody = Math.abs(bar.close - bar.open);
    if (!demandZone && bar.close > bar.open && barBody > atr * 1.35) {
      const origin = candles[j - 1];
      demandZone = { low: Math.min(origin.low, bar.low), high: Math.max(origin.open, origin.close) };
    }
    if (!supplyZone && bar.close < bar.open && barBody > atr * 1.35) {
      const origin = candles[j - 1];
      supplyZone = { low: Math.min(origin.open, origin.close), high: Math.max(origin.high, bar.high) };
    }
    if (demandZone && supplyZone) break;
  }

  // Price Action Signals: Breakouts, False Breakouts, Liquidity Sweeps, Trend Continuation/Reversal
  const priceActionSignals: string[] = [];
  if (nearestResistance !== null) {
    if (c.close > nearestResistance && prev.close <= nearestResistance) {
      priceActionSignals.push('Resistance Breakout');
    } else if (c.high > nearestResistance && c.close < nearestResistance && upperWickRatio > 0.35) {
      priceActionSignals.push('False Resistance Breakout / Liquidity Sweep High');
    } else if (Math.abs(c.high - nearestResistance) <= atr * 0.35 && isBear) {
      priceActionSignals.push('Resistance Rejection');
    }
  }

  if (nearestSupport !== null) {
    if (c.close < nearestSupport && prev.close >= nearestSupport) {
      priceActionSignals.push('Support Breakdown');
    } else if (c.low < nearestSupport && c.close > nearestSupport && lowerWickRatio > 0.35) {
      priceActionSignals.push('False Support Breakdown / Liquidity Sweep Low');
    } else if (Math.abs(c.low - nearestSupport) <= atr * 0.35 && isBull) {
      priceActionSignals.push('Support Rejection');
    }
  }

  if (demandZone && c.low <= demandZone.high && c.close >= demandZone.low && isBull) {
    priceActionSignals.push('Demand Zone Bounce');
  }
  if (supplyZone && c.high >= supplyZone.low && c.close <= supplyZone.high && isBear) {
    priceActionSignals.push('Supply Zone Rejection');
  }

  const e9 = series.ema9[i];
  const e21 = series.ema21[i];
  const e50 = series.ema50[i];
  if (e9 !== null && e21 !== null && e50 !== null) {
    if (e9 > e21 && e21 > e50 && marketStructure === 'HH/HL Uptrend') {
      priceActionSignals.push('Bullish Trend Continuation');
    } else if (e9 < e21 && e21 < e50 && marketStructure === 'LH/LL Downtrend') {
      priceActionSignals.push('Bearish Trend Continuation');
    } else if (e9 > e21 && marketStructure === 'LH/LL Downtrend') {
      priceActionSignals.push('Potential Bullish Reversal Shift');
    } else if (e9 < e21 && marketStructure === 'HH/HL Uptrend') {
      priceActionSignals.push('Potential Bearish Reversal Shift');
    }
  }

  return {
    candlestickPatterns,
    bodyRatio,
    upperWickRatio,
    lowerWickRatio,
    consecutiveBullish,
    consecutiveBearish,
    marketStructure,
    priceActionSignals,
    nearestSupport,
    nearestResistance,
    supplyZone,
    demandZone,
  };
}

/**
 * Extract normalized causal feature vector of length FEATURE_NAMES.length at bar `i`.
 */
export function extractFeatureVector(
  candles: Candle[],
  series: IndicatorSeries,
  i: number
): number[] | null {
  if (i < 55) return null;
  const c = candles[i];
  const atr = series.atr14[i];
  if (!atr || atr <= 0) return null;

  const pa = analyzeBarPriceAction(candles, series, i);
  const range = Math.max(c.high - c.low, 1e-9);
  const bodySigned = (c.close - c.open) / range;

  const ret1 = (c.close - candles[i - 1].close) / atr;
  const ret3 = (c.close - candles[i - 3].close) / atr;
  const ret5 = (c.close - candles[i - 5].close) / atr;
  const streakSigned =
    pa.consecutiveBullish > 0 ? Math.min(pa.consecutiveBullish, 5) / 5 : -Math.min(pa.consecutiveBearish, 5) / 5;

  let engulfingSignal = 0;
  if (pa.candlestickPatterns.includes('Bullish Engulfing')) engulfingSignal = 1;
  else if (pa.candlestickPatterns.includes('Bearish Engulfing')) engulfingSignal = -1;

  let pinBarSignal = 0;
  if (pa.candlestickPatterns.some((p) => p.startsWith('Bullish Pin Bar'))) pinBarSignal = 1;
  else if (pa.candlestickPatterns.some((p) => p.startsWith('Bearish Pin Bar'))) pinBarSignal = -1;

  const dojiFlag = pa.candlestickPatterns.includes('Doji Indecision') ? 1 : 0;

  let strongCandleSignal = 0;
  if (pa.candlestickPatterns.includes('Strong Bullish Momentum')) strongCandleSignal = 1;
  else if (pa.candlestickPatterns.includes('Strong Bearish Momentum')) strongCandleSignal = -1;

  const e9 = series.ema9[i] ?? c.close;
  const e21 = series.ema21[i] ?? c.close;
  const e50 = series.ema50[i] ?? c.close;
  const e200 = series.ema200[i] ?? e50;

  const ema9Dist = (c.close - e9) / atr;
  const ema21Dist = (c.close - e21) / atr;
  const ema50Dist = (c.close - e50) / atr;
  const ema200Dist = (c.close - e200) / atr;

  const emaStackScore =
    ((e9 > e21 ? 1 : -1) + (e21 > e50 ? 1 : -1) + (e50 > e200 ? 1 : -1)) / 3;

  const rsi = series.rsi14[i] ?? 50;
  const rsiPrev = series.rsi14[i - 2] ?? rsi;
  const rsiNorm = (rsi - 50) / 50;
  const rsiSlope = (rsi - rsiPrev) / 25;

  const macdHist = series.macdHist[i] ?? 0;
  const macdPrev = series.macdHist[i - 1] ?? macdHist;
  const macdHistAtr = macdHist / atr;
  const macdHistSlopeAtr = (macdHist - macdPrev) / atr;

  const bbUp = series.bbUpper[i] ?? c.close + atr;
  const bbLow = series.bbLower[i] ?? c.close - atr;
  const bbMid = series.bbMiddle[i] ?? c.close;
  const bbSpan = Math.max(bbUp - bbLow, 1e-9);
  const bbPercentB = (c.close - bbLow) / bbSpan - 0.5;
  const bbBandwidth = bbSpan / Math.max(bbMid, 1e-9);

  const distSupportAtr =
    pa.nearestSupport !== null ? Math.min(5, Math.max(-2, (c.close - pa.nearestSupport) / atr)) : 2.5;
  const distResistanceAtr =
    pa.nearestResistance !== null ? Math.min(5, Math.max(-2, (pa.nearestResistance - c.close) / atr)) : 2.5;

  let structureAndSweep =
    pa.marketStructure === 'HH/HL Uptrend' ? 0.5 : pa.marketStructure === 'LH/LL Downtrend' ? -0.5 : 0;
  if (pa.priceActionSignals.some((s) => s.includes('Liquidity Sweep Low') || s.includes('Support Rejection') || s.includes('Demand Zone'))) {
    structureAndSweep += 0.5;
  }
  if (pa.priceActionSignals.some((s) => s.includes('Liquidity Sweep High') || s.includes('Resistance Rejection') || s.includes('Supply Zone'))) {
    structureAndSweep -= 0.5;
  }

  return [
    clampFeature(bodySigned),
    clampFeature(pa.upperWickRatio),
    clampFeature(pa.lowerWickRatio),
    clampFeature(ret1, -5, 5),
    clampFeature(ret3, -6, 6),
    clampFeature(ret5, -8, 8),
    clampFeature(streakSigned),
    engulfingSignal,
    pinBarSignal,
    dojiFlag,
    strongCandleSignal,
    clampFeature(ema9Dist, -6, 6),
    clampFeature(ema21Dist, -8, 8),
    clampFeature(ema50Dist, -10, 10),
    clampFeature(ema200Dist, -14, 14),
    emaStackScore,
    clampFeature(rsiNorm),
    clampFeature(rsiSlope),
    clampFeature(macdHistAtr, -4, 4),
    clampFeature(macdHistSlopeAtr, -4, 4),
    clampFeature(bbPercentB, -1.5, 1.5),
    clampFeature(bbBandwidth, 0, 0.2),
    distSupportAtr,
    distResistanceAtr,
    clampFeature(structureAndSweep),
  ];
}

function clampFeature(v: number, min = -1.5, max = 1.5): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(max, Math.max(min, v));
}

export function getLatestIndicatorSnapshot(series: IndicatorSeries, idx: number): IndicatorSnapshot {
  const volRatio =
    series.volumeAvailable && series.volSma20[idx] && series.volSma20[idx]! > 0
      ? null // populated by caller if needed
      : null;

  return {
    ema9: series.ema9[idx] ?? null,
    ema21: series.ema21[idx] ?? null,
    ema50: series.ema50[idx] ?? null,
    ema200: series.ema200[idx] ?? null,
    rsi14: series.rsi14[idx] ?? null,
    macdLine: series.macdLine[idx] ?? null,
    macdSignal: series.macdSignal[idx] ?? null,
    macdHist: series.macdHist[idx] ?? null,
    atr14: series.atr14[idx] ?? null,
    bbUpper: series.bbUpper[idx] ?? null,
    bbMiddle: series.bbMiddle[idx] ?? null,
    bbLower: series.bbLower[idx] ?? null,
    bbPercentB: null,
    volumeRatio: volRatio,
    volumeAvailable: series.volumeAvailable,
  };
}
