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
import { Line } from 'react-chartjs-2';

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

export default function TechnicalAnalysis({
  technicals,
  chartData,
  chartIndicators,
  ticker,
  className = '',
}) {
  const [showEMA, setShowEMA] = useState(true);
  const [showSMA, setShowSMA] = useState(true);
  const [showBollinger, setShowBollinger] = useState(false);

  if (!technicals || !chartData || chartData.length === 0) return null;

  // Preserve original indices when filtering so chartIndicators stay aligned 1:1.
  const validIndices = [];
  const validChartData = [];
  chartData.forEach((d, idx) => {
    if (d && d.close != null) {
      validIndices.push(idx);
      validChartData.push(d);
    }
  });
  if (validChartData.length === 0) return null;

  const alignSeries = (arr) => (arr ? validIndices.map(i => arr[i] ?? null) : null);

  const labels = validChartData.map(d => {
    const date = new Date(d.date);
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  });

  const datasets = [
    {
      label: ticker,
      data: validChartData.map(d => d.close),
      borderColor: '#0052ff',
      backgroundColor: 'rgba(0, 82, 255, 0.04)',
      borderWidth: 2,
      pointRadius: 0,
      pointHoverRadius: 4,
      fill: true,
      tension: 0.1,
      order: 1,
    },
  ];

  if (showEMA && chartIndicators?.ema5) {
    datasets.push({
      label: 'EMA 5',
      data: alignSeries(chartIndicators.ema5),
      borderColor: '#06b6d4',
      borderWidth: 1.5,
      pointRadius: 0,
      fill: false,
      tension: 0.15,
      order: 2,
    });
  }

  if (showEMA && chartIndicators?.ema13) {
    datasets.push({
      label: 'EMA 13',
      data: alignSeries(chartIndicators.ema13),
      borderColor: '#f97316',
      borderWidth: 1.5,
      pointRadius: 0,
      fill: false,
      tension: 0.15,
      order: 2,
    });
  }

  if (showEMA && chartIndicators?.ema26) {
    datasets.push({
      label: 'EMA 26',
      data: alignSeries(chartIndicators.ema26),
      borderColor: '#a855f7',
      borderWidth: 1.5,
      pointRadius: 0,
      fill: false,
      tension: 0.15,
      order: 2,
    });
  }

  if (showSMA && chartIndicators?.sma20) {
    datasets.push({
      label: 'SMA 20',
      data: alignSeries(chartIndicators.sma20),
      borderColor: '#f4b000',
      borderWidth: 1.25,
      borderDash: [4, 4],
      pointRadius: 0,
      fill: false,
      tension: 0.1,
      order: 3,
    });
  }

  if (showSMA && chartIndicators?.sma50) {
    datasets.push({
      label: 'SMA 50',
      data: alignSeries(chartIndicators.sma50),
      borderColor: '#05b169',
      borderWidth: 1.25,
      borderDash: [4, 4],
      pointRadius: 0,
      fill: false,
      tension: 0.1,
      order: 3,
    });
  }

  if (showSMA && chartIndicators?.sma200) {
    datasets.push({
      label: 'SMA 200',
      data: alignSeries(chartIndicators.sma200),
      borderColor: '#cf202f',
      borderWidth: 1.25,
      borderDash: [6, 4],
      pointRadius: 0,
      fill: false,
      tension: 0.1,
      order: 3,
    });
  }

  if (showBollinger && chartIndicators?.bollinger) {
    const bbAligned = alignSeries(chartIndicators.bollinger);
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

  const chartConfig = { labels, datasets };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: {
        display: true,
        position: 'top',
        labels: {
          color: '#7c828a',
          font: { size: 11, family: 'Inter' },
          usePointStyle: true,
          pointStyle: 'line',
          padding: 16,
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
          label: function(context) {
            const val = context.parsed.y;
            if (val !== null) return `${context.dataset.label}: ₹${val.toFixed(2)}`;
            return null;
          },
        },
      },
    },
    scales: {
      x: {
        display: true,
        ticks: { color: '#a8acb3', font: { size: 10 }, maxTicksLimit: 12, maxRotation: 0 },
        grid: { color: 'rgba(0, 0, 0, 0.04)' },
      },
      y: {
        display: true,
        position: 'right',
        ticks: { color: '#a8acb3', font: { size: 10, family: 'JetBrains Mono' }, callback: val => '₹' + val.toFixed(0) },
        grid: { color: 'rgba(0, 0, 0, 0.04)' },
      },
    },
  };

  const signals = technicals.signals || {};
  const individual = signals.individual || [];
  const summary = signals.summary || {};

  return (
    <div className={`card fade-in ${className}`}>
      <div className="card-header">
        <div className="card-title">Technical Analysis</div>
        <div style={{ display: 'flex', gap: '6px' }}>
          <button className={`period-tab ${showEMA ? 'active' : ''}`} onClick={() => setShowEMA(!showEMA)}>
            EMA
          </button>
          <button className={`period-tab ${showSMA ? 'active' : ''}`} onClick={() => setShowSMA(!showSMA)}>
            SMA
          </button>
          <button className={`period-tab ${showBollinger ? 'active' : ''}`} onClick={() => setShowBollinger(!showBollinger)}>
            BB
          </button>
        </div>
      </div>

      <div className="chart-container">
        <Line data={chartConfig} options={chartOptions} />
      </div>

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
            <div className={`meta-value ${technicals.current?.ema5 != null ? (technicals.current.price >= technicals.current.ema5 ? 'positive' : 'negative') : ''}`}>
              {technicals.current?.ema5 != null ? `₹${technicals.current.ema5.toFixed(2)}` : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">EMA (13)</div>
            <div className={`meta-value ${technicals.current?.ema13 != null ? (technicals.current.price >= technicals.current.ema13 ? 'positive' : 'negative') : ''}`}>
              {technicals.current?.ema13 != null ? `₹${technicals.current.ema13.toFixed(2)}` : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">EMA (26)</div>
            <div className={`meta-value ${technicals.current?.ema26 != null ? (technicals.current.price >= technicals.current.ema26 ? 'positive' : 'negative') : ''}`}>
              {technicals.current?.ema26 != null ? `₹${technicals.current.ema26.toFixed(2)}` : '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">RSI (14)</div>
            <div className={`meta-value ${technicals.current?.rsi < 30 ? 'positive' : technicals.current?.rsi > 70 ? 'negative' : ''}`}>
              {technicals.current?.rsi?.toFixed(1) || '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">MACD</div>
            <div className={`meta-value ${technicals.current?.macd?.histogram > 0 ? 'positive' : 'negative'}`}>
              {technicals.current?.macd?.histogram?.toFixed(2) || '—'}
            </div>
          </div>
          <div className="meta-item">
            <div className="meta-label">ATR (14)</div>
            <div className="meta-value">{technicals.current?.atr != null ? `₹${technicals.current.atr.toFixed(2)}` : '—'}</div>
          </div>
          <div className="meta-item">
            <div className="meta-label">Stochastic K</div>
            <div className="meta-value">{technicals.current?.stochastic?.k?.toFixed(1) || '—'}</div>
          </div>
          <div className="meta-item">
            <div className="meta-label">SMA (20)</div>
            <div className={`meta-value ${technicals.current?.sma20 != null ? (technicals.current.price >= technicals.current.sma20 ? 'positive' : 'negative') : ''}`}>
              {technicals.current?.sma20 != null ? `₹${technicals.current.sma20.toFixed(2)}` : '—'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
