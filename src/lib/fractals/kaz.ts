/**
 * The Kazonomics gold fractal (kazonomics.com, "The Fractal Truth of Markets", 25 Nov 2018): gold's monthly cycle
 * from the Aug-1976 low to the 1999 low, labelled 2..13 at its turning points, laid over BTC's daily path from the
 * Sep-2017 low. It is an ordinal template: what is matched is the order and size of the turning points, not a
 * time-scaled shape (leg by leg the time ratio swings from 0.2 to 1.2 gold-months per BTC-day). Published on
 * 14 Nov 2018 with "13?" as the next label; BTC made that low 31 days later.
 *
 * Research (reports/Fractals.md 4b, 2026-12-15): leg-return correlation 0.99 across the ten legs known at the
 * call, 10 of 11 legs the same sign including the predicted one; the shape correlates 0.70, ranking 63rd of
 * 25,876 gold and index windows (top 0.2%). It is one prediction, with both sets of pins placed by eye for the
 * known legs, so no hit rate attaches to it; a blind shape scan at the call date had 7 of its 20 best matches
 * going down over the same horizon. Today's placement is by counting 20% pivots since the cycle top.
 */
export const KAZ = {
  source: "kazonomics.com/the-fractal-truth-of-markets, published 2018-11-14 (chart), 2018-11-25 (post)",
  /** Gold's turning points, monthly London fix. */
  gold: { 2: "1976-08", 3: "1980-01", 4: "1980-05", 5: "1980-09", 6: "1982-06", 7: "1983-02", 8: "1985-02", 9: "1987-12", 10: "1993-01", 11: "1993-07", 12: "1996-02", 13: "1999-07" } as Record<number, string>,
  /** BTC's turning points in the 2017-18 realisation, daily Bitstamp. */
  btc2018: { 2: "2017-09-14", 3: "2017-12-16", 4: "2017-12-30", 5: "2018-01-06", 6: "2018-02-05", 7: "2018-03-04", 8: "2018-04-06", 9: "2018-05-05", 10: "2018-06-28", 11: "2018-07-24", 12: "2018-09-04", 13: "2018-12-15" } as Record<number, string>,
  /** Leg returns (fraction) from label k-1 to k, gold then BTC 2017-18. */
  legs: { 3: [5.14, 4.94], 4: [-0.24, -0.34], 5: [0.31, 0.36], 6: [-0.53, -0.6], 7: [0.56, 0.67], 8: [-0.39, -0.42], 9: [0.63, 0.48], 10: [-0.32, -0.4], 11: [0.19, 0.44], 12: [0.03, -0.12], 13: [-0.37, -0.57] } as Record<number, [number, number]>,
  /** The current cycle's anchors: label 2 is the bear-market low, label 3 the cycle top; later labels come from the pivots. */
  now: { 2: "2022-11-21", 3: "2025-10-06" },
  pivotPct: 0.2,
  research: {
    date: "2026-12-15",
    legR: 0.99, sameSign: "10 of 11", shapeR: 0.70, shapeRank: 63, windows: 25876,
    call: { date: "2018-11-14", price: 5596, implied: 3537, low: 3180, lowDate: "2018-12-15", days: 31 },
    after13: { gold: "+55% in 5 years, +265% in 10", btc: "+124% in 1 year, +1,422% in 3" },
    blindAtCall: "7 of the 20 best shape matches went down",
    /** Gold's maximum drawdown from its 1980 top, and where the 2018 realisation first reached today's drawdown. */
    goldMaxDd: -0.56, btc2018AtSameDd: "day 106 (label 6)",
  },
};

export interface Pivot { i: number; price: number; kind: "H" | "L" }

/** Turning points of a close series: a new pivot is confirmed once price reverses by `th` from the running extreme. */
export function zigzag(close: ArrayLike<number>, th: number, from = 0): Pivot[] {
  const n = close.length;
  if (n - from < 2) return [];
  const out: Pivot[] = [];
  let ext = from, mode: "up" | "down" | null = null;
  for (let i = from + 1; i < n; i++) {
    const v = close[i], e = close[ext];
    if (mode === null) {
      if (v >= e * (1 + th)) { mode = "up"; ext = i; } else if (v <= e * (1 - th)) { mode = "down"; ext = i; }
      continue;
    }
    if (mode === "up") {
      if (v > e) ext = i;
      else if (v <= e * (1 - th)) { out.push({ i: ext, price: e, kind: "H" }); mode = "down"; ext = i; }
    } else if (v < e) ext = i;
    else if (v >= e * (1 + th)) { out.push({ i: ext, price: e, kind: "L" }); mode = "up"; ext = i; }
  }
  out.push({ i: ext, price: close[ext], kind: mode === "down" ? "L" : "H" }); // the running extreme, not yet confirmed
  return out;
}

/** Piecewise-linear time warp: label k at pin k, fractional between pins; NaN outside. */
export function warp(n: number, pins: { label: number; i: number }[]): Float64Array {
  const x = new Float64Array(n).fill(NaN);
  const p = [...pins].sort((a, b) => a.label - b.label);
  for (let k = 0; k + 1 < p.length; k++) for (let i = Math.max(0, p[k].i); i <= Math.min(n - 1, p[k + 1].i); i++) x[i] = p[k].label + (i - p[k].i) / Math.max(1, p[k + 1].i - p[k].i);
  return x;
}

/** Labels for the current cycle: 2 = low, 3 = top, then each confirmed pivot after the top takes the next label. */
export function placeNow(close: Float64Array, start: string, th = KAZ.pivotPct) {
  const t0 = Date.parse(start), day = (d: string) => Math.round((Date.parse(d) - t0) / 86_400_000);
  const i2 = day(KAZ.now[2]), i3 = day(KAZ.now[3]);
  if (i2 < 0 || i3 >= close.length) return null;
  const piv = zigzag(close, th, i3).filter((p) => p.i > i3);
  const pins = [{ label: 2, i: i2, price: close[i2] }, { label: 3, i: i3, price: close[i3] }, ...piv.map((p, k) => ({ label: 4 + k, i: p.i, price: p.price }))];
  const last = pins[pins.length - 1];
  const legs = pins.slice(1).map((p, k) => p.price / pins[k].price - 1);
  const nextLabel = last.label + (last.i === close.length - 1 ? 0 : 1); // the running extreme is today's label if it is today
  const atLabel = last.label;
  const nextGold = KAZ.legs[atLabel + 1], nextBtc = KAZ.legs[atLabel + 1];
  return { pins, legs, atLabel, nextLabel, templateNext: nextGold ? { gold: nextGold[0], btc2018: nextBtc[1] } : null, fromTop: close[close.length - 1] / close[i3] - 1, daysFromTop: close.length - 1 - i3 };
}
