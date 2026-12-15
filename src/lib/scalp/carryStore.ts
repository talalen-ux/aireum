"use client";

import { create } from "zustand";
import { accrueFunding, annualise, CARRY, carrySignal, closePosition, markPosition, openPosition, spotTwin, type CarryPosition, type CarrySignal, type Hedge } from "./carry";

const INFO = "https://api.hyperliquid.xyz/info";
const STORE_KEY = "atlas:scalp:carry";
const HOUR = 3_600_000;
const MAX_POSITIONS = 300;

export interface SpotPair { pair: string; volUsd: number; mid: number }

export interface CarryRow {
  coin: string;
  /** This hour's funding rate, annualised. */
  fundingNowAnn: number;
  signal: CarrySignal | null;
  premiumBps: number;
  mark: number;
  oracle: number;
  volUsd: number;
  oiUsd: number;
  /** Hyperliquid's own spot pair for the coin, when it has one. */
  spot: SpotPair | null;
  /** The hedge the paper book would use: HL spot when it is liquid enough, else spot on another venue at the oracle. */
  hedge: Hedge;
  /** Next hour's action already decided by the rule, if any. */
  pending: "open" | "close" | null;
}

interface Pending { coin: string; action: "open" | "close"; at: number; signal: number }
interface Persisted { since: number; positions: CarryPosition[]; pending: Pending[]; hours: number }

interface State {
  started: boolean;
  error: string | null;
  /** When the last hourly funding refresh completed. */
  refreshedAt: number;
  since: number;
  hours: number;
  rows: CarryRow[];
  /** Annualised funding across all scanned perps, median. */
  medianAnn: number;
  positions: CarryPosition[];
  start(): Promise<void>;
  reset(): void;
}

async function info(body: unknown): Promise<unknown> {
  for (let i = 0; ; i++) {
    const r = await fetch(INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return r.json();
    if (r.status !== 429 || i >= 4) throw new Error(`Hyperliquid HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, 1500 * 2 ** i));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const load = (): Persisted => {
  try { const raw = localStorage.getItem(STORE_KEY); if (raw) return { pending: [], hours: 0, ...(JSON.parse(raw) as Partial<Persisted>) } as Persisted; } catch { /* fresh */ }
  return { since: Date.now(), positions: [], pending: [], hours: 0 };
};

interface Ctx { funding: number; premium: number; oracle: number; mark: number; volUsd: number; oiUsd: number }

export const useCarry = create<State>((set, get) => {
  const saved = typeof window === "undefined" ? { since: 0, positions: [], pending: [], hours: 0 } : load();
  let pending: Pending[] = saved.pending;
  const persist = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify({ since: get().since, positions: get().positions.slice(-MAX_POSITIONS), pending, hours: get().hours } satisfies Persisted)); } catch { /* storage full */ } };

  const ctx: Record<string, Ctx> = {};
  const rates: Record<string, { t: number; r: number }[]> = {}; // settled hourly prints, oldest first
  const spot: Record<string, SpotPair> = {};
  let lastHourDone = 0;

  const scanned = () => {
    const held = new Set(get().positions.filter((p) => p.closedT === undefined).map((p) => p.coin));
    return Object.keys(ctx).filter((c) => ctx[c].volUsd >= CARRY.minPerpVolUsd || held.has(c));
  };
  const hedgeFor = (coin: string): Hedge => (spot[coin] && spot[coin].volUsd >= CARRY.minSpotVolUsd ? "hl-spot" : "cex-spot");
  const spotPx = (coin: string, hedge: Hedge) => (hedge === "hl-spot" && spot[coin]?.mid > 0 ? spot[coin].mid : ctx[coin]?.oracle ?? 0);

  const refreshCtx = async () => {
    const [meta, ctxs] = (await info({ type: "metaAndAssetCtxs" })) as [{ universe: { name: string; isDelisted?: boolean }[] }, Record<string, string>[]];
    meta.universe.forEach((u, i) => {
      const c = ctxs[i];
      if (!c || u.isDelisted) return;
      const mark = Number(c.markPx), oracle = Number(c.oraclePx);
      if (!(mark > 0) || !(oracle > 0)) return;
      ctx[u.name] = { funding: Number(c.funding) || 0, premium: Number(c.premium) || 0, oracle, mark, volUsd: Number(c.dayNtlVlm) || 0, oiUsd: (Number(c.openInterest) || 0) * mark };
    });
  };
  const refreshSpot = async () => {
    const [sm, sc] = (await info({ type: "spotMetaAndAssetCtxs" })) as [{ tokens: { index: number; name: string }[]; universe: { name: string; tokens: [number, number] }[] }, { coin: string; dayNtlVlm: string; midPx?: string; markPx?: string }[]];
    const tok = new Map(sm.tokens.map((t) => [t.index, t.name]));
    const byName = new Map(sm.universe.map((u) => [u.name, u]));
    for (const c of sc) {
      const u = byName.get(c.coin);
      if (!u || tok.get(u.tokens[1]) !== "USDC") continue;
      const base = tok.get(u.tokens[0]) ?? "";
      const perp = spotTwin(base);
      if (!perp) continue;
      const vol = Number(c.dayNtlVlm) || 0, mid = Number(c.midPx ?? c.markPx) || 0;
      if (!spot[perp] || spot[perp].volUsd < vol) spot[perp] = { pair: `${base}/USDC`, volUsd: vol, mid };
    }
  };
  const refreshRates = async (coins: string[]) => {
    const start = Date.now() - (CARRY.windowHours + 3) * HOUR;
    for (const coin of coins) {
      try {
        const out = (await info({ type: "fundingHistory", coin, startTime: start })) as { time: number; fundingRate: string }[];
        rates[coin] = out.map((o) => ({ t: Number(o.time), r: Number(o.fundingRate) || 0 })).filter((o) => o.t > 0).sort((a, b) => a.t - b.t).slice(-(CARRY.windowHours + 8));
      } catch { /* keep the previous window */ }
      await sleep(100);
    }
  };

  const publish = () => {
    const open = new Set(get().positions.filter((p) => p.closedT === undefined).map((p) => p.coin));
    const hourEnd = Math.floor(Date.now() / HOUR) * HOUR;
    const rows: CarryRow[] = scanned().map((coin) => {
      const c = ctx[coin];
      const settled = (rates[coin] ?? []).filter((x) => x.t <= hourEnd).map((x) => x.r);
      const pend = pending.find((p) => p.coin === coin);
      return { coin, fundingNowAnn: annualise(c.funding), signal: carrySignal(settled, open.has(coin)), premiumBps: c.premium * 1e4, mark: c.mark, oracle: c.oracle, volUsd: c.volUsd, oiUsd: c.oiUsd, spot: spot[coin] ?? null, hedge: hedgeFor(coin), pending: pend?.action ?? null };
    });
    const anns = Object.values(ctx).filter((c) => c.volUsd >= CARRY.minPerpVolUsd).map((c) => annualise(c.funding)).sort((a, b) => a - b);
    set({ rows, medianAnn: anns.length ? anns[Math.floor(anns.length / 2)] : 0 });
  };

  /** Every minute: mark the open positions at the current prices. */
  const minuteTick = async () => {
    try { await refreshCtx(); } catch { /* keep the last marks */ }
    set((s) => ({ positions: s.positions.map((p) => (p.closedT === undefined && ctx[p.coin] ? markPosition(p, ctx[p.coin].mark, spotPx(p.coin, p.hedge)) : p)) }));
    publish();
  };

  /**
   * Just after each hour: credit the print that settled, execute what last hour decided, then decide
   * next hour's actions from the 72 settled prints. Entries and exits are therefore one hour after the
   * signal, as in the frozen rule.
   */
  const hourTick = async () => {
    const hourEnd = Math.floor(Date.now() / HOUR) * HOUR;
    if (hourEnd <= lastHourDone) return;
    try { await refreshCtx(); } catch { return; }
    try { await refreshSpot(); } catch { /* keep the last spot map */ }
    await refreshRates(scanned());
    if (!scanned().every((c) => (rates[c] ?? []).some((x) => x.t >= hourEnd - 60_000))) {
      // the hour's prints are not all in yet; try again in a few minutes without consuming the hour
      if (Date.now() - hourEnd < 20 * 60_000) { setTimeout(hourTick, 3 * 60_000); return; }
    }
    lastHourDone = hourEnd;
    let positions = get().positions.map((p) => {
      if (p.closedT !== undefined) return p;
      let q = p;
      for (const x of rates[p.coin] ?? []) if (x.t > p.accruedT && x.t <= hourEnd) q = accrueFunding(q, x.r, x.t);
      return q;
    });
    // execute last hour's decisions
    const due = pending.filter((p) => p.at <= hourEnd);
    pending = pending.filter((p) => p.at > hourEnd);
    for (const d of due) {
      const c = ctx[d.coin];
      if (!c) continue;
      if (d.action === "open" && !positions.some((p) => p.coin === d.coin && p.closedT === undefined)) {
        if (positions.filter((p) => p.closedT === undefined).length >= CARRY.maxPositions) continue; // round-5 cap, first come
        const hedge = hedgeFor(d.coin);
        positions = [...positions, openPosition(d.coin, hedge, hourEnd, c.mark, spotPx(d.coin, hedge), d.signal)].slice(-MAX_POSITIONS);
      } else if (d.action === "close") {
        positions = positions.map((p) => (p.coin === d.coin && p.closedT === undefined ? closePosition(p, hourEnd, c.mark, spotPx(d.coin, p.hedge)) : p));
      }
    }
    // hard stop: a short squeezed this far is closed now, not at the next signal (round-5 guardrail)
    positions = positions.map((p) => (p.closedT === undefined && ctx[p.coin] && ctx[p.coin].mark >= p.perpEntry * (1 + CARRY.stopMove) ? closePosition(p, hourEnd, ctx[p.coin].mark, spotPx(p.coin, p.hedge)) : p));
    // decide next hour's actions
    const open = new Set(positions.filter((p) => p.closedT === undefined).map((p) => p.coin));
    for (const coin of scanned()) {
      const settled = (rates[coin] ?? []).filter((x) => x.t <= hourEnd).map((x) => x.r);
      const sig = carrySignal(settled, open.has(coin));
      if (!sig || pending.some((p) => p.coin === coin)) continue;
      if (sig.state === "enter") pending.push({ coin, action: "open", at: hourEnd + HOUR, signal: sig.meanAnn });
      else if (sig.state === "exit") pending.push({ coin, action: "close", at: hourEnd + HOUR, signal: sig.meanAnn });
    }
    set({ positions: positions.map((p) => (p.closedT === undefined && ctx[p.coin] ? markPosition(p, ctx[p.coin].mark, spotPx(p.coin, p.hedge)) : p)), hours: get().hours + 1, refreshedAt: Date.now() });
    persist();
    publish();
  };

  return {
    started: false, error: null, refreshedAt: 0, since: saved.since, hours: saved.hours, rows: [], medianAnn: 0, positions: saved.positions,

    async start() {
      if (get().started) return;
      set({ started: true, error: null });
      try {
        await refreshCtx();
        try { await refreshSpot(); } catch { /* spot map is optional */ }
        publish();
        await refreshRates(scanned());
        set({ refreshedAt: Date.now() });
        publish();
        persist();
        const hourEnd = Math.floor(Date.now() / HOUR) * HOUR;
        lastHourDone = hourEnd; // the current hour's book-keeping starts at the next boundary
        const alignMinute = () => { const now = Date.now(); setTimeout(() => { minuteTick(); alignMinute(); }, 60_000 - (now % 60_000) + 2000); };
        const alignHour = () => { const now = Date.now(); setTimeout(() => { hourTick(); alignHour(); }, HOUR - (now % HOUR) + 75_000); };
        alignMinute(); alignHour();
      } catch (e) {
        set({ error: (e as Error).message, started: false });
      }
    },
    reset() { pending = []; set({ positions: [], hours: 0, since: Date.now() }); persist(); publish(); },
  };
});
