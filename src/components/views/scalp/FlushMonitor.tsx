"use client";

import { useEffect, useMemo } from "react";
import { DONCHIAN, FLUSH, FLUSH_UNIVERSE, tally } from "@/lib/scalp/flush";
import { useFlush } from "@/lib/scalp/flushStore";
import { useAtlas } from "@/lib/state/store";
import { Badge, Card, cn, fmt } from "../../ui";

const bps = (v: number | undefined) => (v === undefined ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(0)}`);
/** Prices at the exchange's own precision (5 significant figures), so a level like 0.003571 is not shown as 0.0036. */
const px = (v: number) => (!(v > 0) ? "—" : v >= 1000 ? fmt.px(v, 1) : v >= 1 ? fmt.px(v, 4) : Number(v.toPrecision(5)).toString());
const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * Live paper monitor for the two near misses of the edge hunt. Both are labelled with their test
 * result so nobody mistakes a running tally for an edge; the point is to collect fills confirmed by
 * Hyperliquid's own trade feed, which no backtest had.
 */
export function FlushMonitor({ now }: { now: number }) {
  const f = useFlush();
  const atlas = useAtlas();
  useEffect(() => { f.start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const through = useMemo(() => tally(f.fills.filter((x) => x.through)), [f.fills]);
  const touched = f.fills.filter((x) => !x.through).length;
  const open = f.fills.filter((x) => x.exitTs === undefined);
  const rows = FLUSH_UNIVERSE.map((c) => f.resting[c]).filter(Boolean).sort((a, b) => (a.blocked ? 1 : 0) - (b.blocked ? 1 : 0) || a.coin.localeCompare(b.coin));
  const resting = rows.filter((r) => !r.blocked).length;
  const daysLive = Math.max(0, (now - f.since) / 86_400_000);
  const recent = [...f.fills].reverse().slice(0, 12);
  const H = FLUSH.holdout;

  const sendToLadder = (coin: string, px: number) => {
    atlas.setFocusCoin(coin);
    atlas.setTerminalParams({ coin, dir: "LONG", limitPx: px });
    atlas.setView("terminal");
  };

  return (
    <Card
      title="Flush bid: live paper fills (not an edge)"
      subtitle={`The one rule that was positive in every period since 2022 and on the holdout, but FAILED the holdout bar: ${bps(H.netBps)} bps per fill, ${H.n} fills over ${H.days} active days, t ${H.t} against a required 2.9, 1 of 3 months positive. Rule: for each of ${FLUSH_UNIVERSE.length} alts with $5M+/day of volume, rest a post-only bid 3% under the close 10 minutes ago, only while the coin has been calm for 30 minutes; a fill is counted when Hyperliquid prints a trade at least one tick through the bid; exit at market 60 minutes later. Fees 1.5 bps maker in, 4.5 bps + slippage out, funding at hour marks. Nothing is sent anywhere; this is a log of what would have filled on Hyperliquid itself.`}
      right={<span className="text-[11px] text-dim tnum">{f.ws === "live" ? "● trades feed" : f.ws}{f.error ? ` · ${f.error}` : ""}</span>}
    >
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-dim">
        <Badge tone={resting ? "info" : "dim"}>{resting} of {rows.length} bids resting now</Badge>
        <Badge tone={open.length ? "warn" : "dim"}>{open.length} open</Badge>
        <span className="tnum">live {daysLive.toFixed(1)} days · {f.minutesResting.toLocaleString()} order-minutes · {touched ? `${touched} touched without trading through · ` : ""}<button type="button" onClick={f.reset} className="underline cursor-pointer">reset</button></span>
      </div>

      <div className="mt-2 grid gap-2 md:grid-cols-2">
        <div className="rounded border border-line p-2 text-[11px] tnum">
          <div className="mb-1 text-mute">Live tally (fills that traded through)</div>
          {through.n ? (
            <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              <span className="text-dim">net per fill</span><span className={through.mean >= 0 ? "text-bull" : "text-bear"}>{bps(through.mean)} bps · hit {(100 * through.hit).toFixed(0)}%</span>
              <span className="text-dim">fills / days</span><span>{through.n} / {through.days} · worst day {bps(through.worstDay)}</span>
              <span className="text-dim">t-stat</span><span>{through.tTrade.toFixed(2)} per trade · {through.tDay.toFixed(2)} per day <span className="text-mute">(needs 2.9 and 100+ fills)</span></span>
            </div>
          ) : <div className="text-mute">No fills yet. The rule fills about 0.5–0.7 times a day across all coins, in clusters; expect weeks of nothing.</div>}
          <div className="mt-1 text-mute">Holdout for comparison: {bps(H.netBps)} bps, n {H.n}, t {H.t}, {H.verdict} ({H.window}). Compare after about 150 fills.</div>
        </div>
        <div className="rounded border border-line p-2 text-[11px]">
          <div className="mb-1 text-mute">Low-vol Donchian 4h (development only, never holdout-tested)</div>
          <div className="text-dim">30-bar close breakout on BTC/ETH when 30-day vol is in the bottom third of its year, 1×ATR stop, 72h hold. Dev: {DONCHIAN.dev.btcEth}; the top 5 trades are about 90% of each period, so a tally needs 1–2 years.</div>
          <div className="mt-1 flex flex-col gap-0.5 tnum">
            {["BTC", "ETH"].map((c) => {
              const d = f.donchian[c];
              const t = f.donchianTrades.find((x) => x.coin === c && !x.exitT);
              return (
                <div key={c} className="flex flex-wrap gap-x-2">
                  <span className="w-8 font-medium text-fg">{c}</span>
                  {d ? <>
                    <span className={d.lowVol ? "text-info" : "text-mute"}>vol rank {(100 * d.rvRank).toFixed(0)}% {d.lowVol ? "· armed" : "· not armed (needs < 33%)"}</span>
                    <span className="text-dim">channel {px(d.low)}–{px(d.high)}</span>
                    {d.signal ? <span className={d.signal > 0 ? "text-bull" : "text-bear"}>signal {d.signal > 0 ? "LONG" : "SHORT"} at {hhmm(d.t)}</span> : null}
                    {t ? <span className={t.side > 0 ? "text-bull" : "text-bear"}>paper {t.side > 0 ? "long" : "short"} from {px(t.entry)}</span> : null}
                  </> : <span className="text-mute">loading a year of 4h candles…</span>}
                </div>
              );
            })}
            {f.donchianTrades.filter((t) => t.exitT).slice(-3).reverse().map((t) => (
              <div key={`${t.coin}${t.entryT}`} className="text-dim">{t.coin} {t.side > 0 ? "long" : "short"} {px(t.entry)} → {px(t.exit ?? 0)} ({t.reason}) <span className={(t.netBps ?? 0) >= 0 ? "text-bull" : "text-bear"}>{bps(t.netBps)} bps</span></div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-2 grid gap-2 md:grid-cols-2">
        <div className="max-h-72 overflow-y-auto rounded border border-line">
          <table className="w-full text-[11px] tnum">
            <thead className="sticky top-0 bg-bg text-left text-mute"><tr><th className="px-2 py-1 font-normal">Coin</th><th className="px-2 py-1 text-right font-normal">Price</th><th className="px-2 py-1 text-right font-normal">Bid</th><th className="px-2 py-1 text-right font-normal">Below</th><th className="px-2 py-1 font-normal">Status</th><th className="px-2 py-1 font-normal" /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.coin} className={cn("border-t border-line/50", r.blocked && "text-mute")}>
                  <td className="px-2 py-0.5 font-medium">{r.coin}</td>
                  <td className="px-2 py-0.5 text-right">{px(r.price)}</td>
                  <td className="px-2 py-0.5 text-right">{px(r.level.level)}</td>
                  <td className="px-2 py-0.5 text-right">{r.price > 0 ? `${(100 * (1 - r.level.level / r.price)).toFixed(2)}%` : "—"}</td>
                  <td className="px-2 py-0.5">{r.blocked ?? <span className="text-info">resting</span>}</td>
                  <td className="px-2 py-0.5 text-right">{!r.blocked && <button type="button" onClick={() => sendToLadder(r.coin, r.level.level)} className="text-dim underline hover:text-fg cursor-pointer" title="Open the terminal with this limit price staged; cancel and re-stage each minute as the level moves">ladder →</button>}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={6} className="px-2 py-2 text-mute">Loading 1-minute history for {FLUSH_UNIVERSE.length} coins…</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="max-h-72 overflow-y-auto rounded border border-line">
          <table className="w-full text-[11px] tnum">
            <thead className="sticky top-0 bg-bg text-left text-mute"><tr><th className="px-2 py-1 font-normal">Fill</th><th className="px-2 py-1 text-right font-normal">Bid</th><th className="px-2 py-1 text-right font-normal">Low print</th><th className="px-2 py-1 text-right font-normal">Exit</th><th className="px-2 py-1 text-right font-normal">Net bps</th></tr></thead>
            <tbody>
              {recent.map((x) => (
                <tr key={`${x.coin}${x.minute}`} className={cn("border-t border-line/50", !x.through && "text-mute")}>
                  <td className="px-2 py-0.5"><span className="text-dim">{new Date(x.ts).toLocaleDateString([], { month: "short", day: "numeric" })} {hhmm(x.ts)}</span> <span className="font-medium text-fg">{x.coin}</span>{!x.through && <span className="ml-1 text-[10px]">touched only</span>}</td>
                  <td className="px-2 py-0.5 text-right">{px(x.level)}</td>
                  <td className="px-2 py-0.5 text-right">{px(x.low)}</td>
                  <td className="px-2 py-0.5 text-right">{x.exitPx !== undefined ? px(x.exitPx) : <span className="text-warn">due {hhmm(x.exitDue)}</span>}</td>
                  <td className={cn("px-2 py-0.5 text-right", x.netBps === undefined ? "text-mute" : x.netBps >= 0 ? "text-bull" : "text-bear")}>{bps(x.netBps)}</td>
                </tr>
              ))}
              {!recent.length && <tr><td colSpan={5} className="px-2 py-2 text-mute">Fills will appear here with the Hyperliquid print that caused them.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
}
