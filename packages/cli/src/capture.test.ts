import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkPageReport,
  expandStates,
  MAX_STATES,
  pageQuery,
  parseStopFile,
  stopFileName,
  withCapture,
  withStateDeadline,
} from "./capture.js";
import type { ReadyReport } from "./core-package.js";
import { CliError } from "./errors.js";

const path = [{ steps: 0 }, { steps: 2 }];

describe("capture", () => {
  it("checkPageReport passes what the runtime reports", () => {
    const report = { path: [{ steps: 0 }, { steps: 3 }], languages: ["ja", "en-US"], language: "ja" };
    expect(checkPageReport(report)).toEqual(report);
    expect(checkPageReport({ ...report, languages: [], language: "" }).language).toBe("");
  });

  it("checkPageReport rejects languages that would leave the output folder, and unbounded step counts", () => {
    const ok = { path: [{ steps: 0 }], languages: ["en"], language: "en" };
    for (const bad of [
      { ...ok, languages: ["en", "x/../../../tmp/report"] },
      { ...ok, language: "../evil" },
      { ...ok, languages: "en" },
      { ...ok, path: [{ steps: 1e9 }] },
      { ...ok, path: [{ steps: -1 }] },
      { ...ok, path: [{ steps: 1.5 }] },
      { ...ok, path: null },
    ]) {
      expect(() => checkPageReport(bad), JSON.stringify(bad)).toThrow(CliError);
    }
  });

  it("checkPageReport rejects a deck without stops and says where they go", () => {
    expect(() => checkPageReport({ path: [], languages: [], language: "" })).toThrow(
      expect.objectContaining({ exitCode: 1, message: expect.stringContaining("<bang-stop> elements inside a <bang-path>") }),
    );
  });

  it("expandStates", () => {
    expect(expandStates(path, "last")).toEqual([
      { stop: 0, step: 0 },
      { stop: 1, step: 2 },
    ]);
    expect(expandStates(path, "all")).toEqual([
      { stop: 0, step: 0 },
      { stop: 1, step: 0 },
      { stop: 1, step: 1 },
      { stop: 1, step: 2 },
    ]);
    expect(expandStates(path, "all", { stop: 1, step: 1 })).toEqual([{ stop: 1, step: 1 }]);
  });

  it("pageQuery", () => {
    expect(pageQuery()).toBe("mode=export");
    expect(pageQuery("en")).toBe("mode=export&lang=en");
    expect(pageQuery("zh-TW")).toBe("mode=export&lang=zh-TW");
  });

  it("stopFileName", () => {
    expect(stopFileName(3, 12)).toBe("stop-003-step-012.png");
  });

  it("AC-CAP-9 stopFileName and parseStopFile round-trip from 0 to 10000", () => {
    for (const stop of [0, 1, 999, 1000, 9999, 10000]) {
      for (const step of [0, 1, 999, 1000, 9999, 10000]) {
        expect(parseStopFile(stopFileName(stop, step))).toEqual({ stop, step });
      }
    }
    expect(stopFileName(1000, 1)).toBe("stop-1000-step-001.png");
    expect(parseStopFile("stop-001-step-1000.png")).toEqual({ stop: 1, step: 1000 });
    expect(parseStopFile("stop-1000-step-001.png")).toEqual({ stop: 1000, step: 1 });
  });

  it("AC-CAP-10 names that do not round-trip are not stop files", () => {
    for (const name of [
      "stop-0001-step-001.png",
      "stop-1-step-1.png",
      "stop-001-step-001.png.bak",
      "stop-001-step-001.jpg",
      "sub/stop-001-step-001.png",
      "stop-001-step-0001.png",
    ]) {
      expect(parseStopFile(name), name).toBeNull();
    }
  });

  it("AC-CAP-6 checkPageReport rejects more than MAX_STATES stops plus steps and accepts exactly that many", () => {
    const report = (path: Array<{ steps: number }>) => ({ path, languages: [], language: "" });
    expect(() => checkPageReport(report(Array.from({ length: MAX_STATES }, () => ({ steps: 0 }))))).not.toThrow();
    const over = Array.from({ length: MAX_STATES }, () => ({ steps: 0 }));
    over[0] = { steps: 1 };
    expect(() => checkPageReport(report(over))).toThrow(/10001 states.*at most 10000/);
    expect(() => checkPageReport(report([{ steps: 1000 }, { steps: 1000 }]))).not.toThrow();
    const nine = Array.from({ length: 9 }, () => ({ steps: 1000 }));
    expect(() => checkPageReport(report([...nine, { steps: 990 }]))).not.toThrow();
    expect(() => checkPageReport(report([...nine, { steps: 991 }]))).toThrow(CliError);
  });
});

describe("withStateDeadline", () => {
  const ctx = { language: "ja", stateTimeoutMs: 30 };

  it("AC-CAP-2 clears its timer after success and failure, wraps TimeoutError and passes other errors through", async () => {
    vi.useFakeTimers();
    try {
      await expect(withStateDeadline(ctx, { stop: 0, step: 0 }, async () => 5)).resolves.toBe(5);
      await expect(
        withStateDeadline(ctx, { stop: 0, step: 0 }, async () => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      const timeout = Object.assign(new Error("Timeout 30ms exceeded"), { name: "TimeoutError" });
      await expect(
        withStateDeadline(ctx, { stop: 2, step: 1 }, async () => {
          throw timeout;
        }),
      ).rejects.toMatchObject({
        exitCode: 1,
        message: "[ja] stop 2 step 1 did not finish rendering within 30ms (the runtime may be hung)",
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("AC-CAP-1 a work that never settles ends in CliError(1) naming the language, stop, step and deadline", async () => {
    const error = await withStateDeadline(ctx, { stop: 12, step: 2 }, () => new Promise<never>(() => {})).catch((e) => e);
    expect(error).toBeInstanceOf(CliError);
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe("[ja] stop 12 step 2 did not finish rendering within 30ms (the runtime may be hung)");
    const plain = await withStateDeadline({ language: "", stateTimeoutMs: 10 }, { stop: 0, step: 0 }, () => new Promise<never>(() => {})).catch((e) => e);
    expect(plain.message).toMatch(/^stop 0 step 0 did not finish/);
  });
});

interface FakePageOptions {
  /** Which `evaluate` call (1-based) never settles; 0 for none. */
  hangEvaluateAt?: number;
  hangTitle?: boolean;
  report?: ReadyReport;
}

function fakeLaunchers(opts: FakePageOptions = {}) {
  let calls = 0;
  const close = vi.fn(async () => {});
  const page = {
    on: () => {},
    goto: async () => {},
    waitForFunction: async () => {},
    setDefaultTimeout: vi.fn(),
    title: () => (opts.hangTitle ? new Promise<never>(() => {}) : Promise.resolve("deck")),
    evaluate: vi.fn(async () => {
      calls++;
      if (calls === opts.hangEvaluateAt) return new Promise<never>(() => {});
      if (calls === 1) return true;
      if (calls === 2) return [{ steps: 0 }];
      if (calls === 3) return { languages: [], language: "" };
      return opts.report ?? { ok: true, failed: [], warnings: [] };
    }),
  };
  const browser = { newContext: async () => ({ newPage: async () => page }), close };
  const launch = async () => browser as unknown as Browser;
  return { launchers: { chrome: launch, chromium: launch }, close, page };
}

describe("withCapture", () => {
  let dir = "";
  let deck = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "banger-capture-"));
    deck = join(dir, "deck.html");
    await writeFile(deck, "<!doctype html><bang-root></bang-root>");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("AC-CAP-1 goto that never settles ends in CliError(1) and AC-CAP-4 closes the browser once", async () => {
    const fake = fakeLaunchers({ hangEvaluateAt: 4 });
    const error = await withCapture(deck, { launchers: fake.launchers, stateTimeoutMs: 50, onWarning: () => {} }, (session) =>
      session.goto({ stop: 0, step: 0 }),
    ).catch((e) => e);
    expect(error).toBeInstanceOf(CliError);
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe("stop 0 step 0 did not finish rendering within 50ms (the runtime may be hung)");
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect(fake.page.setDefaultTimeout).toHaveBeenCalledWith(50);
  });

  it("AC-CAP-3 an evaluate right after load that never settles ends in CliError(1)", async () => {
    for (const hangEvaluateAt of [1, 2, 3]) {
      const fake = fakeLaunchers({ hangEvaluateAt });
      const error = await withCapture(deck, { launchers: fake.launchers, stateTimeoutMs: 50, onWarning: () => {} }, async () => 1).catch((e) => e);
      expect(error, String(hangEvaluateAt)).toBeInstanceOf(CliError);
      expect(error.message).toMatch(/the page did not respond within 50ms while loading the deck/);
      expect(fake.close).toHaveBeenCalledTimes(1);
    }
  });

  it("AC-CAP-3 a page.title that never settles ends in CliError(1)", async () => {
    const fake = fakeLaunchers({ hangTitle: true });
    const error = await withCapture(deck, { launchers: fake.launchers, stateTimeoutMs: 50, onWarning: () => {} }, async () => 1).catch((e) => e);
    expect(error).toBeInstanceOf(CliError);
    expect(error.message).toMatch(/while loading the deck/);
  });

  it("AC-CAP-20 sends the notes of a report to onNote, the rest to onWarning, and classifies by wording only without notes", async () => {
    const run = async (report: ReadyReport, onNote: boolean) => {
      const fake = fakeLaunchers({ report });
      const notes: string[] = [];
      const warnings: string[] = [];
      await withCapture(
        deck,
        { launchers: fake.launchers, onWarning: (m) => warnings.push(m), ...(onNote ? { onNote: (m: string) => notes.push(m) } : {}) },
        (session) => session.goto({ stop: 0, step: 0 }),
      );
      return { notes, warnings };
    };
    const base = { ok: true, failed: [] as ReadyReport["failed"] };
    expect(await run({ ...base, warnings: ["a reworded font message", "fonts timed out"], notes: ["a reworded font message"] }, true)).toEqual({
      notes: ["a reworded font message"],
      warnings: ["fonts timed out"],
    });
    expect(await run({ ...base, warnings: ["fonts timed out", "other"] }, true)).toEqual({ notes: ["fonts timed out"], warnings: ["other"] });
    expect(await run({ ...base, warnings: ["fonts timed out", "other"], notes: [] }, true)).toEqual({ notes: [], warnings: ["fonts timed out", "other"] });
    expect(await run({ ...base, warnings: ["fonts timed out", "other"], notes: ["fonts timed out"] }, false)).toEqual({
      notes: [],
      warnings: ["fonts timed out", "other"],
    });
  });
});
