import type {
  BacktestResponse,
  BacktestTradeRecord,
  Candle,
  ConfusionMatrix,
  FeatureFactor,
  MarketType,
  ModelType,
  PredictionResult,
  SignalDirection,
  SignalStrength,
  ThresholdStats,
  Timeframe,
  TimeframeAnalysis,
} from '../types/trading.ts';
import { TIMEFRAME_SECONDS } from './assets.ts';
import { getLatestModelRun, saveBacktestRun, saveModelRun } from './db.ts';
import {
  analyzeBarPriceAction,
  computeIndicatorSeries,
  extractFeatureVector,
  FEATURE_LABELS,
  FEATURE_NAMES,
} from './indicators.ts';

interface LabeledSample {
  time: number;
  features: number[];
  label: 0 | 1; // 1 = next candle bullish, 0 = next candle bearish
  nextOpen: number;
  nextClose: number;
  isDoji: boolean;
}

interface LogisticModelArtifact {
  type: 'logistic';
  means: number[];
  stds: number[];
  weights: number[];
  bias: number;
  temperature: number;
  calBias: number;
}

interface TreeNode {
  featureIdx: number;
  threshold: number;
  left?: TreeNode;
  right?: TreeNode;
  leafValue?: number;
  gain?: number;
}

interface GbdtModelArtifact {
  type: 'gbdt';
  baseLogit: number;
  learningRate: number;
  trees: TreeNode[];
  temperature: number;
  calBias: number;
  featureImportance: number[];
}

type TrainedModelArtifact = LogisticModelArtifact | GbdtModelArtifact;

function sigmoid(x: number): number {
  if (x > 30) return 1;
  if (x < -30) return 0;
  return 1 / (1 + Math.exp(-x));
}

function logit(p: number): number {
  const clipped = Math.min(0.9999, Math.max(0.0001, p));
  return Math.log(clipped / (1 - clipped));
}

export function buildLabeledDataset(candles: Candle[]): LabeledSample[] {
  if (candles.length < 70) return [];
  const series = computeIndicatorSeries(candles);
  const samples: LabeledSample[] = [];

  for (let i = 55; i < candles.length - 1; i++) {
    const feat = extractFeatureVector(candles, series, i);
    if (!feat) continue;
    const next = candles[i + 1];
    const isDoji = next.close === next.open;
    const label: 0 | 1 = next.close > next.open ? 1 : 0;
    samples.push({
      time: next.time,
      features: feat,
      label,
      nextOpen: next.open,
      nextClose: next.close,
      isDoji,
    });
  }
  return samples;
}

function fitTemperatureCalibration(rawLogits: number[], labels: number[]): { temperature: number; calBias: number } {
  if (rawLogits.length < 15) return { temperature: 1, calBias: 0 };
  let temp = 1.0;
  let calBias = 0.0;
  const lr = 0.05;

  for (let iter = 0; iter < 120; iter++) {
    let gradScale = 0;
    let gradBias = 0;
    const scale = 1 / Math.max(0.4, Math.min(4.0, temp));
    for (let i = 0; i < rawLogits.length; i++) {
      const z = rawLogits[i] * scale + calBias;
      const p = sigmoid(z);
      const err = p - labels[i];
      gradScale += err * rawLogits[i];
      gradBias += err;
    }
    const n = rawLogits.length;
    const nextScale = Math.max(0.25, Math.min(2.0, scale - lr * (gradScale / n + 0.02 * (scale - 1))));
    temp = 1 / nextScale;
    calBias -= lr * (gradBias / n + 0.02 * calBias);
  }
  return { temperature: temp, calBias };
}

function trainLogisticModel(train: LabeledSample[], val: LabeledSample[]): LogisticModelArtifact {
  const dim = FEATURE_NAMES.length;
  const means = new Array(dim).fill(0);
  const stds = new Array(dim).fill(1);

  const validTrain = train.filter((s) => !s.isDoji);
  const n = Math.max(1, validTrain.length);

  for (const s of validTrain) {
    for (let j = 0; j < dim; j++) means[j] += s.features[j];
  }
  for (let j = 0; j < dim; j++) means[j] /= n;

  for (const s of validTrain) {
    for (let j = 0; j < dim; j++) {
      const d = s.features[j] - means[j];
      stds[j] += d * d;
    }
  }
  for (let j = 0; j < dim; j++) stds[j] = Math.sqrt(stds[j] / n) || 1;

  const weights = new Array(dim).fill(0);
  let bias = 0;
  const lr = 0.08;
  const l2 = 0.04;

  for (let epoch = 0; epoch < 180; epoch++) {
    const gradW = new Array(dim).fill(0);
    let gradB = 0;
    for (const s of validTrain) {
      let z = bias;
      for (let j = 0; j < dim; j++) {
        const xj = (s.features[j] - means[j]) / stds[j];
        z += weights[j] * xj;
      }
      const p = sigmoid(z);
      const err = p - s.label;
      gradB += err;
      for (let j = 0; j < dim; j++) {
        const xj = (s.features[j] - means[j]) / stds[j];
        gradW[j] += err * xj;
      }
    }
    bias -= lr * (gradB / n);
    for (let j = 0; j < dim; j++) {
      weights[j] -= lr * (gradW[j] / n + l2 * weights[j]);
    }
  }

  const valLogits = val.map((s) => {
    let z = bias;
    for (let j = 0; j < dim; j++) {
      z += weights[j] * ((s.features[j] - means[j]) / stds[j]);
    }
    return z;
  });
  const valLabels = val.map((s) => s.label);
  const cal = fitTemperatureCalibration(valLogits, valLabels);

  return {
    type: 'logistic',
    means,
    stds,
    weights,
    bias,
    temperature: cal.temperature,
    calBias: cal.calBias,
  };
}

function buildRegressionTree(
  indices: number[],
  features: number[][],
  gradients: number[],
  hessians: number[],
  depth: number,
  maxDepth: number,
  lambda: number,
  minChildWeight: number,
  featureImportance: number[]
): TreeNode {
  let gSum = 0;
  let hSum = 0;
  for (const idx of indices) {
    gSum += gradients[idx];
    hSum += hessians[idx];
  }

  const leafValue = -gSum / (hSum + lambda);
  if (depth >= maxDepth || indices.length < 16) {
    return { featureIdx: -1, threshold: 0, leafValue };
  }

  const baseScore = (gSum * gSum) / (hSum + lambda);
  let bestGain = 0;
  let bestFeat = -1;
  let bestThresh = 0;
  let bestLeft: number[] = [];
  let bestRight: number[] = [];

  const dim = FEATURE_NAMES.length;
  for (let f = 0; f < dim; f++) {
    const vals = indices.map((idx) => ({ idx, val: features[idx][f] })).sort((a, b) => a.val - b.val);
    // Test up to 10 quantile thresholds for speed and generalization
    const step = Math.max(1, Math.floor(vals.length / 10));
    let leftG = 0;
    let leftH = 0;
    let prevSplit = 0;

    for (let k = step; k < vals.length - 4; k += step) {
      for (let m = prevSplit; m < k; m++) {
        leftG += gradients[vals[m].idx];
        leftH += hessians[vals[m].idx];
      }
      prevSplit = k;
      if (vals[k].val === vals[k - 1].val) continue;

      const rightG = gSum - leftG;
      const rightH = hSum - leftH;
      if (leftH < minChildWeight || rightH < minChildWeight) continue;

      const gain = 0.5 * ((leftG * leftG) / (leftH + lambda) + (rightG * rightG) / (rightH + lambda) - baseScore);
      if (gain > bestGain) {
        bestGain = gain;
        bestFeat = f;
        bestThresh = 0.5 * (vals[k].val + vals[k - 1].val);
        bestLeft = vals.slice(0, k).map((v) => v.idx);
        bestRight = vals.slice(k).map((v) => v.idx);
      }
    }
  }

  if (bestFeat === -1 || bestGain <= 0.05) {
    return { featureIdx: -1, threshold: 0, leafValue };
  }

  featureImportance[bestFeat] += bestGain;

  return {
    featureIdx: bestFeat,
    threshold: bestThresh,
    gain: bestGain,
    left: buildRegressionTree(
      bestLeft,
      features,
      gradients,
      hessians,
      depth + 1,
      maxDepth,
      lambda,
      minChildWeight,
      featureImportance
    ),
    right: buildRegressionTree(
      bestRight,
      features,
      gradients,
      hessians,
      depth + 1,
      maxDepth,
      lambda,
      minChildWeight,
      featureImportance
    ),
  };
}

function predictTreeWithPath(node: TreeNode, x: number[], contribs: number[]): number {
  if (node.leafValue !== undefined || node.featureIdx === -1) {
    return node.leafValue ?? 0;
  }
  const goLeft = x[node.featureIdx] <= node.threshold;
  const child = goLeft ? node.left : node.right;
  if (!child) return 0;
  const val = predictTreeWithPath(child, x, contribs);
  contribs[node.featureIdx] += val * 0.5;
  return val;
}

function trainGbdtModel(train: LabeledSample[], val: LabeledSample[]): GbdtModelArtifact {
  const validTrain = train.filter((s) => !s.isDoji);
  const features = validTrain.map((s) => s.features);
  const labels = validTrain.map((s) => s.label);
  const n = validTrain.length;

  const posCount = labels.filter((l) => l === 1).length;
  const baseProb = Math.min(0.8, Math.max(0.2, posCount / Math.max(1, n)));
  const baseLogit = logit(baseProb);

  const preds = new Array(n).fill(baseLogit);
  const learningRate = 0.07;
  const nTrees = Math.min(32, Math.max(12, Math.floor(n / 18)));
  const lambda = 12;
  const minChildWeight = 3.5;
  const featureImportance = new Array(FEATURE_NAMES.length).fill(0);
  const trees: TreeNode[] = [];

  const allIndices = Array.from({ length: n }, (_, idx) => idx);

  for (let t = 0; t < nTrees; t++) {
    const gradients = new Array(n);
    const hessians = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = sigmoid(preds[i]);
      gradients[i] = p - labels[i];
      hessians[i] = Math.max(0.01, p * (1 - p));
    }

    const tree = buildRegressionTree(
      allIndices,
      features,
      gradients,
      hessians,
      0,
      2,
      lambda,
      minChildWeight,
      featureImportance
    );
    trees.push(tree);

    const dummyContribs = new Array(FEATURE_NAMES.length).fill(0);
    for (let i = 0; i < n; i++) {
      preds[i] += learningRate * predictTreeWithPath(tree, features[i], dummyContribs);
    }
  }

  const valLogits = val.map((s) => {
    let raw = baseLogit;
    const dummy = new Array(FEATURE_NAMES.length).fill(0);
    for (const tree of trees) {
      raw += learningRate * predictTreeWithPath(tree, s.features, dummy);
    }
    return raw;
  });
  const cal = fitTemperatureCalibration(valLogits, val.map((s) => s.label));

  return {
    type: 'gbdt',
    baseLogit,
    learningRate,
    trees,
    temperature: cal.temperature,
    calBias: cal.calBias,
    featureImportance,
  };
}

function predictArtifact(
  model: TrainedModelArtifact,
  x: number[]
): { bullishProb: number; logitValue: number; contributions: number[] } {
  const dim = FEATURE_NAMES.length;
  const contributions = new Array(dim).fill(0);

  if (model.type === 'logistic') {
    let z = model.bias;
    for (let j = 0; j < dim; j++) {
      const c = model.weights[j] * ((x[j] - model.means[j]) / model.stds[j]);
      contributions[j] = c;
      z += c;
    }
    const calZ = z / Math.max(0.4, model.temperature) + model.calBias;
    return { bullishProb: sigmoid(calZ), logitValue: calZ, contributions };
  }

  let raw = model.baseLogit;
  for (const tree of model.trees) {
    const stepContribs = new Array(dim).fill(0);
    const val = predictTreeWithPath(tree, x, stepContribs);
    raw += model.learningRate * val;
    for (let j = 0; j < dim; j++) {
      contributions[j] += model.learningRate * stepContribs[j];
    }
  }
  const calZ = raw / Math.max(0.4, model.temperature) + model.calBias;
  return { bullishProb: sigmoid(calZ), logitValue: calZ, contributions };
}

function getSignalStrength(confidencePct: number): SignalStrength {
  if (confidencePct >= 80) return 'Very Strong';
  if (confidencePct >= 70) return 'Strong';
  if (confidencePct >= 60) return 'Moderate';
  if (confidencePct >= 50) return 'Weak';
  return 'Neutral';
}

function computeFeatureImportanceList(
  model: TrainedModelArtifact
): Array<{ name: string; label: string; importance: number }> {
  const raw =
    model.type === 'logistic'
      ? model.weights.map((w) => Math.abs(w))
      : model.featureImportance;
  const total = raw.reduce((a, b) => a + b, 0) || 1;
  return FEATURE_NAMES.map((name, idx) => ({
    name,
    label: FEATURE_LABELS[name] || name,
    importance: Math.round((raw[idx] / total) * 1000) / 10,
  })).sort((a, b) => b.importance - a.importance);
}

export function trainAndEvaluateModel(params: {
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  modelType: ModelType;
  candles: Candle[];
  confidenceThreshold: number;
  payoutPct: number;
  forceRetrain?: boolean;
}): {
  model: TrainedModelArtifact;
  metrics: {
    accuracy: number;
    buyAccuracy: number;
    sellAccuracy: number;
    brierScore: number;
    trainCount: number;
    validationCount: number;
    testCount: number;
    confusionMatrix: ConfusionMatrix;
    featureImportance: Array<{ name: string; label: string; importance: number }>;
  };
  testSamples: LabeledSample[];
  testPredictions: Array<{ sample: LabeledSample; bullishProb: number }>;
} | null {
  const dataset = buildLabeledDataset(params.candles);
  if (dataset.length < 85) {
    return null;
  }

  // Chronological split: 60% train, 15% validation (calibration), 25% out-of-sample test
  const trainEnd = Math.floor(dataset.length * 0.6);
  const valEnd = Math.floor(dataset.length * 0.75);
  const train = dataset.slice(0, trainEnd);
  const val = dataset.slice(trainEnd, valEnd);
  const test = dataset.slice(valEnd);

  let model: TrainedModelArtifact | null = null;
  const cached = !params.forceRetrain
    ? getLatestModelRun(params.symbol, params.marketType, params.timeframe, params.modelType)
    : undefined;

  // Reuse model trained within the last 10 minutes unless forced or dataset grew significantly
  if (cached && Date.now() - cached.trained_at < 600_000 && Math.abs(cached.train_count - train.length) < 15) {
    try {
      model = JSON.parse(cached.model_json) as TrainedModelArtifact;
    } catch {
      model = null;
    }
  }

  if (!model) {
    model = params.modelType === 'gbdt' ? trainGbdtModel(train, val) : trainLogisticModel(train, val);
  }

  const testPredictions = test.map((sample) => ({
    sample,
    bullishProb: predictArtifact(model!, sample.features).bullishProb,
  }));

  let trueBull = 0;
  let falseBull = 0;
  let trueBear = 0;
  let falseBear = 0;
  let brierSum = 0;

  for (const item of testPredictions) {
    const { sample, bullishProb } = item;
    brierSum += Math.pow(bullishProb - sample.label, 2);
    if (sample.isDoji) continue;
    const predBull = bullishProb >= 0.5;
    if (predBull && sample.label === 1) trueBull++;
    else if (predBull && sample.label === 0) falseBull++;
    else if (!predBull && sample.label === 0) trueBear++;
    else if (!predBull && sample.label === 1) falseBear++;
  }

  const totalNonDoji = trueBull + falseBull + trueBear + falseBear;
  const accuracy = totalNonDoji > 0 ? ((trueBull + trueBear) / totalNonDoji) * 100 : 50;
  const buyTotal = trueBull + falseBull;
  const sellTotal = trueBear + falseBear;
  const buyAccuracy = buyTotal > 0 ? (trueBull / buyTotal) * 100 : 0;
  const sellAccuracy = sellTotal > 0 ? (trueBear / sellTotal) * 100 : 0;
  const brierScore = testPredictions.length > 0 ? brierSum / testPredictions.length : 0.25;
  const confusionMatrix: ConfusionMatrix = { trueBull, falseBull, trueBear, falseBear };
  const featureImportance = computeFeatureImportanceList(model);

  if (!cached || params.forceRetrain || Date.now() - cached.trained_at >= 600_000) {
    saveModelRun({
      symbol: params.symbol,
      marketType: params.marketType,
      timeframe: params.timeframe,
      modelType: params.modelType,
      trainCount: train.length,
      testCount: test.length,
      accuracy: Math.round(accuracy * 10) / 10,
      buyAccuracy: Math.round(buyAccuracy * 10) / 10,
      sellAccuracy: Math.round(sellAccuracy * 10) / 10,
      brierScore: Math.round(brierScore * 10000) / 10000,
      confusionJson: JSON.stringify(confusionMatrix),
      featureImportanceJson: JSON.stringify(featureImportance),
      modelJson: JSON.stringify(model),
    });
  }

  return {
    model,
    metrics: {
      accuracy: Math.round(accuracy * 10) / 10,
      buyAccuracy: Math.round(buyAccuracy * 10) / 10,
      sellAccuracy: Math.round(sellAccuracy * 10) / 10,
      brierScore: Math.round(brierScore * 10000) / 10000,
      trainCount: train.length,
      validationCount: val.length,
      testCount: test.length,
      confusionMatrix,
      featureImportance,
    },
    testSamples: test,
    testPredictions,
  };
}

export function runChronologicalBacktest(params: {
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  modelType: ModelType;
  candles: Candle[];
  confidenceThreshold: number;
  payoutPct: number;
}): BacktestResponse | null {
  const trained = trainAndEvaluateModel({
    ...params,
    forceRetrain: false,
  });
  if (!trained) return null;

  const { metrics, testPredictions } = trained;
  const stake = 100;
  const winProfit = stake * (params.payoutPct / 100);
  const breakevenWinRate = Math.round((100 / (100 + params.payoutPct)) * 1000) / 10;

  let wins = 0;
  let losses = 0;
  let draws = 0;
  let waitCount = 0;
  let buyWins = 0;
  let buyCount = 0;
  let sellWins = 0;
  let sellCount = 0;
  let pnl = 0;

  const confusion: ConfusionMatrix = { trueBull: 0, falseBull: 0, trueBear: 0, falseBear: 0 };
  const recentTrades: BacktestTradeRecord[] = [];

  for (const item of testPredictions) {
    const bullPct = Math.round(item.bullishProb * 1000) / 10;
    const bearPct = Math.round((100 - bullPct) * 10) / 10;
    const conf = Math.max(bullPct, bearPct);
    const actualDir: 'BULLISH' | 'BEARISH' | 'DOJI' = item.sample.isDoji
      ? 'DOJI'
      : item.sample.label === 1
        ? 'BULLISH'
        : 'BEARISH';

    let predicted: SignalDirection = 'WAIT';
    if (conf >= params.confidenceThreshold) {
      predicted = bullPct >= bearPct ? 'BUY' : 'SELL';
    }

    if (predicted === 'WAIT') {
      waitCount++;
      continue;
    }

    let tradePnl = 0;
    let correct: boolean | null = null;
    if (actualDir === 'DOJI') {
      draws++;
    } else if (predicted === 'BUY') {
      buyCount++;
      if (actualDir === 'BULLISH') {
        wins++;
        buyWins++;
        confusion.trueBull++;
        tradePnl = winProfit;
        correct = true;
      } else {
        losses++;
        confusion.falseBull++;
        tradePnl = -stake;
        correct = false;
      }
    } else {
      sellCount++;
      if (actualDir === 'BEARISH') {
        wins++;
        sellWins++;
        confusion.trueBear++;
        tradePnl = winProfit;
        correct = true;
      } else {
        losses++;
        confusion.falseBear++;
        tradePnl = -stake;
        correct = false;
      }
    }
    pnl += tradePnl;

    recentTrades.push({
      time: item.sample.time,
      predicted,
      actual: actualDir,
      bullishProb: bullPct,
      confidence: conf,
      correct,
      pnl: Math.round(tradePnl * 100) / 100,
      open: item.sample.nextOpen,
      close: item.sample.nextClose,
    });
  }

  const tradedSignals = wins + losses + draws;
  const resolved = wins + losses;
  const directionalAccuracy = resolved > 0 ? Math.round((wins / resolved) * 1000) / 10 : 0;
  const buyAccuracy = buyCount > 0 ? Math.round((buyWins / buyCount) * 1000) / 10 : 0;
  const sellAccuracy = sellCount > 0 ? Math.round((sellWins / sellCount) * 1000) / 10 : 0;
  const totalRisked = resolved * stake;
  const theoreticalRoi = totalRisked > 0 ? Math.round((pnl / totalRisked) * 1000) / 10 : 0;

  const thresholdBreakdown: ThresholdStats[] = [52, 55, 60, 65, 70, 75].map((th) => {
    let tw = 0;
    let tl = 0;
    let tpnl = 0;
    for (const item of testPredictions) {
      const bullPct = item.bullishProb * 100;
      const conf = Math.max(bullPct, 100 - bullPct);
      if (conf < th || item.sample.isDoji) continue;
      const predBull = bullPct >= 50;
      const win = (predBull && item.sample.label === 1) || (!predBull && item.sample.label === 0);
      if (win) {
        tw++;
        tpnl += winProfit;
      } else {
        tl++;
        tpnl -= stake;
      }
    }
    const tot = tw + tl;
    return {
      threshold: th,
      totalTrades: tot,
      wins: tw,
      losses: tl,
      accuracy: tot > 0 ? Math.round((tw / tot) * 1000) / 10 : 0,
      theoreticalPnl: Math.round(tpnl * 100) / 100,
      theoreticalRoi: tot > 0 ? Math.round((tpnl / (tot * stake)) * 1000) / 10 : 0,
    };
  });

  const response: BacktestResponse = {
    symbol: params.symbol,
    marketType: params.marketType,
    timeframe: params.timeframe,
    modelType: params.modelType,
    payoutPct: params.payoutPct,
    confidenceThreshold: params.confidenceThreshold,
    breakevenWinRate,
    trainCount: metrics.trainCount,
    validationCount: metrics.validationCount,
    testCount: metrics.testCount,
    totalSignals: testPredictions.length,
    tradedSignals,
    waitCount,
    wins,
    losses,
    draws,
    directionalAccuracy,
    buyAccuracy,
    sellAccuracy,
    buyCount,
    sellCount,
    brierScore: metrics.brierScore,
    theoreticalPnl: Math.round(pnl * 100) / 100,
    theoreticalRoi,
    confusionMatrix: confusion,
    thresholdBreakdown,
    featureImportance: metrics.featureImportance,
    recentTrades: recentTrades.slice(-60).reverse(),
    createdAt: Date.now(),
  };

  response.id = saveBacktestRun(response);
  return response;
}

export function analyzeSingleTimeframeBias(timeframe: Timeframe, candles: Candle[]): TimeframeAnalysis {
  const roleMap: Record<Timeframe, string> = {
    '15m': 'Main Market Trend',
    '5m': 'Structure & Confirmation',
    '3m': 'Short-Term Momentum',
    '1m': 'Next-Candle Trigger',
  };

  if (candles.length < 60) {
    return {
      timeframe,
      role: roleMap[timeframe],
      direction: 'NEUTRAL',
      confidence: 50,
      structure: 'Insufficient candles',
      rsi14: null,
      emaAlignment: 'Unavailable',
      summary: `Need at least 60 candles (${candles.length} loaded).`,
      available: false,
    };
  }

  const idx = candles.length - 1;
  const series = computeIndicatorSeries(candles);
  const pa = analyzeBarPriceAction(candles, series, idx);
  const c = candles[idx];
  const e9 = series.ema9[idx] ?? c.close;
  const e21 = series.ema21[idx] ?? c.close;
  const e50 = series.ema50[idx] ?? c.close;
  const rsi = series.rsi14[idx] ?? 50;
  const macdH = series.macdHist[idx] ?? 0;

  let score = 0;
  if (e9 > e21) score += 1;
  else score -= 1;
  if (e21 > e50) score += 1;
  else score -= 1;
  if (c.close > e21) score += 0.75;
  else score -= 0.75;
  if (pa.marketStructure === 'HH/HL Uptrend') score += 1.25;
  else if (pa.marketStructure === 'LH/LL Downtrend') score -= 1.25;
  if (macdH > 0) score += 0.5;
  else if (macdH < 0) score -= 0.5;
  if (rsi > 55 && rsi < 75) score += 0.5;
  else if (rsi < 45 && rsi > 25) score -= 0.5;

  const emaAlignment =
    e9 > e21 && e21 > e50
      ? 'Bullish Stack (9 > 21 > 50)'
      : e9 < e21 && e21 < e50
        ? 'Bearish Stack (9 < 21 < 50)'
        : 'Mixed / Crossing EMAs';

  const direction: TimeframeAnalysis['direction'] =
    score >= 1.25 ? 'BULLISH' : score <= -1.25 ? 'BEARISH' : 'NEUTRAL';
  const confidence = Math.min(88, Math.round((50 + Math.abs(score) * 7.5) * 10) / 10);

  const summary = `${pa.marketStructure} · ${emaAlignment} · RSI ${rsi.toFixed(1)}`;

  return {
    timeframe,
    role: roleMap[timeframe],
    direction,
    confidence,
    structure: pa.marketStructure,
    rsi14: Math.round(rsi * 10) / 10,
    emaAlignment,
    summary,
    available: true,
  };
}

export function generateNextCandlePrediction(params: {
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  candles: Candle[];
  mtfAnalyses: TimeframeAnalysis[];
  mtfEnabled: boolean;
  minConfidenceThreshold: number;
  modelType: ModelType;
  payoutPct: number;
  forceRetrain?: boolean;
}): PredictionResult {
  const tfSec = TIMEFRAME_SECONDS[params.timeframe];
  const latestCandle = params.candles[params.candles.length - 1];
  const currentCandleTime = latestCandle?.time ?? Math.floor(Date.now() / 1000 / tfSec) * tfSec;
  const targetCandleTime = currentCandleTime + tfSec;
  const currentPrice = latestCandle?.close ?? 0;

  const trained = trainAndEvaluateModel({
    symbol: params.symbol,
    marketType: params.marketType,
    timeframe: params.timeframe,
    modelType: params.modelType,
    candles: params.candles,
    confidenceThreshold: params.minConfidenceThreshold,
    payoutPct: params.payoutPct,
    forceRetrain: params.forceRetrain,
  });

  if (!trained || params.candles.length < 140) {
    return {
      symbol: params.symbol,
      marketType: params.marketType,
      timeframe: params.timeframe,
      currentCandleTime,
      targetCandleTime,
      currentPrice,
      direction: 'WAIT',
      bullishProb: 50,
      bearishProb: 50,
      confidence: 50,
      strength: 'Neutral',
      entryTiming: 'Stand aside until sufficient historical bars accumulate',
      reason: `Insufficient historical candles (${params.candles.length} bars) to calibrate ML classifier without leakage.`,
      reasons: [`Loaded ${params.candles.length} candles; minimum 140 bars required for chronological train/val/test split.`],
      factors: [],
      mtfEnabled: params.mtfEnabled,
      mtfAlignment: 'Insufficient Data',
      thresholdUsed: params.minConfidenceThreshold,
      modelType: params.modelType,
      modelAccuracy: null,
      sampleCount: params.candles.length,
      generatedAt: Date.now(),
      insufficientData: true,
    };
  }

  const series = computeIndicatorSeries(params.candles);
  const lastIdx = params.candles.length - 1;
  const liveFeatures = extractFeatureVector(params.candles, series, lastIdx);
  const pa = analyzeBarPriceAction(params.candles, series, lastIdx);

  if (!liveFeatures) {
    return {
      symbol: params.symbol,
      marketType: params.marketType,
      timeframe: params.timeframe,
      currentCandleTime,
      targetCandleTime,
      currentPrice,
      direction: 'WAIT',
      bullishProb: 50,
      bearishProb: 50,
      confidence: 50,
      strength: 'Neutral',
      entryTiming: 'Stand aside',
      reason: 'Current indicator window incomplete; waiting for valid ATR/EMA values.',
      reasons: ['Indicator warm-up incomplete.'],
      factors: [],
      mtfEnabled: params.mtfEnabled,
      mtfAlignment: 'Warm-up',
      thresholdUsed: params.minConfidenceThreshold,
      modelType: params.modelType,
      modelAccuracy: trained.metrics.accuracy,
      sampleCount: params.candles.length,
      generatedAt: Date.now(),
      insufficientData: true,
    };
  }

  const pred = predictArtifact(trained.model, liveFeatures);
  let adjustedLogit = pred.logitValue;

  // Higher-timeframe alignment check
  const tf15 = params.mtfAnalyses.find((a) => a.timeframe === '15m');
  const tf5 = params.mtfAnalyses.find((a) => a.timeframe === '5m');
  const tf3 = params.mtfAnalyses.find((a) => a.timeframe === '3m');

  let htfBias = 0;
  if (tf15?.available) htfBias += tf15.direction === 'BULLISH' ? 1 : tf15.direction === 'BEARISH' ? -1 : 0;
  if (tf5?.available) htfBias += tf5.direction === 'BULLISH' ? 1 : tf5.direction === 'BEARISH' ? -1 : 0;
  if (tf3?.available) htfBias += tf3.direction === 'BULLISH' ? 0.5 : tf3.direction === 'BEARISH' ? -0.5 : 0;

  let mtfAlignment = 'Single-Timeframe Mode';
  if (params.mtfEnabled) {
    const modelBull = pred.bullishProb >= 0.5;
    if (htfBias >= 1.5 && modelBull) {
      adjustedLogit += 0.14;
      mtfAlignment = 'Aligned Bullish (15m/5m Confirm)';
    } else if (htfBias <= -1.5 && !modelBull) {
      adjustedLogit -= 0.14;
      mtfAlignment = 'Aligned Bearish (15m/5m Confirm)';
    } else if ((htfBias >= 1.5 && !modelBull) || (htfBias <= -1.5 && modelBull)) {
      // Counter-trend conflict: pull probability back toward 50%
      adjustedLogit *= 0.45;
      mtfAlignment = 'Counter-Trend Conflict (HTF Opposes Signal)';
    } else {
      mtfAlignment = 'Mixed Higher-Timeframe Structure';
    }
  }

  const finalBullProb = Math.round(sigmoid(adjustedLogit) * 1000) / 10;
  const finalBearProb = Math.round((100 - finalBullProb) * 10) / 10;
  const confidence = Math.max(finalBullProb, finalBearProb);
  const strength = getSignalStrength(confidence);

  let direction: SignalDirection = 'WAIT';
  if (confidence >= params.minConfidenceThreshold) {
    direction = finalBullProb >= finalBearProb ? 'BUY' : 'SELL';
  }

  // Build explainable feature factors
  const factors: FeatureFactor[] = FEATURE_NAMES.map((name, idx) => ({
    name,
    label: FEATURE_LABELS[name] || name,
    impact: Math.round(pred.contributions[idx] * 1000) / 1000,
    valueDisplay: liveFeatures[idx].toFixed(2),
  }))
    .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact))
    .slice(0, 6);

  const reasons: string[] = [];
  for (const p of pa.candlestickPatterns.slice(0, 2)) reasons.push(p);
  for (const s of pa.priceActionSignals.slice(0, 2)) reasons.push(s);
  if (params.mtfEnabled) reasons.push(mtfAlignment);
  if (factors.length > 0) {
    const top = factors[0];
    reasons.push(
      `Top ML driver: ${top.label} (${top.impact >= 0 ? 'Bullish' : 'Bearish'} weight)`
    );
  }
  if (direction === 'WAIT') {
    reasons.unshift(
      `Confidence ${confidence.toFixed(1)}% is below ${params.minConfidenceThreshold}% threshold — market edge unclear.`
    );
  }

  const entryTiming =
    direction === 'WAIT'
      ? 'No trade recommended — wait for next candle setup'
      : `Prepare ${direction === 'BUY' ? 'CALL / BUY' : 'PUT / SELL'} entry at next candle open`;

  return {
    symbol: params.symbol,
    marketType: params.marketType,
    timeframe: params.timeframe,
    currentCandleTime,
    targetCandleTime,
    currentPrice,
    direction,
    bullishProb: finalBullProb,
    bearishProb: finalBearProb,
    confidence,
    strength,
    entryTiming,
    reason: reasons.slice(0, 3).join(' · '),
    reasons,
    factors,
    mtfEnabled: params.mtfEnabled,
    mtfAlignment,
    thresholdUsed: params.minConfidenceThreshold,
    modelType: params.modelType,
    modelAccuracy: trained.metrics.accuracy,
    sampleCount: params.candles.length,
    generatedAt: Date.now(),
  };
}
