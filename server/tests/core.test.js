import test from 'node:test';
import assert from 'node:assert/strict';
import { computeIndicators } from '../services/technicalAnalysis.js';
import { cached, cacheGet, cacheGetStale, cacheSet, getCacheStats } from '../services/cache.js';
import { formatTicker } from '../services/yahooFinance.js';
import { getForecast } from '../services/timesfmForecast.js';

function makeBars(count, start = 100, step = 1.5) {
  const bars = [];
  const base = Date.now() - count * 86400000;
  for (let i = 0; i < count; i++) {
    const close = start + i * step;
    bars.push({
      date: new Date(base + i * 86400000).toISOString(),
      open: close - 0.5,
      high: close + 2,
      low: close - 2,
      close,
      volume: 100000 + i * 1000,
    });
  }
  return bars;
}

test('computeIndicators computes EMA 5, 13, 26, levels, and VWAP on 40 bars', () => {
  const bars = makeBars(40, 200, 2);
  const res = computeIndicators(bars);

  assert.ok(res.current.ema5 > res.current.ema13);
  assert.ok(res.current.ema13 > res.current.ema26);
  assert.equal(res.series.ema5.length, 40);
  assert.equal(res.series.ema13.length, 40);
  assert.equal(res.series.ema26.length, 40);
  assert.ok(res.current.vwap > 0);
  assert.ok(res.current.levels.support20 < res.current.levels.resistance20);

  const emaSig = res.signals.individual.find(s => s.indicator === 'EMA 5/13/26');
  assert.equal(emaSig?.signal, 'BUY');
});

test('computeIndicators handles short IPO histories (10 bars) and null closes safely', () => {
  const bars = makeBars(10, 350, -2);
  bars.splice(3, 0, { date: new Date().toISOString(), open: null, high: null, low: null, close: null, volume: 0 });
  const res = computeIndicators(bars);

  assert.equal(res.series.ema5.length, 10);
  assert.ok(Number.isFinite(res.current.ema5));
  assert.equal(res.current.ema13, null);
  assert.equal(res.current.ema26, null);
});

test('formatTicker applies .NS default, preserves .BO, and maps renamed aliases', () => {
  assert.equal(formatTicker('reliance'), 'RELIANCE.NS');
  assert.equal(formatTicker('nykaa.bo'), 'NYKAA.BO');
  assert.equal(formatTicker('^nsei'), '^NSEI');
  assert.equal(formatTicker('zomato'), 'ETERNAL.NS');
  assert.equal(formatTicker('tatamotors.ns'), 'TMPV.NS');
});

test('cache prevents synthetic poisoning and preserves stale real entries', async () => {
  const synKey = 'test:syn:' + Date.now();
  await cached(synKey, 60_000, async () => ({ price: 100, source: 'synthetic', _synthetic: true }));
  assert.equal(cacheGet(synKey), undefined);

  const realKey = 'test:real:' + Date.now();
  cacheSet(realKey, { price: 364, source: 'yahoo' }, 1);
  await new Promise(r => setTimeout(r, 15));
  assert.equal(cacheGet(realKey), undefined);
  assert.deepEqual(cacheGetStale(realKey), { price: 364, source: 'yahoo' });
  assert.ok(getCacheStats().staleEntries >= 1);
});

test('getForecast searches across all universes when universe is omitted', async () => {
  const niftyFc = await getForecast('RELIANCE.NS');
  assert.equal(niftyFc?.universe, 'nifty50');

  const nextFc = await getForecast('ABB.NS');
  assert.equal(nextFc?.universe, 'next50');

  const smallFc = await getForecast('AEGISLOG.NS');
  assert.equal(smallFc?.universe, 'smallcap50');
});

test('computeIndicators emits Volume spike confirmation signal on 2x volume', () => {
  const bars = makeBars(30, 100, 1);
  bars[bars.length - 1].volume = bars[bars.length - 2].volume * 3;
  const res = computeIndicators(bars);
  const volSig = res.signals.individual.find(s => s.indicator === 'Volume');
  assert.ok(volSig, 'expected Volume spike signal');
  assert.equal(volSig.signal, 'BUY');
  assert.ok(res.current.volumeRatio >= 2);
});
