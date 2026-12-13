/**
 * Cross-asset daily research, ported from Master Terminal (app.js: risk, pair, pairUniverse).
 * Pure functions over dated daily observations. Every calculation takes an as-of date and
 * uses only rows dated on or before it, so a past date shows what was knowable then.
 */

/** [date, close] or [date, open, high, low, close]. Dates are UTC YYYY-MM-DD. */
export type DailyRow = [string, number] | [string, number, number, number, number];

export interface DailyMarket {
  label: string;
  group: string;
  unit: string;
  source: string;
  url: string;
  candles: boolean;
  bars: DailyRow[];
  /** Where these rows came from in this response: fetched now, or the local import. */
  origin?: "live" | "local";
  note?: string;
}

export type Markets = Record<string, DailyMarket>;

export const SHORT_NAMES: Record<string, string> = {
  BTCUSDT: "BTC", ETHUSDT: "ETH", LTCUSDT: "LTC", SP500: "SPX", NASDAQCOM: "NASDAQ", DCOILWTICO: "WTI",
  DEXUSEU: "EUR/USD", DGS10: "US10Y", VIX: "VIX", STABLE: "STABLE", DOM: "DOM*",
};

export const PAIR_UNIVERSE: [string, string][] = [
  ["ETHUSDT", "BTCUSDT"], ["LTCUSDT", "BTCUSDT"], ["LTCUSDT", "ETHUSDT"], ["NASDAQCOM", "SP500"],
  ["BTCUSDT", "SP500"], ["DCOILWTICO", "SP500"], ["SP500", "VIX"], ["BTCUSDT", "VIX"],
];

export const close = (r: DailyRow | undefined): number => (r ? (r[r.length - 1] as number) : NaN);
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map((v) => (v - m) ** 2))); };

/** Rows dated on or before `asOf` (all rows when asOf is null). */
export function upTo(m: DailyMarket | undefined, asOf: string | null): DailyRow[] {
  const bars = m?.bars ?? [];
  return asOf ? bars.filter((r) => r[0] <= asOf) : bars;
}

/** Latest date across all markets: the default as-of date. */
export function latestDate(markets: Markets): string | null {
  const ds = Object.values(markets).map((m) => m.bars.at(-1)?.[0]).filter((d): d is string => !!d).sort();
  return ds.at(-1) ?? null;
}

export interface Defcon {
  /** VIX percentile (0–100) of the latest value within its trailing 252 observations. */
  vixPct: number;
  /** S&P 500 change over 20 observations, percent. */
  equityPct: number;
  /** US 10-year yield change over 20 observations, basis points. */
  rateBps: number;
  flags: [boolean, boolean, boolean];
  /** 1 (no stress condition) to 4 (all three). */
  level: number;
  vixDate: string; equityDate: string; rateDate: string;
}

export const DEFCON_RULES = { vixPct: 80, equityPct: -3, rateBps: 30 } as const;

/** Master Terminal's three-condition macro stress heuristic. Null when inputs are too short. */
export function defcon(markets: Markets, asOf: string | null): Defcon | null {
  const vx = upTo(markets.VIX, asOf).slice(-252), eq = upTo(markets.SP500, asOf), rates = upTo(markets.DGS10, asOf);
  if (vx.length < 60 || eq.length < 21 || rates.length < 21) return null;
  const v = close(vx.at(-1));
  const vixPct = 100 * mean(vx.map((r) => Number(close(r) <= v)));
  const equityPct = 100 * (close(eq.at(-1)) / close(eq.at(-21)) - 1);
  const rateBps = 100 * (close(rates.at(-1)) - close(rates.at(-21)));
  const flags: [boolean, boolean, boolean] = [vixPct >= DEFCON_RULES.vixPct, equityPct <= DEFCON_RULES.equityPct, rateBps >= DEFCON_RULES.rateBps];
  return { vixPct, equityPct, rateBps, flags, level: 1 + flags.filter(Boolean).length, vixDate: vx.at(-1)![0], equityDate: eq.at(-1)![0], rateDate: rates.at(-1)![0] };
}

export interface PairStats {
  a: string; b: string;
  date: string;
  /** Matched observations used (at most 252). */
  n: number;
  ratio: number;
  /** Percentile (0–100) of the current ratio within the window. Low is relative weakness, not cheapness. */
  percentile: number;
  z: number;
  /** Correlation of daily log returns; null when either side has no variance. */
  rho: number | null;
  /** Ratio change over 20 matched observations, percent. */
  move20Pct: number;
  series: [string, number][];
}

/** Ratio a/b on matching UTC dates, last 252 matches. Null for a==b or fewer than 25 matches. */
export function pairStats(markets: Markets, a: string, b: string, asOf: string | null): PairStats | null {
  if (a === b) return null;
  const bmap = new Map(upTo(markets[b], asOf).map((r) => [r[0], close(r)]));
  const aligned: [string, number, number][] = [];
  for (const r of upTo(markets[a], asOf)) {
    const x = close(r), y = bmap.get(r[0]);
    if (y !== undefined && x > 0 && y > 0) aligned.push([r[0], x, y]);
  }
  const w = aligned.slice(-252);
  if (w.length < 25) return null;
  const values = w.map((r) => r[1] / r[2]), current = values.at(-1)!;
  const rx = w.slice(1).map((r, i) => Math.log(r[1] / w[i][1]));
  const ry = w.slice(1).map((r, i) => Math.log(r[2] / w[i][2]));
  const div = sd(rx) * sd(ry), mx = mean(rx), my = mean(ry);
  const s = sd(values);
  return {
    a, b, date: w.at(-1)![0], n: w.length, ratio: current,
    percentile: 100 * mean(values.map((v) => Number(v <= current))),
    z: s ? (current - mean(values)) / s : 0,
    rho: div ? mean(rx.map((v, i) => (v - mx) * (ry[i] - my))) / div : null,
    move20Pct: 100 * (current / values.at(-21)! - 1),
    series: w.map((r, i) => [r[0], values[i]]),
  };
}

/** The pair universe, lowest percentile first. */
export function relativeValue(markets: Markets, asOf: string | null): PairStats[] {
  return PAIR_UNIVERSE.map(([a, b]) => pairStats(markets, a, b, asOf)).filter((p): p is PairStats => !!p).sort((x, y) => x.percentile - y.percentile);
}

const DAY = 86_400_000;
/** True when the market's latest row at the as-of date is more than 7 days older than it. */
export function staleAt(m: DailyMarket, asOf: string): boolean {
  const d = upTo(m, asOf).at(-1)?.[0];
  return !d || Date.parse(asOf) - Date.parse(d) > 7 * DAY;
}

/* ---------- parsers for the runtime sources ---------- */

/** FRED fredgraph.csv: header `observation_date,ID` (or `DATE,ID`); missing values are "." or empty. */
export function parseFredCsv(text: string): DailyRow[] {
  const out: DailyRow[] = [];
  for (const line of text.trim().split(/\r?\n/).slice(1)) {
    const [d, v] = line.split(",");
    const x = Number(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d ?? "") && v !== "" && v !== "." && Number.isFinite(x)) out.push([d, x]);
  }
  return out.sort((p, q) => (p[0] < q[0] ? -1 : 1));
}

/** Binance klines [[openTime, o, h, l, c, ...]] at 1d → OHLC rows. Drops a bar that has not closed by `now`. */
export function parseBinanceDaily(rows: unknown, now = Date.now()): DailyRow[] {
  if (!Array.isArray(rows)) return [];
  const out: DailyRow[] = [];
  for (const k of rows) {
    if (!Array.isArray(k) || k.length < 7) continue;
    const t = Number(k[0]), closeTime = Number(k[6]);
    const [o, h, l, c] = [k[1], k[2], k[3], k[4]].map(Number);
    if (!Number.isFinite(t) || t % DAY !== 0 || closeTime >= now) continue;
    if (![o, h, l, c].every((x) => Number.isFinite(x) && x > 0) || h < Math.max(o, l, c) || l > Math.min(o, c)) continue;
    out.push([new Date(t).toISOString().slice(0, 10), o, h, l, c]);
  }
  return out;
}

/** DefiLlama /stablecoincharts/all → total USD-pegged circulation in USD bn. */
export function parseLlamaStable(rows: unknown): DailyRow[] {
  if (!Array.isArray(rows)) return [];
  const out: DailyRow[] = [];
  for (const r of rows as { date?: string | number; totalCirculatingUSD?: { peggedUSD?: number } }[]) {
    const t = Number(r?.date) * 1000, v = Number(r?.totalCirculatingUSD?.peggedUSD);
    if (Number.isFinite(t) && t > 0 && Number.isFinite(v) && v > 0) out.push([new Date(t).toISOString().slice(0, 10), v / 1e9]);
  }
  return out;
}
