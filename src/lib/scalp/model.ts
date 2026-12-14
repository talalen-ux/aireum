/**
 * Live up/down probability for one horizon (1m, 5m, 1h, 4h): a logistic regression on candle
 * features, trained on Hyperliquid's own candle history for that interval and tested
 * walk-forward on the most recent 30% it never saw. The live reading re-scores the forming
 * candle with the current price every few seconds.
 *
 * Honesty rules: the out-of-sample hit rate and Brier skill are shown next to the number, and a
 * horizon whose test results can't be told apart from a coin flip is labelled that way.
 */
import type { Candle } from "../turns/core";

export const HORIZONS = [
  { id: "1m", label: "1 min", ms: 60_000 },
  { id: "5m", label: "5 min", ms: 300_000 },
  { id: "1h", label: "1 hour", ms: 3_600_000 },
  { id: "4h", label: "4 hours", ms: 14_400_000 },
] as const;
export type HorizonId = (typeof HORIZONS)[number]["id"];

export const FEATURES = [
  { id: "r1", label: "last candle move" },
  { id: "r3", label: "3-candle momentum" },
  { id: "r12", label: "12-candle momentum" },
  { id: "r48", label: "48-candle trend" },
  { id: "z20", label: "stretch from 20-candle mean" },
  { id: "rsi", label: "RSI(14)" },
  { id: "vol", label: "volume vs 20-candle average" },
  { id: "pos", label: "close position in candle range" },
  { id: "rng", label: "candle range vs average" },
] as const;
export const WARMUP = 48;

const mean = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;
const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map((v) => (v - m) ** 2))); };
const ln = Math.log;

function rsiAt(c: number[], i: number, n = 14): number {
  // Wilder RSI over the 4n closes ending at i (enough for the smoothing to settle)
  const start = Math.max(1, i - 4 * n);
  let ag = 0, al = 0, k = 0;
  for (let j = start; j <= i; j++) {
    const d = c[j] - c[j - 1];
    if (k < n) { ag += Math.max(d, 0) / n; al += Math.max(-d, 0) / n; }
    else { ag = (ag * (n - 1) + Math.max(d, 0)) / n; al = (al * (n - 1) + Math.max(-d, 0)) / n; }
    k++;
  }
  return al > 0 ? 100 - 100 / (1 + ag / al) : 100;
}

/** Features of candle i, using only candles 0..i. null before the warm-up. */
export function features(cs: Candle[], i: number): number[] | null {
  if (i < WARMUP || i >= cs.length) return null;
  const c = cs.map((x) => x.c);
  const w = cs.slice(i - 19, i + 1);
  const closes = w.map((x) => x.c), m20 = mean(closes), s20 = sd(closes);
  const vols = w.map((x) => x.v), mv = mean(vols);
  const ranges = w.map((x) => x.h - x.l), mr = mean(ranges);
  const { h, l, v } = cs[i];
  return [
    ln(c[i] / c[i - 1]),
    ln(c[i] / c[i - 3]),
    ln(c[i] / c[i - 12]),
    ln(c[i] / c[i - 48]),
    s20 > 0 ? (c[i] - m20) / s20 : 0,
    (rsiAt(c, i) - 50) / 50,
    mv > 0 && v > 0 ? ln(v / mv) : 0,
    h > l ? (c[i] - l) / (h - l) - 0.5 : 0,
    mr > 0 && h > l ? ln((h - l) / mr) : 0,
  ];
}

/** Rows (features of candle i) and labels (did candle i+1 close above candle i?). Flat next candles are skipped. */
export function dataset(cs: Candle[]): { X: number[][]; y: number[] } {
  const X: number[][] = [], y: number[] = [];
  for (let i = WARMUP; i < cs.length - 1; i++) {
    const f = features(cs, i);
    if (!f || cs[i + 1].c === cs[i].c) continue;
    X.push(f); y.push(cs[i + 1].c > cs[i].c ? 1 : 0);
  }
  return { X, y };
}

export interface Logit { mu: number[]; sigma: number[]; w: number[]; b: number }

const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

/** L2-regularised logistic regression on standardised features, full-batch gradient descent. */
export function fit(X: number[][], y: number[], l2 = 1, iters = 300, lr = 0.5): Logit {
  const k = X[0]?.length ?? 0, n = X.length;
  const mu = Array.from({ length: k }, (_, j) => mean(X.map((r) => r[j])));
  const sigma = Array.from({ length: k }, (_, j) => sd(X.map((r) => r[j])) || 1);
  const Z = X.map((r) => r.map((v, j) => (v - mu[j]) / sigma[j]));
  const w = new Array(k).fill(0);
  const p0 = Math.min(0.99, Math.max(0.01, mean(y)));
  let b = ln(p0 / (1 - p0));
  for (let t = 0; t < iters; t++) {
    const gw = new Array(k).fill(0); let gb = 0;
    for (let i = 0; i < n; i++) {
      const e = sigmoid(b + Z[i].reduce((s, v, j) => s + v * w[j], 0)) - y[i];
      gb += e; for (let j = 0; j < k; j++) gw[j] += e * Z[i][j];
    }
    b -= (lr * gb) / n;
    for (let j = 0; j < k; j++) w[j] -= lr * (gw[j] / n + (l2 * w[j]) / n);
  }
  return { mu, sigma, w, b };
}

/**
 * Standardised value, capped at ±4: a thin market's odd candle (a sudden volume spike after
 * empty minutes) must not drive a linear model to 2% or 98% on a value it never saw in training.
 */
const zOf = (m: Logit, v: number, j: number) => Math.max(-4, Math.min(4, (v - m.mu[j]) / m.sigma[j]));

export function predict(m: Logit, x: number[]): number {
  return sigmoid(m.b + x.reduce((s, v, j) => s + zOf(m, v, j) * m.w[j], 0));
}

/** Each feature's push on the log-odds right now (positive = toward up). */
export function contributions(m: Logit, x: number[]): number[] {
  return x.map((v, j) => zOf(m, v, j) * m.w[j]);
}

export interface Evaluation {
  n: number;
  hitRate: number;
  /** 95% interval for the hit rate (independent, non-overlapping candles). */
  hitLo: number; hitHi: number;
  /** Standard errors the hit rate sits above 50%. */
  z: number;
  brier: number;
  /** Brier of always predicting the training base rate. */
  brierBase: number;
  /** 1 - brier / brierBase; above 0 means better than the base rate. */
  skill: number;
  /** Hit rate when the model was at least 55% sure either way, and how often that happened. */
  confidentHit: number | null; confidentShare: number;
  verdict: "edge" | "no proven edge";
}

/**
 * The bar for "edge": the hit rate must sit 3 standard errors above 50% (one-sided p ≈ 0.001)
 * and the Brier score must beat the base rate. With 160 readings tested at once, a plain 95% bar
 * would pass about 4 of them by luck alone; this bar passes about 0.2.
 */
export const EDGE_Z = 3;

/** Train on the first 70%, score on the last 30% (never seen), oldest to newest. */
export function walkForward(X: number[][], y: number[], trainShare = 0.7): { model: Logit; ev: Evaluation } | null {
  const cut = Math.floor(X.length * trainShare);
  if (cut < 200 || X.length - cut < 100) return null;
  const model = fit(X.slice(0, cut), y.slice(0, cut));
  const base = mean(y.slice(0, cut));
  let hits = 0, brier = 0, brierBase = 0, conf = 0, confHits = 0;
  const n = X.length - cut;
  for (let i = cut; i < X.length; i++) {
    const p = predict(model, X[i]);
    hits += (p >= 0.5 ? 1 : 0) === y[i] ? 1 : 0;
    brier += (p - y[i]) ** 2; brierBase += (base - y[i]) ** 2;
    if (Math.abs(p - 0.5) >= 0.05) { conf++; if ((p >= 0.5 ? 1 : 0) === y[i]) confHits++; }
  }
  const hitRate = hits / n, se = Math.sqrt((hitRate * (1 - hitRate)) / n), z = (hitRate - 0.5) / Math.sqrt(0.25 / n);
  const skill = 1 - brier / brierBase;
  return {
    model,
    ev: {
      n, hitRate, hitLo: hitRate - 1.96 * se, hitHi: hitRate + 1.96 * se, z,
      brier: brier / n, brierBase: brierBase / n, skill,
      confidentHit: conf >= 30 ? confHits / conf : null, confidentShare: conf / n,
      verdict: z >= EDGE_Z && skill > 0 ? "edge" : "no proven edge",
    },
  };
}

/**
 * Features for "now": the forming candle is closed at the live price, and its volume is scaled
 * up to a full candle by the elapsed fraction so a young candle doesn't read as quiet.
 */
export function liveFeatures(cs: Candle[], price: number, now: number, intervalMs: number): number[] | null {
  if (!cs.length || !(price > 0)) return null;
  const last = cs[cs.length - 1];
  const forming = now >= last.t && now < last.t + intervalMs;
  const frac = forming ? Math.max(0.05, (now - last.t) / intervalMs) : 1;
  const bar = forming
    ? { ...last, c: price, h: Math.max(last.h, price), l: Math.min(last.l, price), v: last.v / frac }
    : { t: last.t + intervalMs, o: last.c, h: Math.max(last.c, price), l: Math.min(last.c, price), c: price, v: last.v, n: 0 };
  const series = forming ? [...cs.slice(0, -1), bar] : [...cs, bar];
  return features(series, series.length - 1);
}
