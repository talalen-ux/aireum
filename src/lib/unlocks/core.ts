/**
 * Token unlocks: the one rule of round 6 (and of six rounds) that passed its holdout, qualified.
 *
 * Rule as frozen (research_notes/edge/frozen/r6/H4_unlocks/cand_short_into_unlock_5d.py): for every protocol in
 * DefiLlama's unlock index, cliff unlocks summed per UTC day; keep days where the unlocked tokens are at least 0.5% of
 * circulating supply and no other cliff of 0.25%+ falls within 14 days; short the perp at the daily open of T-5
 * (00:00 UTC), cover at the daily open of the unlock day T; 15 bps round trip plus funding. Everything in the signal is
 * known from the published schedule.
 *
 * Why it should exist: recipients who will get tokens hedge ahead of the date and traders front-run them, so the drop
 * concentrates in the last week; since 2022 the post-unlock drift has gone (the market prices the unlock after it lands)
 * but the pre-unlock drop has not.
 *
 * Research (2026-12-15): development validation 2024-01..2025-06 n 399, +306 bps/event, t 3.3 (exit-week clustered),
 * price-only twin (same coin, random date, same 5-day short) +159. Single holdout 2025-07-01..2026-12-13: n 638,
 * +238 bps/event, t 3.26, hit 62.5%, positive in 3 of 3 thirds, twin +132 (t 2.33). The qualification: the twin alone
 * clears the bar, so about 55% of the P&L is the drift of these coins in a bear; the unlock-specific excess is +106
 * bps/event at t 1.45, which does not clear 2.24 on its own. Train 2020-23 was weak (+63, t 0.6) and 2021 unlocks were
 * bought. Treat it as: a real structural effect, short-biased, with its direction-neutral part not yet proven.
 */
export const UNLOCK = {
  minShare: 0.005,
  isoShare: 0.0025,
  isoDays: 14,
  entryDays: 5,
  /** Round trip, bps: taker both sides plus slippage, as in the protocol. */
  costRt: 15,
  /** Only trade the symbol if it has at least this many days of trading before entry (frozen rule). */
  minAgeDays: 30,
  research: {
    date: "2026-12-15",
    dev: { window: "2024-01..2025-06", n: 399, bps: 305.6, t: 3.32, twinBps: 159.4, twinT: 2.38 },
    train: { window: "2020-01..2023-12", n: 263, bps: 63.4, t: 0.6 },
    holdout: { window: "2025-07-01..2026-12-13", n: 638, bps: 238.0, t: 3.26, hit: 0.625, thirds: [244.6, 193.8, 279.9] as [number, number, number], twinBps: 132.3, twinT: 2.33, excessBps: 106, excessT: 1.45, fundingBps: -20.3, medianBps: 249, markets: 84, hl: { n: 391, bps: 282, t: 3.92 }, binance: { n: 247, bps: 168, t: 1.37 }, top5Share: 0.37, exTop5Bps: 172.6 },
    /** Abnormal (coin minus BTC) return over T-7..T-1 by year, bps, isolated unlocks of 1%+. */
    preDropByYear: { 2021: 39, 2022: -545, 2023: -384, 2024: -319, 2025: -593 } as Record<number, number>,
    /** Second verifier (VERIFY2.md): the same 638 holdout events hedged. Two more declared holdout looks (14 in all; Bonferroni bar z 2.69). */
    hedged: {
      btc: { bps: 153, t: 2.56, hit: 0.62, thirds: [184, 109, 170] as [number, number, number], devBps: 391, devT: 5.39 },
      basket: { bps: 57, t: 1.12, hit: 0.59, thirds: [12, 81, 74] as [number, number, number], devBps: 145, devT: 3.74 },
      top10ShareOfNet: 0.62,
      exTop10Bps: 113,
      exTop10T: 1.4,
      /** Basket-hedged bps by cliff share bucket: 0.5-1%, 1-3%, 3-10%, 10%+ (n 59). Post-hoc cut, forward-test hypothesis only. */
      byShareBps: { "0.5-1%": -30, "1-3%": -7, "3-10%": 30, "10%+": 522 } as Record<string, number>,
      /** Notional at 1% of the coin's Hyperliquid daily volume, USD: 10th percentile and median. */
      capacityUsd: { p10: 1200, median: 7000 },
      /** BTC-hedged bps by half-year. */
      eras: { "2024H1": 436, "2024H2": 297, "2025H1": 485, "2025H2": 176, "2026H1": 141, "2026H2": 141 } as Record<string, number>,
      lookBar: 2.69,
      eventsNeeded: 2500,
    },
    /**
     * The game (research_notes/edge/frozen/GAME_THEORY.md). Abnormal return (coin minus BTC minus the coin's own non-event
     * baseline), isolated cliffs of 0.5%+, development data only. early = T-14..T-6, window = T-5..T, post = T+1..T+7, bps;
     * com = center of mass of the pre-unlock decline, in days before the unlock.
     */
    game: {
      timing: [
        { era: "2022", n: 83, early: -508, window: -413, post: -419, com: -7.4 },
        { era: "2023", n: 113, early: -316, window: -350, post: -216, com: -6.4 },
        { era: "2024", n: 166, early: 75, window: -263, post: -129, com: -4.2 },
        { era: "2025H1", n: 89, early: -107, window: -477, post: -145, com: -4.6 },
      ],
      players: [
        { who: "Recipients (team, investors, foundation)", forced: "Partly", move: "Know the date months ahead; sell OTC or hedge on the perp before the date, so the sale no longer lands on the day" },
        { who: "Longs who hold through", forced: "No", move: "The payer: they hold a coin whose supply grows on a public date. They stop paying once the calendar is common knowledge" },
        { who: "Calendar shorts (this rule)", forced: "No", move: "Read the same weekly unlock lists and short the same final window, so they split one shrinking move" },
        { who: "Market makers", forced: "No", move: "Widen and lean their quotes into the date; collect the spread from both sides" },
      ],
    },
    bar: 2.24,
    verdict: "NOT PROMOTED: BTC-hedged t 2.56 clears 2.24 but not the 14-look bar of 2.69; against a matched alt basket the unlock-specific excess is +57 bps, t 1.12",
  },
};

/** One scheduled cliff-unlock day for one token, as the rule sees it. */
export interface UnlockEvent {
  slug: string;
  symbol: string;
  name: string;
  /** Unlock day, ms at 00:00 UTC. */
  t: number;
  tokens: number;
  /** Tokens unlocked as a share of circulating supply. */
  share: number;
  usd: number;
  mcap: number;
  price: number;
  /** DefiLlama's own flag: "scheduled" cliffs vs those it derived from continuous schedules. */
  kind: string;
  isolated: boolean;
  recipients: string[];
}

interface IndexEvent { timestamp: number; unlockType?: string; noOfTokens?: number[]; kind?: string; category?: string }
interface IndexProtocol {
  protocolSlug?: string; name?: string; circSupply?: number; mcap?: number;
  tokenPrice?: { symbol?: string; price?: number }[];
  events?: IndexEvent[];
  unlockEvents?: { timestamp: number; cliffAllocations?: { recipient?: string; amount?: number }[] }[];
}

const DAY = 86_400_000;
export const dayOf = (ms: number) => Math.floor(ms / DAY) * DAY;

/**
 * Cliff-unlock days with the rule's share and isolation flags, for every protocol in the index, inside
 * [now - backDays, now + fwdDays]. Share uses today's circulating supply (the frozen rule used supply at T-1; for the
 * calendar ahead that is the same number, for the recent past it is slightly higher, which understates the share).
 */
export function parseIndex(data: unknown, now: number, backDays = 60, fwdDays = 60): UnlockEvent[] {
  const out: UnlockEvent[] = [];
  if (!Array.isArray(data)) return out;
  const lo = dayOf(now) - backDays * DAY, hi = dayOf(now) + fwdDays * DAY;
  for (const p of data as IndexProtocol[]) {
    const symbol = p.tokenPrice?.[0]?.symbol?.toUpperCase();
    const circ = Number(p.circSupply);
    if (!p.protocolSlug || !symbol || !(circ > 0) || !Array.isArray(p.events)) continue;
    const perDay = new Map<number, { tokens: number; kind: string }>();
    for (const e of p.events) {
      if (e.unlockType !== "cliff") continue;
      const amt = Number(e.noOfTokens?.[0]);
      if (!(amt > 0) || !(e.timestamp > 0)) continue;
      const d = dayOf(e.timestamp * 1000);
      const cur = perDay.get(d) ?? { tokens: 0, kind: e.kind ?? "" };
      cur.tokens += amt;
      if (e.kind === "scheduled") cur.kind = "scheduled";
      perDay.set(d, cur);
    }
    if (!perDay.size) continue;
    const days = [...perDay.keys()].sort((a, b) => a - b);
    const share = (d: number) => perDay.get(d)!.tokens / circ;
    const price = Number(p.tokenPrice?.[0]?.price) || 0;
    for (const d of days) {
      const s = share(d);
      if (s < UNLOCK.minShare || d < lo || d > hi) continue;
      const isolated = days.every((o) => o === d || Math.abs(o - d) > UNLOCK.isoDays * DAY || share(o) < UNLOCK.isoShare);
      const alloc = p.unlockEvents?.find((u) => dayOf(u.timestamp * 1000) === d)?.cliffAllocations ?? [];
      const recipients = [...new Set(alloc.map((a) => a.recipient).filter((r): r is string => !!r))].slice(0, 4);
      out.push({ slug: p.protocolSlug, symbol, name: p.name ?? p.protocolSlug, t: d, tokens: perDay.get(d)!.tokens, share: s, usd: perDay.get(d)!.tokens * price, mcap: Number(p.mcap) || 0, price, kind: perDay.get(d)!.kind, isolated, recipients });
    }
  }
  return out.sort((a, b) => a.t - b.t || b.share - a.share);
}

export type Stage = "watch" | "open" | "done";

/** Where an event sits on the rule's clock: before the T-5 entry, inside the short window, or past the unlock. */
export function stageOf(ev: { t: number }, now: number): { stage: Stage; entryT: number; daysToEntry: number; daysToUnlock: number } {
  const entryT = ev.t - UNLOCK.entryDays * DAY;
  const stage: Stage = now < entryT ? "watch" : now < ev.t ? "open" : "done";
  return { stage, entryT, daysToEntry: (entryT - now) / DAY, daysToUnlock: (ev.t - now) / DAY };
}

/** The Hyperliquid perp name for a token symbol, if the universe lists it directly or with the k-prefix (kPEPE). */
export function hlName(symbol: string, universe: ReadonlySet<string>): string | null {
  if (universe.has(symbol)) return symbol;
  const k = `k${symbol}`;
  if (universe.has(k)) return k;
  return null;
}

/** Net bps of one replayed short: price move from entry open to exit, plus funding received, minus the round trip. */
export function shortNetBps(entryPx: number, exitPx: number, fundingBps: number): number {
  return ((entryPx - exitPx) / entryPx) * 1e4 + fundingBps - UNLOCK.costRt;
}

export interface ReplayRow { symbol: string; coin: string; t: number; entryT: number; share: number; entryPx: number; exitPx: number; fundingBps: number; netBps: number; closed: boolean }

export function replayTally(rows: ReplayRow[]) {
  const closed = rows.filter((r) => r.closed);
  const n = closed.length;
  const mean = n ? closed.reduce((a, r) => a + r.netBps, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(closed.reduce((a, r) => a + (r.netBps - mean) ** 2, 0) / (n - 1)) : 0;
  const hit = n ? closed.filter((r) => r.netBps > 0).length / n : 0;
  return { n, mean, hit, t: n > 1 && sd > 0 ? mean / (sd / Math.sqrt(n)) : 0, open: rows.length - n, openBps: rows.filter((r) => !r.closed).reduce((a, r) => a + r.netBps, 0) };
}
