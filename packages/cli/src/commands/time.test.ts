import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CliError } from "../errors.js";
import { parseSlot, runTime } from "./time.js";

describe("parseSlot (AC-TIME-3)", () => {
  it("returns nothing without --slot and a positive number with it", () => {
    expect(parseSlot(undefined)).toBeUndefined();
    expect(parseSlot("30")).toBe(30);
    expect(parseSlot("7.5")).toBe(7.5);
  });
  it.each(["0", "0.0", "-5", "abc", "", "1e3", "5 "])("rejects %j with exit 2", (value) => {
    expect(() => parseSlot(value)).toThrow(CliError);
    try {
      parseSlot(value);
    } catch (error) {
      expect((error as CliError).exitCode).toBe(2);
      expect((error as CliError).message).toContain("invalid --slot");
    }
  });
});

describe("runTime", () => {
  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("AC-TIME-3 reports a bad --slot before it looks for the deck", async () => {
    await expect(runTime(["/nonexistent/deck.html", "--slot", "0"])).rejects.toThrow(/invalid --slot/);
  });
  it("rejects an unknown option and a second file with exit 2", async () => {
    await expect(runTime(["deck.html", "--lang", "ja"])).rejects.toMatchObject({ exitCode: 2 });
    await expect(runTime(["a.html", "b.html"])).rejects.toMatchObject({ exitCode: 2 });
  });
});
