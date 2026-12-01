import { describe, expect, it } from "vitest";
import { edgeState, parseStages, stageOf, stageStates, stepsOf, type StageState } from "./stage.js";

const set = (...n: number[]) => new Set(n);

describe("parseStages", () => {
  it("AC-CSTEP-2 returns null for null and blank values", () => {
    expect(parseStages(null)).toBeNull();
    expect(parseStages("")).toBeNull();
    expect(parseStages("   ")).toBeNull();
  });
  it("AC-CSTEP-2 splits stages on | and tokens on commas and spaces", () => {
    expect(parseStages("1-2,5|4|6-8")).toEqual([["1-2", "5"], ["4"], ["6-8"]]);
    expect(parseStages(" 1  2 | 3 ")).toEqual([["1", "2"], ["3"]]);
    expect(parseStages("a b|c")).toEqual([["a", "b"], ["c"]]);
  });
  it("AC-CSTEP-2 keeps an empty stage in the middle", () => {
    expect(parseStages("1||3")).toEqual([["1"], [], ["3"]]);
  });
});

describe("stageOf and stepsOf", () => {
  it("AC-CSTEP-2 shows the last stage without a first step", () => {
    expect(stageOf(0, undefined, 3)).toBe(3);
    expect(stageOf(9, undefined, 0)).toBe(0);
  });
  it("AC-CSTEP-2 clamps the stage between 0 and count", () => {
    expect(stageOf(0, 2, 3)).toBe(0);
    expect(stageOf(1, 2, 3)).toBe(0);
    expect(stageOf(2, 2, 3)).toBe(1);
    expect(stageOf(4, 2, 3)).toBe(3);
    expect(stageOf(99, 2, 3)).toBe(3);
    expect(stageOf(5, 1, 0)).toBe(0);
  });
  it("AC-CSTEP-2 stepsOf is first + count - 1, or 0", () => {
    expect(stepsOf(1, 3)).toBe(3);
    expect(stepsOf(2, 3)).toBe(4);
    expect(stepsOf(undefined, 3)).toBe(0);
    expect(stepsOf(1, 0)).toBe(0);
  });
});

describe("stageStates", () => {
  const stages = [set(0), set(1, 2)];
  it("AC-CSTEP-2 is all lit without stages", () => {
    expect(stageStates(3, [], 0, "hide")).toEqual(["lit", "lit", "lit"]);
  });
  it("AC-CSTEP-3 hides named indices before their stage with hide, and shows unnamed context", () => {
    expect(stageStates(4, stages, 0, "hide")).toEqual(["hidden", "hidden", "hidden", "lit"]);
  });
  it("AC-CSTEP-3 fades named indices before their stage with fade", () => {
    expect(stageStates(4, stages, 0, "fade")).toEqual(["faded", "faded", "faded", "lit"]);
  });
  it("AC-CSTEP-2 lights the current stage and fades the reached and unnamed ones", () => {
    expect(stageStates(4, stages, 1, "hide")).toEqual(["lit", "hidden", "hidden", "faded"]);
    expect(stageStates(4, stages, 1, "fade")).toEqual(["lit", "faded", "faded", "faded"]);
    expect(stageStates(4, stages, 2, "hide")).toEqual(["faded", "lit", "lit", "faded"]);
    expect(stageStates(4, stages, 2, "fade")).toEqual(["faded", "lit", "lit", "faded"]);
  });
});

describe("edgeState", () => {
  const all: StageState[] = ["lit", "faded", "hidden"];
  it("AC-DIAG-5 covers the nine combinations", () => {
    for (const a of all) {
      for (const b of all) {
        const expected = a === "lit" && b === "lit" ? "lit" : a === "hidden" || b === "hidden" ? "hidden" : "faded";
        expect(edgeState(a, b)).toBe(expected);
      }
    }
  });
});
