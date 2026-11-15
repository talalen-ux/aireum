"""Validate the three trend rules, UNCHANGED, on coins never used in any earlier test.

The rules (S01 momentum ensemble, S02 volatility-targeted momentum, S03 Donchian breakout)
were chosen on BTC and ETH. Here they run with identical code and parameters on 22 other
coins from Coin Metrics community data. Nothing is fitted to these coins, so their whole
history is out of sample for the rules.

Outputs per rule:
  * per-coin return, Sharpe and drawdown vs buy and hold;
  * how many coins the rule beat buy and hold on;
  * an equal-weight portfolio (rule applied per coin) vs an equal-weight buy-and-hold basket,
    with a circular-shift timing test that rotates every coin's positions by the same offset
    (keeps the correlation between coins intact).

Costs: 10 bp per unit of position change. Signal at close D earns D -> D+1.
Bias note: the coin list is today's survivors. That flatters buy and hold at least as much as
the rules, but coins that died are absent for both.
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
import strategy_tournament as st

OUT = Path(__file__).parent / "reports"
RULES = {"S01 momentum ensemble": st.s01_momentum_ensemble, "S02 momentum, 40% vol target": st.s02_vol_target_momentum, "S03 Donchian 55/20 breakout": st.s03_donchian}
COST = es.COST
MIN_DAYS = 1500


def load_alt(path: str) -> pd.Series | None:
    d = pd.read_csv(path, parse_dates=["time"], low_memory=False)
    if "PriceUSD" not in d.columns:
        return None
    s = pd.to_numeric(d.set_index("time")["PriceUSD"], errors="coerce").dropna()
    return s if len(s) >= MIN_DAYS else None


def coin_task(path: str):
    px = load_alt(path)
    if px is None:
        return None
    coin = Path(path).stem.replace("alt_", "").upper()
    a = pd.DataFrame({"PriceUSD": px})
    r1 = px.pct_change().shift(-1)
    out = {"coin": coin, "from": str(px.index[0].date()), "to": str(px.index[-1].date()), "rules": {}, "pos": {}, "r1": r1}
    for name, fn in RULES.items():
        pos = fn(a, None).astype(float).fillna(0.0)
        row = {}
        for label, sl in (("all", slice(None, None)), ("2021+", slice("2021-01-01", None))):
            rr = r1.loc[sl].dropna()
            if len(rr) < 365:
                continue
            row[label] = {"strat": es.perf(es.strat_returns(pos.loc[sl], rr)), "hold": es.perf(rr), "exposure": float(pos.reindex(rr.index).mean())}
        out["rules"][name] = row
        out["pos"][name] = pos
    return out


def portfolio(coins: list[dict], rule: str, start: str) -> dict:
    R = pd.DataFrame({c["coin"]: c["r1"] for c in coins}).loc[start:]
    P = pd.DataFrame({c["coin"]: c["pos"][rule] for c in coins}).reindex(R.index).fillna(0.0)
    live = R.notna()
    R0 = R.fillna(0.0)
    w = live.div(live.sum(axis=1).replace(0, np.nan), axis=0).fillna(0.0)  # equal weight across coins trading that day

    def series(Pm: pd.DataFrame) -> pd.Series:
        turn = Pm.diff().abs().fillna(0.0)
        return ((Pm * R0 - turn * COST) * w).sum(axis=1)

    strat, hold = series(P), (R0 * w).sum(axis=1)
    ps, ph = es.perf(strat), es.perf(hold)
    # timing test: rotate all coins' positions by the same offset
    rng = np.random.default_rng(11)
    Pv, Rv, Wv = P.to_numpy(), R0.to_numpy(), w.to_numpy()

    def sharpe(Pm):
        turn = np.abs(np.diff(Pm, axis=0, prepend=Pm[:1]))
        x = ((Pm * Rv - turn * COST) * Wv).sum(axis=1)
        return x.mean() / x.std()

    real = sharpe(Pv)
    offs = rng.integers(30, len(Pv) - 30, size=2000)
    p = (sum(sharpe(np.roll(Pv, int(o), axis=0)) >= real for o in offs) + 1) / 2001
    yearly = pd.DataFrame({"strat": (1 + strat).groupby(strat.index.year).prod() - 1, "hold": (1 + hold).groupby(hold.index.year).prod() - 1}).round(4)
    return {"strat": ps, "hold": ph, "p_timing": float(p), "avg_exposure": float((P * w).sum(axis=1).mean()), "years_beating_hold": int((yearly.strat > yearly.hold).sum()), "years": int(len(yearly)), "yearly": {str(k): v for k, v in yearly.to_dict("index").items()}}


def sign_p(k: int, n: int) -> float:
    from math import comb
    return float(sum(comb(n, i) for i in range(k, n + 1)) / 2 ** n)


def main():
    paths = sorted(glob.glob(str(es.DATA / "alt_*.csv")))
    with ProcessPoolExecutor(max_workers=os.cpu_count()) as ex:
        coins = [c for c in ex.map(coin_task, paths) if c]
    report = {"coins": [c["coin"] for c in coins], "rules": {}}
    pct = lambda x: f"{x*100:7.1f}%"
    print(f"{len(coins)} untouched coins: {', '.join(report['coins'])}\n")
    for rule in RULES:
        blk = {"per_coin": {}, "summary": {}, "portfolio": {}}
        for label in ("all", "2021+"):
            rows = [(c["coin"], c["rules"][rule][label]) for c in coins if label in c["rules"][rule]]
            n = len(rows)
            b_sh = sum(r["strat"]["sharpe"] > r["hold"]["sharpe"] for _, r in rows)
            b_cg = sum(r["strat"]["cagr"] > r["hold"]["cagr"] for _, r in rows)
            b_dd = sum(r["strat"]["max_dd"] > r["hold"]["max_dd"] for _, r in rows)
            blk["summary"][label] = {"coins": n, "beat_sharpe": b_sh, "beat_return": b_cg, "smaller_drawdown": b_dd, "sign_p_sharpe": sign_p(b_sh, n), "sign_p_return": sign_p(b_cg, n),
                                     "median_strat_cagr": float(np.median([r["strat"]["cagr"] for _, r in rows])), "median_hold_cagr": float(np.median([r["hold"]["cagr"] for _, r in rows])),
                                     "median_strat_dd": float(np.median([r["strat"]["max_dd"] for _, r in rows])), "median_hold_dd": float(np.median([r["hold"]["max_dd"] for _, r in rows]))}
            blk["per_coin"][label] = {coin: r for coin, r in rows}
        for start in ("2018-01-01", "2021-01-01"):
            blk["portfolio"][start] = portfolio(coins, rule, start)
        report["rules"][rule] = blk

        print(f"=== {rule}")
        for label, s in blk["summary"].items():
            print(f"  {label:6s} beat hold on Sharpe {s['beat_sharpe']}/{s['coins']} (sign p={s['sign_p_sharpe']:.4f}), on return {s['beat_return']}/{s['coins']} (p={s['sign_p_return']:.4f}), smaller drawdown {s['smaller_drawdown']}/{s['coins']} | median/yr {pct(s['median_strat_cagr'])} vs {pct(s['median_hold_cagr'])} | median DD {pct(s['median_strat_dd'])} vs {pct(s['median_hold_dd'])}")
        for start, p in blk["portfolio"].items():
            print(f"  portfolio from {start[:4]}: {pct(p['strat']['cagr'])}/yr Sharpe {p['strat']['sharpe']:.2f} DD {pct(p['strat']['max_dd'])}  vs hold {pct(p['hold']['cagr'])}/yr Sharpe {p['hold']['sharpe']:.2f} DD {pct(p['hold']['max_dd'])} | timing p={p['p_timing']:.4f} | beat hold in {p['years_beating_hold']}/{p['years']} years | avg invested {p['avg_exposure']*100:.0f}%")
        print()
    y = report["rules"]["S01 momentum ensemble"]["portfolio"]["2018-01-01"]["yearly"]
    print("S01 portfolio by year (strategy vs hold):  " + "  ".join(f"{k}: {v['strat']*100:+.0f}% vs {v['hold']*100:+.0f}%" for k, v in y.items()))
    (OUT / "validate_untouched.json").write_text(json.dumps(report, indent=2, default=float))


if __name__ == "__main__":
    main()
