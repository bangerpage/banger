import { describe, expect, it } from "vitest";
import { addDiagnostic, type CheckDiagnostic } from "./check.js";

function diag(over: Partial<CheckDiagnostic> = {}, seenPx?: number): CheckDiagnostic {
  return {
    code: "seen-size",
    severity: "warning",
    message: "m",
    frame: 'frame "p"',
    target: { selector: "bang-title#a" },
    ...(seenPx === undefined ? {} : { measured: { fontPx: 64, scale: seenPx / 64, seenPx, minPx: 24 } }),
    fixes: [],
    stop: { index: 0, kind: "frame", frame: "p" },
    ...over,
  };
}

describe("addDiagnostic", () => {
  it("AC-SEEN-16 keeps the one that reads smallest, at its first position", () => {
    const found = new Map<string, CheckDiagnostic>();
    addDiagnostic(found, diag({ target: { selector: "x" } }, 20));
    addDiagnostic(found, diag({}, 20));
    addDiagnostic(found, diag({}, 10));
    addDiagnostic(found, diag({ stop: { index: 3, kind: "frame" } }, 15));
    const all = [...found.values()];
    expect(all.map((d) => d.target?.selector)).toEqual(["x", "bang-title#a"]);
    expect(all[1].measured?.seenPx).toBe(10);
  });

  it("AC-SEEN-16 keeps a warning and an info with the same code, frame and selector apart, in either order", () => {
    for (const order of [["warning", "info"], ["info", "warning"]] as const) {
      const found = new Map<string, CheckDiagnostic>();
      for (const severity of order) addDiagnostic(found, diag({ severity }, 10));
      expect([...found.values()].map((d) => d.severity)).toEqual([...order]);
    }
  });

  it("AC-SEEN-16 separates languages", () => {
    const found = new Map<string, CheckDiagnostic>();
    addDiagnostic(found, diag({ lang: "en" }, 10));
    addDiagnostic(found, diag({ lang: "ja" }, 10));
    addDiagnostic(found, diag({}, 10));
    expect(found.size).toBe(3);
  });

  it("AC-SEEN-16 keeps the first stop of a diagnostic that has no measurement", () => {
    const found = new Map<string, CheckDiagnostic>();
    addDiagnostic(found, diag({ code: "empty-cells", severity: "info", stop: { index: 1, kind: "frame" } }));
    addDiagnostic(found, diag({ code: "empty-cells", severity: "info", stop: { index: 4, kind: "region" } }));
    expect([...found.values()].map((d) => d.stop.index)).toEqual([1]);
  });
});
