"use client";

import { useEffect, useMemo, useState } from "react";
import { useAtlas } from "@/lib/state/store";
import { dateAt, FRACTAL, fromTop, shape, type Match } from "@/lib/fractals/core";
import { KAZ, placeNow, warp } from "@/lib/fractals/kaz";
import { EQUITIES, useFractals } from "@/lib/fractals/store";
import { Badge, Card, cn, fmt } from "../ui";

const pct = (v: number, d = 0) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(d)}%`;
const ym = (d: Date) => d.toISOString().slice(0, 7);

/** Polyline points for y values on a fixed x range. */
function pts(ys: ArrayLike<number>, x0: number, x1: number, y0: number, y1: number, W: number, H: number, xStart = 0, xTotal = ys.length - 1): string {
  const out: string[] = [];
  for (let i = 0; i < ys.length; i++) {
    const x = ((xStart + i - x0) / (x1 - x0)) * W;
    const y = H - ((ys[i] - y0) / (y1 - y0)) * H;
    if (Number.isFinite(y)) out.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  void xTotal;
  return out.join(" ");
}

function ShapeChart({ q, matches, W, horizon, qsd }: { q: Float32Array; matches: Match[]; W: number; horizon: number; qsd: number }) {
  const width = 560, height = 220;
  const k = Math.sqrt(W);
  const qz = Array.from(q, (v) => v * k);
  const lines = matches.map((m) => {
    const sh = Array.from(m.shape, (v) => v * k);
    const cont = Array.from(m.fwd, (v) => sh[W - 1] + v / qsd);
    return { sh, cont, m };
  });
  const all = [...qz, ...lines.flatMap((l) => [...l.sh, ...l.cont])];
  const y0 = Math.min(...all) - 0.2, y1 = Math.max(...all) + 0.2;
  const x1 = W + horizon;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto">
      <line x1={((W - 1) / x1) * width} x2={((W - 1) / x1) * width} y1={0} y2={height} stroke="currentColor" className="text-line" />
      {lines.map((l, i) => (
        <g key={i} className="text-info" opacity={0.45}>
          <polyline fill="none" stroke="currentColor" strokeWidth={1} points={pts(l.sh, 0, x1, y0, y1, width, height)} />
          <polyline fill="none" stroke="currentColor" strokeWidth={1} strokeDasharray="3 3" points={pts(l.cont, 0, x1, y0, y1, width, height, W - 1)} />
        </g>
      ))}
      <polyline fill="none" stroke="currentColor" strokeWidth={2.2} className="text-warn" points={pts(qz, 0, x1, y0, y1, width, height)} />
    </svg>
  );
}

function ForwardChart({ matches, meanPath, horizon }: { matches: Match[]; meanPath: Float64Array; horizon: number }) {
  const width = 420, height = 220;
  const paths = matches.map((m) => Array.from(m.fwd, (v) => Math.exp(v) - 1));
  const all = paths.flat();
  const y0 = Math.min(0, ...all) - 0.02, y1 = Math.max(0, ...all) + 0.02;
  const zero = height - ((0 - y0) / (y1 - y0)) * height;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto">
      <line x1={0} x2={width} y1={zero} y2={zero} stroke="currentColor" className="text-line" />
      {paths.map((p, i) => <polyline key={i} fill="none" stroke="currentColor" strokeWidth={1} className="text-info" opacity={0.4} points={pts(p, 0, horizon, y0, y1, width, height)} />)}
      <polyline fill="none" stroke="currentColor" strokeWidth={2.2} className="text-warn" points={pts(Array.from(meanPath), 0, horizon, y0, y1, width, height)} />
      {[y1, 0, y0].map((v, i) => <text key={i} x={4} y={height - ((v - y0) / (y1 - y0)) * height + (i === 0 ? 10 : i === 2 ? -3 : -3)} className="fill-mute" fontSize={9}>{pct(v)}</text>)}
    </svg>
  );
}

/** BTC's bears lined up from their tops on the same real-time clock. */
function CycleClock({ close, start }: { close: Float64Array; start: string }) {
  const tops = [["2013-11-30", "2013 top"], ["2017-12-17", "2017 top"], ["2021-11-10", "2021 top"], ["2025-10-06", "2025 top"]] as const;
  const t0 = Date.parse(start);
  const series = tops.map(([d, label]) => { const i = Math.round((Date.parse(d) - t0) / 86_400_000); return { label, y: i >= 0 && i < close.length ? fromTop(close, i, 800) : new Float64Array(0) }; }).filter((s) => s.y.length > 10);
  const width = 560, height = 200, y0 = -0.9, y1 = 0.05;
  const colors = ["text-model", "text-bull", "text-info", "text-warn"];
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto">
        {[0, -0.2, -0.4, -0.6, -0.8].map((v) => <g key={v}><line x1={0} x2={width} y1={height - ((v - y0) / (y1 - y0)) * height} y2={height - ((v - y0) / (y1 - y0)) * height} stroke="currentColor" className="text-line" opacity={0.6} /><text x={2} y={height - ((v - y0) / (y1 - y0)) * height - 2} fontSize={9} className="fill-mute">{pct(v)}</text></g>)}
        {series.map((s, i) => <polyline key={s.label} fill="none" stroke="currentColor" strokeWidth={s.label.startsWith("2025") ? 2.2 : 1.1} className={colors[i % colors.length]} points={pts(s.y, 0, 800, y0, y1, width, height)} />)}
      </svg>
      <div className="flex flex-wrap gap-3 text-[10px] text-dim">{series.map((s, i) => <span key={s.label} className={colors[i % colors.length]}>{s.label}: day {s.y.length - 1} {pct(s.y[s.y.length - 1])}, low {pct(Math.min(...Array.from(s.y)))}</span>)}<span>x axis: days since top (0..800)</span></div>
    </div>
  );
}


interface GoldTemplate { start: string; close: number[]; pins: { gold: Record<string, string>; btc2018: Record<string, string> } }
const monthIndex = (start: string, ym: string) => (Number(ym.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(ym.slice(5, 7)) - Number(start.slice(5, 7));

/** Gold 1976-99 (labels 2..13), BTC 2017-18 and the current cycle on the Kazonomics ordinal clock: x is the label, time warped so the pins line up. */
function KazGoldCard({ btc }: { btc: { close: Float64Array; start: string } | undefined }) {
  const [tpl, setTpl] = useState<GoldTemplate | null>(null);
  useEffect(() => { fetch("/data/kaz_gold_template.json").then((r) => r.json()).then(setTpl).catch(() => setTpl(null)); }, []);
  const now = useMemo(() => (btc ? placeNow(btc.close, btc.start) : null), [btc]);
  const width = 560, height = 220, x0 = 2, x1 = 13.2, y0 = -0.1, y1 = 2.0;
  const X = (x: number) => ((x - x0) / (x1 - x0)) * width, Y = (y: number) => height - ((y - y0) / (y1 - y0)) * height;
  const line = (xs: Float64Array, close: ArrayLike<number>, base: number) => { const o: string[] = []; for (let i = 0; i < xs.length; i++) if (!Number.isNaN(xs[i])) o.push(`${X(xs[i]).toFixed(1)},${Y(Math.log(close[i] / base)).toFixed(1)}`); return o.join(" "); };
  const gold = tpl ? { xs: warp(tpl.close.length, Object.entries(tpl.pins.gold).map(([k, v]) => ({ label: +k, i: monthIndex(tpl.start, v) }))), base: tpl.close[monthIndex(tpl.start, tpl.pins.gold["2"])] } : null;
  const day = (d: string) => (btc ? Math.round((Date.parse(d) - Date.parse(btc.start)) / 86_400_000) : -1);
  const b18 = btc && tpl && day(tpl.pins.btc2018["2"]) >= 0 ? { xs: warp(btc.close.length, Object.entries(tpl.pins.btc2018).map(([k, v]) => ({ label: +k, i: day(v) }))), base: btc.close[day(tpl.pins.btc2018["2"])] } : null;
  const cur = btc && now ? { xs: warp(btc.close.length, now.pins.map((p) => ({ label: p.label, i: p.i }))), base: now.pins[0].price } : null;
  const R = KAZ.research;
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto">
        {[0, 0.5, 1, 1.5, 2].map((v) => <g key={v}><line x1={0} x2={width} y1={Y(v)} y2={Y(v)} stroke="currentColor" className="text-line" opacity={0.6} /><text x={2} y={Y(v) - 2} fontSize={9} className="fill-mute">{Math.exp(v).toFixed(1)}x</text></g>)}
        {Array.from({ length: 12 }, (_, k) => k + 2).map((k) => <text key={k} x={X(k)} y={height - 2} fontSize={9} textAnchor="middle" className="fill-mute">{k}</text>)}
        <line x1={X(12)} x2={X(12)} y1={0} y2={height} stroke="currentColor" className="text-warn" strokeDasharray="3 3" opacity={0.6} />
        {gold && tpl && <polyline fill="none" stroke="currentColor" strokeWidth={1.3} className="text-info" points={line(gold.xs, tpl.close, gold.base)} />}
        {b18 && btc && <polyline fill="none" stroke="currentColor" strokeWidth={1.1} className="text-dim" points={line(b18.xs, btc.close, b18.base)} />}
        {cur && btc && <polyline fill="none" stroke="currentColor" strokeWidth={2.4} className="text-model" points={line(cur.xs, btc.close, cur.base)} />}
        {cur && now && now.pins.map((p) => <text key={p.label} x={X(p.label)} y={Y(Math.log(p.price / cur.base)) + (p.label % 2 ? -4 : 11)} fontSize={9} textAnchor="middle" className="fill-model">{p.label}</text>)}
      </svg>
      <div className="flex flex-wrap gap-3 text-[10px] text-dim mt-1">
        <span className="text-info">gold Aug-1976 to Jul-1999, labels 2 to 13</span>
        <span>BTC Sep-2017 to Dec-2018 (the realisation)</span>
        <span className="text-model">BTC Nov-2022 low (2), Oct-2025 top (3), then each 20% pivot</span>
        <span className="text-warn">dashed: the call, 14 Nov 2018</span>
      </div>
      {now && (
        <div className="mt-2 text-[11px] space-y-1">
          <div>
            <span className="text-dim">Today on the template: </span>
            <Badge tone="model">label {now.atLabel}</Badge>
            <span className="text-dim"> {pct(now.fromTop)} from the top after {now.daysFromTop} days; legs since the top {now.legs.slice(1).map((l) => pct(l)).join(", ")}.</span>
          </div>
          {now.templateNext ? (
            <div><span className="text-dim">The template&apos;s next leg, {now.atLabel} to {now.atLabel + 1}: </span><span className={now.templateNext.gold >= 0 ? "text-bull" : "text-bear"}>gold {pct(now.templateNext.gold)}</span><span className="text-dim">, </span><span className={now.templateNext.btc2018 >= 0 ? "text-bull" : "text-bear"}>BTC 2018 {pct(now.templateNext.btc2018)}</span>{now.atLabel < 12 && <span className="text-dim">; after that the template runs {Array.from({ length: 13 - now.atLabel - 1 }, (_, k) => pct(KAZ.legs[now.atLabel + 2 + k][0])).join(", ")} to its final low at 13.</span>}</div>
          ) : <div className="text-dim">Past label 13: the template has no next leg. After its 13 gold did {R.after13.gold} and BTC {R.after13.btc}.</div>}
          <div className="text-dim">Amplitude check: gold&apos;s deepest drawdown from its 1980 top was {pct(R.goldMaxDd)}; the 2018 realisation first reached today&apos;s drawdown on {R.btc2018AtSameDd}. The current bear is already past the template in depth, so the ordinal read (a big bounce, then a lower low later) rests on the order of pivots alone.</div>
        </div>
      )}
    </div>
  );
}

export function FractalsView() {
  const f = useFractals();
  const focus = useAtlas((s) => s.focusCoin);
  useEffect(() => { f.start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (focus && f.series[focus] && focus !== f.coin) f.setCoin(focus); }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps
  const R = FRACTAL.research;
  const R2 = KAZ.research;
  const r = f.result;
  const q = f.series[f.coin];
  const qsd = useMemo(() => {
    if (!q || q.close.length < f.W) return 1;
    const v = Array.from(q.close.slice(-f.W), Math.log); const m = v.reduce((a, b) => a + b, 0) / v.length;
    return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1;
  }, [q, f.W]);
  const qshape = q && q.close.length >= f.W ? shape(q.close, q.close.length - f.W, f.W) : null;
  const price = q ? q.close[q.close.length - 1] : null;
  const names = Object.keys(f.series).filter((n) => !EQUITIES.includes(n)).sort((a, b) => f.coins.indexOf(a) - f.coins.indexOf(b));
  const tone = r ? (r.pctUp >= 0.67 ? "bull" : r.pctUp <= 0.33 ? "bear" : "dim") : "dim";

  return (
    <div className="grid gap-3">
      <Card
        title="Fractals: what a chart analogue says, and how often analogues have been right"
        subtitle={`A fractal is a past stretch of price whose shape the present is said to be repeating. This tab draws them the way a trader does (y rescaled, time stretched 0.5x to 2x) across ${f.coins.length} Hyperliquid perps, long BTC/ETH/LTC/XRP history and gold, the Nasdaq and the S&P, and shows what followed each match. Measured on BTC's whole daily history (${R.date}): a window matched at r ≥ 0.9 continued like its analogue ${Math.round(R.playedOut[90] * 100)}–${Math.round(R.playedOut[365] * 100)}% of the time, the direction after a match was right ${Math.round(R.sameSign[180] * 100)}–${Math.round(R.sameSign[365] * 100)}% of the time, and walking forward with the closest analogues as the forecast, on BTC and nine other coins, hit ${Math.round(R.walkForward.hitLo * 100)}–${Math.round(R.walkForward.hitHi * 100)}% in every configuration but one: the ${R.walkForward.bestW}-day window reached t ${R.walkForward.bestT} against a bar of ${R.walkForward.bar}, and the window lengths either side of it sit at t ${R.walkForward.neighbourT[0]} and ${R.walkForward.neighbourT[1]}, which is the shape of noise, not of an edge. Tighter matches did not play out more often. Read every match below as a story about the past, not a forecast; the dispersion of what followed is the honest number.`}
        right={<span className="text-[11px] text-dim tnum">{f.error ? f.error : f.loaded < f.total || !f.total ? `loading ${f.loaded}/${f.total || "…"} coins` : f.building ? "building library…" : `${f.lib?.length.toLocaleString() ?? 0} past windows`}</span>}
      >
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <select value={f.coin} onChange={(e) => f.setCoin(e.target.value)} className="rounded border border-line bg-bg px-1.5 py-0.5 text-fg">{names.map((n) => <option key={n} value={n}>{n}</option>)}</select>
          <span className="text-mute">window</span>
          {FRACTAL.windows.map((w) => <button key={w} type="button" onClick={() => f.setW(w)} className={cn("rounded border px-1.5 py-0.5", f.W === w ? "border-warn text-warn" : "border-line text-dim hover:text-fg")}>{w}d → +{FRACTAL.horizon[w]}d</button>)}
          <span className="text-mute">library</span>
          {(["crypto", "all"] as const).map((s) => <button key={s} type="button" onClick={() => f.setScope(s)} className={cn("rounded border px-1.5 py-0.5", f.scope === s ? "border-warn text-warn" : "border-line text-dim hover:text-fg")}>{s === "all" ? "crypto + gold + indices" : "crypto only"}</button>)}
          {r && price !== null && <span className="ml-auto flex items-center gap-2"><Badge tone="dim">{f.coin} {fmt.px(price)}</Badge><Badge tone={tone}>{Math.round(r.pctUp * 100)}% of matches up after {r.horizon}d · mean {pct(r.meanFwd)} · median {pct(r.medianFwd)} · ±{(r.stdFwd * 100).toFixed(0)}%</Badge><Badge tone="dim">mean r {r.meanCorr.toFixed(3)}</Badge></span>}
        </div>
        {r && qshape ? (
          <div className="mt-2 grid gap-3 lg:grid-cols-[1.3fr_1fr]">
            <div>
              <div className="mb-1 text-[10px] text-mute">Shape of the last {r.W} days (yellow, z of log price) against the {r.matches.length} closest past windows; dashed is what followed them, drawn at today's scale</div>
              <ShapeChart q={qshape} matches={r.matches} W={r.W} horizon={r.horizon} qsd={qsd} />
            </div>
            <div>
              <div className="mb-1 text-[10px] text-mute">What followed the matches, % from today; yellow is their mean</div>
              <ForwardChart matches={r.matches} meanPath={r.meanPath} horizon={r.horizon} />
            </div>
          </div>
        ) : <div className="mt-2 text-[11px] text-mute">{f.total ? "Loading daily history and building the library; the first scan takes a few seconds." : "Loading…"}</div>}
        {r && (
          <div className="mt-2 max-h-64 overflow-y-auto rounded border border-line">
            <table className="w-full text-[11px] tnum">
              <thead className="sticky top-0 bg-bg text-left text-mute"><tr><th className="px-2 py-1 font-normal">Match</th><th className="px-2 py-1 font-normal">window ends</th><th className="px-2 py-1 text-right font-normal">time</th><th className="px-2 py-1 text-right font-normal">r</th><th className="px-2 py-1 text-right font-normal">then, +{r.horizon}d</th><th className="px-2 py-1 text-right font-normal">low / high on the way</th></tr></thead>
              <tbody>
                {r.matches.map((m, i) => {
                  const s = f.series[m.series]; const fw = Array.from(m.fwd, (v) => Math.exp(v) - 1);
                  return (
                    <tr key={i} className="border-t border-line/60">
                      <td className="px-2 py-0.5 font-medium">{m.series}</td>
                      <td className="px-2 py-0.5">{s ? ym(dateAt(s, m.end)) : "—"}</td>
                      <td className="px-2 py-0.5 text-right text-dim">×{m.stretch}</td>
                      <td className="px-2 py-0.5 text-right">{m.corr.toFixed(3)}</td>
                      <td className={cn("px-2 py-0.5 text-right", fw[fw.length - 1] >= 0 ? "text-bull" : "text-bear")}>{pct(fw[fw.length - 1])}</td>
                      <td className="px-2 py-0.5 text-right text-dim">{pct(Math.min(...fw))} / {pct(Math.max(...fw))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card title="Tightest matches right now" subtitle={`Every loaded coin at the ${f.W}-day window: how close its best analogues are, and what followed them. A coin whose matches agree (far from 50% up, small dispersion) is a fractal "playing out"; the base rate above says how much that has been worth.`}>
          <div className="max-h-96 overflow-y-auto rounded border border-line">
            <table className="w-full text-[11px] tnum">
              <thead className="sticky top-0 bg-bg text-left text-mute"><tr><th className="px-2 py-1 font-normal">Coin</th><th className="px-2 py-1 text-right font-normal">mean r</th><th className="px-2 py-1 font-normal">closest</th><th className="px-2 py-1 text-right font-normal">up</th><th className="px-2 py-1 text-right font-normal">mean</th><th className="px-2 py-1 text-right font-normal">±</th></tr></thead>
              <tbody>
                {f.board.map((b) => (
                  <tr key={b.coin} className={cn("border-t border-line/60 cursor-pointer hover:bg-elev", b.coin === f.coin && "bg-elev")} onClick={() => f.setCoin(b.coin)}>
                    <td className="px-2 py-0.5 font-medium">{b.coin}</td>
                    <td className="px-2 py-0.5 text-right">{b.meanCorr.toFixed(3)}</td>
                    <td className="px-2 py-0.5 text-dim">{b.top}</td>
                    <td className={cn("px-2 py-0.5 text-right", b.pctUp >= 0.67 ? "text-bull" : b.pctUp <= 0.33 ? "text-bear" : "")}>{Math.round(b.pctUp * 100)}%</td>
                    <td className={cn("px-2 py-0.5 text-right", b.meanFwd >= 0 ? "text-bull" : "text-bear")}>{pct(b.meanFwd)}</td>
                    <td className="px-2 py-0.5 text-right text-dim">{(b.stdFwd * 100).toFixed(0)}%</td>
                  </tr>
                ))}
                {!f.board.length && <tr><td className="px-2 py-2 text-mute" colSpan={6}>Scanning…</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title="The Kazonomics gold fractal: the one that played out" subtitle={`Gold's 1976-99 cycle labelled at its turning points, laid over BTC 2017-18 and published on ${R2.call.date} at $${R2.call.price.toLocaleString()} with "13?" as the next label. Leg returns correlate ${R2.legR} across the ten legs known at the call (${R2.sameSign} legs the same sign); the shape ranks ${R2.shapeRank} of ${R2.windows.toLocaleString()} gold and index windows. The implied 13 was $${R2.call.implied.toLocaleString()}; BTC made $${R2.call.low.toLocaleString()} ${R2.call.days} days later. It is an ordinal template (the order and size of turning points; the time ratio per leg varies six-fold), both sets of pins were placed by eye for the known legs, and it is one prediction: ${R2.blindAtCall} over the same horizon, so the edge was in the reading, not in shape matching. Below, the current cycle on the same clock.`}>
          <KazGoldCard btc={f.series.BTC} />
        </Card>
        <Card title="BTC bears from their tops, on the same clock" subtitle="The overlay everyone draws, without stretching time: percent from the cycle top by days since it. The 2022 fractal says opposite things depending on where today is pinned: top-to-bottom it is finished and +43% followed; by best shape fit the current decline covers only the first 200 days of 2022 at half speed, and the template's remaining leg is another −46%.">
          {f.series.BTC ? <CycleClock close={f.series.BTC.close} start={f.series.BTC.start} /> : <div className="text-[11px] text-mute">Loading BTC history…</div>}
        </Card>
      </div>
    </div>
  );
}
