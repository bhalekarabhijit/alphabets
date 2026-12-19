// Portfolio brief: holdings in, morning brief out.
// One LLM call over compact precomputed bullets (no per-ticker analysis calls).

import { getScreeningBundle } from './marketData.js';
import { getQuotesBatch } from './yahooFinance.js';
import { buildQuantView } from './quantView.js';
import { portfolioBrief } from './geminiAnalyzer.js';

const MAX_HOLDINGS = 12;

export async function buildBrief(rawTickers) {
  const tickers = [...new Set(rawTickers.map(t => String(t).toUpperCase().trim()))].slice(0, MAX_HOLDINGS);
  if (!tickers.length) throw new Error('Provide 1-12 tickers');

  // Batch warm all quotes in a single Yahoo request first
  await getQuotesBatch(tickers).catch(() => {});

  const items = [];
  for (let i = 0; i < tickers.length; i += 4) {
    const batch = tickers.slice(i, i + 4);
    const batchItems = await Promise.all(batch.map(async (t) => {
      try {
        const b = await getScreeningBundle(t, { period: '1d', news: false, timesfm: true });
        const qv = buildQuantView({
          quote: b.quote, history: b.history, timesfm: b.timesfm, technicals: b.technicals,
        });
        const range = (b.quote.fiftyTwoWeekHigh || 0) - (b.quote.fiftyTwoWeekLow || 0);
        return {
          ticker: b.ticker,
          name: b.quote.name,
          price: b.quote.price,
          changePct: b.quote.changePercent,
          rsi: b.technicals?.current?.rsi ?? null,
          signal: b.technicals?.signals?.summary?.overall || 'UNKNOWN',
          quantDirection: qv.direction,
          quantMagnitude: qv.magnitudePct,
          pe: b.fundamentals?.trailingPE ?? null,
          fScore: b.fundamentals?.fScore ?? null,
          sector: b.fundamentals?.sector || b.quote?.sector || null,
          offLowPct: range > 0 ? ((b.quote.price - b.quote.fiftyTwoWeekLow) / range) * 100 : null,
          source: b.quote.source || 'unknown',
          synthetic: b.quote?._synthetic === true || b.quote?.source === 'synthetic',
        };
      } catch (e) {
        return { ticker: t, error: e.message };
      }
    }));
    items.push(...batchItems);
  }

  const analyzable = items.filter(i => !i.error && !i.synthetic);
  if (!analyzable.length) throw new Error('No usable live holdings data');
  const brief = await portfolioBrief(analyzable);

  return {
    asOf: new Date().toISOString(),
    items,
    brief,
  };
}
