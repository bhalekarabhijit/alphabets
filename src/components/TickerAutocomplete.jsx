import { useState, useEffect, useRef } from 'react';

/**
 * Shared accessible stock autocomplete input with AbortController,
 * stale-response guard, click-outside close, Escape, and Arrow/Enter navigation.
 */
export default function TickerAutocomplete({
  id,
  className = 'input-pill',
  placeholder = 'Search stock (e.g. ETERNAL)',
  apiBase,
  onSelect,
  buttonLabel = '+ Add',
  buttonId,
  buttonClassName = 'btn-secondary btn-sm',
  maxLength = 24,
  disabled = false,
}) {
  const [value, setValue] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const wrapRef = useRef(null);
  const debounceRef = useRef(null);
  const abortRef = useRef(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    const onDocDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
        setActiveIdx(-1);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      clearTimeout(debounceRef.current);
      abortRef.current?.abort();
    };
  }, []);

  const commit = (sym) => {
    const raw = (sym ?? value).trim().toUpperCase();
    if (!raw) return;
    const normalized = raw.includes('.') || raw.startsWith('^') ? raw : `${raw}.NS`;
    onSelect(normalized);
    setValue('');
    setSuggestions([]);
    setOpen(false);
    setActiveIdx(-1);
  };

  const handleChange = (next) => {
    setValue(next);
    clearTimeout(debounceRef.current);
    abortRef.current?.abort();
    const q = next.trim();
    if (!q) {
      setSuggestions([]);
      setOpen(false);
      setActiveIdx(-1);
      return;
    }
    const reqId = ++reqIdRef.current;
    debounceRef.current = setTimeout(async () => {
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await fetch(`${apiBase}/search?q=${encodeURIComponent(q)}&fast=1`, {
          signal: controller.signal,
        });
        const j = await res.json();
        if (reqId !== reqIdRef.current) return;
        if (j.success && Array.isArray(j.data)) {
          setSuggestions(j.data.slice(0, 6));
          setOpen(j.data.length > 0);
          setActiveIdx(-1);
        }
      } catch {
        // aborted or transient search error
      }
    }, 30);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      setOpen(false);
      setActiveIdx(-1);
      return;
    }
    if (e.key === 'ArrowDown' && suggestions.length > 0) {
      e.preventDefault();
      setOpen(true);
      setActiveIdx(i => (i + 1) % suggestions.length);
      return;
    }
    if (e.key === 'ArrowUp' && suggestions.length > 0) {
      e.preventDefault();
      setOpen(true);
      setActiveIdx(i => (i <= 0 ? suggestions.length - 1 : i - 1));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (open && activeIdx >= 0 && suggestions[activeIdx]) {
        commit(suggestions[activeIdx].symbol);
      } else {
        commit();
      }
    }
  };

  return (
    <div className="watchlist-input-row autocomplete-wrap" ref={wrapRef}>
      <input
        id={id}
        className={className}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        placeholder={placeholder}
        value={value}
        onChange={(e) => handleChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={() => suggestions.length > 0 && setOpen(true)}
        maxLength={maxLength}
        autoComplete="off"
        disabled={disabled}
      />
      <button
        id={buttonId}
        type="button"
        className={buttonClassName}
        onClick={() => commit()}
        disabled={disabled || !value.trim()}
      >
        {buttonLabel}
      </button>
      {open && suggestions.length > 0 && (
        <div className="search-suggestions" role="listbox">
          {suggestions.map((s, idx) => (
            <button
              key={s.symbol}
              type="button"
              role="option"
              aria-selected={idx === activeIdx}
              className={`search-suggestion-item suggestion-btn ${idx === activeIdx ? 'active' : ''}`}
              onClick={() => commit(s.symbol)}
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
    </div>
  );
}
