"use client";

import { create } from "zustand";
import { loadUniverse, type HlMarket } from "../hyperliquid/universe";
import { tradeable } from "../watchlist/core";
import { computeSignals, type Signals } from "./core";
import { loadAll } from "./load";

export interface Scanned { m: HlMarket; s: Signals | null; err?: string }

interface State {
  rows: Record<string, Scanned>;
  total: number;
  running: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  scan(minVolume: number, minOi: number): Promise<void>;
}

/** Scan results live here so they survive switching tabs; the scan reruns only when asked. */
export const useTurns = create<State>((set, get) => ({
  rows: {},
  total: 0,
  running: false,
  startedAt: null,
  finishedAt: null,
  error: null,
  async scan(minVolume, minOi) {
    if (get().running) return;
    set({ running: true, startedAt: Date.now(), finishedAt: null, error: null, rows: {} });
    try {
      const universe = tradeable(await loadUniverse(), { minVolume, minOi, assetClass: "All", query: "" });
      set({ total: universe.length });
      await loadAll(universe, (m, daily, funding, err) => {
        const s = daily && funding ? computeSignals(daily, funding, m.assetClass !== "Crypto", m.mark) : null;
        set((st) => ({ rows: { ...st.rows, [m.coin]: { m, s, err: err ?? (daily && !s ? "too little history" : undefined) } } }));
      });
    } catch (e) {
      set({ error: (e as Error).message });
    } finally {
      set({ running: false, finishedAt: Date.now() });
    }
  },
}));
