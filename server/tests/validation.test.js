import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  isValidTicker,
  sanitizeTicker,
  createRateLimiter,
  computeRiskReward,
  validateAndEnrichAiPlan,
  formatInrCrores,
} from '../services/validation.js';
import { computeIndicators, computeVwapSeries } from '../services/technicalAnalysis.js';
import { countTradingDays } from '../services/optionChain.js';
import { computeStraddleEdge } from '../services/straddle.js';
import { shouldSettleIntrinsic, computePaperStats } from '../../papertrade/track.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

test('isValidTicker and sanitizeTicker accept NSE/BSE/index symbols and reject garbage', () => {
  assert.equal(sanitizeTicker('reliance.ns'), 'RELIANCE.NS');
  assert.equal(sanitizeTicker('m&m.ns'), 'M&M.NS');
  assert.equal(sanitizeTicker('^nsei'), '^NSEI');
  assert.equal(isValidTicker('bad$ticker'), false);
  assert.equal(isValidTicker('../etc/passwd'), false);
  assert.equal(isValidTicker(''), false);
  assert.equal(isValidTicker('A'.repeat(25)), false);
});

test('createRateLimiter allows up to max and blocks overflow with 429', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2, name: 'test' });
  const makeRes = () => ({
    statusCode: 200,
    headers: {},
    body: null,
    set(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  });
  const req = { ip: '127.0.0.99', headers: {} };
  let nextCount = 0;

  limiter(req, makeRes(), () => { nextCount++; });
  limiter(req, makeRes(), () => { nextCount++; });
  const res3 = makeRes();
  limiter(req, res3, () => { nextCount++; });

  assert.equal(nextCount, 2);
  assert.equal(res3.statusCode, 429);
  assert.ok(res3.headers['Retry-After']);
});

test('validateAndEnrichAiPlan rejects hallucinated BPCL/MARUTI prices and computes R:R server-side', () => {
  const bpcl = validateAndEnrichAiPlan(
    { best_ticker: 'BPCL.NS', investment_type: 'SWING', entry_price: 2477.48, target_price: 3263.47, stop_loss: 2400, confidence: 120 },
    { livePrice: 305, atr: 8, actionField: 'investment_type', isDailyPick: true }
  );
  assert.equal(bpcl.entry_price, 305);
  assert.ok(bpcl.target_price > 305 && bpcl.target_price < 380);
  assert.ok(bpcl.stop_loss < 305 && bpcl.stop_loss > 260);
  assert.equal(bpcl.confidence, 100);
  assert.ok(bpcl.risk_reward_ratio > 0);
  assert.equal(bpcl._meta.corrections.length, 3);

  const maruti = validateAndEnrichAiPlan(
    { action: 'BUY', entry_price: 2530, target_price: 3226, stop_loss: 2450 },
    { livePrice: 13750, atr: 280, actionField: 'action' }
  );
  assert.equal(maruti.entry_price, 13750);
  assert.equal(computeRiskReward({ entry: 100, target: 120, stop: 90, action: 'BUY' }), 2);
  assert.equal(computeRiskReward({ entry: 100, target: 80, stop: 110, action: 'SELL' }), 2);
  assert.equal(computeRiskReward({ entry: 100, target: 90, stop: 95, action: 'BUY' }), null);
});

test('formatInrCrores renders Indian Crore and Lakh Crore units', () => {
  assert.equal(formatInrCrores(1.8e13), '₹18.00 L Cr');
  assert.equal(formatInrCrores(5e9), '₹500 Cr');
  assert.equal(formatInrCrores(0), 'N/A');
});

test('computeVwapSeries resets daily on intraday bars and uses rolling 20-bar window on daily bars', () => {
  const intraday = [
    { date: '2026-12-10T04:00:00Z', high: 102, low: 98, close: 100, volume: 1000 },
    { date: '2026-12-10T04:15:00Z', high: 104, low: 100, close: 102, volume: 1000 },
    // Next IST trading day: resets cleanly to bar 2 typical price = 200
    { date: '2026-12-11T04:00:00Z', high: 202, low: 198, close: 200, volume: 500 },
  ];
  const resIntra = computeVwapSeries(intraday);
  assert.equal(resIntra.mode, 'session');
  assert.equal(resIntra.values[2], 200);

  const daily = Array.from({ length: 30 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 9, 1 + i)).toISOString(),
    high: (i < 10 ? 10 : 100) + 1,
    low: (i < 10 ? 10 : 100) - 1,
    close: i < 10 ? 10 : 100,
    volume: 1000,
  }));
  const resDaily = computeVwapSeries(daily);
  assert.equal(resDaily.mode, 'rolling20');
  // Last bar sees only the last 20 bars (all close=100), not the first 10 bars (close=10).
  assert.equal(resDaily.values[29], 100);
});

test('computeIndicators exposes grouped familyBreakdown and composite score', () => {
  const bars = Array.from({ length: 45 }, (_, i) => {
    const close = 100 + i * 2;
    return {
      date: new Date(Date.UTC(2026, 9, 1 + i)).toISOString(),
      open: close - 0.5,
      high: close + 2,
      low: close - 2,
      close,
      volume: 100000 + i * 1000,
    };
  });
  const res = computeIndicators(bars);
  assert.ok(Number.isFinite(res.signals.summary.score));
  assert.equal(res.signals.summary.familyBreakdown.trend.signal, 'BUY');
  assert.equal(res.current.vwapMode, 'rolling20');
});

test('countTradingDays skips weekends and fixed NSE holidays', () => {
  // Thu 2026-12-24 -> Mon 2026-12-28 skips Fri Dec 25 (Christmas) + Sat/Sun
  const from = new Date('2026-12-24T00:00:00Z');
  const to = new Date('2026-12-28T00:00:00Z');
  assert.equal(countTradingDays(from, to), 1);
});

test('computeStraddleEdge averages estimators conservatively instead of picking max', () => {
  const { edge, edgeMax } = computeStraddleEdge({ tfmMove: 10, rvMove: 6, impliedSigma: 5 });
  assert.equal(edge, 1.6); // (2.0 + 1.2) / 2
  assert.equal(edgeMax, 2.0);
});

test('papertrade prevents pre-expiry intrinsic settlement and detects legacy premature exits', () => {
  assert.equal(shouldSettleIntrinsic({ expiry: '2026-12-29' }, '2026-12-11'), false);
  assert.equal(shouldSettleIntrinsic({ expiry: '2026-12-29' }, '2026-12-29'), true);
  assert.equal(shouldSettleIntrinsic({ expiry: '2026-12-29' }, '2026-12-30'), true);

  // Fixture test (independent of live bot commits).
  const fixtureClosed = [
    { underlying: 'TCS', expiry: '2026-12-29', exitDate: '2026-12-10', exitReason: 'expired — settled at intrinsic value', pnlPct: -80 },
    { underlying: 'INFY', expiry: '2026-12-29', exitDate: '2026-12-26', exitReason: 'take-profit +50%', pnlPct: 52 },
  ];
  const fxStats = computePaperStats([], fixtureClosed, '2026-12-19');
  assert.equal(fxStats.legacyPrematureExits, 1);
  assert.equal(fxStats.cleanStats.closedCount, 1);
  assert.equal(fxStats.cleanStats.winRate, 100);
  assert.equal(fxStats.cleanStats.avgNetPnlPct, 50.5);

  // Active ledger should now contain zero premature exits after archiving legacy rows.
  const pt = JSON.parse(readFileSync(join(ROOT, 'papertrade/paper-trades.json'), 'utf-8'));
  const stats = computePaperStats(pt.open || [], pt.closed || [], '2026-12-19');
  assert.equal(stats.legacyPrematureExits, 0);
});

test('shared/nifty50.json has 50 unique entries with TMPV.NS and no dead TATAMOTORS.NS', () => {
  const list = JSON.parse(readFileSync(join(ROOT, 'shared/nifty50.json'), 'utf-8'));
  assert.equal(list.length, 50);
  assert.equal(new Set(list).size, 50);
  assert.ok(list.includes('TMPV.NS'));
  assert.ok(!list.includes('TATAMOTORS.NS'));
});
