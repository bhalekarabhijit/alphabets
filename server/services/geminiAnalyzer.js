import OpenAI from 'openai';

let client = null;

export function initOpenRouter(apiKey) {
  client = new OpenAI({
    apiKey,
    baseURL: 'https://openrouter.ai/api/v1',
  });
}

// Free-model chain: OpenRouter delists :free models without warning
// (owl-alpha, deepseek-v4-flash, qwen3-coder all died this way), so we try
// each in order instead of hardcoding one. Override with OPENROUTER_MODELS
// env var (comma-separated). Verified live 2026-09-05: all $0 + JSON mode.
// Live benchmarked 2026-12-13:
// - meta/muse-ember-1.1:free: PASS JSON (~13s), tiny reasoning footprint.
// - nvidia/nemotron-3.5-super-vl:free: PASS JSON (~15s), 1M context.
// - nvidia/nemotron-3-ultra-550b-a55b:free: PASS JSON (~20s), strong backup.
// - google/gemma-4-31b-it:free: non-reasoning JSON fallback (when not 429).
// baidu/ernie-5.5-flash-preview:free was delisted; liquid/lfm-3-1.7b:free
// burns 7k+ reasoning tokens and frequently leaves content empty.
const DEFAULT_MODELS = [
  'meta/muse-ember-1.1:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'google/gemma-4-31b-it:free',
];

function getModelChain() {
  const env = (process.env.OPENROUTER_MODELS || '').split(',').map(s => s.trim()).filter(Boolean);
  return env.length ? env : DEFAULT_MODELS;
}

function isModelGone(error) {
  const msg = (error.message || '').toLowerCase();
  return error.status === 404 || msg.includes('404') || msg.includes('no endpoints');
}

function extractJson(text) {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Strip markdown code fences or prose around the outermost JSON object
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch { /* fall through */ }
    }
  }
  return null;
}

async function tryModel(model, prompt, maxTokens, useJsonMode) {
  const body = {
    model,
    messages: [
      {
        role: 'system',
        content: 'You are a JSON-only API. Respond with valid JSON only. No markdown, no explanation, no code blocks.',
      },
      { role: 'user', content: prompt },
    ],
    temperature: 0.1,
    max_tokens: maxTokens,
  };
  if (useJsonMode) body.response_format = { type: 'json_object' };

  const response = await client.chat.completions.create(body, {
    maxRetries: 0,
    timeout: 45000,
  });

  const msg = response.choices?.[0]?.message || {};
  const text = (msg.content || '').trim();
  if (!text) {
    // Some reasoning models occasionally place JSON in reasoning before stopping
    const fromReasoning = extractJson(msg.reasoning || msg.reasoning_content);
    if (fromReasoning) return fromReasoning;
    const err = new Error('Empty response from model');
    err.code = 'EMPTY_RESPONSE';
    throw err;
  }

  const parsed = extractJson(text);
  if (parsed) return parsed;

  const err = new Error('Failed to parse AI response as JSON');
  err.code = 'PARSE_ERROR';
  throw err;
}

async function callModel(prompt, maxTokens = 8192) {
  if (!client) {
    throw new Error('OpenRouter API not initialized. Set OPENROUTER_API_KEY in .env');
  }

  const models = getModelChain();
  let lastError = null;

  for (const model of models) {
    // Attempt 1: JSON mode. Attempt 2: plain mode without response_format
    // (some reasoning models emit empty content when response_format is forced).
    for (let attempt = 1; attempt <= 2; attempt++) {
      const useJsonMode = attempt === 1;
      try {
        const parsed = await tryModel(model, prompt, maxTokens, useJsonMode);
        if (model !== models[0]) console.log(`  ↪ AI response via fallback model ${model}`);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsed._meta = {
            ...(parsed._meta || {}),
            model,
            fallbackUsed: model !== models[0],
            jsonMode: useJsonMode,
            generatedAt: new Date().toISOString(),
          };
        }
        return parsed;
      } catch (error) {
        lastError = error;
        if (isModelGone(error)) {
          console.warn(`⚠️  Model ${model} unavailable (${error.message?.slice(0, 80)}). Trying next...`);
          break;
        }
        if (error.status === 429 || (error.message && error.message.includes('429'))) {
          console.warn(`⏳ ${model} rate-limited (429). Trying next model...`);
          break;
        }
        if (useJsonMode && (error.status === 400 || error.code === 'EMPTY_RESPONSE' || error.code === 'PARSE_ERROR')) {
          console.warn(`⚠️  Model ${model} returned ${error.code || error.status} in JSON mode; retrying plain mode...`);
          continue;
        }
        if (error.code === 'EMPTY_RESPONSE' || error.code === 'PARSE_ERROR' ||
            (error.status >= 500 && error.status < 600) || error.name === 'TimeoutError') {
          console.warn(`⚠️  Model ${model} returned ${error.code || error.status || 'timeout'}. Trying next...`);
          break;
        }
        throw error;
      }
    }
  }

  throw lastError || new Error('All AI models unavailable');
}

export async function analyzeStock(ticker, data) {
  const { quote, fundamentals, dailyTechnicals, news, timesfm, quantView, marketRegime } = data;
  const prompt = buildInvestmentPrompt(ticker, quote, fundamentals, dailyTechnicals, news, timesfm, quantView, marketRegime);

  try {
    return await callModel(prompt);
  } catch (error) {
    console.error('AI analysis error:', error.message);
    throw error;
  }
}

function formatTimesfmSection(timesfm, currentPrice) {
  if (!timesfm || timesfm.expected_return_pct === undefined) {
    return 'No quantitative forecast available — judge purely on fundamentals, technicals, and news.';
  }
  const gen = timesfm.generated_at
    ? new Date(timesfm.generated_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
    : 'recently';
  return `Google TimesFM 3.0 time-series model, 20-trading-day horizon (generated ${gen}):
- Expected move: ${timesfm.expected_return_pct >= 0 ? '+' : ''}${timesfm.expected_return_pct?.toFixed(1)}%
- Implied target: ₹${timesfm.target_20d?.toFixed(2)} (vs current ₹${currentPrice?.toFixed(2)})
- Uncertainty band (p10–p90): ₹${timesfm.p10?.[timesfm.p10.length - 1]?.toFixed(2)} to ₹${timesfm.p90?.[timesfm.p90.length - 1]?.toFixed(2)}
- IMPORTANT: this model sees ONLY past closing prices. It knows nothing about earnings, news, valuations, or market regime. Treat it as a statistical drift prior, never as a verdict.`;
}

function formatQuantView(qv) {
  if (!qv) return 'No structured quant view available.';
  const lines = [
    `Direction: ${qv.direction} | Magnitude: ${qv.magnitudePct >= 0 ? '+' : ''}${qv.magnitudePct}% | Quant confidence: ${qv.confidence}/100`,
    ...(qv.drivers || []).map(d => `- ${d}`),
  ];
  return lines.join('\n');
}

function formatRegimeSection(r) {
  if (!r) return 'Nifty 50 regime data unavailable.';
  const parts = [
    `Nifty 50: ${r.niftyPrice ?? 'N/A'} (${r.niftyChangePct != null ? (r.niftyChangePct >= 0 ? '+' : '') + r.niftyChangePct + '%' : 'N/A'} today, 20d ${r.niftyReturn20d != null ? (r.niftyReturn20d >= 0 ? '+' : '') + r.niftyReturn20d + '%' : 'N/A'}, Trend: ${r.niftyTrend}, RSI: ${r.niftyRsi ?? 'N/A'})`,
  ];
  if (r.indiaVix != null) parts.push(`India VIX: ${r.indiaVix} (${r.vixRegime} volatility)`);
  if (r.relativeStrength20d != null) {
    parts.push(`20D Relative Strength vs Nifty: ${r.relativeStrength20d >= 0 ? '+' : ''}${r.relativeStrength20d}% (${r.relativeStrength20d >= 0 ? 'Outperforming' : 'Underperforming'})`);
  }
  return parts.map(p => `- ${p}`).join('\n');
}

function buildInvestmentPrompt(ticker, quote, fundamentals, dailyTechnicals, news, timesfm, quantView, marketRegime) {
  const newsContext = news && news.length > 0
    ? news.map(n => `- ${n.headline}`).join('\n')
    : 'No recent news available.';

  const currentPrice = quote?.price || 0;
  const fiftyTwoWeekHigh = quote?.fiftyTwoWeekHigh || currentPrice * 1.3;
  const fiftyTwoWeekLow = quote?.fiftyTwoWeekLow || currentPrice * 0.7;
  const pe = fundamentals?.trailingPE;
  const roe = fundamentals?.returnOnEquity ? (fundamentals.returnOnEquity * 100).toFixed(1) : 'N/A';
  const profitMargin = fundamentals?.profitMargin ? (fundamentals.profitMargin * 100).toFixed(1) : 'N/A';
  const revenueGrowth = fundamentals?.revenueGrowth ? (fundamentals.revenueGrowth * 100).toFixed(1) : 'N/A';
  const debtToEquity = fundamentals?.debtToEquity?.toFixed(2) || 'N/A';
  const analystTarget = fundamentals?.targetMeanPrice;
  const recommendationKey = fundamentals?.recommendationKey;
  const priceToBook = fundamentals?.priceToBook?.toFixed(2) || 'N/A';
  const operatingMargin = fundamentals?.operatingMargin ? (fundamentals.operatingMargin * 100).toFixed(1) : 'N/A';
  const currentRatio = fundamentals?.currentRatio?.toFixed(2) || 'N/A';
  const earningsGrowth = fundamentals?.earningsGrowth ? (fundamentals.earningsGrowth * 100).toFixed(1) : 'N/A';

  const rsi = dailyTechnicals?.current?.rsi?.toFixed(1) || 'N/A';
  const macdHistogram = dailyTechnicals?.current?.macd?.histogram?.toFixed(2) || 'N/A';
  const sma20 = dailyTechnicals?.current?.sma20?.toFixed(2) || 'N/A';
  const sma50 = dailyTechnicals?.current?.sma50?.toFixed(2) || 'N/A';
  const sma200 = dailyTechnicals?.current?.sma200?.toFixed(2) || 'N/A';
  const ema5 = dailyTechnicals?.current?.ema5?.toFixed(2) || 'N/A';
  const ema13 = dailyTechnicals?.current?.ema13?.toFixed(2) || 'N/A';
  const ema26 = dailyTechnicals?.current?.ema26?.toFixed(2) || 'N/A';
  const atr = dailyTechnicals?.current?.atr?.toFixed(2) || 'N/A';
  const trendSignal = dailyTechnicals?.signals?.summary?.overall || 'NEUTRAL';
  const buySignals = dailyTechnicals?.signals?.summary?.buy || 0;
  const sellSignals = dailyTechnicals?.signals?.summary?.sell || 0;
  const priceVsEma5 = dailyTechnicals?.current?.ema5 ? (currentPrice > dailyTechnicals.current.ema5 ? 'Above' : 'Below') : 'N/A';
  const priceVsEma13 = dailyTechnicals?.current?.ema13 ? (currentPrice > dailyTechnicals.current.ema13 ? 'Above' : 'Below') : 'N/A';
  const priceVsEma26 = dailyTechnicals?.current?.ema26 ? (currentPrice > dailyTechnicals.current.ema26 ? 'Above' : 'Below') : 'N/A';
  const emaRibbon = (dailyTechnicals?.current?.ema5 && dailyTechnicals?.current?.ema13)
    ? (dailyTechnicals.current.ema5 > dailyTechnicals.current.ema13
        ? (dailyTechnicals.current.ema26 && dailyTechnicals.current.ema13 > dailyTechnicals.current.ema26 ? 'Bullish Stack (EMA5 > EMA13 > EMA26)' : 'Bullish Short-Term (EMA5 > EMA13)')
        : (dailyTechnicals.current.ema26 && dailyTechnicals.current.ema13 < dailyTechnicals.current.ema26 ? 'Bearish Stack (EMA5 < EMA13 < EMA26)' : 'Bearish Short-Term (EMA5 < EMA13)'))
    : 'N/A';
  const priceVsSma50 = dailyTechnicals?.current?.sma50 ? (currentPrice > dailyTechnicals.current.sma50 ? 'Above (Bullish)' : 'Below (Bearish)') : 'N/A';
  const priceVsSma200 = dailyTechnicals?.current?.sma200 ? (currentPrice > dailyTechnicals.current.sma200 ? 'Above (Bullish)' : 'Below (Bearish)') : 'N/A';
  const volumeRatio = dailyTechnicals?.current?.volumeRatio != null
    ? (dailyTechnicals.current.volumeRatio * 100).toFixed(0)
    : (quote?.volume && quote?.avgVolume ? ((quote.volume / quote.avgVolume) * 100).toFixed(0) : 'N/A');
  const obvTrend = dailyTechnicals?.current?.obvTrend || 'N/A';
  const lv = dailyTechnicals?.current?.levels;
  const levelsLine = lv
    ? `Support 20D: ₹${lv.support20?.toFixed(2)} | Resistance 20D: ₹${lv.resistance20?.toFixed(2)} | Pivot: ₹${lv.pivot?.toFixed(2)} (S1: ₹${lv.s1?.toFixed(2)}, R1: ₹${lv.r1?.toFixed(2)})`
    : 'N/A';

  return `You are a veteran Indian stock market analyst and quantitative researcher with 20+ years of experience. You analyze stocks the way top institutional investors do - combining fundamental analysis, technical analysis, news sentiment, and quantitative metrics.

YOUR TASK: Analyze ${ticker} and provide a comprehensive investment recommendation for a short-to-medium term holding period (1-4 weeks). This is NOT intraday trading - this is a proper investment decision that a professional investor would make.

ANALYZE THIS STOCK: ${ticker} (${quote?.name || ticker})
Current Price: ₹${currentPrice?.toFixed(2) || 'N/A'} (Indian Rupees - INR)

=== FUNDAMENTAL HEALTH ===
- P/E Ratio: ${pe || 'N/A'}
- Price to Book: ${priceToBook}
- ROE: ${roe}%
- Profit Margin: ${profitMargin}%
- Operating Margin: ${operatingMargin}%
- Revenue Growth (YoY): ${revenueGrowth}%
- Earnings Growth (YoY): ${earningsGrowth}%
- Debt to Equity: ${debtToEquity}${debtToEquity !== 'N/A' ? ' (Yahoo %; e.g. 50 = 0.5x)' : ''}
- Current Ratio: ${currentRatio}
${fundamentals?.sector ? `- Sector: ${fundamentals.sector}\n` : ''}${fundamentals?.fScore != null ? `- Piotroski F-Score: ${fundamentals.fScore}/9\n` : ''}- Analyst Target Price: ₹${analystTarget?.toFixed(2) || 'N/A'}
- Analyst Consensus: ${recommendationKey || 'N/A'}

=== TECHNICAL SETUP (Daily Chart) ===
- RSI (14): ${rsi}
- MACD Histogram: ${macdHistogram}
- EMA 5: ₹${ema5} (${priceVsEma5}) | EMA 13: ₹${ema13} (${priceVsEma13}) | EMA 26: ₹${ema26} (${priceVsEma26})
- EMA 5/13/26 Alignment: ${emaRibbon}
- SMA 20: ₹${sma20}
- SMA 50: ₹${sma50} (Price: ${priceVsSma50})
- SMA 200: ₹${sma200} (Price: ${priceVsSma200})
- ATR (14): ₹${atr}
- Overall Trend Signal: ${trendSignal} (Buy: ${buySignals}, Sell: ${sellSignals})
- Volume vs 20d Avg: ${volumeRatio}% | OBV Trend: ${obvTrend}
- Key Chart Levels: ${levelsLine}

=== BROADER MARKET REGIME ===
${formatRegimeSection(marketRegime)}

=== 52-WEEK RANGE ===
- Low: ₹${fiftyTwoWeekLow?.toFixed(2)} | High: ₹${fiftyTwoWeekHigh?.toFixed(2)}
- Current Position: ${currentPrice && fiftyTwoWeekHigh && fiftyTwoWeekLow ? (((currentPrice - fiftyTwoWeekLow) / (fiftyTwoWeekHigh - fiftyTwoWeekLow)) * 100).toFixed(0) + '%' : 'N/A'} from low

=== RECENT NEWS ===
${newsContext}

=== QUANTITATIVE DRIFT MODEL ===
${formatTimesfmSection(timesfm, currentPrice)}

=== STRUCTURED QUANT VIEW ===
${formatQuantView(quantView)}

=== YOUR ANALYSIS FRAMEWORK ===

1. FUNDAMENTAL HEALTH (25% weight)
   - Is P/E reasonable vs growth rate? (PEG < 1.5 is good)
   - Is ROE strong (>15%)? Are margins healthy and improving?
   - Is debt manageable (D/E < 100)?
   - Is revenue/earnings growing consistently?

2. TECHNICAL SETUP (25% weight)
   - How is short/medium-term momentum via EMA 5, EMA 13, and EMA 26 (bullish stack 5 > 13 > 26, crossover, or support)?
   - Is price above key moving averages (SMA 50, SMA 200)?
   - Is RSI in a good zone (not overbought >70, not oversold <30)?
   - Are there bullish technical signals (MACD crossover, EMA 5/13 crossover, golden cross)?
   - Is volume supporting the move?

3. NEWS SENTIMENT (20% weight)
   - Are recent news headlines positive or negative?
   - Any catalysts (earnings beats, new contracts, policy changes)?
   - Any red flags (regulatory issues, management changes)?

4. RISK-REWARD (15% weight)
   - How far is current price from analyst target?
   - What's the 52-week range position?
   - Is ATR reasonable for the risk?

5. MARKET CONTEXT (15% weight)
   - Is the stock outperforming or underperforming Nifty 50 (20D Relative Strength)?
   - Is the broader Nifty 50 trend and India VIX regime supportive of new long positions?

6. QUANT CROSS-CHECK (gating evidence, not a vote)
   - If fundamentals + technicals + news AGREE with the quant direction, raise confidence by ~10 points.
   - If fundamentals or news CONTRADICT the quant direction (e.g. model says +5% but earnings missed / fraud news / absurd PE), fundamentals+news OVERRULE the model: keep your verdict, set quant_agreement to DISAGREE, explain in quant_note, and LOWER confidence.
   - A wide quant band (p10–p90) means high uncertainty: demand stronger fundamental/technical evidence before a BUY.
   - If no quant forecast exists, set quant_agreement to NO_DATA and judge without it.

7. ADVERSARIAL REVIEW (mandatory before finalizing)
   - Steel-man the OPPOSITE of your verdict in one sentence: what is the strongest case against you?
   - State mind_changer: the single concrete fact (a number, event, or level) that would flip your verdict.
   - If you cannot name one, your confidence is too high — lower it.

=== OUTPUT REQUIREMENTS ===

Respond with ONLY this exact JSON structure. CRITICAL RULES:
- entry_price, target_price, and stop_loss MUST be realistic non-zero numbers based on the current price
- Even if recommending HOLD, calculate what the entry, target, and stop-loss WOULD be if you were to invest
- target_price should be 5-15% above entry for a BUY, or 5-15% below for a SELL
- stop_loss should be 3-8% away from entry depending on volatility (use ATR)
- NEVER return 0 for any price field
- NEVER return the same value for entry, target, and stop_loss

{
  "action": "BUY" | "SELL" | "HOLD",
  "confidence": <number 0-100>,
  "entry_price": <number - realistic entry based on current price and technicals>,
  "target_price": <number - realistic target, NOT 0, NOT same as entry>,
  "stop_loss": <number - realistic stop loss, NOT 0, NOT same as entry>,
  "time_horizon": "<e.g., 1-4 weeks, 1-3 months>",
  "risk_level": "LOW" | "MODERATE" | "HIGH",
  "scores": {
    "fundamental_score": <0-100>,
    "technical_score": <0-100>,
    "sentiment_score": <0-100>,
    "risk_score": <0-100, higher is safer>,
    "overall_score": <0-100>
  },
  "key_factors": ["<factor 1>", "<factor 2>", "<factor 3>"],
  "risks": ["<risk 1>", "<risk 2>", "<risk 3>"],
  "quant_agreement": "AGREE" | "DISAGREE" | "NO_DATA",
  "quant_note": "<one line: how the TimesFM quant forecast factored into your verdict>",
  "mind_changer": "<the single concrete fact that would flip this verdict>",
  "detailed_analysis": "<2-3 paragraphs explaining the full investment thesis combining fundamentals, technicals, and news>",
  "math_analysis": {
    "pe_vs_sector": "<analysis of whether P/E is cheap/expensive vs typical sector P/E>",
    "price_vs_intrinsic": "<estimate if stock is undervalued/fairly valued/overvalued based on fundamentals>",
    "risk_reward_ratio": "<calculated as (target - entry) / (entry - stop_loss), e.g., 2.5:1>",
    "support_resistance": "<key support and resistance levels based on SMAs and 52-week range>"
  }
}`;
}

export async function portfolioBrief(items) {
  const lines = items.map(it =>
    `- ${it.ticker} (${it.name}): ₹${it.price?.toFixed(2)} (${it.changePct >= 0 ? '+' : ''}${it.changePct?.toFixed(1)}%), ` +
    `RSI ${it.rsi ?? 'n/a'}, signal ${it.signal}, quant ${it.quantDirection} ${it.quantMagnitude != null ? (it.quantMagnitude >= 0 ? '+' : '') + it.quantMagnitude.toFixed(1) + '%' : ''}, ` +
    `PE ${it.pe ?? 'n/a'}, 52w position ${it.offLowPct != null ? it.offLowPct.toFixed(0) + '% from low' : 'n/a'}`
  ).join('\n');

  const prompt = `You are a portfolio manager's morning briefing assistant for Indian equities (NSE/BSE).
Holdings data (compact, precomputed — do not invent other numbers):

${lines}

Write a tight morning brief as JSON ONLY:
{
  "summary": "<2-3 sentences: portfolio posture in plain words>",
  "per_ticker": [{"ticker": "<sym>", "stance": "HOLD" | "TRIM" | "ADD" | "WATCH", "one_liner": "<why, referencing the numbers above>"}],
  "actions": ["<top 1-3 concrete actions, most important first>"],
  "risks": ["<1-3 portfolio-level risks: concentration, correlated names, overbought cluster>"]
}
Rules: stances must follow the numbers (overbought RSI>70 + far above 52w low = TRIM candidate, not ADD). Never recommend specific trade sizes. Keep one_liners under 20 words.`;

  try {
    return await callModel(prompt, 1500);
  } catch (error) {
    console.error('AI portfolio brief error:', error.message);
    throw error;
  }
}

export async function askAlphabets(question, context) {
  const prompt = `You are Alphabets, a stock-market assistant for Indian equities (NSE/BSE).
Live context (precomputed today — use ONLY these numbers, never invent prices):

BOARD (Nifty 50 snapshot${context.boardAsOf ? ', as of ' + context.boardAsOf : ''}):
${context.boardLines || 'unavailable'}
TIMESFM TOP PICKS (20-day model ranking):
${context.picksLines || 'unavailable'}
USER HOLDINGS:
${context.holdingsLines || 'none shared'}

QUESTION: ${question}

Respond with ONLY this JSON:
{
  "answer": "<2-4 sentences, plain words, referencing the numbers above. If the question needs data you don't have, say what's missing instead of guessing. Educational, not financial advice.>",
  "tickers": ["<NSE symbols mentioned, e.g. RELIANCE.NS>"]
}`;

  try {
    return await callModel(prompt, 1000);
  } catch (error) {
    console.error('AI ask error:', error.message);
    throw error;
  }
}

export async function researchBestPick(candidates) {  const candidatesText = candidates.map(c => 
    `TICKER: ${c.ticker}
    - Buy Signals: ${c.buySignals}
    - RSI: ${c.rsi}
    - Recent News: ${c.news.slice(0,2).map(n => n.headline).join(' | ')}`
  ).join('\n\n');

  const prompt = `You are a highly analytical Indian Stock Market Quant.
Your task is to review the following candidates and strictly select the SINGLE BEST stock to intraday Day-Trade today based on mathematical momentum and recent news catalysts.

CANDIDATES:
${candidatesText}

Respond with ONLY this exact JSON format:
{
  "best_ticker": "<Winning Ticker exactly as provided (e.g. RELIANCE.NS)>",
  "reasoning_summary": "<One sentence explaining why news & math align perfectly>"
}`;

  try {
    return await callModel(prompt, 1024);
  } catch (error) {
    console.error('AI research error:', error.message);
    throw error;
  }
}

export async function deepDailyPickAnalysis(candidates, marketRegime = null) {
  const candidatesText = candidates.map((c, idx) => {
    const newsSummary = c.news && c.news.length > 0
      ? c.news.slice(0, 3).map(n => `  - ${n.headline} (${n.source})`).join('\n')
      : '  No recent news.';

    return `=== CANDIDATE ${idx + 1}: ${c.ticker} (${c.name}) ===
CURRENT PRICE: ₹${c.price?.toFixed(2) || 'N/A'}
CHANGE TODAY: ${c.changePercent?.toFixed(2) || 'N/A'}%
MARKET CAP: ${c.marketCapFormatted || 'N/A'}
${c.fundamentals?.sector ? `SECTOR: ${c.fundamentals.sector}\n` : ''}${c.relativeStrength20d != null ? `20D RELATIVE STRENGTH vs NIFTY 50: ${c.relativeStrength20d >= 0 ? '+' : ''}${c.relativeStrength20d.toFixed(2)}% (${c.relativeStrength20d >= 0 ? 'Outperforming' : 'Underperforming'})\n` : ''}
FUNDAMENTAL METRICS:
- P/E Ratio: ${c.fundamentals?.trailingPE?.toFixed(2) || 'N/A'}
- Forward P/E: ${c.fundamentals?.forwardPE?.toFixed(2) || 'N/A'}
- P/B Ratio: ${c.fundamentals?.priceToBook?.toFixed(2) || 'N/A'}
- ROE: ${c.fundamentals?.returnOnEquity ? (c.fundamentals.returnOnEquity * 100).toFixed(1) + '%' : 'N/A'}
- Revenue Growth: ${c.fundamentals?.revenueGrowth ? (c.fundamentals.revenueGrowth * 100).toFixed(1) + '%' : 'N/A'}
- Profit Margin: ${c.fundamentals?.profitMargin ? (c.fundamentals.profitMargin * 100).toFixed(1) + '%' : 'N/A'}
- Debt/Equity: ${c.fundamentals?.debtToEquity != null ? `${c.fundamentals.debtToEquity.toFixed(2)} (Yahoo %)` : 'N/A'}
- Current Ratio: ${c.fundamentals?.currentRatio?.toFixed(2) || 'N/A'}
${c.fundamentals?.fScore != null ? `- Piotroski F-Score: ${c.fundamentals.fScore}/9\n` : ''}- Analyst Target: ₹${c.fundamentals?.targetMeanPrice?.toFixed(2) || 'N/A'}
- Analyst Rating: ${c.fundamentals?.recommendationKey || 'N/A'}

TECHNICAL INDICATORS (Daily):
- RSI (14): ${c.technicals?.current?.rsi?.toFixed(1) || 'N/A'}
- MACD Histogram: ${c.technicals?.current?.macd?.histogram?.toFixed(2) || 'N/A'}
- EMA 5: ₹${c.technicals?.current?.ema5?.toFixed(2) || 'N/A'} | EMA 13: ₹${c.technicals?.current?.ema13?.toFixed(2) || 'N/A'} | EMA 26: ₹${c.technicals?.current?.ema26?.toFixed(2) || 'N/A'}
- SMA 20: ₹${c.technicals?.current?.sma20?.toFixed(2) || 'N/A'}
- SMA 50: ₹${c.technicals?.current?.sma50?.toFixed(2) || 'N/A'}
- SMA 200: ₹${c.technicals?.current?.sma200?.toFixed(2) || 'N/A'}
- Price vs SMA50: ${c.technicals?.current?.price > c.technicals?.current?.sma50 ? 'Above (Bullish)' : 'Below (Bearish)'}
- Price vs SMA200: ${c.technicals?.current?.sma200 ? (c.technicals?.current?.price > c.technicals?.current?.sma200 ? 'Above (Long-term Bullish)' : 'Below (Long-term Bearish)') : 'N/A'}
- ATR (14): ₹${c.technicals?.current?.atr?.toFixed(2) || 'N/A'}
- Signal Summary: ${c.technicals?.signals?.summary?.overall || 'N/A'} (Buy: ${c.technicals?.signals?.summary?.buy || 0}, Sell: ${c.technicals?.signals?.summary?.sell || 0})

RECENT NEWS:
${newsSummary}

 52-WEEK RANGE: ₹${c.fiftyTwoWeekLow?.toFixed(2) || 'N/A'} - ₹${c.fiftyTwoWeekHigh?.toFixed(2) || 'N/A'}
VOLUME vs AVG: ${c.volumeRatio?.toFixed(0) || 'N/A'}%
${c.quantView ? `QUANT VIEW: ${c.quantView.direction} ${c.quantView.magnitudePct >= 0 ? '+' : ''}${c.quantView.magnitudePct}% (conf ${c.quantView.confidence}/100) — ${(c.quantView.drivers || []).join('; ')}` : ''}
TIMESFM 20D QUANT: ${c.timesfm && c.timesfm.expected_return_pct !== undefined
    ? `${c.timesfm.expected_return_pct >= 0 ? '+' : ''}${c.timesfm.expected_return_pct.toFixed(1)}% (target ₹${c.timesfm.target_20d?.toFixed(2)}, band ₹${c.timesfm.p10?.[c.timesfm.p10.length - 1]?.toFixed(2)}–₹${c.timesfm.p90?.[c.timesfm.p90.length - 1]?.toFixed(2)}) — price-history-only statistical drift, blind to news/earnings`
    : 'no quant data — judge on fundamentals/technicals/news only'}
`;
  }).join('\n');

  const prompt = `You are a veteran Indian stock market analyst and portfolio manager with 20+ years of experience. You analyze stocks the way top institutional investors do - combining fundamental analysis, technical analysis, news sentiment, and quantitative metrics.

YOUR TASK: Review ALL candidates below and select the SINGLE BEST stock for investment/swing trading over the next 1-4 weeks. This is NOT intraday - this is a short-to-medium term investment recommendation.

ANALYSIS FRAMEWORK (apply to each candidate):

1. FUNDAMENTAL HEALTH (25% weight)
   - Is P/E reasonable vs growth rate? (PEG < 1.5 is good)
   - Is ROE strong (>15%)? Are margins healthy?
   - Is debt manageable (D/E < 100)?
   - Is revenue/earnings growing?

2. TECHNICAL SETUP (25% weight)
   - Is price above key moving averages (SMA 50, SMA 200)?
   - Is RSI in a good zone (not overbought >70, not oversold <30)?
   - Are there bullish technical signals?
   - Is volume supporting the move?

3. NEWS SENTIMENT (20% weight)
   - Are recent news headlines positive or negative?
   - Any catalysts (earnings beats, new contracts, policy changes)?
   - Any red flags (regulatory issues, management changes)?

4. RISK-REWARD (15% weight)
   - How far is current price from analyst target?
   - What's the 52-week range position?
   - Is ATR reasonable for the risk?

5. MARKET CONTEXT (15% weight)
   - Is the stock outperforming or underperforming Nifty 50 (20D Relative Strength)?
   - Is the broader Nifty 50 trend and India VIX regime supportive of new long positions?

6. QUANT PRIOR (tie-breaker, not a verdict)
   - The TIMESFM 20D line is a price-history-only statistical drift estimate.
   - Prefer candidates where quant direction agrees with fundamentals/news, but a strong fundamental+news case OVERRULES a weak or contradictory quant signal.
   - Mention the quant signal's role in why_this_stock in one clause.

BROADER MARKET REGIME:
${formatRegimeSection(marketRegime)}

CANDIDATES TO ANALYZE:

${candidatesText}

RESPOND WITH ONLY THIS EXACT JSON STRUCTURE:

{
  "best_ticker": "<Exact ticker symbol of the best pick>",
  "name": "<Company name>",
  "confidence": <number 0-100, how confident you are in this pick>,
  "investment_type": "SWING" | "POSITION" | "LONG_TERM",
  "time_horizon": "<e.g., 1-4 weeks, 1-3 months>",
  "entry_price": <recommended entry price>,
  "target_price": <realistic target price>,
  "stop_loss": <stop loss level>,
  "risk_level": "LOW" | "MODERATE" | "HIGH",
  "risk_reward_ratio": <calculated ratio>,
  "scores": {
    "fundamental_score": <0-100>,
    "technical_score": <0-100>,
    "sentiment_score": <0-100>,
    "risk_score": <0-100, higher is safer>,
    "overall_score": <0-100>
  },
  "why_this_stock": "<2-3 sentence summary of why this is the best pick among all candidates>",
  "fundamental_thesis": "<Detailed fundamental analysis - valuation, growth, profitability, financial health>",
  "technical_thesis": "<Technical analysis - trend, momentum, support/resistance, indicators>",
  "news_catalyst": "<How recent news supports this investment>",
  "key_risks": ["<risk 1>", "<risk 2>", "<risk 3>"],
  "what_to_watch": ["<specific event/metric to monitor>", "<another thing to watch>"],
  "position_sizing": "<Recommended allocation as % of portfolio, e.g., 5-10%>",
  "exit_strategy": "<When to take profits, when to cut losses>",
  "mind_changer": "<the single concrete fact that would flip this pick>"
}

BE STRICT. If no stock meets quality criteria, still pick the best one but lower the confidence and clearly state the risks. Always prioritize capital preservation over aggressive gains.`;

  try {
    return await callModel(prompt, 8192);
  } catch (error) {
    console.error('AI deep analysis error:', error.message);
    throw error;
  }
}
