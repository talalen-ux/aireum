"use client";

import type { HlMarket } from "../hyperliquid/universe";
import { parseCandles, type Candle, type FundingRow } from "./core";

const INFO = "https://api.hyperliquid.xyz/info";
const DAY = 86_400_000;
const HISTORY_DAYS = 1500;
const CANDLE_TTL = 6 * 3600_000;
const FUNDING_TTL = 3600_000;

async function info(body: unknown, tries = 4): Promise<unknown> {
  for (let i = 0; ; i++) {
    const r = await fetch(INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return r.json();
    if (r.status !== 429 || i >= tries) throw new Error(`Hyperliquid HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, 1500 * 2 ** i)); // rate-limited: back off
  }
}

const memo = new Map<string, { at: number; data: unknown }>();
function cached<T>(key: string, ttl: number): T | null {
  const hit = memo.get(key);
  return hit && Date.now() - hit.at < ttl ? (hit.data as T) : null;
}
function store(key: string, data: unknown) { memo.set(key, { at: Date.now(), data }); }

/** Up to 1500 daily candles (enough for a 200-week average), cached in memory for 6 hours (daily bars change once a day; the live mark updates the last close). */
export async function loadDaily(coin: string): Promise<Candle[]> {
  const key = `atlas:turns:d:${coin}`;
  const hit = cached<Candle[]>(key, CANDLE_TTL);
  if (hit) return hit;
  const now = Date.now();
  const rows = parseCandles(await info({ type: "candleSnapshot", req: { coin, interval: "1d", startTime: now - HISTORY_DAYS * DAY, endTime: now } }));
  store(key, rows);
  return rows;
}

/** 30 days of hourly funding (two pages of at most 500), cached for 1 hour. */
export async function loadFunding30(coin: string): Promise<FundingRow[]> {
  const key = `atlas:turns:f:${coin}`;
  const hit = cached<FundingRow[]>(key, FUNDING_TTL);
  if (hit) return hit;
  const out: FundingRow[] = [];
  let start = Date.now() - 30 * DAY;
  for (let page = 0; page < 3; page++) {
    const rows = (await info({ type: "fundingHistory", coin, startTime: start })) as { time?: number; fundingRate?: string }[];
    const parsed = (Array.isArray(rows) ? rows : []).map((r) => ({ time: Number(r.time), rate: Number(r.fundingRate) })).filter((r) => Number.isFinite(r.time) && Number.isFinite(r.rate));
    out.push(...parsed);
    if (parsed.length < 500) break;
    start = parsed[parsed.length - 1].time + 1;
  }
  store(key, out);
  return out;
}

/** Loads markets a few at a time, reporting each as it lands. */
export async function loadAll(markets: HlMarket[], onOne: (m: HlMarket, daily: Candle[] | null, funding: FundingRow[] | null, err?: string) => void, concurrency = 3): Promise<void> {
  let i = 0;
  const worker = async () => {
    while (i < markets.length) {
      const m = markets[i++];
      try {
        const [d, f] = await Promise.all([loadDaily(m.coin), loadFunding30(m.coin)]);
        onOne(m, d, f);
      } catch (e) {
        onOne(m, null, null, (e as Error).message);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, markets.length) }, worker));
}
