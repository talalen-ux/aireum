import { compose, hourlyToApr, supertrend, type DailyBar } from "@/lib/conclusion/core";

export const runtime = "nodejs";

/**
 * The market conclusion for one coin: daily trend (Hyperliquid candles), funding (Hyperliquid) and
 * futures open interest summed over Hyperliquid, OKX and Binance where each answers, fetched fresh on every call (a cached copy would show a stale price after a quiet spell). The 24h and
 * since-the-turn OI changes use only the venues that publish OI history (OKX, Binance); Hyperliquid
 * has no OI history, so it counts in the level but not in the changes.
 */
const HL = "https://api.hyperliquid.xyz/info";
const DAY = 86_400_000;

async function hl<T>(body: unknown): Promise<T> {
  const r = await fetch(HL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  if (!r.ok) throw new Error(`Hyperliquid HTTP ${r.status}`);
  return (await r.json()) as T;
}
async function get<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as T;
}

/** a venue's OI history as [time ms, USD] ascending */
type Series = [number, number][];
const at = (s: Series, t: number) => {
  let best: [number, number] | null = null;
  for (const p of s) if (p[0] <= t && (!best || p[0] > best[0])) best = p;
  return best;
};

async function okx(coin: string, period: "1H" | "1D"): Promise<Series> {
  const j = await get<{ code: string; data: string[][] }>(`https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-volume?ccy=${coin}&period=${period}`);
  if (j.code !== "0" || !j.data?.length) throw new Error("no data");
  return j.data.map((r) => [Number(r[0]), Number(r[1])] as [number, number]).sort((a, b) => a[0] - b[0]);
}
async function binance(coin: string, period: "1h" | "1d"): Promise<Series> {
  const j = await get<{ timestamp: number; sumOpenInterestValue: string }[]>(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${coin}USDT&period=${period}&limit=${period === "1h" ? 30 : 30}`);
  if (!Array.isArray(j) || !j.length) throw new Error("no data");
  return j.map((r) => [r.timestamp, Number(r.sumOpenInterestValue)] as [number, number]).sort((a, b) => a[0] - b[0]);
}

/** % change between `from` and the latest point, summed over the series that cover `from` */
function change(series: Series[], from: number): { pct: number; n: number } | null {
  let now = 0, then = 0, n = 0;
  for (const s of series) {
    const a = at(s, from), b = s[s.length - 1];
    if (!a || !b || from - a[0] > 2 * DAY) continue;
    now += b[1];
    then += a[1];
    n++;
  }
  return n && then > 0 ? { pct: 100 * (now / then - 1), n } : null;
}

export async function GET(req: Request) {
  const coin = (new URL(req.url).searchParams.get("coin") || "BTC").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  const now = Date.now();
  const errors: string[] = [];
  try {
    const [candles, ctx, fh] = await Promise.all([
      hl<{ t: number; o: string; h: string; l: string; c: string }[]>({ type: "candleSnapshot", req: { coin, interval: "1d", startTime: now - 400 * DAY, endTime: now } }),
      hl<[{ universe: { name: string }[] }, { markPx: string; funding: string; openInterest: string }[]]>({ type: "metaAndAssetCtxs" }),
      hl<{ fundingRate: string }[]>({ type: "fundingHistory", coin, startTime: now - 14 * DAY }).catch(() => []),
    ]);
    const idx = ctx[0].universe.findIndex((u) => u.name === coin);
    if (idx < 0) return Response.json({ status: "unavailable", reason: `${coin} is not a Hyperliquid perp` }, { status: 404 });
    const c = ctx[1][idx];
    const price = Number(c.markPx);
    const bars: DailyBar[] = candles.map((b) => ({ t: b.t, o: +b.o, h: +b.h, l: +b.l, c: +b.c }));
    const trend = supertrend(bars);
    if (!trend) return Response.json({ status: "unavailable", reason: "too little daily history" }, { status: 503 });

    const hlOi = Number(c.openInterest) * price;
    const venues: { name: string; oiUsd: number }[] = [{ name: "Hyperliquid", oiUsd: hlOi }];
    const hourly: Series[] = [], daily: Series[] = [];
    const tries = await Promise.allSettled([okx(coin, "1H"), okx(coin, "1D"), binance(coin, "1h"), binance(coin, "1d")]);
    const [oH, oD, bH, bD] = tries.map((t) => (t.status === "fulfilled" ? t.value : null));
    tries.forEach((t, i) => t.status === "rejected" && errors.push(`${["OKX 1H", "OKX 1D", "Binance 1h", "Binance 1d"][i]}: ${(t.reason as Error).message}`));
    if (oH) { hourly.push(oH); venues.push({ name: "OKX", oiUsd: oH[oH.length - 1][1] }); }
    if (oD) daily.push(oD);
    if (bH) { hourly.push(bH); venues.push({ name: "Binance", oiUsd: bH[bH.length - 1][1] }); }
    if (bD) daily.push(bD);

    const d24 = change(hourly, now - DAY);
    const dTrend = change(daily, trend.since - DAY);
    const fr = fh.map((x) => Number(x.fundingRate)).filter(Number.isFinite);
    const input = {
      coin,
      price,
      trend,
      fundingApr: hourlyToApr(Number(c.funding)),
      fundingApr14d: fr.length ? hourlyToApr(fr.reduce((a, b) => a + b, 0) / fr.length) : null,
      oiUsd: venues.reduce((a, v) => a + v.oiUsd, 0),
      oiChg24h: d24?.pct ?? null,
      oiChgTrend: dTrend?.pct ?? null,
    };
    return Response.json({
      status: "ok",
      asOf: now,
      input,
      conclusion: compose(input),
      venues,
      historyVenues: [oH && "OKX", bH && "Binance"].filter(Boolean),
      method: "Trend: Supertrend(10, 3) on Hyperliquid daily candles; day 1 is the flip day. Funding: Hyperliquid hourly rate × 8,760. OI: sum of the venues listed; changes use only venues with OI history.",
      errors,
    });
  } catch (e) {
    return Response.json({ status: "unavailable", reason: (e as Error).message, errors }, { status: 503 });
  }
}
