// Fallback data providers, used only when Yahoo Finance fails.
// Chain: Yahoo (primary) -> NSE direct / Downstox (fallback) -> synthetic.
// Every function returns null on failure — never throws.

import { NseIndia } from 'stock-nse-india';
import { cached } from './cache.js';

let nse = null;
function getNse() {
  if (!nse) nse = new NseIndia();
  return nse;
}

async function withTimeout(promise, ms, label) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms (${label})`)), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

function num(...candidates) {
  for (const c of candidates) {
    const n = Number(c);
    if (c !== null && c !== undefined && c !== '' && Number.isFinite(n)) return n;
  }
  return null;
}

function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function stripSuffix(ticker) {
  return ticker.toUpperCase().replace(/\.NS$/, '').replace(/\.BO$/, '').replace(/-EQ$/, '');
}

// ---------- NSE direct: quote ----------
export async function getNSEQuote(roughTicker) {
  try {
    const symbol = stripSuffix(roughTicker);
    const details = await withTimeout(getNse().getEquityDetails(symbol), 9000, 'nse-quote');
    if (!details) return null;

    // Shape varies by lib version; probe defensively.
    const info = details.info || {};
    const price = details.priceInfo || details.priceinfo || details.lastPrice || {};
    const meta = details.metadata || details.meta || {};

    const lastPrice = num(
      pick(price, ['lastPrice', 'lastTradedPrice', 'ltp', 'close']),
      pick(details, ['lastPrice', 'ltp'])
    );
    if (!lastPrice) return null;

    const prevClose = num(pick(price, ['previousClose', 'prevClose', 'basePrice']), lastPrice);
    const change = lastPrice - prevClose;

    // NSE nests ranges: intraDayHighLow {min,max}, weekHighLow {min,max}
    const dayHL = pick(price, ['intraDayHighLow']) || {};
    const wkHL = pick(price, ['weekHighLow']) || {};
    // When the market is closed NSE echoes 52w extremes in the intraday
    // fields — detect that and fall back to lastPrice instead.
    let dayHigh = num(pick(dayHL, ['max', 'high']), pick(price, ['dayHigh', 'high']));
    let dayLow = num(pick(dayHL, ['min', 'low']), pick(price, ['dayLow', 'low']));
    const wkHigh = num(pick(wkHL, ['max']), pick(price, ['high52', '52WeekHigh']));
    const wkLow = num(pick(wkHL, ['min']), pick(price, ['low52', '52WeekLow']));
    if (dayHigh === wkHigh && dayLow === wkLow) {
      dayHigh = null;
      dayLow = null;
    }
    const sector =
      pick(details.industryInfo || {}, ['sector', 'industry']) ||
      info.industry || null;

    return {
      symbol: roughTicker.toUpperCase(),
      name: info.companyName || info.symbol || symbol,
      price: lastPrice,
      change,
      changePercent: prevClose ? (change / prevClose) * 100 : 0,
      volume: num(pick(price, ['totalTradedVolume', 'volume', 'qty']), 0) || 0,
      avgVolume: num(pick(price, ['averageVolume', 'avgVolume']), 0) || 0,
      marketCap: null, // NSE quote endpoint doesn't reliably provide it
      high: dayHigh ?? lastPrice,
      low: dayLow ?? lastPrice,
      open: num(pick(price, ['open'])) ?? prevClose,
      prevClose,
      fiftyTwoWeekHigh: wkHigh ?? null,
      fiftyTwoWeekLow: wkLow ?? null,
      exchange: 'NSE',
      currency: 'INR',
      marketState: 'UNKNOWN',
      bid: null,
      ask: null,
      source: 'nse',
      sector,
    };
  } catch (e) {
    console.warn(`NSE quote fallback failed for ${roughTicker}: ${e.message}`);
    return null;
  }
}

// ---------- NSE direct: history (charting API) ----------
export async function getNSEHistory(roughTicker) {
  try {
    const symbol = stripSuffix(roughTicker);
    const end = new Date();
    const start = new Date(end.getTime() - 365 * 24 * 60 * 60 * 1000);
    const rows = await withTimeout(
      getNse().getEquityHistoricalData(symbol, { start, end }),
      12000,
      'nse-history'
    );
    if (!rows) return null;

    // Shape: [{ data: [{ chOpeningPrice, chTradeHighPrice, ... }] }]
    const list = Array.isArray(rows)
      ? rows.flatMap((r) => (r && r.data ? r.data : [r]))
      : rows.data || rows.records || [];
    if (!list.length) return null;

    const mapped = list.map((r) => {
      const date = pick(r, ['date', 'mtimestamp', 'CH_TIMESTAMP', 'timestamp', 'mdate']);
      const open = num(pick(r, ['open', 'chOpeningPrice', 'CH_OPENING_PRICE', 'OPEN']));
      const close = num(pick(r, ['close', 'chClosingPrice', 'chLastTradedPrice', 'CH_CLOSING_PRICE', 'CLOSE', 'ltp']));
      if (open === null || close === null) return null;
      return {
        date: date ? new Date(date).toISOString() : new Date().toISOString(),
        open,
        high: num(pick(r, ['high', 'chTradeHighPrice', 'CH_TRADE_HIGH_PRICE', 'HIGH'])) ?? Math.max(open, close),
        low: num(pick(r, ['low', 'chTradeLowPrice', 'CH_TRADE_LOW_PRICE', 'LOW'])) ?? Math.min(open, close),
        close,
        volume: num(pick(r, ['volume', 'chTotTradedQty', 'CH_TOT_TRADED_QTY', 'TOT_TRADED_QTY', 'VOLUME'])) ?? 0,
      };
    }).filter(Boolean);

    if (mapped.length < 10) return null;
    mapped.sort((a, b) => new Date(a.date) - new Date(b.date));
    return mapped.map((m) => ({ ...m, source: undefined }));
  } catch (e) {
    console.warn(`NSE history fallback failed for ${roughTicker}: ${e.message}`);
    return null;
  }
}

// ---------- Downstox (free, no key): quote + fundamentals + sector ----------
async function fetchDownstoxRaw(roughTicker) {
  const symbol = stripSuffix(roughTicker);
  return cached(`downstox:raw:${symbol}`, 5 * 60 * 1000, async () => {
    try {
      const res = await fetch(`https://downstox.com/api/stocks/${encodeURIComponent(symbol)}`, {
        signal: AbortSignal.timeout(8000),
        headers: { 'User-Agent': 'Alphabets/1.0' },
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (!json?.stock || !json?.fundamentals) return null;
      return json;
    } catch (e) {
      console.warn(`Downstox fetch failed for ${roughTicker}: ${e.message}`);
      return null;
    }
  });
}

export async function getDownstoxQuote(roughTicker) {
  const json = await fetchDownstoxRaw(roughTicker);
  if (!json) return null;
  const stock = json.stock;
  const f = json.fundamentals;
  const price = num(f.cmp);
  if (!price) return null;

  const mcapCr = num(f.mcap);
  const prevClose = num(f.prevClose, price);
  const change = price - prevClose;
  return {
    symbol: roughTicker.toUpperCase(),
    name: stock.name || stock.symbol || stripSuffix(roughTicker),
    price,
    change,
    changePercent: prevClose ? (change / prevClose) * 100 : 0,
    volume: num(f.volume, 0) || 0,
    avgVolume: 0,
    marketCap: mcapCr != null ? mcapCr * 1e7 : null,
    high: price,
    low: price,
    open: price,
    prevClose,
    fiftyTwoWeekHigh: num(f.high52, f.week52High),
    fiftyTwoWeekLow: num(f.low52, f.week52Low),
    exchange: roughTicker.toUpperCase().endsWith('.BO') ? 'BSE' : 'NSE',
    currency: 'INR',
    marketState: 'CLOSED',
    bid: null,
    ask: null,
    sector: json.sector || stock.sector || null,
    source: 'downstox',
  };
}

export async function getDownstoxFundamentals(roughTicker) {
  const json = await fetchDownstoxRaw(roughTicker);
  if (!json) return null;
  const stock = json.stock;
  const f = json.fundamentals;

  // mcap is in ₹ crore -> convert to ₹
  const mcapCr = num(f.mcap);
  return {
    trailingPE: num(f.pe),
    forwardPE: null,
    pegRatio: null,
    priceToBook: num(f.priceToBook),
    priceToSales: null,
    evToEbitda: null,
    evToRevenue: null,
    grossMargin: null,
    ebitdaMargin: null,
    operatingMargin: null,
    profitMargin: null,
    returnOnEquity: f.roe != null ? num(f.roe) / 100 : null,
    returnOnAssets: null,
    revenueGrowth: null,
    earningsGrowth: null,
    eps: null,
    forwardEps: null,
    debtToEquity: null,
    currentRatio: null,
    quickRatio: null,
    totalCash: null,
    totalDebt: null,
    bookValue: num(f.bookValue),
    dividendYield: f.divYield != null ? num(f.divYield) / 100 : null,
    payoutRatio: null,
    targetMeanPrice: null,
    targetHighPrice: null,
    targetLowPrice: null,
    recommendationKey: null,
    beta: null,
    shortRatio: null,
    sharesOutstanding: null,
    floatShares: null,
    heldPercentInsiders: null,
    heldPercentInstitutions: null,
    // Extras Downstox gives us that Yahoo doesn't reliably:
    sector: json?.sector || stock.sector || null,
    lastPrice: num(f.cmp),
    marketCap: mcapCr != null ? mcapCr * 1e7 : null,
    fScore: num(f.fScore),
    fundamentalsUpdatedAt: f.updatedAt || null,
    source: 'downstox',
  };
}

// ---------- Google News India RSS (zero Yahoo traffic, relevant Indian stock news) ----------
function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export async function getGoogleNews(query, limit = 6) {
  try {
    const q = `${query} stock OR share NSE`;
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(7000),
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Alphabets/1.0)' },
    });
    if (!res.ok) return null;
    const xml = await res.text();
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/g;
    let m;
    while ((m = itemRegex.exec(xml)) !== null && items.length < limit) {
      const block = m[1];
      const rawTitle = (block.match(/<title>([\s\S]*?)<\/title>/) || [])[1];
      const link = (block.match(/<link>([\s\S]*?)<\/link>/) || [])[1];
      const pubDate = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1];
      const sourceMatch = (block.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1];
      if (!rawTitle) continue;
      let headline = decodeXmlEntities(rawTitle);
      let source = decodeXmlEntities(sourceMatch) || 'Google News';
      // Google News titles often end with " - Publisher"
      const dashIdx = headline.lastIndexOf(' - ');
      if (dashIdx > 15 && !sourceMatch) {
        source = headline.slice(dashIdx + 3).trim();
        headline = headline.slice(0, dashIdx).trim();
      } else if (dashIdx > 15 && sourceMatch && headline.endsWith(` - ${source}`)) {
        headline = headline.slice(0, dashIdx).trim();
      }
      items.push({
        headline,
        source,
        url: decodeXmlEntities(link) || '#',
        datetime: pubDate ? new Date(pubDate).toISOString() : new Date().toISOString(),
        image: null,
      });
    }
    return items.length ? items : null;
  } catch (e) {
    console.warn(`Google News RSS failed for ${query}: ${e.message}`);
    return null;
  }
}
