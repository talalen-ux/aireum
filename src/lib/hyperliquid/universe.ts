/**
 * Every market listed on Hyperliquid: the main perp exchange plus builder-deployed (HIP-3) exchanges
 * such as stock, index, commodity and FX perps. Ported from Master Terminal's matrix-core.js.
 * The symbol-to-group map is this project's own and needs new listings added by hand; unknown
 * names fall into an explicit "Other" group.
 */

export type AssetClass = "Crypto" | "Stocks" | "Indices" | "Commodities" | "FX";

export interface HlMarket {
  /** Hyperliquid coin name: "BTC" on the main exchange, "dex:NAME" on a builder exchange. */
  coin: string;
  dex: string;
  /** Bare symbol without dex prefix or quote suffix. */
  name: string;
  group: string;
  assetClass: AssetClass;
  mark: number;
  change24hPct: number | null;
  volume24hUsd: number;
  funding: number;
  oiUsd: number;
  /** Maximum leverage Hyperliquid allows on this market. */
  maxLeverage: number;
}

const SETS: Record<string, string[]> = {
  "Mega Tech": ["AAPL", "MSFT", "GOOGL", "GOOG", "AMZN", "META", "NVDA", "TSLA", "NFLX"],
  Semiconductors: ["AMD", "INTC", "MU", "TSM", "AVGO", "QCOM", "ARM", "ASML", "SMCI", "MRVL", "SNDK", "SKHX", "SKHY", "SMSN", "WDC", "STX"],
  "Crypto equities": ["COIN", "MSTR", "HOOD", "CRCL", "MARA", "RIOT", "GLXY", "SBET", "BMNR"],
  "Software & AI": ["ANT", "OAI", "PLTR", "ORCL", "CRM", "ADBE", "SNOW", "NOW", "UBER", "SHOP", "RDDT", "APP", "CRWV", "IBM"],
  "Finance & other": ["JPM", "BAC", "GS", "V", "MA", "BRK", "WMT", "COST", "DIS", "BA", "XOM", "LLY", "UNH", "BABA", "NKE", "GME", "PYPL", "SPCX"],
  Indices: ["XYZ100", "SPX", "SP500", "US500", "US100", "NDX", "NAS100", "USTECH", "DJI", "US30", "RUT", "US2000", "VIX", "DXY", "JP225", "GER40", "UK100", "HK50", "KR200", "USA500", "MAG7", "SEMIS"],
  "Index ETFs": ["EWY", "KORU", "SOXL", "SOXS", "TQQQ", "SQQQ", "DRAM", "EWJ", "EWZ", "FXI", "KWEB", "SMH", "ARKK", "GDX", "TLT", "IWM", "QQQ", "SPY"],
  Commodities: ["GOLD", "XAU", "SILVER", "XAG", "PLATINUM", "XPT", "PALLADIUM", "XPD", "COPPER", "OIL", "WTI", "CL", "BRENT", "BRENTOIL", "NATGAS", "NG", "URANIUM", "WHEAT", "CORN", "PAXG"],
  FX: ["EUR", "GBP", "JPY", "CHF", "AUD", "CAD", "NZD", "CNH", "MXN", "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "USDCAD", "NZDUSD", "USDCNH", "USDMXN", "USDKRW", "USDTRY", "USDBRL", "USDINR"],
  "Crypto majors": ["BTC", "ETH", "SOL", "BNB", "XRP"],
  "Layer 1 & 2": ["ADA", "AVAX", "SUI", "APT", "NEAR", "TON", "TRX", "DOT", "ATOM", "SEI", "TIA", "INJ", "ARB", "OP", "POL", "MATIC", "STRK", "ZK", "BERA", "MON", "HBAR", "ALGO", "ICP", "KAS", "LTC", "BCH", "ETC", "XLM", "ZEC", "XMR", "S", "MNT", "SONIC"],
  DeFi: ["HYPE", "UNI", "AAVE", "LINK", "MKR", "CRV", "LDO", "PENDLE", "ENA", "JUP", "DYDX", "GMX", "SNX", "COMP", "ONDO", "MORPHO", "ETHFI", "EIGEN", "RAY", "JTO", "PUMP", "ASTER", "LIT", "SKY", "SYRUP"],
  "AI & data": ["TAO", "FET", "RENDER", "RNDR", "WLD", "VIRTUAL", "AI16Z", "GRASS", "IO", "AIXBT", "KAITO", "ARKM", "ZRO", "PYTH", "FIL", "AR", "GRT"],
  Memes: ["DOGE", "SHIB", "PEPE", "WIF", "BONK", "FLOKI", "FARTCOIN", "POPCAT", "TRUMP", "MELANIA", "PENGU", "MOODENG", "BRETT", "SPX6900", "PNUT", "GOAT", "TURBO", "NEIRO", "MEW", "BOME", "kPEPE", "kSHIB", "kBONK", "kFLOKI", "kNEIRO", "HPOS", "PURR", "CHILLGUY", "USELESS"],
};
const CLASS_OF: Record<string, AssetClass> = {
  "Mega Tech": "Stocks", Semiconductors: "Stocks", "Crypto equities": "Stocks", "Software & AI": "Stocks", "Finance & other": "Stocks", "Other listed": "Stocks",
  Indices: "Indices", "Index ETFs": "Indices", Commodities: "Commodities", FX: "FX",
  "Crypto majors": "Crypto", "Layer 1 & 2": "Crypto", DeFi: "Crypto", "AI & data": "Crypto", Memes: "Crypto", "Other crypto": "Crypto",
};
const LOOKUP = new Map<string, string>();
for (const [group, names] of Object.entries(SETS)) for (const n of names) LOOKUP.set(n.toUpperCase(), group);

export function classify(coin: string): { coin: string; dex: string; name: string; group: string; assetClass: AssetClass } {
  const parts = String(coin).split(":");
  const dex = parts.length > 1 ? parts[0] : "";
  const last = parts.at(-1) ?? "";
  const name = last.replace(/-?(USD[TC]?|PERP)$/i, "") || last;
  const group = LOOKUP.get(name.toUpperCase()) ?? LOOKUP.get(last.toUpperCase()) ?? (dex ? "Other listed" : "Other crypto");
  return { coin, dex, name, group, assetClass: CLASS_OF[group] };
}

/** metaAndAssetCtxs → markets. Delisted and zero-volume rows are dropped. */
export function parseUniverse(payload: unknown, dex = ""): HlMarket[] {
  if (!Array.isArray(payload) || !Array.isArray(payload[1]) || !Array.isArray(payload[0]?.universe)) return [];
  const ctxs = payload[1] as Record<string, unknown>[];
  const out: HlMarket[] = [];
  (payload[0].universe as { name?: string; isDelisted?: boolean; maxLeverage?: number }[]).forEach((u, i) => {
    const c = ctxs[i];
    if (!u?.name || u.isDelisted || !c) return;
    const mark = Number(c.markPx ?? c.midPx), prev = Number(c.prevDayPx), volume = Number(c.dayNtlVlm);
    if (!(mark > 0) || !(volume > 0)) return;
    const coin = dex && !u.name.includes(":") ? `${dex}:${u.name}` : u.name;
    out.push({ ...classify(coin), mark, change24hPct: prev > 0 ? 100 * (mark / prev - 1) : null, volume24hUsd: volume, funding: Number(c.funding), oiUsd: Number(c.openInterest) * mark, maxLeverage: Number(u.maxLeverage) > 0 ? Number(u.maxLeverage) : 1 });
  });
  return out;
}

const INFO = "https://api.hyperliquid.xyz/info";
async function info(body: unknown): Promise<unknown> {
  const r = await fetch(INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Hyperliquid info HTTP ${r.status}`);
  return r.json();
}

/** Main exchange plus every builder exchange, highest 24h volume first. Builder exchanges that fail are skipped. */
export async function loadUniverse(): Promise<HlMarket[]> {
  const dexes = [""];
  try {
    for (const d of ((await info({ type: "perpDexs" })) as ({ name?: string } | null)[]) ?? []) if (d?.name) dexes.push(d.name);
  } catch { /* builder exchanges unavailable: main exchange only */ }
  const rows: HlMarket[] = [];
  for (const dex of dexes) {
    try {
      rows.push(...parseUniverse(await info(dex ? { type: "metaAndAssetCtxs", dex } : { type: "metaAndAssetCtxs" }), dex));
    } catch (e) {
      if (!dex) throw e;
    }
  }
  return rows.sort((a, b) => b.volume24hUsd - a.volume24hUsd);
}

/** Every bare symbol in this project's group map: a fallback when the live market list is unreachable. */
export const KNOWN_SYMBOLS: ReadonlySet<string> = new Set([...LOOKUP.keys()]);
