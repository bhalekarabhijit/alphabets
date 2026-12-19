import PriceLadder from './PriceLadder';
import { formatINR } from '../utils/format';

export default function AIRecommendation({ analysis, quote, loading = false, error = null, className = '' }) {
  if (loading && !analysis) {
    return (
      <div className={`card ai-recommendation fade-in ${className}`}>
        <div className="card-header">
          <div className="card-title">AI Recommendation</div>
          <span className="card-meta">Generating thesis…</span>
        </div>
        <div className="ai-skeleton">
          <div className="skeleton-line wide" />
          <div className="skeleton-line medium" />
          <div className="skeleton-grid">
            <div className="skeleton-box" />
            <div className="skeleton-box" />
            <div className="skeleton-box" />
          </div>
          <div className="skeleton-line wide" />
          <div className="skeleton-line" />
        </div>
      </div>
    );
  }

  if (error && !analysis) {
    return (
      <div className={`card ai-recommendation fade-in ${className}`}>
        <div className="card-header">
          <div className="card-title">AI Recommendation</div>
          <span className="risk-badge high">UNAVAILABLE</span>
        </div>
        <div className="forecast-note">{error}</div>
      </div>
    );
  }

  if (!analysis) return null;

  const action = (analysis.action || 'HOLD').toUpperCase();
  const actionClass = action === 'BUY' ? 'buy' : action === 'SELL' ? 'sell' : 'hold';
  const confidence = analysis.confidence || 0;

  const riskLevel = (analysis.risk_level || 'MODERATE').toUpperCase();
  const riskClass = riskLevel === 'LOW' ? 'low' : riskLevel === 'HIGH' ? 'high' : 'moderate';

  const scores = analysis.scores || {};

  const entryPrice = analysis.entry_price || quote?.price || 0;
  const targetPrice = (analysis.target_price && analysis.target_price > 0 && analysis.target_price !== entryPrice)
    ? analysis.target_price
    : null;
  const stopLoss = (analysis.stop_loss && analysis.stop_loss > 0 && analysis.stop_loss !== entryPrice)
    ? analysis.stop_loss
    : null;

  return (
    <div className={`card ai-recommendation ${actionClass} fade-in ${className}`}>
      <div className="card-header">
        <div className="card-title">AI Recommendation</div>
        <span className={`risk-badge ${riskClass}`}>
          {riskLevel === 'LOW' ? '🟢' : riskLevel === 'HIGH' ? '🔴' : '🟡'} {riskLevel}
        </span>
      </div>

      <div className="ai-verdict">
        <div className={`ai-action-badge ${actionClass}`}>
          {action === 'BUY' ? '📈' : action === 'SELL' ? '📉' : '⏸️'} {action}
        </div>
      </div>

      <div className="ai-confidence">
        <div className="confidence-label">
          <span>Confidence</span>
          <span className="confidence-value">{confidence}%</span>
        </div>
        <div className="confidence-bar-container">
          <div
            className="confidence-bar"
            style={{ width: `${confidence}%` }}
          ></div>
        </div>
      </div>

      <div className="ai-targets">
        <div className="target-item">
          <div className="target-label">Entry Price</div>
          <div className="target-value entry">{entryPrice ? formatINR(entryPrice) : '—'}</div>
        </div>
        <div className="target-item">
          <div className="target-label">Target Price</div>
          <div className="target-value target">{targetPrice ? formatINR(targetPrice) : '—'}</div>
        </div>
        <div className="target-item">
          <div className="target-label">Stop Loss</div>
          <div className="target-value stoploss">{stopLoss ? formatINR(stopLoss) : '—'}</div>
        </div>
      </div>

      <PriceLadder
        entry={entryPrice}
        target={targetPrice}
        stop={stopLoss}
        riskReward={analysis.risk_reward_ratio}
      />

      {analysis._meta?.corrections?.length > 0 && (
        <div className="validation-note">
          Prices sanitized against live quote ({analysis._meta.corrections.length} adjustment{analysis._meta.corrections.length === 1 ? '' : 's'}).
        </div>
      )}

      {analysis.time_horizon && (
        <div className="time-horizon">
          <span>⏱️</span>
          Time Horizon: <strong>{analysis.time_horizon}</strong>
        </div>
      )}

      {analysis.quant_agreement && analysis.quant_agreement !== 'NO_DATA' && (
        <div className={`quant-verdict ${analysis.quant_agreement === 'AGREE' ? 'agree' : 'disagree'}`}>
          <span>{analysis.quant_agreement === 'AGREE' ? '✓' : '✕'}</span>
          <span>
            Quant model {analysis.quant_agreement === 'AGREE' ? 'agrees' : 'overruled'}
            {analysis.quant_note ? ` — ${analysis.quant_note}` : ''}
          </span>
        </div>
      )}

      {analysis.mind_changer && (
        <div className="mind-changer">
          <span>🔄</span>
          <span><strong>Would flip this:</strong> {analysis.mind_changer}</span>
        </div>
      )}

      <div className="section-subtitle">Analysis Scores</div>
      <div className="ai-scores">
        {[
          { name: 'Fundamental', value: scores.fundamental_score },
          { name: 'Technical', value: scores.technical_score },
          { name: 'Sentiment', value: scores.sentiment_score },
          { name: 'Risk', value: scores.risk_score },
        ].map(s => (
          <div key={s.name} className="score-item">
            <div className="score-bar-wrap">
              <div className="score-name">{s.name}</div>
              <div className="score-bar">
                <div
                  className="score-fill"
                  style={{
                    width: `${s.value || 0}%`,
                    background: getScoreColor(s.value || 0),
                  }}
                ></div>
              </div>
            </div>
            <span className="score-value-num">{s.value || 0}</span>
          </div>
        ))}
      </div>

      {analysis.key_factors && analysis.key_factors.length > 0 && (
        <div className="ai-factors">
          <div className="section-subtitle">Key Factors</div>
          <ul className="factor-list">
            {analysis.key_factors.map((f, i) => (
              <li key={i} className="factor-item">
                <span className="factor-icon">✓</span>
                <span>{f}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {analysis.risks && analysis.risks.length > 0 && (
        <div className="ai-factors">
          <div className="section-subtitle">Risk Factors</div>
          <ul className="risk-list">
            {analysis.risks.map((r, i) => (
              <li key={i} className="risk-item">
                <span className="risk-icon">⚠️</span>
                <span>{r}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {analysis.math_analysis && (
        <>
          <div className="section-subtitle">Mathematical Analysis</div>
          <div className="math-grid">
            <div className="math-item">
              <div className="math-label">P/E vs Sector</div>
              <div className="math-value">{analysis.math_analysis.pe_vs_sector || 'N/A'}</div>
            </div>
            <div className="math-item">
              <div className="math-label">Fair Value</div>
              <div className="math-value">{analysis.math_analysis.price_vs_intrinsic || 'N/A'}</div>
            </div>
            <div className="math-item">
              <div className="math-label">Risk/Reward</div>
              <div className="math-value">{analysis.math_analysis.risk_reward_ratio || 'N/A'}</div>
            </div>
            <div className="math-item">
              <div className="math-label">Support / Resistance</div>
              <div className="math-value">{analysis.math_analysis.support_resistance || 'N/A'}</div>
            </div>
          </div>
        </>
      )}

      {analysis.detailed_analysis && (
        <div className="ai-detailed-analysis">
          <div className="section-subtitle" style={{ marginTop: 0 }}>Detailed Analysis</div>
          {analysis.detailed_analysis.split('\n').filter(Boolean).map((para, i) => (
            <p key={i}>{para}</p>
          ))}
        </div>
      )}

      {analysis._meta?.model && (
        <div className="model-meta-bar">
          <span>Model: <strong>{analysis._meta.model}</strong></span>
          {analysis._meta.fallbackUsed && <span> · fallback</span>}
          {analysis._meta.priceValidated && <span> · prices verified server-side</span>}
        </div>
      )}
    </div>
  );
}

function getScoreColor(value) {
  if (value >= 70) return 'var(--semantic-up)';
  if (value >= 40) return 'var(--primary)';
  return 'var(--semantic-down)';
}
