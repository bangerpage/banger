import { describe, expect, it } from "vitest";
import {
  buildSeenDiagnostics,
  buildStructureDiagnostics,
  predictSeenPx,
  type FrameFacts,
  type SeenItem,
  type SizeOwner,
} from "./seen-check.js";

const SIZES = [
  { token: "xs", px: 28 },
  { token: "s", px: 36 },
  { token: "m", px: 48 },
  { token: "l", px: 64 },
  { token: "xl", px: 96 },
  { token: "2xl", px: 144 },
];

const owner = (selector: string, from: string, attr: "size" | "label-size" = "size"): SizeOwner => ({ selector, attr, from, sizes: SIZES });

function item(selector: string, fontPx: number, scale: number, over: Partial<SeenItem> = {}): SeenItem {
  return { selector, heading: true, fontPx, scale, seenPx: fontPx * scale, owner: owner(selector, "l"), ...over };
}

const spanZoom = ([cols, rows]: [number, number]) => Math.min(1920 / (cols * 1920 + (cols - 1) * 240), 1080 / (rows * 1080 + (rows - 1) * 240));

function facts(over: Partial<FrameFacts> = {}): FrameFacts {
  return { name: 'frame "parent"', kind: "frame", span: [4, 3], children: [], spanZoom, ...over };
}

describe("predictSeenPx", () => {
  it("AC-SEEN-13 returns seenPx times to over from for fontPx and zoom", () => {
    expect(predictSeenPx(10, { fontPx: [64, 144] })).toBeCloseTo(22.5);
    expect(predictSeenPx(10, { zoom: [0.25, 0.5] })).toBeCloseTo(20);
  });
});

describe("buildSeenDiagnostics", () => {
  it("AC-SEEN-10 makes one diagnostic per role, represented by the smallest item", () => {
    const items = [
      item("bang-title#a", 64, 0.3),
      item("bang-title#b", 64, 0.229),
      item("bang-title#c", 64, 0.229),
      item("bang-text#t", 36, 0.2, { heading: false, owner: owner("bang-text#t", "s") }),
    ];
    const out = buildSeenDiagnostics(items, facts());
    expect(out).toHaveLength(2);
    expect(out[0].severity).toBe("warning");
    expect(out[0].target).toEqual({ selector: "bang-title#b", count: 3 });
    expect(out[0].measured).toEqual({ fontPx: 64, scale: 0.229, seenPx: 14.656, minPx: 24 });
    expect(out[0].message).toBe(
      "bang-title#b: the heading reads at about 14.7px on a 1920x1080 screen at this stop, under the 24px that can be read (and 2 more like it); raise its size or show the frame larger",
    );
    expect(out[1].severity).toBe("info");
    expect(out[1].target?.selector).toBe("bang-text#t");
  });

  it("AC-SEEN-10 makes nothing when nothing is below the limit", () => {
    expect(buildSeenDiagnostics([item("bang-title#a", 64, 1)], facts())).toEqual([]);
  });

  it("AC-SEEN-11 switches at 23.5", () => {
    expect(buildSeenDiagnostics([item("bang-title#a", 100, 0.235)], facts())).toEqual([]);
    expect(buildSeenDiagnostics([item("bang-title#a", 100, 0.2349)], facts())).toHaveLength(1);
  });

  it("AC-SEEN-3 raises the size and predicts the result", () => {
    const [d] = buildSeenDiagnostics([item("bang-title#head", 64, 0.229)], facts());
    expect(d.fixes[0]).toMatchObject({
      kind: "raise-size",
      applicability: "machine",
      edits: [{ target: "bang-title#head", attr: "size", from: "l", to: "2xl" }],
    });
    expect(d.fixes[0].predicted?.seenPx).toBeCloseTo(144 * 0.229, 2);
  });

  it("AC-SEEN-3 makes no raise-size when 2xl is not enough", () => {
    const [d] = buildSeenDiagnostics([item("bang-text#t", 28, 0.1, { owner: owner("bang-text#t", "xs") })], facts({ kind: "region" }));
    expect(d.fixes).toEqual([]);
  });

  it("AC-SEEN-12 makes no raise-size when an item has no owner", () => {
    const [d] = buildSeenDiagnostics([item("bang-title#a", 64, 0.229), item("bang-free#f", 64, 0.229, { owner: null })], facts({ kind: "region" }));
    expect(d.fixes).toEqual([]);
  });

  it("AC-SEEN-12 edits every owner and predicts the smaller", () => {
    const items = [
      item("bang-title#a", 64, 0.229),
      item("bang-stat#s", 96, 0.229, { owner: owner("bang-stat#s", "xl") }),
    ];
    const [d] = buildSeenDiagnostics(items, facts({ kind: "focus" }));
    expect(d.fixes).toHaveLength(1);
    expect(d.fixes[0].edits).toEqual([
      { target: "bang-title#a", attr: "size", from: "l", to: "2xl" },
      { target: "bang-stat#s", attr: "size", from: "xl", to: "2xl" },
    ]);
    expect(d.fixes[0].predicted?.seenPx).toBeCloseTo(144 * 0.229, 2);
  });

  it("AC-SEEN-12 orders the manual fixes and gates them on the stop kind", () => {
    const children = [
      { at: [0, 1], span: [2, 1] },
      { at: [2, 1], span: [1, 1] },
    ] as FrameFacts["children"];
    const [d] = buildSeenDiagnostics([item("bang-title#a", 80, 0.229)], facts({ children, span: [4, 3] }));
    expect(d.fixes.map((f) => f.kind)).toEqual(["raise-size", "reduce-span", "use-region-stops", "split-children"]);
    const reduce = d.fixes[1];
    expect(reduce.description).toContain('Reduce span from "4,3" to "3,2"');
    expect(reduce.predicted?.seenPx).toBeGreaterThanOrEqual(24);
    const [region] = buildSeenDiagnostics([item("bang-title#a", 64, 0.229)], facts({ children, kind: "region" }));
    expect(region.fixes.map((f) => f.kind)).toEqual(["raise-size"]);
  });

  it("AC-SEEN-12 skips reduce-span when the children use every cell or the prediction is too small", () => {
    const full = [
      { at: [0, 1], span: [2, 2] },
      { at: [2, 1], span: [2, 2] },
    ] as FrameFacts["children"];
    const [d] = buildSeenDiagnostics([item("bang-title#a", 64, 0.229)], facts({ children: full }));
    expect(d.fixes.map((f) => f.kind)).toEqual(["raise-size", "use-region-stops", "split-children"]);
    const small = [{ at: [0, 1], span: [4, 1] }] as FrameFacts["children"];
    const [e] = buildSeenDiagnostics([item("bang-title#a", 20, 0.229)], facts({ children: small }));
    expect(e.fixes.map((f) => f.kind)).not.toContain("reduce-span");
  });
});

describe("buildStructureDiagnostics", () => {
  const base = { name: 'frame "p"', selector: "bang-frame#p" };
  const kids = (n: number) => Array.from({ length: n }, (_, i) => ({ at: [i % 6, 1] as [number, number], span: [1, 1] as [number, number] }));

  it("AC-SEEN-14 flags more than 6 child frames only", () => {
    const seven = buildStructureDiagnostics({ ...base, span: [6, 2], children: [...kids(6), { at: [0, 1], span: [1, 1] }] });
    expect(seven.find((d) => d.code === "too-many-children")).toMatchObject({ severity: "info", target: { count: 7 } });
    expect(buildStructureDiagnostics({ ...base, span: [6, 2], children: kids(6) })).toEqual([]);
  });

  it("AC-SEEN-15 counts uncovered cells below the top row and suggests a smaller span", () => {
    const [d] = buildStructureDiagnostics({ ...base, span: [3, 3], children: [{ at: [0, 1], span: [3, 1] }] });
    expect(d).toMatchObject({ code: "empty-cells", severity: "info", target: { count: 3 } });
    expect(d.fixes).toHaveLength(1);
    expect(d.fixes[0]).toMatchObject({ kind: "reduce-span", applicability: "manual" });
    expect(d.fixes[0].description).toContain('Reduce span from "3,3" to "3,2"');
  });

  it("AC-SEEN-15 says nothing when the children use every cell, and nothing without children", () => {
    expect(buildStructureDiagnostics({ ...base, span: [2, 2], children: [{ at: [0, 1], span: [2, 1] }] })).toEqual([]);
    expect(buildStructureDiagnostics({ ...base, span: [3, 3], children: [] })).toEqual([]);
  });
});
