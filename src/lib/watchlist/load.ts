"use client";

import { loadUniverse, type HlMarket } from "../hyperliquid/universe";
import { fundingStats, parseFundingHistory, type FundingStats } from "./core";

const INFO = "https://api.hyperliquid.xyz/info";
const FUNDING_TTL = 10 * 60_000;
const fundingCache = new Map<string, { at: number; stats: Promise<FundingStats> }>();

async function history(coin: string): Promise<ReturnType<typeof parseFundingHistory>> {
  const r = await fetch(INFO, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "fundingHistory", coin, startTime: Date.now() - 7 * 24 * 3600e3 }),
  });
  if (!r.ok) throw new Error(`fundingHistory HTTP ${r.status}`);
  return parseFundingHistory(await r.json());
}

/** 7-day funding stats for one market, cached for 10 minutes (funding settles hourly). */
export function loadFunding(m: HlMarket): Promise<FundingStats> {
  const hit = fundingCache.get(m.coin);
  if (hit && Date.now() - hit.at < FUNDING_TTL) return hit.stats;
  const stats = history(m.coin).then((pts) => fundingStats(pts, m.funding));
  stats.catch(() => fundingCache.delete(m.coin));
  fundingCache.set(m.coin, { at: Date.now(), stats });
  return stats;
}

/** Runs loadFunding over markets, a few at a time, reporting each result as it lands. */
export async function loadFundingAll(markets: HlMarket[], onOne: (coin: string, s: FundingStats | null) => void, concurrency = 6): Promise<void> {
  let i = 0;
  const worker = async () => {
    while (i < markets.length) {
      const m = markets[i++];
      try { onOne(m.coin, await loadFunding(m)); } catch { onOne(m.coin, null); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, markets.length) }, worker));
}

export { loadUniverse };
