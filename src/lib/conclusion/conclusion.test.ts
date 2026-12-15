import { describe, expect, it } from "vitest";
import { asText, BASE_APR, compose, leverageState, supertrend, type DailyBar } from "./core";

const DAY = 86_400_000;
function series(closes: number[]): DailyBar[] {
  return closes.map((c, i) => ({ t: i * DAY, o: c, h: c * 1.01, l: c * 0.99, c }));
}

describe("supertrend", () => {
  it("reads an uptrend that turns down and counts days from the flip", () => {
    const up = Array.from({ length: 40 }, (_, i) => 100 + i);
    const down = Array.from({ length: 20 }, (_, i) => 139 - 3 * (i + 1));
    const t = supertrend(series([...up, ...down]))!;
    expect(t.dir).toBe("down");
    expect(t.day).toBeGreaterThan(5);
    expect(t.day).toBeLessThan(20);
    expect(t.flipLevel).toBeGreaterThan(series(down).at(-1)!.c);
  });
  it("needs more than the ATR period", () => {
    expect(supertrend(series([1, 2, 3]))).toBeNull();
  });
});

describe("leverage state", () => {
  it("calls a flush when OI fell since the turn and funding sits at its default", () => {
    expect(leverageState({ fundingApr: BASE_APR - 1, oiChg24h: 0.4, oiChgTrend: -40 })).toBe("flushed");
  });
  it("does not call a flush while longs still pay a premium", () => {
    expect(leverageState({ fundingApr: BASE_APR + 8, oiChg24h: 0.4, oiChgTrend: -40 })).toBe("neutral");
  });
  it("flags shorts crowding on deep negative funding with OI rising", () => {
    expect(leverageState({ fundingApr: -15, oiChg24h: 3, oiChgTrend: -10 })).toBe("shorts crowding");
  });
  it("flags building and unwinding on 24h OI moves", () => {
    expect(leverageState({ fundingApr: BASE_APR, oiChg24h: 6, oiChgTrend: 0 })).toBe("building");
    expect(leverageState({ fundingApr: BASE_APR, oiChg24h: -6, oiChgTrend: 0 })).toBe("unwinding");
  });
});

describe("compose", () => {
  it("writes the headline, sentence and three bullets", () => {
    const c = compose({
      coin: "BTC",
      price: 45_693,
      trend: { dir: "down", day: 25, since: 0, flipLevel: 54_000, closeAtFlip: 80_000 },
      fundingApr: 0.2,
      fundingApr14d: 25,
      oiUsd: 10.33e9,
      oiChg24h: 0.4,
      oiChgTrend: -35,
    });
    expect(c.headline).toBe("BTC Downtrend (Day 25): Leverage Flushed Out");
    expect(c.sentence).toMatch(/^Sellers still control the daily trend, while speculative excess has cleared/);
    expect(c.bullets.map((b) => b.label)).toEqual(["BTC Price", "Funding Rate", "Futures Open Interest"]);
    expect(c.bullets[1].value).toBe("Reset near 0% (+0.2% APR)");
    expect(c.bullets[1].note).toBe("crowded longs cleared");
    expect(c.bullets[2].value).toBe("$10.33B");
    expect(asText(c)).toContain("• Futures Open Interest: $10.33B (+0.4% in 24h · -35% since the trend turned)");
  });
});
