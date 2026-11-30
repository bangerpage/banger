import { describe, expect, it } from "vitest";
import { makeRandom, penPaths, seedOf, type PenInput } from "./pen-geometry.js";

const frame = { w: 1920, h: 1080 };
const base: PenInput = { kind: "circle", target: "word", box: { x: 800, y: 500, w: 200, h: 60 }, lines: [], frame };

/** Every coordinate pair in a path's `d`. */
function coords(d: string): [number, number][] {
  const nums = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) out.push([nums[i], nums[i + 1]]);
  return out;
}

describe("seedOf / makeRandom", () => {
  it("AC-PEN-4 is deterministic and spreads different inputs", () => {
    expect(seedOf("a|circle")).toBe(seedOf("a|circle"));
    expect(seedOf("a|circle")).not.toBe(seedOf("b|circle"));
    const a = makeRandom(7);
    const b = makeRandom(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

describe("penPaths", () => {
  it("AC-PEN-4 gives the same d for the same input and another d for another target", () => {
    expect(penPaths(base)).toEqual(penPaths({ ...base }));
    expect(penPaths(base)).not.toEqual(penPaths({ ...base, target: "other" }));
  });

  it("AC-PEN-12 circle encloses the target and is centred on it", () => {
    const [d] = penPaths(base);
    const pts = coords(d);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    expect(Math.min(...xs)).toBeLessThan(800);
    expect(Math.max(...xs)).toBeGreaterThan(1000);
    expect(Math.min(...ys)).toBeLessThan(500);
    expect(Math.max(...ys)).toBeGreaterThan(560);
    const rx = 100 * 1.2 + 20;
    expect(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - 900)).toBeLessThanOrEqual(rx * 0.05);
  });

  it("AC-PEN-12 underline draws one stroke per line, under the line", () => {
    const lines = [
      { x: 100, y: 100, w: 600, h: 50 },
      { x: 100, y: 160, w: 400, h: 50 },
    ];
    const paths = penPaths({ ...base, kind: "underline", box: { x: 100, y: 100, w: 600, h: 110 }, lines });
    expect(paths).toHaveLength(2);
    const first = coords(paths[0]);
    for (const [, y] of first) expect(Math.abs(y - 154)).toBeLessThanOrEqual(3);
    expect(penPaths({ ...base, kind: "underline", lines: [] })).toEqual([]);
  });

  it("AC-PEN-12 arrow leaves from the side with the most room and points 10px off the edge", () => {
    const right = penPaths({ ...base, kind: "arrow", box: { x: 100, y: 500, w: 200, h: 60 } });
    expect(right).toHaveLength(1);
    const c = coords(right[0]);
    const tail = c[0];
    const tip = c[2];
    expect(tail[0]).toBeGreaterThan(tip[0]);
    expect(Math.abs(tip[0] - 310)).toBeLessThanOrEqual(1);
    const left = penPaths({ ...base, kind: "arrow", box: { x: 1500, y: 500, w: 200, h: 60 } });
    const lc = coords(left[0]);
    expect(lc[0][0]).toBeLessThan(lc[2][0]);
    expect(Math.abs(lc[2][0] - 1490)).toBeLessThanOrEqual(1);
  });

  it("AC-PEN-12 arrow never leaves from a side with no room and is empty when none has any", () => {
    const top = penPaths({ ...base, kind: "arrow", box: { x: 0, y: 0, w: 1920, h: 700 } });
    const c = coords(top[0]);
    expect(c[0][1]).toBeGreaterThan(c[2][1]);
    expect(penPaths({ ...base, kind: "arrow", box: { x: 0, y: 0, w: 1920, h: 1080 } })).toEqual([]);
  });
});
