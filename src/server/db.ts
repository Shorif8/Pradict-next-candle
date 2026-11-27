import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type {
  AppSettings,
  BacktestResponse,
  Candle,
  MarketType,
  ModelType,
  PredictionRecord,
  PredictionResult,
  Timeframe,
} from '../types/trading.ts';

const dataDir = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'apex_candle.db');
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS candles (
    symbol TEXT NOT NULL,
    market_type TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    time INTEGER NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume REAL NOT NULL DEFAULT 0,
    source TEXT NOT NULL,
    PRIMARY KEY (symbol, market_type, timeframe, time)
  );

  CREATE INDEX IF NOT EXISTS idx_candles_lookup
    ON candles (symbol, market_type, timeframe, time);

  CREATE TABLE IF NOT EXISTS predictions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    market_type TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    target_candle_time INTEGER NOT NULL,
    generated_at INTEGER NOT NULL,
    current_candle_time INTEGER NOT NULL,
    current_price REAL NOT NULL,
    direction TEXT NOT NULL,
    bullish_prob REAL NOT NULL,
    bearish_prob REAL NOT NULL,
    confidence REAL NOT NULL,
    strength TEXT NOT NULL,
    reason TEXT NOT NULL,
    factors_json TEXT NOT NULL,
    mtf_alignment TEXT NOT NULL,
    threshold_used REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    actual_direction TEXT,
    actual_open REAL,
    actual_close REAL,
    outcome TEXT,
    evaluated_at INTEGER,
    UNIQUE(symbol, market_type, timeframe, target_candle_time)
  );

  CREATE TABLE IF NOT EXISTS model_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    market_type TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    model_type TEXT NOT NULL,
    train_count INTEGER NOT NULL,
    test_count INTEGER NOT NULL,
    accuracy REAL NOT NULL,
    buy_accuracy REAL NOT NULL,
    sell_accuracy REAL NOT NULL,
    brier_score REAL NOT NULL,
    confusion_json TEXT NOT NULL,
    feature_importance_json TEXT NOT NULL,
    model_json TEXT NOT NULL,
    trained_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS backtest_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    market_type TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    model_type TEXT NOT NULL,
    payout_pct REAL NOT NULL,
    confidence_threshold REAL NOT NULL,
    total_signals INTEGER NOT NULL,
    traded_signals INTEGER NOT NULL,
    wins INTEGER NOT NULL,
    losses INTEGER NOT NULL,
    directional_accuracy REAL NOT NULL,
    buy_accuracy REAL NOT NULL,
    sell_accuracy REAL NOT NULL,
    theoretical_pnl REAL NOT NULL,
    theoretical_roi REAL NOT NULL,
    confusion_json TEXT NOT NULL,
    threshold_breakdown_json TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

const purged = db
  .prepare(
    `DELETE FROM candles WHERE source = 'yahoo' AND timeframe = '1m' AND open = high AND high = low AND low = close`
  )
  .run();

if (purged.changes > 0) {
  db.prepare(`DELETE FROM model_runs WHERE timeframe = '1m'`).run();
}

const DEFAULT_SETTINGS: AppSettings = {
  minConfidenceThreshold: 60,
  payoutPct: 85,
  mtfEnabled: true,
  modelType: 'gbdt',
  forexProvider: 'yahoo',
  otcProvider: 'deriv',
  autoRefreshSec: 15,
};

export function getSettings(): AppSettings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const autoDefaultForexProvider: AppSettings['forexProvider'] = process.env.TWELVE_DATA_API_KEY?.trim()
    ? 'twelvedata'
    : process.env.FINNHUB_API_KEY?.trim()
      ? 'finnhub'
      : DEFAULT_SETTINGS.forexProvider;
  return {
    minConfidenceThreshold: Number(map.get('minConfidenceThreshold') ?? DEFAULT_SETTINGS.minConfidenceThreshold),
    payoutPct: Number(map.get('payoutPct') ?? DEFAULT_SETTINGS.payoutPct),
    mtfEnabled: (map.get('mtfEnabled') ?? String(DEFAULT_SETTINGS.mtfEnabled)) === 'true',
    modelType: (map.get('modelType') as ModelType) ?? DEFAULT_SETTINGS.modelType,
    forexProvider: (map.get('forexProvider') as AppSettings['forexProvider']) ?? autoDefaultForexProvider,
    otcProvider: (map.get('otcProvider') as AppSettings['otcProvider']) ?? DEFAULT_SETTINGS.otcProvider,
    autoRefreshSec: Number(map.get('autoRefreshSec') ?? DEFAULT_SETTINGS.autoRefreshSec),
  };
}

export function saveSettings(partial: Partial<AppSettings>): AppSettings {
  const current = getSettings();
  const next: AppSettings = {
    minConfidenceThreshold: clampNum(partial.minConfidenceThreshold ?? current.minConfidenceThreshold, 50, 90),
    payoutPct: clampNum(partial.payoutPct ?? current.payoutPct, 50, 100),
    mtfEnabled: typeof partial.mtfEnabled === 'boolean' ? partial.mtfEnabled : current.mtfEnabled,
    modelType: partial.modelType === 'logistic' || partial.modelType === 'gbdt' ? partial.modelType : current.modelType,
    forexProvider:
      partial.forexProvider === 'yahoo' || partial.forexProvider === 'twelvedata' || partial.forexProvider === 'finnhub'
        ? partial.forexProvider
        : current.forexProvider,
    otcProvider:
      partial.otcProvider === 'deriv' || partial.otcProvider === 'custom_otc'
        ? partial.otcProvider
        : current.otcProvider,
    autoRefreshSec: clampNum(partial.autoRefreshSec ?? current.autoRefreshSec, 5, 120),
  };

  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const tx = db.transaction(() => {
    for (const [k, v] of Object.entries(next)) {
      stmt.run(k, String(v));
    }
  });
  tx();
  return next;
}

function clampNum(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

export function upsertCandles(
  symbol: string,
  marketType: MarketType,
  timeframe: Timeframe,
  candles: Candle[],
  source: string
): void {
  if (!candles.length) return;
  const stmt = db.prepare(`
    INSERT INTO candles (symbol, market_type, timeframe, time, open, high, low, close, volume, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(symbol, market_type, timeframe, time) DO UPDATE SET
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      volume = excluded.volume,
      source = excluded.source
  `);

  const tx = db.transaction((items: Candle[]) => {
    for (const c of items) {
      stmt.run(symbol, marketType, timeframe, c.time, c.open, c.high, c.low, c.close, c.volume ?? 0, source);
    }
  });
  tx(candles);
}

export function getStoredCandles(
  symbol: string,
  marketType: MarketType,
  timeframe: Timeframe,
  limit = 4000
): Candle[] {
  const rows = db
    .prepare(
      `SELECT time, open, high, low, close, volume
       FROM candles
       WHERE symbol = ? AND market_type = ? AND timeframe = ?
       ORDER BY time DESC
       LIMIT ?`
    )
    .all(symbol, marketType, timeframe, limit) as Candle[];
  return rows.reverse();
}

export function upsertPendingPrediction(pred: PredictionResult): number {
  const existing = db
    .prepare(
      `SELECT id, status FROM predictions
       WHERE symbol = ? AND market_type = ? AND timeframe = ? AND target_candle_time = ?`
    )
    .get(pred.symbol, pred.marketType, pred.timeframe, pred.targetCandleTime) as { id: number; status: string } | undefined;

  if (existing) {
    if (existing.status === 'PENDING') {
      db.prepare(
        `UPDATE predictions
         SET generated_at = ?, current_candle_time = ?, current_price = ?, direction = ?,
             bullish_prob = ?, bearish_prob = ?, confidence = ?, strength = ?, reason = ?,
             factors_json = ?, mtf_alignment = ?, threshold_used = ?
         WHERE id = ?`
      ).run(
        pred.generatedAt,
        pred.currentCandleTime,
        pred.currentPrice,
        pred.direction,
        pred.bullishProb,
        pred.bearishProb,
        pred.confidence,
        pred.strength,
        pred.reason,
        JSON.stringify(pred.factors),
        pred.mtfAlignment,
        pred.thresholdUsed,
        existing.id
      );
    }
    return existing.id;
  }

  const info = db
    .prepare(
      `INSERT INTO predictions (
        symbol, market_type, timeframe, target_candle_time, generated_at,
        current_candle_time, current_price, direction, bullish_prob, bearish_prob,
        confidence, strength, reason, factors_json, mtf_alignment, threshold_used, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`
    )
    .run(
      pred.symbol,
      pred.marketType,
      pred.timeframe,
      pred.targetCandleTime,
      pred.generatedAt,
      pred.currentCandleTime,
      pred.currentPrice,
      pred.direction,
      pred.bullishProb,
      pred.bearishProb,
      pred.confidence,
      pred.strength,
      pred.reason,
      JSON.stringify(pred.factors),
      pred.mtfAlignment,
      pred.thresholdUsed
    );
  return Number(info.lastInsertRowid);
}

export function reconcilePredictions(
  symbol: string,
  marketType: MarketType,
  timeframe: Timeframe,
  candles: Candle[],
  tfSeconds: number
): number {
  if (candles.length < 2) return 0;
  const nowSec = Math.floor(Date.now() / 1000);
  const candleMap = new Map<number, Candle>();
  for (const c of candles) {
    candleMap.set(c.time, c);
  }
  const latestCandleTime = candles[candles.length - 1].time;

  const pending = db
    .prepare(
      `SELECT id, target_candle_time, direction
       FROM predictions
       WHERE symbol = ? AND market_type = ? AND timeframe = ? AND status = 'PENDING'`
    )
    .all(symbol, marketType, timeframe) as Array<{ id: number; target_candle_time: number; direction: string }>;

  let updated = 0;
  const updateStmt = db.prepare(
    `UPDATE predictions
     SET status = 'EVALUATED',
         actual_direction = ?,
         actual_open = ?,
         actual_close = ?,
         outcome = ?,
         evaluated_at = ?
     WHERE id = ?`
  );

  for (const p of pending) {
    // Only evaluate once the target candle has closed (either a newer candle exists OR current time > target + tfSeconds)
    const targetCloseTime = p.target_candle_time + tfSeconds;
    const isClosed = latestCandleTime > p.target_candle_time || nowSec >= targetCloseTime + 2;
    if (!isClosed) continue;

    const actual = candleMap.get(p.target_candle_time);
    if (!actual) continue;

    const actualDir: 'BULLISH' | 'BEARISH' | 'DOJI' =
      actual.close > actual.open ? 'BULLISH' : actual.close < actual.open ? 'BEARISH' : 'DOJI';

    let outcome: 'WIN' | 'LOSS' | 'DRAW' | 'SKIPPED' = 'SKIPPED';
    if (p.direction === 'WAIT') {
      outcome = 'SKIPPED';
    } else if (actualDir === 'DOJI') {
      outcome = 'DRAW';
    } else if ((p.direction === 'BUY' && actualDir === 'BULLISH') || (p.direction === 'SELL' && actualDir === 'BEARISH')) {
      outcome = 'WIN';
    } else {
      outcome = 'LOSS';
    }

    updateStmt.run(actualDir, actual.open, actual.close, outcome, Date.now(), p.id);
    updated++;
  }

  return updated;
}

export function listPredictions(filters?: {
  symbol?: string;
  marketType?: string;
  timeframe?: string;
  limit?: number;
}): PredictionRecord[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.symbol) {
    clauses.push('symbol = ?');
    params.push(filters.symbol);
  }
  if (filters?.marketType) {
    clauses.push('market_type = ?');
    params.push(filters.marketType);
  }
  if (filters?.timeframe) {
    clauses.push('timeframe = ?');
    params.push(filters.timeframe);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.min(200, Math.max(10, filters?.limit ?? 100));
  params.push(limit);

  return db
    .prepare(`SELECT * FROM predictions ${where} ORDER BY target_candle_time DESC, id DESC LIMIT ?`)
    .all(...params) as PredictionRecord[];
}

export function saveModelRun(params: {
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  modelType: ModelType;
  trainCount: number;
  testCount: number;
  accuracy: number;
  buyAccuracy: number;
  sellAccuracy: number;
  brierScore: number;
  confusionJson: string;
  featureImportanceJson: string;
  modelJson: string;
}): void {
  db.prepare(
    `INSERT INTO model_runs (
      symbol, market_type, timeframe, model_type, train_count, test_count,
      accuracy, buy_accuracy, sell_accuracy, brier_score,
      confusion_json, feature_importance_json, model_json, trained_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.symbol,
    params.marketType,
    params.timeframe,
    params.modelType,
    params.trainCount,
    params.testCount,
    params.accuracy,
    params.buyAccuracy,
    params.sellAccuracy,
    params.brierScore,
    params.confusionJson,
    params.featureImportanceJson,
    params.modelJson,
    Date.now()
  );
}

export function getLatestModelRun(
  symbol: string,
  marketType: MarketType,
  timeframe: Timeframe,
  modelType: ModelType
): {
  id: number;
  accuracy: number;
  buy_accuracy: number;
  sell_accuracy: number;
  brier_score: number;
  train_count: number;
  test_count: number;
  confusion_json: string;
  feature_importance_json: string;
  model_json: string;
  trained_at: number;
} | undefined {
  return db
    .prepare(
      `SELECT * FROM model_runs
       WHERE symbol = ? AND market_type = ? AND timeframe = ? AND model_type = ?
       ORDER BY trained_at DESC LIMIT 1`
    )
    .get(symbol, marketType, timeframe, modelType) as
    | {
        id: number;
        accuracy: number;
        buy_accuracy: number;
        sell_accuracy: number;
        brier_score: number;
        train_count: number;
        test_count: number;
        confusion_json: string;
        feature_importance_json: string;
        model_json: string;
        trained_at: number;
      }
    | undefined;
}

export function saveBacktestRun(res: BacktestResponse): number {
  const info = db
    .prepare(
      `INSERT INTO backtest_runs (
        symbol, market_type, timeframe, model_type, payout_pct, confidence_threshold,
        total_signals, traded_signals, wins, losses, directional_accuracy,
        buy_accuracy, sell_accuracy, theoretical_pnl, theoretical_roi,
        confusion_json, threshold_breakdown_json, summary_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      res.symbol,
      res.marketType,
      res.timeframe,
      res.modelType,
      res.payoutPct,
      res.confidenceThreshold,
      res.totalSignals,
      res.tradedSignals,
      res.wins,
      res.losses,
      res.directionalAccuracy,
      res.buyAccuracy,
      res.sellAccuracy,
      res.theoreticalPnl,
      res.theoreticalRoi,
      JSON.stringify(res.confusionMatrix),
      JSON.stringify(res.thresholdBreakdown),
      JSON.stringify({
        breakevenWinRate: res.breakevenWinRate,
        trainCount: res.trainCount,
        validationCount: res.validationCount,
        testCount: res.testCount,
        brierScore: res.brierScore,
      }),
      res.createdAt
    );
  return Number(info.lastInsertRowid);
}

export function listBacktestRuns(limit = 25): Array<{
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
}> {
  return db
    .prepare(
      `SELECT id, symbol, market_type, timeframe, model_type, payout_pct, confidence_threshold,
              total_signals, traded_signals, wins, losses, directional_accuracy,
              buy_accuracy, sell_accuracy, theoretical_pnl, theoretical_roi, created_at
       FROM backtest_runs
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(limit) as Array<{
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
  }>;
}

export function getPredictionStatsSummary(): {
  totalEvaluated: number;
  wins: number;
  losses: number;
  draws: number;
  skipped: number;
  winRate: number;
} {
  const rows = db
    .prepare(`SELECT outcome, COUNT(*) as cnt FROM predictions WHERE status = 'EVALUATED' GROUP BY outcome`)
    .all() as Array<{ outcome: string; cnt: number }>;

  let wins = 0;
  let losses = 0;
  let draws = 0;
  let skipped = 0;
  for (const r of rows) {
    if (r.outcome === 'WIN') wins = r.cnt;
    else if (r.outcome === 'LOSS') losses = r.cnt;
    else if (r.outcome === 'DRAW') draws = r.cnt;
    else if (r.outcome === 'SKIPPED') skipped = r.cnt;
  }
  const traded = wins + losses;
  return {
    totalEvaluated: wins + losses + draws + skipped,
    wins,
    losses,
    draws,
    skipped,
    winRate: traded > 0 ? Math.round((wins / traded) * 1000) / 10 : 0,
  };
}
