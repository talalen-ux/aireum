import { describe, expect, it } from "vitest";
import type { Candle } from "../turns/core";
import { EDGE_Z, FEATURES, WARMUP, dataset, features, fit, liveFeatures, predict, walkForward } from "./model";
import { TAKER_FEE, accountValue, accrueFunding, close, liquidateIfNeeded, liquidationPrice, maintenanceRatio, maintenanceTotal, marginAvailable, marginUsed, newBook, trade, unrealized } from "./paper";

// deterministic pseudo-random numbers
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function walk(n: number, seed: number, drift = 0): Candle[] {
  const r = rng(seed);
  const out: Candle[] = [];
  let p = 100;
  for (let i = 0; i < n; i++) {
    const o = p;
    p = p * Math.exp(drift + (r() - 0.5) * 0.02);
    out.push({ t: i * 60_000, o, h: Math.max(o, p) * 1.001, l: Math.min(o, p) * 0.999, c: p, v: 100 + r() * 50, n: 10 });
  }
  return out;
}

describe("scalp features", () => {
  it("returns null before the warm-up and one value per feature after", () => {
    const cs = walk(100, 1);
    expect(features(cs, WARMUP - 1)).toBeNull();
    const f = features(cs, WARMUP)!;
    expect(f).toHaveLength(FEATURES.length);
    expect(f.every(Number.isFinite)).toBe(true);
    expect(f[0]).toBeCloseTo(Math.log(cs[WARMUP].c / cs[WARMUP - 1].c), 12);
  });

  it("uses only past candles", () => {
    const cs = walk(120, 2);
    const a = features(cs, 80)!;
    const changed = cs.map((c, i) => (i > 80 ? { ...c, c: c.c * 3, h: c.h * 3, v: c.v * 9 } : c));
    expect(features(changed, 80)).toEqual(a);
  });

  it("labels the next candle's direction and skips flat ones", () => {
    const cs = walk(80, 3);
    cs[60] = { ...cs[60], c: cs[59].c };
    const { X, y } = dataset(cs);
    expect(X.length).toBe(y.length);
    expect(X.length).toBe(80 - 1 - WARMUP - 1);
    expect(y.every((v) => v === 0 || v === 1)).toBe(true);
  });
});

describe("scalp model", () => {
  it("learns a planted rule and the walk-forward test calls it an edge", () => {
    const r = rng(4);
    const X: number[][] = [], y: number[] = [];
    for (let i = 0; i < 3000; i++) {
      const x = Array.from({ length: 9 }, () => r() - 0.5);
      X.push(x);
      y.push(r() < 1 / (1 + Math.exp(-6 * x[0])) ? 1 : 0);
    }
    const out = walkForward(X, y)!;
    expect(out.ev.hitRate).toBeGreaterThan(0.6);
    expect(out.ev.z).toBeGreaterThan(EDGE_Z);
    expect(out.ev.verdict).toBe("edge");
    expect(predict(out.model, [0.4, 0, 0, 0, 0, 0, 0, 0, 0])).toBeGreaterThan(0.6);
  });

  it("calls a pure random walk 'no proven edge'", () => {
    const { X, y } = dataset(walk(3000, 5));
    const out = walkForward(X, y)!;
    expect(out.ev.verdict).toBe("no proven edge");
  });

  it("needs enough rows to test", () => {
    expect(walkForward([[1]], [1])).toBeNull();
  });

  it("keeps a constant feature from breaking the fit", () => {
    const m = fit([[1, 0], [1, 1], [1, 0], [1, 1]], [0, 1, 0, 1]);
    const p = predict(m, [1, 1]);
    expect(Number.isFinite(p)).toBe(true);
    expect(p).toBeGreaterThan(0.5);
  });
});

describe("live features", () => {
  it("closes the forming candle at the live price", () => {
    const cs = walk(100, 6);
    const last = cs[cs.length - 1];
    const f = liveFeatures(cs, last.c * 1.01, last.t + 30_000, 60_000)!;
    expect(f[0]).toBeCloseTo(Math.log((last.c * 1.01) / cs[cs.length - 2].c), 10);
  });

  it("opens a new candle once the interval has passed", () => {
    const cs = walk(100, 7);
    const last = cs[cs.length - 1];
    const f = liveFeatures(cs, last.c * 1.02, last.t + 61_000, 60_000)!;
    expect(f[0]).toBeCloseTo(Math.log(1.02), 10);
  });

  it("rejects a missing price", () => {
    expect(liveFeatures(walk(100, 8), 0, 0, 60_000)).toBeNull();
  });
});

describe("paper book", () => {
  it("averages in on the same side and charges taker fees", () => {
    let b = newBook(10_000);
    b = trade(b, "BTC", "long", 100, 100, 1);
    b = trade(b, "BTC", "long", 100, 200, 2);
    const p = b.positions.BTC;
    expect(p.size).toBeCloseTo(1.5, 12);
    expect(p.entry).toBeCloseTo(200 / 1.5, 9);
    expect(b.fees).toBeCloseTo(200 * TAKER_FEE, 12);
    expect(b.equity).toBeCloseTo(10_000 - 200 * TAKER_FEE, 9);
    expect(unrealized(p, 200)).toBeCloseTo(1.5 * (200 - 200 / 1.5), 9);
  });

  it("realises profit when reducing and closes flat", () => {
    let b = trade(newBook(1000), "ETH", "short", 200, 100, 1); // short 2 @ 100
    b = trade(b, "ETH", "long", 90, 90, 2); // buy back 1 @ 90 → +10
    expect(b.positions.ETH.size).toBeCloseTo(-1, 12);
    expect(b.realized).toBeCloseTo(10, 9);
    b = close(b, "ETH", 110, 3); // buy back 1 @ 110 → −10
    expect(b.positions.ETH).toBeUndefined();
    expect(b.realized).toBeCloseTo(0, 9);
    expect(b.fills).toHaveLength(3);
  });

  it("flips side when an order is bigger than the position", () => {
    let b = trade(newBook(), "SOL", "long", 100, 10, 1); // long 10 @ 10
    b = trade(b, "SOL", "short", 300, 12, 2, 0.4, "5m"); // sell 25 @ 12
    expect(b.realized).toBeCloseTo(20, 9);
    expect(b.positions.SOL.size).toBeCloseTo(-15, 9);
    expect(b.positions.SOL.entry).toBe(12);
    expect(b.fills[0].pUp).toBe(0.4);
    expect(b.fills[0].horizon).toBe("5m");
  });

  it("ignores empty orders", () => {
    const b = newBook();
    expect(trade(b, "BTC", "long", 0, 100, 1)).toBe(b);
    expect(close(b, "BTC", 100, 1)).toBe(b);
  });
});

describe("paper margin", () => {
  const opts = { lev: 10, maxLeverage: 40, prices: { BTC: 100 } };

  it("commits notional / leverage as margin and refuses what the account cannot back", () => {
    let b = trade(newBook(100), "BTC", "long", 500, 100, 1, null, null, opts); // $500 at 10x → $50 margin
    expect(b.positions.BTC.lev).toBe(10);
    expect(b.positions.BTC.mm).toBeCloseTo(1 / 80, 12);
    expect(marginUsed(b)).toBeCloseTo(50, 9);
    expect(marginAvailable(b, { BTC: 100 })).toBeCloseTo(100 - 500 * TAKER_FEE - 50, 9);
    const refused = trade(b, "BTC", "long", 600, 100, 2, null, null, opts); // needs $60, has ~$49.78
    expect(refused.reason).toMatch(/margin/);
    expect(refused.positions.BTC.size).toBeCloseTo(5, 12);
  });

  it("caps leverage at the market maximum", () => {
    const b = trade(newBook(1000), "HYPE", "short", 100, 10, 1, null, null, { lev: 25, maxLeverage: 10 });
    expect(b.positions.HYPE.lev).toBe(10);
    expect(maintenanceRatio(10)).toBe(0.05);
  });

  it("puts the liquidation price where account value meets maintenance", () => {
    const b = trade(newBook(100), "BTC", "long", 1000, 100, 1, null, null, { lev: 10, maxLeverage: 40, fee: 0 });
    const liq = liquidationPrice(b, "BTC", { BTC: 100 })!;
    expect(liq).toBeCloseTo(900 / (10 * (1 - 1 / 80)), 6);
    expect(accountValue(b, { BTC: liq })).toBeCloseTo(maintenanceTotal(b, { BTC: liq }), 6);
    const s = trade(newBook(100), "BTC", "short", 1000, 100, 1, null, null, { lev: 10, maxLeverage: 40, fee: 0 });
    const liqS = liquidationPrice(s, "BTC", { BTC: 100 })!;
    expect(liqS).toBeCloseTo(1100 / (10 * (1 + 1 / 80)), 6);
    expect(liquidationPrice(trade(newBook(10_000), "BTC", "long", 100, 100, 1, null, null, opts), "BTC", { BTC: 100 })).toBeNull();
  });

  it("charges funding to longs when the rate is positive", () => {
    const b = trade(newBook(1000), "ETH", "long", 1000, 100, 1, null, null, { lev: 5, maxLeverage: 25 });
    const after = accrueFunding(b, { ETH: 0.0001 }, { ETH: 100 }, 2); // 1 bp/h for 2 h on $1000
    expect(after.funding).toBeCloseTo(0.2, 9);
    expect(after.equity).toBeCloseTo(b.equity - 0.2, 9);
    const short = accrueFunding(trade(newBook(1000), "ETH", "short", 1000, 100, 1, null, null, { lev: 5, maxLeverage: 25 }), { ETH: 0.0001 }, { ETH: 100 }, 2);
    expect(short.funding).toBeCloseTo(-0.2, 9);
  });

  it("liquidates everything once maintenance is breached", () => {
    const b = trade(newBook(100), "BTC", "long", 1000, 100, 1, null, null, { lev: 10, maxLeverage: 40, fee: 0 });
    expect(liquidateIfNeeded(b, { BTC: 95 }, 2)).toBe(b);
    const gone = liquidateIfNeeded(b, { BTC: 90 }, 2);
    expect(gone.positions.BTC).toBeUndefined();
    expect(gone.liquidations).toBe(1);
    expect(gone.fills[0].kind).toBe("liquidation");
    expect(gone.equity).toBeLessThan(10);
  });
});
