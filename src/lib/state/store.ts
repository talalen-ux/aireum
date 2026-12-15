"use client";

import { create } from "zustand";
import type { Asset, DataMode, Timeframe } from "../core/types";
import type { EngineSnapshot, HeatColumn } from "../engine/engine";
import type { Bar } from "../engine/bars";
import type { DvolResult } from "../engine/dvol";
import type { VixResult } from "../engine/eventstudy";

export type View = "command" | "liquidity" | "flow" | "radar" | "technicals" | "harvest" | "conviction" | "options" | "tradelab" | "analyst" | "macro" | "xasset" | "watchlist" | "turns" | "scalp" | "fractals" | "unlocks" | "terminal" | "theses" | "telegram" | "journal" | "system";

/** An order prefilled in the embedded terminal: coin, side, leverage, margin in USD; limitPx stages a resting limit order at that price. */
export interface TerminalParams { coin: string; dir?: "LONG" | "SHORT"; lev?: number; margin?: number; limitPx?: number }

interface State {
  asset: Asset;
  mode: DataMode;
  view: View;
  chartTf: Timeframe | "1m";
  snap: EngineSnapshot | null;
  chartBars: Partial<Record<Timeframe, Bar[]>>;
  bars1m: Bar[];
  heat: HeatColumn[];
  heatStep: number;
  dvol: DvolResult | null;
  vix: VixResult | null;
  error: string | null;
  lastSnapAt: number;
  /** As-of date for daily cross-asset research (YYYY-MM-DD); null means latest. Independent of tick replay. */
  asOf: string | null;
  /** Market handed from the Watchlist to the Thesis Finder (Hyperliquid coin name). */
  focusCoin: string | null;
  /** Order handed to the embedded trading terminal. */
  terminalParams: TerminalParams | null;
  setTerminalParams(p: TerminalParams | null): void;
  setAsset(a: Asset): void;
  setMode(m: DataMode): void;
  setView(v: View): void;
  setChartTf(tf: Timeframe | "1m"): void;
  ingest(s: EngineSnapshot): void;
  reset(): void;
  setError(e: string | null): void;
  setAsOf(d: string | null): void;
  setFocusCoin(c: string | null): void;
}

export const useAtlas = create<State>((set, get) => ({
  asset: "BTC",
  mode: "live",
  view: "command",
  chartTf: "5m",
  snap: null,
  chartBars: {},
  bars1m: [],
  heat: [],
  heatStep: 0,
  dvol: null,
  vix: null,
  error: null,
  lastSnapAt: 0,
  asOf: null,
  focusCoin: null,
  terminalParams: null,
  setTerminalParams: (terminalParams) => set({ terminalParams }),
  setAsset: (asset) => set({ asset }),
  setMode: (mode) => set({ mode }),
  setView: (view) => set({ view }),
  setChartTf: (chartTf) => set({ chartTf }),
  setError: (error) => set({ error }),
  setAsOf: (asOf) => set({ asOf }),
  setFocusCoin: (focusCoin) => set({ focusCoin }),
  reset: () => set({ snap: null, chartBars: {}, bars1m: [], heat: [], heatStep: 0, dvol: null, vix: null, error: null }),
  ingest: (s) => {
    const st = get();
    let heat = st.heat;
    if (s.heat.step && s.heat.step !== st.heatStep) heat = [];
    if (s.heat.cols.length) heat = [...heat, ...s.heat.cols].slice(-900);
    set({
      snap: s,
      heat,
      heatStep: s.heat.step || st.heatStep,
      chartBars: Object.keys(s.chartBars).length ? s.chartBars : st.chartBars,
      bars1m: s.bars1m.length ? s.bars1m : st.bars1m,
      dvol: s.dvol ?? st.dvol,
      vix: s.vix ?? st.vix,
      lastSnapAt: Date.now(),
    });
  },
}));
