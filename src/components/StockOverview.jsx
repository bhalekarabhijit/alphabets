export default function StockOverview({ quote, marketRegime = null, synthetic = false, className = '' }) {
  if (!quote) return null;

  const isPositive = quote.change >= 0;
  const changeClass = isPositive ? 'positive' : 'negative';
  const changeIcon = isPositive ? '▲' : '▼';

  const weekRange = quote.fiftyTwoWeekHigh - quote.fiftyTwoWeekLow;
  const weekPosition = weekRange > 0
    ? ((quote.price - quote.fiftyTwoWeekLow) / weekRange) * 100
    : 50;

  const volumeRatio = quote.avgVolume > 0 ? (quote.volume / quote.avgVolume) * 100 : 0;

  return (
    <div className={`card stock-overview fade-in ${className}`}>
      {synthetic && (
        <div className="synthetic-warning">
          ⚠️ Using estimated data — Yahoo Finance rate-limited. Values may not reflect real market prices.
        </div>
      )}
      <div className="card-header">
        <div className="card-title">Stock Overview</div>
      </div>

      <div className="stock-name">{quote.name}</div>
      <div className="stock-ticker-row">
        <span className="stock-ticker">{quote.symbol}</span>
        <span className="stock-exchange">{quote.exchange} · {quote.currency}</span>
      </div>

      <div className="stock-price-row">
        <span className={`stock-price ${changeClass}`}>
          ₹{quote.price?.toFixed(2)}
        </span>
        <span className={`stock-change ${changeClass}`}>
          {changeIcon} {Math.abs(quote.change)?.toFixed(2)} ({Math.abs(quote.changePercent)?.toFixed(2)}%)
        </span>
      </div>

      <div className="stock-meta-grid">
        <div className="meta-item">
          <div className="meta-label">Market Cap</div>
          <div className="meta-value">{formatLargeNumber(quote.marketCap)}</div>
        </div>
        <div className="meta-item">
          <div className="meta-label">Day Range</div>
          <div className="meta-value">
            ₹{quote.low?.toFixed(2)} – ₹{quote.high?.toFixed(2)}
          </div>
        </div>
        <div className="meta-item">
          <div className="meta-label">Volume</div>
          <div className="meta-value">{formatLargeNumber(quote.volume)}</div>
        </div>
        <div className="meta-item">
          <div className="meta-label">Open</div>
          <div className="meta-value">₹{quote.open?.toFixed(2)}</div>
        </div>
        <div className="meta-item">
          <div className="meta-label">Prev Close</div>
          <div className="meta-value">₹{quote.prevClose?.toFixed(2)}</div>
        </div>
        <div className="meta-item">
          <div className="meta-label">Avg Volume</div>
          <div className="meta-value">{formatLargeNumber(quote.avgVolume)}</div>
        </div>
      </div>

      <div className="week52-gauge">
        <div className="gauge-labels">
          <span className="gauge-low">₹{quote.fiftyTwoWeekLow?.toFixed(2)}</span>
          <span className="gauge-high">₹{quote.fiftyTwoWeekHigh?.toFixed(2)}</span>
        </div>
        <div className="gauge-track">
          <div className="gauge-fill"></div>
          <div className="gauge-marker" style={{ left: `${weekPosition}%` }}></div>
        </div>
      </div>

      <div style={{ marginTop: '12px' }}>
        <div className="meta-label">Volume vs Average</div>
        <div className="volume-indicator">
          <div className="volume-bar-bg">
            <div
              className="volume-bar-fill"
              style={{ width: `${Math.min(volumeRatio, 200) / 2}%` }}
            ></div>
          </div>
          <span className="volume-label">{volumeRatio.toFixed(0)}%</span>
        </div>
      </div>

      {marketRegime && (
        <div className="regime-bar">
          <span className="regime-chip">
            Nifty 50: <strong className={marketRegime.niftyTrend === 'BULLISH' ? 'positive' : marketRegime.niftyTrend === 'BEARISH' ? 'negative' : ''}>
              {marketRegime.niftyPrice?.toLocaleString('en-IN')} ({marketRegime.niftyTrend})
            </strong>
          </span>
          {marketRegime.indiaVix != null && (
            <span className="regime-chip">
              VIX: <strong>{marketRegime.indiaVix.toFixed(1)}</strong>
            </span>
          )}
          {marketRegime.relativeStrength20d != null && (
            <span className="regime-chip">
              20D RS: <strong className={marketRegime.relativeStrength20d >= 0 ? 'positive' : 'negative'}>
                {marketRegime.relativeStrength20d >= 0 ? '+' : ''}{marketRegime.relativeStrength20d.toFixed(1)}%
              </strong>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function formatLargeNumber(num) {
  if (!num) return 'N/A';
  if (num >= 1e12) return '₹' + (num / 1e12).toFixed(2) + 'T';
  if (num >= 1e9) return '₹' + (num / 1e9).toFixed(2) + 'B';
  if (num >= 1e6) return (num / 1e6).toFixed(2) + 'M';
  if (num >= 1e3) return (num / 1e3).toFixed(1) + 'K';
  return num.toLocaleString();
}
