import { describe, expect, it } from "vitest";
import { buildLibrary, daily, FRACTAL, fromTop, resample, scan, shape, type Series } from "./core";

const mk = (name: string, close: number[]): Series => ({ name, start: "2020-01-01", close: Float64Array.from(close), days: Int32Array.from(close.map((_, i) => i)) });
const sine = (n: number, phase = 0, amp = 0.2, base = 100) => Array.from({ length: n }, (_, i) => base * Math.exp(amp * Math.sin(phase + (i / n) * 4 * Math.PI)));

describe("fractal shapes", () => {
  it("is scale-free: the same path at 10x the price has the same shape", () => {
    const a = shape(sine(60), 0, 60)!;
    const b = shape(sine(60).map((x) => x * 10), 0, 60)!;
    let dot = 0; for (let i = 0; i < 60; i++) dot += a[i] * b[i];
    expect(dot).toBeCloseTo(1, 6);
  });
  it("returns null on a flat window", () => {
    expect(shape(new Array(30).fill(5), 0, 30)).toBeNull();
  });
  it("resamples a longer window onto W points keeping the ends", () => {
    const src = Array.from({ length: 90 }, (_, i) => i);
    const r = resample(src, 0, 90, 60);
    expect(r[0]).toBe(0); expect(r[59]).toBeCloseTo(89, 9); expect(r.length).toBe(60);
  });
});

describe("library and scan", () => {
  const W = 30, H = 10;
  it("finds a planted analogue at stretch 1 and reports what followed it", () => {
    // template: a sine window followed by a +50% ramp; query: the same sine shape at a different price level
    const tmpl = [...sine(200, 0.3, 0.1, 50), ...sine(W, 0, 0.2, 50), ...Array.from({ length: H + 5 }, (_, i) => 50 * (1 + 0.05 * (i + 1)))];
    const lib = buildLibrary([mk("T", tmpl)], W, H, [1]);
    const q = mk("Q", [...sine(50, 1.1, 0.3, 900), ...sine(W, 0, 0.2, 900)]);
    const r = scan(q, lib, W, H, 3)!;
    expect(r.matches[0].series).toBe("T");
    expect(r.matches[0].end).toBe(200 + W - 1);
    expect(r.matches[0].corr).toBeGreaterThan(0.99);
    const end = 200 + W - 1;
    expect(Math.exp(r.matches[0].fwd[H]) - 1).toBeCloseTo(tmpl[end + H] / tmpl[end] - 1, 6);
  });
  it("finds the same episode when it ran at twice the speed, via stretch 0.5", () => {
    const fast = sine(W / 2, 0, 0.2, 50); // same shape over 15 days
    const tmpl = [...sine(200, 0.3, 0.1, 50), ...fast, ...Array.from({ length: 20 }, () => 50)];
    const lib = buildLibrary([mk("T", tmpl)], W, H, [0.5, 1]);
    const q = mk("Q", [...sine(50, 1.1, 0.3, 900), ...sine(W, 0, 0.2, 900)]);
    const r = scan(q, lib, W, H, 3)!;
    expect(r.matches[0].stretch).toBe(0.5);
    expect(r.matches[0].corr).toBeGreaterThan(0.95);
  });
  it("never matches the query against its own overlapping tail and lists one entry per episode", () => {
    const x = [...sine(400, 0, 0.2, 100)];
    const s = mk("Q", x);
    const lib = buildLibrary([s], W, H, [0.5, 1, 2]);
    const r = scan(s, lib, W, H, 5)!;
    for (const m of r.matches) expect(m.end).toBeLessThanOrEqual(400 - 1 - Math.ceil(W * 2.2 + H * 2.2));
    for (let i = 0; i < r.matches.length; i++) for (let j = i + 1; j < r.matches.length; j++) expect(Math.abs(r.matches[i].end - r.matches[j].end)).toBeGreaterThanOrEqual(60);
  });
  it("summarises the matches' forward moves", () => {
    const lib = buildLibrary([mk("T", sine(300, 0.2, 0.15, 10))], W, H, [1]);
    const r = scan(mk("Q", sine(80, 0.7, 0.1, 5)), lib, W, H, 6)!;
    expect(r.fwd.length).toBe(r.matches.length);
    expect(r.pctUp).toBeGreaterThanOrEqual(0); expect(r.pctUp).toBeLessThanOrEqual(1);
    expect(r.meanPath[0]).toBeCloseTo(0, 9);
    expect(r.meanPath[H]).toBeCloseTo(r.meanFwd, 9);
  });
});

describe("helpers", () => {
  it("forward-fills an equity series onto calendar days", () => {
    const s = daily("X", "2024-01-05", [0, 1, 4, 5], [10, 11, 12, 13]); // Fri Mon
    expect(Array.from(s.close)).toEqual([10, 11, 11, 11, 12, 13]);
  });
  it("measures a bear from its top", () => {
    const d = fromTop([100, 80, 60, 70], 0, 10);
    [0, -0.2, -0.4, -0.3].forEach((v, i) => expect(d[i]).toBeCloseTo(v, 9));
  });
  it("keeps the research base rates the view quotes", () => {
    for (const W of [90, 180, 365]) { expect(FRACTAL.research.playedOut[W]).toBeLessThan(0.25); expect(Math.abs(FRACTAL.research.sameSign[W] - 0.5)).toBeLessThan(0.1); }
    expect(FRACTAL.research.walkForward.hitHi).toBeLessThan(0.6);
    expect(Math.max(...FRACTAL.research.walkForward.neighbourT)).toBeLessThan(FRACTAL.research.walkForward.bar);
  });
});
