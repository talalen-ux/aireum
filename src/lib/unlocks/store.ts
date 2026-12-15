"use client";

import { create } from "zustand";
import { hlName, shortNetBps, stageOf, UNLOCK, type ReplayRow, type UnlockEvent } from "./core";

const INFO = "https://api.hyperliquid.xyz/info";
const DAY = 86_400_000;
const REPLAY_DAYS = 60;

async function info(body: unknown, tries = 4): Promise<unknown> {
  for (let i = 0; ; i++) {
    const r = await fetch(INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return r.json();
    if (r.status !== 429 || i >= tries) throw new Error(`Hyperliquid HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, 1500 * 2 ** i));
  }
}

export interface CalendarRow extends UnlockEvent {
  coin: string | null;
  stage: "watch" | "open" | "done";
  entryT: number;
  daysToEntry: number;
  daysToUnlock: number;
  mark: number | null;
}

interface State {
  started: boolean;
  loading: boolean;
  error: string | null;
  source: string;
  asOf: number;
  protocols: number;
  events: UnlockEvent[];
  universe: string[];
  mids: Record<string, number>;
  rows: CalendarRow[];
  replay: ReplayRow[];
  replayDone: boolean;
  start(): Promise<void>;
  refresh(): Promise<void>;
}

/** Entry open at T-5 00:00 UTC and exit open at T (or the live mid while the window is open), from Hyperliquid's own daily candles. */
async function replayOne(ev: UnlockEvent, coin: string, now: number, mid: number | undefined): Promise<ReplayRow | null> {
  const { entryT } = stageOf(ev, now);
  const raw = (await info({ type: "candleSnapshot", req: { coin, interval: "1d", startTime: entryT - 40 * DAY, endTime: Math.min(ev.t, now) + DAY } })) as { t: number; o: string; v: string }[];
  if (!Array.isArray(raw)) return null;
  const traded = raw.filter((c) => Number(c.v) > 0);
  const first = traded[0]?.t ?? Infinity;
  if (entryT - first < UNLOCK.minAgeDays * DAY) return null; // the rule wants 30 days of trading before entry
  const entry = raw.find((c) => c.t === entryT);
  if (!entry || !(Number(entry.o) > 0)) return null;
  const closed = now >= ev.t;
  let exitPx: number;
  if (closed) {
    const exit = raw.find((c) => c.t === ev.t);
    if (!exit) return null;
    exitPx = Number(exit.o);
  } else {
    if (!(mid && mid > 0)) return null;
    exitPx = mid;
  }
  const fh = (await info({ type: "fundingHistory", coin, startTime: entryT, endTime: Math.min(ev.t, now) })) as { time: number; fundingRate: string }[];
  const fundingBps = Array.isArray(fh) ? fh.reduce((a, f) => a + Number(f.fundingRate) * 1e4, 0) : 0; // short receives positive funding
  return { symbol: ev.symbol, coin, t: ev.t, entryT, share: ev.share, entryPx: Number(entry.o), exitPx, fundingBps, netBps: shortNetBps(Number(entry.o), exitPx, fundingBps), closed };
}

export const useUnlocks = create<State>((set, get) => {
  const build = () => {
    const { events, universe, mids } = get();
    const now = Date.now();
    const U = new Set(universe);
    const rows: CalendarRow[] = events.map((ev) => {
      const coin = hlName(ev.symbol, U);
      const s = stageOf(ev, now);
      return { ...ev, coin, ...s, mark: coin ? mids[coin] ?? null : null };
    });
    set({ rows });
    return rows;
  };
  const replay = async (rows: CalendarRow[]) => {
    const now = Date.now();
    const todo = rows.filter((r) => r.coin && r.isolated && r.stage !== "watch" && r.t >= now - REPLAY_DAYS * DAY);
    const out: ReplayRow[] = [];
    let i = 0;
    const worker = async () => {
      while (i < todo.length) {
        const r = todo[i++];
        try {
          const row = await replayOne(r, r.coin!, now, get().mids[r.coin!]);
          if (row) out.push(row);
        } catch { /* skip the coin */ }
        set({ replay: [...out].sort((a, b) => b.entryT - a.entryT) });
        await new Promise((res) => setTimeout(res, 350));
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    set({ replay: [...out].sort((a, b) => b.entryT - a.entryT), replayDone: true });
  };
  const refresh = async () => {
    set({ loading: true, error: null });
    try {
      const [cal, meta, mids] = await Promise.all([
        fetch("/api/unlocks").then((r) => r.json()) as Promise<{ status: string; reason?: string; source?: string; protocols?: number; events?: UnlockEvent[]; asOf: number }>,
        info({ type: "meta" }) as Promise<{ universe: { name: string }[] }>,
        info({ type: "allMids" }) as Promise<Record<string, string>>,
      ]);
      if (cal.status !== "ok" || !cal.events) throw new Error(cal.reason ?? "unlock calendar unavailable");
      set({ events: cal.events, source: cal.source ?? "", protocols: cal.protocols ?? 0, asOf: cal.asOf, universe: meta.universe.map((u) => u.name), mids: Object.fromEntries(Object.entries(mids).map(([k, v]) => [k, Number(v)])), loading: false });
      const rows = build();
      set({ replayDone: false });
      await replay(rows);
    } catch (e) {
      set({ loading: false, error: (e as Error).message });
    }
  };
  return {
    started: false, loading: false, error: null, source: "", asOf: 0, protocols: 0, events: [], universe: [], mids: {}, rows: [], replay: [], replayDone: false,
    refresh,
    async start() {
      if (get().started) return;
      set({ started: true });
      await refresh();
      setInterval(async () => {
        try {
          const mids = (await info({ type: "allMids" })) as Record<string, string>;
          set({ mids: Object.fromEntries(Object.entries(mids).map(([k, v]) => [k, Number(v)])) });
          build();
        } catch { /* keep the old marks */ }
      }, 60_000);
    },
  };
});
