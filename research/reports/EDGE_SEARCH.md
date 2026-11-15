# Edge search on real daily data (2015 → May 2026)

Reproduce: download the three CSVs listed in `edge_search.py` into `research/data_ext/`, then
`python edge_search.py && python edge_robustness.py`.

Data: Coin Metrics community data (BTC, ETH daily price and on-chain), CBOE VIX daily OHLC.
Design: rules fixed up front; discovery 2015–2020, holdout 2021–2026 (never tuned on); ETH run with identical rules;
10 bp cost per position change; timing p-value from 5,000 circular shifts of the position series.

## Findings

| Hypothesis | Discovery (2015–20) | Holdout (2021–26) | Verdict |
|---|---|---|---|
| VIX 2B top → BTC up | +139 bp next day vs +28 bp base, p = 0.03 | +36 bp vs +9 bp next day (p = 0.26); 5-day +5 bp vs +44 bp base, hit 43% | **Did not survive** |
| VIX 2B bottom → BTC down | no (BTC rose more than usual) | no | **Not supported** |
| VIX below 20d average → long | worse than buy & hold | worse than buy & hold | **No** |
| Exchange net outflow → long | weak | BTC Sharpe 0.82 vs 0.60 (p = 0.06); ETH failed | **Inconsistent**; data is also revised after the fact |
| Momentum, 30d return > 0 → long | Sharpe 1.66 vs 1.39 (p = 0.02) | BTC 0.80 vs 0.60 (p = 0.07); ETH 1.02 vs 0.64 (p = 0.04) | **Held up** |
| Price > 100d average → long | Sharpe 1.60 vs 1.39 (p = 0.04) | BTC 0.88 vs 0.60 (p = 0.07); ETH 0.70 vs 0.64 (p = 0.17) | **Held up on BTC, weak on ETH** |

Momentum robustness (holdout Sharpe, buy & hold = 0.60 BTC / 0.64 ETH): lookbacks of 30–120 days give 0.73–0.86 on BTC
and 0.76–1.02 on ETH. Lookbacks of 10–20 days failed on BTC. Maximum drawdown on BTC fell from −77% to about −48% to −60%.

## Caveats
* Seven rules × two assets were tested; holdout p-values of 0.04–0.15 are suggestive, not proof.
* The momentum benefit is concentrated in avoiding 2022. It badly lagged in 2024 (BTC +37% vs +114%).
* Daily closes only; no intraday, funding or order-book data were available for this test.

## Ten-strategy tournament (run in parallel)

`python strategy_tournament.py` runs 20 backtests (10 rules × BTC, ETH) across 4 processes in about 3 seconds.
Same protocol as above, plus a Holm correction for testing ten rules at once.

Holdout 2021 → May 2026. Buy and hold: BTC 19.5%/yr, Sharpe 0.60, drawdown −77%; ETH 21.8%/yr, Sharpe 0.64, drawdown −79%.

| Strategy | BTC %/yr | BTC Sharpe | BTC drawdown | ETH %/yr | ETH Sharpe | ETH drawdown |
|---|---|---|---|---|---|---|
| S01 momentum ensemble (30–120d) | 28.5 | 0.86 | −52% | 49.0 | 1.01 | −52% |
| S02 momentum, 40% volatility target | 18.9 | 0.75 | −40% | 29.9 | 0.98 | −33% |
| S03 Donchian 55/20 breakout | 22.6 | 0.79 | −32% | 32.7 | 0.85 | −44% |
| S10 trend + rising volume | 18.8 | 0.69 | −41% | 12.9 | 0.50 | −77% |
| S06 active-address growth | 16.5 | 0.58 | −65% | 24.0 | 0.67 | −60% |
| S07 exchange supply falling | 15.3 | 0.57 | −48% | 17.6 | 0.57 | −71% |
| S09 calm-volatility regime | 15.2 | 0.55 | −57% | 36.8 | 0.84 | −55% |
| S04 50/200 golden cross | 13.3 | 0.50 | −56% | 23.8 | 0.66 | −62% |
| S05 MVRV not overheated | 7.5 | 0.40 | −77% | 19.2 | 0.61 | −79% |
| S08 buy 10% dips, hold 7 days | 7.5 | 0.38 | −40% | −8.8 | 0.06 | −71% |

* The three trend-following rules (S01–S03) beat buy and hold on risk-adjusted return on both coins. Nothing else did so consistently.
* After the Holm correction no rule is statistically significant (best adjusted p = 0.47). Unadjusted, the best are p = 0.05 on ETH and 0.08 on BTC.
* On-chain rules (addresses, exchange supply, MVRV) and dip-buying added nothing out of sample.
* This holdout has now been used for 17 rules in total; further tests on it carry less and less weight.

## Validation on 22 untouched coins

`python validate_untouched.py`. The three trend rules run with identical code and parameters on 22 coins that were
never used before (AAVE, ADA, ALGO, BCH, BNB, DASH, DOGE, DOT, EOS, ETC, ICP, LINK, LTC, MKR, NEO, TRX, UNI, XLM, XMR,
XRP, XTZ, ZEC). Equal-weight portfolio, rule applied per coin, 10 bp costs, compared with an equal-weight buy-and-hold basket.

| Portfolio, 2018 → May 2026 | Per year | Sharpe | Worst drawdown | Timing p |
|---|---|---|---|---|
| Buy and hold the 22 coins | 8.5% | 0.52 | −90% | — |
| S03 Donchian 55/20 breakout | 30.8% | 0.93 | −50% | 0.027 |
| S01 momentum ensemble | 22.1% | 0.66 | −70% | 0.111 |
| S02 momentum, 40% vol target | 17.2% | 0.89 | −31% | 0.017 |

* From 2021 only: breakout 31.2%/yr and momentum ensemble 34.4%/yr vs 23.9% for hold; the vol-targeted version 17.1%/yr (lower return, far lower risk).
* Per coin: drawdown was smaller on 21–22 of 22 coins for every rule; return was higher on 13–17 of 22; Sharpe was higher on only 11–14 of 22.
* The rules beat hold in 5 of 9 calendar years. They win by losing far less in bear years (2018: −43% vs −80%; 2022: −35% vs −69%) and they lag in strong bull years (2020: +37% vs +176%).
* Caveats: the coin list is today's survivors; 10 bp may understate costs on smaller coins; daily-close execution; three rules tested here.

## Ten classic technical rules (200-day EMA, Bollinger, Gann, RSI, MACD, 2B)

`python technical_rules.py`. Daily closes only, long or cash, 10 bp costs. Returns per year.
BTC and ETH columns are the 2021 → May 2026 holdout; the basket is 22 other coins, 2018 → May 2026.

| Rule | BTC | ETH | 22-coin basket | Beats holding on |
|---|---|---|---|---|
| Buy and hold | 19.5% | 21.8% | 8.5% | — |
| T06 Gann: long above the 1×2 line | 25.0% | 40.7% | 15.8% | all three |
| T02 Long above the 200-day EMA | 19.9% | 44.8% | 12.2% | all three (BTC barely) |
| T04 Bollinger upper-band breakout | 2.0% | 26.4% | 39.2% | ETH, basket |
| T09 MACD above signal | 14.9% | 15.2% | 39.4% | basket only |
| T05 Bollinger squeeze breakout | −6.8% | −3.6% | 23.2% | basket only |
| T08 RSI below 30, buy | 12.9% | −14.3% | 13.0% | basket only |
| T01 Buy pullbacks to the 200-day EMA | 8.0% | 5.5% | 0.6% | none |
| T07 Gann: buy pullbacks to the 1×2 line | 2.6% | 14.6% | 6.7% | none |
| T03 Bollinger: buy the lower band | 3.6% | −0.1% | −3.7% | none |
| T10 2B bottom, hold 10 days | −4.4% | −4.3% | 4.7% | none |

* Every "buy the dip to a level" rule (EMA pullback, lower Bollinger Band, Gann pullback, 2B bottom) underperformed holding.
  The "stay long while price is above the level" version of the same indicator did better in each case.
* Buying the lower Bollinger Band won 69% of its trades on both BTC and ETH and still lost to holding: wins averaged about +1%, the worst trades were −24% and −30%.
* Gann note: the first version used 1 ATR per day for the 1×1 and almost never traded, so the two Gann rules were re-specified
  with the 1×1 drawn from the major swing low through the following swing high. That is one revision after seeing a result.
* Drawdowns stayed large for the winners (−53% to −70% on BTC and ETH).
