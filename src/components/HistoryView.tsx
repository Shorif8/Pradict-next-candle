import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { AssetConfig, PredictionRecord } from '../types/trading.ts';

interface HistoryViewProps {
  assets: AssetConfig[];
}

export function HistoryView({ assets }: HistoryViewProps) {
  const [symbolFilter, setSymbolFilter] = useState('');
  const [timeframeFilter, setTimeframeFilter] = useState('');
  const [records, setRecords] = useState<PredictionRecord[]>([]);
  const [stats, setStats] = useState({
    totalEvaluated: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    skipped: 0,
    winRate: 0,
  });
  const [loading, setLoading] = useState(false);

  const loadPredictions = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (symbolFilter) qs.set('symbol', symbolFilter);
      if (timeframeFilter) qs.set('timeframe', timeframeFilter);
      const r = await fetch(`/api/predictions?${qs.toString()}`);
      if (r.ok) {
        const j = (await r.json()) as {
          predictions: PredictionRecord[];
          stats: typeof stats;
        };
        setRecords(j.predictions || []);
        if (j.stats) setStats(j.stats);
      }
    } finally {
      setLoading(false);
    }
  }, [symbolFilter, timeframeFilter]);

  useEffect(() => {
    loadPredictions();
  }, [loadPredictions]);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Live Verified Win Rate</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {stats.winRate.toFixed(1)}%
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Excludes WAIT & Doji draws
          </div>
        </div>
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Correct Predictions</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {stats.wins}
          </div>
        </div>
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Incorrect Predictions</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
            {stats.losses}
          </div>
        </div>
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Total Evaluated Records</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {stats.totalEvaluated}
          </div>
        </div>
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Recorded Forward Predictions
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Predictions are logged prior to target candle open and reconciled automatically once that candle closes.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={symbolFilter}
              onChange={(e) => setSymbolFilter(e.target.value)}
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="">All Assets</option>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>

            <select
              value={timeframeFilter}
              onChange={(e) => setTimeframeFilter(e.target.value)}
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="">All Timeframes</option>
              <option value="1m">1m</option>
              <option value="3m">3m</option>
              <option value="5m">5m</option>
              <option value="15m">15m</option>
            </select>

            <button
              type="button"
              onClick={loadPredictions}
              disabled={loading}
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {records.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
            No live forward predictions recorded yet. Open the Live Scanner during active market hours to log and track next-candle predictions automatically.
          </div>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 text-left font-medium">Target Candle</th>
                  <th className="py-2.5 text-left font-medium">Asset</th>
                  <th className="py-2.5 text-left font-medium">TF</th>
                  <th className="py-2.5 text-left font-medium">Signal</th>
                  <th className="py-2.5 text-right font-medium">Confidence</th>
                  <th className="py-2.5 text-left font-medium">Actual Close</th>
                  <th className="py-2.5 text-right font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono tabular-nums">
                {records.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 text-left text-slate-600 dark:text-slate-300">
                      {new Date(r.target_candle_time * 1000).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="py-2.5 text-left font-sans font-medium text-slate-900 dark:text-slate-100">
                      {r.symbol} · {r.market_type}
                    </td>
                    <td className="py-2.5 text-left text-slate-700 dark:text-slate-300">{r.timeframe}</td>
                    <td
                      className={`py-2.5 text-left font-semibold ${
                        r.direction === 'BUY'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : r.direction === 'SELL'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {r.direction}
                    </td>
                    <td className="py-2.5 text-right text-slate-700 dark:text-slate-300">
                      {r.confidence.toFixed(1)}%
                    </td>
                    <td className="py-2.5 text-left text-slate-600 dark:text-slate-300">
                      {r.status === 'PENDING'
                        ? 'Awaiting close...'
                        : `${r.actual_direction ?? '-'} (${r.actual_open?.toFixed(4) ?? ''} → ${r.actual_close?.toFixed(4) ?? ''})`}
                    </td>
                    <td className="py-2.5 text-right font-semibold">
                      {r.status === 'PENDING' ? (
                        <span className="text-amber-600 dark:text-amber-400">Pending</span>
                      ) : r.outcome === 'WIN' ? (
                        <span className="text-emerald-600 dark:text-emerald-400">Correct</span>
                      ) : r.outcome === 'LOSS' ? (
                        <span className="text-rose-600 dark:text-rose-400">Incorrect</span>
                      ) : (
                        <span className="text-slate-500 dark:text-slate-400">{r.outcome}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
