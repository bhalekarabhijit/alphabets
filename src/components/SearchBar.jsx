import { useState, useEffect, useRef } from 'react';

export default function SearchBar({ onAnalyze, apiBase, loading }) {
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const debounceRef = useRef(null);
  const wrapperRef = useRef(null);
  const abortRef = useRef(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    function handleClickOutside(e) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
        setShowSuggestions(false);
        setActiveIdx(-1);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      clearTimeout(debounceRef.current);
      abortRef.current?.abort();
    };
  }, []);

  const searchTickers = async (q) => {
    abortRef.current?.abort();
    if (q.trim().length < 1) {
      setSuggestions([]);
      setShowSuggestions(false);
      setActiveIdx(-1);
      return;
    }

    const reqId = ++reqIdRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 2500);
    try {
      const res = await fetch(`${apiBase}/search?q=${encodeURIComponent(q)}&fast=1`, {
        signal: controller.signal,
      });
      const data = await res.json();
      if (reqId !== reqIdRef.current) return;
      if (data.success && Array.isArray(data.data)) {
        setSuggestions(data.data);
        setShowSuggestions(data.data.length > 0);
        setActiveIdx(-1);
      }
    } catch {
      // aborted or transient search error
    } finally {
      clearTimeout(timeout);
    }
  };

  const handleInputChange = (e) => {
    const val = e.target.value;
    setQuery(val);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => searchTickers(val), 15);
  };

  const selectSuggestion = (symbol) => {
    setQuery(symbol);
    setShowSuggestions(false);
    setActiveIdx(-1);
    onAnalyze(symbol);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (showSuggestions && activeIdx >= 0 && suggestions[activeIdx]) {
      selectSuggestion(suggestions[activeIdx].symbol);
      return;
    }
    if (query.trim()) {
      setShowSuggestions(false);
      onAnalyze(query.trim().toUpperCase());
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      setShowSuggestions(false);
      setActiveIdx(-1);
    } else if (e.key === 'ArrowDown' && suggestions.length > 0) {
      e.preventDefault();
      setShowSuggestions(true);
      setActiveIdx(i => (i + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp' && suggestions.length > 0) {
      e.preventDefault();
      setShowSuggestions(true);
      setActiveIdx(i => (i <= 0 ? suggestions.length - 1 : i - 1));
    }
  };

  return (
    <div className="search-container" ref={wrapperRef}>
      <form onSubmit={handleSubmit}>
        <div className="search-input-wrapper">
          <span className="search-icon">🔍</span>
          <input
            id="stock-search-input"
            className="search-input"
            type="text"
            role="combobox"
            aria-expanded={showSuggestions}
            aria-autocomplete="list"
            placeholder="Search any NSE/BSE stock… (press / or ⌘K)"
            value={query}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onFocus={() => suggestions.length > 0 && setShowSuggestions(true)}
            maxLength={24}
            autoComplete="off"
          />
          <button
            id="analyze-button"
            className="search-btn"
            type="submit"
            disabled={loading || !query.trim()}
          >
            {loading ? 'Analyzing...' : 'Analyze'}
          </button>
        </div>

        {showSuggestions && suggestions.length > 0 && (
          <div className="search-suggestions" role="listbox">
            {suggestions.map((s, idx) => (
              <button
                key={s.symbol}
                type="button"
                role="option"
                aria-selected={idx === activeIdx}
                className={`search-suggestion-item suggestion-btn ${idx === activeIdx ? 'active' : ''}`}
                onClick={() => selectSuggestion(s.symbol)}
              >
                <div>
                  <span className="suggestion-symbol">{s.symbol}</span>
                  <span className="suggestion-name">{s.name}</span>
                </div>
                <span className="suggestion-exchange">{s.exchange}</span>
              </button>
            ))}
          </div>
        )}
      </form>
    </div>
  );
}
