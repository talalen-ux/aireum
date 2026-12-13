import { describe, expect, it } from "vitest";
import { defcon, pairStats, parseBinanceDaily, parseFredCsv, parseLlamaStable, relativeValue, staleAt, upTo, type DailyRow, type Markets } from "./core";

const DAY = 86_400_000;
const date = (i: number) => new Date(Date.UTC(2024, 0, 1) + i * DAY).toISOString().slice(0, 10);
const series = (n: number, f: (i: number) => number): DailyRow[] => Array.from({ length: n }, (_, i) => [date(i), f(i)]);
const mk = (bars: DailyRow[]) => ({ label: "", group: "", unit: "", source: "", url: "", candles: false, bars });

describe("defcon", () => {
  it("is null when inputs are too short", () => {
    expect(defcon({ VIX: mk(series(59, () => 20)), SP500: mk(series(30, () => 1)), DGS10: mk(series(30, () => 4)) }, null)).toBeNull();
  });

  it("counts the three stress conditions", () => {
    // VIX rising: latest is the 252-window max → percentile 100. SPX down 5% over 20 obs. 10Y +40bp.
    const m: Markets = {
      VIX: mk(series(300, (i) => 10 + i * 0.1)),
      SP500: mk(series(40, (i) => (i < 19 ? 100 : i === 19 ? 100 : 95))),
      DGS10: mk(series(40, (i) => (i < 20 ? 4.0 : 4.4))),
    };
    const d = defcon(m, null)!;
    expect(d.vixPct).toBe(100);
    expect(d.equityPct).toBeCloseTo(-5, 10);
    expect(d.rateBps).toBeCloseTo(40, 10);
    expect(d.flags).toEqual([true, true, true]);
    expect(d.level).toBe(4);
  });

  it("uses only rows on or before the as-of date", () => {
    const m: Markets = { VIX: mk(series(300, (i) => (i < 200 ? 30 - i * 0.1 : 50))), SP500: mk(series(300, () => 100)), DGS10: mk(series(300, () => 4)) };
    expect(defcon(m, date(150))!.vixPct).toBeLessThan(5); // falling VIX: latest is the window low
    expect(defcon(m, date(150))!.vixDate).toBe(date(150));
    expect(defcon(m, null)!.flags[0]).toBe(true);
  });
});

describe("pairStats", () => {
  it("aligns on matching dates and reports percentile, z and move", () => {
    const a = series(100, (i) => 100 + i), b: DailyRow[] = series(100, () => 50).filter((_, i) => i % 2 === 0);
    const p = pairStats({ A: mk(a), B: mk(b) }, "A", "B", null)!;
    expect(p.n).toBe(50);
    expect(p.percentile).toBe(100);
    expect(p.ratio).toBeCloseTo((100 + 98) / 50, 12);
    expect(p.move20Pct).toBeCloseTo(100 * (198 / 158 - 1), 10);
    expect(p.rho).toBeNull(); // B is constant
  });

  it("is null for identical legs or fewer than 25 matches", () => {
    const a = series(24, (i) => 1 + i);
    expect(pairStats({ A: mk(a), B: mk(a) }, "A", "A", null)).toBeNull();
    expect(pairStats({ A: mk(a), B: mk(a) }, "A", "B", null)).toBeNull();
  });

  it("is perfectly correlated for proportional series", () => {
    const a = series(60, (i) => 100 * Math.exp(0.01 * Math.sin(i))), b = series(60, (i) => 50 * Math.exp(0.01 * Math.sin(i)));
    expect(pairStats({ A: mk(a), B: mk(b) }, "A", "B", null)!.rho).toBeCloseTo(1, 10);
  });

  it("caps the window at 252 matches and ranks the universe lowest first", () => {
    const m: Markets = { ETHUSDT: mk(series(400, (i) => 1000 - i)), BTCUSDT: mk(series(400, () => 100)), LTCUSDT: mk(series(400, (i) => 50 + i)) };
    const rv = relativeValue(m, null);
    expect(rv.map((p) => `${p.a}/${p.b}`)).toEqual(["ETHUSDT/BTCUSDT", "LTCUSDT/BTCUSDT", "LTCUSDT/ETHUSDT"]);
    expect(rv[0].n).toBe(252);
  });
});

describe("as-of helpers", () => {
  it("cuts rows and flags stale markets", () => {
    const m = mk(series(10, (i) => i));
    expect(upTo(m, date(3)).length).toBe(4);
    expect(staleAt(m, date(9))).toBe(false);
    expect(staleAt(m, date(20))).toBe(true);
  });
});

describe("parsers", () => {
  it("reads FRED csv in both header styles and skips missing values", () => {
    expect(parseFredCsv("observation_date,SP500\n2024-01-03,4704.81\n2024-01-02,4742.83\n2024-01-01,\n")).toEqual([["2024-01-02", 4742.83], ["2024-01-03", 4704.81]]);
    expect(parseFredCsv("DATE,DGS10\r\n2024-01-01,.\r\n2024-01-02,3.95")).toEqual([["2024-01-02", 3.95]]);
  });

  it("keeps only closed, valid Binance daily bars", () => {
    const t = Date.UTC(2024, 0, 1);
    const k = (o: number, h: number, l: number, c: number, i = 0) => [t + i * DAY, String(o), String(h), String(l), String(c), "1", t + (i + 1) * DAY - 1];
    const rows = parseBinanceDaily([k(10, 12, 9, 11), k(10, 9, 8, 11, 1), k(11, 13, 10, 12, 2)], t + 2.5 * DAY);
    expect(rows).toEqual([["2024-01-01", 10, 12, 9, 11]]); // bar 1 invalid (high < close), bar 2 still open
  });

  it("reads DefiLlama stablecoin totals in USD bn", () => {
    expect(parseLlamaStable([{ date: "1704067200", totalCirculatingUSD: { peggedUSD: 130e9 } }, { date: "x" }])).toEqual([["2024-01-01", 130]]);
  });
});
