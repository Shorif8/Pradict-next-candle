import { useEffect, useState } from 'react';
import { BarChart3, Play } from 'lucide-react';
import type {
  AssetConfig,
  BacktestResponse,
  MarketType,
  ModelType,
  Timeframe,
} from '../types/trading.ts';

interface BacktestRunRow {
  id: number;
  symbol: string;
  market_type: MarketType;
  timeframe: Timeframe;
  model_type: ModelType;
  payout_pct: number;
  confidence_threshold: number;
  total_signals: number;
  traded_signals: number;
  wins: number;
  losses: number;
  directional_accuracy: number;
  buy_accuracy: number;
  sell_accuracy: number;
  theoretical_pnl: number;
  theoretical_roi: number;
  created_at: number;
}

interface BacktestViewProps {
  assets: AssetConfig[];
  initialSymbol: string;
  initialMarketType: MarketType;
  initialTimeframe: Timeframe;
  initialThreshold: number;
  initialPayout: number;
  initialModelType: ModelType;
}

export function BacktestView({
  assets,
  initialSymbol,
  initialMarketType,
  initialTimeframe,
  initialThreshold,
  initialPayout,
  initialModelType,
}: BacktestViewProps) {
  const [marketType, setMarketType] = useState<MarketType>(initialMarketType);
  const [symbol, setSymbol] = useState(initialSymbol);
  const [timeframe, setTimeframe] = useState<Timeframe>(initialTimeframe);
  const [modelType, setModelType] = useState<ModelType>(initialModelType);
  const [threshold, setThreshold] = useState(initialThreshold);
  const [payoutPct, setPayoutPct] = useState(initialPayout);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BacktestResponse | null>(null);
  const [savedRuns, setSavedRuns] = useState<BacktestRunRow[]>([]);

  const filteredAssets = assets.filter((a) => a.marketType === marketType);

  useEffect(() => {
    if (!filteredAssets.some((a) => a.id === symbol) && filteredAssets.length > 0) {
      setSymbol(filteredAssets[0].id);
    }
  }, [marketType, filteredAssets, symbol]);

  const loadHistory = async () => {
    try {
      const r = await fetch('/api/backtest/history');
      if (r.ok) {
        const j = (await r.json()) as { runs: BacktestRunRow[] };
        setSavedRuns(j.runs || []);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

  const runBacktest = async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol,
          marketType,
          timeframe,
          modelType,
          confidenceThreshold: threshold,
          payoutPct,
        }),
      });
      const json = (await resp.json()) as { backtest?: BacktestResponse; error?: string };
      if (!resp.ok || !json.backtest) {
        setError(json.error || 'Backtest failed');
        setResult(null);
      } else {
        setResult(json.backtest);
        loadHistory();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error running backtest');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Configuration Bar */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 flex-1">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                Market Type
              </label>
              <select
                value={marketType}
                onChange={(e) => setMarketType(e.target.value as MarketType)}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="FOREX">Forex</option>
                <option value="OTC">OTC</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                Asset
              </label>
              <select
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              >
                {filteredAssets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                Timeframe
              </label>
              <select
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value as Timeframe)}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="1m">1 Minute</option>
                <option value="3m">3 Minutes</option>
                <option value="5m">5 Minutes</option>
                <option value="15m">15 Minutes</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                ML Model
              </label>
              <select
                value={modelType}
                onChange={(e) => setModelType(e.target.value as ModelType)}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="gbdt">Gradient Boosted Trees</option>
                <option value="logistic">Logistic Regression</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                Min Confidence ({threshold}%)
              </label>
              <input
                type="number"
                min={50}
                max={85}
                value={threshold}
                onChange={(e) => setThreshold(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                Binary Payout (%)
              </label>
              <input
                type="number"
                min={50}
                max={100}
                value={payoutPct}
                onChange={(e) => setPayoutPct(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={runBacktest}
            disabled={loading}
            className="h-10 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Play className="w-4 h-4" />
            <span>{loading ? 'Testing Chronologically...' : 'Run Out-of-Sample Backtest'}</span>
          </button>
        </div>

        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          Chronological walk-forward split: 60% training · 15% probability calibration · 25% strictly out-of-sample testing. No future candle data is used during training or signal generation.
        </p>

        {error && (
          <div className="mt-4 p-3 rounded-lg border border-rose-500/40 bg-rose-500/10 text-sm text-rose-600 dark:text-rose-400">
            {error}
          </div>
        )}
      </div>

      {!result && !loading && !error && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-8 text-center">
          <BarChart3 className="w-8 h-8 mx-auto text-slate-400" />
          <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-slate-100">
            Run Chronological Out-of-Sample Evaluation
          </h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400 max-w-xl mx-auto">
            Select an asset, timeframe, confidence threshold, and payout percentage above to evaluate true directional accuracy separately from theoretical binary options P&L.
          </p>
        </div>
      )}

      {result && (
        <div className="space-y-6">
          {/* Primary Accuracy vs Binary P&L KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Directional Accuracy (Out-of-Sample)</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {result.directionalAccuracy.toFixed(1)}%
              </div>
              <div className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {result.wins}W / {result.losses}L ({result.tradedSignals} traded · {result.waitCount} WAIT)
              </div>
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">BUY vs SELL Accuracy</div>
              <div className="mt-1 flex items-baseline gap-3 text-lg font-bold font-mono tabular-nums">
                <span className="text-emerald-600 dark:text-emerald-400">BUY {result.buyAccuracy.toFixed(1)}%</span>
                <span className="text-rose-600 dark:text-rose-400">SELL {result.sellAccuracy.toFixed(1)}%</span>
              </div>
              <div className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {result.buyCount} calls · {result.sellCount} puts
              </div>
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Theoretical Binary Outcome ($100/trade @ {result.payoutPct}%)
              </div>
              <div
                className={`mt-1 text-2xl font-bold font-mono tabular-nums ${
                  result.theoreticalPnl >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {result.theoreticalPnl >= 0 ? '+' : ''}${result.theoreticalPnl.toFixed(0)}
              </div>
              <div className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                ROI {result.theoreticalRoi >= 0 ? '+' : ''}{result.theoreticalRoi.toFixed(1)}% · Breakeven {result.breakevenWinRate}%
              </div>
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Calibration & Sample Split</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {result.brierScore.toFixed(4)}
              </div>
              <div className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Brier Score · {result.trainCount} train / {result.testCount} test
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Confusion Matrix */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Out-of-Sample Confusion Matrix
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Predicted signal vs actual next-candle direction (excluding WAIT).
              </p>

              <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
                <div />
                <div className="font-medium text-slate-500 dark:text-slate-400 py-1">Actual Bull</div>
                <div className="font-medium text-slate-500 dark:text-slate-400 py-1">Actual Bear</div>

                <div className="font-medium text-slate-500 dark:text-slate-400 flex items-center justify-end pr-2">
                  Pred BUY
                </div>
                <div className="p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 font-mono tabular-nums">
                  <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                    {result.confusionMatrix.trueBull}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">True BUY</div>
                </div>
                <div className="p-3 rounded-lg border border-rose-500/30 bg-rose-500/10 font-mono tabular-nums">
                  <div className="text-lg font-bold text-rose-600 dark:text-rose-400">
                    {result.confusionMatrix.falseBull}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">False BUY</div>
                </div>

                <div className="font-medium text-slate-500 dark:text-slate-400 flex items-center justify-end pr-2">
                  Pred SELL
                </div>
                <div className="p-3 rounded-lg border border-rose-500/30 bg-rose-500/10 font-mono tabular-nums">
                  <div className="text-lg font-bold text-rose-600 dark:text-rose-400">
                    {result.confusionMatrix.falseBear}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">False SELL</div>
                </div>
                <div className="p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 font-mono tabular-nums">
                  <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                    {result.confusionMatrix.trueBear}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">True SELL</div>
                </div>
              </div>
            </div>

            {/* Confidence Threshold Breakdown */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Results by Confidence Threshold
              </h3>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2 text-left font-medium">Threshold</th>
                      <th className="py-2 text-right font-medium">Trades</th>
                      <th className="py-2 text-right font-medium">Accuracy</th>
                      <th className="py-2 text-right font-medium">P&L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono tabular-nums">
                    {result.thresholdBreakdown.map((row) => (
                      <tr key={row.threshold} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2 text-left text-slate-900 dark:text-slate-100">≥ {row.threshold}%</td>
                        <td className="py-2 text-right text-slate-600 dark:text-slate-300">{row.totalTrades}</td>
                        <td className="py-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                          {row.accuracy.toFixed(1)}%
                        </td>
                        <td
                          className={`py-2 text-right font-semibold ${
                            row.theoreticalPnl >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {row.theoreticalPnl >= 0 ? '+' : ''}${row.theoreticalPnl.toFixed(0)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Feature Importance */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Top Predictive Model Features
              </h3>
              <div className="mt-3 space-y-2.5">
                {result.featureImportance.slice(0, 7).map((f) => (
                  <div key={f.name} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-700 dark:text-slate-300 truncate pr-2">{f.label}</span>
                      <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {f.importance.toFixed(1)}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-600 rounded-full"
                        style={{ width: `${Math.min(100, f.importance * 3)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Out-of-Sample Trades Log */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Recent Out-of-Sample Test Predictions
            </h3>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2 text-left font-medium">Candle Time</th>
                    <th className="py-2 text-left font-medium">Predicted</th>
                    <th className="py-2 text-left font-medium">Actual Candle</th>
                    <th className="py-2 text-right font-medium">Confidence</th>
                    <th className="py-2 text-right font-medium">Open → Close</th>
                    <th className="py-2 text-right font-medium">Result</th>
                    <th className="py-2 text-right font-medium">Binary P&L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono tabular-nums">
                  {result.recentTrades.slice(0, 25).map((t, idx) => (
                    <tr key={`${t.time}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2 text-left text-slate-600 dark:text-slate-300">
                        {new Date(t.time * 1000).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td
                        className={`py-2 text-left font-semibold ${
                          t.predicted === 'BUY' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {t.predicted}
                      </td>
                      <td className="py-2 text-left text-slate-700 dark:text-slate-300">{t.actual}</td>
                      <td className="py-2 text-right text-slate-700 dark:text-slate-300">{t.confidence.toFixed(1)}%</td>
                      <td className="py-2 text-right text-slate-600 dark:text-slate-400">
                        {t.open.toFixed(5)} → {t.close.toFixed(5)}
                      </td>
                      <td className="py-2 text-right">
                        {t.correct === true ? (
                          <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Correct</span>
                        ) : t.correct === false ? (
                          <span className="text-rose-600 dark:text-rose-400 font-semibold">Miss</span>
                        ) : (
                          <span className="text-slate-400">Doji</span>
                        )}
                      </td>
                      <td
                        className={`py-2 text-right font-semibold ${
                          t.pnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {t.pnl >= 0 ? '+' : ''}${t.pnl.toFixed(0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Saved Cross-Asset / Multi-Timeframe Backtest Comparison */}
      {savedRuns.length > 0 && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Backtest Results by Asset & Timeframe
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2 text-left font-medium">Asset</th>
                  <th className="py-2 text-left font-medium">Market</th>
                  <th className="py-2 text-left font-medium">TF</th>
                  <th className="py-2 text-left font-medium">Model</th>
                  <th className="py-2 text-right font-medium">Threshold</th>
                  <th className="py-2 text-right font-medium">Traded</th>
                  <th className="py-2 text-right font-medium">Accuracy</th>
                  <th className="py-2 text-right font-medium">Theoretical ROI</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono tabular-nums">
                {savedRuns.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2 text-left font-sans font-medium text-slate-900 dark:text-slate-100">
                      {r.symbol}
                    </td>
                    <td className="py-2 text-left text-slate-500 dark:text-slate-400">{r.market_type}</td>
                    <td className="py-2 text-left text-slate-700 dark:text-slate-300">{r.timeframe}</td>
                    <td className="py-2 text-left text-slate-500 dark:text-slate-400 uppercase">{r.model_type}</td>
                    <td className="py-2 text-right text-slate-600 dark:text-slate-300">{r.confidence_threshold}%</td>
                    <td className="py-2 text-right text-slate-600 dark:text-slate-300">{r.traded_signals}</td>
                    <td className="py-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                      {r.directional_accuracy.toFixed(1)}%
                    </td>
                    <td
                      className={`py-2 text-right font-semibold ${
                        r.theoretical_roi >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {r.theoretical_roi >= 0 ? '+' : ''}{r.theoretical_roi.toFixed(1)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
