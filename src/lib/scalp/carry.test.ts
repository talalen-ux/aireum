import { describe, expect, it } from "vitest";
import { accrueFunding, annualise, basisBps, CARRY, carryPerDayBps, carrySignal, carryTally, closePosition, openPosition, sideCostBps, spotTwin } from "./carry";

const H = 3_600_000;
const rates = (ann: number, n = 72) => Array.from({ length: n }, () => ann / 24 / 365);

describe("carry signal", () => {
  it("needs the full 72-hour window", () => {
    expect(carrySignal(rates(1, 71), false)).toBeNull();
    expect(carrySignal(rates(1, 72), false)?.prints).toBe(72);
  });
  it("uses only the last 72 prints", () => {
    const s = carrySignal([...rates(-5, 50), ...rates(1, 72)], false)!;
    expect(s.meanAnn).toBeCloseTo(1, 6);
  });
  it("enters above 50% a year and not below", () => {
    expect(carrySignal(rates(0.51), false)?.state).toBe("enter");
    expect(carrySignal(rates(0.49), false)?.state).toBe("off");
    expect(carrySignal(rates(-2), false)?.state).toBe("off"); // the mirror trade is not run
  });
  it("holds until the mean drops under 10%", () => {
    expect(carrySignal(rates(0.2), true)?.state).toBe("hold");
    expect(carrySignal(rates(0.09), true)?.state).toBe("exit");
  });
  it("annualises hourly prints", () => {
    expect(annualise(0.0000125)).toBeCloseTo(0.1095, 4);
    expect(carryPerDayBps(0.5)).toBeCloseTo(6.85, 2); // half the gross is the perp
  });
});

describe("spot twins", () => {
  it("maps Hyperliquid spot base tokens to perps", () => {
    expect(spotTwin("HYPE")).toBe("HYPE");
    expect(spotTwin("PURR")).toBe("PURR");
    expect(spotTwin("UBTC")).toBe("BTC");
    expect(spotTwin("USOL")).toBe("SOL");
    expect(spotTwin("UFART")).toBe("FARTCOIN");
    expect(spotTwin("HXMR")).toBe("XMR");
    expect(spotTwin("USDC")).toBeNull();
    expect(spotTwin("WOW")).toBeNull();
    expect(spotTwin("U")).toBeNull();
  });
});

describe("paper position", () => {
  it("credits funding to the short and charges negative prints", () => {
    const p = openPosition("XMR", "cex-spot", 0, 100, 100, 0.6);
    const q = accrueFunding(accrueFunding(p, 0.0001, H), -0.00005, 2 * H);
    expect(q.prints).toBe(2);
    expect(q.fundingBps).toBeCloseTo(0.5 - 0.25, 9);
    expect(accrueFunding(q, 1, 2 * H)).toBe(q); // the same print twice is not credited twice
  });
  it("is hedged: a parallel move in perp and spot nets to zero, a premium move is the basis", () => {
    const p = openPosition("SOL", "hl-spot", 0, 200, 200, 0.6);
    expect(basisBps(p, 220, 220)).toBeCloseTo(0, 9);
    expect(basisBps(p, 202, 200)).toBeCloseTo(-50, 6); // perp premium up 1% costs the short half of it on gross
    expect(basisBps(p, 200, 202)).toBeCloseTo(50, 6);
  });
  it("charges taker on both legs, in and out, per $1 gross", () => {
    expect(sideCostBps("BTC", "cex-spot")).toBeCloseTo(0.5 * (4.5 + 1) + 0.5 * (10 + 1), 9);
    expect(sideCostBps("SOL", "hl-spot")).toBeCloseTo(0.5 * (4.5 + 3) + 0.5 * (7 + 3), 9);
    const p = accrueFunding(openPosition("SOL", "hl-spot", 0, 200, 200, 0.6), 0.0002, H);
    const c = closePosition(p, 2 * H, 200, 200);
    expect(c.costBps).toBeCloseTo(2 * sideCostBps("SOL", "hl-spot"), 9);
    expect(c.netBps).toBeCloseTo(1 - c.costBps, 9);
  });
  it("tallies per active week with overlapping positions sharing the gross", () => {
    const a = { ...closePosition(accrueFunding(openPosition("A", "cex-spot", 0, 1, 1, 0.6), 0.0002, H), 7 * 24 * H, 1, 1) };
    const b = { ...closePosition(accrueFunding(openPosition("B", "cex-spot", 0, 1, 1, 0.6), 0.0002, H), 7 * 24 * H, 1, 1) };
    const t = carryTally([a, b], 8 * 24 * H);
    expect(t.episodes).toBe(2);
    expect(t.closed).toBe(2);
    expect(t.activeWeeks).toBe(1);
    expect(t.bpsPerActiveWeek).toBeCloseTo((a.netBps! + b.netBps!) / 2, 6); // two positions open: each hour's net is per $1 gross
    expect(t.totalBps).toBeCloseTo(a.netBps! + b.netBps!, 6);
  });
  it("keeps the holdout figures the card quotes", () => {
    expect(CARRY.holdout.cex.verdict).toBe("PASS on paper");
    expect(CARRY.holdout.cex.t).toBeGreaterThan(CARRY.holdout.bar);
    expect(CARRY.holdout.pit.verdict).toBe("PAPER ONLY");
    expect(CARRY.holdout.pit.bpsWeek).toBeLessThan(CARRY.holdout.cex.bpsWeek); // re-costing only ever took from it
    expect(CARRY.holdout.liq.t).toBeGreaterThan(CARRY.holdout.bar);
    expect(CARRY.holdout.hl.verdict).toBe("FAILED");
    expect(CARRY.maxPositions).toBeGreaterThan(0);
    expect(CARRY.stopMove).toBeGreaterThan(0);
  });
});
