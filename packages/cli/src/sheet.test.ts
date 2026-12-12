import { describe, expect, it } from "vitest";
import type { CaptureSession } from "./capture.js";
import { CliError } from "./errors.js";
import { anyShown, chunk, sheetLabel, stopRange, truncateLabel } from "./sheet.js";

describe("sheet", () => {
  it("chunk splits into pages of the given size and stopRange names the stops on a page (AC-SHEET-2)", () => {
    const pages = chunk(Array.from({ length: 25 }, (_, i) => i), 20);
    expect(pages.map((page) => page.length)).toEqual([20, 5]);
    expect(chunk([], 20)).toEqual([]);
    expect(stopRange(pages[0]!)).toBe("0-19");
    expect(stopRange(pages[1]!)).toBe("20-24");
    expect(stopRange([3])).toBe("3");
    expect(stopRange([3, 3])).toBe("3");
  });

  it("sheetLabel adds the step only for a stop with steps and the language only for a deck with languages (AC-SHEET-3)", () => {
    const info = { kind: "frame", frame: "intro", steps: 3 } as const;
    expect(sheetLabel({ stop: 7, step: 2 }, info, "ja")).toBe("#7 intro step 2/3 ja");
    expect(sheetLabel({ stop: 7, step: 0 }, { ...info, steps: 0 }, "")).toBe("#7 intro");
    expect(sheetLabel({ stop: 4, step: 0 }, { kind: "overview", steps: 0 }, "en")).toBe("#4 overview en");
  });

  it("sheetLabel takes the number from the position, and treats a non-string frame as overview", () => {
    const hostile = { kind: "frame", frame: 42 as unknown as string, steps: 0 } as const;
    expect(sheetLabel({ stop: 2, step: 0 }, { ...hostile, index: 99 } as typeof hostile, "")).toBe("#2 overview");
  });

  it("truncateLabel cuts a long frame id to 24 code points without splitting a surrogate pair (AC-SHEET-5)", () => {
    const long = truncateLabel("x".repeat(200), 24);
    expect(Array.from(long)).toHaveLength(24);
    expect(long.endsWith("…")).toBe(true);
    expect(long.slice(0, 23)).toBe("x".repeat(23));
    expect(truncateLabel("short", 24)).toBe("short");
    expect(truncateLabel("x".repeat(24), 24)).toBe("x".repeat(24));
    const emoji = truncateLabel("😀".repeat(30), 24);
    expect(Array.from(emoji)).toHaveLength(24);
    expect(emoji).toBe(`${"😀".repeat(23)}…`);
  });
});

describe("anyShown", () => {
  it("AC-CAP-3 anyShown stops waiting for a page that never answers", async () => {
    const session = {
      language: "ja",
      stateTimeoutMs: 50,
      page: { evaluate: () => new Promise<never>(() => {}) },
    } as unknown as CaptureSession;
    const error = await anyShown(session, { stop: 4, step: 1 }, ["bang-chart"]).catch((e) => e);
    expect(error).toBeInstanceOf(CliError);
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe("[ja] stop 4 step 1 did not finish rendering within 50ms (the runtime may be hung)");
  });
});
