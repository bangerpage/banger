import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultOnWarning } from "./capture.js";
import { printable } from "./errors.js";

afterEach(() => vi.restoreAllMocks());

describe("printable", () => {
  it("spells out control and bidi characters and leaves tabs, line feeds and other text alone", () => {
    expect(printable("a\x1b[2K\rb\x07\x7f\x9b \u202e\u2066")).toBe("a\\x1b[2K\\x0db\\x07\\x7f\\x9b \\u202e\\u2066");
    expect(printable("one\n\ttwo ドラフト 🎉")).toBe("one\n\ttwo ドラフト 🎉");
  });

  it("is applied to a capture warning", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    defaultOnWarning("chart: \x1b]52;c;aGk=\x07");
    expect(write).toHaveBeenCalledWith("warning: chart: \\x1b]52;c;aGk=\\x07\n");
  });
});
