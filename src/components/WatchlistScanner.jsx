import { useState, useEffect, useRef } from 'react';

const DEFAULT_WATCHLIST = ['RELIANCE.NS', 'TCS.NS', 'HDFCBANK.NS', 'INFY.NS', 'ICICIBANK.NS'];

export default function WatchlistScanner({ onSelectTicker, apiBase }) {
  const [watchlist, setWatchlist] = useState(() => {
    try {
      const saved = localStorage.getItem('alphabets_watchlist');
      return saved ? JSON.parse(saved) : DEFAULT_WATCHLIST;
    } catch {
      return DEFAULT_WATCHLIST;
    }
  });
  const [newTicker, setNewTicker] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [scanResults, setScanResults] = useState([]);
  const [scanning, setScanning] = useState(false);
  const debounceRef = useRef(null);

  useEffect(() => {
    try { localStorage.setItem('alphabets_watchlist', JSON.stringify(watchlist)); } catch { /* ignore */ }
  }, [watchlist]);

  const handleInputChange = (val) => {
    setNewTicker(val);
    clearTimeout(debounceRef.current);
    const q = val.trim();
    if (!q) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`${apiBase}/search?q=${encodeURIComponent(q)}&fast=1`);
        const j = await res.json();
        if (j.success) {
          setSuggestions(j.data.slice(0, 6));
          setShowSuggestions(true);
        }
      } catch { /* ignore */ }
    }, 30);
  };

  const addTicker = (sym) => {
    const raw = (sym ?? newTicker).trim().toUpperCase();
    if (!raw) return;
    const ticker = raw.includes('.') || raw.startsWith('^') ? raw : `${raw}.NS`;
    if (!watchlist.includes(ticker)) {
      setWatchlist([...watchlist, ticker]);
    }
    setNewTicker('');
    setSuggestions([]);
    setShowSuggestions(false);
  };

  const removeTicker = (ticker) => {
    setWatchlist(watchlist.filter(t => t !== ticker));
    setScanResults(scanResults.filter(r => r.ticker !== ticker));
  };

  const scanWatchlist = async () => {
    setScanning(true);
    try {
      const response = await fetch(`${apiBase}/watchlist/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tickers: watchlist }),
      });
      const result = await response.json();
      if (result.success) {
        setScanResults(result.data);
      }
    } catch (err) {
      console.error('Scan failed:', err);
    } finally {
      setScanning(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') addTicker();
  };

  return (
    <div className="card fade-in">
      <div className="card-header">
        <div className="card-title">Watchlist Scanner</div>
        <span className="card-meta">{watchlist.length} stocks</span>
      </div>

      <div className="watchlist-input-row autocomplete-wrap">
        <input
          id="watchlist-ticker-input"
          className="input-pill"
          type="text"
          placeholder="Add stock or name (e.g. ETERNAL)"
          value={newTicker}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => suggestions.length > 0 && setShowSuggestions(true)}
          maxLength={24}
          autoComplete="off"
        />
        <button
          id="watchlist-add-button"
          className="btn-secondary"
          onClick={() => addTicker()}
        >
          + Add
        </button>
        {showSuggestions && suggestions.length > 0 && (
          <div className="search-suggestions">
            {suggestions.map((s) => (
              <div
                key={s.symbol}
                className="search-suggestion-item"
                onClick={() => addTicker(s.symbol)}
              >
                <div>
                  <span className="suggestion-symbol">{s.symbol}</span>
                  <span className="suggestion-name">{s.name}</span>
                </div>
                <span className="suggestion-exchange">{s.exchange}</span>
              </div>
            ))}
          </div>
        )}
      </div>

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
                  <span
                    className="ticker-link"
                    onClick={() => onSelectTicker(ticker)}
                  >
                    {ticker}
                  </span>
                </td>
                <td className="mono">
                  {result?.price ? `₹${result.price.toFixed(2)}` : '—'}
                </td>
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
                    className="btn-icon"
                    onClick={() => removeTicker(ticker)}
                    title="Remove"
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
        className="btn-primary"
        onClick={scanWatchlist}
        disabled={scanning || watchlist.length === 0}
      >
        {scanning ? 'Scanning...' : 'Scan Watchlist'}
      </button>
    </div>
  );
}
