/**
 * Tops & Bottoms scanner: the eight top and eight bottom conditions from the Dec 2026 research
 * scan ("Market tops and bottoms scan"), computed from Hyperliquid daily candles and funding.
 *
 * Each condition is a SETUP (the odds are high, often months early) or a TRIGGER (the "when":
 * capitulation or climax volume, an RSI divergence at the extreme). The research rule: act only
 * when at least two setups are true and at least one trigger has fired.
 */

export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number; n: number }
export type TurnClass = "crypto" | "tradfi";

const DAY = 86_400_000;
const WEEK = 7 * DAY;

/** Hyperliquid candleSnapshot rows → candles, oldest first. */
export function parseCandles(payload: unknown): Candle[] {
  if (!Array.isArray(payload)) return [];
  const out: Candle[] = [];
  for (const r of payload as Record<string, unknown>[]) {
    const x = { t: Number(r?.t), o: Number(r?.o), h: Number(r?.h), l: Number(r?.l), c: Number(r?.c), v: Number(r?.v), n: Number(r?.n ?? 0) };
    if ([x.t, x.o, x.h, x.l, x.c].every(Number.isFinite) && x.c > 0) out.push(x);
  }
  return out.sort((a, b) => a.t - b.t);
}

export interface SplitFix { date: string; ratio: number }

/**
 * Hyperliquid perp candles are not split-adjusted. On non-crypto markets, a close-to-open drop
 * whose ratio is within 3% of 2, 3, 4, 5, 8, 10 or 20 is treated as a split and earlier candles
 * are divided by it (volume multiplied). A split inside one candle (opened pre-split, closed post-split)
 * is matched on that candle's open/close with 6% tolerance, since the day's own move is mixed in. Returns adjusted candles and what was changed.
 */
export function adjustSplits(cs: Candle[]): { candles: Candle[]; splits: SplitFix[] } {
  let out = cs.map((x) => ({ ...x }));
  const splits: SplitFix[] = [];
  const ratioOf = (r: number, tol = 0.03) => [2, 3, 4, 5, 8, 10, 20].find((k) => Math.abs(r / k - 1) <= tol);
  for (let i = out.length - 1; i > 0; i--) {
    const prev = out[i - 1].c, { o, c } = out[i];
    if (!(prev > 0 && o > 0 && c > 0)) continue;
    // Gap between candles: everything before day i is in pre-split units.
    let k = ratioOf(prev / o), mixed = false;
    // Split inside one candle (it opened pre-split and closed post-split): day i's open and high are pre-split too.
    // Needs a ratio of 3+: a −50% day can be a real crash, a −67% day on a stock perp is not realistic.
    if (!k && Math.abs(prev / o - 1) < 0.1) { const r = ratioOf(o / c, 0.06); if (r && r >= 3) { k = r; mixed = true; } }
    if (!k) continue;
    splits.push({ date: new Date(out[i].t).toISOString().slice(0, 10), ratio: k });
    out = out.map((x, j) => {
      if (j < i) return { ...x, o: x.o / k, h: x.h / k, l: x.l / k, c: x.c / k, v: x.v * k };
      if (j === i && mixed) return { ...x, o: x.o / k, h: Math.max(x.h / k, x.c, x.o / k) };
      return x;
    });
  }
  return { candles: out, splits };
}

/** Daily → weekly candles on Hyperliquid's week boundary (Thursday 00:00 UTC, i.e. epoch weeks). */
export function toWeekly(daily: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const d of daily) {
    const wk = Math.floor(d.t / WEEK) * WEEK;
    const last = out.at(-1);
    if (last && last.t === wk) {
      last.h = Math.max(last.h, d.h); last.l = Math.min(last.l, d.l); last.c = d.c; last.v += d.v; last.n += d.n;
    } else out.push({ ...d, t: wk });
  }
  return out;
}

/** Wilder RSI; NaN until enough data. */
export function rsi(x: number[], n = 14): number[] {
  const out = new Array<number>(x.length).fill(NaN);
  if (x.length < n + 1) return out;
  let ag = 0, al = 0;
  for (let i = 1; i <= n; i++) { const d = x[i] - x[i - 1]; ag += Math.max(d, 0); al += Math.max(-d, 0); }
  ag /= n; al /= n;
  out[n] = al > 0 ? 100 - 100 / (1 + ag / al) : 100;
  for (let i = n + 1; i < x.length; i++) {
    const d = x[i] - x[i - 1];
    ag = (ag * (n - 1) + Math.max(d, 0)) / n; al = (al * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = al > 0 ? 100 - 100 / (1 + ag / al) : 100;
  }
  return out;
}

/** Consecutive higher (positive) or lower (negative) closes, counting back from the last value. */
export function streak(c: number[]): number {
  let s = 0;
  for (let i = c.length - 1; i > 0; i--) {
    const up = c[i] > c[i - 1];
    if (s === 0) s = up ? 1 : -1;
    else if ((s > 0) === up) s += up ? 1 : -1;
    else break;
  }
  return s;
}

/**
 * RSI divergence: bearish when the highest close of the last `recent` bars beats the highest of the
 * bars before it (within `lookback`) while RSI at that point is more than 2 lower; bullish mirrored.
 */
export function divergence(c: number[], r: number[], recent: number, lookback: number, kind: "bear" | "bull"): boolean | null {
  const n = c.length;
  if (n < lookback + 1) return null;
  const pick = (from: number, to: number) => {
    let best = from;
    for (let i = from; i < to; i++) if (kind === "bear" ? c[i] > c[best] : c[i] < c[best]) best = i;
    return best;
  };
  const i = pick(n - recent, n), j = pick(n - lookback, n - recent);
  if (!Number.isFinite(r[i]) || !Number.isFinite(r[j])) return null;
  return kind === "bear" ? c[i] > c[j] && r[i] < r[j] - 2 : c[i] < c[j] && r[i] > r[j] + 2;
}

/** Least-squares polynomial fit (degree 1 or 2) of y on x = 0..n-1: coefficients highest first and R². */
export function polyfit(y: number[], deg: 1 | 2): { coef: number[]; r2: number } {
  const n = y.length, m = deg + 1;
  const A: number[][] = Array.from({ length: m }, () => new Array(m + 1).fill(0));
  for (let i = 0; i < n; i++) {
    const p = Array.from({ length: m }, (_, k) => i ** k);
    for (let a = 0; a < m; a++) { for (let b = 0; b < m; b++) A[a][b] += p[a] * p[b]; A[a][m] += p[a] * y[i]; }
  }
  for (let col = 0; col < m; col++) {
    let piv = col;
    for (let r = col + 1; r < m; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    for (let r = 0; r < m; r++) {
      if (r === col) continue;
      const f = A[r][col] / A[col][col];
      for (let k = col; k <= m; k++) A[r][k] -= f * A[col][k];
    }
  }
  const low = A.map((row, k) => row[m] / row[k]); // ascending powers
  const fit = (i: number) => low.reduce((s, b, k) => s + b * i ** k, 0);
  const mean = y.reduce((s, v) => s + v, 0) / n;
  let sse = 0, sst = 0;
  for (let i = 0; i < n; i++) { sse += (y[i] - fit(i)) ** 2; sst += (y[i] - mean) ** 2; }
  return { coef: [...low].reverse(), r2: sst > 0 ? 1 - sse / sst : 0 };
}

const mean = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;
const std = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map((v) => (v - m) ** 2))); };

export interface FundingRow { time: number; rate: number }

export interface Signals {
  price: number;
  days: number;
  tradedDays: number;
  ath: number; athDate: string; ddAth: number;
  dMa50: number | null; dMa200: number | null; dMa200w: number | null;
  rsiD: number | null; rsiW: number | null;
  z1y: number | null;
  pctB: number | null;
  wkStreak: number | null;
  volClimax: number | null;
  chg5d: number | null; chg30d: number | null;
  slope60: number | null; parabolic: boolean | null;
  from52wH: number | null; from52wL: number | null;
  divBearD: boolean | null; divBullD: boolean | null; divBearW: boolean | null; divBullW: boolean | null;
  f7: number | null; f30: number | null;
  splits: SplitFix[];
}

/** Every signal for one market. `price` overrides the last close (live mark). */
export function computeSignals(rawDaily: Candle[], funding: FundingRow[], tradfi: boolean, price?: number): Signals | null {
  if (rawDaily.length < 20) return null;
  const { candles: d, splits } = tradfi ? adjustSplits(rawDaily) : { candles: rawDaily, splits: [] };
  const w = toWeekly(d);
  const c = d.map((x) => x.c), h = d.map((x) => x.h), lo = d.map((x) => x.l);
  if (price && price > 0) c[c.length - 1] = price;
  const wc = w.map((x) => x.c);
  wc[wc.length - 1] = c[c.length - 1];
  const N = c.length, px = c[N - 1];
  const first = Math.max(0, d.findIndex((x) => x.n > 0));
  let iath = 0;
  for (let i = 0; i < N; i++) if (h[i] > h[iath]) iath = i;
  const ath = Math.max(h[iath], px);
  const ma = (k: number) => (N >= k ? 100 * (px / mean(c.slice(-k)) - 1) : null);
  const rd = rsi(c), rw = rsi(wc);
  const L = Math.min(N, 365), lc = c.slice(-L).map(Math.log);
  const sdl = std(lc);
  const notional = d.map((x, i) => x.v * c[i]).slice(first);
  let volClimax: number | null = null;
  if (notional.length >= 60) {
    const base = mean(notional.slice(-95, -5));
    volClimax = base > 0 ? Math.max(...notional.slice(-5)) / base : null;
  }
  let slope60: number | null = null, parabolic: boolean | null = null;
  if (N >= 120) {
    const s1 = polyfit(c.slice(-60).map(Math.log), 1).coef[0], s0 = polyfit(c.slice(-120, -60).map(Math.log), 1).coef[0];
    const y = c.slice(-120).map(Math.log);
    const lin = polyfit(y, 1), quad = polyfit(y, 2);
    slope60 = s1 * 365 * 100;
    parabolic = slope60 >= (tradfi ? 50 : 100) && s1 > s0 && quad.coef[0] > 0 && quad.r2 - lin.r2 >= 0.05;
  }
  const last20 = c.slice(-20), m20 = mean(last20), sd20 = std(last20);
  const tEnd = funding.length ? Math.max(...funding.map((f) => f.time)) : 0;
  const favg = (ms: number) => {
    const xs = funding.filter((f) => f.time > tEnd - ms).map((f) => f.rate);
    return xs.length ? mean(xs) * 8760 * 100 : null;
  };
  return {
    price: px, days: N, tradedDays: N - first,
    ath, athDate: new Date(d[iath].t).toISOString().slice(0, 10), ddAth: 100 * (px / ath - 1),
    dMa50: ma(50), dMa200: ma(200), dMa200w: wc.length >= 200 ? 100 * (px / mean(wc.slice(-200)) - 1) : null,
    rsiD: N > 15 ? rd[N - 1] : null, rsiW: wc.length > 15 ? rw[wc.length - 1] : null,
    z1y: L >= 60 && sdl > 0 ? (lc[lc.length - 1] - mean(lc)) / sdl : null,
    pctB: sd20 > 0 ? (px - (m20 - 2 * sd20)) / (4 * sd20) : null,
    wkStreak: wc.length > 3 ? streak(wc.slice(0, -1)) : null,
    volClimax,
    chg5d: N >= 6 ? 100 * (px / c[N - 6] - 1) : null,
    chg30d: N >= 31 ? 100 * (px / c[N - 31] - 1) : null,
    slope60, parabolic,
    from52wH: N >= 60 ? 100 * (px / Math.max(...h.slice(-365), px) - 1) : null,
    from52wL: N >= 60 ? 100 * (px / Math.min(...lo.slice(-365), px) - 1) : null,
    divBearD: divergence(c, rd, 20, 120, "bear"), divBullD: divergence(c, rd, 20, 120, "bull"),
    divBearW: wc.length >= 30 ? divergence(wc, rw, 6, 52, "bear") : null,
    divBullW: wc.length >= 30 ? divergence(wc, rw, 6, 52, "bull") : null,
    f7: favg(7 * DAY), f30: favg(30 * DAY),
    splits,
  };
}

export type Kind = "setup" | "trigger";
export interface Condition { id: string; label: string; kind: Kind; hit: boolean | null }

/** The eight top and eight bottom conditions. `baseline` is the dex's resting funding (%/yr). */
export function score(s: Signals, cls: TurnClass, baseline: number): { top: Condition[]; bottom: Condition[] } {
  const cr = cls === "crypto";
  const ge = (v: number | null, t: number) => (v === null ? null : v >= t);
  const le = (v: number | null, t: number) => (v === null ? null : v <= t);
  const anyDiv = (a: boolean | null, b: boolean | null) => { const xs = [a, b].filter((x) => x !== null); return xs.length ? xs.some(Boolean) : null; };
  const bearDiv = anyDiv(s.divBearD, s.divBearW), bullDiv = anyDiv(s.divBullD, s.divBullW);
  const top: Condition[] = [
    { id: "ma200", label: `${cr ? 40 : 20}%+ above 200d avg`, kind: "setup", hit: ge(s.dMa200, cr ? 40 : 20) },
    { id: "rsiw", label: `weekly RSI ≥ ${cr ? 75 : 70}`, kind: "setup", hit: ge(s.rsiW, cr ? 75 : 70) },
    { id: "parabolic", label: "parabolic acceleration", kind: "setup", hit: s.parabolic },
    { id: "climax", label: "volume climax on up move", kind: "trigger", hit: s.volClimax === null || s.chg5d === null ? null : s.volClimax >= 3 && s.chg5d > 0 },
    { id: "funding", label: "funding 30d hot", kind: "setup", hit: ge(s.f30, baseline + 10) },
    { id: "div", label: "near high + bearish divergence", kind: "trigger", hit: bearDiv === null ? null : s.ddAth >= -5 && bearDiv },
    { id: "z", label: "1y z-score ≥ +2", kind: "setup", hit: ge(s.z1y, 2) },
    { id: "streak", label: "6+ up weeks", kind: "setup", hit: ge(s.wkStreak, 6) },
  ];
  const bottom: Condition[] = [
    { id: "dd", label: `drawdown ≥ ${cr ? 50 : 25}%`, kind: "setup", hit: le(s.ddAth, cr ? -50 : -25) },
    { id: "ma200", label: `${cr ? 30 : 15}%+ below 200d avg`, kind: "setup", hit: le(s.dMa200, cr ? -30 : -15) },
    { id: "rsiw", label: `weekly RSI ≤ ${cr ? 30 : 35}`, kind: "setup", hit: le(s.rsiW, cr ? 30 : 35) },
    { id: "capitulation", label: "capitulation volume", kind: "trigger", hit: s.volClimax === null || s.chg5d === null ? null : s.volClimax >= 3 && s.chg5d < 0 },
    { id: "funding", label: "shorts paying (30d)", kind: "setup", hit: s.f30 === null ? null : s.f30 < 0 },
    { id: "div", label: "bullish divergence near low", kind: "trigger", hit: bullDiv === null ? null : (s.from52wL ?? Infinity) <= 15 && bullDiv },
    { id: "z", label: "1y z-score ≤ −2", kind: "setup", hit: le(s.z1y, -2) },
    { id: "streak", label: "5+ down weeks", kind: "setup", hit: le(s.wkStreak, -5) },
  ];
  return { top, bottom };
}

export type Verdict = "armed" | "setup only" | "trigger only" | "none";
/** The research rule: ≥2 setups and ≥1 trigger = armed. */
export function verdict(conds: Condition[]): Verdict {
  const setups = conds.filter((c) => c.kind === "setup" && c.hit).length;
  const triggers = conds.filter((c) => c.kind === "trigger" && c.hit).length;
  if (setups >= 2 && triggers >= 1) return "armed";
  if (setups >= 2) return "setup only";
  if (triggers >= 1) return "trigger only";
  return "none";
}

/** Resting funding by dex: main +10.95%/yr, xyz +5.5%/yr, others the median of their markets' 30d averages. */
export function baselines(rows: { dex: string; f30: number | null }[]): Record<string, number> {
  const out: Record<string, number> = { "": 10.95, xyz: 5.5 };
  const by = new Map<string, number[]>();
  for (const r of rows) if (!(r.dex in out) && r.f30 !== null) by.set(r.dex, [...(by.get(r.dex) ?? []), r.f30]);
  for (const [dex, xs] of by) { const s = [...xs].sort((a, b) => a - b); out[dex] = s[Math.floor(s.length / 2)]; }
  return out;
}
