import { describe, expect, it } from "vitest";
import { KAZ, placeNow, warp, zigzag } from "./kaz";

describe("Kazonomics gold template", () => {
  it("zigzag finds the turning points of a saw-tooth and keeps the running extreme", () => {
    const close = [100, 130, 160, 120, 90, 110, 140, 100];
    const p = zigzag(close, 0.2);
    expect(p.map((x) => [x.i, x.kind])).toEqual([[2, "H"], [4, "L"], [6, "H"], [7, "L"]]);
  });
  it("zigzag ignores swings smaller than the threshold", () => {
    const close = [100, 110, 105, 112, 108, 150, 100];
    expect(zigzag(close, 0.2).map((x) => x.i)).toEqual([5, 6]);
  });
  it("warp puts each pin at its label and interpolates between", () => {
    const x = warp(11, [{ label: 2, i: 0 }, { label: 3, i: 10 }, { label: 4, i: 5 }].slice(0, 2));
    expect(x[0]).toBe(2); expect(x[10]).toBe(3); expect(x[5]).toBeCloseTo(2.5);
  });
  it("places the current cycle: 2 at the low, 3 at the top, later labels from pivots after the top", () => {
    const start = "2022-11-21"; const n = 1486; // through 2026-12-15
    const close = new Float64Array(n).fill(50_000);
    const i3 = Math.round((Date.parse("2025-10-06") - Date.parse(start)) / 86_400_000);
    close[0] = 16_000; close[i3] = 125_000;
    for (let i = i3 + 1; i < n; i++) close[i] = i < i3 + 100 ? 70_000 : i < i3 + 200 ? 90_000 : 45_000;
    const p = placeNow(close, start)!;
    expect(p.pins[0]).toMatchObject({ label: 2, i: 0 }); expect(p.pins[1]).toMatchObject({ label: 3, i: i3 });
    expect(p.pins.map((x) => x.label)).toEqual([2, 3, 4, 5, 6]);
    expect(p.legs[2]).toBeCloseTo(90_000 / 70_000 - 1); expect(p.fromTop).toBeCloseTo(45_000 / 125_000 - 1);
    expect(p.templateNext).toEqual({ gold: KAZ.legs[7][0], btc2018: KAZ.legs[7][1] });
  });
  it("research constants: the 2018 call played out, the template is one prediction and gold never fell as far as BTC has", () => {
    expect(KAZ.research.legR).toBeGreaterThan(0.95);
    expect(KAZ.research.call.low).toBeLessThan(KAZ.research.call.implied);
    expect(KAZ.research.call.days).toBeLessThan(60);
    expect(KAZ.research.shapeRank / KAZ.research.windows).toBeLessThan(0.01);
    expect(KAZ.research.goldMaxDd).toBeGreaterThan(-0.64);
    expect(Object.keys(KAZ.legs).length).toBe(11);
    for (const k of Object.keys(KAZ.legs)) if (k !== "12") expect(Math.sign(KAZ.legs[+k][0])).toBe(Math.sign(KAZ.legs[+k][1]));
  });
});
