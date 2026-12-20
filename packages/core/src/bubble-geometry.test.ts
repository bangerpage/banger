import { describe, expect, it } from "vitest";
import { bubblePadding, bubbleShape, parsePoint, parseSpot, reachOf, tipOf, type Box } from "./bubble-geometry.js";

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
});
