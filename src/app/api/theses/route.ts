import { huntTheses, validCoin } from "@/lib/theses/server";
import type { ThesisReport } from "@/lib/theses/types";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * GET /api/theses?coin=xyz:ANT&terms=Claude,Dario&web=1
 * Forum theses for one Hyperliquid market. Results are cached per server instance for 20 minutes,
 * because each run reads several APIs and (with a key) calls Claude.
 */
const TTL = 20 * 60_000;
const cache = new Map<string, { at: number; report: Promise<ThesisReport> }>();

export async function GET(req: Request) {
  const u = new URL(req.url);
  const coin = (u.searchParams.get("coin") ?? "").trim();
  if (!validCoin(coin)) return Response.json({ error: "coin must be a Hyperliquid market name, e.g. BTC or xyz:ANT" }, { status: 400 });
  const terms = (u.searchParams.get("terms") ?? "").split(",").map((t) => t.trim()).filter((t) => t && t.length <= 40).slice(0, 5);
  const web = u.searchParams.get("web") === "1";
  const fresh = u.searchParams.get("fresh") === "1";
  const tg = u.searchParams.get("tg");

  const key = `${coin}|${terms.join(",").toLowerCase()}|${web}|${tg ?? ""}`;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < TTL) return Response.json({ ...(await hit.report), cached: true });
  const report = huntTheses(coin, terms, web, tg);
  cache.set(key, { at: Date.now(), report });
  if (cache.size > 100) cache.delete(cache.keys().next().value!);
  try {
    return Response.json(await report);
  } catch (e) {
    cache.delete(key);
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
