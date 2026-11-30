import { describe, expect, it } from "vitest";
import { countNotesUnits, estimateLanguage, formatEstimate, readingSpeed } from "./time-estimate.js";

const stop = (steps: number, notes: unknown, frame?: unknown) => ({ steps, notes, frame });

describe("readingSpeed (AC-TIME-4)", () => {
  it.each([
    ["ja", "chars", 320],
    ["ja-JP", "chars", 320],
    ["ja_JP", "chars", 320],
    ["ZH-Hant", "chars", 270],
    ["ko", "chars", 300],
    ["en", "words", 140],
    ["fr", "words", 140],
    ["", "words", 140],
  ])("%s", (language, unit, perMinute) => {
    expect(readingSpeed(language)).toEqual({ unit, perMinute });
  });
});

describe("countNotesUnits (AC-TIME-2)", () => {
  it("counts letters and digits for characters, ignoring punctuation, spaces and URLs", () => {
    expect(countNotesUnits("導入、です。 2026年", "chars")).toBe(9);
    expect(countNotesUnits("見て https://example.com/a?b=1 ください", "chars")).toBe(6);
  });
  it("counts words, ignoring punctuation and URLs", () => {
    expect(countNotesUnits("Show the points, one by one.", "words")).toBe(6);
    expect(countNotesUnits("See https://example.com/a now", "words")).toBe(2);
    expect(countNotesUnits("", "words")).toBe(0);
  });
});

describe("estimateLanguage", () => {
  it("AC-TIME-2 prices 320 ja characters at 81 s over 3 stops with 3 steps, within 73-92 s", () => {
    const estimate = estimateLanguage("ja", "ja", [stop(0, "あ".repeat(320)), stop(2, ""), stop(1, "  ")]);
    expect(estimate.stops).toBe(3);
    expect(estimate.steps).toBe(3);
    expect(estimate.notesUnits).toBe(320);
    expect(estimate.minutes).toBe(1.4);
    expect(estimate.range).toEqual([1.2, 1.5]);
    expect(estimate.emptyNotes).toBe(2);
    expect(estimate.longest[0]).toEqual({ index: 0, seconds: 65 });
  });

  it("reads a language tag Intl rejects (en_US) as English words without throwing", () => {
    const estimate = estimateLanguage("", "en_US", [stop(0, "word ".repeat(140))]);
    expect(estimate.unit).toBe("words");
    expect(estimate.notesUnits).toBe(140);
    expect(estimate.minutes).toBe(1.1);
  });

  it("AC-TIME-2 counts a stop with no notes at the floor only, and lists the longest five", () => {
    const path = [
      stop(0, ""),
      ...Array.from({ length: 6 }, (_, i) => stop(0, "あ".repeat(32 * (i + 1)), `f${i}`)),
    ];
    const estimate = estimateLanguage("", "ja", path);
    expect(estimate.emptyNotes).toBe(1);
    expect(estimate.longest.map((entry) => entry.index)).toEqual([6, 5, 4, 3, 2]);
    expect(estimate.longest[0]).toEqual({ index: 6, frame: "f5", seconds: 41 });
  });

  it("breaks a tie by the smaller stop number, and ignores a notes value that is not a string", () => {
    const estimate = estimateLanguage("", "en", [stop(0, 5), stop(0, null), stop(1, undefined)]);
    expect(estimate.emptyNotes).toBe(3);
    expect(estimate.longest.map((entry) => entry.index)).toEqual([2, 0, 1]);
    expect(estimate.longest[1]).toEqual({ index: 0, seconds: 5 });
  });

  it("AC-TIME-3 adds the slot's keys after range and before longest", () => {
    const estimate = estimateLanguage("", "en", [stop(0, "one two three")], 1);
    expect(Object.keys(estimate)).toEqual([
      "language", "stops", "steps", "unit", "notesUnits", "emptyNotes", "minutes", "range", "deltaMinutes", "deltaRatio", "longest",
    ]);
    expect(Object.keys(estimateLanguage("", "en", [], undefined))).not.toContain("deltaMinutes");
  });
});

describe("formatEstimate (AC-TIME-1)", () => {
  const long = estimateLanguage("ja", "ja", [stop(2, "あ".repeat(12_000), "intro"), stop(0, "")], 1);

  it("writes the head line with the language, the thousands separator and the slot's verdict", () => {
    const lines = formatEstimate(long, 1);
    expect(lines[0]).toBe("ja: 2 stops (2 steps), notes 12,000 chars → about 38 min (33-44 min), slot 1 min: over by 37 min (3673%)");
    expect(lines[1]).toBe("  1 stops have no notes: counted at the floor only");
    expect(lines[2]).toBe('  longest: #0 "intro" 2259 s, #1 5 s');
  });

  it("writes one decimal under 10 minutes, no language prefix without a language, and under by", () => {
    const estimate = estimateLanguage("", "en", [stop(0, "word ".repeat(140))], 5);
    expect(formatEstimate(estimate, 5)[0]).toBe(
      "1 stops (0 steps), notes 140 words → about 1.1 min (1.0-1.3 min), slot 5 min: under by 3.9 min (78%)",
    );
  });

  it("says on the slot when the difference rounds to nothing, and omits the empty-notes and slot parts", () => {
    const estimate = estimateLanguage("", "en", [stop(0, "word ".repeat(140))], 65 / 60);
    expect(formatEstimate(estimate, 65 / 60)[0]).toContain("on the slot");
    const plain = formatEstimate(estimateLanguage("", "en", [stop(0, "word ")]));
    expect(plain[0]).not.toContain("slot");
    expect(plain.some((line) => line.includes("no notes"))).toBe(false);
  });

  it("escapes control characters in a frame id and cuts it to 40 code points", () => {
    const estimate = estimateLanguage("", "en", [stop(0, "x", `a\nb${"z".repeat(100)}`)]);
    const line = formatEstimate(estimate)[1];
    expect(line).toContain("\\n");
    expect(line).not.toContain("\n");
    expect(line.length).toBeLessThan(80);
  });
});
