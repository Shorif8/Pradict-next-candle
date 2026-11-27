import { WebSocket } from 'ws';
import type {
  Candle,
  ForexProviderId,
  MarketFeedResult,
  MarketType,
  OtcProviderId,
  ProviderStatus,
  Timeframe,
} from '../types/trading.ts';
import { getAssetConfig, TIMEFRAME_SECONDS } from './assets.ts';
import { getSettings, getStoredCandles, upsertCandles } from './db.ts';

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (host === '169.254.169.254') return true;
  const ipv4Match = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function validateExternalUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS URLs are supported for custom OTC REST endpoints.');
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    throw new Error('Blocked private or loopback address for OTC endpoint.');
  }
  return parsed;
}

export function getProviderStatus(): ProviderStatus {
  const settings = getSettings();
  return {
    forexProvider: settings.forexProvider,
    otcProvider: settings.otcProvider,
    configuredKeys: {
      twelveData: Boolean(process.env.TWELVE_DATA_API_KEY?.trim()),
      finnhub: Boolean(process.env.FINNHUB_API_KEY?.trim()),
      derivAppId: Boolean(process.env.DERIV_APP_ID?.trim()),
      customOtcUrl: Boolean(process.env.OTC_BROKER_API_URL?.trim()),
      customOtcKey: Boolean(process.env.OTC_BROKER_API_KEY?.trim()),
    },
  };
}

export function aggregateCandles(sourceCandles: Candle[], targetTfSeconds: number): Candle[] {
  if (!sourceCandles.length) return [];
  const buckets = new Map<number, Candle>();
  for (const c of sourceCandles) {
    const bucketTime = Math.floor(c.time / targetTfSeconds) * targetTfSeconds;
    const existing = buckets.get(bucketTime);
    if (!existing) {
      buckets.set(bucketTime, {
        time: bucketTime,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume ?? 0,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume ?? 0;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

function determineForexMarketStatus(candles: Candle[], tfSeconds: number): {
  marketStatus: 'OPEN' | 'CLOSED' | 'DELAYED';
  statusMessage: string;
} {
  const now = new Date();
  const day = now.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const hour = now.getUTCHours();
  const isWeekend = day === 6 || (day === 5 && hour >= 22) || (day === 0 && hour < 22);

  if (!candles.length) {
    return {
      marketStatus: isWeekend ? 'CLOSED' : 'DELAYED',
      statusMessage: isWeekend ? 'Forex weekend market closure (UTC Fri 22:00 – Sun 22:00)' : 'Waiting for market candles',
    };
  }

  const latestTime = candles[candles.length - 1].time;
  const ageSec = Math.floor(Date.now() / 1000) - latestTime;
  if (isWeekend && ageSec > 1800) {
    return {
      marketStatus: 'CLOSED',
      statusMessage: 'Forex weekend closed — showing last closed session candles',
    };
  }
  if (ageSec > Math.max(tfSeconds * 4, 1200)) {
    return {
      marketStatus: 'DELAYED',
      statusMessage: `Feed delayed by ${Math.round(ageSec / 60)}m`,
    };
  }
  return {
    marketStatus: 'OPEN',
    statusMessage: 'Live Forex session active',
  };
}

const FEED_CACHE_TTL_MS: Record<Timeframe, number> = {
  '1m': 14_000,
  '3m': 25_000,
  '5m': 50_000,
  '15m': 110_000,
};

const feedCache = new Map<string, { expiresAt: number; result: MarketFeedResult }>();
const inFlightFetches = new Map<string, Promise<MarketFeedResult>>();
const providerCooldownUntil = new Map<string, number>();

function isRateLimitError(msg: string): boolean {
  const m = msg.toLowerCase();
  return m.includes('429') || m.includes('rate limit') || m.includes('credits') || m.includes('too many');
}

function isProviderCoolingDown(provider: string): boolean {
  const until = providerCooldownUntil.get(provider) ?? 0;
  return Date.now() < until;
}

function setProviderCooldown(provider: string, seconds = 65): void {
  providerCooldownUntil.set(provider, Date.now() + seconds * 1000);
}

async function fetchKrakenCandles(krakenPair: string, timeframe: Timeframe): Promise<{
  candles: Candle[];
  currentPrice: number | null;
  volumeAvailable: boolean;
}> {
  const interval = timeframe === '15m' ? 15 : timeframe === '5m' ? 5 : 1;
  const resp = await fetch(
    `https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(krakenPair)}&interval=${interval}`,
    { signal: AbortSignal.timeout(7000) }
  );
  if (!resp.ok) {
    throw new Error(`Kraken returned HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as {
    error?: string[];
    result?: Record<string, Array<[number, string, string, string, string, string, string, number]>>;
  };
  if (json.error?.length || !json.result) {
    throw new Error(json.error?.join(', ') || `Kraken returned empty result for ${krakenPair}`);
  }
  const key = Object.keys(json.result).find((k) => k !== 'last');
  if (!key) throw new Error(`Kraken pair ${krakenPair} not found`);
  const rows = json.result[key];
  if (!Array.isArray(rows) || !rows.length) {
    throw new Error(`Kraken returned 0 candles for ${krakenPair}`);
  }
  let nonZeroVol = 0;
  const parsed = rows.map((r) => {
    const vol = Number(r[6] ?? 0);
    if (vol > 0) nonZeroVol++;
    return {
      time: Number(r[0]),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: vol,
    };
  });
  const candles = aggregateCandles(parsed, TIMEFRAME_SECONDS[timeframe]);
  return {
    candles,
    currentPrice: candles.length ? candles[candles.length - 1].close : null,
    volumeAvailable: nonZeroVol > 5,
  };
}

async function fetchKraken1mCandles(krakenPair: string): Promise<Candle[]> {
  try {
    const res = await fetchKrakenCandles(krakenPair, '1m');
    return res.candles;
  } catch {
    return [];
  }
}

const KRAKEN_PAIR_MAP: Record<string, string> = {
  'EURUSD=X': 'EURUSD',
  'GBPUSD=X': 'GBPUSD',
  'USDCAD=X': 'USDCAD',
  'AUDUSD=X': 'AUDUSD',
  'USDCHF=X': 'USDCHF',
};

async function fetchYahooCandles(yahooSymbol: string, timeframe: Timeframe): Promise<{
  candles: Candle[];
  currentPrice: number | null;
  volumeAvailable: boolean;
}> {
  const interval = timeframe === '3m' ? '1m' : timeframe;
  const range = interval === '1m' ? '5d' : '1mo';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=${interval}&range=${range}`;

  const resp = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ApexCandleScanner/1.0)' },
    signal: AbortSignal.timeout(10000),
  });

  if (!resp.ok) {
    throw new Error(`Yahoo Finance returned HTTP ${resp.status} for ${yahooSymbol}`);
  }

  const json = (await resp.json()) as {
    chart?: {
      error?: { description?: string };
      result?: Array<{
        meta?: { regularMarketPrice?: number };
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            open?: Array<number | null>;
            high?: Array<number | null>;
            low?: Array<number | null>;
            close?: Array<number | null>;
            volume?: Array<number | null>;
          }>;
        };
      }>;
    };
  };

  if (json.chart?.error) {
    throw new Error(json.chart.error.description || `Yahoo error for ${yahooSymbol}`);
  }

  const result = json.chart?.result?.[0];
  const timestamps = result?.timestamp ?? [];
  const quote = result?.indicators?.quote?.[0];
  if (!timestamps.length || !quote) {
    throw new Error(`No candlestick data returned by Yahoo Finance for ${yahooSymbol}`);
  }

  const rawCandles: Candle[] = [];
  let nonZeroVolumeCount = 0;
  let flatSnapshotCount = 0;

  for (let i = 0; i < timestamps.length; i++) {
    const t = timestamps[i];
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    const v = quote.volume?.[i] ?? 0;
    if (
      typeof t === 'number' &&
      typeof o === 'number' &&
      typeof h === 'number' &&
      typeof l === 'number' &&
      typeof c === 'number' &&
      Number.isFinite(o) &&
      Number.isFinite(h) &&
      Number.isFinite(l) &&
      Number.isFinite(c)
    ) {
      if (v > 0) nonZeroVolumeCount++;
      if (o === h && h === l && l === c) flatSnapshotCount++;
      rawCandles.push({ time: t, open: o, high: h, low: l, close: c, volume: v });
    }
  }

  // Yahoo Finance `=X` 1m endpoints often emit snapshot prices (o=h=l=c).
  // Reconstruct continuous bar opens from prior close so close-to-close movement is preserved.
  if (rawCandles.length > 10 && flatSnapshotCount > rawCandles.length * 0.85) {
    for (let i = 1; i < rawCandles.length; i++) {
      const prevClose = rawCandles[i - 1].close;
      const curClose = rawCandles[i].close;
      rawCandles[i].open = prevClose;
      rawCandles[i].high = Math.max(prevClose, curClose);
      rawCandles[i].low = Math.min(prevClose, curClose);
    }
  }

  // Enrich 1m/3m with Kraken Spot FX real intra-bar OHLCV where available
  const krakenPair = KRAKEN_PAIR_MAP[yahooSymbol];
  if (interval === '1m' && krakenPair) {
    const krakenBars = await fetchKraken1mCandles(krakenPair);
    if (krakenBars.length > 0) {
      const merged = new Map<number, Candle>();
      for (const c of rawCandles) {
        merged.set(Math.floor(c.time / 60) * 60, { ...c, time: Math.floor(c.time / 60) * 60 });
      }
      for (const k of krakenBars) {
        merged.set(k.time, k);
        if (k.volume > 0) nonZeroVolumeCount++;
      }
      rawCandles.length = 0;
      rawCandles.push(...Array.from(merged.values()).sort((a, b) => a.time - b.time));
    }
  }

  const tfSec = TIMEFRAME_SECONDS[timeframe];
  const candles = aggregateCandles(rawCandles, tfSec);
  const currentPrice =
    (krakenPair && candles.length ? candles[candles.length - 1].close : result?.meta?.regularMarketPrice) ??
    (candles.length ? candles[candles.length - 1].close : null);
  return {
    candles,
    currentPrice,
    volumeAvailable: nonZeroVolumeCount > Math.max(5, rawCandles.length * 0.08),
  };
}

async function fetchTwelveDataCandles(tdSymbol: string, timeframe: Timeframe): Promise<{
  candles: Candle[];
  currentPrice: number | null;
  volumeAvailable: boolean;
}> {
  const apiKey = process.env.TWELVE_DATA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('TWELVE_DATA_API_KEY is not configured in environment variables.');
  }
  const interval = timeframe === '3m' ? '1min' : timeframe === '1m' ? '1min' : timeframe === '5m' ? '5min' : '15min';
  const outputsize = timeframe === '3m' ? 1500 : 1000;
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(tdSymbol)}&interval=${interval}&outputsize=${outputsize}&format=JSON&apikey=${encodeURIComponent(apiKey)}`;

  const resp = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!resp.ok) {
    throw new Error(`Twelve Data returned HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as {
    status?: string;
    message?: string;
    values?: Array<{ datetime: string; open: string; high: string; low: string; close: string; volume?: string }>;
  };

  if (json.status === 'error' || !json.values?.length) {
    throw new Error(json.message || `Twelve Data returned no candles for ${tdSymbol}`);
  }

  const parsed: Candle[] = [];
  let nonZeroVol = 0;
  for (const row of json.values) {
    const t = Math.floor(new Date(row.datetime.replace(' ', 'T') + 'Z').getTime() / 1000);
    const o = Number(row.open);
    const h = Number(row.high);
    const l = Number(row.low);
    const c = Number(row.close);
    const v = Number(row.volume ?? 0);
    if (Number.isFinite(t) && Number.isFinite(o) && Number.isFinite(c)) {
      if (v > 0) nonZeroVol++;
      parsed.push({ time: t, open: o, high: h, low: l, close: c, volume: v });
    }
  }
  parsed.sort((a, b) => a.time - b.time);
  const candles = aggregateCandles(parsed, TIMEFRAME_SECONDS[timeframe]);
  return {
    candles,
    currentPrice: candles.length ? candles[candles.length - 1].close : null,
    volumeAvailable: nonZeroVol > 5,
  };
}

async function fetchFinnhubCandles(fhSymbol: string, timeframe: Timeframe): Promise<{
  candles: Candle[];
  currentPrice: number | null;
  volumeAvailable: boolean;
}> {
  const apiKey = process.env.FINNHUB_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('FINNHUB_API_KEY is not configured in environment variables.');
  }
  const resolution = timeframe === '3m' ? '1' : timeframe === '1m' ? '1' : timeframe === '5m' ? '5' : '15';
  const to = Math.floor(Date.now() / 1000);
  const from = to - (resolution === '1' ? 86400 * 3 : 86400 * 14);
  const url = `https://finnhub.io/api/v1/forex/candle?symbol=${encodeURIComponent(fhSymbol)}&resolution=${resolution}&from=${from}&to=${to}&token=${encodeURIComponent(apiKey)}`;

  const resp = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!resp.ok) {
    throw new Error(`Finnhub returned HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as {
    s?: string;
    t?: number[];
    o?: number[];
    h?: number[];
    l?: number[];
    c?: number[];
    v?: number[];
  };
  if (json.s !== 'ok' || !json.t?.length) {
    throw new Error(`Finnhub returned status "${json.s || 'empty'}" for ${fhSymbol}`);
  }

  const parsed: Candle[] = [];
  let nonZeroVol = 0;
  for (let i = 0; i < json.t.length; i++) {
    const v = json.v?.[i] ?? 0;
    if (v > 0) nonZeroVol++;
    parsed.push({
      time: json.t[i],
      open: json.o![i],
      high: json.h![i],
      low: json.l![i],
      close: json.c![i],
      volume: v,
    });
  }
  const candles = aggregateCandles(parsed, TIMEFRAME_SECONDS[timeframe]);
  return {
    candles,
    currentPrice: candles.length ? candles[candles.length - 1].close : null,
    volumeAvailable: nonZeroVol > 5,
  };
}

async function fetchDerivOtcCandles(derivSymbol: string, timeframe: Timeframe): Promise<Candle[]> {
  const appId = process.env.DERIV_APP_ID?.trim() || '1089';
  const granularity = TIMEFRAME_SECONDS[timeframe];

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(appId)}`, {
      headers: {
        Origin: 'https://api.deriv.com',
        'User-Agent': 'Mozilla/5.0 (compatible; ApexCandleScanner/1.0)',
      },
      handshakeTimeout: 6000,
    });

    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      reject(new Error('Deriv WebSocket request timed out after 7s'));
    }, 7000);

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          ticks_history: derivSymbol,
          adjust_start_time: 1,
          count: 1000,
          end: 'latest',
          granularity,
          style: 'candles',
        })
      );
    });

    ws.on('message', (data) => {
      clearTimeout(timer);
      try {
        const msg = JSON.parse(data.toString()) as {
          error?: { message?: string };
          candles?: Array<{ epoch: number; open: number; high: number; low: number; close: number }>;
        };
        ws.close();
        if (msg.error) {
          reject(new Error(msg.error.message || 'Deriv API returned an error'));
          return;
        }
        if (!msg.candles?.length) {
          reject(new Error(`No candles returned by Deriv for ${derivSymbol}`));
          return;
        }
        const candles: Candle[] = msg.candles.map((c) => ({
          time: Number(c.epoch),
          open: Number(c.open),
          high: Number(c.high),
          low: Number(c.low),
          close: Number(c.close),
          volume: 0,
        }));
        resolve(candles);
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Failed to parse Deriv response'));
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Deriv WebSocket unavailable: ${err.message}`));
    });
  });
}

async function fetchCustomOtcBrokerCandles(assetSymbol: string, timeframe: Timeframe): Promise<Candle[]> {
  const baseUrl = process.env.OTC_BROKER_API_URL?.trim();
  if (!baseUrl) {
    throw new Error(
      'No compatible broker OTC feed configured. Set OTC_BROKER_API_URL (and optional OTC_BROKER_API_KEY) on the server to stream real broker OTC candles.'
    );
  }
  const validated = validateExternalUrl(baseUrl);
  validated.searchParams.set('symbol', assetSymbol);
  validated.searchParams.set('timeframe', timeframe);

  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = process.env.OTC_BROKER_API_KEY?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const resp = await fetch(validated.toString(), { headers, signal: AbortSignal.timeout(8000) });
  if (!resp.ok) {
    throw new Error(`Custom OTC Broker endpoint returned HTTP ${resp.status}`);
  }
  const payload = (await resp.json()) as { candles?: Candle[] } | Candle[];
  const list = Array.isArray(payload) ? payload : payload.candles;
  if (!Array.isArray(list) || !list.length) {
    throw new Error(`Custom OTC Broker feed does not support or returned no candles for ${assetSymbol}`);
  }
  return aggregateCandles(
    list.map((c) => ({
      time: Number(c.time),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number(c.volume ?? 0),
    })),
    TIMEFRAME_SECONDS[timeframe]
  );
}

export async function fetchMarketFeed(params: {
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  forexProvider?: ForexProviderId;
  otcProvider?: OtcProviderId;
}): Promise<MarketFeedResult> {
  const settings = getSettings();
  const asset = getAssetConfig(params.symbol, params.marketType);
  if (!asset) {
    return {
      available: false,
      provider: 'none',
      marketStatus: 'UNAVAILABLE',
      statusMessage: `Unsupported asset ${params.symbol} (${params.marketType})`,
      symbol: params.symbol,
      marketType: params.marketType,
      timeframe: params.timeframe,
      currentPrice: null,
      volumeAvailable: false,
      candles: [],
      error: `Asset ${params.symbol} is not registered for ${params.marketType}.`,
      lastUpdated: Date.now(),
    };
  }

  if (params.marketType === 'OTC') {
    const otcProvider = params.otcProvider ?? settings.otcProvider;
    const customSym = asset.providerSymbol.custom_otc;
    const derivSym = asset.providerSymbol.deriv;

    // Strictly refuse to substitute regular Forex prices for OTC assets
    if (otcProvider === 'deriv' && derivSym) {
      try {
        const candles = await fetchDerivOtcCandles(derivSym, params.timeframe);
        upsertCandles(params.symbol, 'OTC', params.timeframe, candles, 'deriv');
        const stored = getStoredCandles(params.symbol, 'OTC', params.timeframe, 4000);
        return {
          available: true,
          provider: 'Deriv Official WebSocket API',
          marketStatus: 'OPEN',
          statusMessage: '24/7 Broker Synthetic / OTC stream active',
          symbol: params.symbol,
          marketType: 'OTC',
          timeframe: params.timeframe,
          currentPrice: stored[stored.length - 1]?.close ?? null,
          volumeAvailable: false,
          candles: stored,
          lastUpdated: Date.now(),
        };
      } catch (err) {
        return {
          available: false,
          provider: 'Deriv Official WebSocket API',
          marketStatus: 'UNAVAILABLE',
          statusMessage: 'OTC Broker Feed Unavailable',
          symbol: params.symbol,
          marketType: 'OTC',
          timeframe: params.timeframe,
          currentPrice: null,
          volumeAvailable: false,
          candles: [],
          error: `${err instanceof Error ? err.message : 'Deriv connection failed'}. Regular Forex prices are never substituted for OTC instruments.`,
          lastUpdated: Date.now(),
        };
      }
    }

    if (customSym) {
      try {
        const candles = await fetchCustomOtcBrokerCandles(customSym, params.timeframe);
        upsertCandles(params.symbol, 'OTC', params.timeframe, candles, 'custom_otc');
        const stored = getStoredCandles(params.symbol, 'OTC', params.timeframe, 4000);
        return {
          available: true,
          provider: 'Custom Compatible OTC Broker Feed',
          marketStatus: 'OPEN',
          statusMessage: '24/7 Broker OTC feed active',
          symbol: params.symbol,
          marketType: 'OTC',
          timeframe: params.timeframe,
          currentPrice: stored[stored.length - 1]?.close ?? null,
          volumeAvailable: stored.some((c) => c.volume > 0),
          candles: stored,
          lastUpdated: Date.now(),
        };
      } catch (err) {
        return {
          available: false,
          provider: 'Custom OTC Broker Feed',
          marketStatus: 'UNAVAILABLE',
          statusMessage: 'OTC asset requires compatible broker feed',
          symbol: params.symbol,
          marketType: 'OTC',
          timeframe: params.timeframe,
          currentPrice: null,
          volumeAvailable: false,
          candles: [],
          error: `${err instanceof Error ? err.message : 'OTC feed unavailable'} Regular Forex prices are not substituted for OTC assets.`,
          lastUpdated: Date.now(),
        };
      }
    }

    return {
      available: false,
      provider: otcProvider,
      marketStatus: 'UNAVAILABLE',
      statusMessage: `${params.symbol} unavailable on selected OTC provider`,
      symbol: params.symbol,
      marketType: 'OTC',
      timeframe: params.timeframe,
      currentPrice: null,
      volumeAvailable: false,
      candles: [],
      error: `${params.symbol} is not supported by the ${otcProvider} OTC data provider. Configure OTC_BROKER_API_URL or switch to a supported Deriv OTC asset.`,
      lastUpdated: Date.now(),
    };
  }

  // FOREX Market Feed with TTL cache, request coalescing, and automatic failover
  const primaryProvider = params.forexProvider ?? settings.forexProvider;
  const cacheKey = `FOREX:${params.symbol}:${params.timeframe}:${primaryProvider}`;
  const cached = feedCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.result;
  }

  const existingFlight = inFlightFetches.get(cacheKey);
  if (existingFlight) {
    return existingFlight;
  }

  const task = (async (): Promise<MarketFeedResult> => {
    const candidates: Array<'twelvedata' | 'finnhub' | 'yahoo' | 'kraken'> = [];
    const addCandidate = (p: 'twelvedata' | 'finnhub' | 'yahoo' | 'kraken') => {
      if (!candidates.includes(p)) candidates.push(p);
    };

    addCandidate(primaryProvider);
    if (process.env.TWELVE_DATA_API_KEY?.trim()) addCandidate('twelvedata');
    if (process.env.FINNHUB_API_KEY?.trim()) addCandidate('finnhub');
    addCandidate('yahoo');
    if (asset.providerSymbol.yahoo && KRAKEN_PAIR_MAP[asset.providerSymbol.yahoo]) {
      addCandidate('kraken');
    }

    const errors: string[] = [];

    for (const candidate of candidates) {
      if (isProviderCoolingDown(candidate)) {
        errors.push(`${candidate}: cooling down after rate limit`);
        continue;
      }
      if (candidate === 'twelvedata' && !process.env.TWELVE_DATA_API_KEY?.trim()) continue;
      if (candidate === 'finnhub' && !process.env.FINNHUB_API_KEY?.trim()) continue;

      try {
        let fetched: { candles: Candle[]; currentPrice: number | null; volumeAvailable: boolean };
        let providerName: string;

        if (candidate === 'twelvedata') {
          const sym = asset.providerSymbol.twelvedata;
          if (!sym) continue;
          fetched = await fetchTwelveDataCandles(sym, params.timeframe);
          providerName = 'Twelve Data';
        } else if (candidate === 'finnhub') {
          const sym = asset.providerSymbol.finnhub;
          if (!sym) continue;
          fetched = await fetchFinnhubCandles(sym, params.timeframe);
          providerName = 'Finnhub';
        } else if (candidate === 'kraken') {
          const krakenPair = asset.providerSymbol.yahoo ? KRAKEN_PAIR_MAP[asset.providerSymbol.yahoo] : undefined;
          if (!krakenPair) continue;
          fetched = await fetchKrakenCandles(krakenPair, params.timeframe);
          providerName = 'Kraken Spot FX';
        } else {
          const sym = asset.providerSymbol.yahoo;
          if (!sym) continue;
          fetched = await fetchYahooCandles(sym, params.timeframe);
          providerName = params.symbol === 'XAU/USD' ? 'Yahoo Finance (GC=F Gold Proxy)' : 'Yahoo Finance';
        }

        upsertCandles(params.symbol, 'FOREX', params.timeframe, fetched.candles, candidate);
        const stored = getStoredCandles(params.symbol, 'FOREX', params.timeframe, 4000);
        const tfSec = TIMEFRAME_SECONDS[params.timeframe];
        const status = determineForexMarketStatus(stored, tfSec);

        const result: MarketFeedResult = {
          available: true,
          provider: candidate === primaryProvider ? providerName : `${providerName} (Failover)`,
          marketStatus: status.marketStatus,
          statusMessage: status.statusMessage,
          symbol: params.symbol,
          marketType: 'FOREX',
          timeframe: params.timeframe,
          currentPrice: fetched.currentPrice ?? stored[stored.length - 1]?.close ?? null,
          volumeAvailable: fetched.volumeAvailable,
          candles: stored,
          lastUpdated: Date.now(),
        };

        feedCache.set(cacheKey, {
          expiresAt: Date.now() + FEED_CACHE_TTL_MS[params.timeframe],
          result,
        });
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${candidate}: ${msg}`);
        if (isRateLimitError(msg)) {
          setProviderCooldown(candidate, 65);
        }
      }
    }

    // If all upstream feeds are temporarily rate-limited, serve stored real SQLite history if available
    const storedFallback = getStoredCandles(params.symbol, 'FOREX', params.timeframe, 4000);
    if (storedFallback.length >= 60) {
      const result: MarketFeedResult = {
        available: true,
        provider: 'Local Cached History',
        marketStatus: 'DELAYED',
        statusMessage: 'Upstream feed rate-limited — showing cached real candles during cooldown',
        symbol: params.symbol,
        marketType: 'FOREX',
        timeframe: params.timeframe,
        currentPrice: storedFallback[storedFallback.length - 1].close,
        volumeAvailable: storedFallback.some((c) => c.volume > 0),
        candles: storedFallback,
        lastUpdated: Date.now(),
      };
      feedCache.set(cacheKey, { expiresAt: Date.now() + 12_000, result });
      return result;
    }

    return {
      available: false,
      provider: primaryProvider,
      marketStatus: 'UNAVAILABLE',
      statusMessage: 'External Forex feed error',
      symbol: params.symbol,
      marketType: 'FOREX',
      timeframe: params.timeframe,
      currentPrice: null,
      volumeAvailable: false,
      candles: [],
      error: errors[0] || 'Failed to fetch live Forex candles.',
      lastUpdated: Date.now(),
    };
  })();

  inFlightFetches.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightFetches.delete(cacheKey);
  }
}
