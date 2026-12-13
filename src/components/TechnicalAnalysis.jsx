import { useState } from 'react';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  TimeScale,
  Filler,
  Legend,
  Tooltip,
} from 'chart.js';
import 'chartjs-adapter-date-fns';
import { Line, Bar } from 'react-chartjs-2';

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  TimeScale,
  Filler,
  Legend,
  Tooltip
);

const PERIODS = [
  { id: 'intraday', label: '5D · 15m' },
  { id: '1w', label: '1W' },
  { id: '1mo', label: '1M' },
  { id: '3mo', label: '3M' },
  { id: '1d', label: '1Y' },
];

export default function TechnicalAnalysis({
  technicals,
  chartData,
  chartIndicators,
  ticker,
  apiBase = '',
  darkMode = false,
  className = '',
}) {
  const [showEMA, setShowEMA] = useState(true);
  const [showSMA, setShowSMA] = useState(true);
  const [showBollinger, setShowBollinger] = useState(false);
  const [showSR, setShowSR] = useState(false);
  const [showVWAP, setShowVWAP] = useState(false);
  const [subChart, setSubChart] = useState('rsi'); // 'none' | 'rsi' | 'macd' | 'volume'
  const [periodByTicker, setPeriodByTicker] = useState({});
  const [chartCache, setChartCache] = useState({});
  const [periodLoading, setPeriodLoading] = useState(false);

  const period = periodByTicker[ticker] || '1d';
  const override = period !== '1d' ? chartCache[`${ticker}:${period}`] : null;
  const activeChartData = override?.chartData || chartData;
  const activeIndicators = override?.chartIndicators || chartIndicators;
  const activeTechnicals = override?.technicals || technicals;

  const selectPeriod = async (nextPeriod) => {
    setPeriodByTicker(prev => ({ ...prev, [ticker]: nextPeriod }));
    if (nextPeriod === '1d' || !apiBase) return;
    const key = `${ticker}:${nextPeriod}`;
    if (chartCache[key]) return;
    setPeriodLoading(true);
    try {
      const res = await fetch(`${apiBase}/chart/${encodeURIComponent(ticker)}?period=${nextPeriod}`);
      const j = await res.json();
      if (j.success && Array.isArray(j.data)) {
        setChartCache(prev => ({
          ...prev,
          [key]: {
            chartData: j.data,
            chartIndicators: j.chartIndicators,
            technicals: j.technicals,
          },
        }));
      }
    } catch {
      // keep existing chart if period fetch fails
    } finally {
      setPeriodLoading(false);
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
      : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  });

  const tickColor = darkMode ? '#9aa0a6' : '#6c727a';
  const gridColor = darkMode ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.04)';
  const legendColor = darkMode ? '#a8acb3' : '#7c828a';

  const datasets = [
    {
      label: ticker,
      data: validChartData.map(d => d.close),
      borderColor: '#0052ff',
      backgroundColor: 'rgba(0, 82, 255, 0.05)',
      borderWidth: 2,
      pointRadius: 0,
      pointHoverRadius: 4,
      fill: true,
      tension: 0.1,
      order: 1,
    },
  ];

  if (showEMA && activeIndicators?.ema5) {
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

  if (showEMA && activeIndicators?.ema13) {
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

  if (showEMA && activeIndicators?.ema26) {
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
      label: 'VWAP',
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
        data: bbAligned.map(b => b?.upper || null),
        borderColor: 'rgba(0, 82, 255, 0.3)',
        borderWidth: 1,
        pointRadius: 0,
        fill: false,
        tension: 0.1,
        order: 4,
      },
      {
        label: 'BB Lower',
        data: bbAligned.map(b => b?.lower || null),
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
        label: `Res 20D (₹${levels.resistance20?.toFixed(0)})`,
        data: validChartData.map(() => levels.resistance20),
        borderColor: 'rgba(207, 32, 47, 0.55)',
        borderWidth: 1,
        borderDash: [6, 4],
        pointRadius: 0,
        fill: false,
        order: 5,
      },
      {
        label: `Sup 20D (₹${levels.support20?.toFixed(0)})`,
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

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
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
        ticks: { color: tickColor, font: { size: 10, family: 'JetBrains Mono' }, callback: val => '₹' + val.toFixed(0) },
        grid: { color: gridColor },
      },
    },
  };

  // Sub-chart builder (RSI / MACD / Volume)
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
        tooltip: chartOptions.plugins.tooltip,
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
      const rsiOptions = {
        ...baseSubOptions,
        scales: {
          ...baseSubOptions.scales,
          y: { ...baseSubOptions.scales.y, min: 0, max: 100 },
        },
      };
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
            options={rsiOptions}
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
                {
                  type: 'line',
                  label: 'MACD',
                  data: macdAligned.map(m => m?.MACD ?? null),
                  borderColor: '#0052ff',
                  borderWidth: 1.5,
                  pointRadius: 0,
                  order: 1,
                },
                {
                  type: 'line',
                  label: 'Signal',
                  data: macdAligned.map(m => m?.signal ?? null),
                  borderColor: '#f97316',
                  borderWidth: 1.25,
                  pointRadius: 0,
                  order: 1,
                },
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
          <Bar
            data={{
              labels,
              datasets: [{ label: 'Volume', data: vols, backgroundColor: colors }],
            }}
            options={baseSubOptions}
          />
        </div>
      );
    }

    return null;
  };

  const signals = activeTechnicals.signals || {};
  const individual = signals.individual || [];
  const summary = signals.summary || {};
  const cur = activeTechnicals.current || {};

  return (
    <div className={`card fade-in ${className}`}>
      <div className="card-header" style={{ flexWrap: 'wrap', gap: '8px' }}>
        <div className="card-title">
          Technical Analysis {periodLoading && <span className="card-meta">· Loading…</span>}
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <button className={`period-tab ${showEMA ? 'active' : ''}`} onClick={() => setShowEMA(!showEMA)}>
            EMA
          </button>
          <button className={`period-tab ${showSMA ? 'active' : ''}`} onClick={() => setShowSMA(!showSMA)}>
            SMA
          </button>
          <button className={`period-tab ${showBollinger ? 'active' : ''}`} onClick={() => setShowBollinger(!showBollinger)}>
            BB
          </button>
          {levels && (
            <button className={`period-tab ${showSR ? 'active' : ''}`} onClick={() => setShowSR(!showSR)}>
              S/R
            </button>
          )}
          {activeIndicators?.vwap?.some(v => v != null) && (
            <button className={`period-tab ${showVWAP ? 'active' : ''}`} onClick={() => setShowVWAP(!showVWAP)}>
              VWAP
            </button>
          )}
        </div>
      </div>

      {/* Timeframe + Lower Panel Controls */}
      <div className="chart-toolbar">
        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
          {PERIODS.map(p => (
            <button
              key={p.id}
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
              className={`period-tab compact ${subChart === tab.id ? 'active' : ''}`}
              onClick={() => setSubChart(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="chart-container">
        <Line data={{ labels, datasets }} options={chartOptions} />
      </div>

      {renderSubChart()}

      <div className="signal-summary-bar">
        <span className="signal-count buy-count">▲ {summary.buy || 0} Buy</span>
        <span className="signal-count sell-count">▼ {summary.sell || 0} Sell</span>
        <span className="signal-count neutral-count">● {summary.neutral || 0} Neutral</span>
        <span className="overall-signal">{summary.overall || 'NEUTRAL'}</span>
      </div>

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
        <div className="stock-meta-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
          <div className="meta-item">
            <div className="meta-label">EMA (5)</div>
            <div className={`meta-value ${cur.ema5 != null ? (cur.price >= cur.ema5 ? 'positive' : 'negative') : ''}`}>
              {cur.ema5 != null ? `₹${cur.ema5.toFixed(2)}` : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">EMA (13)</div>
            <div className={`meta-value ${cur.ema13 != null ? (cur.price >= cur.ema13 ? 'positive' : 'negative') : ''}`}>
              {cur.ema13 != null ? `₹${cur.ema13.toFixed(2)}` : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">EMA (26)</div>
            <div className={`meta-value ${cur.ema26 != null ? (cur.price >= cur.ema26 ? 'positive' : 'negative') : ''}`}>
              {cur.ema26 != null ? `₹${cur.ema26.toFixed(2)}` : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">RSI (14)</div>
            <div className={`meta-value ${cur.rsi < 30 ? 'positive' : cur.rsi > 70 ? 'negative' : ''}`}>
              {cur.rsi?.toFixed(1) || '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">MACD</div>
            <div className={`meta-value ${cur.macd?.histogram > 0 ? 'positive' : 'negative'}`}>
              {cur.macd?.histogram?.toFixed(2) || '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">ATR (14)</div>
            <div className="meta-value">{cur.atr != null ? `₹${cur.atr.toFixed(2)}` : '—'}</div>
          </div>
          <div className="meta-item">
            <div className="meta-label">Support 20D</div>
            <div className="meta-value positive">{levels?.support20 != null ? `₹${levels.support20.toFixed(2)}` : '—'}</div>
          </div>
          <div className="meta-item">
            <div className="meta-label">Resist 20D</div>
            <div className="meta-value negative">{levels?.resistance20 != null ? `₹${levels.resistance20.toFixed(2)}` : '—'}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
