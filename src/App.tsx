import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Moon,
  RefreshCw,
  Sun,
} from 'lucide-react';
import { BacktestView } from './components/BacktestView.tsx';
import { CandlestickChart, type SeriesOverlayData } from './components/CandlestickChart.tsx';
import { HistoryView } from './components/HistoryView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { SignalCard } from './components/SignalCard.tsx';
import type {
  AppSettings,
  AssetConfig,
  ConfusionMatrix,
  IndicatorSnapshot,
  MarketFeedResult,
  MarketType,
  PatternSummary,
  PredictionResult,
  ProviderStatus,
  Timeframe,
  TimeframeAnalysis,
} from './types/trading.ts';

type ActiveTab = 'scanner' | 'backtest' | 'history' | 'settings';

interface ModelMetricsPayload {
  accuracy: number;
  buyAccuracy: number;
  sellAccuracy: number;
  brierScore: number;
  trainCount: number;
  validationCount: number;
  testCount: number;
  confusionMatrix: ConfusionMatrix;
  featureImportance: Array<{ name: string; label: string; importance: number }>;
}

interface ScanPayload {
  feed: MarketFeedResult & { totalStoredCandles?: number };
  indicators: IndicatorSnapshot | null;
  seriesOverlay: SeriesOverlayData | null;
  patterns: PatternSummary | null;
  mtfAnalyses: TimeframeAnalysis[];
  prediction: PredictionResult | null;
  modelMetrics: ModelMetricsPayload | null;
  predictionStats: {
    totalEvaluated: number;
    wins: number;
    losses: number;
    draws: number;
    skipped: number;
    winRate: number;
  };
  settings: AppSettings;
}

const TF_SEC: Record<Timeframe, number> = {
  '1m': 60,
  '3m': 180,
  '5m': 300,
  '15m': 900,
};

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export default function App() {
  const [darkMode, setDarkMode] = useState(true);
  const [activeTab, setActiveTab] = useState<ActiveTab>('scanner');

  const [assets, setAssets] = useState<AssetConfig[]>([]);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus>({
    forexProvider: 'yahoo',
    otcProvider: 'deriv',
    configuredKeys: {
      twelveData: false,
      finnhub: false,
      derivAppId: true,
      customOtcUrl: false,
      customOtcKey: false,
    },
  });

  const [marketType, setMarketType] = useState<MarketType>('FOREX');
  const [symbol, setSymbol] = useState('EUR/USD');
  const [timeframe, setTimeframe] = useState<Timeframe>('1m');

  const [settings, setSettings] = useState<AppSettings>({
    minConfidenceThreshold: 60,
    payoutPct: 85,
    mtfEnabled: true,
    modelType: 'gbdt',
    forexProvider: 'yahoo',
    otcProvider: 'deriv',
    autoRefreshSec: 15,
  });

  const [scanData, setScanData] = useState<ScanPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [retraining, setRetraining] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [assetsRes, settingsRes] = await Promise.all([
          fetch('/api/assets'),
          fetch('/api/settings'),
        ]);
        if (assetsRes.ok) {
          const aj = (await assetsRes.json()) as { assets: AssetConfig[]; providerStatus: ProviderStatus };
          setAssets(aj.assets);
          setProviderStatus(aj.providerStatus);
        }
        if (settingsRes.ok) {
          const sj = (await settingsRes.json()) as { settings: AppSettings; providerStatus: ProviderStatus };
          setSettings(sj.settings);
          setProviderStatus(sj.providerStatus);
        }
      } catch {
        // handled on scan
      }
    })();
  }, []);

  const marketAssets = useMemo(
    () => assets.filter((a) => a.marketType === marketType),
    [assets, marketType]
  );

  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === symbol && a.marketType === marketType),
    [assets, symbol, marketType]
  );

  const pipPrecision = selectedAsset?.pipPrecision ?? 5;

  const runScan = useCallback(
    async (opts?: { retrain?: boolean; silent?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      if (opts?.retrain) setRetraining(true);
      setErrorMsg(null);
      try {
        const qs = new URLSearchParams({
          symbol,
          marketType,
          timeframe,
          retrain: opts?.retrain ? 'true' : 'false',
        });
        const resp = await fetch(`/api/scan?${qs.toString()}`);
        const json = (await resp.json()) as ScanPayload & { error?: string };
        if (!resp.ok) {
          setErrorMsg(json.error || 'Failed to scan market feed');
        } else {
          setScanData(json);
          if (json.settings) setSettings(json.settings);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Network error loading market feed');
      } finally {
        setLoading(false);
        setRetraining(false);
      }
    },
    [symbol, marketType, timeframe]
  );

  useEffect(() => {
    runScan();
  }, [runScan]);

  // Auto-refresh interval when on live scanner tab
  useEffect(() => {
    if (activeTab !== 'scanner') return;
    const ms = Math.max(5, settings.autoRefreshSec) * 1000;
    const id = setInterval(() => {
      runScan({ silent: true });
    }, ms);
    return () => clearInterval(id);
  }, [activeTab, settings.autoRefreshSec, runScan]);

  const handleMarketTypeSwitch = (nextMarket: MarketType) => {
    setMarketType(nextMarket);
    const first = assets.find((a) => a.marketType === nextMarket);
    if (first) setSymbol(first.id);
  };

  const handleSaveSettings = async (partial: Partial<AppSettings>) => {
    const resp = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(partial),
    });
    if (resp.ok) {
      const json = (await resp.json()) as { settings: AppSettings; providerStatus: ProviderStatus };
      setSettings(json.settings);
      setProviderStatus(json.providerStatus);
      runScan({ silent: true });
    }
  };

  const tfDuration = TF_SEC[timeframe];
  const remainingSec = tfDuration - (nowSec % tfDuration);
  const countdownLabel = formatCountdown(remainingSec);

  const feed = scanData?.feed;
  const indicators = scanData?.indicators;
  const patterns = scanData?.patterns;
  const prediction = scanData?.prediction ?? null;
  const modelMetrics = scanData?.modelMetrics;

  const statusText =
    feed?.marketStatus === 'OPEN'
      ? 'Market Open'
      : feed?.marketStatus === 'CLOSED'
        ? 'Market Closed'
        : feed?.marketStatus === 'DELAYED'
          ? 'Feed Delayed'
          : 'Unavailable';

  const statusColor =
    feed?.marketStatus === 'OPEN'
      ? 'text-emerald-600 dark:text-emerald-400'
      : feed?.marketStatus === 'CLOSED'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-rose-600 dark:text-rose-400';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 transition-colors">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800/90 bg-white/95 dark:bg-[#0B0F17]/95 backdrop-blur">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('scanner')}
            className="text-lg font-bold font-display tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            ApexCandle
          </button>

          {/* Zone 2: Concise single-line Navigation Links */}
          <nav className="flex items-center gap-6 overflow-x-auto text-sm font-medium">
            {(
              [
                ['scanner', 'Live Scanner'],
                ['backtest', 'Backtesting'],
                ['history', 'Signal History'],
                ['settings', 'Settings'],
              ] as Array<[ActiveTab, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`py-5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === key
                    ? 'border-emerald-600 text-slate-900 dark:text-white'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => runScan({ retrain: true })}
              disabled={retraining || marketType === 'OTC' && feed?.available === false}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${retraining ? 'animate-spin' : ''}`} />
              <span>{retraining ? 'Retraining...' : 'Retrain Model'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 space-y-6">
        {activeTab === 'scanner' && (
          <>
            {/* Scanner Controls Toolbar */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] px-4 py-3 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                {/* Market Type Segmented Control */}
                <div className="flex items-center p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  {(['FOREX', 'OTC'] as MarketType[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => handleMarketTypeSwitch(m)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        marketType === m
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {m === 'FOREX' ? 'Forex' : 'OTC'}
                    </button>
                  ))}
                </div>

                {/* Asset Selector */}
                <select
                  aria-label="Trading Asset"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value)}
                  className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-medium text-slate-900 dark:text-slate-100"
                >
                  {marketAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label} ({a.category})
                    </option>
                  ))}
                </select>

                {/* Timeframe Selector */}
                <div className="flex items-center p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  {(['1m', '3m', '5m', '15m'] as Timeframe[]).map((tf) => (
                    <button
                      key={tf}
                      type="button"
                      onClick={() => setTimeframe(tf)}
                      className={`px-3 py-1.5 rounded-md text-xs font-mono font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        timeframe === tf
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {tf}
                    </button>
                  ))}
                </div>

                {/* Multi-Timeframe Mode Toggle */}
                <button
                  type="button"
                  onClick={() => handleSaveSettings({ mtfEnabled: !settings.mtfEnabled })}
                  className={`h-9 px-3 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    settings.mtfEnabled
                      ? 'border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  MTF Confirm: {settings.mtfEnabled ? 'On' : 'Off'}
                </button>
              </div>

              {/* Right Telemetry Strip */}
              <div className="flex flex-wrap items-center gap-4 text-xs">
                {feed?.currentPrice !== null && feed?.currentPrice !== undefined && (
                  <div className="font-mono tabular-nums">
                    <span className="text-slate-500 dark:text-slate-400 mr-1.5">Price</span>
                    <span className="text-sm font-bold text-slate-900 dark:text-white">
                      {feed.currentPrice.toFixed(pipPrecision)}
                    </span>
                  </div>
                )}

                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">|</span>

                <div className="font-mono tabular-nums">
                  <span className="text-slate-500 dark:text-slate-400 mr-1.5">Next Candle</span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{countdownLabel}</span>
                </div>

                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">|</span>

                <div className="flex items-center gap-2">
                  <span className={`font-medium ${statusColor}`}>{statusText}</span>
                  {feed?.provider && (
                    <span className="text-slate-400 dark:text-slate-500 hidden sm:inline">
                      · {feed.provider}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => runScan()}
                  disabled={loading}
                  aria-label="Refresh Market Data"
                  className="h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() => setDarkMode((d) => !d)}
                  aria-label="Toggle Light/Dark Theme"
                  className="h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {errorMsg && (
              <div className="border border-rose-500/40 bg-rose-500/10 rounded-xl p-4 text-sm text-rose-700 dark:text-rose-300 flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Market Data Error</div>
                  <p className="mt-0.5">{errorMsg}</p>
                </div>
              </div>
            )}

            {/* Main 12-Column Workspace */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left 8 Columns: Chart + MTF + Indicators & Price Action */}
              <div className="lg:col-span-8 space-y-6">
                {feed && !feed.available ? (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-8 space-y-4">
                    <div className="flex items-start gap-3">
                      <AlertTriangle className="w-6 h-6 text-amber-500 shrink-0 mt-0.5" />
                      <div>
                        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                          {feed.symbol} ({feed.marketType}) Data Feed Unavailable
                        </h2>
                        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                          {feed.error || feed.statusMessage}
                        </p>
                      </div>
                    </div>
                    <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {feed.marketType === 'OTC'
                          ? 'Strict policy: Regular Forex market prices are never substituted for broker-specific OTC candles.'
                          : 'Tip: Select Twelve Data or Finnhub in Settings if public Yahoo Finance rate limits occur on shared servers.'}
                      </p>
                      <button
                        type="button"
                        onClick={() => setActiveTab('settings')}
                        className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Configure Data Providers
                      </button>
                    </div>
                  </div>
                ) : (
                  <CandlestickChart
                    candles={feed?.candles ?? []}
                    overlay={scanData?.seriesOverlay ?? null}
                    patterns={patterns ?? null}
                    pipPrecision={pipPrecision}
                    darkMode={darkMode}
                    symbol={symbol}
                    timeframe={timeframe}
                  />
                )}

                {/* Multi-Timeframe Analysis Panel */}
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200 dark:border-slate-800">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Multi-Timeframe Structure & Momentum
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {settings.mtfEnabled
                          ? 'Confirmation Active: 15m main trend and 5m structure validate the entry signal.'
                          : 'Single-Timeframe Mode: Analyzing selected timeframe independently.'}
                      </p>
                    </div>
                    <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      {prediction?.mtfAlignment ?? 'Analyzing...'}
                    </span>
                  </div>

                  <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                    {(scanData?.mtfAnalyses ?? []).map((tf) => {
                      const dirColor =
                        tf.direction === 'BULLISH'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : tf.direction === 'BEARISH'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-500 dark:text-slate-400';
                      return (
                        <div
                          key={tf.timeframe}
                          className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800/90 bg-slate-50/60 dark:bg-slate-900/50 space-y-1.5"
                        >
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-mono font-bold text-slate-900 dark:text-white">
                              {tf.timeframe}
                            </span>
                            <span className={`font-semibold ${dirColor}`}>{tf.direction}</span>
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">{tf.role}</div>
                          <div className="text-xs text-slate-700 dark:text-slate-300 pt-1 leading-snug">
                            {tf.summary}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Technical Indicators & Price Action Breakdown */}
                {indicators && patterns && (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5 grid grid-cols-1 md:grid-cols-2 gap-6">
                    {/* Technical Indicators */}
                    <div className="space-y-3">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Calculated Technical Indicators ({timeframe})
                      </h3>
                      <div className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                        <MetricRow label="EMA 9 / EMA 21" value={`${indicators.ema9?.toFixed(pipPrecision) ?? '—'} / ${indicators.ema21?.toFixed(pipPrecision) ?? '—'}`} />
                        <MetricRow label="EMA 50 / EMA 200" value={`${indicators.ema50?.toFixed(pipPrecision) ?? '—'} / ${indicators.ema200?.toFixed(pipPrecision) ?? '—'}`} />
                        <MetricRow
                          label="RSI (14)"
                          value={indicators.rsi14 !== null ? indicators.rsi14.toFixed(2) : '—'}
                          highlight={
                            indicators.rsi14 !== null
                              ? indicators.rsi14 >= 70
                                ? 'bear'
                                : indicators.rsi14 <= 30
                                  ? 'bull'
                                  : undefined
                              : undefined
                          }
                        />
                        <MetricRow
                          label="MACD Histogram"
                          value={indicators.macdHist !== null ? indicators.macdHist.toFixed(pipPrecision + 1) : '—'}
                          highlight={
                            indicators.macdHist !== null
                              ? indicators.macdHist > 0
                                ? 'bull'
                                : 'bear'
                              : undefined
                          }
                        />
                        <MetricRow
                          label="ATR (14) Volatility"
                          value={indicators.atr14 !== null ? indicators.atr14.toFixed(pipPrecision) : '—'}
                        />
                        <MetricRow
                          label="Bollinger %B"
                          value={indicators.bbPercentB !== null ? `${indicators.bbPercentB.toFixed(1)}%` : '—'}
                        />
                        <MetricRow
                          label="Volume Feed"
                          value={
                            indicators.volumeAvailable && indicators.volumeRatio !== null
                              ? `${indicators.volumeRatio.toFixed(2)}x SMA20`
                              : 'Not supplied by FX feed'
                          }
                        />
                      </div>
                    </div>

                    {/* Candlestick Patterns & Price Action */}
                    <div className="space-y-3 md:border-l md:border-slate-200 dark:md:border-slate-800 md:pl-6">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Candlestick Patterns & Price Action
                      </h3>
                      <div className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                        <MetricRow label="Market Structure" value={patterns.marketStructure} />
                        <MetricRow
                          label="Candle Body / Wicks"
                          value={`Body ${(patterns.bodyRatio * 100).toFixed(0)}% · Upper ${(patterns.upperWickRatio * 100).toFixed(0)}% · Lower ${(patterns.lowerWickRatio * 100).toFixed(0)}%`}
                        />
                        <MetricRow
                          label="Consecutive Streak"
                          value={
                            patterns.consecutiveBullish > 0
                              ? `${patterns.consecutiveBullish} Bullish`
                              : patterns.consecutiveBearish > 0
                                ? `${patterns.consecutiveBearish} Bearish`
                                : 'Neutral / Doji'
                          }
                        />
                        <MetricRow
                          label="Nearest Support / Res"
                          value={`${patterns.nearestSupport?.toFixed(pipPrecision) ?? '—'} / ${patterns.nearestResistance?.toFixed(pipPrecision) ?? '—'}`}
                        />
                        <MetricRow
                          label="Candlestick Patterns"
                          value={
                            patterns.candlestickPatterns.length
                              ? patterns.candlestickPatterns.join(', ')
                              : 'No classic reversal pattern on latest bar'
                          }
                        />
                        <MetricRow
                          label="Price Action Events"
                          value={
                            patterns.priceActionSignals.length
                              ? patterns.priceActionSignals.join(', ')
                              : 'Inside range structure'
                          }
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Right 4 Columns: Primary Signal Card + AI Feature Attribution & Model Performance */}
              <div className="lg:col-span-4 space-y-6">
                <SignalCard
                  prediction={prediction}
                  pipPrecision={pipPrecision}
                  countdownLabel={countdownLabel}
                  marketStatus={feed?.marketStatus ?? 'UNAVAILABLE'}
                  threshold={settings.minConfidenceThreshold}
                  onThresholdChange={(next) => handleSaveSettings({ minConfidenceThreshold: next })}
                  loading={loading}
                />

                {/* AI Model Attribution & Verified Out-of-Sample Stats */}
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5 space-y-5">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      AI Prediction Breakdown
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Model: {settings.modelType === 'gbdt' ? 'Calibrated Gradient Boosted Trees' : 'L2 Logistic Regression'}
                    </p>
                  </div>

                  {prediction && prediction.factors.length > 0 ? (
                    <div className="space-y-2.5">
                      <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Top Feature Contributions (Current Candle)
                      </div>
                      {prediction.factors.map((f) => {
                        const bull = f.impact >= 0;
                        const barWidth = Math.min(100, Math.max(8, Math.abs(f.impact) * 140));
                        return (
                          <div key={f.name} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-slate-700 dark:text-slate-300 truncate pr-2">
                                {f.label}
                              </span>
                              <span
                                className={`font-mono tabular-nums font-medium ${
                                  bull
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {bull ? '+' : ''}
                                {f.impact.toFixed(3)}
                              </span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${bull ? 'bg-emerald-600' : 'bg-rose-600'}`}
                                style={{ width: `${barWidth}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Feature attribution populates once sufficient historical bars are loaded.
                    </p>
                  )}

                  {modelMetrics && (
                    <div className="pt-4 border-t border-slate-100 dark:border-slate-800/80 space-y-2.5">
                      <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Verified Out-of-Sample Model Metrics
                      </div>
                      <div className="grid grid-cols-2 gap-3 text-xs">
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">Test Accuracy</div>
                          <div className="font-mono tabular-nums text-base font-bold text-slate-900 dark:text-white">
                            {modelMetrics.accuracy.toFixed(1)}%
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">Brier Calibration</div>
                          <div className="font-mono tabular-nums text-base font-bold text-slate-900 dark:text-white">
                            {modelMetrics.brierScore.toFixed(4)}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">BUY / SELL Acc</div>
                          <div className="font-mono tabular-nums text-xs font-semibold text-slate-800 dark:text-slate-200">
                            {modelMetrics.buyAccuracy.toFixed(1)}% / {modelMetrics.sellAccuracy.toFixed(1)}%
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">Train / Test Bars</div>
                          <div className="font-mono tabular-nums text-xs font-semibold text-slate-800 dark:text-slate-200">
                            {modelMetrics.trainCount} / {modelMetrics.testCount}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </>
        )}

        {activeTab === 'backtest' && (
          <BacktestView
            assets={assets}
            initialSymbol={symbol}
            initialMarketType={marketType}
            initialTimeframe={timeframe}
            initialThreshold={settings.minConfidenceThreshold}
            initialPayout={settings.payoutPct}
            initialModelType={settings.modelType}
          />
        )}

        {activeTab === 'history' && <HistoryView assets={assets} />}

        {activeTab === 'settings' && (
          <SettingsView
            settings={settings}
            providerStatus={providerStatus}
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            onSaveSettings={handleSaveSettings}
          />
        )}
      </main>
    </div>
  );
}

function MetricRow({
  label,
  value,
  highlight,
}: {
  label: string;
  value: string;
  highlight?: 'bull' | 'bear';
}) {
  const valColor =
    highlight === 'bull'
      ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
      : highlight === 'bear'
        ? 'text-rose-600 dark:text-rose-400 font-semibold'
        : 'text-slate-900 dark:text-slate-100';
  return (
    <div className="py-2 flex items-center justify-between gap-3">
      <span className="text-slate-500 dark:text-slate-400 shrink-0">{label}</span>
      <span className={`font-mono tabular-nums text-right ${valColor}`}>{value}</span>
    </div>
  );
}
