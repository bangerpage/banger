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

describe("baseCss data-effect", () => {
  it("AC-MOTION-5 poses every effect in the live view only, with individual properties", async () => {
    const { baseCss } = await import("./base-style.js");
    const { EFFECTS } = await import("./attrs.js");
    const poses = baseCss.split("\n").filter((l) => /^bang-root\[data-mode="live"\] \[data-effect=/.test(l));
    expect(poses).toHaveLength(EFFECTS.length);
    for (const effect of EFFECTS) {
      expect(poses.some((l) => l.includes(`[data-effect="${effect}"]`) && /\b(translate|scale):/.test(l))).toBe(true);
    }
    const effectLines = baseCss.split("\n").filter((l) => l.includes("[data-effect"));
    for (const line of effectLines.filter((l) => l.includes("[data-bang-hidden]"))) {
      expect(line.startsWith('bang-root[data-mode="live"] ')).toBe(true);
    }
    expect(baseCss).not.toContain("transform:");
  });

  it("AC-MOTION-8 keeps the existing step transition rule unchanged", async () => {
    const { baseCss } = await import("./base-style.js");
    expect(baseCss).toContain(
      "[data-step], [data-lit], bang-list > li, bang-list > bang-list { transition: opacity var(--bang-duration-fast, 200ms), visibility var(--bang-duration-fast, 200ms); }\n",
    );
  });

  it("AC-A11Y-6 hides not-yet-shown elements with visibility everywhere but export", async () => {
    const { baseCss } = await import("./base-style.js");
    const hiding = baseCss.split("\n").filter((line) => line.includes("visibility: hidden"));
    expect(hiding.length).toBeGreaterThan(0);
    for (const line of hiding) expect(line.startsWith('bang-root:not([data-mode="export"]) ')).toBe(true);
    const transitions = baseCss.split("\n").filter((line) => /\{ transition: opacity/.test(line));
    expect(transitions).toHaveLength(3);
    for (const line of transitions) expect(line).toContain("visibility");
  });
});
