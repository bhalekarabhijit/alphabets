import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { getQuote, getQuotesBatch, getFundamentals, getHistoricalData, searchTickers, getYahooNews, getUniverseInfo, getNewListings, getYahooStatus } from './services/yahooFinance.js';
import { getMarketSnapshot, getScreeningBundle, getSnapshotQuotes, getSnapshotTechnicals, getMarketRegime } from './services/marketData.js';
import { buildQuantView } from './services/quantView.js';
import { computeIndicators } from './services/technicalAnalysis.js';
import { initOpenRouter, analyzeStock, deepDailyPickAnalysis, askAlphabets } from './services/geminiAnalyzer.js';
import { cached, cacheSet, getCacheStats, isNseMarketHours, TTL } from './services/cache.js';
import { getForecast, getTimesfmPicks, getUniverseStatus, UNIVERSES } from './services/timesfmForecast.js';
import { screenStraddles } from './services/straddle.js';
import { loadRepoJson } from './services/repoJson.js';
import { buildBrief } from './services/portfolio.js';
import { tickerParamMiddleware, sanitizeTicker, createRateLimiter, validateAndEnrichAiPlan, formatInrCrores } from './services/validation.js';
import { computePaperStats } from '../papertrade/track.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, '.env') });
dotenv.config(); // fallback to CWD .env if present

const app = express();
const PORT = process.env.PORT || 3001;
app.set('trust proxy', 1);

const DEFAULT_ORIGINS = [
  'https://alphabets-flame.vercel.app',
  'http://localhost:5173',
  'http://localhost:4173',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:4173',
];
const extraOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const allowedOrigins = new Set([...DEFAULT_ORIGINS, ...extraOrigins]);

app.use(cors({
  origin(origin, cb) {
    // Allow non-browser requests (curl, GitHub Actions, health checks) and allowlisted origins.
    if (!origin || allowedOrigins.has(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      return cb(null, true);
    }
    return cb(null, false);
  },
}));
app.use(express.json({ limit: '64kb' }));

const generalLimiter = createRateLimiter({ windowMs: 60_000, max: 180, name: 'API' });
const aiLimiter = createRateLimiter({ windowMs: 60_000, max: 20, name: 'AI' });
const refreshLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 4, name: 'forecast refresh' });
app.use('/api', generalLimiter);

if (process.env.OPENROUTER_API_KEY && process.env.OPENROUTER_API_KEY !== 'your_openrouter_api_key_here' && process.env.OPENROUTER_API_KEY !== 'sk-or-v1-your-openrouter-api-key-here') {
  initOpenRouter(process.env.OPENROUTER_API_KEY);
  console.log('✅ OpenRouter AI (Owl Alpha) initialized');
} else {
  console.warn('⚠️  OPENROUTER_API_KEY not set. AI analysis will fail until set.');
}

const NIFTY_50 = JSON.parse(readFileSync(join(__dirname, '../shared/nifty50.json'), 'utf-8'));

app.get('/api/quote/:ticker', tickerParamMiddleware, async (req, res) => {
  try {
    const quote = await getQuote(req.params.ticker);
    res.json({ success: true, data: quote, synthetic: quote._synthetic || false });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    // `fast=1` is the default UI path: 2300-row local in-memory NSE index,
    // ranked and returned in ~1ms. No Yahoo network call on each keystroke.
    if (req.query.fast === '1') {
      const start = Date.now();
      const local = await searchTickers(q, { localOnly: true });
      res.set('Cache-Control', 'public, max-age=30');
      res.set('X-Search-Ms', String(Date.now() - start));
      return res.json({ success: true, data: local, fast: true });
    }

    const results = await searchTickers(q);
    res.json({ success: true, data: results });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Stock universe freshness + recent IPOs (from NSE listing dates).
app.get('/api/universe', (req, res) => {
  res.json({ success: true, data: getUniverseInfo() });
});

app.get('/api/new-listings', (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days) || 30, 1), 365);
  res.json({ success: true, data: getNewListings(days) });
});

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    uptimeSec: Math.round(process.uptime()),
    marketOpen: isNseMarketHours(),
    yahoo: getYahooStatus(),
    cache: getCacheStats(),
    aiConfigured: Boolean(
      process.env.OPENROUTER_API_KEY &&
      process.env.OPENROUTER_API_KEY !== 'your_openrouter_api_key_here' &&
      process.env.OPENROUTER_API_KEY !== 'sk-or-v1-your-openrouter-api-key-here'
    ),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/chart/:ticker', tickerParamMiddleware, async (req, res) => {
  try {
    const period = req.query.period || '1d';
    const allowedPeriods = new Set(['intraday', '1w', '1mo', '3mo', '1d']);
    const safePeriod = allowedPeriods.has(period) ? period : '1d';
    const data = await getHistoricalData(req.params.ticker, safePeriod);
    const indicators = computeIndicators(data);
    res.json({
      success: true,
      data,
      chartIndicators: indicators.series,
      technicals: {
        current: indicators.current,
        signals: indicators.signals,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/fundamentals/:ticker', tickerParamMiddleware, async (req, res) => {
  try {
    const data = await getFundamentals(req.params.ticker);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/technicals/:ticker', tickerParamMiddleware, async (req, res) => {
  try {
    const historical = await getHistoricalData(req.params.ticker, '1d');
    const technicals = computeIndicators(historical);
    res.json({ success: true, data: technicals });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/news/:ticker', tickerParamMiddleware, async (req, res) => {
  try {
    const news = await getYahooNews(req.params.ticker);
    res.json({ success: true, data: news });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

function rejectIfUnreliable(ticker, snap, res) {
  const { quote, history: dailyChart, sources } = snap;
  const fakePriceOrHistory = sources?.quote === 'synthetic'
    || quote?._synthetic === true
    || sources?.history === 'synthetic'
    || !dailyChart
    || dailyChart.length < 5;

  if (!fakePriceOrHistory) return false;

  const reason = sources?.quote === 'synthetic' || quote?._synthetic
    ? 'Live quote unavailable'
    : 'Not enough reliable history';
  console.warn(`  ⛔ Refusing analysis for ${ticker}: ${reason}`);
  res.status(422).json({
    success: false,
    error: `${ticker} cannot be analyzed reliably right now: ${reason}. Try again once exchange data is available.`,
    analysisAvailable: false,
    sourceStatus: sources,
  });
  return true;
}

function shapeMarketPayload(snap) {
  const { quote, fundamentals, history, technicals, news, timesfm, marketRegime, quantView, sources, asOf } = snap;
  return {
    quote,
    fundamentals,
    technicals: {
      current: technicals.current,
      signals: technicals.signals,
    },
    chartData: history,
    chartIndicators: technicals.series,
    news,
    timesfm: timesfm || null,
    marketRegime: marketRegime || null,
    quantView: quantView || null,
    sources,
    asOf,
  };
}

// Fast market-data leg for progressive dashboard rendering (no LLM wait).
app.get('/api/market/:ticker', tickerParamMiddleware, async (req, res) => {
  try {
    const ticker = req.params.ticker;
    const snap = await getMarketSnapshot(ticker, '1d');
    if (rejectIfUnreliable(ticker, snap, res)) return;
    res.json({
      success: true,
      data: shapeMarketPayload(snap),
      synthetic: snap.synthetic,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Side-by-side comparison of 2-3 tickers.
app.get('/api/compare', async (req, res) => {
  try {
    const raw = String(req.query.tickers || '').split(',').map(s => sanitizeTicker(s)).filter(Boolean);
    const tickers = [...new Set(raw)].slice(0, 3);
    if (tickers.length < 2) {
      return res.status(400).json({ success: false, error: 'Provide 2 or 3 comma-separated valid tickers' });
    }
    await getQuotesBatch(tickers).catch(() => {});
    const results = await Promise.all(tickers.map(async (t) => {
      try {
        const snap = await getMarketSnapshot(t, '1d');
        return {
          ticker: snap.ticker,
          name: snap.quote?.name || snap.ticker,
          price: snap.quote?.price ?? null,
          changePercent: snap.quote?.changePercent ?? null,
          marketCap: snap.quote?.marketCap ?? null,
          sector: snap.fundamentals?.sector || snap.quote?.sector || null,
          pe: snap.fundamentals?.trailingPE ?? null,
          pb: snap.fundamentals?.priceToBook ?? null,
          roe: snap.fundamentals?.returnOnEquity ?? null,
          debtToEquity: snap.fundamentals?.debtToEquity ?? null,
          fScore: snap.fundamentals?.fScore ?? null,
          rsi: snap.technicals?.current?.rsi ?? null,
          ema5: snap.technicals?.current?.ema5 ?? null,
          ema13: snap.technicals?.current?.ema13 ?? null,
          ema26: snap.technicals?.current?.ema26 ?? null,
          signal: snap.technicals?.signals?.summary?.overall || 'NEUTRAL',
          signalScore: snap.technicals?.signals?.summary?.score ?? 0,
          rs20d: snap.marketRegime?.relativeStrength20d ?? null,
          timesfmReturn: snap.timesfm?.expected_return_pct ?? null,
          quantConfidence: snap.quantView?.confidence ?? null,
          synthetic: snap.synthetic,
          sources: snap.sources,
        };
      } catch (e) {
        return { ticker: t, error: e.message };
      }
    }));
    res.json({ success: true, data: results });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// AI-only leg (reads cached market snapshot in RAM, runs OpenRouter analysis).
app.get('/api/analyze/:ticker/ai', tickerParamMiddleware, aiLimiter, async (req, res) => {
  try {
    const ticker = req.params.ticker;
    const snap = await getMarketSnapshot(ticker, '1d');
    if (rejectIfUnreliable(ticker, snap, res)) return;

    const cleanFundamentals = (snap.sources?.fundamentals === 'synthetic' || snap.fundamentals?._synthetic)
      ? null
      : snap.fundamentals;

    const rawAi = await analyzeStock(ticker, {
      quote: snap.quote,
      fundamentals: cleanFundamentals,
      dailyTechnicals: snap.technicals,
      news: snap.news,
      timesfm: snap.timesfm,
      quantView: snap.quantView || null,
      marketRegime: snap.marketRegime || null,
    });
    const aiAnalysis = validateAndEnrichAiPlan(rawAi, {
      livePrice: snap.quote?.price,
      atr: snap.technicals?.current?.atr,
      actionField: 'action',
      isDailyPick: false,
    });

    res.json({
      success: true,
      data: {
        aiAnalysis,
        sources: snap.sources,
        asOf: snap.asOf,
      },
    });
  } catch (error) {
    console.error(`❌ AI analysis failed for ${req.params.ticker}:`, error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/analyze/:ticker', tickerParamMiddleware, aiLimiter, async (req, res) => {
  try {
    const ticker = req.params.ticker;
    console.log(`\n🔍 Analyzing ${ticker} for Investment...`);

    const snap = await getMarketSnapshot(ticker, '1d');
    if (rejectIfUnreliable(ticker, snap, res)) return;

    const { quote, fundamentals, news, timesfm, technicals: dailyTechnicals, sources } = snap;
    const cleanFundamentals = (sources?.fundamentals === 'synthetic' || fundamentals?._synthetic)
      ? null
      : fundamentals;

    console.log(`  ✅ Market & News Data fetched${timesfm ? ' (incl. TimesFM quant)' : ''} [${sources.quote}/${sources.fundamentals}/${sources.history}]`);

    const rawAi = await analyzeStock(ticker, {
      quote,
      fundamentals: cleanFundamentals,
      dailyTechnicals,
      news,
      timesfm,
      quantView: snap.quantView || null,
      marketRegime: snap.marketRegime || null,
    });
    const aiAnalysis = validateAndEnrichAiPlan(rawAi, {
      livePrice: quote?.price,
      atr: dailyTechnicals?.current?.atr,
      actionField: 'action',
      isDailyPick: false,
    });
    console.log(`  ✅ AI Investment Analysis complete`);

    res.json({
      success: true,
      data: {
        ...shapeMarketPayload(snap),
        aiAnalysis,
      },
      synthetic: snap.synthetic,
    });
  } catch (error) {
    console.error(`❌ Analysis failed for ${req.params.ticker}:`, error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/watchlist/scan', async (req, res) => {
  try {
    const { tickers: rawTickers } = req.body;
    if (!rawTickers || !Array.isArray(rawTickers) || rawTickers.length === 0) {
      return res.status(400).json({ success: false, error: 'Provide an array of tickers' });
    }

    const tickers = [...new Set(rawTickers.map(sanitizeTicker).filter(Boolean))].slice(0, 10);
    if (!tickers.length) {
      return res.status(400).json({ success: false, error: 'No valid tickers provided' });
    }
    // One batched request warms the quote cache for the bundles below.
    await getQuotesBatch(tickers);

    // Watchlist only needs quote + intraday technicals (skip fundamentals & news).
    const results = [];
    for (let i = 0; i < tickers.length; i += 4) {
      const batch = tickers.slice(i, i + 4);
      const batchRes = await Promise.all(batch.map(async (ticker) => {
        try {
          const bundle = await getScreeningBundle(ticker, {
            period: 'intraday',
            news: false,
            skipFundamentals: true,
          });
          const { quote, technicals } = bundle;
          const emaSig = technicals.signals.individual.find(s => s.indicator.startsWith('EMA'));

          return {
            ticker: ticker.toUpperCase(),
            name: quote.name,
            price: quote.price,
            change: quote.changePercent,
            signal: technicals.signals.summary.overall,
            emaSignal: emaSig?.signal || null,
            buySignals: technicals.signals.summary.buy,
            sellSignals: technicals.signals.summary.sell,
            rsi: technicals.current.rsi,
          };
        } catch (e) {
          return {
            ticker: ticker.toUpperCase(),
            error: e.message,
          };
        }
      }));
      results.push(...batchRes);
    }

    res.json({ success: true, data: results });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/daily-pick', aiLimiter, async (req, res) => {
  try {
    const data = await cached('daily-pick', TTL.DAILY_PICK, computeDailyPick);
    res.json({ success: true, data });
  } catch (error) {
    console.error('❌ Daily pick analysis failed:', error.message);
    res.status(500).json({
      success: false,
      error: error.message,
      fallback: 'Try again in a few moments. The AI analysis requires significant computation.',
    });
  }
});

// Cheap daily pick: snapshots screen all 50 stocks with ZERO live calls
// when fresh, else 1 batched quote request. Full analysis on top 10, with
// precomputed technicals when fresh. Result cached 12h (it's a *daily* pick).
async function computeDailyPick() {
  console.log('\n🧠 Starting Deep Daily Pick Analysis...');

  // Screen off the 30-min snapshot when fresh, else one batched call.
  let allQuotes;
  const snapQuotes = await getSnapshotQuotes();
  if (snapQuotes) {
    console.log(`   Screening ${NIFTY_50.length} Nifty 50 stocks (snapshot ${snapQuotes.asOf})...`);
    // Snapshot map is keyed by symbol; restore the symbol field and warm quote cache.
    allQuotes = NIFTY_50
      .filter(t => snapQuotes.quotes[t] && snapQuotes.quotes[t].price > 0)
      .map(t => {
        const q = { symbol: t, ...snapQuotes.quotes[t] };
        cacheSet(`quote:${t}`, q, TTL.QUOTE);
        return q;
      });
  } else {
    console.log(`   Screening ${NIFTY_50.length} Nifty 50 stocks (1 batched request)...`);
    allQuotes = await getQuotesBatch(NIFTY_50);
  }
  const realQuotes = allQuotes.filter(q => q && q.source !== 'synthetic' && !q._synthetic && q.price > 0);
  if (realQuotes.length === 0) {
    throw new Error('Live exchange quotes unavailable for Nifty 50 screening. Refusing synthetic daily pick.');
  }

  // Screen: momentum + volume activity + distance from 52w low (value).
  const screened = realQuotes
    .map(q => {
      const range = (q.fiftyTwoWeekHigh || 0) - (q.fiftyTwoWeekLow || 0);
      const offLow = range > 0 ? ((q.price - q.fiftyTwoWeekLow) / range) * 100 : 50;
      const volRatio = q.avgVolume > 0 ? q.volume / q.avgVolume : 1;
      const score = (q.changePercent || 0) * 2 + Math.min(volRatio, 3) * 5 + (100 - offLow) * 0.1;
      return { q, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 10)
    .map(s => s.q.symbol);

  console.log(`   ✅ Screened to ${screened.length} candidates, running full analysis...`);

  // Precomputed technicals (after-close snapshot) skip 10 live chart calls.
  const [snapTech, marketRegime] = await Promise.all([
    getSnapshotTechnicals(),
    getMarketRegime().catch(() => null),
  ]);
  if (snapTech) console.log(`   Using snapshot technicals (${snapTech.asOf})`);

  const candidates = [];
  for (let i = 0; i < screened.length; i += 3) {
    const batch = screened.slice(i, i + 3);
    const batchResults = await Promise.all(batch.map(async (ticker) => {
      try {
        // Snapshot technicals skip the live chart fetch for this ticker.
        const snapT = snapTech?.technicals?.[ticker] || null;
        const bundle = await getScreeningBundle(ticker, { period: '1d', news: true, timesfm: true, skipHistory: !!snapT });
        if (bundle.sources?.quote === 'synthetic' || bundle.quote?._synthetic) return null;
        if (!snapT && (bundle.sources?.history === 'synthetic' || bundle.history?._synthetic)) return null;
        const technicals = snapT || bundle.technicals;
        const { quote, news, timesfm } = bundle;
        const fundamentals = (bundle.sources?.fundamentals === 'synthetic' || bundle.fundamentals?._synthetic)
          ? null
          : bundle.fundamentals;
        const volumeRatio = quote.avgVolume > 0 ? (quote.volume / quote.avgVolume) * 100 : 100;
        const marketCapFormatted = formatInrCrores(quote.marketCap);

        const closes = (bundle.history || []).map(b => b.close).filter(Number.isFinite);
        const stockRet20 = closes.length >= 21 && closes[closes.length - 21] > 0
          ? ((closes[closes.length - 1] / closes[closes.length - 21]) - 1) * 100
          : null;
        const relativeStrength20d = (stockRet20 != null && marketRegime?.niftyReturn20d != null)
          ? Math.round((stockRet20 - marketRegime.niftyReturn20d) * 100) / 100
          : null;

        return {
          ticker,
          name: quote.name,
          price: quote.price,
          changePercent: quote.changePercent,
          volumeRatio,
          marketCap: quote.marketCap,
          marketCapFormatted,
          fiftyTwoWeekHigh: quote.fiftyTwoWeekHigh,
          fiftyTwoWeekLow: quote.fiftyTwoWeekLow,
          fundamentals,
          technicals,
          news: news || [],
          timesfm: timesfm || null,
          relativeStrength20d,
          quantView: buildQuantView({ quote, history: bundle.history, timesfm, technicals }),
        };
      } catch (e) {
        console.warn(`   ⚠️ Skipping ${ticker}: ${e.message}`);
        return null;
      }
    }));
    candidates.push(...batchResults.filter(Boolean));
  }

  if (candidates.length === 0) {
    throw new Error('No reliable non-synthetic candidates available for daily pick.');
  }

  console.log(`   ✅ Full data for ${candidates.length} candidates`);
  console.log(`   🤖 Sending to AI for deep analysis...`);

  const rawDecision = await deepDailyPickAnalysis(candidates, marketRegime);
  const winner = candidates.find(c => c.ticker === String(rawDecision.best_ticker || '').toUpperCase())
    || candidates[0];
  const aiDecision = validateAndEnrichAiPlan(
    { ...rawDecision, best_ticker: winner.ticker, name: rawDecision.name || winner.name },
    {
      livePrice: winner.price,
      atr: winner.technicals?.current?.atr,
      actionField: 'investment_type',
      isDailyPick: true,
    }
  );

  console.log(`   ✅ Daily Pick: ${aiDecision.best_ticker}`);
  console.log(`   📊 Confidence: ${aiDecision.confidence}%\n`);

  return {
    pick: aiDecision,
    marketRegime,
    candidates_analyzed: candidates.length,
    screened_from: NIFTY_50.length,
    timestamp: new Date().toISOString(),
  };
}

// ---------- TimesFM forecasts (nightly batch, see /forecast/README.md) ----------
// NOTE: forecast data is fetched from git disk + GitHub raw at runtime, so
// new workflow results appear WITHOUT a redeploy (revalidated every 5 min).
app.get('/api/universes', async (req, res) => {
  res.json({ success: true, data: await getUniverseStatus() });
});

app.get('/api/forecast/:ticker', tickerParamMiddleware, async (req, res) => {
  // Search across all universes unless caller explicitly specifies one.
  const universe = req.query.universe ? String(req.query.universe) : null;
  if (universe && !UNIVERSES.some(u => u.id === universe)) {
    return res.status(400).json({ success: false, error: `Unknown universe: ${universe}` });
  }
  const fc = await getForecast(req.params.ticker, universe);
  if (!fc) {
    return res.json({
      success: false,
      error: `No TimesFM forecast for this ticker${universe ? ` in ${universe}` : ''} yet. Forecasts refresh nightly; use the Refresh button on the Recommendations page to generate them on demand.`,
    });
  }
  res.json({ success: true, data: fc });
});

app.get('/api/timesfm-picks', async (req, res) => {
  const universe = req.query.universe || 'nifty50';
  const picks = await getTimesfmPicks(universe);
  if (!picks) {
    return res.json({
      success: false,
      error: `TimesFM picks for ${universe} not generated yet. Hit Refresh on the Recommendations page (or wait for the nightly run).`,
    });
  }
  res.json({ success: true, data: picks });
});

// ---------- Long-straddle screener (NSE option chains + TimesFM/ATR edge) ----------
app.get('/api/straddle', async (req, res) => {
  try {
    const data = await screenStraddles();
    res.json({ success: true, data });
  } catch (error) {
    console.error('❌ Straddle screen failed:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

// ---------- Portfolio brief (holdings in, morning brief out) ----------
app.post('/api/portfolio/brief', aiLimiter, async (req, res) => {
  try {
    const raw = Array.isArray(req.body?.tickers) ? req.body.tickers.map(sanitizeTicker).filter(Boolean) : [];
    const data = await buildBrief(raw);
    res.json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

// ---------- Ask terminal (one grounded LLM call over live context) ----------
app.post('/api/ask', aiLimiter, async (req, res) => {
  try {
    const question = String(req.body?.question || '').slice(0, 500).trim();
    if (!question) return res.status(400).json({ success: false, error: 'Ask a question' });
    const holdings = Array.isArray(req.body?.tickers) ? req.body.tickers.slice(0, 12) : [];

    const [snapQuotes, picks] = await Promise.all([
      getSnapshotQuotes().catch(() => null),
      getTimesfmPicks('nifty50').catch(() => null),
    ]);

    let boardLines = '';
    let boardAsOf = '';
    if (snapQuotes?.quotes) {
      boardAsOf = snapQuotes.asOf;
      const rows = Object.entries(snapQuotes.quotes)
        .filter(([, q]) => q && q.price)
        .map(([sym, q]) => ({ sym, ...q }))
        .sort((a, b) => Math.abs(b.changePercent || 0) - Math.abs(a.changePercent || 0))
        .slice(0, 8);
      const nifty = snapQuotes.quotes['^NSEI'];
      boardLines = (nifty ? `NIFTY ${nifty.price} (${nifty.changePercent?.toFixed(2)}%)\n` : '') +
        rows.map(r => `${r.sym}: ₹${r.price} (${r.changePercent >= 0 ? '+' : ''}${r.changePercent?.toFixed(2)}%)`).join('\n');
    }

    const picksLines = picks?.picks
      ? picks.picks.slice(0, 5).map(p => `${p.symbol}: ${p.expected_return_pct >= 0 ? '+' : ''}${p.expected_return_pct}% exp 20d`).join('\n')
      : '';

    const answer = await askAlphabets(question, {
      boardAsOf, boardLines, picksLines,
      holdingsLines: holdings.length ? holdings.join(', ') : '',
    });
    res.json({ success: true, data: answer });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ---------- Calibration scorecard (does the model keep its promises?) ----------
app.get('/api/calibration', async (req, res) => {
  const [calibration, aiDecisions] = await Promise.all([
    loadRepoJson('forecast/calibration.json'),
    loadRepoJson('forecast/ai-decisions.json'),
  ]);
  res.json({
    success: true,
    data: {
      calibration: calibration || { snapshots_evaluated: 0, snapshots_pending: 0, results: {} },
      aiDecisions: Array.isArray(aiDecisions) ? aiDecisions.slice(-20) : [],
    },
  });
});

// Paper-trade track record (committed daily by the papertrade workflow).
app.get('/api/paper-trades', async (req, res) => {
  const data = await loadRepoJson('papertrade/paper-trades.json');
  if (!data) {
    return res.json({ success: false, error: 'No paper trades yet. The tracker runs weekdays after market close.' });
  }
  // Always compute honest cleanStats + legacyPrematureExits even for older committed files.
  const enrichedStats = computePaperStats(
    data.open || [],
    data.closed || [],
    data.stats?.updated || new Date().toISOString().slice(0, 10)
  );
  res.json({ success: true, data: { ...data, stats: { ...data.stats, ...enrichedStats } } });
});

// ---------- Snapshots (precomputed board, see /snapshot/README.md) ----------
app.get('/api/snapshot', async (req, res) => {
  const [quotes, technicals] = await Promise.all([
    loadRepoJson('snapshot/quotes.json'),
    loadRepoJson('snapshot/technicals.json'),
  ]);
  res.json({ success: true, data: { quotes, technicals } });
});

// Trigger the TimesFM workflow on demand via the GitHub API.
// Needs GH_PAT env (fine-grained PAT with Actions: read+write on this repo).
// Free limits reminder: public repo = unlimited Actions minutes; each run
// takes ~5-12 min. Don't spam it — forecasts only change after market close.
const GH_REPO = process.env.GH_REPO || 'bhalekarabhijit/alphabets';
const GH_WORKFLOW = 'timesfm-nightly.yml';

app.post('/api/forecast/refresh', refreshLimiter, async (req, res) => {
  const universe = req.body?.universe || 'nifty50';
  if (!UNIVERSES.some(u => u.id === universe)) {
    return res.status(400).json({ success: false, error: `Unknown universe: ${universe}` });
  }
  if (!process.env.GH_PAT) {
    return res.status(503).json({
      success: false,
      error: 'Workflow trigger not configured. Set GH_PAT (GitHub PAT with Actions write) on the server to enable one-click refresh.',
    });
  }
  try {
    const ghRes = await fetch(
      `https://api.github.com/repos/${GH_REPO}/actions/workflows/${GH_WORKFLOW}/dispatches`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${process.env.GH_PAT}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
        body: JSON.stringify({ ref: 'main', inputs: { universe } }),
      }
    );
    if (ghRes.status === 204) {
      return res.json({
        success: true,
        message: `Forecast run started for ${universe}. Fresh picks land in ~10 min (watch the Actions tab or wait for auto-refresh).`,
        actionsUrl: `https://github.com/${GH_REPO}/actions/workflows/${GH_WORKFLOW}`,
      });
    }
    const errText = await ghRes.text();
    console.error('GitHub dispatch failed:', ghRes.status, errText.slice(0, 200));
    return res.status(502).json({ success: false, error: `GitHub rejected the trigger (HTTP ${ghRes.status}). Check GH_PAT scopes.` });
  } catch (e) {
    return res.status(502).json({ success: false, error: `Could not reach GitHub: ${e.message}` });
  }
});

app.listen(PORT, () => {
  console.log(`\n🚀 Alphabets API Server running on http://localhost:${PORT}`);
  console.log(`   Market Focus: India (NSE/BSE)`);
  console.log(`   Daily Pick: Scans ${NIFTY_50.length} Nifty 50 stocks`);
  console.log(`\n   Try: http://localhost:${PORT}/api/analyze/RELIANCE.NS\n`);
});
