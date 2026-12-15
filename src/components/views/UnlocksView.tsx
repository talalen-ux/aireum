"use client";

import { useEffect, useMemo, useState } from "react";
import { useAtlas } from "@/lib/state/store";
import { replayTally, UNLOCK } from "@/lib/unlocks/core";
import { useUnlocks, type CalendarRow } from "@/lib/unlocks/store";
import { Badge, Card, cn, fmt } from "../ui";

const bps = (v: number, d = 0) => `${v >= 0 ? "+" : ""}${v.toFixed(d)}`;
const pct = (v: number, d = 1) => `${(100 * v).toFixed(d)}%`;
const px = (v: number | null) => (!v || !(v > 0) ? "—" : v >= 1000 ? fmt.px(v, 1) : v >= 1 ? fmt.px(v, 4) : Number(v.toPrecision(4)).toString());
const usd = (v: number) => (v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}k` : `$${v.toFixed(0)}`);
const date = (t: number) => new Date(t).toISOString().slice(5, 10);
const days = (d: number) => (Math.abs(d) < 1 ? `${Math.round(d * 24)}h` : `${d.toFixed(1)}d`);

function StageBadge({ r }: { r: CalendarRow }) {
  if (!r.isolated) return <Badge tone="dim">not isolated</Badge>;
  if (r.stage === "open") return <Badge tone="bear">SHORT · covers in {days(r.daysToUnlock)}</Badge>;
  if (r.stage === "watch") return <Badge tone={r.daysToEntry < 2 ? "warn" : "info"}>entry in {days(r.daysToEntry)}</Badge>;
  return <Badge tone="dim">done</Badge>;
}

export function UnlocksView() {
  const u = useUnlocks();
  const atlas = useAtlas();
  const [showAll, setShowAll] = useState(false);
  useEffect(() => { u.start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const R = UNLOCK.research, H = R.holdout, V = R.hedged;
  const now = Date.now();
  const ahead = useMemo(() => u.rows.filter((r) => r.stage !== "done" && (showAll || r.coin)).sort((a, b) => a.t - b.t), [u.rows, showAll]);
  const open = ahead.filter((r) => r.stage === "open" && r.isolated && r.coin);
  const tally = useMemo(() => replayTally(u.replay), [u.replay]);
  const sendShort = (coin: string) => { atlas.setFocusCoin(coin); atlas.setTerminalParams({ coin, dir: "SHORT" }); atlas.setView("terminal"); };

  return (
    <div className="space-y-3">
      <Card
        title="Unlock short: passed its holdout raw, not promoted once hedged"
        subtitle={`Scheduled cliff unlocks are forced supply with a public date. The frozen rule: when a token's cliff is ${pct(UNLOCK.minShare)}+ of circulating supply and no other cliff of ${pct(UNLOCK.isoShare, 2)}+ sits within ${UNLOCK.isoDays} days, short the perp at the daily open five days before, cover at the open of the unlock day; ${UNLOCK.costRt} bps round trip plus funding. Development validation (${R.dev.window}): ${R.dev.n} events, ${bps(R.dev.bps)} bps each, t ${R.dev.t}. One holdout look (${H.window}): ${H.n} events, ${bps(H.bps)} bps each, t ${H.t} clustered by exit week, hit ${pct(H.hit)}, positive in all three thirds (${H.thirds.map((x) => bps(x)).join(", ")}), funding cost ${bps(H.fundingBps)}; on Hyperliquid alone ${H.hl.n} events at ${bps(H.hl.bps)}, t ${H.hl.t}. Why it is not promoted: a second verifier hedged every event. Short the coin and long BTC over the same window: ${bps(V.btc.bps)} bps, t ${V.btc.t}, over the ${R.bar} bar but under the ${V.lookBar} that fourteen holdout looks require. Short the coin and long a basket of the other listed alts: ${bps(V.basket.bps)} bps, t ${V.basket.t}. So most of the raw number is alts underperforming BTC in a bear, not the unlock. What is left sits in the largest cliffs (10%+ of supply: ${bps(V.byShareBps["10%+"])} bps basket-hedged over 59 events, a post-hoc cut to forward-test, not to trade) and in illiquid names: ${pct(V.top10ShareOfNet, 0)} of the profit came from ten tokens, and 1% of daily Hyperliquid volume is about $${(V.capacityUsd.median / 1000).toFixed(0)}k a trade. The BTC-hedged result has shrunk every half-year since 2025H1 (${bps(V.eras["2025H1"])} to ${bps(V.eras["2026H2"])}). Since 2022 the week before an unlock has been ${bps(R.preDropByYear[2022])} to ${bps(R.preDropByYear[2025])} bps against BTC every year, while the drift after the date has gone. Below: the live calendar from DefiLlama's index, and the rule replayed on Hyperliquid's own daily opens and hourly funding for the last 60 days.`}
        right={<span className="text-[11px] text-dim tnum">{u.loading ? "loading calendar…" : u.asOf ? `${u.protocols} protocols · ${u.events.length} events ±60d · as of ${new Date(u.asOf).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}{u.error ? ` · ${u.error}` : ""}</span>}
      >
        <div className="flex flex-wrap gap-2 items-center text-[11px] mb-2">
          <Badge tone={open.length ? "bear" : "dim"}>{open.length} short window{open.length === 1 ? "" : "s"} open now</Badge>
          <Badge tone="info">{ahead.filter((r) => r.stage === "watch" && r.isolated && r.coin).length} entries ahead on Hyperliquid</Badge>
          <Badge tone="model">replay: {tally.n} closed, {bps(tally.mean)} bps mean, hit {pct(tally.hit, 0)}, t {tally.t.toFixed(1)}{tally.open ? ` · ${tally.open} open ${bps(tally.openBps)}` : ""}{!u.replayDone && u.events.length ? " · replaying…" : ""}</Badge>
          <label className="ml-auto flex items-center gap-1 text-dim cursor-pointer"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> show tokens without a Hyperliquid perp</label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] tnum">
            <thead><tr className="text-dim text-left"><th className="px-2 py-1">token</th><th className="px-2 py-1">unlock (UTC)</th><th className="px-2 py-1">entry</th><th className="px-2 py-1 text-right">share</th><th className="px-2 py-1 text-right">value</th><th className="px-2 py-1 text-right">mcap</th><th className="px-2 py-1">to</th><th className="px-2 py-1">state</th><th className="px-2 py-1 text-right">mark</th><th className="px-2 py-1"></th></tr></thead>
            <tbody>
              {ahead.slice(0, 60).map((r) => (
                <tr key={`${r.slug}:${r.t}`} className={cn("border-t border-line/60", r.stage === "open" && r.isolated && r.coin && "bg-bear/5")}>
                  <td className="px-2 py-0.5 font-medium">{r.symbol}{r.coin && r.coin !== r.symbol ? <span className="text-dim"> ({r.coin})</span> : null}<span className="text-mute font-normal"> {r.name}</span></td>
                  <td className="px-2 py-0.5">{date(r.t)}</td>
                  <td className="px-2 py-0.5 text-dim">{date(r.entryT)}</td>
                  <td className={cn("px-2 py-0.5 text-right", r.share >= 0.03 ? "text-bear" : "")}>{pct(r.share, 2)}</td>
                  <td className="px-2 py-0.5 text-right">{usd(r.usd)}</td>
                  <td className="px-2 py-0.5 text-right text-dim">{r.mcap ? usd(r.mcap) : "—"}</td>
                  <td className="px-2 py-0.5 text-dim truncate max-w-[180px]">{r.recipients.join(", ") || (r.kind === "scheduled" ? "scheduled" : "derived")}</td>
                  <td className="px-2 py-0.5"><StageBadge r={r} /></td>
                  <td className="px-2 py-0.5 text-right">{px(r.mark)}</td>
                  <td className="px-2 py-0.5 text-right">{r.coin && r.isolated && r.stage !== "done" ? <button type="button" onClick={() => sendShort(r.coin!)} className="rounded border border-bear/40 px-2 py-0.5 text-bear hover:bg-bear/10 cursor-pointer">short in terminal →</button> : r.coin ? null : <span className="text-mute">no HL perp</span>}</td>
                </tr>
              ))}
              {!ahead.length && <tr><td className="px-2 py-2 text-mute" colSpan={10}>{u.loading ? "Loading the unlock calendar…" : u.error ? "Calendar unavailable." : "No qualifying unlocks in the next 60 days."}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="text-[10px] text-mute mt-2">Entry is the 00:00 UTC daily open five days before the unlock day; cover at the 00:00 UTC open of the unlock day. The frozen rule also requires 30 days of trading before entry. Shares use today&apos;s circulating supply; the schedule is DefiLlama&apos;s current version. The terminal button pre-fills the coin and side only: size is yours. Nothing here is sized by ATLAS.</div>
      </Card>

      <GameCard />

      <Card title="Replay: the rule on Hyperliquid&apos;s own candles, last 60 days" subtitle="Deterministic, not a paper book that needs the page open: for every isolated 0.5%+ cliff with a Hyperliquid perp, entry at the T-5 daily open, exit at the T open (or the live mid while the window is open), hourly funding summed from Hyperliquid, 15 bps round trip charged. The holdout mean to compare against is the number in the header.">
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] tnum">
            <thead><tr className="text-dim text-left"><th className="px-2 py-1">coin</th><th className="px-2 py-1">entry</th><th className="px-2 py-1">unlock</th><th className="px-2 py-1 text-right">share</th><th className="px-2 py-1 text-right">entry px</th><th className="px-2 py-1 text-right">exit px</th><th className="px-2 py-1 text-right">funding</th><th className="px-2 py-1 text-right">net bps</th><th className="px-2 py-1">state</th></tr></thead>
            <tbody>
              {u.replay.map((r) => (
                <tr key={`${r.coin}:${r.t}`} className="border-t border-line/60">
                  <td className="px-2 py-0.5 font-medium">{r.coin}</td>
                  <td className="px-2 py-0.5">{date(r.entryT)}</td>
                  <td className="px-2 py-0.5">{date(r.t)}</td>
                  <td className="px-2 py-0.5 text-right">{pct(r.share, 2)}</td>
                  <td className="px-2 py-0.5 text-right">{px(r.entryPx)}</td>
                  <td className="px-2 py-0.5 text-right">{px(r.exitPx)}</td>
                  <td className="px-2 py-0.5 text-right text-dim">{bps(r.fundingBps, 1)}</td>
                  <td className={cn("px-2 py-0.5 text-right font-medium", r.netBps >= 0 ? "text-bull" : "text-bear")}>{bps(r.netBps)}</td>
                  <td className="px-2 py-0.5">{r.closed ? <span className="text-dim">closed</span> : <span className="text-bear">open · marks at mid, {days((r.t - now) / 86_400_000)} to cover</span>}</td>
                </tr>
              ))}
              {!u.replay.length && <tr><td className="px-2 py-2 text-mute" colSpan={9}>{u.replayDone ? "No qualifying Hyperliquid unlocks in the last 60 days." : "Replaying…"}</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function GameCard() {
  const G = UNLOCK.research.game;
  return (
    <Card
      title="The game: who pays, and how the players adapted"
      subtitle="A rule is only as good as the loser it names. Here the loser is the holder who sits through a public supply increase, and the forced seller is the recipient. Both adapted. Recipients now pre-sell over the counter, so the drift after the date has gone. Calendar shorts all read the same weekly lists, so the whole pre-unlock move has compressed into the last five days, where this rule sits. The predicted signature of a crowded trade (move compresses, per-event profit shrinks while the event count grows) is what the data show. Abnormal returns below are coin minus BTC minus the coin's own non-event drift, development data only."
    >
      <div className="grid gap-3 md:grid-cols-2">
        <table className="w-full text-[12px] tnum">
          <thead className="text-dim text-[11px]">
            <tr><th className="text-left font-normal">era</th><th className="text-right font-normal">events</th><th className="text-right font-normal">T-14..T-6</th><th className="text-right font-normal">T-5..T</th><th className="text-right font-normal">after T</th><th className="text-right font-normal">center of drop</th></tr>
          </thead>
          <tbody>
            {G.timing.map((r) => (
              <tr key={r.era} className="border-t border-line/40">
                <td>{r.era}</td>
                <td className="text-right">{r.n}</td>
                <td className={cn("text-right", r.early < 0 ? "text-bear" : "text-bull")}>{bps(r.early)}</td>
                <td className={cn("text-right", r.window < 0 ? "text-bear" : "text-bull")}>{bps(r.window)}</td>
                <td className={cn("text-right", r.post < 0 ? "text-bear" : "text-bull")}>{bps(r.post)}</td>
                <td className="text-right">day {r.com.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table className="w-full text-[12px]">
          <thead className="text-dim text-[11px]">
            <tr><th className="text-left font-normal">player</th><th className="text-left font-normal">forced?</th><th className="text-left font-normal">what they do</th></tr>
          </thead>
          <tbody>
            {G.players.map((p) => (
              <tr key={p.who} className="border-t border-line/40 align-top">
                <td className="pr-2">{p.who}</td>
                <td className="pr-2"><Badge tone={p.forced === "No" ? "dim" : "warn"}>{p.forced}</Badge></td>
                <td className="text-dim">{p.move}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
