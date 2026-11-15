"""Ten pre-specified strategies tested in parallel on REAL daily data (BTC and ETH).

Same protocol as edge_search.py:
  discovery 2015-2020 / holdout 2021-end, 10 bp cost per unit of position change,
  signal at close D earns D -> D+1, on-chain inputs lagged one extra day,
  timing p-value from 5,000 circular shifts of the position series.

New here:
  * runs every (strategy, asset) pair in its own process;
  * Holm correction across the ten holdout p-values per asset (ten tests at once);
  * the holdout was already used for 7 earlier rules, so treat anything short of a
    Holm-adjusted pass as a lead, not a finding.

Textbook parameters only; nothing was tuned on these data.
"""
from __future__ import annotations

import json
import os
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

import edge_search as es

OUT = Path(__file__).parent / "reports"
COLS = ["PriceUSD", "CapMVRVCur", "AdrActCnt", "SplyExNtv", "SplyCur", "volume_reported_spot_usd_1d"]


def load(name: str) -> pd.DataFrame:
    df = pd.read_csv(es.DATA / f"{name}.csv", parse_dates=["time"], low_memory=False).set_index("time")
    df = df[[c for c in COLS if c in df.columns]].apply(pd.to_numeric, errors="coerce")
    return df[df["PriceUSD"].notna()].loc[es.START:]


# ----------------------------------------------------------------- the ten rules
def s01_momentum_ensemble(a, other):
    """Average of 30/60/90/120-day momentum signals (fractional position 0..1)."""
    px = a["PriceUSD"]
    return sum((px.pct_change(n) > 0).astype(float) for n in (30, 60, 90, 120)) / 4


def s02_vol_target_momentum(a, other):
    """30-day momentum, sized to 40% annualized volatility (capped at 1x, no leverage)."""
    px = a["PriceUSD"]
    vol = px.pct_change().rolling(30).std() * np.sqrt(365.25)
    return (px.pct_change(30) > 0).astype(float) * (0.40 / vol).clip(upper=1.0)


def s03_donchian(a, other):
    """Turtle-style breakout: enter on a 55-day closing high, exit on a 20-day closing low."""
    px = a["PriceUSD"]
    hi, lo = px.rolling(55).max(), px.rolling(20).min()
    pos, cur = [], 0.0
    for p, h, l in zip(px.to_numpy(), hi.to_numpy(), lo.to_numpy()):
        if cur == 0.0 and p >= h:
            cur = 1.0
        elif cur == 1.0 and p <= l:
            cur = 0.0
        pos.append(cur)
    return pd.Series(pos, index=px.index)


def s04_golden_cross(a, other):
    """Long when the 50-day average is above the 200-day average."""
    px = a["PriceUSD"]
    return (px.rolling(50).mean() > px.rolling(200).mean()).astype(float)


def s05_mvrv_overheat(a, other):
    """Valuation: stay long unless MVRV is in the top 10% of its trailing 4 years. Lag 1 day."""
    m = a["CapMVRVCur"]
    hot = m > m.rolling(1460, min_periods=365).quantile(0.90)
    return (~hot).astype(float).where(m.notna(), 0.0).shift(1)


def s06_address_growth(a, other):
    """Network growth: long when 30-day average active addresses exceed the 90-day average. Lag 1 day."""
    x = a["AdrActCnt"]
    return (x.rolling(30).mean() > x.rolling(90).mean()).astype(float).shift(1)


def s07_exchange_supply(a, other):
    """Coins leaving exchanges: long when exchange-held supply is lower than 30 days ago. Lag 1 day."""
    x = a["SplyExNtv"]
    return (x.diff(30) < 0).astype(float).where(x.notna(), 0.0).shift(1)


def s08_dip_buy(a, other):
    """Short-term reversal: after a 7-day drop of more than 10%, hold long for 7 days."""
    px = a["PriceUSD"]
    trig = (px.pct_change(7) < -0.10).astype(float)
    return (trig.rolling(7, min_periods=1).max() > 0).astype(float)


def s09_calm_regime(a, other):
    """Volatility compression: long when 10-day realized volatility is below the 60-day level."""
    r = a["PriceUSD"].pct_change()
    return (r.rolling(10).std() < r.rolling(60).std()).astype(float)


def s10_volume_trend(a, other):
    """Volume-confirmed trend: long when price is above its 50-day average AND 30-day spot volume exceeds the 90-day average. Lag 1 day on volume."""
    px, v = a["PriceUSD"], a["volume_reported_spot_usd_1d"]
    vol_up = (v.rolling(30).mean() > v.rolling(90).mean()).shift(1).fillna(False)
    return ((px > px.rolling(50).mean()) & vol_up).astype(float)


RULES = [
    ("S01 momentum ensemble 30-120d", s01_momentum_ensemble),
    ("S02 momentum, 40% vol target", s02_vol_target_momentum),
    ("S03 Donchian 55/20 breakout", s03_donchian),
    ("S04 50/200 golden cross", s04_golden_cross),
    ("S05 MVRV not overheated", s05_mvrv_overheat),
    ("S06 active-address growth", s06_address_growth),
    ("S07 exchange supply falling", s07_exchange_supply),
    ("S08 buy 10% dips, hold 7d", s08_dip_buy),
    ("S09 calm-volatility regime", s09_calm_regime),
    ("S10 trend + rising volume", s10_volume_trend),
]


def run_one(task):
    idx, asset = task
    name, fn = RULES[idx]
    es.RNG = np.random.default_rng(1000 + idx * 10 + (0 if asset == "btc" else 1))  # deterministic per task
    a = load(asset)
    t0 = time.time()
    res = es.evaluate(name, fn(a, None).astype(float), a["PriceUSD"])
    res.update(asset=asset, doc=fn.__doc__, pid=os.getpid(), secs=round(time.time() - t0, 2))
    return res


def holm(pvals: list[float]) -> list[float]:
    order = np.argsort(pvals)
    m, adj, running = len(pvals), [0.0] * len(pvals), 0.0
    for rank, i in enumerate(order):
        running = max(running, min(1.0, (m - rank) * pvals[i]))
        adj[i] = running
    return adj


def main():
    tasks = [(i, a) for a in ("btc", "eth") for i in range(len(RULES))]
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=os.cpu_count()) as ex:
        results = list(ex.map(run_one, tasks))
    wall = time.time() - t0
    report = {"wall_seconds": round(wall, 1), "cpu_seconds": round(sum(r["secs"] for r in results), 1), "workers": os.cpu_count(), "processes_used": len({r["pid"] for r in results}), "assets": {}}
    for asset in ("btc", "eth"):
        rows = [r for r in results if r["asset"] == asset]
        adj = holm([r["OOS"]["p_timing"] for r in rows])
        for r, p in zip(rows, adj):
            r["OOS"]["p_holm"] = p
        report["assets"][asset] = rows
    OUT.mkdir(exist_ok=True)
    (OUT / "strategy_tournament.json").write_text(json.dumps(report, indent=2))

    pct = lambda x: "   n/a" if x is None else f"{x*100:6.1f}%"
    print(f"{len(tasks)} backtests on {report['processes_used']} processes: {wall:.1f}s wall, {report['cpu_seconds']:.1f}s of compute")
    for asset, rows in report["assets"].items():
        bh = rows[0]
        print(f"\n=== {asset.upper()} | buy & hold: IS {pct(bh['IS']['bh_cagr'])} Sharpe {bh['IS']['bh_sharpe']:.2f} | OOS {pct(bh['OOS']['bh_cagr'])} Sharpe {bh['OOS']['bh_sharpe']:.2f} MaxDD {pct(bh['OOS']['bh_max_dd'])}")
        print(f"{'strategy':32s} | {'IS Sh':>5s} {'IS p':>5s} | {'OOS CAGR':>8s} {'Sharpe':>6s} {'MaxDD':>7s} {'expo':>5s} {'tr/yr':>5s} {'p':>6s} {'p Holm':>6s}")
        for r in sorted(rows, key=lambda r: -r["OOS"].get("sharpe", -9)):
            i, o = r["IS"], r["OOS"]
            print(f"{r['rule']:32s} | {i.get('sharpe', 0):5.2f} {i['p_timing']:5.3f} | {pct(o.get('cagr')):>8s} {o.get('sharpe', 0):6.2f} {pct(o.get('max_dd'))} {o['exposure']*100:4.0f}% {o['trades_per_yr']:5.1f} {o['p_timing']:6.3f} {o['p_holm']:6.3f}")


if __name__ == "__main__":
    main()
