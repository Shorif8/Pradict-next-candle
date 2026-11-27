import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import type {
  Candle,
  MarketFeedResult,
  MarketType,
  ModelType,
  Timeframe,
  TimeframeAnalysis,
} from './src/types/trading.ts';
import { ASSETS, getAssetConfig, TIMEFRAME_SECONDS } from './src/server/assets.ts';
import {
  getPredictionStatsSummary,
  getSettings,
  listBacktestRuns,
  listPredictions,
  reconcilePredictions,
  saveSettings,
  upsertPendingPrediction,
} from './src/server/db.ts';
import {
  analyzeBarPriceAction,
  computeIndicatorSeries,
  getLatestIndicatorSnapshot,
} from './src/server/indicators.ts';
import {
  analyzeSingleTimeframeBias,
  generateNextCandlePrediction,
  runChronologicalBacktest,
  trainAndEvaluateModel,
} from './src/server/ml.ts';
import { aggregateCandles, fetchMarketFeed, getProviderStatus } from './src/server/providers.ts';

const VALID_TIMEFRAMES: Timeframe[] = ['1m', '3m', '5m', '15m'];
const VALID_MARKETS: MarketType[] = ['FOREX', 'OTC'];

function parseTimeframe(val: unknown): Timeframe {
  return VALID_TIMEFRAMES.includes(val as Timeframe) ? (val as Timeframe) : '1m';
}

function parseMarketType(val: unknown): MarketType {
  return VALID_MARKETS.includes(val as MarketType) ? (val as MarketType) : 'FOREX';
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  app.get('/api/assets', (_req, res) => {
    res.json({
      assets: ASSETS,
      providerStatus: getProviderStatus(),
    });
  });

  app.get('/api/settings', (_req, res) => {
    res.json({
      settings: getSettings(),
      providerStatus: getProviderStatus(),
    });
  });

  app.post('/api/settings', (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid settings payload' });
      return;
    }
    const updated = saveSettings({
      minConfidenceThreshold:
        typeof body.minConfidenceThreshold === 'number' ? body.minConfidenceThreshold : undefined,
      payoutPct: typeof body.payoutPct === 'number' ? body.payoutPct : undefined,
      mtfEnabled: typeof body.mtfEnabled === 'boolean' ? body.mtfEnabled : undefined,
      modelType: body.modelType === 'gbdt' || body.modelType === 'logistic' ? body.modelType : undefined,
      forexProvider:
        body.forexProvider === 'yahoo' ||
        body.forexProvider === 'twelvedata' ||
        body.forexProvider === 'finnhub'
          ? body.forexProvider
          : undefined,
      otcProvider:
        body.otcProvider === 'deriv' || body.otcProvider === 'custom_otc'
          ? body.otcProvider
          : undefined,
      autoRefreshSec: typeof body.autoRefreshSec === 'number' ? body.autoRefreshSec : undefined,
    });
    res.json({ settings: updated, providerStatus: getProviderStatus() });
  });

  app.get('/api/scan', async (req, res) => {
    try {
      const symbol = String(req.query.symbol || 'EUR/USD');
      const marketType = parseMarketType(req.query.marketType);
      const timeframe = parseTimeframe(req.query.timeframe);
      const forceRetrain = req.query.retrain === 'true';

      const asset = getAssetConfig(symbol, marketType);
      if (!asset) {
        res.status(400).json({ error: `Unsupported symbol ${symbol} for ${marketType}` });
        return;
      }

      const settings = getSettings();

      // Fetch primary timeframe + MTF timeframes (only fetch 5m/15m when needed; 3m derives from 1m)
      const need1m = timeframe === '1m' || timeframe === '3m' || settings.mtfEnabled;
      const need5m = timeframe === '5m' || settings.mtfEnabled;
      const need15m = timeframe === '15m' || settings.mtfEnabled;

      const emptyFeed = (tf: Timeframe): MarketFeedResult => ({
        available: false,
        provider: 'none',
        marketStatus: 'UNAVAILABLE',
        statusMessage: 'Not requested',
        symbol,
        marketType,
        timeframe: tf,
        currentPrice: null,
        volumeAvailable: false,
        candles: [],
        lastUpdated: Date.now(),
      });

      const [feed1m, rawFeed5m, rawFeed15m] = await Promise.all([
        need1m ? fetchMarketFeed({ symbol, marketType, timeframe: '1m' }) : Promise.resolve(emptyFeed('1m')),
        need5m ? fetchMarketFeed({ symbol, marketType, timeframe: '5m' }) : Promise.resolve(emptyFeed('5m')),
        need15m ? fetchMarketFeed({ symbol, marketType, timeframe: '15m' }) : Promise.resolve(emptyFeed('15m')),
      ]);

      let feed5m = rawFeed5m;
      if (!feed5m.available && feed1m.available && feed1m.candles.length >= 200) {
        const agg5 = aggregateCandles(feed1m.candles, TIMEFRAME_SECONDS['5m']);
        feed5m = {
          ...feed1m,
          timeframe: '5m',
          candles: agg5,
          currentPrice: agg5.length ? agg5[agg5.length - 1].close : feed1m.currentPrice,
        };
      }

      let feed15m = rawFeed15m;
      if (!feed15m.available && feed1m.available && feed1m.candles.length >= 600) {
        const agg15 = aggregateCandles(feed1m.candles, TIMEFRAME_SECONDS['15m']);
        feed15m = {
          ...feed1m,
          timeframe: '15m',
          candles: agg15,
          currentPrice: agg15.length ? agg15[agg15.length - 1].close : feed1m.currentPrice,
        };
      }

      let primaryFeed: MarketFeedResult;
      let candles3m: Candle[] = [];
      if (feed1m.available && feed1m.candles.length) {
        candles3m = aggregateCandles(feed1m.candles, TIMEFRAME_SECONDS['3m']);
      }

      if (timeframe === '1m') {
        primaryFeed = feed1m;
      } else if (timeframe === '3m') {
        primaryFeed = {
          ...feed1m,
          timeframe: '3m',
          candles: candles3m,
          currentPrice: candles3m.length ? candles3m[candles3m.length - 1].close : feed1m.currentPrice,
        };
      } else if (timeframe === '5m') {
        primaryFeed = feed5m;
      } else {
        primaryFeed = feed15m;
      }

      if (!primaryFeed.available || !primaryFeed.candles.length) {
        res.json({
          feed: primaryFeed,
          indicators: null,
          seriesOverlay: null,
          patterns: null,
          mtfAnalyses: [],
          prediction: null,
          modelMetrics: null,
          predictionStats: getPredictionStatsSummary(),
          settings,
        });
        return;
      }

      const tfSec = TIMEFRAME_SECONDS[timeframe];
      // Reconcile any previously recorded pending predictions whose target candle has closed
      reconcilePredictions(symbol, marketType, timeframe, primaryFeed.candles, tfSec);

      // Compute indicators & price action on primary timeframe
      const series = computeIndicatorSeries(primaryFeed.candles);
      const lastIdx = primaryFeed.candles.length - 1;
      const latestCandle = primaryFeed.candles[lastIdx];
      const indicatorSnapshot = getLatestIndicatorSnapshot(series, lastIdx);

      const bbUp = indicatorSnapshot.bbUpper;
      const bbLow = indicatorSnapshot.bbLower;
      if (bbUp !== null && bbLow !== null && bbUp > bbLow) {
        indicatorSnapshot.bbPercentB =
          Math.round(((latestCandle.close - bbLow) / (bbUp - bbLow)) * 1000) / 10;
      }
      if (series.volumeAvailable && series.volSma20[lastIdx] && series.volSma20[lastIdx]! > 0) {
        indicatorSnapshot.volumeRatio =
          Math.round((latestCandle.volume / series.volSma20[lastIdx]!) * 100) / 100;
      }

      const patterns = analyzeBarPriceAction(primaryFeed.candles, series, lastIdx);

      // Multi-timeframe analysis across 15m, 5m, 3m, 1m
      const mtfAnalyses: TimeframeAnalysis[] = [
        analyzeSingleTimeframeBias('15m', feed15m.available ? feed15m.candles : []),
        analyzeSingleTimeframeBias('5m', feed5m.available ? feed5m.candles : []),
        analyzeSingleTimeframeBias('3m', candles3m),
        analyzeSingleTimeframeBias('1m', feed1m.available ? feed1m.candles : []),
      ];

      // Generate ML next-candle prediction
      const prediction = generateNextCandlePrediction({
        symbol,
        marketType,
        timeframe,
        candles: primaryFeed.candles,
        mtfAnalyses,
        mtfEnabled: settings.mtfEnabled,
        minConfidenceThreshold: settings.minConfidenceThreshold,
        modelType: settings.modelType,
        payoutPct: settings.payoutPct,
        forceRetrain,
      });

      // Record live prediction before the next candle opens when market is active
      if (primaryFeed.marketStatus === 'OPEN' && !prediction.insufficientData) {
        prediction.id = upsertPendingPrediction(prediction);
      }

      // Extract model metrics for display
      const trained = trainAndEvaluateModel({
        symbol,
        marketType,
        timeframe,
        modelType: settings.modelType,
        candles: primaryFeed.candles,
        confidenceThreshold: settings.minConfidenceThreshold,
        payoutPct: settings.payoutPct,
        forceRetrain: false,
      });

      // Send chart overlay lines aligned with candles (last 250 bars for crisp chart performance)
      const chartStart = Math.max(0, primaryFeed.candles.length - 250);
      const chartCandles = primaryFeed.candles.slice(chartStart);
      const overlay = {
        ema9: chartCandles.map((c, idx) => ({ time: c.time, value: series.ema9[chartStart + idx] })),
        ema21: chartCandles.map((c, idx) => ({ time: c.time, value: series.ema21[chartStart + idx] })),
        ema50: chartCandles.map((c, idx) => ({ time: c.time, value: series.ema50[chartStart + idx] })),
        ema200: chartCandles.map((c, idx) => ({ time: c.time, value: series.ema200[chartStart + idx] })),
        bbUpper: chartCandles.map((c, idx) => ({ time: c.time, value: series.bbUpper[chartStart + idx] })),
        bbLower: chartCandles.map((c, idx) => ({ time: c.time, value: series.bbLower[chartStart + idx] })),
      };

      res.json({
        feed: {
          ...primaryFeed,
          candles: chartCandles,
          totalStoredCandles: primaryFeed.candles.length,
        },
        indicators: indicatorSnapshot,
        seriesOverlay: overlay,
        patterns,
        mtfAnalyses,
        prediction,
        modelMetrics: trained ? trained.metrics : null,
        predictionStats: getPredictionStatsSummary(),
        settings,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unexpected server error during scan',
      });
    }
  });

  app.post('/api/backtest', async (req, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const symbol = String(body.symbol || 'EUR/USD');
      const marketType = parseMarketType(body.marketType);
      const timeframe = parseTimeframe(body.timeframe);
      const settings = getSettings();
      const modelType: ModelType =
        body.modelType === 'logistic' || body.modelType === 'gbdt' ? body.modelType : settings.modelType;
      const confidenceThreshold =
        typeof body.confidenceThreshold === 'number'
          ? Math.min(90, Math.max(50, body.confidenceThreshold))
          : settings.minConfidenceThreshold;
      const payoutPct =
        typeof body.payoutPct === 'number' ? Math.min(100, Math.max(50, body.payoutPct)) : settings.payoutPct;

      let candles: Candle[] = [];
      if (timeframe === '3m') {
        const feed1m = await fetchMarketFeed({ symbol, marketType, timeframe: '1m' });
        if (!feed1m.available) {
          res.status(400).json({ error: feed1m.error || feed1m.statusMessage });
          return;
        }
        candles = aggregateCandles(feed1m.candles, TIMEFRAME_SECONDS['3m']);
      } else {
        const feed = await fetchMarketFeed({ symbol, marketType, timeframe });
        if (!feed.available) {
          res.status(400).json({ error: feed.error || feed.statusMessage });
          return;
        }
        candles = feed.candles;
      }

      const backtest = runChronologicalBacktest({
        symbol,
        marketType,
        timeframe,
        modelType,
        candles,
        confidenceThreshold,
        payoutPct,
      });

      if (!backtest) {
        res.status(400).json({
          error: `Insufficient historical candles (${candles.length}) for chronological out-of-sample backtesting (minimum ~140 required).`,
        });
        return;
      }

      res.json({ backtest });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to execute chronological backtest',
      });
    }
  });

  app.get('/api/backtest/history', (_req, res) => {
    res.json({ runs: listBacktestRuns(30) });
  });

  app.get('/api/predictions', (req, res) => {
    const symbol = typeof req.query.symbol === 'string' && req.query.symbol ? req.query.symbol : undefined;
    const marketType =
      typeof req.query.marketType === 'string' && req.query.marketType ? req.query.marketType : undefined;
    const timeframe =
      typeof req.query.timeframe === 'string' && req.query.timeframe ? req.query.timeframe : undefined;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;

    res.json({
      predictions: listPredictions({ symbol, marketType, timeframe, limit }),
      stats: getPredictionStatsSummary(),
    });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('/{*splat}', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`ApexCandle server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
