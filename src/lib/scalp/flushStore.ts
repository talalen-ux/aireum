"use client";

import { create } from "zustand";
import { loadUniverse } from "../hyperliquid/universe";
import { parseCandles, type Candle } from "../turns/core";
import { advanceDonchian, dailyNotional, donchianState, exitDue, FLUSH, FLUSH_UNIVERSE, flushLevel, hlTick, settle, type DonchianState, type DonchianTrade, type FlushFill, type FlushLevel } from "./flush";

const INFO = "https://api.hyperliquid.xyz/info";
const WS = "wss://api.hyperliquid.xyz/ws";
const STORE_KEY = "atlas:scalp:flush";
const DONCHIAN_COINS = ["BTC", "ETH"];
const MAX_FILLS = 1000;

export interface Resting {
  coin: string;
  level: FlushLevel;
  /** Why the bid is not resting, or null when it is. */
  blocked: string | null;
  price: number;
  notionalUsd: number | null;
}

interface Persisted { since: number; fills: FlushFill[]; donchian: DonchianTrade[]; minutesResting: number }

interface State {
  started: boolean;
  ws: "off" | "connecting" | "live" | "down";
  error: string | null;
  since: number;
  /** Where each coin's bid would rest this minute, and whether it does. */
  resting: Record<string, Resting>;
  fills: FlushFill[];
  minutesResting: number;
  /** Last Hyperliquid print per coin. */
  last: Record<string, { px: number; t: number }>;
  donchian: Record<string, DonchianState | null>;
  donchianTrades: DonchianTrade[];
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
const snapshot = async (coin: string, interval: "1m" | "4h", n: number) => {
  const ms = interval === "1m" ? 60_000 : 4 * 3_600_000, now = Date.now();
  return parseCandles(await info({ type: "candleSnapshot", req: { coin, interval, startTime: now - n * ms, endTime: now } }));
};
const load = (): Persisted => {
  try { const raw = localStorage.getItem(STORE_KEY); if (raw) return { minutesResting: 0, donchian: [], ...(JSON.parse(raw) as Partial<Persisted>) } as Persisted; } catch { /* fresh */ }
  return { since: Date.now(), fills: [], donchian: [], minutesResting: 0 };
};

export const useFlush = create<State>((set, get) => {
  const saved = typeof window === "undefined" ? { since: 0, fills: [], donchian: [], minutesResting: 0 } : load();
  const persist = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify({ since: get().since, fills: get().fills.slice(-MAX_FILLS), donchian: get().donchianTrades.slice(-200), minutesResting: get().minutesResting } satisfies Persisted)); } catch { /* storage full */ } };

  const c1m: Record<string, Candle[]> = {}; // completed and current 1m candles per coin, oldest first
  const c4h: Record<string, Candle[]> = {};
  const szDec: Record<string, number> = {};
  const funding: Record<string, number> = {};
  let universeAt = 0;
  const upsert = (store: Record<string, Candle[]>, coin: string, c: Candle, keep: number) => {
    const cs = store[coin] ?? (store[coin] = []);
    const last = cs[cs.length - 1];
    if (last && last.t === c.t) cs[cs.length - 1] = c;
    else if (!last || c.t > last.t) { cs.push(c); if (cs.length > keep) cs.splice(0, cs.length - keep); }
  };

  // prints arrive many times a second across 26 coins; publish the last price four times a second
  const lastPending: Record<string, { px: number; t: number }> = {};
  let lastTimer: ReturnType<typeof setTimeout> | null = null;
  const lastPx = (coin: string) => lastPending[coin]?.px ?? get().last[coin]?.px;

  /** A print at or below a resting bid: the first one opens the fill, later ones only deepen its low. */
  const onTrade = (coin: string, px: number, t: number) => {
    lastPending[coin] = { px, t };
    if (!lastTimer) lastTimer = setTimeout(() => {
      lastTimer = null;
      const batch = { ...lastPending }; for (const k of Object.keys(lastPending)) delete lastPending[k];
      set((st) => ({ last: { ...st.last, ...batch } }));
    }, 250);
    const r = get().resting[coin];
    if (!r || r.blocked || !(px <= r.level.level)) return;
    const minute = Math.floor(t / 60_000) * 60_000;
    const through = px <= r.level.level - hlTick(r.level.level, szDec[coin] ?? 0) + 1e-12;
    const open = get().fills.find((f) => f.coin === coin && f.exitTs === undefined);
    if (open) {
      if (open.minute === minute && (px < open.low || (through && !open.through))) {
        set((st) => ({ fills: st.fills.map((f) => (f === open ? { ...f, low: Math.min(f.low, px), through: f.through || through } : f)) }));
      }
      return;
    }
    const fill: FlushFill = { coin, minute, ts: t, level: r.level.level, low: px, through, fundingRate: funding[coin] ?? 0, exitDue: exitDue(minute) };
    set((st) => ({ fills: [...st.fills, fill].slice(-MAX_FILLS) }));
    persist();
  };

  function connect() {
    let sock: WebSocket;
    try { sock = new WebSocket(WS); } catch { set({ ws: "down" }); return; }
    set({ ws: "connecting" });
    sock.onopen = () => {
      set({ ws: "live" });
      for (const coin of FLUSH_UNIVERSE) {
        sock.send(JSON.stringify({ method: "subscribe", subscription: { type: "trades", coin } }));
        sock.send(JSON.stringify({ method: "subscribe", subscription: { type: "candle", coin, interval: "1m" } }));
      }
      for (const coin of DONCHIAN_COINS) sock.send(JSON.stringify({ method: "subscribe", subscription: { type: "candle", coin, interval: "4h" } }));
    };
    sock.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as { channel?: string; data?: unknown };
        if (msg.channel === "trades" && Array.isArray(msg.data)) {
          for (const tr of msg.data as { coin?: string; px?: string; time?: number }[]) { const px = Number(tr.px); if (tr.coin && px > 0) onTrade(tr.coin, px, Number(tr.time) || Date.now()); }
        } else if (msg.channel === "candle" && msg.data && typeof msg.data === "object") {
          const d = msg.data as { s?: string; i?: string };
          const [c] = parseCandles([msg.data]);
          if (!c || !d.s) return;
          if (d.i === "1m") upsert(c1m, d.s, c, 120);
          else if (d.i === "4h") { upsert(c4h, d.s, c, 2600); if (DONCHIAN_COINS.includes(d.s)) donchianTick(d.s); }
        }
      } catch { /* malformed frame */ }
    };
    sock.onclose = () => { set({ ws: "down" }); setTimeout(connect, 3000); };
    sock.onerror = () => sock.close();
  }

  /** Once a minute: recompute every coin's level, settle due exits, finalise fills of the minute just ended. */
  const minuteTick = () => {
    const now = Date.now(), minute = Math.floor(now / 60_000) * 60_000;
    const resting: Record<string, Resting> = {};
    let rests = 0;
    for (const coin of FLUSH_UNIVERSE) {
      const cs = (c1m[coin] ?? []).filter((c) => c.t < minute);
      const lv = flushLevel(cs.map((c) => c.c), szDec[coin] ?? 0);
      const price = lastPx(coin) ?? cs.at(-1)?.c ?? 0;
      const notional = dailyNotional(c4h[coin] ?? [], now);
      if (!lv) continue;
      const open = get().fills.some((f) => f.coin === coin && f.exitTs === undefined);
      const blocked = open ? "holding a fill" : !lv.calm ? `already flushing (${lv.worst10.toFixed(0)} bps in 10 min)` : notional === null ? "no 30-day volume history yet" : notional < FLUSH.liquidityUsd ? "below $5M/day" : now - universeAt > 2 * 3_600_000 ? "funding feed stale" : !(price > lv.level) ? "price already below the level" : null;
      resting[coin] = { coin, level: lv, blocked, price, notionalUsd: notional };
      if (!blocked) rests++;
    }
    let fills = get().fills;
    let changed = false;
    fills = fills.map((f) => {
      if (f.exitTs !== undefined || now < f.exitDue) return f;
      const px = lastPx(f.coin) ?? c1m[f.coin]?.at(-1)?.c;
      if (!(px && px > 0)) return f;
      changed = true;
      return settle(f, px, f.exitDue);
    });
    set({ resting, fills, minutesResting: get().minutesResting + rests });
    if (changed || rests) persist();
  };

  const donchianTick = (coin: string) => {
    const all = c4h[coin] ?? [];
    if (!all.length) return;
    const curT = Math.floor(Date.now() / (4 * 3_600_000)) * 4 * 3_600_000;
    const done = all.filter((c) => c.t < curT);
    const st = donchianState(done);
    set((s) => ({ donchian: { ...s.donchian, [coin]: st } }));
    let trades = get().donchianTrades.map((t) => (t.coin === coin ? advanceDonchian(t, all) : t));
    const open = trades.find((t) => t.coin === coin && !t.exitT);
    const cur = all.find((c) => c.t === curT);
    if (st && st.signal !== 0 && !open && cur && !trades.some((t) => t.coin === coin && t.signalT === st.t)) {
      trades = [...trades, { coin, side: st.signal, signalT: st.t, entryT: cur.t, entry: cur.o, atr: st.atr }];
    }
    if (trades !== get().donchianTrades) { set({ donchianTrades: trades }); persist(); }
  };

  return {
    started: false, ws: "off", error: null, since: saved.since, resting: {}, fills: saved.fills, minutesResting: saved.minutesResting, last: {}, donchian: {}, donchianTrades: saved.donchian,

    async start() {
      if (get().started) return;
      set({ started: true, error: null });
      try {
        const meta = (await info({ type: "meta" })) as { universe?: { name: string; szDecimals: number }[] };
        for (const u of meta.universe ?? []) szDec[u.name] = u.szDecimals;
        const refreshFunding = async () => {
          try { for (const m of await loadUniverse()) if (!m.dex) funding[m.coin] = m.funding; universeAt = Date.now(); } catch { /* keep old rates */ }
        };
        await refreshFunding();
        setInterval(refreshFunding, 10 * 60_000);
        connect();
        for (const coin of DONCHIAN_COINS) { c4h[coin] = await snapshot(coin, "4h", 2500); donchianTick(coin); }
        for (const coin of FLUSH_UNIVERSE) {
          try {
            const [m1, h4] = await Promise.all([snapshot(coin, "1m", 100), snapshot(coin, "4h", 6 * (FLUSH.liquidityDays + 2))]);
            for (const c of m1) upsert(c1m, coin, c, 120);
            for (const c of h4) upsert(c4h, coin, c, 2600);
          } catch { /* coin stays unarmed until its history loads on a later retry */ }
          await new Promise((r) => setTimeout(r, 120));
        }
        minuteTick();
        const align = () => { const now = Date.now(); setTimeout(() => { minuteTick(); align(); }, 60_000 - (now % 60_000) + 1500); };
        align();
      } catch (e) {
        set({ error: (e as Error).message, started: false });
      }
    },
    reset() { set({ fills: [], donchianTrades: [], minutesResting: 0, since: Date.now() }); persist(); },
  };
});
