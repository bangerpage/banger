import { describe, expect, it } from "vitest";
import { BUBBLE_SHAPES, bubblePadding, bubbleShape, outlinePoints, parsePoint, parseSpot, reachOf, tipOf, type Box } from "./bubble-geometry.js";

/** The numbers of an outline path, read back as points. */
const pointsOf = (outline: string) =>
  [...outline.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));

const balloon: Box = { x: 0, y: 0, w: 800, h: 400 };
const speaker: Box = { x: 900, y: 300, w: 200, h: 200 };

describe("parsePoint / parseSpot", () => {
  it("reads px pairs and percentages, and refuses anything else", () => {
    expect(parsePoint("960, 540")).toEqual({ x: 960, y: 540 });
    for (const bad of [null, "", "960", "1,2,3", "50%,50%", "a,b"]) expect(parsePoint(bad), String(bad)).toBeNull();
    expect(parseSpot("80%,25%")).toEqual({ x: 0.8, y: 0.25 });
    for (const bad of [null, "", "80,25", "120%,0%", "-5%,0%"]) expect(parseSpot(bad), String(bad)).toBeNull();
  });
});

describe("bubblePadding", () => {
  it("keeps the corners of the words within a hair of the outline", () => {
    for (const [w, h] of [[100, 50], [900, 160], [700, 480]]) {
      const pad = bubblePadding(w, h);
      const outer = { x: 0, y: 0, w: w + 2 * pad.x, h: h + 2 * pad.y };
      expect(reachOf(outer, { x: pad.x, y: pad.y })).toBeLessThan(1.02);
    }
  });

  it("keeps the corners of the words inside a round or shout outline too", () => {
    for (const shape of ["round", "shout"] as const) {
      for (const [w, h] of [[40, 50], [100, 50], [900, 160], [700, 480]]) {
        const pad = bubblePadding(w, h, shape);
        const outer = { x: 0, y: 0, w: w + 2 * pad.x, h: h + 2 * pad.y };
        for (const corner of [{ x: pad.x, y: pad.y }, { x: pad.x + w, y: pad.y + h }]) {
          expect(reachOf(outer, corner, shape), `${shape} ${w}x${h}`).toBeLessThan(1);
        }
      }
    }
  });
});

describe("reachOf", () => {
  it("is 1 on every corner of a round or shout outline and grows evenly along a line through the centre", () => {
    for (const shape of ["round", "shout"] as const) {
      for (const p of outlinePoints(shape, balloon)) expect(reachOf(balloon, p, shape)).toBeCloseTo(1, 5);
      expect(reachOf(balloon, { x: 400 + 300, y: 200 }, shape) * 2).toBeCloseTo(reachOf(balloon, { x: 400 + 600, y: 200 }, shape), 5);
    }
  });

  it("counts a point in the corner of a round box as covered, though it is outside the ellipse", () => {
    const corner = { x: 30, y: 30 };
    expect(reachOf(balloon, corner)).toBeGreaterThan(1);
    expect(reachOf(balloon, corner, "round")).toBeLessThan(1);
    expect(tipOf("speech", balloon, { x: 0, y: 0, w: 60, h: 60 }, { x: 0.5, y: 0.5 }, "round")).toBeNull();
  });
});

describe("tipOf", () => {
  it("ends inside the near edge of the speaker for speech and on the edge for thought", () => {
    const speech = tipOf("speech", balloon, speaker, null)!;
    expect(speech.x).toBeGreaterThan(900);
    expect(speech.x).toBeLessThan(1000);
    expect(tipOf("thought", balloon, speaker, null)!.x).toBeCloseTo(900);
  });

  it("moves towards the speaker's centre when the balloon covers the near edge", () => {
    const tip = tipOf("speech", balloon, { x: 650, y: 100, w: 400, h: 400 }, null)!;
    expect(reachOf(balloon, tip)).toBeGreaterThan(1);
    expect(tip.x).toBeLessThanOrEqual(850);
  });

  it("takes the given point as it is, and gives null when the balloon covers it", () => {
    expect(tipOf("speech", balloon, speaker, { x: 0.5, y: 0.25 })).toEqual({ x: 1000, y: 350 });
    expect(tipOf("speech", balloon, { x: 300, y: 100, w: 200, h: 200 }, null)).toBeNull();
    expect(tipOf("speech", balloon, { x: 300, y: 100, w: 200, h: 200 }, { x: 0.5, y: 0.5 })).toBeNull();
  });
});

describe("bubbleShape", () => {
  it("draws speech as one outline that starts at the tip", () => {
    const shape = bubbleShape("speech", balloon, { x: 950, y: 380 });
    expect(shape.outline.startsWith("M950 380L")).toBe(true);
    expect(shape.dots).toEqual([]);
  });

  it("draws thought as a whole balloon and three shrinking circles that do not touch", () => {
    const tip = { x: 1000, y: 400 };
    const { dots, outline } = bubbleShape("thought", balloon, tip);
    expect(outline.startsWith("M800 200")).toBe(true);
    expect(dots).toHaveLength(3);
    expect(dots[0].r).toBeGreaterThan(dots[1].r);
    expect(dots[1].r).toBeGreaterThan(dots[2].r);
    for (const d of dots) expect(reachOf(balloon, d)).toBeGreaterThan(1);
    for (const [a, b] of [[dots[0], dots[1]], [dots[1], dots[2]]]) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r);
  });

  it("draws a plain balloon without a tip", () => {
    expect(bubbleShape("speech", balloon, null)).toEqual(bubbleShape("thought", balloon, null));
  });

  it("draws a round or shout outline through all its corners, with the tail cut into it", () => {
    for (const shape of ["round", "shout"] as const) {
      const plain = pointsOf(bubbleShape("speech", balloon, null, { shape }).outline);
      expect(plain).toHaveLength(outlinePoints(shape, balloon).length);
      const tip = { x: 950, y: 380 };
      const { outline } = bubbleShape("speech", balloon, tip, { shape });
      expect(outline.startsWith("M950 380L"), shape).toBe(true);
      // Every point but the tip lies on the outline.
      for (const p of pointsOf(outline).slice(1)) expect(reachOf(balloon, p, shape)).toBeCloseTo(1, 1);
    }
  });

  it("stops a short tail after a stub that points the same way as the long one", () => {
    const tip = { x: 1400, y: 200 };
    for (const shape of BUBBLE_SHAPES) {
      const long = pointsOf(bubbleShape("speech", balloon, tip, { shape }).outline)[0];
      const short = pointsOf(bubbleShape("speech", balloon, tip, { shape, tail: "short" }).outline)[0];
      expect(long).toEqual(tip);
      // The edge on this line is x = 800; the stub is at most 72px past it and still on the line y = 200.
      expect(short.x, shape).toBeGreaterThan(800);
      expect(short.x, shape).toBeLessThanOrEqual(800 + 72.1);
      expect(short.y, shape).toBeCloseTo(200);
    }
  });

  it("keeps a short tail's base narrow, about as wide as the stub is long", () => {
    const tip = { x: 400, y: -600 };
    const { outline } = bubbleShape("speech", balloon, tip, { tail: "short" });
    const [end, a] = pointsOf(outline);
    expect(end.y).toBeGreaterThanOrEqual(-72.1);
    // The ellipse's arc ends at the other side of the base.
    const [bx, by] = /(-?[\d.]+) (-?[\d.]+)Z$/.exec(outline)!.slice(1).map(Number);
    const b = { x: bx, y: by };
    expect(a.y).toBeCloseTo(b.y, 0);
    expect(Math.abs(a.x - b.x)).toBeLessThan(72);
  });

  it("brings a short thought's dots in close, still shrinking and apart", () => {
    const { dots } = bubbleShape("thought", balloon, { x: 1400, y: 200 }, { tail: "short" });
    expect(dots).toHaveLength(3);
    for (const d of dots) expect(d.x).toBeLessThan(800 + 72);
    expect(dots[0].r).toBeGreaterThan(dots[2].r);
  });
});
