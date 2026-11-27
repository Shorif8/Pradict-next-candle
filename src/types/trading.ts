export type MarketType = 'FOREX' | 'OTC';
export type Timeframe = '1m' | '3m' | '5m' | '15m';
export type SignalDirection = 'BUY' | 'SELL' | 'WAIT';
export type SignalStrength = 'Weak' | 'Moderate' | 'Strong' | 'Very Strong' | 'Neutral';
export type ModelType = 'gbdt' | 'logistic';
export type ForexProviderId = 'yahoo' | 'twelvedata' | 'finnhub';
export type OtcProviderId = 'deriv' | 'custom_otc';

export interface AssetConfig {
  id: string;
  label: string;
  marketType: MarketType;
  category: string;
  pipPrecision: number;
  providerSymbol: {
    yahoo?: string;
    twelvedata?: string;
    finnhub?: string;
    deriv?: string;
    custom_otc?: string;
  };
  description: string;
}

export interface Candle {
  time: number; // Unix seconds (aligned to timeframe boundary)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MarketFeedResult {
  available: boolean;
  provider: string;
  marketStatus: 'OPEN' | 'CLOSED' | 'DELAYED' | 'UNAVAILABLE';
  statusMessage: string;
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  currentPrice: number | null;
  volumeAvailable: boolean;
  candles: Candle[];
  error?: string;
  lastUpdated: number;
}

export interface IndicatorSnapshot {
  ema9: number | null;
  ema21: number | null;
  ema50: number | null;
  ema200: number | null;
  rsi14: number | null;
  macdLine: number | null;
  macdSignal: number | null;
  macdHist: number | null;
  atr14: number | null;
  bbUpper: number | null;
  bbMiddle: number | null;
  bbLower: number | null;
  bbPercentB: number | null;
  volumeRatio: number | null;
  volumeAvailable: boolean;
}

export interface PatternSummary {
  candlestickPatterns: string[];
  bodyRatio: number;
  upperWickRatio: number;
  lowerWickRatio: number;
  consecutiveBullish: number;
  consecutiveBearish: number;
  marketStructure: 'HH/HL Uptrend' | 'LH/LL Downtrend' | 'Consolidation / Range';
  priceActionSignals: string[];
  nearestSupport: number | null;
  nearestResistance: number | null;
  supplyZone: { low: number; high: number } | null;
  demandZone: { low: number; high: number } | null;
}

export interface FeatureFactor {
  name: string;
  label: string;
  impact: number; // positive = bullish logit contribution, negative = bearish
  valueDisplay: string;
}

export interface TimeframeAnalysis {
  timeframe: Timeframe;
  role: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  confidence: number;
  structure: string;
  rsi14: number | null;
  emaAlignment: string;
  summary: string;
  available: boolean;
}

export interface PredictionResult {
  id?: number;
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  currentCandleTime: number;
  targetCandleTime: number;
  currentPrice: number;
  direction: SignalDirection;
  bullishProb: number; // 0-100
  bearishProb: number; // 0-100
  confidence: number; // max(bull, bear) 0-100
  strength: SignalStrength;
  entryTiming: string;
  reason: string;
  reasons: string[];
  factors: FeatureFactor[];
  mtfEnabled: boolean;
  mtfAlignment: string;
  thresholdUsed: number;
  modelType: ModelType;
  modelAccuracy: number | null;
  sampleCount: number;
  generatedAt: number;
  insufficientData?: boolean;
}

export interface PredictionRecord {
  id: number;
  symbol: string;
  market_type: MarketType;
  timeframe: Timeframe;
  target_candle_time: number;
  generated_at: number;
  current_candle_time: number;
  current_price: number;
  direction: SignalDirection;
  bullish_prob: number;
  bearish_prob: number;
  confidence: number;
  strength: SignalStrength;
  reason: string;
  mtf_alignment: string;
  threshold_used: number;
  status: 'PENDING' | 'EVALUATED';
  actual_direction: 'BULLISH' | 'BEARISH' | 'DOJI' | null;
  actual_open: number | null;
  actual_close: number | null;
  outcome: 'WIN' | 'LOSS' | 'DRAW' | 'SKIPPED' | null;
  evaluated_at: number | null;
}

export interface ConfusionMatrix {
  trueBull: number;
  falseBull: number;
  trueBear: number;
  falseBear: number;
}

export interface ThresholdStats {
  threshold: number;
  totalTrades: number;
  wins: number;
  losses: number;
  accuracy: number;
  theoreticalPnl: number;
  theoreticalRoi: number;
}

export interface BacktestTradeRecord {
  time: number;
  predicted: SignalDirection;
  actual: 'BULLISH' | 'BEARISH' | 'DOJI';
  bullishProb: number;
  confidence: number;
  correct: boolean | null;
  pnl: number;
  open: number;
  close: number;
}

export interface BacktestResponse {
  id?: number;
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  modelType: ModelType;
  payoutPct: number;
  confidenceThreshold: number;
  breakevenWinRate: number;
  trainCount: number;
  validationCount: number;
  testCount: number;
  totalSignals: number;
  tradedSignals: number;
  waitCount: number;
  wins: number;
  losses: number;
  draws: number;
  directionalAccuracy: number; // % of traded signals matching next candle direction
  buyAccuracy: number;
  sellAccuracy: number;
  buyCount: number;
  sellCount: number;
  brierScore: number;
  theoreticalPnl: number; // assuming $100 stake per trade
  theoreticalRoi: number; // %
  confusionMatrix: ConfusionMatrix;
  thresholdBreakdown: ThresholdStats[];
  featureImportance: Array<{ name: string; label: string; importance: number }>;
  recentTrades: BacktestTradeRecord[];
  createdAt: number;
}

export interface AppSettings {
  minConfidenceThreshold: number; // e.g., 60
  payoutPct: number; // e.g., 85
  mtfEnabled: boolean;
  modelType: ModelType;
  forexProvider: ForexProviderId;
  otcProvider: OtcProviderId;
  autoRefreshSec: number;
}

export interface ProviderStatus {
  forexProvider: ForexProviderId;
  otcProvider: OtcProviderId;
  configuredKeys: {
    twelveData: boolean;
    finnhub: boolean;
    derivAppId: boolean;
    customOtcUrl: boolean;
    customOtcKey: boolean;
  };
}
