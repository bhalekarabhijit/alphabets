import { useState, useEffect, useCallback } from 'react';

// TimesFM Recommendations page: nightly model picks per index universe,
// with a one-click button to trigger a fresh workflow run.
export default function Recommendations({ apiBase, onAnalyze, className = '' }) {
  const [universes, setUniverses] = useState([]);
  const [universe, setUniverse] = useState('nifty50');
  const [picks, setPicks] = useState(null);
  const [generatedAt, setGeneratedAt] = useState(null);
  const [universeSize, setUniverseSize] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshState, setRefreshState] = useState(null); // { type, text }
  const [scorecard, setScorecard] = useState(null);

  const loadPicks = useCallback(async (u) => {
    try {
      const res = await fetch(`${apiBase}/timesfm-picks?universe=${u}`);
      const j = await res.json();
      if (j.success) {
        setPicks(j.data.picks || []);
        setGeneratedAt(j.data.generated_at);
        setUniverseSize(j.data.universe_size || 0);
      } else {
        setPicks([]);
        setGeneratedAt(null);
        setUniverseSize(0);
      }
    } catch {
      setPicks([]);
    }
  }, [apiBase]);

  useEffect(() => {
    fetch(`${apiBase}/universes`)
      .then(r => r.json())
      .then(j => { if (j.success) setUniverses(j.data); })
      .catch(() => {});
    fetch(`${apiBase}/calibration`)
      .then(r => r.json())
      .then(j => { if (j.success) setScorecard(j.data); })
      .catch(() => {});
  }, [apiBase]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (active) setLoading(true);
      await loadPicks(universe);
      if (active) setLoading(false);
    };
    run();
    const t = setInterval(() => loadPicks(universe), 60000); // pick up fresh runs
    return () => { active = false; clearInterval(t); };
  }, [universe, loadPicks]);

  const triggerRefresh = async () => {
    setRefreshState({ type: 'pending', text: 'Starting forecast run…' });
    try {
      const res = await fetch(`${apiBase}/forecast/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ universe }),
      });
      const j = await res.json();
      if (j.success) {
        setRefreshState({ type: 'ok', text: j.message });
      } else {
        setRefreshState({ type: 'error', text: j.error });
      }
    } catch (e) {
      setRefreshState({ type: 'error', text: `Could not reach server: ${e.message}` });
    }
  };

  const active = universes.find(u => u.id === universe);
  const genLabel = generatedAt
    ? new Date(generatedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : null;

  return (
    <div className={`card fade-in ${className}`}>
      <div className="card-header">
        <div className="card-title">TimesFM Recommendations</div>
        <button className="btn btn-primary btn-sm" onClick={triggerRefresh}>
          ↻ Refresh forecasts
        </button>
      </div>

      <div className="universe-pills">
        {(universes.length ? universes : [{ id: 'nifty50', label: 'Nifty 50', available: false }]).map(u => (
          <button
            key={u.id}
            className={`period-tab ${universe === u.id ? 'active' : ''}`}
            onClick={() => setUniverse(u.id)}
          >
            {u.label}{u.available === false ? ' ·' : ''}
          </button>
        ))}
      </div>

      {refreshState && (
        <div className={`refresh-status ${refreshState.type}`}>
          {refreshState.text}
        </div>
      )}

      {active && (
        <div className="card-meta" style={{ marginBottom: '12px' }}>
          {active.description}
          {genLabel ? ` · Updated ${genLabel} · ${universeSize} stocks scored` : ' · No forecasts yet'}
        </div>
      )}

      {loading ? (
        <div className="loading-container" style={{ padding: '40px 20px' }}>
          <div className="loading-spinner"></div>
          <div className="loading-text">Loading picks…</div>
        </div>
      ) : picks && picks.length > 0 ? (
        <div className="picks-list">
          {picks.map(p => {
            const exp = p.expected_return_pct ?? 0;
            const positive = exp >= 0;
            return (
              <div key={p.symbol} className="pick-row" onClick={() => onAnalyze(p.ticker || `${p.symbol}.NS`)}>
                <div className="pick-rank">#{p.rank}</div>
                <div className="pick-info">
                  <div className="pick-symbol">{p.symbol}</div>
                  <div className="pick-name-sm">{p.name || ''}</div>
                </div>
                <div className="pick-numbers">
                  <div className="mono">₹{p.last_close?.toFixed(2)}</div>
                  <div className={`mono ${positive ? 'positive' : 'negative'}`}>
                    {positive ? '+' : ''}{exp.toFixed(1)}%
                  </div>
                </div>
                <div className="pick-band">
                  <div className="pick-band-bar">
                    <div
                      className="pick-band-fill"
                      style={{
                        left: `${bandLeft(p)}%`,
                        width: `${bandWidth(p)}%`,
                      }}
                    />
                    <div className="pick-band-marker" style={{ left: `${bandMarker(p)}%` }} />
                  </div>
                  <div className="pick-band-labels mono">
                    <span>₹{p.p10?.[p.p10.length - 1]?.toFixed(0)}</span>
                    <span>₹{p.target_20d?.toFixed(0)}</span>
                    <span>₹{p.p90?.[p.p90.length - 1]?.toFixed(0)}</span>
                  </div>
                </div>
                <div className="pick-cta">→</div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-icon">📈</div>
          <div className="empty-title">No forecasts yet</div>
          <div className="empty-desc">
            Forecasts for {active?.label || universe} haven't been generated.
            Hit <strong>Refresh forecasts</strong> above — a free GitHub run takes ~10 minutes,
            then picks appear here automatically.
          </div>
        </div>
      )}

      <div className="forecast-note" style={{ marginTop: '16px' }}>
        Ranked by risk-adjusted 20-day expected return from Google TimesFM 3.0
        (p50 target ÷ band width, conditioned on volume + volatility). Runs are free and unlimited on this public repo —
        each takes ~5–12 min. Forecasts refresh nightly after market close.
      </div>

      <Scorecard scorecard={scorecard} onAnalyze={onAnalyze} />
    </div>
  );
}

function Scorecard({ scorecard, onAnalyze }) {
  if (!scorecard) return null;
  const cal = scorecard.calibration || {};
  const results = Object.values(cal.results || {});
  const aiSummary = cal.ai_summary || null;
  const aiGraded = cal.ai_results || [];
  const decisions = scorecard.aiDecisions || [];

  const avg = (f) => results.length
    ? (results.reduce((a, r) => a + (r[f] ?? 0), 0) / results.length).toFixed(1)
    : null;

  return (
    <div className="paper-panel">
      <div className="section-subtitle">Model scorecard 📊</div>
      {results.length > 0 ? (
        <>
          <div className="paper-stats">
            <div className="paper-stat">
              <div className="meta-label">In band (target 80%)</div>
              <div className={`mono ${Number(avg('coverage_pct')) < 72 ? 'negative' : 'positive'}`}>{avg('coverage_pct')}%</div>
            </div>
            <div className="paper-stat">
              <div className="meta-label">Direction (vs 50% base)</div>
              <div className="mono">{avg('sign_accuracy_pct')}%</div>
            </div>
            <div className="paper-stat">
              <div className="meta-label">Avg error</div>
              <div className="mono">
                {avg('mae_pct')}%
                {cal.summary?.avg_zero_drift_mae_pct != null && (
                  <span className="card-meta"> (naive {cal.summary.avg_zero_drift_mae_pct}%)</span>
                )}
              </div>
            </div>
            <div className="paper-stat">
              <div className="meta-label">Graded</div>
              <div className="mono">{cal.snapshots_evaluated}</div>
            </div>
          </div>
          {cal.recommended_band_scale != null && (
            <div className="forecast-note" style={{ marginTop: '8px' }}>
              Conformal band scale: <strong>{cal.recommended_band_scale}×</strong> (widens historical p10–p90 intervals toward true 80% coverage).
            </div>
          )}
          {cal.recommended_band_scale == null && Number(avg('coverage_pct')) < 72 && (
            <div className="validation-note" style={{ marginTop: '8px' }}>
              Raw TimesFM bands are under-dispersed ({avg('coverage_pct')}% vs 80% target) — bands are automatically widened in live cards and straddle checks.
            </div>
          )}
        </>
      ) : (
        <div className="forecast-note">
          Keeping score honestly: every forecast is archived and graded against reality
          once its 20-day horizon elapses. {cal.snapshots_pending || 0} snapshot(s) waiting —
          first grades land when horizons expire. Paper straddle results live on the Straddle tab.
        </div>
      )}

      {aiSummary && aiSummary.evaluated > 0 && (
        <div className="paper-stats" style={{ marginTop: '12px' }}>
          <div className="paper-stat">
            <div className="meta-label">AI Picks Graded</div>
            <div className="mono">{aiSummary.evaluated}</div>
          </div>
          <div className="paper-stat">
            <div className="meta-label">Target Hit Rate</div>
            <div className="mono positive">{aiSummary.win_rate_pct}%</div>
          </div>
          <div className="paper-stat">
            <div className="meta-label">Avg 20D Return</div>
            <div className={`mono ${aiSummary.avg_return_pct >= 0 ? 'positive' : 'negative'}`}>
              {aiSummary.avg_return_pct >= 0 ? '+' : ''}{aiSummary.avg_return_pct}%
            </div>
          </div>
          <div className="paper-stat">
            <div className="meta-label">Targets / Stops</div>
            <div className="mono">{aiSummary.target_hits} / {aiSummary.stop_hits}</div>
          </div>
        </div>
      )}

      {(aiGraded.length > 0 || decisions.length > 0) && (
        <>
          <div className="meta-label" style={{ margin: '12px 0 6px' }}>Recent AI picks (logged for grading)</div>
          <div className="picks-list">
            {(aiGraded.length > 0 ? aiGraded : decisions).slice(-5).reverse().map((d, i) => (
              <div key={i} className="pick-row" onClick={() => d.ticker && onAnalyze(d.ticker)}>
                <div className="pick-info">
                  <div className="pick-symbol">{d.ticker}</div>
                  <div className="pick-name-sm">
                    {d.date} · conf {d.confidence}% · entry ₹{d.entry}
                    {d.outcome === 'INVALID_ENTRY'
                      ? ' · INVALID_ENTRY (pre-validation price)'
                      : d.outcome ? ` · ${d.outcome}${d.return_pct != null ? ` (${d.return_pct >= 0 ? '+' : ''}${d.return_pct}%)` : ''}` : ''}
                  </div>
                </div>
                <div className="pick-cta">→</div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// Band bar geometry: normalize [downside, upside] around 0 for the row.
function bandRange(p) {
  const lo = Math.min(p.downside_pct ?? 0, p.expected_return_pct ?? 0, 0);
  const hi = Math.max(p.upside_pct ?? 0, p.expected_return_pct ?? 0, 0);
  return { lo: Math.min(lo, -1), hi: Math.max(hi, 1) };
}
function bandLeft(p) {
  const { lo, hi } = bandRange(p);
  return ((Math.min(p.downside_pct ?? 0, 0) - lo) / (hi - lo)) * 100;
}
function bandWidth(p) {
  const { lo, hi } = bandRange(p);
  const w = ((Math.max(p.upside_pct ?? 0, 0) - Math.min(p.downside_pct ?? 0, 0)) / (hi - lo)) * 100;
  return Math.max(w, 6);
}
function bandMarker(p) {
  const { lo, hi } = bandRange(p);
  return (((p.expected_return_pct ?? 0) - lo) / (hi - lo)) * 100;
}
