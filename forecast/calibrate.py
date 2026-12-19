"""
TimesFM calibration: did old forecasts come true?

Reads forecast/archive/YYYY-MM-DD-<universe>.json snapshots, and for each
snapshot old enough that its 20-trading-day horizon has fully elapsed,
compares against actual closes (yfinance) and scores:
  - coverage: % of tickers whose realized 20d close landed inside [p10, p90]
  - sign_accuracy: % where sign(p50 - last) matched sign(actual - last)
  - mae_pct: mean |p50 - actual| / actual
Writes forecast/calibration.json (committed). Needs only yfinance/pandas/
numpy — no torch, runs in ~1 minute.

Run weekly (calibrate.yml) or locally: python forecast/calibrate.py
"""

import glob
import json
import os
import re
import sys
import traceback
from datetime import datetime, timezone

import numpy as np
import pandas as pd
import yfinance as yf

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
ARCHIVE = os.path.join(OUT_DIR, "archive")
HORIZON = 20


def extract_series(df: pd.DataFrame, col: str, ticker: str | None = None, multi: bool = False) -> pd.Series:
    """Safely extract a 1D Series for `col` across yfinance single/MultiIndex frames and 1-row results."""
    data = df[ticker][col] if (multi and ticker is not None) else df[col]
    if isinstance(data, pd.DataFrame):
        data = data.iloc[:, 0]
    if not isinstance(data, pd.Series):
        data = pd.Series([data], index=df.index[:1])
    return data.dropna()


def download_closes_batched(tickers: list[str], chunk_size: int = 50) -> dict[str, pd.Series]:
    """Download 3mo daily closes for arbitrarily many tickers without silent truncation."""
    out: dict[str, pd.Series] = {}
    for i in range(0, len(tickers), chunk_size):
        chunk = tickers[i:i + chunk_size]
        if not chunk:
            continue
        df = yf.download(
            " ".join(chunk), period="3mo", interval="1d",
            progress=False, auto_adjust=True, group_by="ticker",
        )
        if df is None or df.empty:
            continue
        multi = len(chunk) > 1
        for t in chunk:
            try:
                s = extract_series(df, "Close", t, multi=multi)
                try:
                    s.index = s.index.tz_localize(None)
                except (TypeError, AttributeError):
                    pass
                if len(s) > 0:
                    out[t] = s
            except Exception:
                continue
    return out


def main() -> int:
    files = sorted(glob.glob(os.path.join(ARCHIVE, "*.json")))
    if not files:
        write_out({}, 0, 0)
        print("No archived forecasts yet — nothing to evaluate.")
        return 0

    today = pd.Timestamp.now(tz="UTC")
    results: dict = {}
    conformal_ratios: list[float] = []
    evaluated = pending = 0

    for path in files:
        m = re.match(r"(\d{4}-\d{2}-\d{2})-(.+)\.json", os.path.basename(path))
        if not m:
            continue
        date_s, universe = m.groups()
        try:
            snap = json.load(open(path))
        except Exception:
            continue
        forecasts = snap.get("forecasts", {})
        if not forecasts:
            continue

        # Horizon elapsed? Last forecast date + 20 trading days <= today.
        try:
            last_fc_date = pd.Timestamp(max(f["dates"][-1] for f in forecasts.values()
                                            if f.get("dates")))
        except Exception:
            continue
        if last_fc_date.tzinfo is None:
            last_fc_date = last_fc_date.tz_localize("UTC")
        # 28 calendar days safely covers 20 trading days.
        if (today - last_fc_date).days < 28:
            pending += 1
            continue

        # Evaluate this snapshot (chunked so universes >50 aren't silently capped).
        tickers = [f["ticker"] for f in forecasts.values() if f.get("ticker")]
        try:
            closes_map = download_closes_batched(tickers)
        except Exception as e:
            print(f"  ⚠️ download failed for {date_s}-{universe}: {e}")
            pending += 1
            continue

        n = in_band = sign_ok = 0
        mae_sum = 0.0
        zero_drift_mae_sum = 0.0
        for sym, f in forecasts.items():
            try:
                closes = closes_map.get(f["ticker"])
                if closes is None or closes.empty:
                    continue
                target_day = f["dates"][-1]
                actual = closes.asof(pd.Timestamp(target_day))
                if actual is None or pd.isna(actual):
                    continue
                actual = float(actual)
                lo = float(f["p10"][-1])
                hi = float(f["p90"][-1])
                pred = float(f["p50"][-1])
                last = float(f["last_close"])
                if actual <= 0 or last <= 0:
                    continue
                n += 1
                if lo <= actual <= hi:
                    in_band += 1
                if (pred - last) * (actual - last) > 0:
                    sign_ok += 1
                mae_sum += abs(pred - actual) / actual * 100
                zero_drift_mae_sum += abs(last - actual) / actual * 100
                half_band = (hi - lo) / 2.0
                if half_band > 1e-6:
                    conformal_ratios.append(abs(actual - pred) / half_band)
            except Exception:
                continue

        if n == 0:
            pending += 1
            continue
        evaluated += 1
        key = f"{date_s}-{universe}"
        results[key] = {
            "universe": universe,
            "snapshot_date": date_s,
            "evaluated_at": today.isoformat(),
            "n": n,
            "coverage_pct": round(in_band / n * 100, 1),
            "sign_accuracy_pct": round(sign_ok / n * 100, 1),
            "mae_pct": round(mae_sum / n, 2),
            "zero_drift_mae_pct": round(zero_drift_mae_sum / n, 2),
        }
        print(f"  {key}: n={n} coverage={results[key]['coverage_pct']}% "
              f"sign={results[key]['sign_accuracy_pct']}% mae={results[key]['mae_pct']}% "
              f"(naive mae={results[key]['zero_drift_mae_pct']}%)")

    # Split-conformal scale factor: 80th percentile of |actual - p50| / half_band
    # restores empirical p10–p90 coverage toward the target 80%.
    rec_scale = None
    if len(conformal_ratios) >= 20:
        raw_scale = float(np.quantile(conformal_ratios, 0.80))
        rec_scale = round(max(0.8, min(1.8, raw_scale)), 2)

    ai_summary, ai_results = evaluate_ai_decisions(today)
    write_out(results, evaluated, pending, ai_summary, ai_results, rec_scale)
    print(f"✅ {evaluated} snapshots evaluated, {pending} pending (horizon not elapsed).")
    if rec_scale is not None:
        print(f"📐 Recommended conformal band scale for 80% coverage: {rec_scale}x")
    if ai_summary["evaluated"]:
        print(f"🤖 AI picks: {ai_summary['evaluated']} graded ({ai_summary['invalid_entries']} invalid skipped), "
              f"win rate={ai_summary['win_rate_pct']}%, avg={ai_summary['avg_return_pct']}%")
    return 0


def evaluate_ai_decisions(today: pd.Timestamp):
    """Grade logged AI daily picks from forecast/ai-decisions.json over 20 trading days."""
    path = os.path.join(OUT_DIR, "ai-decisions.json")
    summary = {
        "evaluated": 0,
        "invalid_entries": 0,
        "target_hits": 0,
        "stop_hits": 0,
        "win_rate_pct": 0.0,
        "avg_return_pct": 0.0,
    }
    if not os.path.exists(path):
        return summary, []

    try:
        decisions = json.load(open(path))
    except Exception:
        return summary, []
    if not isinstance(decisions, list) or not decisions:
        return summary, []

    graded = []
    returns = []
    for item in decisions:
        ticker = item.get("ticker")
        date_s = item.get("date")
        entry = item.get("entry")
        target = item.get("target")
        stop = item.get("stop")
        if not (ticker and date_s and entry and target and stop):
            continue
        start_dt = pd.Timestamp(date_s)
        if start_dt.tzinfo is None:
            start_dt = start_dt.tz_localize("UTC")
        if (today - start_dt).days < 28:
            graded.append({**item, "outcome": "PENDING", "return_pct": None})
            continue

        try:
            end_dt = start_dt + pd.Timedelta(days=34)
            df = yf.download(ticker, start=start_dt.strftime("%Y-%m-%d"), end=end_dt.strftime("%Y-%m-%d"),
                             progress=False, auto_adjust=True)
            if df is None or df.empty:
                graded.append({**item, "outcome": "NO_DATA", "return_pct": None})
                continue
            highs = extract_series(df, "High")
            lows = extract_series(df, "Low")
            closes = extract_series(df, "Close")
            try:
                highs.index = highs.index.tz_localize(None)
                lows.index = lows.index.tz_localize(None)
                closes.index = closes.index.tz_localize(None)
            except (TypeError, AttributeError):
                pass

            # Grade strictly AFTER entry date (no same-bar look-ahead bias).
            entry_day = start_dt.tz_localize(None).normalize()
            closes = closes[closes.index > entry_day]
            highs = highs[highs.index > entry_day]
            lows = lows[lows.index > entry_day]
            if len(closes) < 2:
                graded.append({**item, "outcome": "NO_DATA", "return_pct": None})
                continue

            # Guard against hallucinated prices logged before server-side validation
            # (e.g. BPCL logged at ₹2477 vs ₹305, MARUTI at ₹2530 vs ₹13,750).
            first_close = float(closes.iloc[0])
            entry_f = float(entry)
            if first_close > 0 and abs(entry_f - first_close) / first_close > 0.25:
                summary["invalid_entries"] += 1
                graded.append({
                    **item,
                    "outcome": "INVALID_ENTRY",
                    "return_pct": None,
                    "market_close_ref": round(first_close, 2),
                })
                continue

            # Cap horizon to 20 trading sessions.
            closes = closes.iloc[:HORIZON]
            highs = highs.iloc[:HORIZON]
            lows = lows.iloc[:HORIZON]

            outcome = "EXPIRED"
            ret_pct = (float(closes.iloc[-1]) - entry_f) / entry_f * 100
            for idx in range(len(closes)):
                hi = float(highs.iloc[idx]) if idx < len(highs) else float(closes.iloc[idx])
                lo = float(lows.iloc[idx]) if idx < len(lows) else float(closes.iloc[idx])
                # Conservative ordering: if both stop and target hit same bar, stop wins.
                if lo <= float(stop):
                    outcome = "STOP_HIT"
                    ret_pct = (float(stop) - entry_f) / entry_f * 100
                    break
                if hi >= float(target):
                    outcome = "TARGET_HIT"
                    ret_pct = (float(target) - entry_f) / entry_f * 100
                    break

            summary["evaluated"] += 1
            if outcome == "TARGET_HIT":
                summary["target_hits"] += 1
            elif outcome == "STOP_HIT":
                summary["stop_hits"] += 1
            returns.append(ret_pct)
            graded.append({**item, "outcome": outcome, "return_pct": round(ret_pct, 2)})
        except Exception:
            graded.append({**item, "outcome": "ERROR", "return_pct": None})

    if summary["evaluated"] > 0:
        wins = sum(1 for r in returns if r > 0)
        summary["win_rate_pct"] = round(wins / summary["evaluated"] * 100, 1)
        summary["avg_return_pct"] = round(sum(returns) / len(returns), 2)

    return summary, graded


def write_out(results, evaluated, pending, ai_summary=None, ai_results=None, recommended_band_scale=None):
    vals = list(results.values())
    avg_cov = round(sum(v["coverage_pct"] for v in vals) / len(vals), 1) if vals else None
    avg_sign = round(sum(v["sign_accuracy_pct"] for v in vals) / len(vals), 1) if vals else None
    avg_mae = round(sum(v["mae_pct"] for v in vals) / len(vals), 2) if vals else None
    naive_vals = [v["zero_drift_mae_pct"] for v in vals if "zero_drift_mae_pct" in v]
    avg_naive_mae = round(sum(naive_vals) / len(naive_vals), 2) if naive_vals else None

    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "horizon_days": HORIZON,
        "snapshots_evaluated": evaluated,
        "snapshots_pending": pending,
        "summary": {
            "avg_coverage_pct": avg_cov,
            "target_coverage_pct": 80.0,
            "avg_sign_accuracy_pct": avg_sign,
            "baseline_sign_accuracy_pct": 50.0,
            "avg_mae_pct": avg_mae,
            "avg_zero_drift_mae_pct": avg_naive_mae,
        },
        "results": results,
    }
    if recommended_band_scale is not None:
        payload["recommended_band_scale"] = recommended_band_scale
    if ai_summary is not None:
        payload["ai_summary"] = ai_summary
    if ai_results is not None:
        payload["ai_results"] = ai_results
    with open(os.path.join(OUT_DIR, "calibration.json"), "w") as f:
        json.dump(payload, f, indent=2)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        traceback.print_exc()
        sys.exit(1)
