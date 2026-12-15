"use client";

import { useEffect, useMemo } from "react";
import { CARRY, carryPerDayBps, carryTally, positionNet } from "@/lib/scalp/carry";
import { useCarry, type CarryRow } from "@/lib/scalp/carryStore";
import { useAtlas } from "@/lib/state/store";
import { Badge, Card, cn, fmt } from "../../ui";

const bps = (v: number | undefined, d = 0) => (v === undefined ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}`);
const pct = (v: number) => `${v >= 0 ? "+" : ""}${(100 * v).toFixed(0)}%`;
const px = (v: number) => (!(v > 0) ? "—" : v >= 1000 ? fmt.px(v, 1) : v >= 1 ? fmt.px(v, 4) : Number(v.toPrecision(5)).toString());
const when = (t: number) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const usdM = (v: number) => (v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`);

const stateLabel = (r: CarryRow) => {
  if (r.pending === "open") return <span className="text-bull">opens next hour</span>;
  if (r.pending === "close") return <span className="text-warn">closes next hour</span>;
  if (!r.signal) return <span className="text-mute">needs 72 prints ({r.signal === null ? "loading" : ""})</span>;
  switch (r.signal.state) {
    case "enter": return <span className="text-bull">ON · short perp, buy spot</span>;
    case "hold": return <span className="text-info">holding · exit under {pct(CARRY.exitAnn)}</span>;
    case "exit": return <span className="text-warn">exit</span>;
    default: return <span className="text-mute">off · needs {">"} {pct(CARRY.enterAnn)}</span>;
  }
};

/**
 * Live signal for the funding carry, the one rule that passed a holdout on paper, with the paper book that
 * marks what the terminal's perp leg plus a spot leg would have made. The hedge venue is the whole
 * question: Hyperliquid spot covers a handful of coins, everything else needs spot on another exchange.
 */
export function CarryMonitor({ now }: { now: number }) {
  const c = useCarry();
  const atlas = useAtlas();
  useEffect(() => { c.start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const H = CARRY.holdout;
  const open = c.positions.filter((p) => p.closedT === undefined);
  const tally = useMemo(() => carryTally(c.positions, now), [c.positions, now]);
  const rows = useMemo(() => {
    const rank = (r: CarryRow) => (r.pending ? 0 : r.signal?.state === "hold" || r.signal?.state === "enter" ? 1 : r.signal?.state === "exit" ? 2 : 3);
    return [...c.rows].sort((a, b) => rank(a) - rank(b) || (b.signal?.meanAnn ?? -9) - (a.signal?.meanAnn ?? -9));
  }, [c.rows]);
  const on = rows.filter((r) => r.signal && (r.signal.state === "enter" || r.signal.state === "hold")).length;
  const negative = rows.filter((r) => r.signal && r.signal.meanAnn < -CARRY.enterAnn).length;
  const hlHedgeable = rows.filter((r) => r.hedge === "hl-spot").length;
  const shown = rows.slice(0, 28);
  const daysLive = Math.max(0, (now - c.since) / 86_400_000);

  const sendShort = (coin: string) => {
    atlas.setFocusCoin(coin);
    atlas.setTerminalParams({ coin, dir: "SHORT" });
    atlas.setView("terminal");
  };

  return (
    <Card
      title="Funding carry: live signal (passed its holdout on paper, re-costed to 1–3% a year: paper only)"
      subtitle={`The one rule of five swarms that passed a holdout. Each hour, average Hyperliquid's hourly funding over the last 72 hours; above ${pct(CARRY.enterAnn)} a year, short the perp and buy the same amount of the coin as spot; unwind under ${pct(CARRY.exitAnn)}. As frozen in round 4 (short side, 48 coins, spot at the oracle, 10 bps fee, ${H.window}) it made ${bps(H.cex.bpsWeek, 1)} bps per $1 gross per active week, t ${H.cex.t} against a bar of ${H.bar}. Round 5 reproduced that exactly and re-costed it for a real account: the 48 coins were today's survivors, the cost line dropped a lone short's fees, and the oracle hedge booked a crash-week gain real spot never paid. Hedged on whichever of Binance, OKX, Kraken or Coinbase listed the coin at entry: ${bps(H.pit.bpsWeek, 1)} bps per active week, t ${H.pit.t}, worst week ${bps(H.pit.worstWeek, 1)}, ${Math.round(H.pit.xmrShare * 100)}% of it XMR on Kraken; with a liquidity floor ${bps(H.liq.bpsWeek, 1)}, t ${H.liq.t}. On the capital the positions actually reserve that is about ${H.pit.pctYrReserved}% a year, and the perp ran 33%+ against the short in ${H.squeezes} episodes. The HL-spot-only version ${H.hl.verdict} (t ${H.hl.t}). So: a small yield that needs a second exchange, not an edge to size. The paper book below holds one fixed unit per leg, credits every funding print, marks the spot leg at Hyperliquid's own spot when it has $2M+/day and at the oracle otherwise, charges taker on both legs, caps the book at ${CARRY.maxPositions} positions and closes a short the perp has run ${pct(CARRY.stopMove)} against. The perp leg goes to the terminal; the spot leg is yours to place on an exchange that lists the coin. Coins with deeply negative funding would be the mirror trade; it needs a spot borrow, so it is listed, not run.`}
      right={<span className="text-[11px] text-dim tnum">{c.refreshedAt ? `funding refreshed ${new Date(c.refreshedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "loading funding history…"}{c.error ? ` · ${c.error}` : ""}</span>}
    >
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-dim">
        <Badge tone={on ? "bull" : "dim"}>{on} of {rows.length} coins above {pct(CARRY.enterAnn)}</Badge>
        <Badge tone={open.length ? "info" : "dim"}>{open.length} paper positions open</Badge>
        <Badge tone={c.medianAnn < 0 ? "bear" : "dim"}>median funding {pct(c.medianAnn)} a year{c.medianAnn < 0 ? " · shorts are paying" : ""}</Badge>
        <span className="tnum">{negative} coins under {pct(-CARRY.enterAnn)} (mirror trade, not run) · {hlHedgeable} hedgeable on HL spot · live {daysLive.toFixed(1)} days · <button type="button" onClick={c.reset} className="underline cursor-pointer">reset</button></span>
      </div>

      <div className="mt-2 grid gap-2 md:grid-cols-2">
        <div className="max-h-80 overflow-y-auto rounded border border-line">
          <table className="w-full text-[11px] tnum">
            <thead className="sticky top-0 bg-bg text-left text-mute"><tr><th className="px-2 py-1 font-normal">Coin</th><th className="px-2 py-1 text-right font-normal">Funding now</th><th className="px-2 py-1 text-right font-normal">72h mean</th><th className="px-2 py-1 text-right font-normal">Carry/day</th><th className="px-2 py-1 font-normal">Spot hedge</th><th className="px-2 py-1 font-normal">State</th><th className="px-2 py-1 font-normal" /></tr></thead>
            <tbody>
              {shown.map((r) => {
                const live = r.signal && (r.signal.state === "enter" || r.signal.state === "hold");
                return (
                  <tr key={r.coin} className={cn("border-t border-line/50", !live && !r.pending && "text-mute")}>
                    <td className="px-2 py-0.5 font-medium" title={`perp ${usdM(r.volUsd)}/day · OI ${usdM(r.oiUsd)} · premium ${bps(r.premiumBps, 1)} bps`}>{r.coin}</td>
                    <td className={cn("px-2 py-0.5 text-right", r.fundingNowAnn > CARRY.enterAnn ? "text-bull" : r.fundingNowAnn < -CARRY.enterAnn ? "text-bear" : "")}>{pct(r.fundingNowAnn)}</td>
                    <td className={cn("px-2 py-0.5 text-right", r.signal && r.signal.meanAnn > CARRY.enterAnn ? "text-bull" : "")}>{r.signal ? pct(r.signal.meanAnn) : "—"}</td>
                    <td className="px-2 py-0.5 text-right">{r.signal ? `${bps(carryPerDayBps(r.signal.meanAnn), 1)} bps` : "—"}</td>
                    <td className="px-2 py-0.5">{r.spot ? <span className={r.hedge === "hl-spot" ? "text-info" : "text-mute"} title={`${r.spot.pair} ${usdM(r.spot.volUsd)}/day on Hyperliquid spot`}>HL {r.spot.pair.split("/")[0]} {usdM(r.spot.volUsd)}</span> : <span className="text-mute">other venue</span>}</td>
                    <td className="px-2 py-0.5">{stateLabel(r)}</td>
                    <td className="px-2 py-0.5 text-right">{live || r.pending === "open" ? <button type="button" onClick={() => sendShort(r.coin)} className="text-dim underline hover:text-fg cursor-pointer" title="Open the terminal with a short on this perp staged; place the spot leg on the exchange that lists it">short perp →</button> : null}</td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={7} className="px-2 py-2 text-mute">Loading every Hyperliquid perp with $5M+/day and its last 72 funding prints…</td></tr>}
              {rows.length > shown.length && <tr><td colSpan={7} className="px-2 py-1 text-mute">{rows.length - shown.length} more coins off, sorted by 72h funding</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="flex flex-col gap-2">
          <div className="rounded border border-line p-2 text-[11px] tnum">
            <div className="mb-1 text-mute">Paper book (fixed units, both legs taker, bps of gross)</div>
            {tally.episodes ? (
              <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                <span className="text-dim">per active week</span><span className={tally.bpsPerActiveWeek >= 0 ? "text-bull" : "text-bear"}>{bps(tally.bpsPerActiveWeek, 1)} bps over {tally.activeWeeks} weeks · worst {bps(tally.worstWeek, 1)}</span>
                <span className="text-dim">episodes</span><span>{tally.episodes} ({tally.closed} closed) · total {bps(tally.totalBps, 0)} bps</span>
                <span className="text-dim">of which</span><span>funding {bps(tally.fundingBps, 0)} · basis {bps(tally.basisBps, 0)} · costs −{tally.costBps.toFixed(0)}</span>
              </div>
            ) : <div className="text-mute">No position yet. The rule was in a position {H.cex.activeWeeks} of {H.cex.weeks} holdout weeks with about 4 coins open at a time; when funding across the board is negative, as it is in sell-offs, nothing qualifies.</div>}
            <div className="mt-1 text-mute">For comparison ({H.window}): {bps(H.cex.bpsWeek, 1)} bps per active week as frozen, {bps(H.pit.bpsWeek, 1)} with the hedge venue chosen at entry, {bps(H.liq.bpsWeek, 1)} with a liquidity floor ({H.pit.verdict}). The live book is the same rule on prices Hyperliquid actually printed.</div>
          </div>
          <div className="max-h-56 overflow-y-auto rounded border border-line">
            <table className="w-full text-[11px] tnum">
              <thead className="sticky top-0 bg-bg text-left text-mute"><tr><th className="px-2 py-1 font-normal">Position</th><th className="px-2 py-1 text-right font-normal">Perp</th><th className="px-2 py-1 text-right font-normal">Funding</th><th className="px-2 py-1 text-right font-normal">Basis</th><th className="px-2 py-1 text-right font-normal">Net</th></tr></thead>
              <tbody>
                {[...c.positions].reverse().slice(0, 20).map((p) => {
                  const net = positionNet(p);
                  return (
                    <tr key={`${p.coin}${p.openedT}`} className={cn("border-t border-line/50", p.closedT !== undefined && "text-mute")}>
                      <td className="px-2 py-0.5"><span className="font-medium text-fg">{p.coin}</span> <span className="text-dim">{when(p.openedT)}{p.closedT !== undefined ? ` → ${when(p.closedT)}` : ""} · {p.hedge === "hl-spot" ? "HL spot" : "spot at oracle"} · {pct(p.signalAtOpen)}</span></td>
                      <td className="px-2 py-0.5 text-right">{px(p.perpEntry)}{p.perpExit !== undefined ? ` → ${px(p.perpExit)}` : ""}</td>
                      <td className="px-2 py-0.5 text-right">{bps(p.fundingBps, 1)} <span className="text-mute">({p.prints}h)</span></td>
                      <td className="px-2 py-0.5 text-right">{bps(p.basisBps, 1)}</td>
                      <td className={cn("px-2 py-0.5 text-right", net >= 0 ? "text-bull" : "text-bear")}>{bps(net, 1)}</td>
                    </tr>
                  );
                })}
                {!c.positions.length && <tr><td colSpan={5} className="px-2 py-2 text-mute">Positions open one hour after a coin's 72h mean crosses {pct(CARRY.enterAnn)} and close one hour after it drops under {pct(CARRY.exitAnn)}.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </Card>
  );
}
