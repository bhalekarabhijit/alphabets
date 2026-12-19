import {
  SMA, EMA, RSI, MACD, BollingerBands,
  Stochastic, ATR, OBV, ADX, WilliamsR,
  CCI
} from 'technicalindicators';

/**
 * Technical Analysis Engine
 * Computes all major technical indicators and generates trading signals
 */

function istDayKey(dateVal) {
  if (!dateVal) return null;
  const d = new Date(dateVal);
  if (isNaN(d)) return null;
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/**
 * Session-anchored VWAP for intraday bars (resets every IST trading session)
 * and rolling 20-bar VWAP for daily bars (avoids meaningless 1-year cumulative VWAP).
 */
export function computeVwapSeries(valid) {
  if (!valid.length || !valid.some(b => b.volume > 0)) {
    return { values: valid.map(() => null), mode: null };
  }
  const dayCounts = new Map();
  for (const b of valid) {
    const dk = istDayKey(b.date);
    if (dk) dayCounts.set(dk, (dayCounts.get(dk) || 0) + 1);
  }
  const isIntraday = [...dayCounts.values()].some(c => c > 1);

  if (isIntraday) {
    let curDay = null;
    let cumPV = 0;
    let cumV = 0;
    const values = valid.map(b => {
      const dk = istDayKey(b.date);
      if (dk !== curDay) {
        curDay = dk;
        cumPV = 0;
        cumV = 0;
      }
      const tp = (b.high + b.low + b.close) / 3;
      const v = b.volume > 0 ? b.volume : 0;
      cumPV += tp * v;
      cumV += v;
      return cumV > 0 ? cumPV / cumV : null;
    });
    return { values, mode: 'session' };
  }

  // Daily chart: rolling 20-bar VWAP.
  const win = 20;
  const values = valid.map((_, i) => {
    const start = Math.max(0, i - win + 1);
    let pv = 0;
    let vv = 0;
    for (let j = start; j <= i; j++) {
      const b = valid[j];
      const v = b.volume > 0 ? b.volume : 0;
      pv += ((b.high + b.low + b.close) / 3) * v;
      vv += v;
    }
    return vv > 0 ? pv / vv : null;
  });
  return { values, mode: 'rolling20' };
}

export function computeIndicators(historicalData) {
  const clean = (historicalData || []).filter(d => d && d.close != null && Number.isFinite(d.close));
  const closes = clean.map(d => d.close);
  const highs = clean.map(d => d.high ?? d.close);
  const lows = clean.map(d => d.low ?? d.close);
  const volumes = clean.map(d => d.volume ?? 0);

  if (closes.length === 0) {
    return {
      current: {},
      series: {},
      signals: { individual: [], summary: { overall: 'NEUTRAL', buy: 0, sell: 0, neutral: 0, total: 0 } },
    };
  }

  // === TREND INDICATORS ===
  const sma20 = closes.length >= 20 ? SMA.calculate({ period: 20, values: closes }) : [];
  const sma50 = closes.length >= 50 ? SMA.calculate({ period: 50, values: closes }) : [];
  const sma200 = closes.length >= 200 ? SMA.calculate({ period: 200, values: closes }) : [];
  const ema5 = closes.length >= 5 ? EMA.calculate({ period: 5, values: closes }) : [];
  const ema12 = closes.length >= 12 ? EMA.calculate({ period: 12, values: closes }) : [];
  const ema13 = closes.length >= 13 ? EMA.calculate({ period: 13, values: closes }) : [];
  const ema26 = closes.length >= 26 ? EMA.calculate({ period: 26, values: closes }) : [];

  // === MOMENTUM INDICATORS ===
  const rsiValues = closes.length > 14 ? RSI.calculate({ period: 14, values: closes }) : [];
  const macdValues = closes.length >= 26 ? MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  }) : [];
  const stochastic = closes.length >= 14 ? Stochastic.calculate({
    high: highs,
    low: lows,
    close: closes,
    period: 14,
    signalPeriod: 3,
  }) : [];

  // === VOLATILITY INDICATORS ===
  const bollinger = closes.length >= 20 ? BollingerBands.calculate({
    period: 20,
    values: closes,
    stdDev: 2,
  }) : [];
  const atr = closes.length > 14 ? ATR.calculate({ period: 14, high: highs, low: lows, close: closes }) : [];

  // === VOLUME INDICATORS ===
  const obv = OBV.calculate({ close: closes, volume: volumes });
  const normalizedBars = clean.map(d => ({
    date: d.date,
    high: d.high ?? d.close,
    low: d.low ?? d.close,
    close: d.close,
    volume: d.volume ?? 0,
  }));
  const { values: vwapValues, mode: vwapMode } = computeVwapSeries(normalizedBars);

  // Volume spike vs 20-day average & 20-day OBV slope
  const recentVols = volumes.slice(-21, -1).filter(v => v > 0);
  const avgVol20 = recentVols.length >= 5
    ? recentVols.reduce((a, b) => a + b, 0) / recentVols.length
    : null;
  const latestVolume = volumes[volumes.length - 1] ?? 0;
  const volumeRatio = avgVol20 ? latestVolume / avgVol20 : null;
  const obvTrend = obv.length >= 15
    ? (obv[obv.length - 1] > obv[obv.length - 11] ? 'RISING' : obv[obv.length - 1] < obv[obv.length - 11] ? 'FALLING' : 'FLAT')
    : null;

  // === DETERMINISTIC SUPPORT & RESISTANCE LEVELS ===
  const levels = computeLevels({ closes, highs, lows });

  // === ADDITIONAL ===
  let adxValues = [];
  try {
    if (closes.length > 28) adxValues = ADX.calculate({ period: 14, high: highs, low: lows, close: closes });
  } catch { /* insufficient data */ }

  let williamsR = [];
  try {
    if (closes.length >= 14) williamsR = WilliamsR.calculate({ period: 14, high: highs, low: lows, close: closes });
  } catch { /* insufficient data */ }

  let cci = [];
  try {
    if (closes.length >= 20) cci = CCI.calculate({ period: 20, high: highs, low: lows, close: closes });
  } catch { /* insufficient data */ }

  // Get latest values
  const currentPrice = closes[closes.length - 1];
  const latestRSI = rsiValues[rsiValues.length - 1];
  const latestMACD = macdValues[macdValues.length - 1];
  const prevMACD = macdValues[macdValues.length - 2];
  const latestBollinger = bollinger[bollinger.length - 1];
  const latestStoch = stochastic[stochastic.length - 1];
  const latestATR = atr[atr.length - 1];
  const latestADX = adxValues[adxValues.length - 1];
  const latestWilliamsR = williamsR[williamsR.length - 1];
  const latestCCI = cci[cci.length - 1];

  const latestSMA20 = sma20[sma20.length - 1] ?? null;
  const latestSMA50 = sma50[sma50.length - 1] ?? null;
  const latestSMA200 = sma200.length > 0 ? sma200[sma200.length - 1] : null;
  const latestEMA5 = ema5[ema5.length - 1] ?? null;
  const prevEMA5 = ema5.length >= 2 ? ema5[ema5.length - 2] : null;
  const latestEMA12 = ema12[ema12.length - 1] ?? null;
  const latestEMA13 = ema13[ema13.length - 1] ?? null;
  const prevEMA13 = ema13.length >= 2 ? ema13[ema13.length - 2] : null;
  const latestEMA26 = ema26[ema26.length - 1] ?? null;
  const latestVWAP = vwapValues.length > 0 ? vwapValues[vwapValues.length - 1] : null;

  // === GENERATE SIGNALS ===
  const signals = generateSignals({
    currentPrice,
    latestRSI,
    latestMACD,
    prevMACD,
    latestBollinger,
    latestStoch,
    latestSMA20,
    latestSMA50,
    latestSMA200,
    latestEMA5,
    prevEMA5,
    latestEMA12,
    latestEMA13,
    prevEMA13,
    latestEMA26,
    latestATR,
    latestADX,
    latestWilliamsR,
    latestCCI,
    volumeRatio,
    obvTrend,
  });

  return {
    current: {
      price: currentPrice,
      sma20: latestSMA20,
      sma50: latestSMA50,
      sma200: latestSMA200,
      ema5: latestEMA5,
      ema12: latestEMA12,
      ema13: latestEMA13,
      ema26: latestEMA26,
      vwap: latestVWAP,
      vwapMode,
      volumeRatio: volumeRatio != null ? Math.round(volumeRatio * 100) / 100 : null,
      obvTrend,
      levels,
      rsi: latestRSI,
      macd: latestMACD,
      bollinger: latestBollinger,
      stochastic: latestStoch,
      atr: latestATR,
      adx: latestADX,
      williamsR: latestWilliamsR,
      cci: latestCCI,
    },
    series: {
      sma20: padArray(sma20, closes.length),
      sma50: padArray(sma50, closes.length),
      sma200: padArray(sma200, closes.length),
      ema5: padArray(ema5, closes.length),
      ema12: padArray(ema12, closes.length),
      ema13: padArray(ema13, closes.length),
      ema26: padArray(ema26, closes.length),
      vwap: padArray(vwapValues, closes.length),
      rsi: padArray(rsiValues, closes.length),
      macd: padMACDArray(macdValues, closes.length),
      bollinger: padBollingerArray(bollinger, closes.length),
      obv: padArray(obv, closes.length),
    },
    signals,
  };
}

function computeLevels({ closes, highs, lows }) {
  const n = closes.length;
  if (n < 5) return null;
  const slice20L = lows.slice(-Math.min(20, n));
  const slice20H = highs.slice(-Math.min(20, n));
  const slice60L = lows.slice(-Math.min(60, n));
  const slice60H = highs.slice(-Math.min(60, n));
  // Classical pivot from last completed bar
  const idx = n >= 2 ? n - 2 : n - 1;
  const pivot = (highs[idx] + lows[idx] + closes[idx]) / 3;
  const r1 = 2 * pivot - lows[idx];
  const s1 = 2 * pivot - highs[idx];
  return {
    support20: Math.min(...slice20L),
    resistance20: Math.max(...slice20H),
    support60: Math.min(...slice60L),
    resistance60: Math.max(...slice60H),
    pivot,
    r1,
    s1,
  };
}

function generateSignals(data) {
  const signals = [];

  // RSI Signal
  if (data.latestRSI !== undefined) {
    if (data.latestRSI < 30) {
      signals.push({ indicator: 'RSI', signal: 'BUY', value: data.latestRSI.toFixed(1), reason: 'Oversold territory (< 30)' });
    } else if (data.latestRSI > 70) {
      signals.push({ indicator: 'RSI', signal: 'SELL', value: data.latestRSI.toFixed(1), reason: 'Overbought territory (> 70)' });
    } else {
      signals.push({ indicator: 'RSI', signal: 'NEUTRAL', value: data.latestRSI.toFixed(1), reason: 'Normal range (30-70)' });
    }
  }

  // MACD Signal
  if (data.latestMACD && data.prevMACD) {
    const currHistogram = data.latestMACD.histogram;
    const prevHistogram = data.prevMACD.histogram;
    if (prevHistogram < 0 && currHistogram >= 0) {
      signals.push({ indicator: 'MACD', signal: 'BUY', value: currHistogram?.toFixed(2), reason: 'Bullish crossover (histogram crossed above zero)' });
    } else if (prevHistogram > 0 && currHistogram <= 0) {
      signals.push({ indicator: 'MACD', signal: 'SELL', value: currHistogram?.toFixed(2), reason: 'Bearish crossover (histogram crossed below zero)' });
    } else if (currHistogram > 0) {
      signals.push({ indicator: 'MACD', signal: 'BUY', value: currHistogram?.toFixed(2), reason: 'Bullish momentum (histogram positive)' });
    } else {
      signals.push({ indicator: 'MACD', signal: 'SELL', value: currHistogram?.toFixed(2), reason: 'Bearish momentum (histogram negative)' });
    }
  }

  // Bollinger Band Signal
  if (data.latestBollinger) {
    const { upper, lower, middle } = data.latestBollinger;
    if (data.currentPrice <= lower) {
      signals.push({ indicator: 'Bollinger Bands', signal: 'BUY', value: `${lower.toFixed(2)}`, reason: 'Price at lower band (potential bounce)' });
    } else if (data.currentPrice >= upper) {
      signals.push({ indicator: 'Bollinger Bands', signal: 'SELL', value: `${upper.toFixed(2)}`, reason: 'Price at upper band (potential reversal)' });
    } else {
      signals.push({ indicator: 'Bollinger Bands', signal: 'NEUTRAL', value: `${middle.toFixed(2)}`, reason: 'Price within bands' });
    }
  }

  // EMA 5 / 13 / 26 Ribbon & Crossover Signal
  if (data.latestEMA5 != null && data.latestEMA13 != null) {
    const e5 = data.latestEMA5;
    const e13 = data.latestEMA13;
    const e26 = data.latestEMA26;
    const pe5 = data.prevEMA5;
    const pe13 = data.prevEMA13;
    if (pe5 != null && pe13 != null && pe5 <= pe13 && e5 > e13) {
      signals.push({
        indicator: 'EMA 5/13/26',
        signal: 'BUY',
        value: `EMA5:${e5.toFixed(1)}`,
        reason: `Bullish EMA 5/13 crossover (EMA5 ₹${e5.toFixed(1)} crossed above EMA13 ₹${e13.toFixed(1)})`,
      });
    } else if (pe5 != null && pe13 != null && pe5 >= pe13 && e5 < e13) {
      signals.push({
        indicator: 'EMA 5/13/26',
        signal: 'SELL',
        value: `EMA5:${e5.toFixed(1)}`,
        reason: `Bearish EMA 5/13 crossover (EMA5 ₹${e5.toFixed(1)} crossed below EMA13 ₹${e13.toFixed(1)})`,
      });
    } else if (e5 > e13 && (e26 == null || e13 > e26) && data.currentPrice > e5) {
      signals.push({
        indicator: 'EMA 5/13/26',
        signal: 'BUY',
        value: `EMA5:${e5.toFixed(1)}`,
        reason: `Bullish EMA stack (Price > EMA5 > EMA13${e26 != null ? ' > EMA26' : ''})`,
      });
    } else if (e5 < e13 && (e26 == null || e13 < e26) && data.currentPrice < e5) {
      signals.push({
        indicator: 'EMA 5/13/26',
        signal: 'SELL',
        value: `EMA5:${e5.toFixed(1)}`,
        reason: `Bearish EMA stack (Price < EMA5 < EMA13${e26 != null ? ' < EMA26' : ''})`,
      });
    } else {
      signals.push({
        indicator: 'EMA 5/13/26',
        signal: 'NEUTRAL',
        value: `EMA5:${e5.toFixed(1)}`,
        reason: `Mixed short-term EMA alignment (EMA5 ₹${e5.toFixed(1)}, EMA13 ₹${e13.toFixed(1)}${e26 != null ? `, EMA26 ₹${e26.toFixed(1)}` : ''})`,
      });
    }
  }

  // SMA Trend Signal
  if (data.latestSMA50 && data.latestSMA200) {
    if (data.latestSMA50 > data.latestSMA200 && data.currentPrice > data.latestSMA50) {
      signals.push({ indicator: 'Moving Averages', signal: 'BUY', value: `SMA50>${data.latestSMA50.toFixed(0)}`, reason: 'Golden cross pattern (SMA50 > SMA200, price above both)' });
    } else if (data.latestSMA50 < data.latestSMA200 && data.currentPrice < data.latestSMA50) {
      signals.push({ indicator: 'Moving Averages', signal: 'SELL', value: `SMA50<${data.latestSMA50.toFixed(0)}`, reason: 'Death cross pattern (SMA50 < SMA200, price below both)' });
    } else {
      signals.push({ indicator: 'Moving Averages', signal: 'NEUTRAL', value: `SMA50=${data.latestSMA50.toFixed(0)}`, reason: 'Mixed signals between moving averages' });
    }
  }

  // Stochastic Signal
  if (data.latestStoch) {
    const k = data.latestStoch.k;
    const d = data.latestStoch.d;
    if (k < 20 && d < 20) {
      signals.push({ indicator: 'Stochastic', signal: 'BUY', value: `K:${k?.toFixed(1)}`, reason: 'Oversold (K & D below 20)' });
    } else if (k > 80 && d > 80) {
      signals.push({ indicator: 'Stochastic', signal: 'SELL', value: `K:${k?.toFixed(1)}`, reason: 'Overbought (K & D above 80)' });
    } else {
      signals.push({ indicator: 'Stochastic', signal: 'NEUTRAL', value: `K:${k?.toFixed(1)}`, reason: 'Normal range' });
    }
  }

  // ADX Trend Strength
  if (data.latestADX) {
    const adxVal = data.latestADX.adx;
    if (adxVal > 25) {
      signals.push({ indicator: 'ADX', signal: 'NEUTRAL', value: adxVal?.toFixed(1), reason: `Strong trend detected (ADX=${adxVal?.toFixed(1)})` });
    } else {
      signals.push({ indicator: 'ADX', signal: 'NEUTRAL', value: adxVal?.toFixed(1), reason: 'Weak/no trend (ADX < 25)' });
    }
  }

  // Williams %R
  if (data.latestWilliamsR !== undefined) {
    if (data.latestWilliamsR < -80) {
      signals.push({ indicator: 'Williams %R', signal: 'BUY', value: data.latestWilliamsR?.toFixed(1), reason: 'Oversold (< -80)' });
    } else if (data.latestWilliamsR > -20) {
      signals.push({ indicator: 'Williams %R', signal: 'SELL', value: data.latestWilliamsR?.toFixed(1), reason: 'Overbought (> -20)' });
    } else {
      signals.push({ indicator: 'Williams %R', signal: 'NEUTRAL', value: data.latestWilliamsR?.toFixed(1), reason: 'Normal range' });
    }
  }

  // Volume Confirmation & OBV
  if (data.volumeRatio != null && data.volumeRatio >= 1.5) {
    const bullishBar = data.latestEMA5 != null ? data.currentPrice >= data.latestEMA5 : true;
    signals.push({
      indicator: 'Volume',
      signal: bullishBar ? 'BUY' : 'SELL',
      value: `${data.volumeRatio.toFixed(1)}x`,
      reason: `High volume spike (${data.volumeRatio.toFixed(1)}× 20d avg) ${bullishBar ? 'supporting upside' : 'with selling pressure'}`,
    });
  } else if (data.obvTrend === 'RISING') {
    signals.push({
      indicator: 'Volume (OBV)',
      signal: 'BUY',
      value: 'RISING',
      reason: '10-day OBV trending higher (accumulation)',
    });
  } else if (data.obvTrend === 'FALLING') {
    signals.push({
      indicator: 'Volume (OBV)',
      signal: 'SELL',
      value: 'FALLING',
      reason: '10-day OBV trending lower (distribution)',
    });
  }

  // Overall signal summary: grouped by indicator family so correlated
  // indicators (e.g. Stochastic + Williams %R, EMA + SMA) don't double-count
  // and 4 neutral oscillators don't drown out a clean trend setup.
  const buyCount = signals.filter(s => s.signal === 'BUY').length;
  const sellCount = signals.filter(s => s.signal === 'SELL').length;
  const neutralCount = signals.filter(s => s.signal === 'NEUTRAL').length;

  const valOf = (s) => (s.signal === 'BUY' ? 1 : s.signal === 'SELL' ? -1 : 0);
  const families = {
    trend: { weight: 0.40, members: ['EMA 5/13/26', 'Moving Averages'] },
    momentum: { weight: 0.30, members: ['MACD', 'RSI', 'Stochastic', 'Williams %R'] },
    volatility: { weight: 0.15, members: ['Bollinger Bands'] },
    volume: { weight: 0.15, members: ['Volume', 'Volume (OBV)'] },
  };
  let weightedSum = 0;
  let activeWeight = 0;
  const familyBreakdown = {};
  for (const [name, cfg] of Object.entries(families)) {
    const matched = signals.filter(s => cfg.members.includes(s.indicator));
    if (!matched.length) continue;
    const score = matched.reduce((a, s) => a + valOf(s), 0) / matched.length; // -1..+1
    familyBreakdown[name] = {
      score: Math.round(score * 100),
      signal: score > 0.2 ? 'BUY' : score < -0.2 ? 'SELL' : 'NEUTRAL',
    };
    weightedSum += score * cfg.weight;
    activeWeight += cfg.weight;
  }
  const compositeScore = activeWeight > 0 ? Math.round((weightedSum / activeWeight) * 100) : 0;
  let overallSignal = 'NEUTRAL';
  if (compositeScore >= 25) overallSignal = 'BUY';
  else if (compositeScore <= -25) overallSignal = 'SELL';

  return {
    individual: signals,
    summary: {
      overall: overallSignal,
      score: compositeScore,
      buy: buyCount,
      sell: sellCount,
      neutral: neutralCount,
      total: signals.length,
      familyBreakdown,
    },
  };
}

function padArray(arr, targetLength) {
  const padLen = Math.max(0, targetLength - arr.length);
  const padding = new Array(padLen).fill(null);
  return [...padding, ...arr];
}

function padMACDArray(arr, targetLength) {
  const padLen = Math.max(0, targetLength - arr.length);
  const padding = new Array(padLen).fill({ MACD: null, signal: null, histogram: null });
  return [...padding, ...arr];
}

function padBollingerArray(arr, targetLength) {
  const padLen = Math.max(0, targetLength - arr.length);
  const padding = new Array(padLen).fill({ upper: null, middle: null, lower: null, pb: null });
  return [...padding, ...arr];
}
