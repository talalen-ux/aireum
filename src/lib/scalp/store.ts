"use client";

import { create } from "zustand";
import { loadUniverse, type HlMarket } from "../hyperliquid/universe";
import { parseCandles, type Candle } from "../turns/core";
import { dataset, HORIZONS, walkForward, type Evaluation, type HorizonId, type Logit } from "./model";
import { accrueFunding, close as closePos, liquidateIfNeeded, maintenanceRatio, newBook, trade, type Book, type Side } from "./paper";

const INFO = "https://api.hyperliquid.xyz/info";
const WS = "wss://api.hyperliquid.xyz/ws";
export const TOP_N = 40;
const HISTORY = 3000; // candles per horizon: 2 days of 1m, 10 days of 5m, 125 days of 1h, 500 days of 4h
const KEEP = 120; // recent candles kept live per market and horizon
const MODEL_TTL: Record<HorizonId, number> = { "1m": 6 * 3600e3, "5m": 6 * 3600e3, "1h": 24 * 3600e3, "4h": 24 * 3600e3 };
const PAPER_KEY = "atlas:scalp:paper";
const MODEL_KEY = "atlas:scalp:models";

export const key = (coin: string, h: HorizonId) => `${coin}|${h}`;
const msOf = (h: HorizonId) => HORIZONS.find((x) => x.id === h)!.ms;

export interface Trained { model: Logit; ev: Evaluation; trainedAt: number }

async function info(body: unknown): Promise<unknown> {
  for (let i = 0; ; i++) {
    const r = await fetch(INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return r.json();
    if (r.status !== 429 || i >= 4) throw new Error(`Hyperliquid HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, 1500 * 2 ** i));
  }
}
const candles = async (coin: string, h: HorizonId, n: number) => {
  const now = Date.now();
  return parseCandles(await info({ type: "candleSnapshot", req: { coin, interval: h, startTime: now - n * msOf(h), endTime: now } }));
};

function loadJson<T>(k: string, fallback: T): T {
  try { const raw = localStorage.getItem(k); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}
function saveJson(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full */ } }

export interface Quote { bid: number; ask: number; mid: number; /** exchange time of the quote, ms */ t: number; /** when it arrived here, ms */ recv: number }

interface State {
  markets: HlMarket[];
  /** Best bid/offer per market from the bbo stream (or allMids when polling). */
  quotes: Record<string, Quote>;
  models: Record<string, Trained>;
  candles: Record<string, Candle[]>;
  progress: { done: number; total: number };
  started: boolean;
  ws: "off" | "connecting" | "live" | "polling";
  error: string | null;
  book: Book;
  /** Share of equity committed as margin per step. */
  stepPct: number;
  /** Account leverage; capped per market at its maximum. */
  leverage: number;
  /** Why the last order was refused, if it was. */
  notice: string | null;
  start(): Promise<void>;
  setEquity(v: number): void;
  setStep(v: number): void;
  setLeverage(v: number): void;
  /** Last 1-minute close per coin, for margin and liquidation maths. */
  prices(): Record<string, number>;
  order(coin: string, side: Side, price: number, pUp: number | null, horizon: HorizonId | null): void;
  reduce(coin: string, price: number, pUp: number | null, horizon: HorizonId | null): void;
  flatten(coin: string, price: number, pUp: number | null, horizon: HorizonId | null): void;
  resetBook(): void;
}

export const useScalp = create<State>((set, get) => {
  const stored = typeof window === "undefined" ? {} : loadJson<Partial<{ book: Book; stepPct: number; leverage: number }>>(PAPER_KEY, {});
  const paper = { book: { ...newBook(), ...(stored.book ?? {}) }, stepPct: stored.stepPct ?? 1, leverage: stored.leverage ?? 5 };
  for (const p of Object.values(paper.book.positions)) { p.lev ??= paper.leverage; p.mm ??= maintenanceRatio(10); } // books saved before margin existed
  const savePaper = () => saveJson(PAPER_KEY, { book: get().book, stepPct: get().stepPct, leverage: get().leverage });
  const setBook = (book: Book) => { set({ book }); savePaper(); };

  /** Merges a candle update into the kept window for coin/horizon. */
  const upsert = (coin: string, h: HorizonId, c: Candle) => set((st) => {
    const k = key(coin, h), cs = st.candles[k] ?? [];
    const last = cs[cs.length - 1];
    const next = last && last.t === c.t ? [...cs.slice(0, -1), c] : !last || c.t > last.t ? [...cs, c].slice(-KEEP) : cs;
    return { candles: { ...st.candles, [k]: next } };
  });

  // quotes arrive many times a second per market; buffer and flush to state four times a second
  const pending: Record<string, Quote> = {};
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const pushQuote = (coin: string, q: Quote) => {
    pending[coin] = q;
    if (!flushTimer) flushTimer = setTimeout(() => {
      flushTimer = null;
      const batch = { ...pending }; for (const k of Object.keys(pending)) delete pending[k];
      set((st) => ({ quotes: { ...st.quotes, ...batch } }));
    }, 250);
  };

  function connect(markets: HlMarket[]) {
    let sock: WebSocket;
    try { sock = new WebSocket(WS); } catch { poll(markets); return; }
    set({ ws: "connecting" });
    let alive = false;
    sock.onopen = () => {
      alive = true; set({ ws: "live" });
      for (const m of markets) {
        sock.send(JSON.stringify({ method: "subscribe", subscription: { type: "bbo", coin: m.coin } }));
        for (const h of HORIZONS) sock.send(JSON.stringify({ method: "subscribe", subscription: { type: "candle", coin: m.coin, interval: h.id } }));
      }
    };
    sock.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as { channel?: string; data?: Record<string, unknown> };
        if (!msg.data) return;
        if (msg.channel === "bbo") {
          const d = msg.data as { coin?: string; time?: number; bbo?: [{ px?: string } | null, { px?: string } | null] };
          const bid = Number(d.bbo?.[0]?.px), ask = Number(d.bbo?.[1]?.px);
          if (d.coin && bid > 0 && ask > 0) pushQuote(d.coin, { bid, ask, mid: (bid + ask) / 2, t: Number(d.time) || Date.now(), recv: Date.now() });
          return;
        }
        if (msg.channel !== "candle") return;
        const [c] = parseCandles([msg.data]);
        const h = msg.data.i as HorizonId, coin = msg.data.s as string;
        if (c && coin && HORIZONS.some((x) => x.id === h)) upsert(coin, h, c);
      } catch { /* ignore malformed frames */ }
    };
    sock.onclose = () => { if (alive) setTimeout(() => connect(markets), 3000); else poll(markets); };
    sock.onerror = () => sock.close();
  }

  /** Fallback when WebSockets are blocked: refresh recent candles market by market. */
  function poll(markets: HlMarket[]) {
    set({ ws: "polling" });
    const jobs = markets.flatMap((m) => HORIZONS.map((h) => [m.coin, h.id] as const));
    let i = 0;
    const tick = async () => {
      const [coin, h] = jobs[i++ % jobs.length];
      try { for (const c of await candles(coin, h, 3)) upsert(coin, h, c); } catch { /* next */ }
      setTimeout(tick, 400);
    };
    tick();
    const dexes = [...new Set(markets.map((m) => m.dex))];
    const mids = async () => { // one allMids call per dex each second: mid prices only, no bid/ask
      const now = Date.now();
      for (const dex of dexes) {
        try {
          const r = (await info(dex ? { type: "allMids", dex } : { type: "allMids" })) as Record<string, string>;
          for (const m of markets) { const px = Number(r[m.coin]); if (px > 0) pushQuote(m.coin, { bid: px, ask: px, mid: px, t: now, recv: now }); }
        } catch { /* next second */ }
      }
      setTimeout(mids, 1000);
    };
    mids();
  }

  return {
    markets: [], quotes: {}, models: {}, candles: {}, progress: { done: 0, total: 0 }, started: false, ws: "off", error: null,
    book: paper.book, stepPct: paper.stepPct, leverage: paper.leverage, notice: null,

    async start() {
      if (get().started) return;
      set({ started: true, error: null });
      try {
        const markets = (await loadUniverse()).slice(0, TOP_N);
        const cached = loadJson<Record<string, Trained>>(MODEL_KEY, {});
        const fresh: Record<string, Trained> = {};
        for (const [k, t] of Object.entries(cached)) if (Date.now() - t.trainedAt < MODEL_TTL[k.split("|")[1] as HorizonId]) fresh[k] = t;
        set({ markets, models: fresh, progress: { done: 0, total: markets.length * HORIZONS.length } });
        connect(markets);
        // funding accrues hourly on Hyperliquid; charge it pro rata each minute and check maintenance
        let lastTick = Date.now();
        setInterval(async () => {
          const now = Date.now(), hours = (now - lastTick) / 3_600_000; lastTick = now;
          const px = get().prices();
          const rates = Object.fromEntries(get().markets.map((m) => [m.coin, m.funding]));
          let b = accrueFunding(get().book, rates, px, hours);
          b = liquidateIfNeeded(b, px, now);
          if (b !== get().book) setBook(b);
          if (Math.floor(now / 600_000) !== Math.floor((now - 60_000) / 600_000)) { // refresh funding rates every 10 minutes
            try { const fresh = (await loadUniverse()).slice(0, TOP_N); if (fresh.length) set({ markets: fresh }); } catch { /* keep the old rates */ }
          }
        }, 60_000);
        const jobs = markets.flatMap((m) => HORIZONS.map((h) => ({ coin: m.coin, h: h.id })));
        let next = 0;
        const worker = async () => {
          while (next < jobs.length) {
            const { coin, h } = jobs[next++];
            const k = key(coin, h);
            try {
              const have = get().models[k];
              const cs = await candles(coin, h, have ? KEEP : HISTORY);
              set((st) => ({ candles: { ...st.candles, [k]: cs.slice(-KEEP) } }));
              if (!have) {
                await new Promise((r) => setTimeout(r, 0)); // let the page breathe between fits
                const { X, y } = dataset(cs);
                const wf = walkForward(X, y);
                if (wf) {
                  set((st) => ({ models: { ...st.models, [k]: { ...wf, trainedAt: Date.now() } } }));
                  saveJson(MODEL_KEY, get().models);
                }
              }
            } catch { /* leave this one untrained; shown as unavailable */ }
            set((st) => ({ progress: { ...st.progress, done: st.progress.done + 1 } }));
          }
        };
        await Promise.all(Array.from({ length: 4 }, worker));
      } catch (e) {
        set({ error: (e as Error).message, started: false });
      }
    },

    setEquity(v) { if (v > 0) setBook({ ...get().book, equity: v }); },
    setStep(v) { if (v > 0 && v <= 100) { set({ stepPct: v }); savePaper(); } },
    setLeverage(v) { if (v >= 1 && v <= 50) { set({ leverage: Math.round(v * 2) / 2 }); savePaper(); } },
    prices() {
      const out: Record<string, number> = {};
      for (const m of get().markets) { const q = get().quotes[m.coin]?.mid, c = get().candles[key(m.coin, "1m")]?.at(-1)?.c; out[m.coin] = q && q > 0 ? q : c && c > 0 ? c : m.mark; }
      return out;
    },
    order(coin, side, price, pUp, horizon) {
      const b = get().book, m = get().markets.find((x) => x.coin === coin);
      const lev = Math.min(get().leverage, m?.maxLeverage ?? 1);
      const notional = (b.equity * get().stepPct * lev) / 100; // step% of equity as margin, times leverage
      const next = trade(b, coin, side, notional, price, Date.now(), pUp, horizon, { lev: get().leverage, maxLeverage: m?.maxLeverage ?? 1, prices: get().prices() });
      if (next.reason) { set({ notice: `Order refused: ${next.reason}.` }); return; }
      set({ notice: null }); setBook(next);
    },
    reduce(coin, price, pUp, horizon) {
      const b = get().book, pos = b.positions[coin];
      if (!pos) return;
      const notional = Math.min((b.equity * get().stepPct * pos.lev) / 100, Math.abs(pos.size) * price);
      setBook(trade(b, coin, pos.size > 0 ? "short" : "long", notional, price, Date.now(), pUp, horizon));
    },
    flatten(coin, price, pUp, horizon) { setBook(closePos(get().book, coin, price, Date.now(), pUp, horizon)); },
    resetBook() { set({ notice: null }); setBook(newBook(get().book.equity)); },
  };
});
