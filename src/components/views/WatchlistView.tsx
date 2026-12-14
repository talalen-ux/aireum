"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { HlMarket } from "@/lib/hyperliquid/universe";
import { useAtlas } from "@/lib/state/store";
import { useTelegram } from "@/lib/telegram/store";
import { crowding, sweepPrompt, tradeable, type Crowding, type FundingStats } from "@/lib/watchlist/core";
import { loadFundingAll, loadUniverse } from "@/lib/watchlist/load";
import { MASTER_PROMPT } from "@/lib/watchlist/masterPrompt";
import { Badge, Card, cn, fmt, Unavailable } from "../ui";

const REFRESH_MS = 60_000;
const MAX_FUNDING_ROWS = 60;
const CLASSES = ["All", "Crypto", "Stocks", "Indices", "Commodities", "FX"] as const;
const VOLUMES = [1e6, 2e6, 5e6, 10e6, 50e6];
const OIS = [0, 5e6, 20e6, 100e6];
const HORIZONS = ["scalp (hours)", "swing (days to weeks)", "position (months)"];

type SortKey = "volume" | "oi" | "change" | "now" | "d1" | "d7";

const CROWD_TONE: Record<Crowding, "bull" | "bear" | "warn" | "dim"> = {
  "longs crowded": "bear", "longs paying": "warn", neutral: "dim", "shorts paying": "warn", "shorts crowded": "bull", unknown: "dim",
};
const aprText = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`);
const aprTone = (v: number | null | undefined) => (v === null || v === undefined ? "text-mute" : v >= 20 ? "text-bear" : v < 0 ? "text-bull" : "text-dim");

export function WatchlistView() {
  const setView = useAtlas((s) => s.setView);
  const setFocusCoin = useAtlas((s) => s.setFocusCoin);
  const channels = useTelegram((s) => s.channels);
  const [rows, setRows] = useState<HlMarket[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [updated, setUpdated] = useState<number | null>(null);
  const [funding, setFunding] = useState<Record<string, FundingStats | null>>({});
  const [assetClass, setAssetClass] = useState<string>("All");
  const [minVolume, setMinVolume] = useState(2e6);
  const [minOi, setMinOi] = useState(5e6);
  const [query, setQuery] = useState("");
  const [horizon, setHorizon] = useState(HORIZONS[1]);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "volume", desc: true });
  const [copied, setCopied] = useState<string | null>(null);
  const [manual, setManual] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setRows(await loadUniverse());
      setUpdated(Date.now());
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh]);

  const filtered = useMemo(() => (rows ? tradeable(rows, { minVolume, minOi, assetClass, query }) : []), [rows, minVolume, minOi, assetClass, query]);

  const fundingKey = filtered.slice(0, MAX_FUNDING_ROWS).map((m) => m.coin).join(",");
  const fundingSet = useMemo(() => new Set(fundingKey.split(",")), [fundingKey]);
  useEffect(() => {
    const todo = filtered.slice(0, MAX_FUNDING_ROWS);
    if (!todo.length) return;
    let live = true;
    loadFundingAll(todo, (coin, s) => { if (live) setFunding((f) => ({ ...f, [coin]: s })); });
    return () => { live = false; };
  }, [fundingKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const sorted = useMemo(() => {
    const val = (m: HlMarket): number => {
      const f = funding[m.coin];
      switch (sort.key) {
        case "volume": return m.volume24hUsd;
        case "oi": return m.oiUsd;
        case "change": return m.change24hPct ?? -Infinity;
        case "now": return f?.nowApr ?? m.funding * 24 * 365 * 100;
        case "d1": return f?.avg24hApr ?? -Infinity;
        case "d7": return f?.avg7dApr ?? -Infinity;
      }
    };
    return [...filtered].sort((a, b) => (sort.desc ? val(b) - val(a) : val(a) - val(b)));
  }, [filtered, funding, sort]);

  const counts = useMemo(() => {
    const c: Partial<Record<Crowding, number>> = {};
    for (const m of filtered) { const k = funding[m.coin] ? crowding(funding[m.coin]!) : "unknown"; c[k] = (c[k] ?? 0) + 1; }
    return c;
  }, [filtered, funding]);

  const copyPrompt = async (coin: string) => {
    const text = sweepPrompt(MASTER_PROMPT, { market: coin, horizon, channels });
    try {
      await navigator.clipboard.writeText(text);
      setCopied(coin);
      setManual(null);
      setTimeout(() => setCopied((c) => (c === coin ? null : c)), 2500);
    } catch {
      setManual(text);
    }
  };

  const openTheses = (coin: string) => { setFocusCoin(coin); setView("theses"); };

  const Th = ({ k, children, className }: { k: SortKey; children: React.ReactNode; className?: string }) => (
    <th className={cn("px-2 py-1 font-normal cursor-pointer select-none hover:text-fg", sort.key === k && "text-fg", className)}
      onClick={() => setSort((s) => ({ key: k, desc: s.key === k ? !s.desc : true }))}>
      {children}{sort.key === k ? (sort.desc ? " ↓" : " ↑") : ""}
    </th>
  );

  return (
    <div className="flex flex-col gap-3">
      <Card
        title="Watchlist"
        subtitle="Every Hyperliquid market (main and builder exchanges), filtered to the ones liquid enough to trade. Funding is annualised; Resting rates are +10.95%/yr on the main exchange and about +5.5%/yr on xyz; below zero means shorts are paying longs. Crowding is judged on the 7-day average, not one hourly print."
        right={<span className="text-[11px] text-mute tnum">{updated ? `updated ${new Date(updated).toLocaleTimeString()}` : ""}</span>}
      >
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <div className="flex rounded border border-line">
            {CLASSES.map((c) => (
              <button key={c} type="button" onClick={() => setAssetClass(c)}
                className={cn("px-2 py-1 cursor-pointer", assetClass === c ? "bg-line text-fg" : "text-dim hover:text-fg")}>{c}</button>
            ))}
          </div>
          <label className="text-dim">min volume
            <select value={minVolume} onChange={(e) => setMinVolume(Number(e.target.value))} className="ml-1 rounded border border-line bg-bg px-1 py-0.5 text-fg">
              {VOLUMES.map((v) => <option key={v} value={v}>{fmt.usd(v)}</option>)}
            </select>
          </label>
          <label className="text-dim">min open interest
            <select value={minOi} onChange={(e) => setMinOi(Number(e.target.value))} className="ml-1 rounded border border-line bg-bg px-1 py-0.5 text-fg">
              {OIS.map((v) => <option key={v} value={v}>{v ? fmt.usd(v) : "any"}</option>)}
            </select>
          </label>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="search BTC, xyz:, Memes…" className="w-40 rounded border border-line bg-bg px-1.5 py-0.5 text-fg" />
          <label className="text-dim">sweep horizon
            <select value={horizon} onChange={(e) => setHorizon(e.target.value)} className="ml-1 rounded border border-line bg-bg px-1 py-0.5 text-fg">
              {HORIZONS.map((h) => <option key={h}>{h}</option>)}
            </select>
          </label>
          <button type="button" onClick={refresh} className="rounded border border-line px-2 py-0.5 text-dim hover:text-fg cursor-pointer">Refresh</button>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
          <span className="text-dim">{rows ? `${filtered.length} of ${rows.length} markets pass` : ""}</span>
          {(["longs crowded", "longs paying", "shorts paying", "shorts crowded"] as Crowding[]).map((k) => counts[k] ? <Badge key={k} tone={CROWD_TONE[k]}>{counts[k]} {k}</Badge> : null)}
        </div>
      </Card>

      {manual && (
        <Card title="Sweep prompt" subtitle="Your browser blocked the clipboard: select all and copy it from here." right={<button type="button" className="text-[11px] text-dim hover:text-fg cursor-pointer" onClick={() => setManual(null)}>close</button>}>
          <textarea readOnly value={manual} className="h-48 w-full rounded border border-line bg-bg p-2 font-mono text-[11px] text-fg" onFocus={(e) => e.currentTarget.select()} />
        </Card>
      )}

      {err && !rows && <Unavailable reason={`Hyperliquid market list unavailable: ${err}`} />}
      {!rows && !err && <div className="text-[12px] text-dim">Loading Hyperliquid markets…</div>}

      {rows && (
        <Card bodyClass="p-0 overflow-x-auto">
          <table className="w-full text-[12px] tnum">
            <thead className="text-left text-[11px] text-mute">
              <tr className="border-b border-line">
                <th className="px-2 py-1 font-normal">Market</th>
                <th className="px-2 py-1 font-normal text-right">Price</th>
                <Th k="change" className="text-right">24h</Th>
                <Th k="volume" className="text-right">Volume 24h</Th>
                <Th k="oi" className="text-right">Open interest</Th>
                <Th k="now" className="text-right">Funding now</Th>
                <Th k="d1" className="text-right">24h avg</Th>
                <Th k="d7" className="text-right">7d avg</Th>
                <th className="px-2 py-1 font-normal">Positioning</th>
                <th className="px-2 py-1 font-normal" />
              </tr>
            </thead>
            <tbody>
              {sorted.map((m) => {
                const f = funding[m.coin];
                const crowd: Crowding = f ? crowding(f) : "unknown";
                return (
                  <tr key={m.coin} className="border-b border-line/50 hover:bg-line/20">
                    <td className="px-2 py-1">
                      <span className="font-medium text-fg">{m.name}</span>
                      {m.dex && <span className="ml-1 text-[10px] text-mute">{m.dex}</span>}
                      <span className="ml-1.5 text-[10px] text-mute">{m.group}</span>
                    </td>
                    <td className="px-2 py-1 text-right">{fmt.px(m.mark)}</td>
                    <td className={cn("px-2 py-1 text-right", (m.change24hPct ?? 0) >= 0 ? "text-bull" : "text-bear")}>{m.change24hPct === null ? "—" : `${m.change24hPct >= 0 ? "+" : ""}${m.change24hPct.toFixed(2)}%`}</td>
                    <td className="px-2 py-1 text-right">{fmt.usd(m.volume24hUsd)}</td>
                    <td className="px-2 py-1 text-right">{fmt.usd(m.oiUsd)}</td>
                    <td className={cn("px-2 py-1 text-right", aprTone(f?.nowApr ?? m.funding * 876000))}>{aprText(f?.nowApr ?? m.funding * 876000)}</td>
                    <td className={cn("px-2 py-1 text-right", aprTone(f?.avg24hApr))}>{f === undefined && fundingSet.has(m.coin) ? "…" : aprText(f?.avg24hApr)}</td>
                    <td className={cn("px-2 py-1 text-right font-medium", aprTone(f?.avg7dApr))}>{f === undefined && fundingSet.has(m.coin) ? "…" : aprText(f?.avg7dApr)}</td>
                    <td className="px-2 py-1">{crowd !== "unknown" && crowd !== "neutral" ? <Badge tone={CROWD_TONE[crowd]}>{crowd}</Badge> : <span className="text-[10px] text-mute">{crowd}</span>}</td>
                    <td className="px-2 py-1 whitespace-nowrap text-right text-[11px]">
                      <button type="button" onClick={() => openTheses(m.coin)} className="mr-2 text-info hover:underline cursor-pointer">Theses</button>
                      <button type="button" onClick={() => copyPrompt(m.coin)} className="text-dim hover:text-fg cursor-pointer" title="Copy the master prompt filled in for this market; paste it into a Claude session">
                        {copied === m.coin ? "Copied ✓" : "Copy sweep prompt"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {sorted.length === 0 && <div className="p-3 text-[12px] text-dim">No market passes these filters. Lower the minimum volume or open interest.</div>}
          {filtered.length > MAX_FUNDING_ROWS && <div className="p-2 text-[11px] text-mute">Funding averages are loaded for the first {MAX_FUNDING_ROWS} rows by volume; narrow the filters to see the rest.</div>}
        </Card>
      )}
    </div>
  );
}
