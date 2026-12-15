/**
 * Fractals (chart analogues): a past stretch of price whose shape the present is said to be repeating. The
 * overlay a trader draws rescales the y axis freely and usually stretches time, so the shape is the z-score of
 * log price over the window and the similarity is Pearson correlation; time stretch is handled by resampling
 * a past window of W*s days onto W points. What the analogue "forecasts" is what followed it.
 *
 * What the research found (reports/Fractals.md, 2026-12-15): on BTC's full daily history a window matched at
 * r >= 0.9 continued like its analogue (forward-path correlation >= 0.6, same sign) 13-19% of the time, and the
 * direction after a match was right 46-56% of the time; walking forward with the K closest analogues as the
 * forecast, hit rates were 35-55% with t-stats under 2 for every configuration but one (the 60-day window at t 2.9,
 * whose neighbours at 45 and 75 days sit at t 0.6 and -0.2), and tighter matches did not play out more often. Fractals are a story about the past, not a forecast. The scanner shows them with that
 * label.
 */

export const FRACTAL = {
  windows: [60, 120, 250] as const,
  /** Forward horizon per window, days. */
  horizon: { 60: 20, 120: 40, 250: 90 } as Record<number, number>,
  stretches: [0.5, 0.75, 1, 1.5, 2] as const,
  topK: 12,
  research: {
    date: "2026-12-15",
    /** BTC daily, pairs of non-overlapping windows with shape r >= 0.9: share whose forward paths correlated >= 0.6 with the same sign. */
    playedOut: { 90: 0.158, 180: 0.134, 365: 0.194 } as Record<number, number>,
    /** Same pairs: share whose forward moves had the same sign. */
    sameSign: { 90: 0.554, 180: 0.456, 365: 0.559 } as Record<number, number>,
    /**
     * Walk-forward, K closest analogues as the forecast, BTC 2014..2026 and nine other coins 2019..2026, 43
     * configurations: the hit-rate range of all but one, and the one that crossed the bar (60-day window, every market, time-stretched: hit
     * 0.57, t 2.9 with 10 analogues), whose neighbouring window lengths of 45 and 75 days sit at t 0.6 and -0.2.
     */
    walkForward: { hitLo: 0.35, hitHi: 0.55, bestT: 2.9, bestW: 60, neighbourT: [0.6, -0.2] as [number, number], bar: 2.24 },
  },
};

export interface Series {
  /** Label such as "BTC" or "NASDAQ". */
  name: string;
  /** Daily closes, oldest first. */
  close: Float64Array;
  /** Day offset of each close from `start` (calendar days; equities skip weekends). */
  days: Int32Array;
  /** ISO date of day 0. */
  start: string;
}

/** z-scored log price of the last W points, scaled so the dot product of two shapes is their correlation. */
export function shape(close: ArrayLike<number>, from: number, W: number, out?: Float32Array): Float32Array | null {
  if (from < 0 || from + W > close.length || W < 2) return null;
  const v = out ?? new Float32Array(W);
  let mean = 0;
  for (let i = 0; i < W; i++) { v[i] = Math.log(close[from + i]); mean += v[i]; }
  mean /= W;
  let ss = 0;
  for (let i = 0; i < W; i++) { v[i] -= mean; ss += v[i] * v[i]; }
  if (ss === 0) return null;
  const k = 1 / Math.sqrt(ss);
  for (let i = 0; i < W; i++) v[i] *= k;
  return v;
}

/** Resample `n` points of a series onto `W` points by linear interpolation of the index. */
export function resample(src: ArrayLike<number>, from: number, n: number, W: number): Float64Array {
  const out = new Float64Array(W);
  for (let i = 0; i < W; i++) {
    const x = (i * (n - 1)) / (W - 1);
    const j = Math.floor(x);
    const f = x - j;
    out[i] = j + 1 < n ? src[from + j] * (1 - f) + src[from + j + 1] * f : src[from + j];
  }
  return out;
}

export interface LibEntry {
  series: string;
  /** Index into the series of the window's last close. */
  end: number;
  stretch: number;
  shape: Float32Array;
  /** Log return path after the window, resampled to horizon+1 points (index 0 = 0). */
  fwd: Float32Array;
}

/**
 * Every window of W*s days (s in stretches) in each series whose forward path of horizon*s days is known.
 * Step > 1 thins the library (a match found at step 3 is within a day or two of the best one).
 */
export function buildLibrary(series: Series[], W: number, horizon: number, stretches: readonly number[] = FRACTAL.stretches, step = 1): LibEntry[] {
  const lib: LibEntry[] = [];
  for (const s of series) {
    for (const st of stretches) {
      const Ws = Math.round(W * st);
      const Fs = Math.round(horizon * st);
      for (let end = Ws - 1; end + Fs < s.close.length; end += step) {
        const from = end - Ws + 1;
        let sh: Float32Array | null;
        if (st === 1) sh = shape(s.close, from, W);
        else sh = shape(resample(s.close, from, Ws, W), 0, W);
        if (!sh) continue;
        const fwd = new Float32Array(horizon + 1);
        const base = Math.log(s.close[end]);
        for (let i = 0; i <= horizon; i++) {
          const x = (i * Fs) / horizon;
          const j = Math.floor(x);
          const f = x - j;
          const a = Math.log(s.close[end + j]);
          const b = end + j + 1 < s.close.length ? Math.log(s.close[end + j + 1]) : a;
          fwd[i] = a * (1 - f) + b * f - base;
        }
        lib.push({ series: s.name, end, stretch: st, shape: sh, fwd });
      }
    }
  }
  return lib;
}

export interface Match extends LibEntry { corr: number }

export interface ScanResult {
  W: number;
  horizon: number;
  matches: Match[];
  /** Mean of the matches' forward paths, as a fraction of today's price (0 = unchanged). */
  meanPath: Float64Array;
  /** Forward change at the horizon of each match, as a fraction. */
  fwd: number[];
  meanFwd: number;
  medianFwd: number;
  pctUp: number;
  stdFwd: number;
  meanCorr: number;
}

/**
 * The K closest library windows to the last W closes of `query`, one per (series, month) so a single episode
 * is not listed five times at five stretches, excluding the query series' own recent windows that overlap it.
 */
export function scan(query: Series, lib: LibEntry[], W: number, horizon: number, K = FRACTAL.topK): ScanResult | null {
  const q = shape(query.close, query.close.length - W, W);
  if (!q) return null;
  const scored: { i: number; c: number }[] = [];
  const guard = Math.ceil(W * 2.2 + horizon * 2.2);
  for (let i = 0; i < lib.length; i++) {
    const e = lib[i];
    if (e.series === query.name && e.end > query.close.length - 1 - guard) continue;
    let c = 0;
    const s = e.shape;
    for (let k = 0; k < W; k++) c += s[k] * q[k];
    scored.push({ i, c });
  }
  scored.sort((a, b) => b.c - a.c);
  const matches: Match[] = [];
  const seen: { series: string; end: number; stretch: number }[] = [];
  for (const { i, c } of scored) {
    const e = lib[i];
    // same episode = same series and window ends within ~60 days of each other (at any stretch)
    if (seen.some((x) => x.series === e.series && Math.abs(x.end - e.end) < 60)) continue;
    seen.push({ series: e.series, end: e.end, stretch: e.stretch });
    matches.push({ ...e, corr: c });
    if (matches.length >= K) break;
  }
  if (!matches.length) return null;
  const meanPath = new Float64Array(horizon + 1);
  for (const m of matches) for (let i = 0; i <= horizon; i++) meanPath[i] += Math.exp(m.fwd[i]) - 1;
  for (let i = 0; i <= horizon; i++) meanPath[i] /= matches.length;
  const fwd = matches.map((m) => Math.exp(m.fwd[horizon]) - 1);
  const sorted = [...fwd].sort((a, b) => a - b);
  const meanFwd = fwd.reduce((a, b) => a + b, 0) / fwd.length;
  const stdFwd = Math.sqrt(fwd.reduce((a, b) => a + (b - meanFwd) ** 2, 0) / fwd.length);
  return {
    W, horizon, matches, meanPath, fwd, meanFwd,
    medianFwd: sorted[Math.floor(sorted.length / 2)],
    pctUp: fwd.filter((x) => x > 0).length / fwd.length,
    stdFwd,
    meanCorr: matches.reduce((a, m) => a + m.corr, 0) / matches.length,
  };
}

/** Calendar date of a series index. */
export function dateAt(s: Series, i: number): Date {
  return new Date(Date.parse(s.start) + s.days[i] * 86_400_000);
}

/** A series with one close per calendar day: equities are forward-filled so a 60-day window is 60 days everywhere. */
export function daily(name: string, start: string, days: ArrayLike<number>, close: ArrayLike<number>): Series {
  const n = days[days.length - 1] + 1;
  const c = new Float64Array(n);
  const d = new Int32Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    while (j + 1 < days.length && days[j + 1] <= i) j++;
    c[i] = close[j];
    d[i] = i;
  }
  return { name, start, close: c, days: d };
}

/**
 * Drawdown clock: percent from a top by days since it, for lining up bears on the same real-time axis.
 */
export function fromTop(close: ArrayLike<number>, topIdx: number, maxDays: number): Float64Array {
  const n = Math.min(maxDays, close.length - topIdx);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = close[topIdx + i] / close[topIdx] - 1;
  return out;
}
