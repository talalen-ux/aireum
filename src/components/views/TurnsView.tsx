"use client";

import { useEffect, useMemo, useState } from "react";
import { useAtlas } from "@/lib/state/store";
import { useTelegram } from "@/lib/telegram/store";
import { baselines, score, verdict, type Condition, type Verdict } from "@/lib/turns/core";
import { useTurns } from "@/lib/turns/store";
import { sweepPrompt } from "@/lib/watchlist/core";
import { MASTER_PROMPT } from "@/lib/watchlist/masterPrompt";
import { Badge, Card, cn, fmt, Unavailable } from "../ui";

const MIN_VOLUME = 2e6;
const MIN_OI = 5e6;

const VERDICT_TONE: Record<Verdict, "bull" | "bear" | "warn" | "dim"> = { armed: "warn", "setup only": "dim", "trigger only": "dim", none: "dim" };
const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`);
const num = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(d));

function Chips({ conds, side }: { conds: Condition[]; side: "top" | "bottom" }) {
  return (
    <div className="flex flex-wrap gap-1">
      {conds.filter((c) => c.hit).map((c) => (
        <span key={c.id} className={cn("rounded px-1 py-px text-[10px]",
          c.kind === "trigger" ? (side === "bottom" ? "bg-bull/20 text-bull" : "bg-bear/20 text-bear") : "bg-line text-dim")}>
          {c.kind === "trigger" ? "⚡ " : ""}{c.label}
        </span>
      ))}
    </div>
  );
}

interface Row {
  coin: string; name: string; dex: string; group: string; short: boolean;
  s: NonNullable<ReturnType<typeof useTurns.getState>["rows"][string]["s"]>;
  top: Condition[]; bottom: Condition[];
  topScore: number; botScore: number; topVerdict: Verdict; botVerdict: Verdict;
  topInt: number; botInt: number; missing: number;
}

/** Mean cross-sectional percentile rank of the inputs: breaks ties between equal scores. */
function intensities(rows: Row[], base: Record<string, number>) {
  const rank = (vals: (number | null)[]) => {
    const xs = vals.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
    return vals.map((v) => (v === null || !Number.isFinite(v) || xs.length < 2 ? null : (100 * xs.findIndex((x) => x >= v)) / (xs.length - 1)));
  };
  const ma = rows.map((r) => r.s.dMa200 ?? r.s.dMa50);
  const fx = rows.map((r) => (r.s.f30 === null ? null : r.s.f30 - (base[r.dex] ?? 10.95)));
  const up = [rank(ma), rank(rows.map((r) => r.s.rsiW)), rank(rows.map((r) => r.s.rsiD)), rank(rows.map((r) => r.s.z1y)), rank(rows.map((r) => r.s.pctB)), rank(fx), rank(rows.map((r) => r.s.from52wH)), rank(rows.map((r) => r.s.slope60))];
  const neg = (xs: (number | null)[]) => xs.map((v) => (v === null ? null : -v));
  const dn = [rank(neg(ma)), rank(neg(rows.map((r) => r.s.rsiW))), rank(neg(rows.map((r) => r.s.rsiD))), rank(neg(rows.map((r) => r.s.z1y))), rank(neg(rows.map((r) => r.s.pctB))), rank(neg(fx)), rank(neg(rows.map((r) => r.s.ddAth))), rank(neg(rows.map((r) => r.s.from52wL)))];
  const avg = (cols: (number | null)[][], i: number) => { const xs = cols.map((c) => c[i]).filter((v): v is number => v !== null); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0; };
  rows.forEach((r, i) => { r.topInt = avg(up, i); r.botInt = avg(dn, i); });
}

function Table({ rows, side, onTheses, onCopy, copied }: { rows: Row[]; side: "top" | "bottom"; onTheses: (c: string) => void; onCopy: (c: string) => void; copied: string | null }) {
  return (
    <table className="w-full text-[12px] tnum">
      <thead className="text-left text-[11px] text-mute">
        <tr className="border-b border-line">
          <th className="px-2 py-1 font-normal">Market</th>
          <th className="px-2 py-1 font-normal text-right">Score</th>
          <th className="px-2 py-1 font-normal">Verdict</th>
          <th className="px-2 py-1 font-normal text-right">Price</th>
          <th className="px-2 py-1 font-normal text-right">From 4y high</th>
          <th className="px-2 py-1 font-normal text-right">vs 200d</th>
          <th className="px-2 py-1 font-normal text-right">wRSI</th>
          <th className="px-2 py-1 font-normal text-right">z 1y</th>
          <th className="px-2 py-1 font-normal text-right">Funding 30d</th>
          <th className="px-2 py-1 font-normal text-right">Vol ×</th>
          <th className="px-2 py-1 font-normal">Signals (⚡ = trigger)</th>
          <th className="px-2 py-1 font-normal" />
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const sc = side === "top" ? r.topScore : r.botScore;
          const v = side === "top" ? r.topVerdict : r.botVerdict;
          return (
            <tr key={r.coin} className="border-b border-line/50 align-top hover:bg-line/20">
              <td className="px-2 py-1 whitespace-nowrap">
                <span className="font-medium text-fg">{r.name}</span>
                {r.dex && <span className="ml-1 text-[10px] text-mute">{r.dex}</span>}
                {r.short && <span className="ml-1 text-[10px] text-warn" title="Under 200 traded days: some signals missing, listing-day highs overstate drawdowns">short history</span>}
                {r.s.splits.length > 0 && <span className="ml-1 text-[10px] text-info" title={r.s.splits.map((x) => `${x.ratio}:1 on ${x.date}`).join(", ")}>split-adjusted</span>}
              </td>
              <td className="px-2 py-1 text-right font-medium">{sc}/8</td>
              <td className="px-2 py-1 whitespace-nowrap">{v === "armed" ? <Badge tone={VERDICT_TONE[v]}>armed</Badge> : <span className="text-[10px] text-mute">{v}</span>}</td>
              <td className="px-2 py-1 text-right">{fmt.px(r.s.price)}</td>
              <td className={cn("px-2 py-1 text-right", r.s.ddAth <= -25 ? "text-bear" : "text-dim")}>{pct(r.s.ddAth)}</td>
              <td className="px-2 py-1 text-right">{pct(r.s.dMa200 ?? r.s.dMa50)}{r.s.dMa200 === null && r.s.dMa50 !== null ? <span className="text-[9px] text-mute"> 50d</span> : null}</td>
              <td className={cn("px-2 py-1 text-right", (r.s.rsiW ?? 50) <= 30 ? "text-bull" : (r.s.rsiW ?? 50) >= 70 ? "text-bear" : "")}>{num(r.s.rsiW)}</td>
              <td className="px-2 py-1 text-right">{num(r.s.z1y, 2)}</td>
              <td className={cn("px-2 py-1 text-right", (r.s.f30 ?? 0) < 0 ? "text-bull" : "")}>{pct(r.s.f30)}</td>
              <td className={cn("px-2 py-1 text-right", (r.s.volClimax ?? 0) >= 3 ? "text-warn" : "")}>{num(r.s.volClimax)}</td>
              <td className="px-2 py-1"><Chips conds={side === "top" ? r.top : r.bottom} side={side} /></td>
              <td className="px-2 py-1 whitespace-nowrap text-right text-[11px]">
                <button type="button" onClick={() => onTheses(r.coin)} className="mr-2 text-info hover:underline cursor-pointer">Theses</button>
                <button type="button" onClick={() => onCopy(r.coin)} className="text-dim hover:text-fg cursor-pointer">{copied === r.coin ? "Copied ✓" : "Copy sweep"}</button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function TurnsView() {
  const t = useTurns();
  const setView = useAtlas((s) => s.setView);
  const setFocusCoin = useAtlas((s) => s.setFocusCoin);
  const channels = useTelegram((s) => s.channels);
  const [minScore, setMinScore] = useState(3);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => { if (!t.startedAt) t.scan(MIN_VOLUME, MIN_OI); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const { rows, failed } = useMemo(() => {
    const ok = Object.values(t.rows).filter((x) => x.s);
    const base = baselines(ok.map((x) => ({ dex: x.m.dex, f30: x.s!.f30 })));
    const rows: Row[] = ok.map(({ m, s }) => {
      const { top, bottom } = score(s!, m.assetClass === "Crypto" ? "crypto" : "tradfi", base[m.dex] ?? 10.95);
      return {
        coin: m.coin, name: m.name, dex: m.dex, group: m.group, short: s!.tradedDays < 200, s: s!, top, bottom,
        topScore: top.filter((c) => c.hit).length, botScore: bottom.filter((c) => c.hit).length,
        topVerdict: verdict(top), botVerdict: verdict(bottom), topInt: 0, botInt: 0,
        missing: [...top, ...bottom].filter((c) => c.hit === null).length,
      };
    });
    intensities(rows, base);
    return { rows, failed: Object.values(t.rows).filter((x) => !x.s) };
  }, [t.rows]);

  const order = (side: "top" | "bottom") => (a: Row, b: Row) => {
    const rank = (v: Verdict) => (v === "armed" ? 1 : 0);
    return side === "bottom"
      ? b.botScore - a.botScore || rank(b.botVerdict) - rank(a.botVerdict) || b.botInt - a.botInt
      : b.topScore - a.topScore || rank(b.topVerdict) - rank(a.topVerdict) || b.topInt - a.topInt;
  };
  const bottoms = rows.filter((r) => r.botScore >= minScore).sort(order("bottom"));
  const tops = rows.filter((r) => r.topScore >= minScore).sort(order("top"));
  const armedB = rows.filter((r) => r.botVerdict === "armed").length, armedT = rows.filter((r) => r.topVerdict === "armed").length;
  const done = Object.keys(t.rows).length;

  const onTheses = (coin: string) => { setFocusCoin(coin); setView("theses"); };
  const onCopy = async (coin: string) => {
    try {
      await navigator.clipboard.writeText(sweepPrompt(MASTER_PROMPT, { market: coin, horizon: "position (months)", channels }));
      setCopied(coin); setTimeout(() => setCopied((c) => (c === coin ? null : c)), 2500);
    } catch { /* clipboard blocked: the Watchlist tab shows a manual copy box */ }
  };

  return (
    <div className="flex flex-col gap-3">
      <Card
        title="Tops & Bottoms"
        subtitle="Macro top and bottom conditions on every liquid Hyperliquid market (24h volume ≥ $2M, open interest ≥ $5M), from up to 1,500 daily candles (so highs and drawdowns are over about 4 years) and 30 days of funding. Grey chips are setups (the odds are high, often months early); ⚡ chips are triggers (capitulation or climax volume, a divergence at the extreme). The research rule: act only when at least 2 setups and 1 trigger line up, marked “armed”."
        right={
          <button type="button" disabled={t.running} onClick={() => t.scan(MIN_VOLUME, MIN_OI)} className="rounded border border-line px-2 py-0.5 text-[11px] text-dim hover:text-fg disabled:opacity-50 cursor-pointer">
            {t.running ? `Scanning ${done}/${t.total || "…"}` : "Rescan"}
          </button>
        }
      >
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-dim">{t.running ? `Scanning ${done} of ${t.total || "…"} markets…` : t.finishedAt ? `Scanned ${rows.length} markets at ${new Date(t.finishedAt).toLocaleTimeString()}` : ""}</span>
          {armedB > 0 && <Badge tone="bull">{armedB} bottom{armedB === 1 ? "" : "s"} armed</Badge>}
          {armedT > 0 && <Badge tone="bear">{armedT} top{armedT === 1 ? "" : "s"} armed</Badge>}
          <label className="ml-auto text-dim">show score ≥
            <select value={minScore} onChange={(e) => setMinScore(Number(e.target.value))} className="ml-1 rounded border border-line bg-bg px-1 py-0.5 text-fg">
              {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </div>
        {t.running && <div className="mt-2 h-1 rounded bg-line"><div className="h-1 rounded bg-info transition-all" style={{ width: `${t.total ? (100 * done) / t.total : 5}%` }} /></div>}
      </Card>

      {t.error && <Unavailable reason={`Scan failed: ${t.error}`} />}

      <Card title={`Bottom candidates (${bottoms.length})`} subtitle="Drawdown, distance below the 200-day average, weekly RSI, capitulation volume, shorts paying, bullish divergence near the low, 1-year z-score, losing streak. Crypto uses wider thresholds than stocks, indices and commodities." bodyClass="p-0 overflow-x-auto">
        {bottoms.length ? <Table rows={bottoms} side="bottom" onTheses={onTheses} onCopy={onCopy} copied={copied} /> : <div className="p-3 text-[12px] text-dim">{t.running ? "Waiting for data…" : "No market meets the minimum score."}</div>}
      </Card>

      <Card title={`Top candidates (${tops.length})`} subtitle="Stretch above the 200-day average, weekly RSI, parabolic acceleration, climax volume on an up move, hot funding, bearish divergence near the high, 1-year z-score, winning streak." bodyClass="p-0 overflow-x-auto">
        {tops.length ? <Table rows={tops} side="top" onTheses={onTheses} onCopy={onCopy} copied={copied} /> : <div className="p-3 text-[12px] text-dim">{t.running ? "Waiting for data…" : "No market meets the minimum score: nothing looks like a top right now."}</div>}
      </Card>

      <Card title="Read before acting" subtitle={undefined}>
        <ul className="list-disc pl-4 text-[11px] text-dim space-y-1">
          <li>Setups are often months early: Livermore, Burry and Paulson were all deep under water before they were right. Wait for a trigger and size so you can survive being early.</li>
          <li>Hyperliquid candles are not split-adjusted. Splits on stock perps are detected from the price gap and back-adjusted (marked “split-adjusted”); check any new split by hand.</li>
          <li>Markets with under 200 traded days miss the 200-day average and some other signals; for newly listed names, a drop from the listing-day high overstates the drawdown. Crypto history before Hyperliquid listing comes from reference candles (prices only, no volume).</li>
          <li>Weekly RSI includes the current partial week. Open interest has no public history, so its change isn't used. Funding is a gauge of fragility, not a timer.</li>
          {failed.length > 0 && <li className="text-warn">Not scanned: {failed.map((f) => `${f.m.coin} (${f.err ?? "error"})`).join(", ")}.</li>}
        </ul>
      </Card>
    </div>
  );
}
