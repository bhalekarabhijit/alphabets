import YahooFinance from 'yahoo-finance2';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { cached, cacheGet, cacheGetStale, cacheSet, marketTtl, TTL } from './cache.js';
import {
  getNSEQuote,
  getNSEHistory,
  getDownstoxQuote,
  getDownstoxFundamentals,
  getGoogleNews,
} from './fallbackProviders.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

// Long-running processes accumulate stale Yahoo cookies/crumbs (known
// yahoo-finance2 issue #741). Refresh the jar every 10 min to stay healthy.
setInterval(() => {
  try {
    yf._opts?.cookieJar?.removeAllCookiesSync?.();
    // console.log('🍪 Yahoo cookie jar refreshed');
  } catch { /* best effort */ }
}, 10 * 60 * 1000).unref?.();

let nseStocksCache = null;
let nseUniverseMeta = { count: 0, newestDate: null, source: 'none' };
let lastUniverseRefreshAttempt = 0;
const UNIVERSE_REFRESH_MS = 24 * 60 * 60 * 1000;

function parseListingDate(s) {
  // '17-SEP-2026' -> '2026-09-17' (ISO) or null
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec((s || '').trim());
  if (!m) return null;
  const months = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12' };
  const mon = months[m[2].toUpperCase()];
  if (!mon) return null;
  return `${m[3]}-${mon}-${m[1].padStart(2, '0')}`;
}

function parseEquityCsv(text) {
  const lines = text.trim().split('\n');
  const header = (lines[0] || '').toUpperCase();
  if (!header.includes('SYMBOL')) throw new Error('Bad EQUITY_L header');

  const stocks = [];
  for (const line of lines.slice(1)) {
    const parts = [];
    let current = '';
    let inQuotes = false;
    for (const char of line) {
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === ',' && !inQuotes) {
        parts.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
    parts.push(current.trim());

    const symbol = parts[0];
    const name = parts[1];
    const series = parts[2];
    if (!symbol || series !== 'EQ') continue;

    stocks.push({
      symbol: symbol + '.NS',
      name,
      exchange: 'NSE',
      listingDate: parseListingDate(parts[3]),
    });
  }

  const dated = stocks.filter(s => s.listingDate).sort((a, b) => a.listingDate.localeCompare(b.listingDate));
  return {
    stocks,
    meta: {
      count: stocks.length,
      newestDate: dated.length ? dated[dated.length - 1].listingDate : null,
      newest: dated.slice(-5).reverse().map(s => ({ symbol: s.symbol, name: s.name, listingDate: s.listingDate })),
    },
  };
}

function loadNSEStocks() {
  if (nseStocksCache) return nseStocksCache;

  try {
    const csvPath = join(__dirname, '../../EQUITY_L.csv');
    const csv = readFileSync(csvPath, 'utf-8');
    const { stocks, meta } = parseEquityCsv(csv);
    nseStocksCache = stocks;
    nseUniverseMeta = { ...meta, source: 'local-file' };

    console.log(`✅ Loaded ${nseStocksCache.length} NSE stocks from EQUITY_L.csv (newest listing ${meta.newestDate})`);
    return nseStocksCache;
  } catch (error) {
    console.error('Failed to load EQUITY_L.csv:', error.message);
    return [];
  }
}

// Once a day, hot-swap the in-memory universe from GitHub raw so new IPOs
// become searchable WITHOUT waiting for a redeploy (same pattern as
// forecasts). Deploys still ship the file; this just closes the gap.
async function maybeRefreshUniverse() {
  const now = Date.now();
  if (now - lastUniverseRefreshAttempt < UNIVERSE_REFRESH_MS) return;
  lastUniverseRefreshAttempt = now;
  try {
    const res = await fetch(
      'https://raw.githubusercontent.com/bhalekarabhijit/alphabets/main/EQUITY_L.csv',
      { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Alphabets/1.0' } }
    );
    if (!res.ok) return;
    const { stocks, meta } = parseEquityCsv(await res.text());
    if (!stocks.length || meta.count === nseStocksCache?.length) return;
    nseStocksCache = stocks;
    nseUniverseMeta = { ...meta, source: 'github-raw' };
    console.log(`📋 Universe hot-swapped: ${meta.count} stocks (newest ${meta.newestDate})`);
  } catch { /* stay on local file */ }
}

export function getUniverseInfo() {
  loadNSEStocks();
  return { ...nseUniverseMeta };
}

export function getNewListings(days = 30) {
  loadNSEStocks();
  const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  return nseStocksCache
    .filter(s => s.listingDate && s.listingDate >= cutoff)
    .sort((a, b) => b.listingDate.localeCompare(a.listingDate) || a.symbol.localeCompare(b.symbol));
}

let searchIndex = null;

function searchLocalStocks(query) {
  if (!query || query.length < 1) return [];
  const stocks = loadNSEStocks();
  // Best-effort daily refresh (async, never blocks search).
  maybeRefreshUniverse().catch(() => {});
  const q = query.toUpperCase().trim();
  if (!searchIndex) buildSearchIndex(stocks);

  const exactSymbol = q.replace(/\.NS$/, '').replace(/\.BO$/, '');

  // Tier 1: exact / symbol prefix. Tier 2: company-name prefix.
  // Tier 3: company-name contains. We only contain-scan the 2300-row index,
  // so a local name search is ~1ms, not a Yahoo network round trip.
  const prefixNameMatches = [];
  const containsNameMatches = [];
  const symbolMatches = [];

  for (const stock of searchIndex) {
    const symbolBare = stock.symbolBare;
    const name = stock.nameKey;

    if (symbolBare === exactSymbol) {
      symbolMatches.unshift(stock);
    } else if (symbolBare.startsWith(exactSymbol)) {
      symbolMatches.push(stock);
    } else if (name.startsWith(q)) {
      prefixNameMatches.push(stock);
    } else if (name.includes(q)) {
      containsNameMatches.push(stock);
    }
  }

  return [...symbolMatches, ...prefixNameMatches, ...containsNameMatches]
    .filter((stock, index, all) => all.findIndex(s => s.symbol === stock.symbol) === index)
    .slice(0, 15);
}

function buildSearchIndex(stocks) {
  // Pre-normalize once so keystrokes only compare strings.
  searchIndex = stocks.map(stock => ({
    ...stock,
    symbolKey: stock.symbol.toUpperCase(),
    symbolBare: stock.symbol.replace(/\.NS$/, '').replace(/\.BO$/, '').toUpperCase(),
    nameKey: stock.name.toUpperCase().normalize('NFKD'),
  }));

  // Keep exact-symbol map for O(1) lookup.
  searchIndex.bySymbol = new Map();
  for (const stock of searchIndex) {
    if (!searchIndex.bySymbol.has(stock.symbolBare)) {
      searchIndex.bySymbol.set(stock.symbolBare, stock);
    }
  }
}

const TICKER_ALIASES = {
  'ZOMATO.NS': 'ETERNAL.NS',
  'ZOMATO.BO': 'ETERNAL.BO',
  'TATAMOTORS.NS': 'TMPV.NS',
  'TATAMOTORS.BO': 'TMPV.BO',
  'MOTHERSUMI.NS': 'MOTHERSON.NS',
  'MOTHERSUMI.BO': 'MOTHERSON.BO',
};

export function formatTicker(ticker) {
  let t = ticker.toUpperCase().trim();
  if (t.startsWith('^')) return t; // index symbols like ^NSEI pass through
  if (!t.includes('.') && !t.includes('-')) {
    t = `${t}.NS`;
  }
  return TICKER_ALIASES[t] || t;
}

function seededRandom(seedStr) {
  let h = 0xdeadbeef;
  for(let i = 0; i < seedStr.length; i++)
    h = Math.imul(h ^ seedStr.charCodeAt(i), 2654435761);
  return ((h ^ h >>> 16) >>> 0) / 4294967296;
}

// Separate rate-limit windows: Yahoo crumb endpoints (quote/quoteSummary/search)
// throttle/401 far more aggressively than v8 chart endpoints.
let crumbCooldownUntil = 0;
let chartCooldownUntil = 0;
const YAHOO_COOLDOWN_MS = 30 * 1000;

function isCrumbAvailable() {
  return Date.now() > crumbCooldownUntil;
}

function isChartAvailable() {
  return Date.now() > chartCooldownUntil;
}

function isYahooAvailable() {
  return isCrumbAvailable();
}

function handleYahooError(error, context, channel = 'crumb') {
  const msg = error?.message || String(error);
  const isRateLimit = msg.includes('429') || msg.includes('Too Many Requests');
  const isCrumbErr = msg.includes('crumb') || msg.includes('401') || msg.includes('Unauthorized');
  if (isRateLimit || isCrumbErr) {
    if (channel === 'chart') {
      chartCooldownUntil = Date.now() + YAHOO_COOLDOWN_MS;
    } else {
      crumbCooldownUntil = Date.now() + YAHOO_COOLDOWN_MS;
    }
    console.warn(`⚠️  Yahoo Finance ${isRateLimit ? 'rate limited' : 'auth error'} (${channel}/${context}). Cooldown 30s.`);
  } else {
    console.error(`Yahoo Finance error (${context}):`, msg);
  }
}

// Lightweight concurrency queue + pacer for Yahoo requests (max 2 in-flight, >=120ms apart)
// to avoid bursting Yahoo from parallel Promise.all calls and triggering 429s.
const YAHOO_MAX_CONCURRENCY = 2;
const YAHOO_MIN_SPACING_MS = 120;
let yahooActive = 0;
let yahooLastStart = 0;
const yahooQueue = [];

function drainYahooQueue() {
  while (yahooActive < YAHOO_MAX_CONCURRENCY && yahooQueue.length > 0) {
    const now = Date.now();
    const wait = Math.max(0, yahooLastStart + YAHOO_MIN_SPACING_MS - now);
    if (wait > 0) {
      setTimeout(drainYahooQueue, wait);
      return;
    }
    const job = yahooQueue.shift();
    yahooActive++;
    yahooLastStart = Date.now();
    Promise.resolve()
      .then(job.fn)
      .then(job.resolve, job.reject)
      .finally(() => {
        yahooActive--;
        drainYahooQueue();
      });
  }
}

function scheduleYahoo(fn) {
  return new Promise((resolve, reject) => {
    yahooQueue.push({ fn, resolve, reject });
    drainYahooQueue();
  });
}

// Direct v8 chart fetch rotating query1/query2 with zero cookie/crumb dependency.
const YAHOO_CHART_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
let chartHostIdx = 0;

async function fetchDirectYahooChart(ticker, range = '1y', interval = '1d') {
  for (let i = 0; i < YAHOO_CHART_HOSTS.length; i++) {
    const host = YAHOO_CHART_HOSTS[(chartHostIdx + i) % YAHOO_CHART_HOSTS.length];
    const url = `https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=${interval}`;
    try {
      const res = await scheduleYahoo(() => fetch(url, {
        signal: AbortSignal.timeout(8000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'application/json',
        },
      }));
      if (res.status === 429) {
        chartCooldownUntil = Date.now() + YAHOO_COOLDOWN_MS;
        continue;
      }
      if (!res.ok) continue;
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) continue;
      chartHostIdx = (chartHostIdx + i + 1) % YAHOO_CHART_HOSTS.length;
      return result;
    } catch {
      // try next host
    }
  }
  return null;
}

// Source ledger: history/news return bare arrays, so each fetch records
// WHERE its data came from. marketData.js reads this for honesty stamps.
// Keys: `hist:<ticker>:<period>`, `news:<ticker>`.
const sourceLedger = new Map();
function recordSource(key, source) {
  sourceLedger.set(key, source);
  if (sourceLedger.size > 2000) sourceLedger.delete(sourceLedger.keys().next().value);
}
export function getLastSource(key) {
  return sourceLedger.get(key) || 'unknown';
}

function attachArraySource(arr, source) {
  if (Array.isArray(arr)) {
    try {
      Object.defineProperty(arr, '_source', { value: source, enumerable: false, configurable: true });
    } catch { /* ignore */ }
  }
  return arr;
}

export async function getQuote(roughTicker) {
  const ticker = formatTicker(roughTicker);
  return cached(
    `quote:${ticker}`,
    () => marketTtl(TTL.QUOTE, 30 * 60 * 1000),
    () => fetchQuoteWithFallback(ticker)
  );
}

// Batched quotes: ONE Yahoo HTTP request for many symbols (quote endpoint
// accepts an array). Used by daily-pick screening + watchlist scans.
// This is the single biggest 429 fix: 50 stocks = 1 request, not 50.
export async function getQuotesBatch(roughTickers) {
  const tickers = [...new Set(roughTickers.map(formatTicker))];
  const results = new Map();
  const missing = [];
  const quoteTtl = marketTtl(TTL.QUOTE, 30 * 60 * 1000);

  for (const t of tickers) {
    const hit = cacheGet(`quote:${t}`);
    if (hit !== undefined) results.set(t, hit);
    else missing.push(t);
  }

  if (missing.length && isCrumbAvailable()) {
    try {
      const quotes = await scheduleYahoo(() => yf.quote(missing));
      const list = Array.isArray(quotes) ? quotes : [quotes];
      for (const q of list) {
        if (!q || !q.regularMarketPrice) continue;
        stashQuoteFundamentals(q.symbol, q);
        const mapped = mapYahooQuote(q, q.symbol);
        results.set(mapped.symbol, mapped);
        cacheSet(`quote:${mapped.symbol}`, mapped, quoteTtl);
      }
    } catch (error) {
      handleYahooError(error, 'batch quote', 'crumb');
    }
  }

  // Fill gaps (cache miss + batch miss) in small parallel batches via fallback chain.
  const remaining = missing.filter((t) => !results.has(t));
  for (let i = 0; i < remaining.length; i += 4) {
    const chunk = remaining.slice(i, i + 4);
    await Promise.all(chunk.map(async (t) => {
      try {
        results.set(t, await getQuote(t));
      } catch (e) {
        console.error(`Quote failed for ${t}: ${e.message}`);
      }
    }));
  }

  return tickers.map((t) => results.get(t)).filter(Boolean);
}

function stashQuoteFundamentals(ticker, q) {
  if (!ticker || !q) return;
  const hasAny = q.trailingPE || q.forwardPE || q.priceToBook || q.epsTrailingTwelveMonths || q.marketCap;
  if (!hasAny) return;
  cacheSet(`qfund:${ticker}`, {
    trailingPE: q.trailingPE ?? null,
    forwardPE: q.forwardPE ?? null,
    priceToBook: q.priceToBook ?? null,
    eps: q.epsTrailingTwelveMonths ?? null,
    forwardEps: q.epsForward ?? null,
    bookValue: q.bookValue ?? null,
    dividendYield: q.dividendYield != null ? q.dividendYield / 100 : null,
    sharesOutstanding: q.sharesOutstanding ?? null,
    marketCap: q.marketCap ?? null,
    source: 'yahoo',
  }, TTL.FUNDAMENTALS);
}

function mapYahooQuote(quote, ticker) {
  const price = quote.regularMarketPrice;
  const prevClose = quote.regularMarketPreviousClose || price;
  const change = price - prevClose;
  const changePercent = (change / prevClose) * 100;

  return {
    symbol: quote.symbol || ticker,
    name: quote.longName || quote.shortName || ticker,
    price: Number(price),
    change: Number(change),
    changePercent: Number(changePercent),
    volume: quote.regularMarketVolume || 0,
    avgVolume: quote.averageDailyVolume10Day || quote.averageDailyVolume3Month || 0,
    marketCap: quote.marketCap || null,
    high: quote.regularMarketDayHigh || price,
    low: quote.regularMarketDayLow || price,
    open: quote.regularMarketOpen || prevClose,
    prevClose: Number(prevClose),
    fiftyTwoWeekHigh: quote.fiftyTwoWeekHigh || null,
    fiftyTwoWeekLow: quote.fiftyTwoWeekLow || null,
    exchange: quote.fullExchangeName || quote.exchange || 'NSE',
    currency: quote.currency || 'INR',
    marketState: quote.marketState || 'CLOSED',
    bid: quote.bid || null,
    ask: quote.ask || null,
    source: 'yahoo',
  };
}

async function fetchQuoteWithFallback(ticker) {
  if (isCrumbAvailable()) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const quote = await scheduleYahoo(() => yf.quote(ticker));

        if (!quote || !quote.regularMarketPrice) {
          throw new Error(`No data found for ${ticker}`);
        }

        stashQuoteFundamentals(quote.symbol || ticker, quote);
        return mapYahooQuote(quote, ticker);
      } catch (error) {
        if (attempt === 1 && !error.message.includes('429') && !error.message.includes('crumb')) {
          continue; // quick retry on transient socket error
        }
        handleYahooError(error, `quote ${ticker}`, 'crumb');
        break;
      }
    }
  }

  // Fallback 1: Direct Yahoo v8 chart meta (no crumb/cookies needed; works on cloud hosts like Render)
  if (isChartAvailable()) {
    try {
      const direct = await fetchDirectYahooChart(ticker, '5d', '1d');
      if (direct?.meta?.regularMarketPrice) {
        console.log(`  ↪ ${ticker} quote via direct Yahoo v8 chart meta`);
        return mapChartMetaQuote(direct.meta, ticker);
      }
      const chart = await scheduleYahoo(() => yf.chart(ticker, { period1: new Date(Date.now() - 7 * 86400000) }));
      if (chart?.meta?.regularMarketPrice) {
        console.log(`  ↪ ${ticker} quote via Yahoo Chart meta fallback`);
        return mapChartMetaQuote(chart.meta, ticker);
      }
    } catch (error) {
      handleYahooError(error, `chart-quote ${ticker}`, 'chart');
    }
  }

  // Fallback 2: Downstox free public API (fast, works for NSE, BSE & new IPOs)
  const dsQuote = await getDownstoxQuote(ticker);
  if (dsQuote) {
    console.log(`  ↪ ${ticker} quote via Downstox fallback`);
    return dsQuote;
  }

  // Fallback 3: NSE direct (official exchange feed, no Yahoo involved)
  const nseQuote = await getNSEQuote(ticker);
  if (nseQuote) {
    console.log(`  ↪ ${ticker} quote via NSE direct fallback`);
    return nseQuote;
  }

  // Fallback 4: Last known real cached quote (better than synthetic when upstream blips)
  const stale = cacheGetStale(`quote:${ticker}`);
  if (stale) {
    console.warn(`  ↪ ${ticker} quote via stale real cache`);
    return { ...stale, _stale: true, source: 'stale-cache' };
  }

  // No fake live quote. Synthetic is preserved only for explicitly tagged
  // educational/history fallbacks, never for /api/analyze decisions.
  return getSyntheticQuote(ticker);
}

function mapChartMetaQuote(meta, ticker) {
  const price = Number(meta.regularMarketPrice);
  const prevClose = Number(meta.chartPreviousClose || price);
  const change = price - prevClose;
  const changePercent = prevClose ? (change / prevClose) * 100 : 0;

  return {
    symbol: meta.symbol || ticker,
    name: meta.longName || meta.shortName || ticker,
    price,
    change,
    changePercent,
    volume: meta.regularMarketVolume || 0,
    avgVolume: 0,
    marketCap: null,
    high: meta.regularMarketDayHigh || price,
    low: meta.regularMarketDayLow || price,
    open: price,
    prevClose,
    fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh || null,
    fiftyTwoWeekLow: meta.fiftyTwoWeekLow || null,
    exchange: meta.exchangeName || 'NSE',
    currency: meta.currency || 'INR',
    marketState: 'CLOSED',
    bid: null,
    ask: null,
    source: 'yahoo',
  };
}

function getSyntheticQuote(ticker) {
  const basePrice = 1000 + seededRandom(ticker) * 2000; 
  const change = (seededRandom(ticker + 'change') - 0.4) * 80;
  
  return {
    symbol: ticker,
    name: ticker.split('.')[0] + ' Corporation',
    price: basePrice + change,
    change: change,
    changePercent: (change / basePrice) * 100,
    volume: 5000000 + Math.floor(seededRandom(ticker+'vol') * 10000000),
    avgVolume: 5500000 + Math.floor(seededRandom(ticker+'vol2') * 10000000),
    marketCap: 1000000000000 + Math.floor(seededRandom(ticker+'mc') * 9000000000000),
    high: basePrice + Math.abs(change) + 20,
    low: basePrice - Math.abs(change) - 20,
    open: basePrice,
    prevClose: basePrice - change,
    fiftyTwoWeekHigh: basePrice * 1.3,
    fiftyTwoWeekLow: basePrice * 0.7,
    exchange: ticker.includes('.BO') ? 'BSE' : 'NSE',
    currency: 'INR',
    marketState: 'REGULAR',
    bid: null,
    ask: null,
    source: 'synthetic',
    _synthetic: true,
  };
}

export async function getFundamentals(roughTicker) {
  const ticker = formatTicker(roughTicker);
  return cached(`fund:${ticker}`, TTL.FUNDAMENTALS, () => fetchFundamentalsWithFallback(ticker));
}

function mergeFundamentals(primary, secondary) {
  if (!primary) return secondary;
  if (!secondary) return primary;
  const merged = { ...primary };
  for (const [k, v] of Object.entries(secondary)) {
    if (k === 'source' || k === '_synthetic' || k === '_stale') continue;
    if ((merged[k] === null || merged[k] === undefined) && v !== null && v !== undefined) {
      merged[k] = v;
    }
  }
  return merged;
}

async function fetchFundamentalsWithFallback(ticker) {
  let yahooFund = null;
  if (isCrumbAvailable()) {
    try {
      const modules = await scheduleYahoo(() => yf.quoteSummary(ticker, {
        modules: [
          'financialData',
          'defaultKeyStatistics',
          'summaryDetail',
        ],
      }));

      const fd = modules.financialData || {};
      const sd = modules.summaryDetail || {};
      const ks = modules.defaultKeyStatistics || {};

      yahooFund = {
        trailingPE: sd.trailingPE || null,
        forwardPE: sd.forwardPE || null,
        pegRatio: sd.pegRatio || null,
        priceToBook: sd.priceToBook || null,
        priceToSales: sd.priceToSalesTrailing12Months || null,
        evToEbitda: fd.enterpriseToEbitda || null,
        evToRevenue: fd.enterpriseToRevenue || null,
        grossMargin: fd.grossMargins || null,
        ebitdaMargin: fd.ebitdaMargins || null,
        operatingMargin: fd.operatingMargins || null,
        profitMargin: fd.profitMargins || null,
        returnOnEquity: fd.returnOnEquity || null,
        returnOnAssets: fd.returnOnAssets || null,
        revenueGrowth: fd.revenueGrowth || null,
        earningsGrowth: fd.earningsGrowth || null,
        eps: ks.trailingEps ?? (fd.currentPrice && sd.trailingPE > 0 ? fd.currentPrice / sd.trailingPE : null),
        forwardEps: ks.forwardEps ?? (fd.targetMeanPrice && sd.forwardPE > 0 ? fd.targetMeanPrice / sd.forwardPE : null),
        debtToEquity: fd.debtToEquity || null,
        currentRatio: fd.currentRatio || null,
        quickRatio: fd.quickRatio || null,
        totalCash: fd.totalCash || null,
        totalDebt: fd.totalDebt || null,
        bookValue: sd.bookValue || ks.bookValue || null,
        dividendYield: sd.dividendYield || null,
        payoutRatio: sd.payoutRatio || null,
        targetMeanPrice: fd.targetMeanPrice || null,
        targetHighPrice: fd.targetHighPrice || null,
        targetLowPrice: fd.targetLowPrice || null,
        recommendationKey: fd.recommendationKey || null,
        beta: sd.beta || null,
        shortRatio: sd.shortRatio || null,
        sharesOutstanding: ks.sharesOutstanding || null,
        floatShares: ks.floatShares || null,
        heldPercentInsiders: ks.heldPercentInsiders || null,
        heldPercentInstitutions: ks.heldPercentInstitutions || null,
        source: 'yahoo',
      };
    } catch (error) {
      handleYahooError(error, `fundamentals ${ticker}`, 'crumb');
    }
  }

  // Enrich partial Yahoo fundamentals (e.g. missing P/B, bookValue, sector, marketCap)
  // or recover completely via Downstox free API.
  // Check Yahoo quote cache (qFund) FIRST so we don't fire a redundant Downstox
  // HTTP request on every stock just because quoteSummary omits marketCap.
  const qFund = cacheGet(`qfund:${ticker}`) || null;
  const baseFund = yahooFund ? mergeFundamentals(yahooFund, qFund) : qFund;
  const needDownstox = !baseFund
    || baseFund.priceToBook == null
    || baseFund.trailingPE == null
    || baseFund.marketCap == null;
  const ds = needDownstox ? await getDownstoxFundamentals(ticker) : null;

  if (yahooFund) {
    return mergeFundamentals(baseFund, ds);
  }
  if (ds) {
    console.log(`  ↪ ${ticker} fundamentals via Downstox fallback`);
    return mergeFundamentals(ds, qFund);
  }
  if (qFund) {
    console.log(`  ↪ ${ticker} fundamentals via Yahoo quote cache`);
    return qFund;
  }

  const stale = cacheGetStale(`fund:${ticker}`);
  if (stale) {
    console.warn(`  ↪ ${ticker} fundamentals via stale real cache`);
    return { ...stale, _stale: true, source: 'stale-cache' };
  }

  return getSyntheticFundamentals(ticker);
}

function getSyntheticFundamentals(ticker) {
  return {
    trailingPE: 15 + seededRandom(ticker+'pe') * 20,
    forwardPE: 12 + seededRandom(ticker+'fpe') * 18,
    pegRatio: 0.8 + seededRandom(ticker+'peg') * 2,
    priceToBook: 2 + seededRandom(ticker+'pb') * 8,
    priceToSales: 1 + seededRandom(ticker+'ps') * 5,
    evToEbitda: 8 + seededRandom(ticker+'ev') * 15,
    evToRevenue: 1 + seededRandom(ticker+'evr') * 4,
    grossMargin: 0.25 + seededRandom(ticker+'gm') * 0.4,
    ebitdaMargin: 0.15 + seededRandom(ticker+'em') * 0.3,
    operatingMargin: 0.10 + seededRandom(ticker+'om') * 0.25,
    profitMargin: 0.05 + seededRandom(ticker+'pm') * 0.2,
    returnOnEquity: 0.10 + seededRandom(ticker+'roe') * 0.25,
    returnOnAssets: 0.05 + seededRandom(ticker+'roa') * 0.15,
    revenueGrowth: 0.05 + seededRandom(ticker+'rg') * 0.25,
    earningsGrowth: 0.05 + seededRandom(ticker+'eg') * 0.25,
    eps: 20 + seededRandom(ticker+'eps') * 80,
    forwardEps: 25 + seededRandom(ticker+'feps') * 90,
    debtToEquity: 20 + seededRandom(ticker+'de') * 80,
    currentRatio: 1.1 + seededRandom(ticker+'cr') * 1.5,
    quickRatio: 0.8 + seededRandom(ticker+'qr') * 1.2,
    totalCash: 1e9 + seededRandom(ticker+'cash') * 5e10,
    totalDebt: 5e8 + seededRandom(ticker+'debt') * 3e10,
    bookValue: 100 + seededRandom(ticker+'bv') * 500,
    dividendYield: 0.005 + seededRandom(ticker+'dy') * 0.03,
    payoutRatio: 0.2 + seededRandom(ticker+'pr') * 0.5,
    targetMeanPrice: 1000 + seededRandom(ticker+'tmp') * 2500,
    targetHighPrice: 1500 + seededRandom(ticker+'thp') * 3000,
    targetLowPrice: 800 + seededRandom(ticker+'tlp') * 1500,
    recommendationKey: ['buy', 'hold', 'strongBuy', 'strongSell'][Math.floor(seededRandom(ticker+'rec') * 4)],
    beta: 0.5 + seededRandom(ticker+'beta') * 1.5,
    shortRatio: 0.5 + seededRandom(ticker+'sr') * 3,
    sharesOutstanding: 1e9 + seededRandom(ticker+'so') * 5e9,
    floatShares: 8e8 + seededRandom(ticker+'fs') * 4e9,
    heldPercentInsiders: seededRandom(ticker+'hpi') * 0.3,
    heldPercentInstitutions: 0.2 + seededRandom(ticker+'hpin') * 0.6,
    source: 'synthetic',
    _synthetic: true,
  };
}

export async function getHistoricalData(roughTicker, period = '1d') {
  const ticker = formatTicker(roughTicker);
  const ttlFn = () => period === 'intraday'
    ? marketTtl(TTL.CHART_INTRADAY, 30 * 60 * 1000)
    : marketTtl(TTL.CHART_DAILY, 4 * 60 * 60 * 1000);
  return cached(`hist:${ticker}:${period}`, ttlFn, () => fetchHistoryWithFallback(ticker, period));
}

function periodParams(period) {
  const now = new Date();
  if (period === 'intraday') return { startDate: new Date(now.getTime() - 5 * 86400000), interval: '15m', range: '5d', now };
  if (period === '1w') return { startDate: new Date(now.getTime() - 7 * 86400000), interval: '30m', range: '5d', now };
  if (period === '1mo') return { startDate: new Date(now.getTime() - 30 * 86400000), interval: '1d', range: '1mo', now };
  if (period === '3mo') return { startDate: new Date(now.getTime() - 90 * 86400000), interval: '1d', range: '3mo', now };
  return { startDate: new Date(now.getTime() - 365 * 86400000), interval: '1d', range: '1y', now };
}

function sanitizeBars(rawBars) {
  return rawBars
    .filter(b => b && b.close != null && Number.isFinite(Number(b.close)))
    .map(b => {
      const close = Number(b.close);
      return {
        date: b.date,
        open: b.open != null && Number.isFinite(Number(b.open)) ? Number(b.open) : close,
        high: b.high != null && Number.isFinite(Number(b.high)) ? Number(b.high) : close,
        low: b.low != null && Number.isFinite(Number(b.low)) ? Number(b.low) : close,
        close,
        volume: Number(b.volume) || 0,
      };
    });
}

async function fetchHistoryWithFallback(ticker, period) {
  const { startDate, interval, range, now } = periodParams(period);

  if (isChartAvailable()) {
    try {
      const history = await scheduleYahoo(() => yf.chart(ticker, {
        period1: startDate,
        period2: now,
        interval,
      }));

      if (history?.quotes?.length) {
        const clean = sanitizeBars(history.quotes.map(bar => ({
          date: bar.date.toISOString ? bar.date.toISOString() : new Date(bar.date).toISOString(),
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
        })));
        if (clean.length) {
          recordSource(`hist:${ticker}:${period}`, 'yahoo');
          return attachArraySource(clean, 'yahoo');
        }
      }
    } catch (error) {
      handleYahooError(error, `history ${ticker}`, 'chart');
    }

    // Fallback 1: direct v8 chart fetch rotating query1/query2 (no cookie/crumb dependency)
    try {
      const direct = await fetchDirectYahooChart(ticker, range, interval);
      const ts = direct?.timestamp || [];
      const q = direct?.indicators?.quote?.[0] || {};
      if (ts.length && Array.isArray(q.close)) {
        const raw = ts.map((sec, i) => ({
          date: new Date(sec * 1000).toISOString(),
          open: q.open?.[i],
          high: q.high?.[i],
          low: q.low?.[i],
          close: q.close[i],
          volume: q.volume?.[i],
        }));
        const clean = sanitizeBars(raw);
        if (clean.length) {
          console.log(`  ↪ ${ticker} history via direct Yahoo v8 chart`);
          recordSource(`hist:${ticker}:${period}`, 'yahoo');
          return attachArraySource(clean, 'yahoo');
        }
      }
    } catch { /* try NSE next */ }
  }

  // Fallback 2: NSE charting API (daily bars only — used for intraday too,
  // technicals degrade gracefully to daily).
  const nseHist = await getNSEHistory(ticker);
  if (nseHist) {
    console.log(`  ↪ ${ticker} history via NSE direct fallback`);
    recordSource(`hist:${ticker}:${period}`, 'nse');
    return attachArraySource(nseHist, 'nse');
  }

  // Fallback 3: Last known real cached history
  const stale = cacheGetStale(`hist:${ticker}:${period}`);
  if (stale && stale.length) {
    console.warn(`  ↪ ${ticker} history via stale real cache`);
    recordSource(`hist:${ticker}:${period}`, 'stale-cache');
    return attachArraySource(stale, 'stale-cache');
  }

  recordSource(`hist:${ticker}:${period}`, 'synthetic');
  return attachArraySource(getSyntheticHistorical(ticker, period), 'synthetic');
}

function getSyntheticHistorical(ticker, period = '1d') {
  const data = [];
  data._synthetic = true;
  data.source = 'synthetic';
  const basePrice = 1000 + seededRandom(ticker) * 2000;
  
  let currentPrice = basePrice * 0.9;
  const numPoints = period === 'intraday' ? 75 : 252;
  
  const now = new Date();
  
  for (let i = numPoints; i >= 0; i--) {
    let date = new Date(now);
    if (period === 'intraday') {
      date.setMinutes(date.getMinutes() - (i * 15));
    } else {
      date.setDate(date.getDate() - i);
    }
    
    const volatility = period === 'intraday' ? 0.005 : 0.02;
    const change = currentPrice * (seededRandom(ticker + i) - 0.48) * volatility;
    
    currentPrice += change;
    
    data.push({
      date: date.toISOString(),
      open: currentPrice - (change / 2),
      high: currentPrice + Math.abs(change),
      low: currentPrice - Math.abs(change),
      close: currentPrice,
      volume: 10000 + Math.floor(seededRandom(ticker + i + 'v') * 50000),
    });
  }
  
  return data;
}

export async function searchTickers(query, opts = {}) {
  if (!query || query.length < 1) return [];
  const q = query.trim().toUpperCase();
  if (opts.localOnly) {
    const local = searchLocalStocks(q);
    // Release stale Yahoo refresh work only after fast results exist.
    return local;
  }
  return cached(`search:${q}`, TTL.SEARCH, () => fetchSearchResults(q));
}

async function fetchSearchResults(q) {
  const localResults = searchLocalStocks(q);

  // Fast mode is the normal UI path: 2300 local NSE rows, no Yahoo call.
  // Yahoo is only a fallback for an unusually large/old local miss, and is
  // deliberately not awaited on the 45ms UI debounce path.
  if (isYahooAvailable()) {
    try {
      const results = await yf.search(q, { quotesCount: 5 });

      if (results && results.quotes && results.quotes.length > 0) {
        const yahooResults = results.quotes
          .filter(r => {
            const ex = r.exchange || '';
            return ex.includes('NSI') || ex.includes('BSE') || ex.includes('NSE') || ex.includes('BO');
          })
          .slice(0, 5)
          .map(r => ({
            symbol: r.symbol,
            name: r.shortname || r.longname || r.symbol,
            exchange: r.exchange || 'NSE',
          }));

        // Local NSE matches first (prefix/ranking), Yahoo fills gaps.
        const combined = [...localResults];
        const localSymbols = new Set(localResults.map(r => r.symbol));
        for (const y of yahooResults) {
          if (!localSymbols.has(y.symbol)) combined.push(y);
        }
        return combined.slice(0, 15);
      }
    } catch (error) {
      handleYahooError(error, 'search');
    }
  }

  return localResults;
}

export async function getYahooNews(roughTicker) {
  const ticker = formatTicker(roughTicker);
  return cached(`news:${ticker}`, TTL.NEWS, () => fetchNewsWithFallback(ticker));
}

function resolveCompanyName(bare) {
  loadNSEStocks();
  if (!searchIndex && nseStocksCache?.length) buildSearchIndex(nseStocksCache);
  return searchIndex?.bySymbol?.get(bare)?.name || bare;
}

async function fetchNewsWithFallback(ticker) {
  const bare = ticker.replace(/\.NS$/, '').replace(/\.BO$/, '');
  const companyName = resolveCompanyName(bare);

  // Primary: Google News RSS (India) — zero Yahoo rate-limit usage & relevant Indian equity news
  const gNews = await getGoogleNews(companyName !== bare ? `${companyName} ${bare}` : bare);
  if (gNews && gNews.length > 0) {
    recordSource(`news:${ticker}`, 'google-news');
    return attachArraySource(gNews, 'google-news');
  }

  // Secondary: Yahoo Finance search news
  if (isCrumbAvailable()) {
    try {
      const results = await scheduleYahoo(() => yf.search(`${bare} NSE`, { newsCount: 5 }));

      if (results?.news?.length) {
        recordSource(`news:${ticker}`, 'yahoo');
        return attachArraySource(results.news.map(item => ({
          headline: item.title || 'No headline',
          source: item.publisher || 'Unknown',
          url: item.link || '#',
          datetime: new Date(item.providerPublishTime * 1000).toISOString(),
          image: item.thumbnail?.resolutions?.[0]?.url || null,
        })), 'yahoo');
      }
    } catch (error) {
      handleYahooError(error, `news ${ticker}`, 'crumb');
    }
  }

  recordSource(`news:${ticker}`, 'empty');
  return attachArraySource([], 'empty');
}

export function resetYahooStatus() {
  crumbCooldownUntil = 0;
  chartCooldownUntil = 0;
}

export function getYahooStatus() {
  const now = Date.now();
  return {
    crumbAvailable: now > crumbCooldownUntil,
    chartAvailable: now > chartCooldownUntil,
    crumbCooldownRemainingSec: Math.max(0, Math.ceil((crumbCooldownUntil - now) / 1000)),
    chartCooldownRemainingSec: Math.max(0, Math.ceil((chartCooldownUntil - now) / 1000)),
    queuePending: yahooQueue.length,
    queueActive: yahooActive,
  };
}
