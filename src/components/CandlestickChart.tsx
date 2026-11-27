import { useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  LineSeries,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Candle, PatternSummary } from '../types/trading.ts';

export interface SeriesOverlayData {
  ema9: Array<{ time: number; value: number | null }>;
  ema21: Array<{ time: number; value: number | null }>;
  ema50: Array<{ time: number; value: number | null }>;
  ema200: Array<{ time: number; value: number | null }>;
  bbUpper: Array<{ time: number; value: number | null }>;
  bbLower: Array<{ time: number; value: number | null }>;
}

interface CandlestickChartProps {
  candles: Candle[];
  overlay: SeriesOverlayData | null;
  patterns: PatternSummary | null;
  pipPrecision: number;
  darkMode: boolean;
  symbol: string;
  timeframe: string;
}

export function CandlestickChart({
  candles,
  overlay,
  patterns,
  pipPrecision,
  darkMode,
  symbol,
  timeframe,
}: CandlestickChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const ema9Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const ema21Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const ema50Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const ema200Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const bbUpRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbLowRef = useRef<ISeriesApi<'Line'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const lastViewKeyRef = useRef<string>('');

  const [showEma9, setShowEma9] = useState(true);
  const [showEma21, setShowEma21] = useState(true);
  const [showEma50, setShowEma50] = useState(true);
  const [showEma200, setShowEma200] = useState(false);
  const [showBb, setShowBb] = useState(true);
  const [showSR, setShowSR] = useState(true);
  const [hoverBar, setHoverBar] = useState<Candle | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: el.clientWidth,
      height: 430,
      layout: {
        background: { type: ColorType.Solid, color: darkMode ? '#0F1623' : '#FFFFFF' },
        textColor: darkMode ? '#94A3B8' : '#475569',
        fontFamily: 'JetBrains Mono, ui-monospace, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: darkMode ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.06)' },
        horzLines: { color: darkMode ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.06)' },
      },
      crosshair: {
        mode: 0,
      },
      rightPriceScale: {
        borderColor: darkMode ? 'rgba(148, 163, 184, 0.16)' : 'rgba(15, 23, 42, 0.12)',
      },
      timeScale: {
        borderColor: darkMode ? 'rgba(148, 163, 184, 0.16)' : 'rgba(15, 23, 42, 0.12)',
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#16A34A',
      downColor: '#DC2626',
      borderUpColor: '#16A34A',
      borderDownColor: '#DC2626',
      wickUpColor: '#16A34A',
      wickDownColor: '#DC2626',
      priceFormat: {
        type: 'price',
        precision: pipPrecision,
        minMove: Number((1 / Math.pow(10, pipPrecision)).toFixed(pipPrecision)),
      },
    });

    const ema9Series = chart.addSeries(LineSeries, { color: '#38BDF8', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
    const ema21Series = chart.addSeries(LineSeries, { color: '#F59E0B', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
    const ema50Series = chart.addSeries(LineSeries, { color: '#A855F7', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
    const ema200Series = chart.addSeries(LineSeries, { color: '#EC4899', lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
    const bbUpSeries = chart.addSeries(LineSeries, { color: 'rgba(148, 163, 184, 0.45)', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
    const bbLowSeries = chart.addSeries(LineSeries, { color: 'rgba(148, 163, 184, 0.45)', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    ema9Ref.current = ema9Series;
    ema21Ref.current = ema21Series;
    ema50Ref.current = ema50Series;
    ema200Ref.current = ema200Series;
    bbUpRef.current = bbUpSeries;
    bbLowRef.current = bbLowSeries;

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !param.seriesData) {
        setHoverBar(null);
        return;
      }
      const bar = param.seriesData.get(candleSeries) as
        | { time: number; open: number; high: number; low: number; close: number }
        | undefined;
      if (bar) {
        setHoverBar({
          time: Number(bar.time),
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: 0,
        });
      }
    });

    const observer = new ResizeObserver(() => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({ width: containerRef.current.clientWidth });
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [darkMode, pipPrecision]);

  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const chart = chartRef.current;
    if (!candleSeries || !chart || !candles.length) return;

    candleSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    const mapLine = (pts: Array<{ time: number; value: number | null }> | undefined, enabled: boolean) => {
      if (!enabled || !pts) return [];
      return pts
        .filter((p): p is { time: number; value: number } => p.value !== null && Number.isFinite(p.value))
        .map((p) => ({ time: p.time as UTCTimestamp, value: p.value }));
    };

    ema9Ref.current?.setData(mapLine(overlay?.ema9, showEma9));
    ema21Ref.current?.setData(mapLine(overlay?.ema21, showEma21));
    ema50Ref.current?.setData(mapLine(overlay?.ema50, showEma50));
    ema200Ref.current?.setData(mapLine(overlay?.ema200, showEma200));
    bbUpRef.current?.setData(mapLine(overlay?.bbUpper, showBb));
    bbLowRef.current?.setData(mapLine(overlay?.bbLower, showBb));

    // Update S/R Price Lines
    for (const pl of priceLinesRef.current) {
      candleSeries.removePriceLine(pl);
    }
    priceLinesRef.current = [];

    if (showSR && patterns) {
      if (patterns.nearestResistance !== null) {
        priceLinesRef.current.push(
          candleSeries.createPriceLine({
            price: patterns.nearestResistance,
            color: '#EF4444',
            lineWidth: 1,
            lineStyle: 2,
            axisLabelVisible: true,
            title: 'Resistance',
          })
        );
      }
      if (patterns.nearestSupport !== null) {
        priceLinesRef.current.push(
          candleSeries.createPriceLine({
            price: patterns.nearestSupport,
            color: '#22C55E',
            lineWidth: 1,
            lineStyle: 2,
            axisLabelVisible: true,
            title: 'Support',
          })
        );
      }
    }

    const viewKey = `${symbol}:${timeframe}`;
    if (lastViewKeyRef.current !== viewKey) {
      lastViewKeyRef.current = viewKey;
      const visibleCount = Math.min(candles.length, 90);
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, candles.length - visibleCount),
        to: candles.length + 3,
      });
    }
  }, [candles, overlay, patterns, showEma9, showEma21, showEma50, showEma200, showBb, showSR, symbol, timeframe]);

  const activeBar = hoverBar ?? candles[candles.length - 1];

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#0F1623] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
          {activeBar ? (
            <>
              <span className="text-slate-500 dark:text-slate-400">
                O <strong className="text-slate-900 dark:text-slate-100 font-medium">{activeBar.open.toFixed(pipPrecision)}</strong>
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                H <strong className="text-slate-900 dark:text-slate-100 font-medium">{activeBar.high.toFixed(pipPrecision)}</strong>
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                L <strong className="text-slate-900 dark:text-slate-100 font-medium">{activeBar.low.toFixed(pipPrecision)}</strong>
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                C{' '}
                <strong
                  className={
                    activeBar.close >= activeBar.open
                      ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                      : 'text-rose-600 dark:text-rose-400 font-semibold'
                  }
                >
                  {activeBar.close.toFixed(pipPrecision)}
                </strong>
              </span>
            </>
          ) : (
            <span className="text-slate-400">No bar selected</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <OverlayToggle label="EMA 9" active={showEma9} color="#38BDF8" onClick={() => setShowEma9((v) => !v)} />
          <OverlayToggle label="EMA 21" active={showEma21} color="#F59E0B" onClick={() => setShowEma21((v) => !v)} />
          <OverlayToggle label="EMA 50" active={showEma50} color="#A855F7" onClick={() => setShowEma50((v) => !v)} />
          <OverlayToggle label="EMA 200" active={showEma200} color="#EC4899" onClick={() => setShowEma200((v) => !v)} />
          <OverlayToggle label="BB (20,2)" active={showBb} color="#94A3B8" onClick={() => setShowBb((v) => !v)} />
          <OverlayToggle label="S/R" active={showSR} color="#22C55E" onClick={() => setShowSR((v) => !v)} />
        </div>
      </div>

      <div ref={containerRef} className="w-full h-[430px]" />
    </div>
  );
}

function OverlayToggle({
  label,
  active,
  color,
  onClick,
}: {
  label: string;
  active: boolean;
  color: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-2.5 py-1 rounded-md border text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
        active
          ? 'border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
          : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
      }`}
    >
      <span
        className="inline-block w-2 h-0.5 mr-1.5 align-middle"
        style={{ backgroundColor: active ? color : '#64748B' }}
      />
      {label}
    </button>
  );
}
