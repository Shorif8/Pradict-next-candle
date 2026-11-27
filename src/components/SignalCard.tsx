import { ArrowDownRight, ArrowUpRight, Clock, Minus } from 'lucide-react';
import type { PredictionResult } from '../types/trading.ts';

interface SignalCardProps {
  prediction: PredictionResult | null;
  pipPrecision: number;
  countdownLabel: string;
  marketStatus: 'OPEN' | 'CLOSED' | 'DELAYED' | 'UNAVAILABLE';
  threshold: number;
  onThresholdChange: (next: number) => void;
  loading: boolean;
}

export function SignalCard({
  prediction,
  pipPrecision,
  countdownLabel,
  marketStatus,
  threshold,
  onThresholdChange,
  loading,
}: SignalCardProps) {
  if (loading && !prediction) {
    return (
      <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5 space-y-4 animate-pulse">
        <div className="h-4 w-32 bg-slate-200 dark:bg-slate-800 rounded" />
        <div className="h-12 w-full bg-slate-200 dark:bg-slate-800 rounded" />
        <div className="h-24 w-full bg-slate-200 dark:bg-slate-800 rounded" />
      </div>
    );
  }

  if (!prediction) {
    return (
      <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Next Candle Signal</h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
          No live market feed available for the selected asset. Connect a valid market data provider or select an active Forex pair.
        </p>
      </div>
    );
  }

  const isBuy = prediction.direction === 'BUY';
  const isSell = prediction.direction === 'SELL';

  const bannerClasses = isBuy
    ? 'bg-emerald-600/12 border-emerald-600/40 text-emerald-700 dark:text-emerald-400'
    : isSell
      ? 'bg-rose-600/12 border-rose-600/40 text-rose-700 dark:text-rose-400'
      : 'bg-slate-500/10 border-slate-400/30 text-slate-700 dark:text-slate-300';

  const signalTitle = isBuy ? 'BUY / CALL' : isSell ? 'SELL / PUT' : 'WAIT';
  const targetTimeFormatted = new Date(prediction.targetCandleTime * 1000).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5 space-y-5">
      {/* Metadata row - clean unboxed text with typographic separators */}
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">
          <span>{prediction.symbol}</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>{prediction.marketType}</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>{prediction.timeframe} Next Candle</span>
        </div>
        <div className="flex items-center gap-1.5 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
          <Clock className="w-3.5 h-3.5 text-slate-400" />
          <span>{countdownLabel}</span>
        </div>
      </div>

      {/* Primary Signal Callout */}
      <div className={`border rounded-lg p-4 ${bannerClasses}`}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium opacity-80">Next Candle Prediction</div>
            <div className="mt-1 flex items-center gap-2 text-2xl font-bold font-display tracking-tight">
              {isBuy && <ArrowUpRight className="w-6 h-6" />}
              {isSell && <ArrowDownRight className="w-6 h-6" />}
              {!isBuy && !isSell && <Minus className="w-6 h-6" />}
              <span>{signalTitle}</span>
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs font-medium opacity-80">Signal Strength</div>
            <div className="mt-1 text-lg font-semibold font-mono tabular-nums">
              {prediction.strength} ({prediction.confidence.toFixed(1)}%)
            </div>
          </div>
        </div>
      </div>

      {/* Probability Split Bar */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs font-mono tabular-nums">
          <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
            Bullish {prediction.bullishProb.toFixed(1)}%
          </span>
          <span className="text-rose-600 dark:text-rose-400 font-semibold">
            Bearish {prediction.bearishProb.toFixed(1)}%
          </span>
        </div>
        <div className="h-2.5 w-full rounded-full bg-rose-600/25 overflow-hidden flex">
          <div
            className="h-full bg-emerald-600 transition-all duration-200"
            style={{ width: `${Math.min(100, Math.max(0, prediction.bullishProb))}%` }}
          />
          <div
            className="h-full bg-rose-600 transition-all duration-200"
            style={{ width: `${Math.min(100, Math.max(0, prediction.bearishProb))}%` }}
          />
        </div>
      </div>

      {/* Timing & Price Context */}
      <div className="grid grid-cols-2 gap-3 pt-1 border-t border-slate-100 dark:border-slate-800/80 text-xs">
        <div>
          <div className="text-slate-500 dark:text-slate-400">Reference Price</div>
          <div className="mt-0.5 font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100">
            {prediction.currentPrice.toFixed(pipPrecision)}
          </div>
        </div>
        <div>
          <div className="text-slate-500 dark:text-slate-400">Target Candle Open</div>
          <div className="mt-0.5 font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100">
            {targetTimeFormatted}
          </div>
        </div>
        <div className="col-span-2">
          <div className="text-slate-500 dark:text-slate-400">Entry Timing</div>
          <div className="mt-0.5 text-sm font-medium text-slate-900 dark:text-slate-100">
            {marketStatus === 'CLOSED'
              ? 'Market closed — preview based on last session bar'
              : prediction.entryTiming}
          </div>
        </div>
      </div>

      {/* Primary Reasoning */}
      <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 space-y-2">
        <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Primary Drivers</div>
        <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
          {prediction.reasons.map((r, idx) => (
            <li key={idx} className="leading-relaxed">
              • {r}
            </li>
          ))}
        </ul>
      </div>

      {/* Quick Threshold Slider */}
      <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <label htmlFor="quick-threshold" className="text-slate-500 dark:text-slate-400 font-medium">
            Min Confidence Filter
          </label>
          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
            {threshold}%
          </span>
        </div>
        <input
          id="quick-threshold"
          type="range"
          min={50}
          max={80}
          step={1}
          value={threshold}
          onChange={(e) => onThresholdChange(Number(e.target.value))}
          className="w-full accent-emerald-600 cursor-pointer"
        />
        <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-400">
          <span>50% (More signals)</span>
          <span>80% (Strict WAIT)</span>
        </div>
      </div>
    </div>
  );
}
