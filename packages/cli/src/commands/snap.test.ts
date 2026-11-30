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
});
