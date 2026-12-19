import { useState, useRef, useEffect } from 'react';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Filler,
  Legend,
  Tooltip,
} from 'chart.js';
import { Line, Bar } from 'react-chartjs-2';
import { formatINR } from '../utils/format';

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Filler,
  Legend,
  Tooltip
);

// Custom zero-dependency OHLC candlestick renderer for Chart.js.
const candlestickPlugin = {
  id: 'candlestickOhlc',
  afterDatasetsDraw(chart, _args, pluginOptions) {
    const bars = pluginOptions?.bars;
    if (!pluginOptions?.enabled || !Array.isArray(bars) || !bars.length) return;
    const { ctx, scales: { x, y } } = chart;
    if (!x || !y) return;

    const count = bars.length;
    const step = count > 1 ? Math.abs(x.getPixelForValue(1) - x.getPixelForValue(0)) : 12;
    const bodyW = Math.max(2, Math.min(12, step * 0.62));

    ctx.save();
    for (let i = 0; i < count; i++) {
      const b = bars[i];
      if (!b || b.open == null || b.high == null || b.low == null || b.close == null) continue;
      const cx = x.getPixelForValue(i);
      const up = b.close >= b.open;
      const color = up ? '#05b169' : '#cf202f';
      const yHigh = y.getPixelForValue(b.high);
      const yLow = y.getPixelForValue(b.low);
      const yOpen = y.getPixelForValue(b.open);
      const yClose = y.getPixelForValue(b.close);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, yHigh);
      ctx.lineTo(cx, yLow);
      ctx.stroke();

      const top = Math.min(yOpen, yClose);
      const h = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(cx - bodyW / 2, top, bodyW, h);
    }
    ctx.restore();
  },
};

const PERIODS = [
  { id: 'intraday', label: '5D · 15m' },
  { id: '1w', label: '1W' },
  { id: '1mo', label: '1M' },
  { id: '3mo', label: '3M' },
  { id: '1d', label: '1Y' },
];

const CHART_CACHE_TTL_MS = 5 * 60 * 1000;

export default function TechnicalAnalysis({
  technicals,
  chartData,
  chartIndicators,
  ticker,
  apiBase = '',
  darkMode = false,
  className = '',
}) {
  const [chartType, setChartType] = useState('candles'); // 'candles' | 'line'
  const [showEma5, setShowEma5] = useState(true);
  const [showEma13, setShowEma13] = useState(true);
  const [showEma26, setShowEma26] = useState(true);
  const [showSMA, setShowSMA] = useState(false);
  const [showBollinger, setShowBollinger] = useState(false);
  const [showSR, setShowSR] = useState(false);
  const [showVWAP, setShowVWAP] = useState(false);
  const [subChart, setSubChart] = useState('rsi'); // 'none' | 'rsi' | 'macd' | 'volume'
  const [periodByTicker, setPeriodByTicker] = useState({});
  const [chartCache, setChartCache] = useState({});
  const [periodLoading, setPeriodLoading] = useState(false);
  const [periodError, setPeriodError] = useState(null);

  const reqSeqRef = useRef(0);
  const abortRef = useRef(null);

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const period = periodByTicker[ticker] || '1d';
  const cacheKey = `${ticker}:${period}`;
  const cachedEntry = period !== '1d' ? chartCache[cacheKey] : null;
  const freshCache = cachedEntry && (Date.now() - cachedEntry.fetchedAt < CHART_CACHE_TTL_MS)
    ? cachedEntry
    : null;

  const activeChartData = period === '1d' ? chartData : (freshCache?.chartData || chartData);
  const activeIndicators = period === '1d' ? chartIndicators : (freshCache?.chartIndicators || chartIndicators);
  const activeTechnicals = period === '1d' ? technicals : (freshCache?.technicals || technicals);
  const showingFallback = period !== '1d' && !freshCache && periodLoading;

  const selectPeriod = async (nextPeriod) => {
    setPeriodByTicker(prev => ({ ...prev, [ticker]: nextPeriod }));
    setPeriodError(null);
    abortRef.current?.abort();

    if (nextPeriod === '1d' || !apiBase) {
      setPeriodLoading(false);
      return;
    }

    const key = `${ticker}:${nextPeriod}`;
    const existing = chartCache[key];
    if (existing && (Date.now() - existing.fetchedAt < CHART_CACHE_TTL_MS)) {
      setPeriodLoading(false);
      return;
    }

    const seq = ++reqSeqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    setPeriodLoading(true);
    try {
      const res = await fetch(`${apiBase}/chart/${encodeURIComponent(ticker)}?period=${nextPeriod}`, {
        signal: controller.signal,
      });
      const j = await res.json();
      if (seq !== reqSeqRef.current) return;
      if (j.success && Array.isArray(j.data)) {
        setChartCache(prev => ({
          ...prev,
          [key]: {
            chartData: j.data,
            chartIndicators: j.chartIndicators,
            technicals: j.technicals,
            fetchedAt: Date.now(),
          },
        }));
      } else {
        setPeriodError(j.error || 'Could not load timeframe');
      }
    } catch (e) {
      if (e.name !== 'AbortError' && seq === reqSeqRef.current) {
        setPeriodError('Failed to fetch timeframe');
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setPeriodLoading(false);
      }
    }
  };

  if (!activeTechnicals || !activeChartData || activeChartData.length === 0) return null;

  const validIndices = [];
  const validChartData = [];
  activeChartData.forEach((d, idx) => {
    if (d && d.close != null) {
      validIndices.push(idx);
      validChartData.push(d);
    }
  });
  if (validChartData.length === 0) return null;

  const alignSeries = (arr) => (arr ? validIndices.map(i => arr[i] ?? null) : null);

  const isIntraday = period === 'intraday' || period === '1w';
  const labels = validChartData.map(d => {
    const date = new Date(d.date);
    return isIntraday
      ? date.toLocaleString('en-IN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : date.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
  });

  const tickColor = darkMode ? '#9aa0a6' : '#6c727a';
  const gridColor = darkMode ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.04)';
  const legendColor = darkMode ? '#a8acb3' : '#7c828a';

  const vwapMode = activeTechnicals.current?.vwapMode;
  const vwapLabel = vwapMode === 'session' ? 'VWAP (session)' : 'VWAP (20D)';

  const useCandles = chartType === 'candles';
  const datasets = [
    {
      label: ticker,
      data: validChartData.map(d => d.close),
      borderColor: useCandles ? 'transparent' : '#0052ff',
      backgroundColor: useCandles ? 'transparent' : 'rgba(0, 82, 255, 0.05)',
      borderWidth: useCandles ? 0 : 2,
      pointRadius: 0,
      pointHoverRadius: 4,
      fill: !useCandles,
      tension: 0.1,
      order: 1,
    },
  ];

  if (showEma5 && activeIndicators?.ema5) {
    datasets.push({
      label: 'EMA 5',
      data: alignSeries(activeIndicators.ema5),
      borderColor: '#06b6d4',
      borderWidth: 1.5,
      pointRadius: 0,
      fill: false,
      tension: 0.15,
      order: 2,
    });
  }
  if (showEma13 && activeIndicators?.ema13) {
    datasets.push({
      label: 'EMA 13',
      data: alignSeries(activeIndicators.ema13),
      borderColor: '#f97316',
      borderWidth: 1.5,
      pointRadius: 0,
      fill: false,
      tension: 0.15,
      order: 2,
    });
  }
  if (showEma26 && activeIndicators?.ema26) {
    datasets.push({
      label: 'EMA 26',
      data: alignSeries(activeIndicators.ema26),
      borderColor: '#a855f7',
      borderWidth: 1.5,
      pointRadius: 0,
      fill: false,
      tension: 0.15,
      order: 2,
    });
  }

  if (showSMA && activeIndicators?.sma20) {
    datasets.push({
      label: 'SMA 20',
      data: alignSeries(activeIndicators.sma20),
      borderColor: '#f4b000',
      borderWidth: 1.25,
      borderDash: [4, 4],
      pointRadius: 0,
      fill: false,
      tension: 0.1,
      order: 3,
    });
  }
  if (showSMA && activeIndicators?.sma50) {
    datasets.push({
      label: 'SMA 50',
      data: alignSeries(activeIndicators.sma50),
      borderColor: '#05b169',
      borderWidth: 1.25,
      borderDash: [4, 4],
      pointRadius: 0,
      fill: false,
      tension: 0.1,
      order: 3,
    });
  }
  if (showSMA && activeIndicators?.sma200) {
    datasets.push({
      label: 'SMA 200',
      data: alignSeries(activeIndicators.sma200),
      borderColor: '#cf202f',
      borderWidth: 1.25,
      borderDash: [6, 4],
      pointRadius: 0,
      fill: false,
      tension: 0.1,
      order: 3,
    });
  }

  if (showVWAP && activeIndicators?.vwap) {
    datasets.push({
      label: vwapLabel,
      data: alignSeries(activeIndicators.vwap),
      borderColor: '#eab308',
      borderWidth: 1.5,
      borderDash: [3, 2],
      pointRadius: 0,
      fill: false,
      tension: 0.1,
      order: 2,
    });
  }

  if (showBollinger && activeIndicators?.bollinger) {
    const bbAligned = alignSeries(activeIndicators.bollinger);
    datasets.push(
      {
        label: 'BB Upper',
        data: bbAligned.map(b => b?.upper ?? null),
        borderColor: 'rgba(0, 82, 255, 0.3)',
        borderWidth: 1,
        pointRadius: 0,
        fill: false,
        tension: 0.1,
        order: 4,
      },
      {
        label: 'BB Lower',
        data: bbAligned.map(b => b?.lower ?? null),
        borderColor: 'rgba(0, 82, 255, 0.3)',
        borderWidth: 1,
        pointRadius: 0,
        fill: '-1',
        backgroundColor: 'rgba(0, 82, 255, 0.03)',
        tension: 0.1,
        order: 4,
      }
    );
  }

  const levels = activeTechnicals.current?.levels;
  if (showSR && levels) {
    datasets.push(
      {
        label: `Res 20D (${formatINR(levels.resistance20, 0)})`,
        data: validChartData.map(() => levels.resistance20),
        borderColor: 'rgba(207, 32, 47, 0.55)',
        borderWidth: 1,
        borderDash: [6, 4],
        pointRadius: 0,
        fill: false,
        order: 5,
      },
      {
        label: `Sup 20D (${formatINR(levels.support20, 0)})`,
        data: validChartData.map(() => levels.support20),
        borderColor: 'rgba(5, 177, 105, 0.55)',
        borderWidth: 1,
        borderDash: [6, 4],
        pointRadius: 0,
        fill: false,
        order: 5,
      }
    );
  }

  // Ensure Y-axis covers full OHLC wicks in candlestick mode.
  const priceLows = validChartData.map(d => (useCandles ? d.low : d.close)).filter(Number.isFinite);
  const priceHighs = validChartData.map(d => (useCandles ? d.high : d.close)).filter(Number.isFinite);
  const minPrice = priceLows.length ? Math.min(...priceLows) : undefined;
  const maxPrice = priceHighs.length ? Math.max(...priceHighs) : undefined;

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      candlestickOhlc: { enabled: useCandles, bars: validChartData },
      legend: {
        display: true,
        position: 'top',
        labels: {
          color: legendColor,
          font: { size: 11, family: 'Inter' },
          usePointStyle: true,
          pointStyle: 'line',
          padding: 12,
        },
      },
      tooltip: {
        backgroundColor: 'rgba(10, 11, 13, 0.95)',
        titleColor: '#ffffff',
        bodyColor: '#a8acb3',
        borderColor: 'rgba(0, 82, 255, 0.3)',
        borderWidth: 1,
        cornerRadius: 12,
        padding: 12,
        titleFont: { family: 'JetBrains Mono', size: 12 },
        bodyFont: { family: 'JetBrains Mono', size: 11 },
        callbacks: {
          label(context) {
            if (context.datasetIndex === 0 && useCandles) {
              const bar = validChartData[context.dataIndex];
              if (bar) {
                return `O ₹${bar.open?.toFixed(2)}  H ₹${bar.high?.toFixed(2)}  L ₹${bar.low?.toFixed(2)}  C ₹${bar.close?.toFixed(2)}`;
              }
            }
            const val = context.parsed.y;
            if (val !== null && val !== undefined) return `${context.dataset.label}: ₹${val.toFixed(2)}`;
            return null;
          },
        },
      },
    },
    scales: {
      x: {
        display: true,
        ticks: { color: tickColor, font: { size: 10 }, maxTicksLimit: 10, maxRotation: 0 },
        grid: { color: gridColor },
      },
      y: {
        display: true,
        position: 'right',
        suggestedMin: minPrice != null ? minPrice * 0.995 : undefined,
        suggestedMax: maxPrice != null ? maxPrice * 1.005 : undefined,
        ticks: { color: tickColor, font: { size: 10, family: 'JetBrains Mono' }, callback: val => '₹' + Number(val).toFixed(0) },
        grid: { color: gridColor },
      },
    },
  };

  const renderSubChart = () => {
    if (subChart === 'none') return null;

    const baseSubOptions = {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          display: true,
          position: 'top',
          labels: { color: legendColor, font: { size: 10, family: 'Inter' }, boxWidth: 10, padding: 8 },
        },
        tooltip: {
          ...chartOptions.plugins.tooltip,
          callbacks: {
            label(context) {
              const val = context.parsed.y;
              if (val == null) return null;
              return `${context.dataset.label}: ${subChart === 'volume' ? Number(val).toLocaleString('en-IN') : val.toFixed(2)}`;
            },
          },
        },
      },
      scales: {
        x: { display: false },
        y: {
          display: true,
          position: 'right',
          ticks: { color: tickColor, font: { size: 10, family: 'JetBrains Mono' }, maxTicksLimit: 4 },
          grid: { color: gridColor },
        },
      },
    };

    if (subChart === 'rsi' && activeIndicators?.rsi) {
      const rsiData = alignSeries(activeIndicators.rsi);
      return (
        <div className="subchart-container">
          <Line
            data={{
              labels,
              datasets: [
                { label: 'RSI (14)', data: rsiData, borderColor: '#0052ff', borderWidth: 1.5, pointRadius: 0, tension: 0.1 },
                { label: 'OB (70)', data: labels.map(() => 70), borderColor: 'rgba(207, 32, 47, 0.35)', borderWidth: 1, borderDash: [4, 4], pointRadius: 0 },
                { label: 'OS (30)', data: labels.map(() => 30), borderColor: 'rgba(5, 177, 105, 0.35)', borderWidth: 1, borderDash: [4, 4], pointRadius: 0 },
              ],
            }}
            options={{ ...baseSubOptions, scales: { ...baseSubOptions.scales, y: { ...baseSubOptions.scales.y, min: 0, max: 100 } } }}
          />
        </div>
      );
    }

    if (subChart === 'macd' && activeIndicators?.macd) {
      const macdAligned = alignSeries(activeIndicators.macd);
      const hist = macdAligned.map(m => m?.histogram ?? null);
      return (
        <div className="subchart-container">
          <Bar
            data={{
              labels,
              datasets: [
                { type: 'line', label: 'MACD', data: macdAligned.map(m => m?.MACD ?? null), borderColor: '#0052ff', borderWidth: 1.5, pointRadius: 0, order: 1 },
                { type: 'line', label: 'Signal', data: macdAligned.map(m => m?.signal ?? null), borderColor: '#f97316', borderWidth: 1.25, pointRadius: 0, order: 1 },
                {
                  label: 'Histogram',
                  data: hist,
                  backgroundColor: hist.map(v => (v >= 0 ? 'rgba(5, 177, 105, 0.55)' : 'rgba(207, 32, 47, 0.55)')),
                  order: 2,
                },
              ],
            }}
            options={baseSubOptions}
          />
        </div>
      );
    }

    if (subChart === 'volume') {
      const vols = validChartData.map(d => d.volume || 0);
      const colors = validChartData.map((d, i) => {
        const prev = i > 0 ? validChartData[i - 1].close : d.open;
        return d.close >= prev ? 'rgba(5, 177, 105, 0.5)' : 'rgba(207, 32, 47, 0.5)';
      });
      return (
        <div className="subchart-container">
          <Bar data={{ labels, datasets: [{ label: 'Volume', data: vols, backgroundColor: colors }] }} options={baseSubOptions} />
        </div>
      );
    }

    return null;
  };

  const signals = activeTechnicals.signals || {};
  const individual = signals.individual || [];
  const summary = signals.summary || {};
  const familyBreakdown = summary.familyBreakdown || null;
  const cur = activeTechnicals.current || {};

  return (
    <div className={`card fade-in ${className}`}>
      <div className="card-header" style={{ flexWrap: 'wrap', gap: '8px' }}>
        <div className="card-title">
          Technical Analysis {periodLoading && <span className="card-meta">· Loading…</span>}
        </div>
        <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
          <button type="button" className={`period-tab ${chartType === 'candles' ? 'active' : ''}`} onClick={() => setChartType(t => (t === 'candles' ? 'line' : 'candles'))}>
            {chartType === 'candles' ? 'Candles' : 'Line'}
          </button>
          <button type="button" className={`period-tab ${showEma5 ? 'active' : ''}`} onClick={() => setShowEma5(v => !v)}>EMA5</button>
          <button type="button" className={`period-tab ${showEma13 ? 'active' : ''}`} onClick={() => setShowEma13(v => !v)}>EMA13</button>
          <button type="button" className={`period-tab ${showEma26 ? 'active' : ''}`} onClick={() => setShowEma26(v => !v)}>EMA26</button>
          <button type="button" className={`period-tab ${showSMA ? 'active' : ''}`} onClick={() => setShowSMA(v => !v)}>SMA</button>
          <button type="button" className={`period-tab ${showBollinger ? 'active' : ''}`} onClick={() => setShowBollinger(v => !v)}>BB</button>
          {levels && (
            <button type="button" className={`period-tab ${showSR ? 'active' : ''}`} onClick={() => setShowSR(v => !v)}>S/R</button>
          )}
          {activeIndicators?.vwap?.some(v => v != null) && (
            <button type="button" className={`period-tab ${showVWAP ? 'active' : ''}`} onClick={() => setShowVWAP(v => !v)}>
              {vwapMode === 'session' ? 'VWAP' : 'VWAP 20D'}
            </button>
          )}
        </div>
      </div>

      <div className="chart-toolbar">
        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
          {PERIODS.map(p => (
            <button
              key={p.id}
              type="button"
              className={`period-tab compact ${period === p.id ? 'active' : ''}`}
              onClick={() => selectPeriod(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '4px' }}>
          {[
            { id: 'rsi', label: 'RSI' },
            { id: 'macd', label: 'MACD' },
            { id: 'volume', label: 'Vol' },
            { id: 'none', label: 'Hide' },
          ].map(tab => (
            <button
              key={tab.id}
              type="button"
              className={`period-tab compact ${subChart === tab.id ? 'active' : ''}`}
              onClick={() => setSubChart(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {periodError && <div className="refresh-status error" style={{ marginBottom: '8px' }}>{periodError}</div>}

      <div className="chart-container" style={{ opacity: showingFallback ? 0.55 : 1, transition: 'opacity 150ms ease' }}>
        <Line data={{ labels, datasets }} options={chartOptions} plugins={[candlestickPlugin]} />
      </div>

      {renderSubChart()}

      <div className="signal-summary-bar">
        <span className="signal-count buy-count">▲ {summary.buy || 0} Buy</span>
        <span className="signal-count sell-count">▼ {summary.sell || 0} Sell</span>
        <span className="signal-count neutral-count">● {summary.neutral || 0} Neutral</span>
        <span className="overall-signal">
          {summary.overall || 'NEUTRAL'}{summary.score != null ? ` (${summary.score > 0 ? '+' : ''}${summary.score})` : ''}
        </span>
      </div>

      {familyBreakdown && (
        <div className="family-breakdown">
          {Object.entries(familyBreakdown).map(([name, info]) => (
            <span key={name} className="regime-chip">
              {name[0].toUpperCase() + name.slice(1)}:{' '}
              <strong className={info.signal === 'BUY' ? 'positive' : info.signal === 'SELL' ? 'negative' : ''}>
                {info.signal} ({info.score > 0 ? '+' : ''}{info.score})
              </strong>
            </span>
          ))}
        </div>
      )}

      <div className="signals-grid">
        {individual.map((sig, i) => (
          <div key={i} className={`signal-card ${sig.signal === 'BUY' ? 'buy-signal' : sig.signal === 'SELL' ? 'sell-signal' : 'neutral-signal'}`}>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span className="signal-indicator-name">{sig.indicator}</span>
                <span className={`signal-badge ${sig.signal.toLowerCase()}`}>{sig.signal}</span>
              </div>
              <div className="signal-reason">{sig.reason}</div>
            </div>
          </div>
        ))}
      </div>

      <div style={{ marginTop: '16px' }}>
        <div className="section-subtitle">Current Indicator Values</div>
        <div className="stock-meta-grid indicator-value-grid">
          <div className="meta-item">
            <div className="meta-label">EMA (5)</div>
            <div className={`meta-value ${cur.ema5 != null ? (cur.price >= cur.ema5 ? 'positive' : 'negative') : ''}`}>
              {cur.ema5 != null ? formatINR(cur.ema5) : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">EMA (13)</div>
            <div className={`meta-value ${cur.ema13 != null ? (cur.price >= cur.ema13 ? 'positive' : 'negative') : ''}`}>
              {cur.ema13 != null ? formatINR(cur.ema13) : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">EMA (26)</div>
            <div className={`meta-value ${cur.ema26 != null ? (cur.price >= cur.ema26 ? 'positive' : 'negative') : ''}`}>
              {cur.ema26 != null ? formatINR(cur.ema26) : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">RSI (14)</div>
            <div className={`meta-value ${cur.rsi < 30 ? 'positive' : cur.rsi > 70 ? 'negative' : ''}`}>
              {cur.rsi != null ? cur.rsi.toFixed(1) : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">MACD Hist</div>
            <div className={`meta-value ${cur.macd?.histogram > 0 ? 'positive' : cur.macd?.histogram < 0 ? 'negative' : ''}`}>
              {cur.macd?.histogram != null ? cur.macd.histogram.toFixed(2) : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">ATR (14)</div>
            <div className="meta-value">{cur.atr != null ? formatINR(cur.atr) : '—'}</div>
          </div>
          <div className="meta-item">
            <div className="meta-label">Support 20D</div>
            <div className="meta-value positive">{levels?.support20 != null ? formatINR(levels.support20) : '—'}</div>
          </div>
          <div className="meta-item">
            <div className="meta-label">Resist 20D</div>
            <div className="meta-value negative">{levels?.resistance20 != null ? formatINR(levels.resistance20) : '—'}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
