import { useState, useEffect, useCallback } from 'react';

// Long-straddle screener: compares what options charge for movement
// (ATM straddle breakeven) against two independent movement estimates —
// TimesFM's forecast band and 20-day realized volatility.
export default function Straddle({ apiBase, className = '' }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [paper, setPaper] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${apiBase}/straddle`);
      const j = await res.json();
      if (j.success) setData(j.data);
    } catch { /* keep old data */ }
  }, [apiBase]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      await load();
      if (active) setLoading(false);
    };
    run();
    const t = setInterval(load, 5 * 60 * 1000); // chains cached 10 min server-side
    return () => { active = false; clearInterval(t); };
  }, [load]);

  useEffect(() => {
    fetch(`${apiBase}/paper-trades`)
      .then(r => r.json())
      .then(j => { if (j.success) setPaper(j.data); })
      .catch(() => {});
  }, [apiBase]);

  const rows = data?.rows || [];
  const genLabel = data?.generated_at
    ? new Date(data.generated_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : null;

  return (
    <div className={`card fade-in ${className}`}>
      <div className="card-header">
        <div className="card-title">Straddle Screener</div>
        <span className="card-meta">
          {genLabel ? `${data?.fromSnapshot ? 'Snapshot' : 'Live'} · ${genLabel}` : 'ATM · nearest expiry'}
        </span>
      </div>

      <div className="straddle-explainer">
        A long straddle (ATM call + put) profits only if the move beats the premium paid.
        <strong> Edge = model movement ÷ market-priced movement.</strong> Above 1.15 the
        market may be underpricing movement; below 0.85 it's overpricing it. Base rate:
        long straddles win roughly 1 in 3 — this screen finds mispricings, not guarantees.
      </div>

      {loading ? (
        <div className="loading-container" style={{ padding: '40px 20px' }}>
          <div className="loading-spinner"></div>
          <div className="loading-text">Scanning option chains…</div>
          <div className="loading-subtext">NSE chains + TimesFM bands + realized vol (up to ~30s first load)</div>
        </div>
      ) : rows.length > 0 ? (
        <div className="table-scroll">
          <table className="data-table straddle-table">
            <thead>
              <tr>
                <th>Underlying</th>
                <th>Expiry</th>
                <th>ATM</th>
                <th>Cost</th>
                <th>Breakeven</th>
                <th>IV</th>
                <th>Model σ</th>
                <th>Real σ</th>
                <th>Edge</th>
                <th>Verdict</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.underlying}>
                  <td><span className="ticker-link">{r.underlying}</span></td>
                  <td className="mono">
                    {r.expiry?.slice(5)} <span className="card-meta">({r.tradingDteDays != null ? `${r.tradingDteDays}td` : `${r.dteDays}d`})</span>
                  </td>
                  <td className="mono">{r.atmStrike?.toLocaleString('en-IN')}</td>
                  <td className="mono">₹{r.straddleCost?.toFixed(2)}</td>
                  <td className="mono">±{r.breakevenPct?.toFixed(2)}%</td>
                  <td className="mono">{r.atmIv != null ? `${r.atmIv.toFixed(1)}%` : '—'}</td>
                  <td className="mono">{r.tfmMovePct != null ? `±${r.tfmMovePct.toFixed(2)}%` : '—'}</td>
                  <td className="mono">{r.rvMovePct != null ? `±${r.rvMovePct.toFixed(2)}%` : '—'}</td>
                  <td className={`mono ${r.edge >= 1.15 ? 'positive' : r.edge < 0.85 ? 'negative' : ''}`}>
                    {r.edge?.toFixed(2)}×
                  </td>
                  <td>
                    <span className={`signal-badge ${r.verdict === 'EDGE' ? 'buy' : (r.verdict === 'RICH' || r.verdict === 'JUMP') ? 'sell' : 'neutral'}`}>
                      {r.verdict}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-icon">📊</div>
          <div className="empty-title">No chains right now</div>
          <div className="empty-desc">NSE blocked the request (common from cloud IPs). It retries automatically — check back in a few minutes.</div>
        </div>
      )}

      <div className="forecast-note" style={{ marginTop: '16px' }}>
        Model σ = empirically calibrated TimesFM 20-day band ÷ 2.56, √(trading DTE/20)-scaled.
        Real σ = 20-day realized log-return volatility, √(trading DTE)-scaled. Edge blends available
        estimators conservatively (no max cherry-picking). <code>JUMP</code> flags &gt;15% single-day
        moves (demergers/splits). Educational screener — not financial advice.
      </div>

      <PaperTrackRecord paper={paper} />
    </div>
  );
}

const PAPER_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'win', label: 'Wins' },
  { id: 'loss', label: 'Losses' },
  { id: 'tp', label: 'Take profit' },
  { id: 'time', label: 'Time exit' },
  { id: 'sl', label: 'Stop loss' },
];

function PaperTrackRecord({ paper }) {
  const [filter, setFilter] = useState('all');
  if (!paper) return null;
  const s = paper.stats || {};
  const estCost = s.estCostPct ?? 1.5;
  const open = paper.open || [];
  const allClosed = paper.closed || [];

  const filteredClosed = allClosed.filter((p) => {
    if (filter === 'win') return p.pnlPct > 0;
    if (filter === 'loss') return p.pnlPct <= 0;
    if (filter === 'tp') return (p.exitReason || '').startsWith('take-profit');
    if (filter === 'time') return (p.exitReason || '').startsWith('time exit');
    if (filter === 'sl') return (p.exitReason || '').startsWith('stop-loss');
    return true;
  });

  const shownCount = filteredClosed.length;
  const wins = filteredClosed.filter((p) => p.pnlPct > 0).length;
  const winRate = shownCount ? (wins / shownCount) * 100 : null;
  const avgGross = shownCount
    ? filteredClosed.reduce((a, p) => a + (p.pnlPct ?? 0), 0) / shownCount
    : null;
  const avgNet = shownCount
    ? filteredClosed.reduce((a, p) => a + (p.netPnlPct != null ? p.netPnlPct : (p.pnlPct ?? 0) - estCost), 0) / shownCount
    : null;

  const recentFiltered = [...filteredClosed].reverse().slice(0, 12);

  return (
    <div className="paper-panel">
      <div className="section-subtitle">Paper track record</div>
      {s.legacyPrematureExits > 0 && (
        <div className="validation-note" style={{ marginBottom: '12px' }}>
          Audit note: <strong>{s.legacyPrematureExits}</strong> historical trades exited early on missing chain data before expiry (bug now fixed in <code>track.mjs</code>). Clean stats below exclude them and deduct est. {estCost}% round-trip costs.
        </div>
      )}

      {allClosed.length > 0 && (
        <div className="paper-filter-row" role="group" aria-label="Filter closed paper trades">
          {PAPER_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`period-tab compact ${filter === f.id ? 'active' : ''}`}
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}

      <div className="paper-stats">
        <div className="paper-stat">
          <div className="meta-label">{filter === 'all' ? 'Open / Closed' : 'Shown trades'}</div>
          <div className="mono">
            {filter === 'all' ? `${s.openCount ?? open.length} / ${shownCount}` : `${shownCount} / ${allClosed.length}`}
          </div>
        </div>
        <div className="paper-stat">
          <div className="meta-label">Win rate</div>
          <div className="mono">{winRate != null ? `${winRate.toFixed(1)}%` : '—'}</div>
        </div>
        <div className="paper-stat">
          <div className="meta-label">Avg gross P&amp;L</div>
          <div className={`mono ${avgGross > 0 ? 'positive' : avgGross < 0 ? 'negative' : ''}`}>
            {avgGross != null ? `${avgGross > 0 ? '+' : ''}${avgGross.toFixed(1)}%` : '—'}
          </div>
        </div>
        <div className="paper-stat">
          <div className="meta-label">Avg net (est. {estCost}% cost)</div>
          <div className={`mono ${avgNet > 0 ? 'positive' : avgNet < 0 ? 'negative' : ''}`}>
            {avgNet != null ? `${avgNet > 0 ? '+' : ''}${avgNet.toFixed(1)}%` : '—'}
          </div>
        </div>
      </div>

      {open.length > 0 && (
        <>
          <div className="meta-label" style={{ margin: '12px 0 6px' }}>Open paper positions</div>
          <div className="picks-list">
            {open.map((p, i) => {
              const live = p.lastValue != null ? ((p.lastValue - p.entryCost) / p.entryCost) * 100 : null;
              return (
                <div key={i} className="pick-row" style={{ cursor: 'default' }}>
                  <div className="pick-info">
                    <div className="pick-symbol">{p.underlying} {p.strike}</div>
                    <div className="pick-name-sm">exp {p.expiry} · in {p.entryDate} @ ₹{p.entryCost}</div>
                  </div>
                  <div className="pick-numbers">
                    <div className={`mono ${live > 0 ? 'positive' : live < 0 ? 'negative' : ''}`}>
                      {live != null ? `${live >= 0 ? '+' : ''}${live.toFixed(1)}%` : '—'}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {recentFiltered.length > 0 && (
        <>
          <div className="meta-label" style={{ margin: '12px 0 6px' }}>
            {filter === 'all' ? `Recently closed (showing ${recentFiltered.length} of ${shownCount})` : `Matching trades (showing ${recentFiltered.length} of ${shownCount})`}
          </div>
          <div className="picks-list">
            {recentFiltered.map((p, i) => {
              const net = p.netPnlPct != null ? p.netPnlPct : (p.pnlPct ?? 0) - estCost;
              return (
                <div key={i} className="pick-row" style={{ cursor: 'default' }}>
                  <div className="pick-info">
                    <div className="pick-symbol">{p.underlying} {p.strike}</div>
                    <div className="pick-name-sm">{p.exitReason} · {p.exitDate}</div>
                  </div>
                  <div className="pick-numbers">
                    <div className={`mono ${p.pnlPct > 0 ? 'positive' : 'negative'}`}>
                      {p.pnlPct >= 0 ? '+' : ''}{p.pnlPct?.toFixed(1)}%
                    </div>
                    <div className="card-meta mono">net {net >= 0 ? '+' : ''}{net.toFixed(1)}%</div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {allClosed.length > 0 && recentFiltered.length === 0 && (
        <div className="forecast-note" style={{ marginTop: '8px' }}>No closed trades match this filter.</div>
      )}

      <div className="forecast-note" style={{ marginTop: '12px' }}>
        Paper trades run by a daily GitHub job after close: enters EDGE ≥ 1.3 (max 3/day),
        exits at +50% / −50% / 3 days to expiry. No real money. Updated {s.updated || '—'}.
      </div>
    </div>
  );
}
