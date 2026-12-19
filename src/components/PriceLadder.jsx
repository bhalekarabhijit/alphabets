import { formatINR } from '../utils/format';

/**
 * Horizontal visual price ladder showing Stop Loss <- Entry -> Target,
 * upside/downside percentages, and computed Risk/Reward ratio.
 */
export default function PriceLadder({ entry, target, stop, riskReward = null }) {
  if (!entry || !target || !stop) return null;

  const lo = Math.min(entry, target, stop);
  const hi = Math.max(entry, target, stop);
  const span = hi - lo || 1;
  const pct = (v) => `${Math.max(0, Math.min(100, ((v - lo) / span) * 100)).toFixed(1)}%`;

  const upsidePct = ((target - entry) / entry) * 100;
  const downsidePct = ((stop - entry) / entry) * 100;
  const computedRr = riskReward != null
    ? riskReward
    : (Math.abs(entry - stop) > 0 ? Math.abs(target - entry) / Math.abs(entry - stop) : null);

  return (
    <div className="price-ladder">
      <div className="ladder-labels mono">
        <span className="negative">Stop {downsidePct >= 0 ? '+' : ''}{downsidePct.toFixed(1)}%</span>
        {computedRr != null && <span className="card-meta">R:R {Number(computedRr).toFixed(2)}:1</span>}
        <span className="positive">Target {upsidePct >= 0 ? '+' : ''}{upsidePct.toFixed(1)}%</span>
      </div>
      <div className="ladder-track">
        <div
          className="ladder-zone-loss"
          style={{
            left: pct(Math.min(stop, entry)),
            width: `${(Math.abs(entry - stop) / span * 100).toFixed(1)}%`,
          }}
        />
        <div
          className="ladder-zone-gain"
          style={{
            left: pct(Math.min(entry, target)),
            width: `${(Math.abs(target - entry) / span * 100).toFixed(1)}%`,
          }}
        />
        <div className="ladder-pin stop" style={{ left: pct(stop) }} title={`Stop ${formatINR(stop)}`} />
        <div className="ladder-pin entry" style={{ left: pct(entry) }} title={`Entry ${formatINR(entry)}`} />
        <div className="ladder-pin target" style={{ left: pct(target) }} title={`Target ${formatINR(target)}`} />
      </div>
      <div className="ladder-prices mono">
        <span>{formatINR(stop, 0)}</span>
        <span>{formatINR(entry, 0)}</span>
        <span>{formatINR(target, 0)}</span>
      </div>
    </div>
  );
}
