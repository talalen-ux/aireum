import { describe, expect, it } from "vitest";
import { dayOf, hlName, parseIndex, replayTally, shortNetBps, stageOf, UNLOCK } from "./core";

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 15, 12);
const day = (k: number) => dayOf(now) + k * DAY;
const proto = (slug: string, symbol: string, circ: number, cliffs: [number, number, string?][], price = 2) => ({
  protocolSlug: slug, name: slug, circSupply: circ, mcap: circ * price, tokenPrice: [{ symbol, price }],
  events: cliffs.map(([k, amt, kind]) => ({ timestamp: day(k) / 1000, unlockType: "cliff", noOfTokens: [amt], kind: kind ?? "scheduled" })),
  unlockEvents: cliffs.map(([k, amt]) => ({ timestamp: day(k) / 1000, cliffAllocations: [{ recipient: "Team", amount: amt }] })),
});

describe("unlock rule", () => {
  it("keeps cliffs of 0.5%+ of circulating supply and sums same-day cliffs", () => {
    const ev = parseIndex([proto("a", "AAA", 1000, [[10, 3], [10, 3], [20, 1]])], now);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ symbol: "AAA", tokens: 6, share: 0.006, usd: 12, isolated: true, recipients: ["Team"] });
    expect(ev[0].t).toBe(day(10));
  });
  it("flags an event as not isolated when another 0.25%+ cliff sits within 14 days", () => {
    const ev = parseIndex([proto("b", "BBB", 1000, [[10, 10], [20, 3]])], now);
    expect(ev.map((e) => [e.share, e.isolated])).toEqual([[0.01, false]]);
    const far = parseIndex([proto("c", "CCC", 1000, [[10, 10], [30, 3]])], now);
    expect(far[0].isolated).toBe(true);
  });
  it("ignores linear events, protocols without a symbol, and days outside the window", () => {
    const linear = { ...proto("d", "DDD", 1000, [[5, 100]]), events: [{ timestamp: day(5) / 1000, unlockType: "linear", noOfTokens: [100] }] };
    expect(parseIndex([linear], now)).toHaveLength(0);
    expect(parseIndex([{ ...proto("e", "EEE", 1000, [[5, 100]]), tokenPrice: [] }], now)).toHaveLength(0);
    expect(parseIndex([proto("f", "FFF", 1000, [[90, 100], [-90, 100]])], now, 60, 60)).toHaveLength(0);
    expect(parseIndex([proto("g", "GGG", 1000, [[59, 100], [-59, 100]])], now, 60, 60)).toHaveLength(2);
  });
  it("stages: watch before T-5, open inside the window, done after", () => {
    expect(stageOf({ t: day(9) }, now).stage).toBe("watch");
    expect(stageOf({ t: day(9) }, now).daysToEntry).toBeCloseTo(3.5);
    expect(stageOf({ t: day(3) }, now).stage).toBe("open");
    expect(stageOf({ t: day(0) }, now).stage).toBe("done");
    expect(stageOf({ t: day(5) }, day(0)).stage).toBe("open");
  });
  it("maps symbols to Hyperliquid names, k-prefixed when needed", () => {
    const u = new Set(["ENA", "kPEPE"]);
    expect(hlName("ENA", u)).toBe("ENA"); expect(hlName("PEPE", u)).toBe("kPEPE"); expect(hlName("XYZ", u)).toBeNull();
  });
  it("nets a short: price fall is profit, funding added, round trip charged", () => {
    expect(shortNetBps(100, 95, 0)).toBeCloseTo(500 - UNLOCK.costRt);
    expect(shortNetBps(100, 100, 12)).toBeCloseTo(12 - UNLOCK.costRt);
    const rows = [{ netBps: 100, closed: true }, { netBps: -50, closed: true }, { netBps: 30, closed: false }].map((r) => ({ ...r, symbol: "", coin: "", t: 0, entryT: 0, share: 0, entryPx: 1, exitPx: 1, fundingBps: 0 }));
    const t = replayTally(rows);
    expect(t.n).toBe(2); expect(t.mean).toBe(25); expect(t.hit).toBe(0.5); expect(t.open).toBe(1); expect(t.openBps).toBe(30);
  });
  it("research constants tell the qualified story", () => {
    const R = UNLOCK.research;
    expect(R.holdout.t).toBeGreaterThan(R.bar);
    expect(R.holdout.twinT).toBeGreaterThan(R.bar); // the qualification
    expect(R.holdout.excessT).toBeLessThan(R.bar);
    expect(R.holdout.thirds.every((x) => x > 0)).toBe(true);
    expect(R.holdout.bps - R.holdout.twinBps).toBeCloseTo(R.holdout.excessBps, -1);
    expect(R.preDropByYear[2021]).toBeGreaterThan(0);
    for (const y of [2022, 2023, 2024, 2025]) expect(R.preDropByYear[y]).toBeLessThan(0);
  });
});
