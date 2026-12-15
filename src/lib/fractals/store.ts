"use client";

import { create } from "zustand";
import { buildLibrary, daily, FRACTAL, scan, type LibEntry, type ScanResult, type Series } from "./core";

const INFO = "https://api.hyperliquid.xyz/info";
const DAY = 86_400_000;
const HL_DAYS = 1500;
const TOP_N = 40;

async function info(body: unknown, tries = 4): Promise<unknown> {
  for (let i = 0; ; i++) {
    const r = await fetch(INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return r.json();
    if (r.status !== 429 || i >= tries) throw new Error(`Hyperliquid HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, 1500 * 2 ** i));
  }
}

interface History { [name: string]: { src: string; start: string; close: number[]; days?: number[] } }
export const EQUITIES = ["GOLD", "NASDAQ", "SPX"];

/** Daily closes from Hyperliquid, one per calendar day, newest last. */
async function hlDaily(coin: string): Promise<{ start: string; close: number[] } | null> {
  const now = Date.now();
  const raw = (await info({ type: "candleSnapshot", req: { coin, interval: "1d", startTime: now - HL_DAYS * DAY, endTime: now } })) as { t: number; c: string }[];
  if (!Array.isArray(raw) || raw.length < 70) return null;
  const rows = raw.map((r) => ({ t: Math.floor(r.t / DAY) * DAY, c: Number(r.c) })).filter((r) => Number.isFinite(r.c) && r.c > 0);
  const close: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    close.push(rows[i].c);
    if (i + 1 < rows.length) for (let d = rows[i].t + DAY; d < rows[i + 1].t; d += DAY) close.push(rows[i].c); // fill a missing day
  }
  return { start: new Date(rows[0].t).toISOString().slice(0, 10), close };
}

/** Static long history (Bitstamp to 2023, Yahoo for gold and indices) spliced with Hyperliquid's daily candles. */
function splice(name: string, hist: History[string] | undefined, live: { start: string; close: number[] } | null): Series | null {
  if (!live && !hist) return null;
  if (hist?.days) return daily(name, hist.start, hist.days, hist.close); // equity: trading days onto calendar days
  if (!live) return { name, start: hist!.start, close: Float64Array.from(hist!.close), days: Int32Array.from(hist!.close.map((_, i) => i)) };
  if (!hist) return { name, start: live.start, close: Float64Array.from(live.close), days: Int32Array.from(live.close.map((_, i) => i)) };
  const h0 = Date.parse(hist.start), l0 = Date.parse(live.start);
  const keep = Math.max(0, Math.min(hist.close.length, Math.round((l0 - h0) / DAY)));
  const close = [...hist.close.slice(0, keep), ...live.close];
  return { name, start: hist.start, close: Float64Array.from(close), days: Int32Array.from(close.map((_, i) => i)) };
}

interface State {
  series: Record<string, Series>;
  coins: string[];
  loaded: number;
  total: number;
  error: string | null;
  W: number;
  scope: "crypto" | "all";
  coin: string;
  lib: LibEntry[] | null;
  libKey: string;
  building: boolean;
  result: ScanResult | null;
  /** Every loaded coin at the current window: tightest matches first. */
  board: { coin: string; meanCorr: number; meanFwd: number; pctUp: number; stdFwd: number; top: string }[];
  start(): Promise<void>;
  setW(W: number): void;
  setScope(s: "crypto" | "all"): void;
  setCoin(c: string): void;
}

let started = false;
export const useFractals = create<State>((set, get) => {
  const rescan = () => {
    const { series, W, scope, coin, lib, libKey, coins } = get();
    const key = `${W}:${scope}:${Object.keys(series).length}`;
    const horizon = FRACTAL.horizon[W];
    let L = lib;
    if (!L || libKey !== key) {
      set({ building: true });
      const pool = Object.values(series).filter((s) => scope === "all" || !EQUITIES.includes(s.name));
      const step = Math.max(2, Math.round(W / 20)); // thins the library: a match found at this step is within a day or two of the best
      L = buildLibrary(pool, W, horizon, FRACTAL.stretches, step);
      set({ lib: L, libKey: key, building: false });
    }
    const q = series[coin];
    const result = q ? scan(q, L, W, horizon) : null;
    const board = coins.map((c) => {
      const r = series[c] ? scan(series[c], L, W, horizon, 8) : null;
      if (!r) return null;
      const m = r.matches[0];
      return { coin: c, meanCorr: r.meanCorr, meanFwd: r.meanFwd, pctUp: r.pctUp, stdFwd: r.stdFwd, top: `${m.series} ${new Date(Date.parse(series[m.series].start) + m.end * DAY).toISOString().slice(0, 7)} ×${m.stretch}` };
    }).filter((x): x is NonNullable<typeof x> => !!x).sort((a, b) => b.meanCorr - a.meanCorr);
    set({ result, board });
  };
  return {
    series: {}, coins: [], loaded: 0, total: 0, error: null, W: 120, scope: "all", coin: "BTC", lib: null, libKey: "", building: false, result: null, board: [],
    async start() {
      if (started) return; started = true;
      try {
        const [histRes, meta] = await Promise.all([fetch("/data/fractal_history.json"), info({ type: "metaAndAssetCtxs" }) as Promise<[{ universe: { name: string; isDelisted?: boolean }[] }, { dayNtlVlm: string }[]]>]);
        const hist = (await histRes.json()) as History;
        const coins = meta[0].universe.map((u, i) => ({ name: u.name, vol: Number(meta[1][i]?.dayNtlVlm ?? 0), dead: !!u.isDelisted })).filter((c) => !c.dead).sort((a, b) => b.vol - a.vol).slice(0, TOP_N).map((c) => c.name);
        const series: Record<string, Series> = {};
        for (const e of EQUITIES) { const s = splice(e, hist[e], null); if (s) series[e] = s; }
        set({ coins, total: coins.length, series: { ...series } });
        // four coins at a time: each daily snapshot is one request, 40 of them in sequence took three minutes
        let next = 0;
        const worker = async () => {
          while (next < coins.length) {
            const coin = coins[next++];
            try {
              const live = await hlDaily(coin);
              const s = splice(coin, hist[coin], live);
              if (s) series[coin] = s;
            } catch { /* skip a coin that fails */ }
            set({ loaded: get().loaded + 1, series: { ...series } });
          }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
        // long history without a live perp (LTC, XRP are perps; keep any static coin not already loaded)
        for (const k of Object.keys(hist)) if (!series[k] && !EQUITIES.includes(k)) { const s = splice(k, hist[k], null); if (s) series[k] = s; }
        set({ series: { ...series } });
        rescan();
      } catch (e) { set({ error: e instanceof Error ? e.message : String(e) }); }
    },
    setW(W) { set({ W }); rescan(); },
    setScope(scope) { set({ scope }); rescan(); },
    setCoin(coin) { set({ coin }); if (get().lib) { const { series, W, lib } = get(); const q = series[coin]; set({ result: q && lib ? scan(q, lib, W, FRACTAL.horizon[W]) : null }); } },
  };
});
