import { useState, useCallback } from 'react';
import TickerAutocomplete from './TickerAutocomplete';
import { formatINR, formatCrores } from '../utils/format';

const DEFAULT_COMPARE = ['RELIANCE.NS', 'TCS.NS'];

export default function ComparePanel({ apiBase, onAnalyze, className = '' }) {
  const [tickers, setTickers] = useState(DEFAULT_COMPARE);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const addTicker = (t) => {
    if (tickers.length >= 3 || tickers.includes(t)) return;
    setTickers(prev => [...prev, t]);
  };

  const removeTicker = (t) => {
    setTickers(prev => prev.filter(x => x !== t));
    setRows(prev => prev.filter(r => r.ticker !== t));
  };

  const runCompare = useCallback(async () => {
    if (tickers.length < 2) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase}/compare?tickers=${encodeURIComponent(tickers.join(','))}`);
      const j = await res.json();
      if (!j.success) throw new Error(j.error || 'Comparison failed');
      setRows(j.data || []);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [apiBase, tickers]);

  const metrics = [
    { label: 'Price', render: r => formatINR(r.price) },
    {
      label: 'Day Change',
      render: r => r.changePercent != null ? (
        <span className={r.changePercent >= 0 ? 'positive' : 'negative'}>
          {r.changePercent >= 0 ? '+' : ''}{r.changePercent.toFixed(2)}%
        </span>
      ) : '—',
    },
    { label: 'Market Cap', render: r => formatCrores(r.marketCap) },
    { label: 'Sector', render: r => r.sector || '—' },
    { label: 'P/E (TTM)', render: r => r.pe != null ? r.pe.toFixed(2) : '—' },
    { label: 'P/B', render: r => r.pb != null ? r.pb.toFixed(2) : '—' },
    { label: 'ROE', render: r => r.roe != null ? `${(r.roe * 100).toFixed(1)}%` : '—' },
    {
      label: 'D/E (Ratio)',
      render: r => r.debtToEquity != null ? `${(r.debtToEquity / 100).toFixed(2)}×` : '—',
    },
    { label: 'Piotroski F-Score', render: r => r.fScore != null ? `${r.fScore}/9` : '—' },
    {
      label: 'EMA 5 / 13 / 26',
      render: r => (r.ema5 != null && r.ema13 != null)
        ? `${r.ema5.toFixed(0)} / ${r.ema13.toFixed(0)} / ${r.ema26 != null ? r.ema26.toFixed(0) : '—'}`
        : '—',
    },
    { label: 'RSI (14)', render: r => r.rsi != null ? r.rsi.toFixed(1) : '—' },
    {
      label: '20D RS vs Nifty',
      render: r => r.rs20d != null ? (
        <span className={r.rs20d >= 0 ? 'positive' : 'negative'}>
          {r.rs20d >= 0 ? '+' : ''}{r.rs20d.toFixed(1)}%
        </span>
      ) : '—',
    },
    {
      label: 'TimesFM 20D',
      render: r => r.timesfmReturn != null ? (
        <span className={r.timesfmReturn >= 0 ? 'positive' : 'negative'}>
          {r.timesfmReturn >= 0 ? '+' : ''}{r.timesfmReturn.toFixed(1)}%
        </span>
      ) : '—',
    },
    {
      label: 'Tech Consensus',
      render: r => (
        <span className={`signal-badge ${(r.signal || 'neutral').toLowerCase()}`}>
          {r.signal || 'NEUTRAL'} ({r.signalScore ?? 0})
        </span>
      ),
    },
  ];

  return (
    <div className={`card fade-in ${className}`}>
      <div className="card-header">
        <div className="card-title">Compare Stocks</div>
        <span className="card-meta">{tickers.length} / 3 selected</span>
      </div>

      {tickers.length < 3 && (
        <TickerAutocomplete
          id="compare-ticker-input"
          apiBase={apiBase}
          onSelect={addTicker}
          placeholder="Add stock to compare (max 3)…"
          buttonLabel="+ Add"
        />
      )}

      <div className="holding-chips">
        {tickers.map(t => (
          <span key={t} className="holding-chip">
            <button type="button" className="ticker-link-btn" onClick={() => onAnalyze(t)}>{t}</button>
            <button type="button" className="btn-icon" onClick={() => removeTicker(t)} aria-label={`Remove ${t}`}>✕</button>
          </span>
        ))}
      </div>

      <button
        type="button"
        className="btn-primary"
        onClick={runCompare}
        disabled={loading || tickers.length < 2}
      >
        {loading ? 'Comparing…' : 'Compare Side-by-Side'}
      </button>

      {error && <div className="refresh-status error" style={{ marginTop: '12px' }}>{error}</div>}

      {rows.length >= 2 && !loading && (
        <div className="table-scroll" style={{ marginTop: '16px' }}>
          <table className="data-table compare-table">
            <thead>
              <tr>
                <th>Metric</th>
                {rows.map(r => (
                  <th key={r.ticker}>
                    <button type="button" className="ticker-link-btn" onClick={() => onAnalyze(r.ticker)}>
                      {r.ticker.replace(/\.NS$/, '')}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {metrics.map(m => (
                <tr key={m.label}>
                  <td className="meta-label">{m.label}</td>
                  {rows.map(r => (
                    <td key={r.ticker} className="mono">
                      {r.error ? 'Err' : m.render(r)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
