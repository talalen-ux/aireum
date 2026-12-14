import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { HlMarket } from "../hyperliquid/universe";
import { apr, BASELINE_HOURLY, crowding, fundingStats, parseFundingHistory, sweepPrompt, tradeable } from "./core";
import { MASTER_PROMPT } from "./masterPrompt";

const H = 3600e3;
const NOW = Date.UTC(2026, 11, 14, 12);
const series = (hours: number, rate: (i: number) => number) =>
  Array.from({ length: hours }, (_, i) => ({ time: NOW - (hours - i) * H + 1, rate: rate(i) }));

describe("funding", () => {
  it("annualises the resting rate to about 10.95%", () => {
    expect(apr(BASELINE_HOURLY)).toBeCloseTo(10.95, 2);
  });

  it("parses fundingHistory and drops bad rows", () => {
    const pts = parseFundingHistory([
      { coin: "xyz:ANT", fundingRate: "-0.0000316881", premium: "0", time: 2 },
      { coin: "xyz:ANT", fundingRate: "x", time: 3 },
      { coin: "xyz:ANT", fundingRate: "0.00000625", premium: "0", time: 1 },
    ]);
    expect(pts.map((p) => p.time)).toEqual([1, 2]);
    expect(parseFundingHistory({ error: 1 })).toEqual([]);
  });

  it("does not let one hourly spike read as crowding", () => {
    // 7 days at the resting rate, then the live rate prints +65%/yr.
    const pts = series(168, () => BASELINE_HOURLY);
    const s = fundingStats(pts, 65 / 876000, NOW);
    expect(s.nowApr).toBeCloseTo(65, 5);
    expect(s.avg7dApr).toBeCloseTo(10.95, 2);
    expect(crowding(s)).toBe("neutral");
  });

  it("averages 24h and 7d windows separately", () => {
    // first 6 days shorts pay (-20%/yr), last day longs pay (+50%/yr)
    const pts = series(168, (i) => (i < 144 ? -20 : 50) / 876000);
    const s = fundingStats(pts, 0, NOW);
    expect(s.avg24hApr).toBeCloseTo(50, 5);
    expect(s.avg7dApr).toBeCloseTo((-20 * 144 + 50 * 24) / 168, 5);
    expect(crowding(s)).toBe("shorts paying");
  });

  it("labels crowding from the 7d average, falling back to 24h, else unknown", () => {
    const at = (v: number | null, d1: number | null = null) => crowding({ nowApr: 0, avg24hApr: d1, avg7dApr: v, hours: 0 });
    expect(at(45)).toBe("longs crowded");
    expect(at(25)).toBe("longs paying");
    expect(at(11)).toBe("neutral");
    expect(at(-5)).toBe("shorts paying");
    expect(at(-30)).toBe("shorts crowded");
    expect(at(null, -30)).toBe("shorts crowded");
    expect(at(null)).toBe("unknown");
    expect(fundingStats(series(10, () => 0), 0, NOW).avg24hApr).toBeNull();
  });
});

describe("filters", () => {
  const m = (coin: string, assetClass: HlMarket["assetClass"], volume: number, oi: number, group = "x"): HlMarket =>
    ({ coin, dex: "", name: coin, group, assetClass, mark: 1, change24hPct: 0, volume24hUsd: volume, funding: 0, oiUsd: oi, maxLeverage: 10 });
  const rows = [m("BTC", "Crypto", 2e9, 2e9, "Crypto majors"), m("xyz:GOLD", "Commodities", 3e6, 2e8), m("TINY", "Crypto", 5e5, 1e6)];

  it("keeps liquid markets and applies class and search", () => {
    expect(tradeable(rows, { minVolume: 2e6, minOi: 5e6, assetClass: "All", query: "" }).map((r) => r.coin)).toEqual(["BTC", "xyz:GOLD"]);
    expect(tradeable(rows, { minVolume: 1e6, minOi: 0, assetClass: "Commodities", query: "" }).map((r) => r.coin)).toEqual(["xyz:GOLD"]);
    expect(tradeable(rows, { minVolume: 0, minOi: 0, assetClass: "All", query: "majors" }).map((r) => r.coin)).toEqual(["BTC"]);
  });
});

describe("sweep prompt", () => {
  it("matches docs/MASTER_PROMPT.md", () => {
    const doc = readFileSync(join(__dirname, "../../../docs/MASTER_PROMPT.md"), "utf8");
    expect(MASTER_PROMPT).toBe(doc.split("\n---\n")[1].replace(/^\n+/, ""));
  });

  it("fills in the three inputs", () => {
    const p = sweepPrompt(MASTER_PROMPT, { market: "xyz:ANT", horizon: "scalp (hours)", channels: ["WatcherGuru", "bwenews"] });
    expect(p).toContain("- **Market:** `xyz:ANT` (Hyperliquid coin name)");
    expect(p).toContain("- **My horizon:** `scalp (hours)`");
    expect(p).toContain("- **Telegram channels to include:** `@WatcherGuru @bwenews`");
    expect(p).not.toContain("{e.g.");
    expect(sweepPrompt(MASTER_PROMPT, { market: "BTC", horizon: "x", channels: [] })).toContain("`the ones saved in ATLAS`");
  });
});
