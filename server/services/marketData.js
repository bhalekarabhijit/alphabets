// Unified market-data layer — the ONLY way routes fetch market data.
//
// Every consumer (analyze, watchlist, daily-pick, straddle, portfolio, ask)
// goes through here and gets one stamped bundle:
//   { ticker, asOf, quote, fundamentals, history, technicals, news, timesfm,
//     sources: { quote, fundamentals, history, news, timesfm },
//     synthetic: <true if ANY leg is synthetic> }
//
// Rules:
// - Bulk quote path (getQuotesBatch) is preferred for screening lists.
// - Callers never touch yahooFinance/fallbacks directly anymore.

import {
  getQuote, getQuotesBatch, getFundamentals, getHistoricalData,
  getYahooNews, getLastSource,
} from './yahooFinance.js';
import { computeIndicators } from './technicalAnalysis.js';
import { getForecast } from './timesfmForecast.js';
import { loadRepoJson } from './repoJson.js';
import { buildQuantView } from './quantView.js';
import { cached } from './cache.js';

export { getQuotesBatch };

export const SNAPSHOT_QUOTES_MAX_AGE_MS = 45 * 60 * 1000;  // 30-min cadence + slack
export const SNAPSHOT_TECH_MAX_AGE_MS = 26 * 60 * 60 * 1000; // daily after close

function isFresh(doc, maxAgeMs) {
  if (!doc || !doc.asOf) return false;
  return Date.now() - new Date(doc.asOf).getTime() < maxAgeMs;
}

/** Precomputed Nifty board (30-min cadence). Null when missing/stale. */
export async function getSnapshotQuotes() {
  const doc = await loadRepoJson('snapshot/quotes.json');
  return isFresh(doc, SNAPSHOT_QUOTES_MAX_AGE_MS) ? doc : null;
}

/** Precomputed daily technicals (after close). Null when missing/stale. */
export async function getSnapshotTechnicals() {
  const doc = await loadRepoJson('snapshot/technicals.json');
  return isFresh(doc, SNAPSHOT_TECH_MAX_AGE_MS) ? doc : null;
}

function isSyntheticSource(s) {
  return s === 'synthetic';
}

function return20d(history) {
  const closes = (history || []).map(b => b.close).filter(Number.isFinite);
  if (closes.length < 21) return null;
  const prev = closes[closes.length - 21];
  return prev > 0 ? ((closes[closes.length - 1] / prev) - 1) * 100 : null;
}

/**
 * Cached market regime: Nifty 50 (^NSEI) trend + India VIX (^INDIAVIX).
 * Never throws; returns null on failure so single-stock analysis stays resilient.
 */
export async function getMarketRegime() {
  return cached('market-regime', 15 * 60 * 1000, async () => {
    try {
      const [niftyHist, vixQuote] = await Promise.all([
        getHistoricalData('^NSEI', '1d').catch(() => null),
        getQuote('^INDIAVIX').catch(() => null),
      ]);
      if (!niftyHist || niftyHist.length < 20 || niftyHist._synthetic) return null;

      const tech = computeIndicators(niftyHist);
      const c = tech.current;
      const ret20 = return20d(niftyHist);
      const last = niftyHist[niftyHist.length - 1];
      const prev = niftyHist[niftyHist.length - 2];
      const changePct = prev?.close ? ((last.close - prev.close) / prev.close) * 100 : null;

      let trend = 'MIXED';
      if (c.ema5 && c.ema13 && c.ema26) {
        if (c.price > c.ema5 && c.ema5 > c.ema13 && c.ema13 > c.ema26) trend = 'BULLISH';
        else if (c.price < c.ema5 && c.ema5 < c.ema13 && c.ema13 < c.ema26) trend = 'BEARISH';
      }

      const vix = vixQuote && !vixQuote._synthetic && vixQuote.price > 0 ? vixQuote.price : null;
      const vixRegime = vix == null ? null : vix < 13 ? 'LOW' : vix <= 18 ? 'NORMAL' : 'ELEVATED';

      return {
        niftyPrice: c.price ? Math.round(c.price * 100) / 100 : null,
        niftyChangePct: changePct != null ? Math.round(changePct * 100) / 100 : null,
        niftyReturn20d: ret20 != null ? Math.round(ret20 * 100) / 100 : null,
        niftyTrend: trend,
        niftyRsi: c.rsi != null ? Math.round(c.rsi * 10) / 10 : null,
        indiaVix: vix != null ? Math.round(vix * 100) / 100 : null,
        vixRegime,
      };
    } catch {
      return null;
    }
  });
}

/**
 * Full bundle for one ticker: everything /api/analyze needs.
 * Response-shaping stays in index.js; this returns raw material + stamps.
 */
export async function getMarketSnapshot(ticker, period = '1d') {
  const [quoteRaw, fundamentals, history, news, timesfm, baseRegime] = await Promise.all([
    getQuote(ticker),
    getFundamentals(ticker),
    getHistoricalData(ticker, period),
    getYahooNews(ticker),
    getForecast(ticker).catch(() => null),
    ticker.toUpperCase().startsWith('^') ? Promise.resolve(null) : getMarketRegime().catch(() => null),
  ]);

  const quote = (!quoteRaw.marketCap && fundamentals?.marketCap)
    ? { ...quoteRaw, marketCap: fundamentals.marketCap }
    : quoteRaw;

  const canon = quote.symbol || ticker.toUpperCase();
  const sources = {
    quote: quote.source || 'unknown',
    fundamentals: fundamentals.source || 'unknown',
    history: history?._source || getLastSource(`hist:${canon}:${period}`),
    news: news?._source || getLastSource(`news:${canon}`),
    timesfm: timesfm ? 'timesfm' : 'none',
  };

  const technicals = computeIndicators(history);
  const quantView = buildQuantView({ quote, history, timesfm, technicals });

  const stockRet20 = return20d(history);
  const marketRegime = baseRegime
    ? {
        ...baseRegime,
        stockReturn20d: stockRet20 != null ? Math.round(stockRet20 * 100) / 100 : null,
        relativeStrength20d: (stockRet20 != null && baseRegime.niftyReturn20d != null)
          ? Math.round((stockRet20 - baseRegime.niftyReturn20d) * 100) / 100
          : null,
      }
    : null;

  return {
    ticker: canon,
    asOf: new Date().toISOString(),
    quote,
    fundamentals,
    history,
    technicals,
    quantView,
    marketRegime,
    news,
    timesfm,
    sources,
    synthetic: [sources.quote, sources.fundamentals, sources.history]
      .some(isSyntheticSource),
  };
}

/**
 * Lighter bundle for screening lists (watchlist, daily-pick candidates).
 * News and fundamentals may be skipped via opts for speed and rate-limit savings.
 */
export async function getScreeningBundle(ticker, opts = {}) {
  const {
    period = '1d',
    news: wantNews = true,
    timesfm: wantTimesfm = false,
    skipHistory = false,
    skipFundamentals = false,
  } = opts;
  const [quoteRaw, fundamentals, history, news, timesfm] = await Promise.all([
    getQuote(ticker),
    skipFundamentals ? Promise.resolve(null) : getFundamentals(ticker),
    skipHistory ? Promise.resolve(null) : getHistoricalData(ticker, period),
    wantNews ? getYahooNews(ticker) : Promise.resolve([]),
    wantTimesfm ? getForecast(ticker).catch(() => null) : Promise.resolve(null),
  ]);

  const quote = (!quoteRaw.marketCap && fundamentals?.marketCap)
    ? { ...quoteRaw, marketCap: fundamentals.marketCap }
    : quoteRaw;

  const canon = quote.symbol || ticker.toUpperCase();
  const sources = {
    quote: quote.source || 'unknown',
    fundamentals: skipFundamentals ? 'skipped' : (fundamentals?.source || 'unknown'),
    history: skipHistory ? 'skipped' : (history?._source || getLastSource(`hist:${canon}:${period}`)),
    news: wantNews ? (news?._source || getLastSource(`news:${canon}`)) : 'skipped',
    timesfm: timesfm ? 'timesfm' : 'none',
  };

  return {
    ticker: canon,
    asOf: new Date().toISOString(),
    quote,
    fundamentals,
    history,
    technicals: skipHistory ? null : computeIndicators(history),
    news,
    timesfm,
    sources,
    synthetic: [sources.quote, sources.fundamentals, sources.history]
      .some(isSyntheticSource),
  };
}
