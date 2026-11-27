import { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Save, XCircle } from 'lucide-react';
import type {
  AppSettings,
  ForexProviderId,
  ModelType,
  OtcProviderId,
  ProviderStatus,
} from '../types/trading.ts';

interface SettingsViewProps {
  settings: AppSettings;
  providerStatus: ProviderStatus;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onSaveSettings: (next: Partial<AppSettings>) => Promise<void>;
}

export function SettingsView({
  settings,
  providerStatus,
  darkMode,
  onToggleDarkMode,
  onSaveSettings,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const handleSave = async () => {
    setSaving(true);
    setSavedNotice(false);
    try {
      await onSaveSettings(draft);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Model & Signal Preferences */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Prediction Engine & Risk Parameters
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Configure model type, signal confidence gating, multi-timeframe confirmation, and binary payout assumptions.
          </p>
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
              Machine Learning Model Architecture
            </label>
            <select
              value={draft.modelType}
              onChange={(e) => setDraft({ ...draft, modelType: e.target.value as ModelType })}
              className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="gbdt">Gradient Boosted Decision Trees (Calibrated GBDT)</option>
              <option value="logistic">L2-Regularized Logistic Regression (Baseline)</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                Min Confidence Threshold (%)
              </label>
              <input
                type="number"
                min={50}
                max={85}
                value={draft.minConfidenceThreshold}
                onChange={(e) => setDraft({ ...draft, minConfidenceThreshold: Number(e.target.value) })}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                Binary Options Payout (%)
              </label>
              <input
                type="number"
                min={50}
                max={100}
                value={draft.payoutPct}
                onChange={(e) => setDraft({ ...draft, payoutPct: Number(e.target.value) })}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                Live Auto-Refresh Interval (sec)
              </label>
              <input
                type="number"
                min={5}
                max={120}
                value={draft.autoRefreshSec}
                onChange={(e) => setDraft({ ...draft, autoRefreshSec: Number(e.target.value) })}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="flex items-end">
              <button
                type="button"
                onClick={onToggleDarkMode}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Theme: {darkMode ? 'Dark Terminal' : 'Light Workspace'}
              </button>
            </div>
          </div>

          <label className="flex items-center justify-between p-3 rounded-lg border border-slate-200 dark:border-slate-800 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Multi-Timeframe Confirmation (15m / 5m / 3m / 1m)
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Penalizes counter-trend signals when 15m and 5m structures oppose the target timeframe.
              </div>
            </div>
            <input
              type="checkbox"
              checked={draft.mtfEnabled}
              onChange={(e) => setDraft({ ...draft, mtfEnabled: e.target.checked })}
              className="w-4 h-4 accent-emerald-600"
            />
          </label>
        </div>

        <div className="flex items-center justify-between pt-2">
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="h-10 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Saving...' : 'Save Settings'}</span>
          </button>
          {savedNotice && (
            <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              Settings saved and applied
            </span>
          )}
        </div>
      </div>

      {/* Market Data Providers & Server-Side Environment Variables */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Market Data Providers & OTC Broker Feeds
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            API keys are stored exclusively on the backend via environment variables and are never exposed in frontend code.
          </p>
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
              Active Forex Market Data Provider
            </label>
            <select
              value={draft.forexProvider}
              onChange={(e) => setDraft({ ...draft, forexProvider: e.target.value as ForexProviderId })}
              className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="yahoo">Yahoo Finance (Default Keyless Live Forex & COMEX Gold)</option>
              <option value="twelvedata">Twelve Data (Requires TWELVE_DATA_API_KEY)</option>
              <option value="finnhub">Finnhub Forex (Requires FINNHUB_API_KEY)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
              Active OTC / Broker Feed Provider
            </label>
            <select
              value={draft.otcProvider}
              onChange={(e) => setDraft({ ...draft, otcProvider: e.target.value as OtcProviderId })}
              className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="deriv">Deriv Official WebSocket API (Synthetics / OTC)</option>
              <option value="custom_otc">Custom Compatible Broker OTC Endpoint (OTC_BROKER_API_URL)</option>
            </select>
          </div>
        </div>

        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
            <KeyRound className="w-4 h-4 text-slate-400" />
            <span>Server Environment Variable Status</span>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
            <EnvStatusRow
              name="TWELVE_DATA_API_KEY"
              configured={providerStatus.configuredKeys.twelveData}
              desc="Optional: Enables Twelve Data spot Forex & XAU/USD feed"
            />
            <EnvStatusRow
              name="FINNHUB_API_KEY"
              configured={providerStatus.configuredKeys.finnhub}
              desc="Optional: Enables Finnhub OANDA Forex candles"
            />
            <EnvStatusRow
              name="DERIV_APP_ID"
              configured={providerStatus.configuredKeys.derivAppId}
              desc="Defaults to 1089; set your Deriv App ID for synthetic OTC"
            />
            <EnvStatusRow
              name="OTC_BROKER_API_URL"
              configured={providerStatus.configuredKeys.customOtcUrl}
              desc="Required for broker-specific OTC pairs (EUR/USD OTC, etc.)"
            />
            <EnvStatusRow
              name="OTC_BROKER_API_KEY"
              configured={providerStatus.configuredKeys.customOtcKey}
              desc="Optional bearer token for custom OTC broker REST feed"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function EnvStatusRow({ name, configured, desc }: { name: string; configured: boolean; desc: string }) {
  return (
    <div className="py-2.5 flex items-center justify-between gap-3">
      <div>
        <div className="font-mono text-slate-900 dark:text-slate-100 font-medium">{name}</div>
        <div className="text-slate-500 dark:text-slate-400">{desc}</div>
      </div>
      <div className="shrink-0 flex items-center gap-1.5 font-medium">
        {configured ? (
          <>
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
            <span className="text-emerald-600 dark:text-emerald-400">Set</span>
          </>
        ) : (
          <>
            <XCircle className="w-4 h-4 text-slate-400" />
            <span className="text-slate-500 dark:text-slate-400">Unset</span>
          </>
        )}
      </div>
    </div>
  );
}
