"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { contributions, FEATURES, HORIZONS, liveFeatures, predict, type HorizonId } from "@/lib/scalp/model";
import { liquidationPrice, marginAvailable, marginUsed, unrealized } from "@/lib/scalp/paper";
import { key, TOP_N, useScalp, type Trained } from "@/lib/scalp/store";
import { useAtlas } from "@/lib/state/store";
import { Badge, Card, cn, fmt } from "../ui";
import { CarryMonitor } from "./scalp/CarryMonitor";
import { FlushMonitor } from "./scalp/FlushMonitor";

interface Reading { p: number; t: Trained; x: number[] }
const HIST = 300;

function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

const tone = (p: number, edge: boolean) =>
  !edge ? "text-mute" : p >= 0.55 ? "text-bull" : p <= 0.45 ? "text-bear" : "text-dim";

function Meter({ p, edge }: { p: number; edge: boolean }) {
  const up = Math.round(p * 100);
  return (
    <div className={cn("w-full", !edge && "opacity-60")}>
      <div className="flex justify-between text-[11px]"><span className="text-bear">down {100 - up}%</span><span className="text-bull">up {up}%</span></div>
      <div className="relative mt-0.5 h-2.5 overflow-hidden rounded bg-bear/30">
        <div className="absolute inset-y-0 left-0 bg-bull/60 transition-all" style={{ width: `${up}%` }} />
        <div className="absolute inset-y-0 left-1/2 w-px bg-fg/50" />
      </div>
    </div>
  );
}

function Spark({ xs }: { xs: number[] }) {
  if (xs.length < 2) return <div className="h-10 text-[10px] text-mute">collecting…</div>;
  const w = 220, h = 40, y = (v: number) => h - v * h;
  const d = xs.map((v, i) => `${i ? "L" : "M"}${(i / (xs.length - 1)) * w},${y(v)}`).join(" ");
  return (
    <svg width={w} height={h} className="overflow-visible">
      <line x1={0} x2={w} y1={y(0.5)} y2={y(0.5)} className="stroke-line" strokeDasharray="2 2" />
      <path d={d} fill="none" className="stroke-info" strokeWidth={1.5} />
    </svg>
  );
}

export function ScalpView() {
  const s = useScalp();
  const atlas = useAtlas();
  const now = useNow(1000);
  const [sel, setSel] = useState<string | null>(null);
  const [hz, setHz] = useState<HorizonId>("5m");
  const hist = useRef<Record<string, number[]>>({});

  useEffect(() => { s.start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const training = s.progress.done < s.progress.total;
  const readings = useMemo(() => {
    const out: Record<string, Reading> = {};
    for (const m of s.markets) for (const h of HORIZONS) {
      const k = key(m.coin, h.id), t = s.models[k], cs = s.candles[k];
      const price = s.quotes[m.coin]?.mid ?? s.candles[key(m.coin, "1m")]?.at(-1)?.c ?? cs?.at(-1)?.c;
      if (!t || !cs?.length || !price) continue;
      const x = liveFeatures(cs, price, now, h.ms);
      if (x) out[k] = { p: predict(t.model, x), t, x };
    }
    return out;
  }, [s.markets, s.models, s.candles, now]);

  useEffect(() => { // keep a short probability history per reading, one point a second
    for (const [k, r] of Object.entries(readings)) { const a = (hist.current[k] ??= []); a.push(r.p); if (a.length > HIST) a.shift(); }
  }, [now]); // eslint-disable-line react-hooks/exhaustive-deps

  const coin = sel ?? s.markets[0]?.coin ?? null;
  const market = s.markets.find((m) => m.coin === coin);
  const quote = coin ? s.quotes[coin] : undefined;
  const price = coin ? quote?.mid ?? s.candles[key(coin, "1m")]?.at(-1)?.c ?? market?.mark ?? 0 : 0;
  const feedAge = quote ? Math.max(0, now - quote.recv) : null;
  const pos = coin ? s.book.positions[coin] : undefined;
  const cur = coin ? readings[key(coin, hz)] : undefined;
  const stepUsd = (s.book.equity * s.stepPct) / 100;
  const lev = Math.min(s.leverage, market?.maxLeverage ?? 1);
  const px = s.prices();
  const liq = coin ? liquidationPrice(s.book, coin, px) : null;
  const mUsed = marginUsed(s.book), mAvail = marginAvailable(s.book, px);
  const uTotal = Object.values(s.book.positions).reduce((sum, p) => sum + unrealized(p, s.quotes[p.coin]?.mid ?? s.candles[key(p.coin, "1m")]?.at(-1)?.c ?? 0), 0);
  const edges = Object.values(readings).filter((r) => r.t.ev.verdict === "edge").length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!coin || !price || !e.shiftKey || e.target instanceof HTMLInputElement) return;
      const p = cur?.p ?? null;
      if (e.key === "L") s.order(coin, "long", price, p, hz);
      else if (e.key === "S") s.order(coin, "short", price, p, hz);
      else if (e.key === "R") s.reduce(coin, price, p, hz);
      else if (e.key === "X") s.flatten(coin, price, p, hz);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [coin, price, cur?.p, hz]); // eslint-disable-line react-hooks/exhaustive-deps

  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

  return (
    <div className="flex flex-col gap-3">
      <Card
        title="Scalp: live up/down probability"
        subtitle={`Probability that the next 1m, 5m, 1h and 4h candle closes higher, for the ${TOP_N} highest-volume Hyperliquid markets. Each number comes from a model trained on that market's own candle history and tested on the most recent 30% it never saw. Bright numbers passed that test with a bar raised for testing 160 readings at once (3 standard errors above 50%); grey numbers did not beat a coin flip, so treat them as 50/50. Expect mostly grey: candle patterns alone rarely predict the next candle.`}
        right={<span className="text-[11px] text-dim tnum">{s.ws === "live" ? "● live feed" : s.ws === "polling" ? "polling" : s.ws}</span>}
      >
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-dim">
          <span>{s.progress.done < s.progress.total ? `Training ${s.progress.done}/${s.progress.total} models…` : `${Object.keys(s.models).length} models ready`}</span>
          <Badge tone={edges ? "bull" : "dim"}>{edges} of {Object.keys(readings).length} readings passed the test</Badge>
          {s.error && <span className="text-bear">{s.error}</span>}
        </div>
        {s.progress.done < s.progress.total && <div className="mt-2 h-1 rounded bg-line"><div className="h-1 rounded bg-info" style={{ width: `${(100 * s.progress.done) / Math.max(1, s.progress.total)}%` }} /></div>}
        <div className="mt-2 rounded border border-warn/40 bg-warn/5 px-2 py-1.5 text-[11px] text-dim">
          <span className="font-medium text-warn">Research verdict (2026-12-15):</span> five swarms tested about 8,520 rule variants across order flow, funding, lead-lag, calendar, cross-section, shocks, xyz equities, trend, maker execution, the Kazonomics first-passage framing, carry and basis, listings, the weekly cross-section and the Korean premium; 11 candidates reached an untouched holdout and one passed on paper: the funding carry below, which collects Hyperliquid's funding premium against a spot hedge. Re-costed for a real account (venue listed at entry, survivors removed, real spot prices) it pays about 1–3% a year on the capital it reserves and needs a second exchange: paper only. No directional rule at 1 minute to 4 hours passed (best t 1.19 against a bar of 2.9). Taker costs are 11–19 bps a round trip and maker about 6 (1.5 fee + 1.3 adverse selection a side), while the signals carry 2–10. Treat every reading here as 50/50 unless it is bright, and size the scale-in as if it had no edge. Two guardrails the tests support: cap how many steps you add per day, and add nothing while many alts are flushing at once. Reports in reports/Edge hunt*.md.
        </div>
      </Card>

      <CarryMonitor now={now} />
      <FlushMonitor now={now} />

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_420px]">
        <Card bodyClass="p-0 overflow-x-auto">
          <table className="w-full text-[12px] tnum">
            <thead className="text-left text-[11px] text-mute">
              <tr className="border-b border-line">
                <th className="px-2 py-1 font-normal">Market</th>
                <th className="px-2 py-1 font-normal text-right">Price</th>
                {HORIZONS.map((h) => <th key={h.id} className="px-2 py-1 font-normal text-right">P(up) {h.label}</th>)}
                <th className="px-2 py-1 font-normal text-right">Paper position</th>
              </tr>
            </thead>
            <tbody>
              {s.markets.map((m) => {
                const px = s.quotes[m.coin]?.mid ?? s.candles[key(m.coin, "1m")]?.at(-1)?.c ?? m.mark;
                const p = s.book.positions[m.coin];
                return (
                  <tr key={m.coin} onClick={() => setSel(m.coin)} className={cn("cursor-pointer border-b border-line/50 hover:bg-line/20", coin === m.coin && "bg-line/30")}>
                    <td className="px-2 py-1"><span className="font-medium text-fg">{m.name}</span>{m.dex && <span className="ml-1 text-[10px] text-mute">{m.dex}</span>}</td>
                    <td className="px-2 py-1 text-right">{fmt.px(px)}</td>
                    {HORIZONS.map((h) => {
                      const r = readings[key(m.coin, h.id)];
                      const edge = r?.t.ev.verdict === "edge";
                      return (
                        <td key={h.id} className={cn("px-2 py-1 text-right", r ? tone(r.p, edge) : "text-mute")}
                          title={r ? `test hit rate ${pct(r.t.ev.hitRate)} (95%: ${pct(r.t.ev.hitLo)}–${pct(r.t.ev.hitHi)}) on ${r.t.ev.n} unseen candles` : training ? "training…" : "not enough history to test"}>
                          {r ? `${Math.round(r.p * 100)}%` : training ? "…" : "—"}{edge && <span className="ml-0.5 text-[9px]">●</span>}
                        </td>
                      );
                    })}
                    <td className={cn("px-2 py-1 text-right", p ? (unrealized(p, px) >= 0 ? "text-bull" : "text-bear") : "text-mute")}>
                      {p ? `${p.size > 0 ? "L" : "S"} ${fmt.usd(Math.abs(p.size) * px)} · ${fmt.usd(unrealized(p, px))}` : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!s.markets.length && <div className="p-3 text-[12px] text-dim">Loading the top {TOP_N} markets…</div>}
        </Card>

        {coin && market && (
          <div className="flex flex-col gap-3">
            <Card title={`${market.name}${market.dex ? ` · ${market.dex}` : ""}`} subtitle={`${fmt.px(price)} · ${market.group}`}
              right={quote ? <span className={cn("text-[11px] tnum", feedAge !== null && feedAge > 5000 ? "text-warn" : "text-dim")} title={`bid ${fmt.px(quote.bid)} · ask ${fmt.px(quote.ask)} · exchange time ${new Date(quote.t).toLocaleTimeString()}`}>{quote.bid !== quote.ask ? `${fmt.px(quote.bid)} / ${fmt.px(quote.ask)}` : "mid"} · {feedAge !== null && feedAge < 1000 ? "live" : `${((feedAge ?? 0) / 1000).toFixed(0)}s old`}</span> : <span className="text-[11px] text-mute">waiting for quotes…</span>}>
              <div className="mb-2 flex gap-1">
                {HORIZONS.map((h) => (
                  <button key={h.id} type="button" onClick={() => setHz(h.id)} className={cn("rounded px-2 py-0.5 text-[11px] cursor-pointer", hz === h.id ? "bg-line text-fg" : "text-dim hover:text-fg")}>{h.label}</button>
                ))}
              </div>
              {cur ? (
                <div className="flex flex-col gap-2">
                  <Meter p={cur.p} edge={cur.t.ev.verdict === "edge"} />
                  <Spark xs={hist.current[key(coin, hz)] ?? []} />
                  <div className="text-[11px] text-dim">
                    {cur.t.ev.verdict === "edge"
                      ? <span className="text-bull">Passed the test: </span>
                      : <span className="text-warn">No proven edge, treat as a coin flip: </span>}
                    right {pct(cur.t.ev.hitRate)} of the time on {cur.t.ev.n} unseen {hz} candles (95% range {pct(cur.t.ev.hitLo)}–{pct(cur.t.ev.hitHi)}; {cur.t.ev.z.toFixed(1)} standard errors from 50%, the bar is 3).
                    {cur.t.ev.confidentHit !== null && <> When it was 55%+ sure either way ({pct(cur.t.ev.confidentShare)} of the time): right {pct(cur.t.ev.confidentHit)}.</>}
                    {" "}Brier skill {(cur.t.ev.skill * 100).toFixed(2)}% vs always guessing the base rate. Trained {new Date(cur.t.trainedAt).toLocaleTimeString()}.
                  </div>
                  <div className="text-[11px]">
                    <div className="mb-1 text-mute">What is pushing it now</div>
                    {contributions(cur.t.model, cur.x).map((v, j) => ({ v, j })).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 5).map(({ v, j }) => (
                      <div key={j} className="flex items-center gap-2">
                        <span className="w-44 text-dim">{FEATURES[j].label}</span>
                        <div className="relative h-1.5 flex-1 rounded bg-line">
                          <div className={cn("absolute inset-y-0 rounded", v >= 0 ? "left-1/2 bg-bull/70" : "right-1/2 bg-bear/70")} style={{ width: `${Math.min(50, Math.abs(v) * 100)}%` }} />
                        </div>
                        <span className={cn("w-10 text-right tnum", v >= 0 ? "text-bull" : "text-bear")}>{v >= 0 ? "up" : "down"}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : <div className="text-[12px] text-dim">{s.progress.done < s.progress.total ? "Training this market…" : "Not enough history on this interval to test a model (needs about 300 candles), so no reading is shown."}</div>}
            </Card>

            <Card title="Scale in (paper)" subtitle="Practice account with cross margin: each step commits that share of equity as margin at your leverage (capped at the market maximum), fills at the live price with the 0.045% taker fee, pays hourly funding, and is liquidated when the account falls below maintenance. No real orders are sent. Each fill records the probability at that moment.">
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-dim">
                <label>equity $<input type="number" value={Math.round(s.book.equity)} onChange={(e) => s.setEquity(Number(e.target.value))} className="ml-1 w-24 rounded border border-line bg-bg px-1 py-0.5 text-fg" /></label>
                <label>step<input type="number" step="0.5" value={s.stepPct} onChange={(e) => s.setStep(Number(e.target.value))} className="ml-1 w-14 rounded border border-line bg-bg px-1 py-0.5 text-fg" />% margin</label>
                <label>leverage<input type="number" step="0.5" min={1} max={50} value={s.leverage} onChange={(e) => s.setLeverage(Number(e.target.value))} className="ml-1 w-14 rounded border border-line bg-bg px-1 py-0.5 text-fg" />x</label>
                <span className="tnum">= {fmt.usd(stepUsd)} margin × {lev}x = <span className="text-fg">{fmt.usd(stepUsd * lev)}</span> notional{market && s.leverage > market.maxLeverage ? <span className="text-warn"> (max {market.maxLeverage}x on {market.name})</span> : null}</span>
              </div>
              {s.notice && <div className="mt-1 text-[11px] text-warn">{s.notice}</div>}
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button type="button" onClick={() => s.order(coin, "long", price, cur?.p ?? null, hz)} className="rounded bg-bull/20 py-2 font-medium text-bull hover:bg-bull/30 cursor-pointer">+{s.stepPct}% Long <span className="text-[10px] opacity-70">⇧L</span></button>
                <button type="button" onClick={() => s.order(coin, "short", price, cur?.p ?? null, hz)} className="rounded bg-bear/20 py-2 font-medium text-bear hover:bg-bear/30 cursor-pointer">+{s.stepPct}% Short <span className="text-[10px] opacity-70">⇧S</span></button>
                <button type="button" disabled={!pos} onClick={() => s.reduce(coin, price, cur?.p ?? null, hz)} className="rounded border border-line py-1 text-dim hover:text-fg disabled:opacity-40 cursor-pointer">Reduce {s.stepPct}% <span className="text-[10px] opacity-70">⇧R</span></button>
                <button type="button" disabled={!pos} onClick={() => s.flatten(coin, price, cur?.p ?? null, hz)} className="rounded border border-line py-1 text-dim hover:text-fg disabled:opacity-40 cursor-pointer">Close all <span className="text-[10px] opacity-70">⇧X</span></button>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                <button type="button" onClick={() => { atlas.setFocusCoin(coin); atlas.setTerminalParams({ coin, dir: "LONG", lev, margin: stepUsd }); atlas.setView("terminal"); }} className="rounded border border-bull/40 py-1 text-bull hover:bg-bull/10 cursor-pointer">Real: {s.stepPct}% long in terminal →</button>
                <button type="button" onClick={() => { atlas.setFocusCoin(coin); atlas.setTerminalParams({ coin, dir: "SHORT", lev, margin: stepUsd }); atlas.setView("terminal"); }} className="rounded border border-bear/40 py-1 text-bear hover:bg-bear/10 cursor-pointer">Real: {s.stepPct}% short in terminal →</button>
              </div>
              <div className="mt-2 text-[12px] tnum">
                {pos ? (
                  <div className="flex flex-wrap gap-x-3">
                    <span className={pos.size > 0 ? "text-bull" : "text-bear"}>{pos.size > 0 ? "LONG" : "SHORT"} {fmt.usd(Math.abs(pos.size) * price)}</span>
                    <span className="text-dim">avg entry {fmt.px(pos.entry)}</span>
                    <span className={unrealized(pos, price) >= 0 ? "text-bull" : "text-bear"}>{fmt.usd(unrealized(pos, price))} ({((100 * unrealized(pos, price)) / s.book.equity).toFixed(2)}% of equity)</span>
                    <span className="text-dim">{pos.lev}x · margin {fmt.usd((Math.abs(pos.size) * pos.entry) / pos.lev)}</span>
                    <span className={liq && Math.abs(liq / price - 1) < 0.05 ? "text-warn" : "text-dim"}>liq {liq ? `${fmt.px(liq)} (${(100 * Math.abs(liq / price - 1)).toFixed(1)}% away)` : "none"}</span>
                  </div>
                ) : <span className="text-dim">Flat in {market.name}.</span>}
                <div className="mt-1 text-[11px] text-mute">Account: equity {fmt.usd(s.book.equity)} · open PnL {fmt.usd(uTotal)} · margin used {fmt.usd(mUsed)} · available {fmt.usd(mAvail)} · realised {fmt.usd(s.book.realized)} · fees {fmt.usd(s.book.fees)} · funding {fmt.usd(s.book.funding)}{s.book.liquidations ? <span className="text-bear"> · liquidated {s.book.liquidations}×</span> : null} <button type="button" onClick={s.resetBook} className="ml-1 underline cursor-pointer">reset</button></div>
              </div>
              {s.book.fills.length > 0 && (
                <table className="mt-2 w-full text-[11px] tnum">
                  <thead className="text-mute"><tr><th className="text-left font-normal">Time</th><th className="text-left font-normal">Fill</th><th className="text-right font-normal">Price</th><th className="text-right font-normal">P(up)</th><th className="text-right font-normal">Realised</th></tr></thead>
                  <tbody>
                    {s.book.fills.slice(0, 8).map((f, i) => (
                      <tr key={i}>
                        <td className="text-dim">{new Date(f.ts).toLocaleTimeString()}</td>
                        <td className={f.side === "long" ? "text-bull" : "text-bear"}>{f.kind === "liquidation" ? "LIQ " : ""}{f.side === "long" ? "buy" : "sell"} {f.coin.split(":").at(-1)} {fmt.usd(f.notional)}</td>
                        <td className="text-right">{fmt.px(f.price)}</td>
                        <td className="text-right text-dim">{f.pUp === null ? "—" : `${Math.round(f.pUp * 100)}% ${f.horizon}`}</td>
                        <td className={cn("text-right", f.realized > 0 ? "text-bull" : f.realized < 0 ? "text-bear" : "text-mute")}>{f.realized ? fmt.usd(f.realized) : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
