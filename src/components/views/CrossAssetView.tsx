"use client";

import { useMemo, useState } from "react";
import { useAtlas } from "@/lib/state/store";
import { DEFCON_RULES, defcon, latestDate, pairStats, relativeValue, SHORT_NAMES, staleAt, upTo, type Defcon, type Markets } from "@/lib/xasset/core";
import { useXasset } from "@/lib/xasset/useXasset";
import { Spark } from "../charts/Spark";
import { Badge, Card, cn, fmt, ProvTag, Unavailable } from "../ui";

const name = (id: string) => SHORT_NAMES[id] ?? id;
const pctTxt = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`);

/** As-of date control shared by the daily research views. Separate from tick replay. */
export function AsOfControl({ markets }: { markets: Markets }) {
  const asOf = useAtlas((s) => s.asOf);
  const setAsOf = useAtlas((s) => s.setAsOf);
  const max = latestDate(markets) ?? undefined;
  return (
    <div className="flex flex-wrap items-center gap-2 text-[11px]">
      <label className="flex items-center gap-1.5 text-dim">
        As-of date
        <input type="date" value={asOf ?? max ?? ""} max={max} min="2021-01-01" onChange={(e) => setAsOf(e.target.value && e.target.value !== max ? e.target.value : null)} className="rounded border border-line bg-bg px-1.5 py-0.5 text-fg tnum" />
      </label>
      {asOf ? <button type="button" onClick={() => setAsOf(null)} className="rounded border border-line px-2 py-0.5 text-dim hover:text-fg cursor-pointer">Latest</button> : <Badge tone="info">latest</Badge>}
      <span className="text-mute">Only rows dated on or before this date are used. This is not the tick replay.</span>
    </div>
  );
}

export function DefconCard({ markets, asOf, className }: { markets: Markets; asOf: string | null; className?: string }) {
  const d: Defcon | null = defcon(markets, asOf);
  const tone = !d ? "dim" : d.level >= 3 ? "bear" : d.level === 2 ? "warn" : "bull";
  const rows = d ? [
    { k: "VIX percentile", v: `${d.vixPct.toFixed(1)} pct`, rule: `≥ ${DEFCON_RULES.vixPct}th of trailing 252 obs`, hit: d.flags[0], date: d.vixDate },
    { k: "S&P 500, 20 obs", v: pctTxt(d.equityPct), rule: `≤ ${DEFCON_RULES.equityPct}%`, hit: d.flags[1], date: d.equityDate },
    { k: "US 10Y, 20 obs", v: `${d.rateBps >= 0 ? "+" : ""}${d.rateBps.toFixed(0)} bp`, rule: `≥ +${DEFCON_RULES.rateBps} bp`, hit: d.flags[2], date: d.rateDate },
  ] : [];
  return (
    <Card className={className} title="DEFCON · macro stress" subtitle="Three-condition heuristic: volatility, equity momentum, rate pressure" right={<><ProvTag p="observed" /><Badge tone="model">heuristic</Badge></>}>
      {!d ? <Unavailable reason="VIX, S&P 500 or US 10Y history too short at this date" /> : (
        <div className="space-y-2">
          <div className="flex items-baseline gap-3">
            <span className={cn("text-2xl font-semibold tnum", tone === "bear" ? "text-bear" : tone === "warn" ? "text-warn" : "text-bull")}>Level {d.level}</span>
            <span className="text-[11px] text-dim">{d.flags.filter(Boolean).length} of 3 stress conditions · level 1 is lowest stress</span>
          </div>
          <table className="w-full text-[11px] tnum">
            <thead className="text-mute"><tr><th className="text-left font-normal">Input</th><th className="text-right font-normal">Observed</th><th className="text-left font-normal pl-3">Stress if</th><th className="text-left font-normal">Status</th><th className="text-right font-normal">Source date</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.k} className="border-t border-line/40">
                  <td className="py-1 text-dim">{r.k}</td><td className="text-right">{r.v}</td><td className="pl-3 text-mute">{r.rule}</td>
                  <td>{r.hit ? <Badge tone="bear">triggered</Badge> : <Badge>clear</Badge>}</td><td className="text-right text-mute">{r.date}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-[10px] text-mute">Inputs are sampled independently at the as-of date and can carry different source dates. A research heuristic with no measured edge.</p>
        </div>
      )}
    </Card>
  );
}

export function CrossAssetView() {
  const data = useXasset();
  const asOf = useAtlas((s) => s.asOf);
  const markets = data?.markets;
  const [pair, setPair] = useState<[string, string]>(["ETHUSDT", "BTCUSDT"]);

  const rv = useMemo(() => (markets ? relativeValue(markets, asOf) : []), [markets, asOf]);
  const insp = useMemo(() => (markets ? pairStats(markets, pair[0], pair[1], asOf) : null), [markets, asOf, pair]);

  if (!data) return <Card title="Cross-Asset"><Unavailable reason="loading daily series…" /></Card>;
  if (!markets || !Object.keys(markets).length) {
    return (
      <Card title="Cross-Asset">
        <Unavailable reason={data.error ?? "no daily series reachable"} />
        {data.missing?.length ? <ul className="mt-2 text-[11px] text-mute">{data.missing.map((m) => <li key={m.id}>{m.id}: {m.reason}</li>)}</ul> : null}
      </Card>
    );
  }
  const at = asOf ?? latestDate(markets)!;
  const ids = Object.keys(markets);

  return (
    <div className="space-y-3">
      <Card bodyClass="py-2"><AsOfControl markets={markets} /></Card>

      <div className="grid gap-3 xl:grid-cols-2">
        <DefconCard markets={markets} asOf={asOf} />

        <Card title="Relative value" subtitle="Ratio percentile over the last 252 matched daily observations, lowest first" right={<ProvTag p="observed" />}>
          {!rv.length ? <Unavailable reason="no pair has 25 matched observations at this date" /> : (
            <table className="w-full text-[11px] tnum">
              <thead className="text-mute"><tr><th className="text-left font-normal">Pair</th><th className="text-right font-normal">Ratio</th><th className="text-right font-normal">20 obs</th><th className="text-right font-normal">Pctile</th><th className="text-right font-normal">z</th><th className="text-right font-normal">ρ returns</th><th className="text-right font-normal">As of</th></tr></thead>
              <tbody>
                {rv.map((p) => (
                  <tr key={p.a + p.b} onClick={() => setPair([p.a, p.b])} className={cn("border-t border-line/40 cursor-pointer hover:bg-elev", pair[0] === p.a && pair[1] === p.b && "bg-elev")}>
                    <td className="py-1">{name(p.a)} / {name(p.b)}</td>
                    <td className="text-right">{fmt.px(p.ratio, 5)}</td>
                    <td className={cn("text-right", p.move20Pct >= 0 ? "text-bull" : "text-bear")}>{pctTxt(p.move20Pct)}</td>
                    <td className="text-right">{p.percentile.toFixed(1)}%</td>
                    <td className="text-right">{fmt.z(p.z)}</td>
                    <td className="text-right">{fmt.num(p.rho)}</td>
                    <td className="text-right text-mute">{p.date}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-2 text-[10px] text-mute">A low percentile is relative weakness inside the window, not a claim that the pair is cheap. Markets close at different times, so matched dates can carry lead or lag.</p>
        </Card>
      </div>

      <Card title="Ratio inspector" subtitle="Any two series, matched on UTC date" right={<ProvTag p="observed" />}>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {([0, 1] as const).map((k) => (
            <label key={k} className="flex items-center gap-1.5 text-dim">
              {k === 0 ? "Numerator" : "Denominator"}
              <select value={pair[k]} onChange={(e) => setPair(k === 0 ? [e.target.value, pair[1]] : [pair[0], e.target.value])} className="rounded border border-line bg-bg px-1.5 py-0.5 text-fg">
                {ids.map((id) => <option key={id} value={id}>{markets[id].label}</option>)}
              </select>
            </label>
          ))}
        </div>
        {!insp ? <div className="mt-2"><Unavailable reason="choose two different series with at least 25 matched observations" /></div> : (
          <div className="mt-2 grid gap-3 md:grid-cols-[220px_1fr]">
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] tnum">
              <dt className="text-mute">Ratio</dt><dd className="text-right">{fmt.px(insp.ratio, 5)}</dd>
              <dt className="text-mute">Percentile</dt><dd className="text-right">{insp.percentile.toFixed(1)}%</dd>
              <dt className="text-mute">z-score</dt><dd className="text-right">{fmt.z(insp.z)}</dd>
              <dt className="text-mute">ρ daily returns</dt><dd className="text-right">{fmt.num(insp.rho)}</dd>
              <dt className="text-mute">20-obs move</dt><dd className="text-right">{pctTxt(insp.move20Pct)}</dd>
              <dt className="text-mute">Matched obs</dt><dd className="text-right">{insp.n}</dd>
              <dt className="text-mute">Window</dt><dd className="text-right text-mute">{insp.series[0][0]} → {insp.date}</dd>
            </dl>
            <Spark height={120} series={[{ values: insp.series.map((r) => r[1]), color: "#6AA3D9" }]} />
          </div>
        )}
      </Card>

      <Card title="Data provenance" subtitle="Every series, its source and its latest row at the as-of date">
        <table className="w-full text-[11px] tnum">
          <thead className="text-mute"><tr><th className="text-left font-normal">Series</th><th className="text-left font-normal">Group</th><th className="text-right font-normal">Latest row</th><th className="text-right font-normal">Value</th><th className="text-left font-normal pl-3">Type</th><th className="text-left font-normal">Origin</th><th className="text-left font-normal">Source</th></tr></thead>
          <tbody>
            {ids.map((id) => {
              const m = markets[id], row = upTo(m, asOf).at(-1);
              return (
                <tr key={id} className="border-t border-line/40 align-top">
                  <td className="py-1">{m.label}</td><td className="text-dim">{m.group}</td>
                  <td className="text-right">{row?.[0] ?? "—"}{staleAt(m, at) && <Badge tone="warn" className="ml-1">stale</Badge>}</td>
                  <td className="text-right">{row ? fmt.px(row[row.length - 1] as number) : "—"} <span className="text-mute">{m.unit}</span></td>
                  <td className="pl-3 text-dim">{m.candles ? "daily OHLC" : "daily close / observation"}</td>
                  <td>{m.origin === "live" ? <Badge tone="info">fetched</Badge> : <Badge tone="warn">local import</Badge>}{m.note && <div className="text-[10px] text-mute">{m.note}</div>}</td>
                  <td><a href={m.url} target="_blank" rel="noreferrer" className="text-info hover:underline">{m.source}</a></td>
                </tr>
              );
            })}
            {data.missing?.map((x) => (
              <tr key={x.id} className="border-t border-line/40"><td className="py-1">{x.id}</td><td colSpan={6}><Unavailable reason={x.reason} /></td></tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[10px] text-mute">Equity, rate, commodity, FX and VIX series are dated daily observations and are never labeled live. FRED and Cboe publish them under their own terms.</p>
      </Card>
    </div>
  );
}
