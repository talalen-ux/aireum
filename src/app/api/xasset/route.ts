import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseCboeVix } from "@/lib/engine/eventstudy";
import { parseBinanceDaily, parseFredCsv, parseLlamaStable, type DailyMarket, type DailyRow, type Markets } from "@/lib/xasset/core";

export const runtime = "nodejs";

/**
 * Cross-asset daily series for the Cross-Asset view (merged from Master Terminal).
 * Each series is fetched server-side from its public source and cached for an hour.
 * If a fetch fails, the series falls back to the local import in data/xasset/markets.json
 * (made by scripts/import_masterterminal.py, gitignored). If neither exists it is omitted
 * and listed in `missing`. Nothing is synthesized.
 */

type Meta = Omit<DailyMarket, "bars" | "origin" | "note">;
const FRED = (id: string, label: string, group: string, unit: string): [string, Meta] =>
  [id, { label, group, unit, source: "FRED daily observation", url: `https://fred.stlouisfed.org/series/${id}`, candles: false }];
const BINANCE = (id: string, label: string): [string, Meta] =>
  [id, { label, group: "Crypto", unit: "USDT", source: "Binance USD-M daily klines", url: "https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Kline-Candlestick-Data", candles: true }];

const META: Record<string, Meta> = Object.fromEntries([
  BINANCE("BTCUSDT", "BTC perpetual"), BINANCE("ETHUSDT", "ETH perpetual"), BINANCE("LTCUSDT", "LTC perpetual"),
  FRED("SP500", "S&P 500", "Equities", "pts"), FRED("NASDAQCOM", "Nasdaq Composite", "Equities", "pts"),
  FRED("DCOILWTICO", "WTI crude spot", "Commodities", "USD/bbl"), FRED("DEXUSEU", "EUR/USD", "FX", "USD"),
  FRED("DGS10", "US 10Y yield", "Rates", "%"),
  ["VIX", { label: "Cboe VIX", group: "Volatility", unit: "pts", source: "Cboe daily history", url: "https://www.cboe.com/tradable-products/vix/vix-historical-data/", candles: true }],
  ["STABLE", { label: "USD stablecoin supply", group: "Dominance", unit: "USD bn", source: "DefiLlama stablecoin charts", url: "https://stablecoins.llama.fi/stablecoincharts/all", candles: false }],
]);

const START = "2021-01-01";
const REVALIDATE = { next: { revalidate: 3600 } } as const;

async function get(url: string): Promise<Response> {
  const r = await fetch(url, { ...REVALIDATE, signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}

async function fetchFred(id: string): Promise<DailyRow[]> {
  try {
    return parseFredCsv(await (await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${START}`)).text());
  } catch (e) {
    const key = process.env.FRED_API_KEY;
    if (!key) throw e;
    const j = (await (await get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&api_key=${key}&file_type=json&observation_start=${START}`)).json()) as { observations?: { date: string; value: string }[] };
    return parseFredCsv("date,value\n" + (j.observations ?? []).map((o) => `${o.date},${o.value}`).join("\n"));
  }
}

async function fetchLive(id: string): Promise<DailyRow[]> {
  if (META[id]?.source.startsWith("FRED")) return fetchFred(id);
  if (id === "VIX") {
    const bars = parseCboeVix(await (await get("https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv")).text());
    return bars.map((b): DailyRow => [new Date(b.t).toISOString().slice(0, 10), b.o, b.h, b.l, b.c]).filter((r) => r[0] >= START);
  }
  if (id === "STABLE") return parseLlamaStable(await (await get("https://stablecoins.llama.fi/stablecoincharts/all")).json()).filter((r) => r[0] >= START);
  return parseBinanceDaily(await (await get(`https://fapi.binance.com/fapi/v1/klines?symbol=${id}&interval=1d&limit=1500`)).json());
}

async function loadLocal(): Promise<Markets> {
  try {
    const j = JSON.parse(await readFile(path.join(process.cwd(), "data", "xasset", "markets.json"), "utf8")) as { markets?: Markets };
    return j.markets ?? {};
  } catch {
    return {};
  }
}

export async function GET() {
  const local = await loadLocal();
  const markets: Markets = {};
  const missing: { id: string; reason: string }[] = [];
  const ids = [...new Set([...Object.keys(META), ...Object.keys(local)])];

  await Promise.all(ids.map(async (id) => {
    const loc = local[id];
    const meta = META[id];
    if (!meta) {
      // Only in the local import (e.g. the stablecoin share proxy, which needs Coin Metrics market caps).
      if (loc) markets[id] = { ...loc, origin: "local", note: "local import only; no runtime source" };
      return;
    }
    let reason = "";
    try {
      const rows = await fetchLive(id);
      if (rows.length < 60) throw new Error(`only ${rows.length} rows`);
      // Keep older local history the live source no longer returns (e.g. Binance's 1,500-bar limit).
      const older = loc ? loc.bars.filter((r) => r[0] < rows[0][0]) : [];
      markets[id] = { ...meta, bars: [...older, ...rows], origin: "live", note: older.length ? `${older.length} earlier rows from local import` : undefined };
      return;
    } catch (e) {
      reason = (e as Error).message;
    }
    if (loc) markets[id] = { ...loc, origin: "local", note: `runtime fetch failed (${reason}); local import shown` };
    else missing.push({ id, reason: `${reason}; no local import` });
  }));

  return Response.json({ asOf: new Date().toISOString(), markets, missing });
}
