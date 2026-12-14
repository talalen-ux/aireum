import { describe, expect, it } from "vitest";
import type { Candle } from "../turns/core";
import { advanceDonchian, dailyNotional, DONCHIAN, donchianState, exitDue, FLUSH, flushLevel, hlTick, hlTickDown, settle, slippageBps, tally, type FlushFill } from "./flush";

const bar = (t: number, c: number, v = 1000): Candle => ({ t, o: c, h: c * 1.001, l: c * 0.999, c, v, n: 1 });

describe("Hyperliquid tick rounding", () => {
  it("keeps 5 significant figures and rounds down", () => {
    expect(hlTickDown(46645.678, 5)).toBe(46645);
    expect(hlTickDown(0.0035715, 0)).toBe(0.003571);
    expect(hlTickDown(2.3456789, 1)).toBe(2.3456);
  });
  it("caps decimals at 6 minus szDecimals", () => {
    expect(hlTickDown(0.123456789, 2)).toBe(0.1234); // 4 decimals allowed, 5 sig figs would give 0.12345
    expect(hlTick(0.123456789, 2)).toBe(1e-4);
    expect(hlTick(46645, 5)).toBe(1);
  });
});

describe("flush bid level", () => {
  it("rests 3% under the close ten minutes ago, tick-rounded down, when calm", () => {
    const closes = Array.from({ length: 45 }, (_, i) => 100 + i * 0.01); // gently rising
    const lv = flushLevel(closes, 1)!;
    expect(lv.ref).toBe(closes[45 - FLUSH.lookback]);
    expect(lv.level).toBe(hlTickDown(lv.ref * 0.97, 1));
    expect(lv.level).toBeLessThan(lv.ref * 0.97 + 1e-9);
    expect(lv.calm).toBe(true);
  });
  it("needs forty closes", () => {
    expect(flushLevel(Array(39).fill(100), 1)).toBeNull();
    expect(flushLevel(Array(40).fill(100), 1)).not.toBeNull();
  });
  it("is blocked when a 10-minute drop of 150 bps or more sits in the last 30 minutes", () => {
    const closes = Array(45).fill(100);
    for (let i = 25; i < 45; i++) closes[i] = 98; // 2% drop at minute 25, inside the calm window
    const lv = flushLevel(closes, 1)!;
    expect(lv.calm).toBe(false);
    expect(lv.worst10).toBeLessThan(FLUSH.calmBps);
    const old = Array(45).fill(100);
    for (let i = 0; i < 5; i++) old[i] = 102; // the drop is out of reach of every 10-minute return in the window
    expect(flushLevel(old, 1)!.calm).toBe(true);
    const edge = Array(45).fill(100);
    for (let i = 0; i < 6; i++) edge[i] = 102; // close[15] / close[5] is the first return the window sees
    expect(flushLevel(edge, 1)!.calm).toBe(false);
  });
});

describe("liquidity gate", () => {
  it("averages notional over the trailing 30 days excluding today", () => {
    const day = 86_400_000, now = 100 * day + 3 * 3_600_000;
    const cs: Candle[] = [];
    for (let d = 60; d < 100; d++) for (let k = 0; k < 6; k++) cs.push(bar(d * day + k * 4 * 3_600_000, 2, 1_000_000)); // $2M per candle, $12M per day
    cs.push(bar(100 * day, 2, 1e9)); // today, must be ignored
    expect(dailyNotional(cs, now)).toBeCloseTo(12e6, 0);
    expect(dailyNotional(cs.slice(0, 6 * 5), now)).toBeNull(); // too few days
  });
});

describe("fill settlement and tally", () => {
  const fill = (coin: string, ts: number, level: number, rate = 0): FlushFill => ({ coin, minute: Math.floor(ts / 60_000) * 60_000, ts, level, low: level, through: true, fundingRate: rate, exitDue: exitDue(Math.floor(ts / 60_000) * 60_000) });
  it("exits at the open of the 61st minute after the fill minute", () => {
    expect(exitDue(600_000)).toBe(600_000 + 61 * 60_000);
  });
  it("charges maker in, taker plus slippage out, and funding at hour marks", () => {
    const f = settle(fill("SOL", 3_600_000 * 10 + 30_000, 100, 0.0001), 101, 3_600_000 * 11 + 10_000);
    expect(f.grossBps).toBeCloseTo(1e4 * Math.log(1.01), 6);
    expect(f.costBps).toBe(1.5 + 4.5 + slippageBps("SOL"));
    expect(f.fundingBps).toBeCloseTo(1, 9); // one hour mark crossed at 0.01%/h
    expect(f.netBps).toBeCloseTo(f.grossBps! - 9 - 1, 9);
    expect(slippageBps("CRV")).toBe(5);
  });
  it("tallies mean, hit rate and both t-stats over settled fills only", () => {
    const fs = [settle(fill("A", 1e9, 100), 101, 1e9 + 3.7e6), settle(fill("B", 1e9 + 1e6, 100), 99.5, 1e9 + 4.7e6), settle(fill("C", 1e9 + 2 * 86_400_000, 100), 102, 1e9 + 2 * 86_400_000 + 3.7e6), fill("D", 1e9 + 3 * 86_400_000, 100)];
    const t = tally(fs);
    expect(t.n).toBe(3);
    expect(t.days).toBe(2);
    expect(t.hit).toBeCloseTo(2 / 3, 9);
    expect(t.mean).toBeCloseTo(fs.slice(0, 3).reduce((a, f) => a + f.netBps!, 0) / 3, 9);
    expect(Number.isFinite(t.tTrade) && Number.isFinite(t.tDay)).toBe(true);
    expect(tally([]).n).toBe(0);
  });
});

describe("low-vol Donchian 4h", () => {
  const H = 4 * 3_600_000;
  function series(n: number, seed: number, volLate: number): Candle[] {
    let s = seed >>> 0, p = 100;
    const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const out: Candle[] = [];
    for (let i = 0; i < n; i++) { const vol = i > n - 200 ? volLate : 0.02; p *= Math.exp((r() - 0.5) * vol); out.push(bar(i * H, p)); }
    return out;
  }
  it("is armed only in the bottom third of the year's 30-day vol", () => {
    const quiet = donchianState(series(3000, 7, 0.002))!;
    expect(quiet.rvRank).toBeLessThan(DONCHIAN.cut);
    expect(quiet.lowVol).toBe(true);
    const loud = donchianState(series(3000, 7, 0.06))!;
    expect(loud.lowVol).toBe(false);
    expect(loud.signal).toBe(0);
  });
  it("signals a long on a close above the prior 30-bar high when armed", () => {
    const cs = series(3000, 9, 0.002);
    const last = cs[cs.length - 1];
    const hi = Math.max(...cs.slice(-31, -1).map((c) => c.h));
    cs[cs.length - 1] = { ...last, c: hi * 1.01, h: hi * 1.011 };
    const st = donchianState(cs)!;
    expect(st.high).toBeCloseTo(hi, 9);
    expect(st.signal).toBe(1);
    expect(donchianState(cs.slice(0, 500))).toBeNull(); // not enough history to rank
  });
  it("exits a paper trade on the 1-ATR stop or after 18 bars, at the next open", () => {
    const cs = Array.from({ length: 40 }, (_, i) => bar(i * H, 100));
    const open = { coin: "BTC", side: 1 as const, signalT: 0, entryT: H, entry: 100, atr: 0.01 };
    const timed = advanceDonchian(open, cs);
    expect(timed.reason).toBe("time");
    expect(timed.exitT).toBe(H + DONCHIAN.holdBars * H);
    expect(timed.netBps).toBeCloseTo(-11, 9);
    const crash = cs.map((c, i) => (i === 5 ? { ...c, c: 98 } : c));
    const stopped = advanceDonchian(open, crash);
    expect(stopped.reason).toBe("stop");
    expect(stopped.exitT).toBe(6 * H);
    expect(advanceDonchian(open, cs.slice(0, 10)).exitT).toBeUndefined(); // still running
  });
});
