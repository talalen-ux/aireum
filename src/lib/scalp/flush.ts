/**
 * Live paper monitors for the two rules the edge hunt could not kill but could not confirm either
 * (reports/Edge hunt — round 3.md, section 4). Nothing here is an edge: the flush bid failed its
 * holdout test (+44 bps per fill, 55 fills, t 1.19 against a bar of 2.9) and the Donchian rule was
 * never frozen because a 74-day test was certain to fail. Both need a year or more of live fills
 * on Hyperliquid before a t-stat means anything, and every development fill was priced from Binance
 * prints, so what this module adds is the missing piece: fills confirmed by Hyperliquid's own trade
 * feed. The maths below is the frozen rule, unchanged.
 */
import type { Candle } from "../turns/core";

/** The 26 alts the frozen flush rule trades (Hyperliquid names). */
export const FLUSH_UNIVERSE = ["kPEPE", "AAVE", "ADA", "ARB", "AVAX", "BNB", "CRV", "DOGE", "DOT", "ENA", "FET", "HBAR", "HYPE", "INJ", "LINK", "LTC", "NEAR", "ONDO", "SOL", "SUI", "TAO", "TRX", "UNI", "WLD", "XLM", "XRP"];
const TOP40 = new Set(["BNB", "SOL", "XRP", "DOGE", "ADA", "TRX", "LINK", "AVAX", "SUI", "XLM", "HBAR", "BCH", "LTC", "DOT", "UNI", "NEAR", "APT", "ICP", "ETC", "AAVE", "TAO", "ONDO", "HYPE", "ENA", "ATOM", "FIL", "ARB", "OP", "kPEPE", "kSHIB", "WLD", "ALGO"]);

export const FLUSH = {
  depth: 0.03, // bid 3% below the reference close
  lookback: 10, // reference = close 10 minutes ago
  calmWindow: 30, // minutes the coin must have been calm
  calmBps: -150, // no 10-minute log return below this in the calm window
  holdMin: 60, // minutes from the fill bar to the exit
  liquidityUsd: 5e6, // trailing 30-day mean daily Hyperliquid notional
  liquidityDays: 30,
  liquidityMinDays: 10,
  makerBps: 1.5,
  takerBps: 4.5,
  /** Holdout result of the frozen rule, shown next to the live tally so the two can be compared. */
  holdout: { netBps: 44.2, n: 55, t: 1.19, days: 16, verdict: "FAILED" as const, window: "2026-10-01..2026-12-13" },
};

export const slippageBps = (coin: string) => (TOP40.has(coin) ? 3 : 5);

/** Hyperliquid price tick: 5 significant figures and at most (6 - szDecimals) decimals. Rounds down. */
export function hlTick(px: number, szDecimals: number): number {
  if (!(px > 0)) return 0;
  const exp = Math.max(Math.floor(Math.log10(px)) - 4, -Math.max(0, 6 - szDecimals));
  return Number(`1e${exp}`); // exact decimal, where 10 ** -4 is a hair under 1e-4
}
export function hlTickDown(px: number, szDecimals: number): number {
  if (!(px > 0)) return 0;
  const tick = hlTick(px, szDecimals);
  return Number((Math.floor(px / tick + 1e-9) * tick).toPrecision(12));
}

export interface FlushLevel {
  /** Close 10 minutes before the current minute. */
  ref: number;
  /** The resting bid, tick-rounded down. */
  level: number;
  /** Worst 10-minute log return (bps) over the calm window. */
  worst10: number;
  calm: boolean;
}

/**
 * Where the bid would rest right now, from the closes of completed 1-minute candles (oldest first,
 * the current open minute excluded). Needs 40 closes. Returns null when the history is too short.
 */
export function flushLevel(closes: number[], szDecimals: number): FlushLevel | null {
  const n = closes.length, { lookback: lb, calmWindow: w } = FLUSH;
  if (n < lb + w) return null;
  const ref = closes[n - lb];
  let worst = Infinity;
  for (let j = n - w; j < n; j++) worst = Math.min(worst, 1e4 * Math.log(closes[j] / closes[j - lb]));
  return { ref, level: hlTickDown(ref * (1 - FLUSH.depth), szDecimals), worst10: worst, calm: worst > FLUSH.calmBps };
}

/** Trailing mean daily notional from 4h candles (volume is in coins on Hyperliquid), or null if too few days. */
export function dailyNotional(c4h: Candle[], now: number): number | null {
  const day = 86_400_000, today = Math.floor(now / day) * day, from = today - FLUSH.liquidityDays * day;
  const perDay = new Map<number, number>();
  for (const c of c4h) if (c.t >= from && c.t < today) perDay.set(Math.floor(c.t / day), (perDay.get(Math.floor(c.t / day)) ?? 0) + c.v * c.c);
  if (perDay.size < FLUSH.liquidityMinDays) return null;
  let sum = 0; for (const v of perDay.values()) sum += v;
  return sum / FLUSH.liquidityDays;
}

export interface FlushFill {
  coin: string;
  /** Minute (ms, start of the fill minute). */
  minute: number;
  /** Fill timestamp (the first Hyperliquid print through the level). */
  ts: number;
  level: number;
  /** Lowest Hyperliquid print in the fill minute. */
  low: number;
  /** Prints traded at least one tick below the level (the fill is assumed), not just at it. */
  through: boolean;
  /** Funding rate per hour at the fill, applied to hour marks crossed during the hold. */
  fundingRate: number;
  exitDue: number;
  exitPx?: number;
  exitTs?: number;
  grossBps?: number;
  costBps?: number;
  fundingBps?: number;
  netBps?: number;
}

/** Exit is the open of the 61st minute after the fill minute. */
export const exitDue = (minute: number) => minute + (FLUSH.holdMin + 1) * 60_000;

/** Settles a fill at the exit price: maker in, taker plus slippage out, funding at each hour mark crossed. */
export function settle(f: FlushFill, exitPx: number, exitTs: number): FlushFill {
  const gross = 1e4 * Math.log(exitPx / f.level);
  const cost = FLUSH.makerBps + FLUSH.takerBps + slippageBps(f.coin);
  const hourMarks = Math.floor(exitTs / 3_600_000) - Math.floor(f.ts / 3_600_000);
  const funding = 1e4 * f.fundingRate * Math.max(0, hourMarks); // longs pay positive funding
  return { ...f, exitPx, exitTs, grossBps: gross, costBps: cost, fundingBps: funding, netBps: gross - cost - funding };
}

export interface Tally { n: number; mean: number; hit: number; tTrade: number; tDay: number; days: number; worstDay: number; sum: number }

/** Mean, hit rate and t-stats (per trade and per calendar day) of settled fills. */
export function tally(fills: FlushFill[]): Tally {
  const done = fills.filter((f) => f.netBps !== undefined);
  const n = done.length;
  if (!n) return { n: 0, mean: 0, hit: 0, tTrade: 0, tDay: 0, days: 0, worstDay: 0, sum: 0 };
  const xs = done.map((f) => f.netBps!);
  const sum = xs.reduce((a, b) => a + b, 0), mean = sum / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 0;
  const byDay = new Map<number, number>();
  for (const f of done) { const d = Math.floor(f.ts / 86_400_000); byDay.set(d, (byDay.get(d) ?? 0) + f.netBps!); }
  const ds = [...byDay.values()], dn = ds.length, dmean = ds.reduce((a, b) => a + b, 0) / dn;
  const dsd = dn > 1 ? Math.sqrt(ds.reduce((a, x) => a + (x - dmean) ** 2, 0) / (dn - 1)) : 0;
  return {
    n, mean, sum, hit: xs.filter((x) => x > 0).length / n,
    tTrade: sd > 0 ? (mean / sd) * Math.sqrt(n) : 0,
    tDay: dsd > 0 ? (dmean / dsd) * Math.sqrt(dn) : 0,
    days: dn, worstDay: Math.min(...ds),
  };
}

// ---------------------------------------------------------------------------------------------
// Low-vol Donchian breakout on 4h candles (development-only rule, never holdout-tested)

export const DONCHIAN = {
  channel: 30, // bars
  holdBars: 18, // 72 hours
  stopAtr: 1,
  rvBars: 180, // 30 days of 4h bars
  rankBars: 2190, // one year
  rankMin: 720,
  cut: 0.33, // trade only in the bottom third of the year's 30-day vol
  /** Development numbers, for the label: never tested on the holdout. */
  dev: { btcEth: "+84 / +61 / +142 bps per trade in 2020-23 / 2024-25 / 2025-26 (t 2.0 / 1.2 / 1.6), hit rate 33-41%" },
};

export interface DonchianState {
  /** Percentile rank of the current 30-day vol within the trailing year (0..1). */
  rvRank: number;
  lowVol: boolean;
  /** Channel from the 30 bars before the last completed bar. */
  high: number;
  low: number;
  /** ATR14 as a fraction of price. */
  atr: number;
  /** Signal at the last completed close: 1 long, -1 short, 0 none. */
  signal: -1 | 0 | 1;
  /** Time of the last completed bar. */
  t: number;
  close: number;
}

/** State of the rule after the last completed 4h candle (the current open bar must not be included). */
export function donchianState(c4h: Candle[]): DonchianState | null {
  const n = c4h.length, D = DONCHIAN;
  if (n < D.rankMin + D.rvBars + 1 || n < D.channel + 15) return null;
  const lr: number[] = [];
  for (let i = 1; i < n; i++) lr.push(Math.log(c4h[i].c / c4h[i - 1].c));
  const rv = (end: number) => { // std of the rvBars log returns ending at return index end (inclusive)
    const xs = lr.slice(end - D.rvBars + 1, end + 1);
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
  };
  const last = lr.length - 1;
  const cur = rv(last);
  const from = Math.max(D.rvBars - 1, last - D.rankBars + 1);
  let below = 0, count = 0;
  for (let e = from; e <= last; e++) { const v = rv(e); count++; if (v < cur) below++; else if (v === cur) below += 0.5; }
  if (count < D.rankMin) return null;
  const rvRank = below / count;
  let high = -Infinity, low = Infinity;
  for (let i = n - 1 - D.channel; i < n - 1; i++) { high = Math.max(high, c4h[i].h); low = Math.min(low, c4h[i].l); }
  let tr = 0;
  for (let i = n - 14; i < n; i++) tr += Math.max(c4h[i].h - c4h[i].l, Math.abs(c4h[i].h - c4h[i - 1].c), Math.abs(c4h[i].l - c4h[i - 1].c)) / c4h[i].c;
  const c = c4h[n - 1].c;
  const lowVol = rvRank < D.cut;
  const signal: -1 | 0 | 1 = !lowVol ? 0 : c > high ? 1 : c < low ? -1 : 0;
  return { rvRank, lowVol, high, low, atr: tr / 14, signal, t: c4h[n - 1].t, close: c };
}

export interface DonchianTrade {
  coin: string;
  side: -1 | 1;
  signalT: number;
  /** Entry at the open of the bar after the signal. */
  entryT: number;
  entry: number;
  /** Fraction of price: the close-based stop distance. */
  atr: number;
  exitT?: number;
  exit?: number;
  reason?: "stop" | "time";
  netBps?: number;
}

/**
 * Advances an open trade over the completed bars after its entry: exits at the open after the first
 * close beyond 1 ATR against it, or at the open 18 bars after entry. Costs 4.5 bps taker + 1 bp
 * slippage per side (BTC/ETH); funding is not charged here.
 */
export function advanceDonchian(t: DonchianTrade, c4h: Candle[]): DonchianTrade {
  if (t.exitT) return t;
  const ei = c4h.findIndex((c) => c.t === t.entryT);
  if (ei < 0) return t;
  for (let j = ei; j < c4h.length - 1 && j < ei + DONCHIAN.holdBars; j++) {
    const stopped = (t.side * (c4h[j].c - t.entry)) / t.entry < -DONCHIAN.stopAtr * t.atr;
    const timeUp = j + 1 === ei + DONCHIAN.holdBars;
    if (stopped || timeUp) {
      const x = c4h[j + 1];
      return { ...t, exitT: x.t, exit: x.o, reason: stopped ? "stop" : "time", netBps: t.side * 1e4 * Math.log(x.o / t.entry) - 2 * (4.5 + 1) };
    }
  }
  return t;
}
