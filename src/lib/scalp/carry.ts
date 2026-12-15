/**
 * Funding carry: the one rule of the edge hunt that passed its holdout on paper, and what re-costing it
 * for a real account left of it (reports/Edge hunt — round 4.md and round 5.md). At every hour, take the
 * trailing 72-hour mean of Hyperliquid's hourly funding on a coin, annualised. When it exceeds 50% a year,
 * short one unit of the perp and buy one unit of the same coin as spot; unwind when the mean drops under
 * 10%. Funding is collected by the short while the spot leg removes the direction.
 *
 * Round 4, holdout 2025-07-01..2026-12-13, short side, 48 coins hedged at the oracle with a 10 bps fee:
 * +17.8 bps per $1 gross per active week, t 8.7. Round 5 reproduced that number exactly and then re-costed
 * it: the 48 coins were today's survivors (28 perps delisted inside the holdout, 133 other hedgeable perps
 * left out), the cost line dropped a lone short's fees, and the oracle hedge booked a crash-week gain that
 * real Binance spot did not (2025-10-12: oracle +90 vs real -13 bps). With the hedge venue chosen as it was
 * listed at entry (Binance/OKX 10 bps, Kraken/Coinbase 40 bps) the book made +12.4 bps per active week,
 * t 4.75, 74% of it XMR on Kraken; with a $0.5M/4h liquidity floor +11.0, t 2.6; on a point-in-time
 * universe with any floor t 0.9-2.4 and a negative middle third. On capital reserved for the positions the
 * rule actually holds, that is 1-3% a year, and 13 of 64 episodes saw the perp +33% against the short.
 * Verdict: paper only. The HL-spot-only version (A1) failed its holdout (t 1.05) because it rarely triggers.
 * So the card shows the signal, the hedge venue each coin needs, and a fixed-unit paper book marked at the
 * oracle, with the round-5 guardrails (position cap, hard stop), and sends the perp leg to the terminal.
 * The reverse side (long perp when funding is deeply negative) needs a spot borrow: not run.
 */
import { slippageBps } from "./flush";

export const CARRY = {
  windowHours: 72,
  enterAnn: 0.5, // 50% a year
  exitAnn: 0.1,
  perpTakerBps: 4.5,
  hlSpotTakerBps: 7,
  cexSpotTakerBps: 10, // Binance / OKX / Bybit retail taker
  /** Trailing 24h notional an HL spot pair needs before it counts as a hedge venue. */
  minSpotVolUsd: 2e6,
  /** Perps thinner than this are not scanned. */
  minPerpVolUsd: 5e6,
  /** Round-5 guardrails for the paper book: at most this many positions open, first come. */
  maxPositions: 8,
  /** Hard stop: close both legs when the perp mark is this far above the short's entry (not in the backtest). */
  stopMove: 0.25,
  holdout: {
    window: "2025-07-01..2026-12-13",
    /** Round 4 as frozen: short perp + long spot at the oracle, 48 coins, Binance fee everywhere, no venue check. */
    cex: { bpsWeek: 17.8, t: 8.7, worstWeek: -18.3, activeWeeks: 52, weeks: 76, coinsPositive: "36 of 48", verdict: "PASS on paper" as const },
    /** Round 5: hedge on the cheapest of Binance/OKX/Kraken/Coinbase listed at entry, corrected cost booking. */
    pit: { bpsWeek: 12.4, t: 4.75, worstWeek: -32.5, activeWeeks: 52, weeks: 76, xmrShare: 0.74, pctYrReserved: 2.2, verdict: "PAPER ONLY" as const },
    /** Round 5: same, skipping coins whose trailing-7-day median HL perp volume is under $0.5M per 4h. */
    liq: { bpsWeek: 11.0, t: 2.6, activeWeeks: 45 },
    /** Same rule hedged with Hyperliquid's own spot pairs (HYPE, PURR, Unit tokens). */
    hl: { bpsWeek: 10.7, t: 1.05, worstWeek: -245, activeWeeks: 30, weeks: 76, verdict: "FAILED" as const },
    /** Episodes in which the perp traded 33% or more above the short's entry, of 64. */
    squeezes: "13 of 64",
    bar: 2.24,
  },
};

export const annualise = (hourlyRate: number) => hourlyRate * 24 * 365;
/** Funding collected per day by the short, in bps of gross notional (the perp is half the gross). */
export const carryPerDayBps = (ann: number) => (ann / 365 / 2) * 1e4;

export type CarryState = "off" | "enter" | "hold" | "exit";

export interface CarrySignal {
  /** Trailing mean of the last 72 hourly prints, annualised. */
  meanAnn: number;
  prints: number;
  state: CarryState;
}

/** The frozen rule on the last 72 completed hourly prints (oldest first). Needs the full window. */
export function carrySignal(hourlyRates: number[], holding: boolean): CarrySignal | null {
  const w = hourlyRates.slice(-CARRY.windowHours);
  if (w.length < CARRY.windowHours) return null;
  const meanAnn = annualise(w.reduce((a, b) => a + b, 0) / w.length);
  const state: CarryState = holding ? (meanAnn < CARRY.exitAnn ? "exit" : "hold") : meanAnn > CARRY.enterAnn ? "enter" : "off";
  return { meanAnn, prints: w.length, state };
}

const SPOT_SPECIAL: Record<string, string> = { UFART: "FARTCOIN", UBONK: "kBONK", UVIRT: "VIRTUAL", HXMR: "XMR", XMR2: "XMR", UPUMP: "PUMP" };
/** The perp a Hyperliquid spot base token hedges, or null when it has no perp twin (HYPE, PURR, Unit tokens U<coin>). */
export function spotTwin(baseToken: string): string | null {
  if (SPOT_SPECIAL[baseToken]) return SPOT_SPECIAL[baseToken];
  if (baseToken === "HYPE" || baseToken === "PURR") return baseToken;
  if (/^U[A-Z0-9]{2,}$/.test(baseToken) && !baseToken.startsWith("USD")) return baseToken.slice(1); // Unit tokens, not USDC/USDT0/USDE
  return null;
}

export type Hedge = "hl-spot" | "cex-spot";

export interface CarryPosition {
  coin: string;
  hedge: Hedge;
  /** Hour the position went live (ms, on the hour). */
  openedT: number;
  perpEntry: number;
  /** Oracle (CEX composite) or HL spot mid at entry, whichever the hedge uses. */
  spotEntry: number;
  signalAtOpen: number;
  /** Funding collected so far, bps of gross. */
  fundingBps: number;
  prints: number;
  /** Settlement time of the last funding print credited. */
  accruedT: number;
  /** Mark-to-market of the two legs, bps of gross. */
  basisBps: number;
  costBps: number;
  closedT?: number;
  perpExit?: number;
  spotExit?: number;
  netBps?: number;
}

const slip = (coin: string) => (coin === "BTC" || coin === "ETH" ? 1 : slippageBps(coin));
/** One side's cost (entry or exit) per $1 gross: half the gross is the perp, half the spot. */
export const sideCostBps = (coin: string, hedge: Hedge) => 0.5 * (CARRY.perpTakerBps + slip(coin)) + 0.5 * ((hedge === "hl-spot" ? CARRY.hlSpotTakerBps : CARRY.cexSpotTakerBps) + slip(coin));

export function openPosition(coin: string, hedge: Hedge, t: number, perpPx: number, spotPx: number, signalAnn: number): CarryPosition {
  return { coin, hedge, openedT: t, perpEntry: perpPx, spotEntry: spotPx, signalAtOpen: signalAnn, fundingBps: 0, prints: 0, accruedT: t, basisBps: 0, costBps: sideCostBps(coin, hedge) };
}

/** Credit one hourly funding print, settled at `t`, to the short (a negative rate is paid by the short). */
export function accrueFunding(p: CarryPosition, hourlyRate: number, t: number): CarryPosition {
  if (t <= p.accruedT) return p;
  return { ...p, fundingBps: p.fundingBps + hourlyRate * 0.5 * 1e4, prints: p.prints + 1, accruedT: t }; // the short receives a positive rate
}

/** Short perp, long spot, one unit each: the hedge gains what the perp loses, less the premium move. */
export const basisBps = (p: CarryPosition, perpPx: number, spotPx: number) => 0.5 * (-(perpPx / p.perpEntry - 1) + (spotPx / p.spotEntry - 1)) * 1e4;

export function markPosition(p: CarryPosition, perpPx: number, spotPx: number): CarryPosition {
  return { ...p, basisBps: basisBps(p, perpPx, spotPx) };
}

export function closePosition(p: CarryPosition, t: number, perpPx: number, spotPx: number): CarryPosition {
  const costBps = p.costBps + sideCostBps(p.coin, p.hedge);
  const b = basisBps(p, perpPx, spotPx);
  return { ...p, closedT: t, perpExit: perpPx, spotExit: spotPx, basisBps: b, costBps, netBps: p.fundingBps + b - costBps };
}

export const positionNet = (p: CarryPosition) => p.netBps ?? p.fundingBps + p.basisBps - p.costBps;

export interface CarryTally {
  episodes: number;
  closed: number;
  /** Sum of net over all positions, open ones marked, bps of gross per unit position. */
  totalBps: number;
  /** Calendar weeks with at least one position live. */
  activeWeeks: number;
  /** Mean of (sum of net per $1 gross kept deployed) over active weeks, comparable to the holdout figure. */
  bpsPerActiveWeek: number;
  fundingBps: number;
  basisBps: number;
  costBps: number;
  worstWeek: number;
}

/**
 * Weekly P&L per $1 gross, the holdout's unit: each hour's net is divided by the number of positions open
 * that hour. Hourly P&L is approximated as the position's net spread evenly over its hours.
 */
export function carryTally(positions: CarryPosition[], now: number): CarryTally {
  const H = 3_600_000;
  const perHour = new Map<number, { net: number; n: number }>();
  let funding = 0, basis = 0, cost = 0, total = 0;
  for (const p of positions) {
    const end = p.closedT ?? Math.floor(now / H) * H;
    const hours = Math.max(1, Math.round((end - p.openedT) / H));
    const net = positionNet(p);
    funding += p.fundingBps; basis += p.basisBps; cost += p.costBps; total += net;
    for (let h = 0; h < hours; h++) {
      const k = p.openedT + h * H;
      const cur = perHour.get(k) ?? { net: 0, n: 0 };
      cur.net += net / hours; cur.n += 1; perHour.set(k, cur);
    }
  }
  const weeks = new Map<number, number>();
  for (const [k, v] of perHour) { const wk = Math.floor(k / (7 * 86_400_000)); weeks.set(wk, (weeks.get(wk) ?? 0) + v.net / v.n); }
  const w = [...weeks.values()];
  return {
    episodes: positions.length, closed: positions.filter((p) => p.closedT !== undefined).length, totalBps: total,
    activeWeeks: w.length, bpsPerActiveWeek: w.length ? w.reduce((a, b) => a + b, 0) / w.length : 0,
    fundingBps: funding, basisBps: basis, costBps: cost, worstWeek: w.length ? Math.min(...w) : 0,
  };
}
