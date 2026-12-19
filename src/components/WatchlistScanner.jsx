import { useState, useEffect } from 'react';
import TickerAutocomplete from './TickerAutocomplete';
import { formatINR, downloadCsv } from '../utils/format';

const DEFAULT_WATCHLIST = ['RELIANCE.NS', 'TCS.NS', 'HDFCBANK.NS', 'INFY.NS', 'ICICIBANK.NS'];
const SCAN_LS_KEY = 'alphabets_watchlist_scan';

export default function WatchlistScanner({ onSelectTicker, apiBase }) {
  const [watchlist, setWatchlist] = useState(() => {
    try {
      const saved = localStorage.getItem('alphabets_watchlist');
      return saved ? JSON.parse(saved) : DEFAULT_WATCHLIST;
    } catch {
      return DEFAULT_WATCHLIST;
    }
  });
  const [scanResults, setScanResults] = useState(() => {
    try {
      const saved = localStorage.getItem(SCAN_LS_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState(null);

  useEffect(() => {
    try { localStorage.setItem('alphabets_watchlist', JSON.stringify(watchlist)); } catch { /* ignore */ }
  }, [watchlist]);

  useEffect(() => {
    try { localStorage.setItem(SCAN_LS_KEY, JSON.stringify(scanResults)); } catch { /* ignore */ }
  }, [scanResults]);

  const addTicker = (ticker) => {
    if (!watchlist.includes(ticker)) {
      setWatchlist(prev => [...prev, ticker]);
    }
  };

  const removeTicker = (ticker) => {
    setWatchlist(prev => prev.filter(t => t !== ticker));
    setScanResults(prev => prev.filter(r => r.ticker !== ticker));
  };

  const scanWatchlist = async () => {
    setScanning(true);
    setScanError(null);
    try {
      const response = await fetch(`${apiBase}/watchlist/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tickers: watchlist }),
      });
      const result = await response.json();
      if (!result.success) throw new Error(result.error || 'Watchlist scan failed');
      setScanResults(result.data || []);
    } catch (err) {
      setScanError(err.message || 'Scan failed');
    } finally {
      setScanning(false);
    }
  };

  const exportCsv = () => {
    const rows = watchlist.map(ticker => {
      const r = scanResults.find(x => x.ticker === ticker);
      return [ticker, r?.price ?? '', r?.change ?? '', r?.emaSignal ?? '', r?.signal ?? '', r?.rsi ?? ''];
    });
    downloadCsv('alphabets-watchlist.csv', ['Ticker', 'Price', 'ChangePct', 'EMASignal', 'Signal', 'RSI'], rows);
  };

  return (
    <div className="card fade-in">
      <div className="card-header">
        <div className="card-title">Watchlist Scanner</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span className="card-meta">{watchlist.length} stocks</span>
          {watchlist.length > 0 && (
            <button type="button" className="period-tab compact" onClick={exportCsv} title="Export watchlist CSV">
              CSV
            </button>
          )}
        </div>
      </div>

      <TickerAutocomplete
        id="watchlist-ticker-input"
        buttonId="watchlist-add-button"
        buttonClassName="btn-secondary"
        apiBase={apiBase}
        onSelect={addTicker}
        placeholder="Add stock or name (e.g. ETERNAL)"
        buttonLabel="+ Add"
      />

      {scanError && <div className="refresh-status error" style={{ marginBottom: '8px' }}>{scanError}</div>}

      <table className="data-table">
        <thead>
          <tr>
            <th>Ticker</th>
            <th>Price</th>
            <th>Change</th>
            <th>EMA</th>
            <th>Signal</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {watchlist.map(ticker => {
            const result = scanResults.find(r => r.ticker === ticker);
            return (
              <tr key={ticker}>
                <td>
                  <button
                    type="button"
                    className="ticker-link-btn"
                    onClick={() => onSelectTicker(ticker)}
                  >
                    {ticker}
                  </button>
                </td>
                <td className="mono">{result?.price ? formatINR(result.price) : '—'}</td>
                <td>
                  {result?.change != null ? (
                    <span className={result.change >= 0 ? 'positive' : 'negative'}>
                      {result.change >= 0 ? '+' : ''}{result.change.toFixed(2)}%
                    </span>
                  ) : '—'}
                </td>
                <td>
                  {result?.emaSignal ? (
                    <span className={`signal-badge ${result.emaSignal.toLowerCase()}`}>
                      {result.emaSignal}
                    </span>
                  ) : '—'}
                </td>
                <td>
                  {result?.signal ? (
                    <span className={`signal-badge ${result.signal.toLowerCase()}`}>
                      {result.signal}
                    </span>
                  ) : '—'}
                </td>
                <td>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() => removeTicker(ticker)}
                    title="Remove"
                    aria-label={`Remove ${ticker}`}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <button
        id="scan-watchlist-button"
        type="button"
        className="btn-primary"
        onClick={scanWatchlist}
        disabled={scanning || watchlist.length === 0}
      >
        {scanning ? 'Scanning...' : 'Scan Watchlist'}
      </button>
    </div>
  );
}
