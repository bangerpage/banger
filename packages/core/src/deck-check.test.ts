import { describe, expect, it } from "vitest";
import { nestedFrameWarnings, overlapWarnings, roadmapTranslationWarnings, translationWarnings, type TranslatedNode } from "./deck-check.js";

interface TestFrame {
  el: HTMLElement;
  rect: { x: number; y: number; w: number; h: number };
  parent?: TestFrame | null;
}

const frame = (
  id: string,
  x: number,
  y: number,
  w = 1920,
  h = 1080,
  parent: TestFrame | null = null,
  parentElement: TestFrame | { localName: string } | null = parent,
): TestFrame => ({
  el: {
    id,
    parentElement: parentElement && "el" in parentElement ? parentElement.el : parentElement,
  } as unknown as HTMLElement,
  rect: { x, y, w, h },
  parent,
});

describe("deck-check", () => {
  it("AC-WARN-1 overlapWarnings names each overlapping pair once and ignores frames that only touch", () => {
    expect(overlapWarnings([frame("a", 0, 0), frame("b", 1920, 0), frame("c", 0, 1080)])).toEqual([]);
    expect(overlapWarnings([frame("a", 0, 0), frame("b", 0, 0), frame("wide", 0, 0, 4080)])).toEqual([
      'frame "a" and frame "b" overlap on the canvas; give them different at values',
      'frame "a" and frame "wide" overlap on the canvas; give them different at values',
      'frame "b" and frame "wide" overlap on the canvas; give them different at values',
    ]);
  });

  it("AC-12 overlapWarnings skips a frame and the frames inside it, not siblings or outsiders", () => {
    const whole = frame("whole", 0, 0, 6240, 3720);
    const mid = frame("mid", 2160, 1320, 4080, 2400, whole);
    const leaf = frame("leaf", 4320, 2640, 1920, 1080, mid);
    const sibling = frame("sibling", 2160, 1320, 1920, 1080, whole);
    expect(overlapWarnings([whole, mid, leaf])).toEqual([]);
    expect(overlapWarnings([whole, mid, sibling])).toEqual([
      'frame "mid" and frame "sibling" overlap on the canvas; give them different at values',
    ]);
    expect(overlapWarnings([whole, frame("outside", 100, 100)])).toEqual([
      'frame "whole" and frame "outside" overlap on the canvas; give them different at values',
    ]);
  });

  it("AC-13 nestedFrameWarnings flags a child outside its parent or behind a wrapper", () => {
    const whole = frame("whole", 0, 0, 4080, 2400);
    const inside = frame("inside", 2160, 1320, 1920, 1080, whole);
    const edge = frame("edge", 0, 0, 4080, 2400, whole);
    expect(nestedFrameWarnings([whole, inside, edge])).toEqual([]);
    const outside = frame("outside", 4320, 1320, 1920, 1080, whole);
    expect(nestedFrameWarnings([whole, outside])).toEqual([
      'frame "outside": its at/span put it outside its parent frame "whole"; the part past the parent\'s edge is cut off, so give it cells inside the parent\'s span',
    ]);
    const wrapped = frame("wrapped", 0, 0, 1920, 1080, whole, { localName: "div" });
    expect(nestedFrameWarnings([whole, wrapped])).toEqual([
      'frame "wrapped": <div> sits between it and its parent frame "whole"; put the frame directly inside its parent, or its position is measured from the wrong box',
    ]);
  });

  it("reports absent roadmap label and tick translations with the base fallback", () => {
    const node = (localName: string, attrs: Record<string, string>, parentElement: TranslatedNode | null = null) =>
      ({ localName, parentElement, getAttribute: (n: string) => attrs[n] ?? null, attrs }) as TranslatedNode & { attrs: Record<string, string> };
    const frame = node("bang-frame", {});
    const roadmap = node("bang-roadmap", { tick: "{n}週目", id: "r" }, frame);
    const lane = node("bang-lane", { label: "商品", "label-en": "Product", id: "lane" }, roadmap);
    const plan = node("bang-plan", { label: "設計", id: "plan" }, lane);
    const blank = node("bang-plan", { label: "  ", id: "blank" }, lane);
    const period = node("bang-period", { label: "決める", "label-en": " ", id: "p" }, roadmap);
    const jaLane = node("bang-lane", { label: "日本だけ", lang: "ja", id: "ja-lane" }, roadmap);
    const jaPlan = node("bang-plan", { label: "日本の予定", id: "ja-plan" }, jaLane);
    const describe = (el: TranslatedNode) => `#${el.getAttribute("id")}`;
    expect(roadmapTranslationWarnings([roadmap, lane, plan, blank, period, jaLane, jaPlan], ["ja", "en"], describe)).toEqual([
      "#r: tick has no tick-en; the ja text is shown in en",
      "#plan: label has no label-en; the ja text is shown in en",
      "#p: label has no label-en; the ja text is shown in en",
    ]);
    expect(roadmapTranslationWarnings([plan], ["ja", "en", "fr"], describe)).toEqual([
      "#plan: label has no label-en, label-fr; the ja text is shown in en, fr",
    ]);
    // An unknown lang is not a language branch, so it still needs the translations.
    const other = node("bang-plan", { label: "x", lang: "de", id: "de" }, lane);
    expect(roadmapTranslationWarnings([other], ["ja", "en"], describe)).toEqual(["#de: label has no label-en; the ja text is shown in en"]);
  });
});

describe("translationWarnings bang-notes", () => {
  const stop = (...langs: (string | null)[]) => {
    const children = langs.map((lang) => ({ localName: "bang-notes", getAttribute: (n: string) => (n === "lang" ? lang : null) }));
    const el = { localName: "bang-stop", id: "s", children, getAttribute: () => null };
    return { querySelectorAll: (s: string) => (s.includes("bang-path > bang-stop") ? [el] : []) } as unknown as Element;
  };

  it("accepts notes without lang as the other languages' notes", () => {
    expect(translationWarnings(stop(null, "ja"), ["ja", "en"])).toEqual([]);
  });
});
