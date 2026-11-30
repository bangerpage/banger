import { afterEach, describe, expect, it, vi } from "vitest";

describe("FADED_OPACITY", () => {
  it("AC-LIT-7 stays at or above the seen-size floor and below 1", async () => {
    const { FADED_OPACITY } = await import("./base-style.js");
    const { MIN_SEEN_OPACITY } = await import("./seen-check.js");
    expect(FADED_OPACITY).toBeGreaterThanOrEqual(MIN_SEEN_OPACITY);
    expect(FADED_OPACITY).toBeLessThan(1);
  });
});

describe("baseCss margin rules", () => {
  it("AC-PEN-16 counts the first child past overlays without raising specificity", async () => {
    const { baseCss } = await import("./base-style.js");
    expect(baseCss).not.toContain("bang-title:first-child");
    expect(baseCss).toContain("nth-child(1 of :where(:not(");
    expect(baseCss).not.toContain("nth-child(1 of :not(");
  });
});

describe("loadFonts", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("gives up within one timeout even when every font promise hangs", async () => {
    const { loadFonts } = await import("./base-style.js");
    vi.useFakeTimers();
    const never = new Promise<never>(() => {});
    vi.stubGlobal("document", { fonts: { load: () => never, ready: never } });
    let warnings: string[] | undefined;
    void loadFonts("x", 1000).then((w) => (warnings = w));
    await vi.advanceTimersByTimeAsync(1100);
    expect(warnings).toEqual(["fonts timed out"]);
  });
});
