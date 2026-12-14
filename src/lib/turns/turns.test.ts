import { describe, expect, it } from "vitest";
import { adjustSplits, baselines, computeSignals, divergence, parseCandles, polyfit, rsi, score, streak, toWeekly, verdict, type Candle } from "./core";

const DAY = 86_400_000;
const T0 = Date.UTC(2024, 0, 4); // a Thursday: Hyperliquid's week boundary
const series = (closes: number[], vol = 1000): Candle[] =>
  closes.map((c, i) => ({ t: T0 + i * DAY, o: i ? closes[i - 1] : c, h: Math.max(c, i ? closes[i - 1] : c) * 1.001, l: Math.min(c, i ? closes[i - 1] : c) * 0.999, c, v: vol, n: 10 }));

describe("indicators", () => {
  it("matches the textbook Wilder RSI example", () => {
    // Wilder's / StockCharts' classic 14-period example: 70.53 there with rounded averages, 70.46 exact
    const px = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.00, 46.03, 46.41, 46.22, 45.64];
    const r = rsi(px);
    expect(r[13]).toBeNaN();
    expect(r[14]).toBeCloseTo(70.46, 2);
    expect(r[19]).toBeCloseTo(57.92, 0);
  });

  it("counts streaks from the end", () => {
    expect(streak([1, 2, 3, 4])).toBe(3);
    expect(streak([5, 4, 3, 4, 3, 2, 1])).toBe(-3);
  });

  it("fits polynomials and reports R²", () => {
    const y = Array.from({ length: 50 }, (_, i) => 2 + 0.5 * i + 0.01 * i * i);
    const q = polyfit(y, 2);
    expect(q.coef[0]).toBeCloseTo(0.01, 8);
    expect(q.coef[1]).toBeCloseTo(0.5, 6);
    expect(q.r2).toBeCloseTo(1, 10);
    expect(polyfit(y, 1).r2).toBeLessThan(1);
  });

  it("finds bullish and bearish RSI divergences", () => {
    // sharp fall to a low, bounce, then a slow drift to a marginally lower low: price lower, RSI higher
    const c = [...Array.from({ length: 80 }, (_, i) => 100 - i), ...Array.from({ length: 20 }, (_, i) => 21 + i), ...Array.from({ length: 40 }, (_, i) => 40 - i * 0.5)];
    expect(divergence(c, rsi(c), 20, 120, "bull")).toBe(true);
    const up = c.map((x) => 200 - x);
    expect(divergence(up, rsi(up), 20, 120, "bear")).toBe(true);
    expect(divergence([1, 2, 3], rsi([1, 2, 3]), 20, 120, "bull")).toBeNull();
  });

  it("builds weekly candles on Thursday boundaries", () => {
    const w = toWeekly(series([1, 2, 3, 4, 5, 6, 7, 8, 9]));
    expect(w).toHaveLength(2);
    expect(w[0].c).toBe(7);
    expect(w[0].h).toBeCloseTo(7.007, 3);
    expect(w[1].o).toBe(7);
  });
});

describe("splits", () => {
  it("back-adjusts an overnight 8-for-1 split", () => {
    const cs = series([800, 760, 755.16]);
    cs.push({ t: cs[2].t + DAY, o: 94.4, h: 95, l: 92, c: 92.58, v: 8000, n: 5 });
    const { candles, splits } = adjustSplits(cs);
    expect(splits).toEqual([{ date: new Date(cs[3].t).toISOString().slice(0, 10), ratio: 8 }]);
    expect(candles[0].c).toBeCloseTo(100, 6);
    expect(candles[0].v).toBe(8000);
    expect(candles[3].c).toBe(92.58);
  });

  it("back-adjusts a split inside one candle (Kioxia, 3-for-1)", () => {
    const cs = series([358.48, 357]);
    cs.push({ t: cs[1].t + DAY, o: 356.5, h: 356.53, l: 109.8, c: 114.12, v: 100, n: 5 });
    const { candles, splits } = adjustSplits(cs);
    expect(splits[0].ratio).toBe(3);
    expect(candles[1].c).toBeCloseTo(119, 6);
    expect(candles[2].o).toBeCloseTo(118.83, 2);
    expect(candles[2].h).toBeCloseTo(118.84, 2);
  });

  it("leaves ordinary moves alone", () => {
    expect(adjustSplits(series([100, 60, 30, 35])).splits).toEqual([]); // includes a −50% day inside one candle
  });

  it("parses candleSnapshot rows", () => {
    expect(parseCandles([{ t: 2, o: "1", h: "2", l: "0.5", c: "1.5", v: "10", n: 3 }, { t: 1, o: "x" }])).toEqual([{ t: 2, o: 1, h: 2, l: 0.5, c: 1.5, v: 10, n: 3 }]);
  });
});

describe("scoring", () => {
  // two years up to 200, then a crash to 60: a crypto bottom setup
  const crash = [...Array.from({ length: 500 }, (_, i) => 50 + i * 0.3), ...Array.from({ length: 120 }, (_, i) => 200 - i * (140 / 119))];
  const fund = (aprPct: number) => Array.from({ length: 720 }, (_, i) => ({ time: T0 + i * 3600e3, rate: aprPct / 876000 }));

  it("flags a crypto crash as bottom setups and nothing at the top", () => {
    const s = computeSignals(series(crash), fund(-30), false)!;
    expect(s.ddAth).toBeLessThan(-65);
    const { top, bottom } = score(s, "crypto", 10.95);
    const hits = bottom.filter((c) => c.hit).map((c) => c.id);
    expect(hits).toEqual(expect.arrayContaining(["dd", "ma200", "funding", "z", "streak"]));
    expect(top.filter((c) => c.hit)).toEqual([]);
    expect(verdict(bottom)).toBe("setup only");
  });

  it("arms a bottom when capitulation volume lands on the setups", () => {
    const cs = series(crash);
    cs[cs.length - 1].v = 10_000; // 10× volume on a down day
    const s = computeSignals(cs, fund(-30), false)!;
    const { bottom } = score(s, "crypto", 10.95);
    expect(bottom.find((c) => c.id === "capitulation")?.hit).toBe(true);
    expect(verdict(bottom)).toBe("armed");
  });

  it("uses tighter thresholds for stocks than crypto", () => {
    const fall = [...Array.from({ length: 300 }, () => 100), ...Array.from({ length: 60 }, (_, i) => 100 - i * 0.5)]; // −30%
    const s = computeSignals(series(fall), fund(5.5), true)!;
    expect(score(s, "tradfi", 5.5).bottom.find((c) => c.id === "dd")?.hit).toBe(true);
    expect(score(s, "crypto", 10.95).bottom.find((c) => c.id === "dd")?.hit).toBe(false);
  });

  it("flags a parabolic run as a top setup", () => {
    const run = [...Array.from({ length: 300 }, (_, i) => 100 + i * 0.05), ...Array.from({ length: 120 }, (_, i) => 115 * Math.exp(0.0002 * i * i))];
    const s = computeSignals(series(run), fund(40), false)!;
    const ids = score(s, "crypto", 10.95).top.filter((c) => c.hit).map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["ma200", "parabolic", "funding", "z"]));
  });

  it("marks missing data as null, not false", () => {
    const s = computeSignals(series(Array.from({ length: 30 }, (_, i) => 10 + i)), [], false)!;
    const { bottom } = score(s, "crypto", 10.95);
    expect(bottom.find((c) => c.id === "ma200")?.hit).toBeNull();
    expect(bottom.find((c) => c.id === "funding")?.hit).toBeNull();
    expect(computeSignals(series([1, 2, 3]), [], false)).toBeNull();
  });

  it("takes dex funding baselines, falling back to the median", () => {
    expect(baselines([{ dex: "io", f30: 9 }, { dex: "io", f30: 14 }, { dex: "io", f30: 11 }, { dex: "xyz", f30: 99 }])).toEqual({ "": 10.95, xyz: 5.5, io: 11 });
  });
});
