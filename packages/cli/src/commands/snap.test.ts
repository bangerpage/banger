import { describe, expect, it } from "vitest";
import { CliError } from "../errors.js";
import { checkSnapModes } from "./snap.js";

describe("checkSnapModes", () => {
  it.each(["stop", "step", "out", "scale"] as const)("rejects --sheet with --%s (AC-SHEET-4)", (name) => {
    const call = () => checkSnapModes({ sheet: true, [name]: "1" });
    expect(call).toThrow(CliError);
    expect(call).toThrow(`--sheet cannot be used with --${name}`);
    try {
      call();
    } catch (error) {
      expect((error as CliError).exitCode).toBe(2);
    }
  });

  it("passes --sheet alone and the options that do not conflict with it (AC-SHEET-4)", () => {
    expect(() => checkSnapModes({ sheet: true })).not.toThrow();
    expect(() => checkSnapModes({})).not.toThrow();
    const withOthers = { sheet: true, steps: "all", "out-dir": "d", lang: "all" };
    expect(() => checkSnapModes(withOthers)).not.toThrow();
    expect(() => checkSnapModes({ stop: "1", step: "1", out: "a.png", scale: "2" })).not.toThrow();
  });

  it.each(["stop", "step", "out", "scale"] as const)("rejects --diff with --%s (AC-DIFF-10)", (name) => {
    expect(() => checkSnapModes({ diff: "before.html", [name]: "1" })).toThrow(`--diff cannot be used with --${name}`);
  });

  it("rejects --sheet with --diff or --json, --json alone, and an empty --diff (AC-DIFF-10)", () => {
    expect(() => checkSnapModes({ sheet: true, diff: "a.html" })).toThrow("--sheet cannot be used with --diff");
    expect(() => checkSnapModes({ sheet: true, json: true })).toThrow("--sheet cannot be used with --json");
    expect(() => checkSnapModes({ json: true })).toThrow("--json requires --diff");
    expect(() => checkSnapModes({ diff: "" })).toThrow("--diff needs a baseline");
    try {
      checkSnapModes({ json: true });
    } catch (error) {
      expect((error as CliError).exitCode).toBe(2);
    }
  });

  it("passes --diff with --steps, --out-dir, --lang and --json (AC-DIFF-10)", () => {
    const values = { diff: "git:HEAD", json: true, steps: "all", "out-dir": "d", lang: "all" };
    expect(() => checkSnapModes(values)).not.toThrow();
  });
});
