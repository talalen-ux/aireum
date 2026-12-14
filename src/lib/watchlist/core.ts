/**
 * Watchlist: Hyperliquid markets ranked by liquidity, with funding averaged over 24 hours and
 * 7 days so that a single hourly print does not read as crowding.
 */
import type { HlMarket } from "../hyperliquid/universe";

/** Hyperliquid's resting funding: 0.00125% per hour (interest component only), about +10.95%/yr. */
export const BASELINE_HOURLY = 0.0000125;
export const HOURS_PER_YEAR = 24 * 365;
export const apr = (hourly: number) => hourly * HOURS_PER_YEAR * 100;

export interface FundingPoint { time: number; rate: number }

/** fundingHistory payload → points, oldest first. Bad rows are dropped. */
export function parseFundingHistory(payload: unknown): FundingPoint[] {
  if (!Array.isArray(payload)) return [];
  const out: FundingPoint[] = [];
  for (const r of payload as Record<string, unknown>[]) {
    const time = Number(r?.time), rate = Number(r?.fundingRate);
    if (Number.isFinite(time) && Number.isFinite(rate)) out.push({ time, rate });
  }
  return out.sort((a, b) => a.time - b.time);
}

export interface FundingStats {
  /** Annualised %, from the live predicted rate. */
  nowApr: number;
  /** Annualised % averages of settled hourly rates; null when fewer than 12 (24h) or 84 (7d) hours were found. */
  avg24hApr: number | null;
  avg7dApr: number | null;
  hours: number;
}

export function fundingStats(points: FundingPoint[], liveHourly: number, now = Date.now()): FundingStats {
  const mean = (since: number, min: number) => {
    const xs = points.filter((p) => p.time > now - since).map((p) => p.rate);
    return xs.length >= min ? apr(xs.reduce((s, x) => s + x, 0) / xs.length) : null;
  };
  return { nowApr: apr(liveHourly), avg24hApr: mean(24 * 3600e3, 12), avg7dApr: mean(7 * 24 * 3600e3, 84), hours: points.filter((p) => p.time > now - 7 * 24 * 3600e3).length };
}

export type Crowding = "longs crowded" | "longs paying" | "neutral" | "shorts paying" | "shorts crowded" | "unknown";

/**
 * Who is paying to hold, judged on the 7-day average (24h if 7d is short of data).
 * Baseline is +10.95%/yr; shorts are paying whenever the average is below zero.
 */
export function crowding(s: FundingStats): Crowding {
  const v = s.avg7dApr ?? s.avg24hApr;
  if (v === null) return "unknown";
  if (v >= 40) return "longs crowded";
  if (v >= 20) return "longs paying";
  if (v <= -20) return "shorts crowded";
  if (v < 0) return "shorts paying";
  return "neutral";
}

export interface Filters { minVolume: number; minOi: number; assetClass: string; query: string }

export function tradeable(rows: HlMarket[], f: Filters): HlMarket[] {
  const q = f.query.trim().toUpperCase();
  return rows.filter((m) =>
    m.volume24hUsd >= f.minVolume && m.oiUsd >= f.minOi &&
    (f.assetClass === "All" || m.assetClass === f.assetClass) &&
    (!q || m.coin.toUpperCase().includes(q) || m.group.toUpperCase().includes(q)));
}

export interface SweepInputs { market: string; horizon: string; channels: string[] }

/** The master prompt with its INPUTS filled in. */
export function sweepPrompt(template: string, i: SweepInputs): string {
  const chans = i.channels.length ? i.channels.map((c) => `@${c}`).join(" ") : "the ones saved in ATLAS";
  return template
    .replace(/- \*\*Market:\*\* `[^`]*`[^\n]*/, `- **Market:** \`${i.market}\` (Hyperliquid coin name)`)
    .replace(/- \*\*My horizon:\*\* `[^`]*`/, `- **My horizon:** \`${i.horizon}\``)
    .replace(/- \*\*Telegram channels to include:\*\* `[^`]*`/, `- **Telegram channels to include:** \`${chans}\``);
}
