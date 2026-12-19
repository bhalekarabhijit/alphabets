// Input validation, lightweight rate limiting, and AI output guardrails.
// Zero external dependencies so it works uniformly in dev, Render, and CI.

const TICKER_RE = /^[A-Z0-9&._^-]{1,24}$/;

export function isValidTicker(raw) {
  if (typeof raw !== 'string') return false;
  const t = raw.trim().toUpperCase();
  if (!t || !TICKER_RE.test(t)) return false;
  if (t.includes('..') || t.startsWith('.') || t.startsWith('-')) return false;
  return true;
}

export function sanitizeTicker(raw) {
  if (!isValidTicker(raw)) return null;
  return raw.trim().toUpperCase();
}

export function tickerParamMiddleware(req, res, next) {
  const clean = sanitizeTicker(req.params.ticker);
  if (!clean) {
    return res.status(400).json({
      success: false,
      error: 'Invalid ticker symbol. Use letters, digits, ".", "-", "&", "_" or "^" (max 24 chars).',
    });
  }
  req.params.ticker = clean;
  return next();
}

/**
 * Simple in-memory fixed-window rate limiter keyed by client IP.
 * Automatically prunes expired buckets to keep RAM bounded.
 */
export function createRateLimiter({ windowMs = 60_000, max = 30, name = 'api' } = {}) {
  const hits = new Map();
  let lastPrune = Date.now();

  return function rateLimit(req, res, next) {
    const now = Date.now();
    if (now - lastPrune > windowMs) {
      for (const [key, entry] of hits) {
        if (now >= entry.resetAt) hits.delete(key);
      }
      lastPrune = now;
    }

    const ip = (req.ip || req.headers['x-forwarded-for'] || 'unknown')
      .toString()
      .split(',')[0]
      .trim();

    let entry = hits.get(ip);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }
    entry.count += 1;

    const remaining = Math.max(0, max - entry.count);
    res.set('X-RateLimit-Limit', String(max));
    res.set('X-RateLimit-Remaining', String(remaining));

    if (entry.count > max) {
      const retrySec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.set('Retry-After', String(retrySec));
      return res.status(429).json({
        success: false,
        error: `Too many ${name} requests. Please retry in ${retrySec}s.`,
      });
    }
    return next();
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function toPosNum(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Compute risk/reward ratio server-side from validated price levels.
 * Always returns a positive finite number or null (never trusts LLM arithmetic).
 */
export function computeRiskReward({ entry, target, stop, action = 'BUY' }) {
  const e = toPosNum(entry);
  const t = toPosNum(target);
  const s = toPosNum(stop);
  if (!e || !t || !s) return null;

  const isSell = String(action).toUpperCase() === 'SELL';
  const reward = isSell ? e - t : t - e;
  const risk = isSell ? s - e : e - s;
  if (reward <= 0 || risk <= 0) return null;
  return round2(reward / risk);
}

/**
 * Validate and sanitize LLM price levels against live quote price.
 * Prevents catastrophic hallucinations (e.g. BPCL logged at ₹2477 vs ₹305
 * or MARUTI at ₹2530 vs ₹13,750) from reaching the UI or ai-decisions.json.
 */
export function validateAndEnrichAiPlan(plan, { livePrice, atr = null, actionField = 'action', isDailyPick = false } = {}) {
  if (!plan || typeof plan !== 'object') return plan;

  const out = { ...plan };
  const corrections = [];
  const price = toPosNum(livePrice);
  const action = String(out[actionField] || (isDailyPick ? 'BUY' : 'HOLD')).toUpperCase();
  const isSell = action === 'SELL';

  let entry = toPosNum(out.entry_price);
  let target = toPosNum(out.target_price);
  let stop = toPosNum(out.stop_loss);

  // Entry sanity: must be within ±15% of live price.
  if (price) {
    if (!entry || Math.abs(entry - price) / price > 0.15) {
      corrections.push(`entry_price reset to live ₹${round2(price)} (model gave ${out.entry_price ?? 'missing'})`);
      entry = price;
    }
  }

  const fallbackRiskPct = atr && price ? Math.min(Math.max((atr * 1.5) / price, 0.03), 0.10) : 0.05;
  const fallbackRewardPct = Math.min(Math.max(fallbackRiskPct * 2, 0.08), 0.20);

  // Target sanity: directional and within ±40% of entry.
  if (entry) {
    const targetWrongSide = target != null && (isSell ? target >= entry : target <= entry);
    const targetTooWild = target != null && Math.abs(target - entry) / entry > 0.40;
    if (!target || targetWrongSide || targetTooWild) {
      const next = isSell ? entry * (1 - fallbackRewardPct) : entry * (1 + fallbackRewardPct);
      corrections.push(`target_price clamped to ₹${round2(next)} (model gave ${out.target_price ?? 'missing'})`);
      target = next;
    }

    // Stop sanity: directional and within 1%-25% of entry.
    const stopWrongSide = stop != null && (isSell ? stop <= entry : stop >= entry);
    const stopDist = stop != null ? Math.abs(stop - entry) / entry : null;
    const stopTooWild = stopDist != null && (stopDist > 0.25 || stopDist < 0.005);
    if (!stop || stopWrongSide || stopTooWild) {
      const next = isSell ? entry * (1 + fallbackRiskPct) : entry * (1 - fallbackRiskPct);
      corrections.push(`stop_loss clamped to ₹${round2(next)} (model gave ${out.stop_loss ?? 'missing'})`);
      stop = next;
    }
  }

  if (entry) out.entry_price = round2(entry);
  if (target) out.target_price = round2(target);
  if (stop) out.stop_loss = round2(stop);

  // Always compute Risk/Reward server-side.
  const rr = computeRiskReward({ entry, target, stop, action });
  if (isDailyPick) {
    out.risk_reward_ratio = rr;
  } else if (rr != null) {
    out.math_analysis = {
      ...(out.math_analysis || {}),
      risk_reward_ratio: `${rr.toFixed(2)}:1`,
    };
    out.risk_reward_ratio = rr;
  }

  // Clamp confidence & scores cleanly to 0-100.
  if (out.confidence != null) {
    const c = Number(out.confidence);
    out.confidence = Number.isFinite(c) ? Math.max(0, Math.min(100, Math.round(c))) : 50;
  }
  if (out.scores && typeof out.scores === 'object') {
    const s = { ...out.scores };
    for (const k of ['fundamental_score', 'technical_score', 'sentiment_score', 'risk_score', 'overall_score']) {
      if (s[k] != null) {
        const n = Number(s[k]);
        s[k] = Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 50;
      }
    }
    out.scores = s;
  }

  out._meta = {
    ...(out._meta || {}),
    priceValidated: true,
    validatedAt: new Date().toISOString(),
    corrections,
  };
  return out;
}

/**
 * Format INR currency amounts in Indian units (Cr / Lakh Cr).
 */
export function formatInrCrores(num) {
  if (num == null || !Number.isFinite(Number(num)) || Number(num) === 0) return 'N/A';
  const abs = Math.abs(Number(num));
  const sign = Number(num) < 0 ? '-' : '';
  const cr = abs / 1e7;
  if (cr >= 1e5) return `${sign}₹${(cr / 1e5).toFixed(2)} L Cr`;
  if (cr >= 1) return `${sign}₹${cr.toLocaleString('en-IN', { maximumFractionDigits: cr >= 100 ? 0 : 2 })} Cr`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  return `${sign}₹${abs.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}
