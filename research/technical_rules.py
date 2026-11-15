"""Ten classic technical-analysis rules on REAL daily closes: 200-day EMA, Bollinger Bands,
Gann fan, RSI, MACD, 2B. Tested on BTC, ETH and an equal-weight basket of 22 other coins.

Daily CLOSES only (the dataset has no intraday highs/lows), so a "touch" is a close near a level.
Protocol as in edge_search.py: 10 bp per unit of position change; signal at close D earns D -> D+1;
BTC/ETH split into 2015-2020 and 2021-2026; timing p-value by circular shifts. Long or cash, no leverage.
Parameters are the textbook defaults, fixed before running.
"""
from __future__ import annotations

import glob
import json
import os
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

import edge_search as es

OUT = Path(__file__).parent / "reports"
COST = es.COST


def ema(s: pd.Series, n: int) -> pd.Series:
    return s.ewm(span=n, adjust=False, min_periods=n).mean()


def atr_close(px: pd.Series, n=14) -> pd.Series:
    """Close-to-close range proxy for ATR (no highs/lows available)."""
    return px.diff().abs().rolling(n).mean()


def state_machine(px: pd.Series, enter: pd.Series, exit_: pd.Series, max_hold: int | None = None, stop_pct: float | None = None) -> pd.Series:
    """Long from an `enter` day until `exit_`, a stop below entry, or max_hold days."""
    e, x, p = enter.fillna(False).to_numpy(), exit_.fillna(False).to_numpy(), px.to_numpy()
    pos = np.zeros(len(p))
    inpos, entry, held = False, 0.0, 0
    for i in range(len(p)):
        if inpos:
            held += 1
            if x[i] or (max_hold is not None and held >= max_hold) or (stop_pct is not None and p[i] < entry * (1 - stop_pct)):
                inpos = False
        if not inpos and e[i]:
            inpos, entry, held = True, p[i], 0
        pos[i] = 1.0 if inpos else 0.0
    return pd.Series(pos, index=px.index)


# ----------------------------------------------------------------- 200-day EMA
def t01_ema200_touch(px):
    """Buy every time price pulls back to the 200-day EMA from above (close within 3% above it, having been >10% above in the prior 60 days). Hold 30 days; stop 8% below entry."""
    e = ema(px, 200)
    dist = px / e - 1
    enter = (dist >= 0) & (dist <= 0.03) & (dist.rolling(60).max().shift(1) > 0.10)
    return state_machine(px, enter, pd.Series(False, index=px.index), max_hold=30, stop_pct=0.08)


def t02_ema200_trend(px):
    """Long whenever the close is above the 200-day EMA, cash below."""
    return (px > ema(px, 200)).astype(float)


# ----------------------------------------------------------------- Bollinger Bands (20, 2)
def bands(px, n=20, k=2.0):
    mid = px.rolling(n).mean()
    sd = px.rolling(n).std(ddof=0)
    return mid, mid + k * sd, mid - k * sd


def t03_bb_reversion(px):
    """Buy when the close falls below the lower Bollinger Band; sell when it returns to the middle band."""
    mid, up, lo = bands(px)
    return state_machine(px, px < lo, px >= mid)


def t04_bb_breakout(px):
    """Buy when the close breaks above the upper Bollinger Band; sell when it falls back to the middle band."""
    mid, up, lo = bands(px)
    return state_machine(px, px > up, px <= mid)


def t05_bb_squeeze(px):
    """Bollinger squeeze: band width in the lowest 20% of the last 120 days, then a close above the upper band. Sell at the middle band."""
    mid, up, lo = bands(px)
    width = (up - lo) / mid
    squeezed = (width <= width.rolling(120).quantile(0.20)).rolling(10).max().astype(bool)
    return state_machine(px, squeezed & (px > up), px <= mid)


# ----------------------------------------------------------------- Gann fan (point-in-time)
def gann_lines(px: pd.Series, k=5, lookback=150):
    """Fan levels each day from the lowest CONFIRMED swing low of the last `lookback` days.
    Scale comes from the chart: the 1x1 runs from that low through the highest confirmed swing high
    after it (pivot-to-pivot), so there is no free scale parameter. 1x2 and 1x4 rise at 1/2 and 1/4
    of that slope. Pivots at day i are only usable from day i+k.
    (A first version used 1 ATR per day for the 1x1; price was almost never above it, so it never traded.)"""
    p = px.to_numpy()
    n = len(p)
    lows = [i for i in range(k, n - k) if p[i] < p[i - k:i].min() and p[i] <= p[i + 1:i + k + 1].min()]
    highs = [i for i in range(k, n - k) if p[i] > p[i - k:i].max() and p[i] >= p[i + 1:i + k + 1].max()]
    one, half, quarter = (np.full(n, np.nan) for _ in range(3))
    for t in range(n):
        cl = [i for i in lows if t - lookback <= i and i + k <= t]
        if not cl:
            continue
        lo = min(cl, key=lambda i: p[i])
        ch = [i for i in highs if i > lo and i + k <= t]
        if not ch:
            continue
        hi = max(ch, key=lambda i: p[i])
        slope = (p[hi] - p[lo]) / (hi - lo)
        if slope <= 0:
            continue
        dt = t - lo
        one[t], half[t], quarter[t] = p[lo] + slope * dt, p[lo] + slope * dt / 2, p[lo] + slope * dt / 4
    f = lambda v: pd.Series(v, index=px.index)
    return f(one), f(half), f(quarter)


def t06_gann_above_1x2(px):
    """Gann fan: long while the close is above the rising 1x2 line (half the slope of the first rally leg from the last major swing low); cash below."""
    _, half, _ = gann_lines(px)
    return (px > half).astype(float).where(half.notna(), 0.0)


def t07_gann_1x2_bounce(px):
    """Gann fan: buy a pullback to the 1x2 line (close within 3% above it, having been more than 10% above in the prior 30 days). Sell on a close below the 1x4 line or after 30 days."""
    _, half, quarter = gann_lines(px)
    dist = px / half - 1
    enter = (dist >= 0) & (dist <= 0.03) & (dist.rolling(30).max().shift(1) > 0.10)
    return state_machine(px, enter, px < quarter, max_hold=30)


# ----------------------------------------------------------------- RSI, MACD, 2B
def t08_rsi_oversold(px, n=14):
    """Buy when RSI(14) drops below 30; sell when it recovers above 50."""
    d = px.diff()
    up = d.clip(lower=0).ewm(alpha=1 / n, adjust=False, min_periods=n).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False, min_periods=n).mean()
    rsi = 100 - 100 / (1 + up / dn)
    return state_machine(px, rsi < 30, rsi > 50)


def t09_macd(px):
    """Long while MACD(12, 26) is above its 9-day signal line."""
    macd = ema(px, 12) - ema(px, 26)
    return (macd > macd.ewm(span=9, adjust=False, min_periods=9).mean()).astype(float)


def t10_2b_bottom(px):
    """2B bottom on closes: price closes below the last confirmed swing low, then closes back above it within 3 days. Hold 10 days."""
    c = px.to_numpy()
    sig = es.detect_2b(c, c, c, k=3, window=3, min_pen_atr=0.1, lookback=60)
    enter = pd.Series(False, index=px.index)
    idx = [j for kind, j in sig if kind == "bottom"]
    enter.iloc[idx] = True
    return state_machine(px, enter, pd.Series(False, index=px.index), max_hold=10)


RULES = [
    ("T01 buy 200-EMA pullbacks", t01_ema200_touch),
    ("T02 long above 200-EMA", t02_ema200_trend),
    ("T03 Bollinger: buy lower band", t03_bb_reversion),
    ("T04 Bollinger: upper-band breakout", t04_bb_breakout),
    ("T05 Bollinger squeeze breakout", t05_bb_squeeze),
    ("T06 Gann: long above 1x2 line", t06_gann_above_1x2),
    ("T07 Gann: buy 1x2 pullbacks", t07_gann_1x2_bounce),
    ("T08 RSI < 30 buy", t08_rsi_oversold),
    ("T09 MACD above signal", t09_macd),
    ("T10 2B bottom, hold 10d", t10_2b_bottom),
]


def trades(pos: pd.Series, px: pd.Series, sl: slice) -> dict:
    """Per-trade stats: one trade = one continuous stretch in the market."""
    p = pos.loc[sl]
    r1 = px.pct_change().shift(-1).loc[sl].fillna(0.0)
    grp = (p != p.shift()).cumsum()[p > 0]
    if grp.empty:
        return {"n": 0}
    rets = ((1 + r1[p > 0]).groupby(grp).prod() - 1) - 2 * COST
    return {"n": int(len(rets)), "win_rate": float((rets > 0).mean()), "avg": float(rets.mean()), "median": float(rets.median()), "worst": float(rets.min()), "avg_days": float(p[p > 0].groupby(grp).size().mean())}


def load_px(path: str) -> pd.Series:
    d = pd.read_csv(path, parse_dates=["time"], low_memory=False)
    if "PriceUSD" not in d.columns:  # a few files carry only a week of reference rates
        return pd.Series(dtype=float)
    return pd.to_numeric(d.set_index("time")["PriceUSD"], errors="coerce").dropna()


def coin_task(path: str):
    name = Path(path).stem.replace("alt_", "").upper()
    px = load_px(path)
    if len(px) < 1500:
        return None
    main = name in ("BTC", "ETH")
    if main:
        px = px.loc[es.START:]
    es.RNG = np.random.default_rng(abs(hash(name)) % 2**31)
    out = {"coin": name, "main": main, "pos": {}, "r1": px.pct_change().shift(-1), "eval": {}, "trades": {}}
    for label, fn in RULES:
        pos = fn(px).astype(float).fillna(0.0)
        out["pos"][label] = pos
        if main:
            out["eval"][label] = es.evaluate(label, pos, px)
            out["trades"][label] = {"IS": trades(pos, px, slice(es.START, "2020-12-31")), "OOS": trades(pos, px, slice(es.SPLIT, None))}
    return out


def basket(coins, rule, start="2018-01-01"):
    R = pd.DataFrame({c["coin"]: c["r1"] for c in coins}).loc[start:]
    P = pd.DataFrame({c["coin"]: c["pos"][rule] for c in coins}).reindex(R.index).fillna(0.0)
    live = R.notna()
    R0 = R.fillna(0.0)
    w = live.div(live.sum(axis=1).replace(0, np.nan), axis=0).fillna(0.0)
    Pv, Rv, Wv = P.to_numpy(), R0.to_numpy(), w.to_numpy()

    def ser(Pm):
        turn = np.abs(np.diff(Pm, axis=0, prepend=Pm[:1]))
        return ((Pm * Rv - turn * COST) * Wv).sum(axis=1)

    x = ser(Pv)
    strat, hold = es.perf(pd.Series(x, index=R.index)), es.perf(pd.Series((Rv * Wv).sum(axis=1), index=R.index))
    rng = np.random.default_rng(5)
    real = x.mean() / x.std() if x.std() > 0 else -9
    ge = 0
    for o in rng.integers(30, len(Pv) - 30, size=1000):
        y = ser(np.roll(Pv, int(o), axis=0))
        ge += (y.mean() / y.std() if y.std() > 0 else -9) >= real
    return {"strat": strat, "hold": hold, "p_timing": float((ge + 1) / 1001), "invested": float((Pv * Wv).sum(axis=1).mean())}


def main():
    paths = [str(es.DATA / "btc.csv"), str(es.DATA / "eth.csv")] + sorted(glob.glob(str(es.DATA / "alt_*.csv")))
    with ProcessPoolExecutor(max_workers=os.cpu_count()) as ex:
        coins = [c for c in ex.map(coin_task, paths) if c]
    mains = {c["coin"]: c for c in coins if c["main"]}
    alts = [c for c in coins if not c["main"]]
    report = {"rules": {}, "alts": [c["coin"] for c in alts]}
    pct = lambda v: "   n/a" if v is None else f"{v*100:6.1f}%"
    for coin in ("BTC", "ETH"):
        e0 = mains[coin]["eval"][RULES[0][0]]
        print(f"\n=== {coin} | buy & hold 2015-20: {pct(e0['IS']['bh_cagr'])}/yr | 2021-26: {pct(e0['OOS']['bh_cagr'])}/yr, Sharpe {e0['OOS']['bh_sharpe']:.2f}, drawdown {pct(e0['OOS']['bh_max_dd'])}")
        print(f"{'rule':34s} | 15-20 %/yr Sh | 21-26 %/yr  Sharpe  MaxDD  in-mkt  p   | trades win%  avg/trade worst")
        for label, _ in RULES:
            e, t = mains[coin]["eval"][label], mains[coin]["trades"][label]["OOS"]
            i, o = e["IS"], e["OOS"]
            tr = f"{t['n']:4d}  {t['win_rate']*100:4.0f}%  {t['avg']*100:+6.1f}%  {t['worst']*100:+6.1f}%" if t["n"] else "   0"
            print(f"{label:34s} | {pct(i.get('cagr'))} {i.get('sharpe', 0):5.2f} | {pct(o.get('cagr'))}  {o.get('sharpe', 0):5.2f} {pct(o.get('max_dd'))} {o['exposure']*100:5.0f}% {o['p_timing']:.3f} | {tr}")
    print(f"\n=== Basket of {len(alts)} other coins, 2018 -> 2026 (equal weight)")
    for label, fn in RULES:
        b = basket(alts, label)
        report["rules"][label] = {"doc": fn.__doc__, "BTC": {"eval": mains["BTC"]["eval"][label], "trades": mains["BTC"]["trades"][label]}, "ETH": {"eval": mains["ETH"]["eval"][label], "trades": mains["ETH"]["trades"][label]}, "basket": b}
        print(f"{label:34s} | {pct(b['strat']['cagr'])}/yr Sharpe {b['strat']['sharpe']:.2f} DD {pct(b['strat']['max_dd'])} invested {b['invested']*100:3.0f}% p={b['p_timing']:.3f}   (hold: {pct(b['hold']['cagr'])}/yr Sharpe {b['hold']['sharpe']:.2f} DD {pct(b['hold']['max_dd'])})")
    (OUT / "technical_rules.json").write_text(json.dumps(report, indent=2, default=float))


if __name__ == "__main__":
    main()
