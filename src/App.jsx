import { useState, useCallback, useEffect, useRef } from 'react';
import SearchBar from './components/SearchBar';
import StockOverview from './components/StockOverview';
import AIRecommendation from './components/AIRecommendation';
import FundamentalAnalysis from './components/FundamentalAnalysis';
import TechnicalAnalysis from './components/TechnicalAnalysis';
import NewsFeed from './components/NewsFeed';
import WatchlistScanner from './components/WatchlistScanner';
import TimesFMForecast from './components/TimesFMForecast';
import Recommendations from './components/Recommendations';
import Straddle from './components/Straddle';
import Portfolio from './components/Portfolio';
import ComparePanel from './components/ComparePanel';
import ErrorBoundary from './components/ErrorBoundary';
import CommandBar from './components/CommandBar';
import NewListings from './components/NewListings';
import DailyPick from './components/DailyPick';
import './index.css';

const VALID_VIEWS = new Set(['analyze', 'recommendations', 'straddle', 'compare', 'portfolio']);

function readUrlParams() {
  try {
    const p = new URLSearchParams(window.location.search);
    const v = p.get('view');
    const t = p.get('ticker');
    return {
      view: v && VALID_VIEWS.has(v) ? v : 'analyze',
      ticker: t ? t.trim().toUpperCase() : '',
    };
  } catch {
    return { view: 'analyze', ticker: '' };
  }
}

function syncUrl(view, ticker) {
  try {
    const p = new URLSearchParams();
    if (view && view !== 'analyze') p.set('view', view);
    if (view === 'analyze' && ticker) p.set('ticker', ticker);
    const qs = p.toString();
    const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    if (next !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(null, '', next);
    }
  } catch { /* ignore */ }
}

const API_BASE = (
  import.meta.env.VITE_API_BASE ||
  (import.meta.env.DEV ? 'http://localhost:3001/api' : 'https://alphabets-ap.onrender.com/api')
).replace(/\/+$/, '');

// NSE equity hours: 9:15–15:30 IST, Monday–Friday.
function isNseOpen(now = new Date()) {
  try {
    const ist = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const day = ist.getDay();
    if (day === 0 || day === 6) return false;
    const mins = ist.getHours() * 60 + ist.getMinutes();
    return mins >= 9 * 60 + 15 && mins < 15 * 60 + 30;
  } catch {
    return false;
  }
}

function App() {
  const [analysisData, setAnalysisData] = useState(null);
  const [dailyPickData, setDailyPickData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [coldStartHint, setColdStartHint] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState(null);
  const [error, setError] = useState(null);
  const [currentTicker, setCurrentTicker] = useState(() => readUrlParams().ticker);
  const [view, setView] = useState(() => readUrlParams().view);
  const analysisReqRef = useRef(0);
  const initialLoadedRef = useRef(false);
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem('alphabets_dark') === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try { localStorage.setItem('alphabets_dark', darkMode); } catch { /* storage unavailable */ }
  }, [darkMode]);

  // Always land on the very top: no restored/hydrated scroll offset hiding
  // the sticky header on load.
  useEffect(() => {
    try { window.history.scrollRestoration = 'manual'; } catch { /* ignore */ }
    window.scrollTo(0, 0);
  }, []);

  // Live NSE status (9:15–15:30 IST, Mon–Fri). Ticks every minute.
  const [marketOpen, setMarketOpen] = useState(() => isNseOpen());
  useEffect(() => {
    const t = setInterval(() => setMarketOpen(isNseOpen()), 60000);
    return () => clearInterval(t);
  }, []);

  const analyzeStock = useCallback(async (ticker) => {
    const reqId = ++analysisReqRef.current;
    setLoading(true);
    setColdStartHint(false);
    setAiLoading(false);
    setAiError(null);
    setError(null);
    setCurrentTicker(ticker);
    setDailyPickData(null);
    setView('analyze');
    syncUrl('analyze', ticker);

    const slowTimer = setTimeout(() => {
      if (reqId === analysisReqRef.current) setColdStartHint(true);
    }, 2800);

    try {
      // Stage 1: Fetch market data + technicals + TimesFM + news immediately
      const response = await fetch(`${API_BASE}/market/${encodeURIComponent(ticker)}`);
      const result = await response.json();
      clearTimeout(slowTimer);
      setColdStartHint(false);
      if (reqId !== analysisReqRef.current) return;

      if (!result.success) {
        throw new Error(result.error || 'Analysis failed');
      }

      const canonical = result.data?.quote?.symbol || ticker.toUpperCase();
      setCurrentTicker(canonical);
      syncUrl('analyze', canonical);
      setAnalysisData({ ...result.data, aiAnalysis: null, synthetic: result.synthetic });
      setLoading(false);
      setAiLoading(true);

      // Stage 2: Fetch AI investment thesis asynchronously without blocking the dashboard
      try {
        const aiRes = await fetch(`${API_BASE}/analyze/${encodeURIComponent(canonical)}/ai`);
        const aiResult = await aiRes.json();
        if (reqId !== analysisReqRef.current) return;
        if (!aiResult.success) {
          setAiError(aiResult.error || 'AI analysis failed');
        } else {
          setAnalysisData(prev => prev ? { ...prev, aiAnalysis: aiResult.data.aiAnalysis } : prev);
        }
      } catch (aiErr) {
        if (reqId === analysisReqRef.current) {
          setAiError(aiErr.message);
        }
      } finally {
        if (reqId === analysisReqRef.current) {
          setAiLoading(false);
        }
      }
    } catch (err) {
      clearTimeout(slowTimer);
      setColdStartHint(false);
      if (reqId === analysisReqRef.current) {
        setError(err.message);
        setAnalysisData(null);
        setLoading(false);
        setAiLoading(false);
      }
    }
  }, []);

  // Keep URL in sync when switching views.
  useEffect(() => {
    syncUrl(view, analysisData ? currentTicker : '');
  }, [view, currentTicker, analysisData]);

  // Auto-load ?ticker=... from deep link once on mount.
  useEffect(() => {
    if (initialLoadedRef.current) return;
    initialLoadedRef.current = true;
    const { view: initView, ticker: initTicker } = readUrlParams();
    if (initView === 'analyze' && initTicker) {
      analyzeStock(initTicker);
    }
  }, [analyzeStock]);

  // Global keyboard shortcut: Cmd/Ctrl+K or '/' focuses the stock search input.
  useEffect(() => {
    const onKey = (e) => {
      const tag = document.activeElement?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setView('analyze');
        setTimeout(() => document.getElementById('stock-search-input')?.focus(), 0);
      } else if (!inInput && e.key === '/') {
        e.preventDefault();
        setView('analyze');
        setTimeout(() => document.getElementById('stock-search-input')?.focus(), 0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const fetchDailyPick = useCallback(async () => {
    setLoading(true);
    setError(null);
    setAnalysisData(null);

    try {
      const response = await fetch(`${API_BASE}/daily-pick`);
      const result = await response.json();

      if (!result.success || !result.data.pick) {
        throw new Error(result.error || 'Failed to fetch daily pick');
      }

      setDailyPickData(result.data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  const analyzeDailyPickStock = useCallback(async () => {
    if (dailyPickData?.pick?.best_ticker) {
      await analyzeStock(dailyPickData.pick.best_ticker);
    }
  }, [dailyPickData, analyzeStock]);

  return (
    <ErrorBoundary>
    <div className="app">
      {/* Top Navigation */}
      <header className="header">
        <div className="header-brand">
          <svg className="header-logo" viewBox="0 0 100 100" width="32" height="32">
            <defs>
              <linearGradient id="logo-bg" x1="0" y1="0" x2="100" y2="100" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#0052ff"/>
                <stop offset="100%" stopColor="#0038d4"/>
              </linearGradient>
            </defs>
            <rect width="100" height="100" rx="22" fill="url(#logo-bg)"/>
            <path d="M50 16 L78 84 L68 84 L62 64 L38 64 L32 84 L22 84 Z" fill="white"/>
            <path d="M50 32 L58 56 L42 56 Z" fill="url(#logo-bg)" opacity="0.2"/>
          </svg>
          <div>
            <div className="header-title">Alphabets</div>
          </div>
        </div>
        <div className="header-right">
          <nav className="header-nav">
            <button
              className={`nav-tab ${view === 'analyze' ? 'active' : ''}`}
              onClick={() => setView('analyze')}
            >
              Analyze
            </button>
            <button
              className={`nav-tab ${view === 'recommendations' ? 'active' : ''}`}
              onClick={() => setView('recommendations')}
            >
              Recommendations
            </button>
            <button
              className={`nav-tab ${view === 'straddle' ? 'active' : ''}`}
              onClick={() => setView('straddle')}
            >
              Straddle
            </button>
            <button
              className={`nav-tab ${view === 'compare' ? 'active' : ''}`}
              onClick={() => setView('compare')}
            >
              Compare
            </button>
            <button
              className={`nav-tab ${view === 'portfolio' ? 'active' : ''}`}
              onClick={() => setView('portfolio')}
            >
              Portfolio
            </button>
          </nav>
          <div className="header-status" title="National Stock Exchange hours: 9:15–15:30 IST, Mon–Fri">
            <span className={`status-dot ${marketOpen ? 'open' : 'closed'}`}></span>
            <span>{marketOpen ? 'Market Open' : 'NSE/BSE'}</span>
          </div>
          <button
            className="theme-toggle"
            onClick={() => setDarkMode(!darkMode)}
            title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {darkMode ? '☀️' : '🌙'}
          </button>
        </div>
      </header>

      {/* Recommendations Page */}
      {view === 'recommendations' && (
        <div className="content-container">
          <Recommendations
            apiBase={API_BASE}
            onAnalyze={(t) => { setView('analyze'); analyzeStock(t); }}
          />
        </div>
      )}

      {/* Straddle Page */}
      {view === 'straddle' && (
        <div className="content-container">
          <Straddle apiBase={API_BASE} />
        </div>
      )}

      {/* Compare Page */}
      {view === 'compare' && (
        <div className="content-container">
          <ComparePanel apiBase={API_BASE} onAnalyze={analyzeStock} />
        </div>
      )}

      {/* Portfolio Page */}
      {view === 'portfolio' && (
        <div className="content-container">
          <Portfolio
            apiBase={API_BASE}
            onAnalyze={(t) => { setView('analyze'); analyzeStock(t); }}
          />
        </div>
      )}

      {view === 'analyze' && (<>
      {/* Hero Band */}
      {!analysisData && !dailyPickData && !loading && (
        <section className="hero-band">
          <div className="hero-content">
            <h1 className="hero-title">
              Stock <span className="accent">analysis</span>
            </h1>
            <p className="hero-subtitle">
              AI-curated picks backed by fundamentals, technicals, and sentiment.
            </p>
            <div className="hero-actions">
              <button onClick={fetchDailyPick} className="btn btn-primary btn-sm">
                Today's Pick
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Search Section */}
      <section id="search" className="search-section">
        <CommandBar apiBase={API_BASE} onAnalyze={analyzeStock} />
        <div style={{ height: '12px' }} />
        <SearchBar onAnalyze={analyzeStock} apiBase={API_BASE} loading={loading} />
      </section>

      {/* Loading State */}
      {loading && (
        <div className="loading-container">
          <div className="loading-spinner"></div>
          <div className="loading-text">
            {currentTicker ? `Analyzing ${currentTicker}` : 'Scanning the market'}
          </div>
          <div className="loading-subtext">
            {currentTicker
              ? 'Fetching fundamentals, computing technicals (EMA 5/13/26, RSI, MACD), running AI analysis'
              : 'Scanning Nifty 50 stocks, analyzing fundamentals, technicals, news sentiment'}
          </div>
          {coldStartHint && (
            <div className="cold-start-banner">
              Backend is waking up from sleep (Render free tier can take ~20–40s on first call)…
            </div>
          )}
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="error-message">
          {error}
        </div>
      )}

      {/* Daily Pick */}
      {dailyPickData && !loading && !analysisData && (
        <div className="content-container">
          <DailyPick 
            data={dailyPickData} 
            onAnalyzeStock={analyzeDailyPickStock}
            className="fade-in"
          />
        </div>
      )}

      {/* Empty State */}
      {!loading && !analysisData && !dailyPickData && !error && (
        <div className="content-container">
          <NewListings apiBase={API_BASE} onAnalyze={analyzeStock} />
          <div className="empty-state">
            <div className="empty-icon">📊</div>
            <div className="empty-title">Ready to analyze</div>
            <div className="empty-desc">
              Search for any NSE/BSE stock or get today's AI-curated investment pick.
            </div>
          </div>
        </div>
      )}

      {/* Analysis Dashboard */}
      {analysisData && !loading && (
        <div className="content-container">
          <div style={{ marginBottom: '24px' }}>
            <button 
              onClick={() => { setAnalysisData(null); setCurrentTicker(''); }} 
              className="btn btn-secondary btn-sm"
            >
              ← Back
            </button>
          </div>
          <div className="dashboard-grid fade-in">
            <div className="dashboard-top">
              <StockOverview
                quote={analysisData.quote}
                marketRegime={analysisData.marketRegime}
                synthetic={analysisData.synthetic}
                className="stagger-1"
              />
              <AIRecommendation
                analysis={analysisData.aiAnalysis}
                quote={analysisData.quote}
                loading={aiLoading}
                error={aiError}
                className="stagger-2"
              />
            </div>

            <div className="dashboard-middle">
              <TechnicalAnalysis
                technicals={analysisData.technicals}
                chartData={analysisData.chartData}
                chartIndicators={analysisData.chartIndicators}
                ticker={currentTicker}
                apiBase={API_BASE}
                darkMode={darkMode}
                className="stagger-3"
              />
              <FundamentalAnalysis
                fundamentals={analysisData.fundamentals}
                className="stagger-4"
              />
            </div>

            <div className="dashboard-bottom">
              <NewsFeed
                news={analysisData.news}
                className="stagger-5"
              />
              <WatchlistScanner
                onSelectTicker={analyzeStock}
                apiBase={API_BASE}
              />
            </div>

            <div className="dashboard-full">
              <TimesFMForecast
                ticker={currentTicker}
                apiBase={API_BASE}
                initialForecast={analysisData.timesfm ?? null}
              />
            </div>
          </div>
        </div>
      )}
      </>)}

      {/* Disclaimer */}
      <div className="disclaimer">
        <strong>Disclaimer:</strong> Alphabets provides AI-generated analysis for educational and informational purposes only.
        This is not certified financial advice. All trading and investment decisions carry risk. Past performance does not guarantee future results.
        Always do your own research and consult a qualified financial advisor before making investment decisions.
      </div>
    </div>
    </ErrorBoundary>
  );
}

export default App;
