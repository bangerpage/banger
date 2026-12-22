import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LIMITS } from "./agent.js";
import { compareSets, loadResultSet, renderComparison } from "./compare.js";
import { EvalError } from "./errors.js";
import type { RunResult } from "./result.js";

let seq = 0;
function run(over: Partial<RunResult> & { warningsDeduped?: number } = {}): RunResult {
  const { warningsDeduped = 0, ...rest } = over;
  return {
    schema: 1,
    runId: `x/${++seq}`,
    label: "x",
    task: "nested-chapters",
    k: seq,
    model: "claude-sonnet-5-5",
    modelRequested: "sonnet",
    cliVersion: "0.3.1-rc.1",
    graderCliVersion: "0.3.1-rc.2",
    skillVersion: "0.3.1-rc.1",
    runtimeVersion: "0.3.1-rc.1",
    skillSource: "bundled",
    taskHash: "th",
    promptHash: "ph",
    limits: LIMITS,
    skillRuntime: null,
    visible: { skills: ["a"], mcpServers: [], tools: ["Bash"] },
    claudeCodeVersion: "2.1.332",
    auth: "none",
    startedAt: "",
    durationSec: 10,
    cost: { usd: 1, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheCreationTokens: null },
    agent: { exitCode: 0, timedOut: false, terminalReason: null, isError: false, subtype: "success", limitHit: null, stderrTail: "", outputLimit: null },
    deckOutcome: "ok",
    checkError: null,
    check: { ok: true, stops: 8, warnings: warningsDeduped, warningsDeduped, failed: 0, notes: 0, warningTexts: [], diagnostics: { warning: 0, info: 0, byCode: {}, minSeenPx: null } },
    snap: { exitCode: 0, files: 1 },
    expectations: { stopsAtLeast: true, missingText: [], nestedFrames: true },
    process: { internalReads: 0, internalReadTargets: [], checkRuns: 2, checkFails: 0, snapRuns: 1, deckEdits: 1, toolErrors: 0, turns: 10, forbiddenAttempts: 0, unexpectedDenials: 0 },
    selfReport: { found: true, worked: { chars: 1, text: "x" }, investigated: { chars: 0, text: "" }, beyond: { chars: 0, text: "" }, mismatch: [] },
    valid: true,
    invalidReasons: [],
    leftoverProcesses: false,
    ...rest,
  };
}
const set = (values: number[], over: Partial<RunResult> = {}) => values.map((v) => run({ warningsDeduped: v, ...over }));
const row = (cmp: ReturnType<typeof compareSets>, key = "warningsDeduped") => cmp.tasks[0]!.rows.find((r) => r.key === key)!;
const force = { force: false };

describe("features used", () => {
  it("counts the runs that used each feature, leaving out results saved without the list", () => {
    const a = [run({ uses: ["bang-bubble"] }), run({ uses: [] }), run()];
    const cmp = compareSets(a, [run({ uses: ["bang-bubble", "bang-chart"] })], force);
    expect(cmp.tasks[0]!.uses).toEqual([
      { feature: "bang-bubble", a: "1/2", b: "1/1" },
      { feature: "bang-chart", a: "0/2", b: "1/1" },
    ]);
    expect(renderComparison(cmp, { a: "A", b: "B" })).toMatch(/uses bang-chart\s+A: 0\/2\s+B: 1\/1/);
  });
});

describe("verdicts", () => {
  it("calls only ranges that do not overlap a change, and prints the mark", () => {
    const cmp = compareSets(set([0, 1, 1]), set([4, 5, 6]), force);
    expect(row(cmp)).toMatchObject({ verdict: "B higher", a: { median: 1, min: 0, max: 1, n: 3 }, b: { median: 5 } });
    expect(row(compareSets(set([4, 5, 6]), set([0, 1, 1]), force)).verdict).toBe("B lower");
    expect(renderComparison(cmp, { a: "A", b: "B" })).toMatch(/warningsDeduped\s+A: 1 \[0-1\] \(n=3\)\s+B: 5 \[4-6\] \(n=3\)\s+B higher changed/);
  });

  it("does not call overlapping or touching ranges", () => {
    expect(row(compareSets(set([0, 2, 3]), set([2, 4, 5]), force)).verdict).toBe("no clear change");
    expect(row(compareSets(set([0, 1, 2]), set([2, 3, 4]), force)).verdict).toBe("no clear change");
    expect(renderComparison(compareSets(set([0, 1, 2]), set([2, 3, 4]), force), { a: "A", b: "B" })).not.toContain("changed");
  });

  it("says n<3 when a side has fewer than three valid runs, and leaves invalid runs out with their reasons", () => {
    const withInvalid = [...set([0, 1]), run({ valid: false, invalidReasons: ["agent-timeout"] })];
    const cmp = compareSets(withInvalid, set([8, 9, 9]), force);
    expect(row(cmp).verdict).toBe("n<3");
    expect(cmp.tasks[0]!.invalidA).toEqual({ "agent-timeout": 1 });
    expect(renderComparison(cmp, { a: "A", b: "B" })).toContain("agent-timeout x1");
  });

  it("keeps no-deck and unrenderable runs in the counts and out of the check metrics", () => {
    const a = [...set([0, 0]), run({ deckOutcome: "unrenderable", check: null, expectations: null }), run({ deckOutcome: "no-deck", check: null, expectations: null })];
    const b = set([0, 0, 0]);
    const cmp = compareSets(a, b, force);
    expect(cmp.tasks[0]!.deckOutcomeA).toEqual({ ok: 2, "no-deck": 1, unrenderable: 1, n: 4, expectationsMet: 2 });
    expect(row(cmp).a?.n).toBe(2);
    expect(row(cmp, "turns").a?.n).toBe(4);
    const text = renderComparison(cmp, { a: "A", b: "B" });
    expect(text).toMatch(/unrenderable\s+A: 1\/4\s+B: 0\/3/);
    expect(text).toMatch(/expectations met\s+A: 2\/4\s+B: 3\/3/);
  });

  it("counts a flat deck as not meeting the expectations", () => {
    const flat = run({ expectations: { stopsAtLeast: true, missingText: [], nestedFrames: false } });
    expect(compareSets([flat, ...set([0, 0])], set([0, 0, 0]), force).tasks[0]!.deckOutcomeA.expectationsMet).toBe(2);
  });
});

describe("refusals and marks", () => {
  const A = () => set([0, 1, 1]);
  it.each([
    ["model", { model: "claude-opus-5" }],
    ["graderCliVersion", { graderCliVersion: "0.3.0" }],
    ["visible skills", { visible: { skills: ["a", "b"], mcpServers: [], tools: ["Bash"] } }],
    ["visible mcpServers", { visible: { skills: ["a"], mcpServers: ["claude.ai"], tools: ["Bash"] } }],
    ["visible tools", { visible: { skills: ["a"], mcpServers: [], tools: ["Bash", "Read"] } }],
  ] as [string, Partial<RunResult>][])("stops when %s differs, and goes on with --force", (name, over) => {
    const cmp = compareSets(A(), set([4, 5, 6], over), force);
    expect(cmp.refusals.join("\n")).toContain(name);
    const forced = compareSets(A(), set([4, 5, 6], over), { force: true });
    expect(forced.refusals).toEqual([]);
    expect(forced.notices.some((n) => n.startsWith("forced:") && n.includes(name))).toBe(true);
    expect(forced.tasks).toHaveLength(1);
  });

  it("stops when a value is mixed within one side", () => {
    const mixed = [...set([0, 1]), run({ graderCliVersion: "0.3.0" })];
    expect(compareSets(mixed, A(), force).refusals.join("\n")).toContain("graderCliVersion is mixed within A");
  });

  it("ignores runs that never reached the agent when looking for differences", () => {
    const early = run({ model: "", visible: { skills: [], mcpServers: [], tools: [] }, valid: false, invalidReasons: ["hook-selftest-failed"], graderCliVersion: "0.3.1-rc.2" });
    const cmp = compareSets([...A(), early], set([4, 5, 6]), force);
    expect(cmp.refusals).toEqual([]);
    expect(cmp.tasks[0]!.invalidA).toEqual({ "hook-selftest-failed": 1 });
    expect(() => compareSets([early], A(), force)).toThrow(EvalError);
  });

  it("marks builder version, task, prompt, limits and claude version differences without stopping", () => {
    const B = set([4, 5, 6], { cliVersion: "0.3.1-rc.2", taskHash: "t2", promptHash: "p2", claudeCodeVersion: "2.2.0", limits: { ...LIMITS, maxTurns: 50 } as unknown as typeof LIMITS });
    const cmp = compareSets(A(), B, force);
    expect(cmp.refusals).toEqual([]);
    expect(cmp.marks).toHaveLength(5);
    expect(cmp.marks[0]).toBe("cliVersion (builder): A: 0.3.1-rc.1 / B: 0.3.1-rc.2");
    expect(row(cmp).verdict).toBe("B higher");
    expect(renderComparison(cmp, { a: "A", b: "B" }).split("\n").filter((l) => l.startsWith("mark:"))).toHaveLength(5);
  });

  it("notes a task that only one side has", () => {
    const cmp = compareSets(A(), [...set([4, 5, 6]), ...set([1, 1, 1], { task: "beyond-frame" })], force);
    expect(cmp.notices).toContain("task beyond-frame has runs only in B; not compared");
    expect(cmp.tasks.map((t) => t.task)).toEqual(["nested-chapters"]);
  });
});

describe("the output-limit and process-leftover reasons", () => {
  it("counts the new invalid reasons like any other", () => {
    const bad = [run({ valid: false, invalidReasons: ["output-limit"] }), run({ valid: false, invalidReasons: ["process-leftover", "output-limit"], leftoverProcesses: true }), run()];
    const cmp = compareSets(bad, set([0, 0, 0]), force);
    expect(cmp.tasks[0]!.invalidA).toEqual({ "output-limit": 2, "process-leftover": 1 });
  });
});

describe("loadResultSet", () => {
  it("reads only finished runs and rejects another schema", () => {
    const dir = mkdtempSync(join(tmpdir(), "eval-compare-"));
    try {
      mkdirSync(join(dir, "L/t-1"), { recursive: true });
      mkdirSync(join(dir, "L/t-2"));
      mkdirSync(join(dir, "L/.t-3.partial"));
      writeFileSync(join(dir, "L/t-1/result.json"), JSON.stringify(run()));
      expect(loadResultSet(dir, "L")).toHaveLength(1);
      expect(loadResultSet(dir, "missing")).toEqual([]);
      writeFileSync(join(dir, "L/t-2/result.json"), JSON.stringify({ ...run(), schema: 2 }));
      expect(() => loadResultSet(dir, "L")).toThrow(EvalError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a result.json written before outputLimit and leftoverProcesses existed", () => {
    const dir = mkdtempSync(join(tmpdir(), "eval-compare-"));
    try {
      mkdirSync(join(dir, "L/t-1"), { recursive: true });
      const old = run() as unknown as Record<string, unknown>;
      delete old.leftoverProcesses;
      delete (old.agent as Record<string, unknown>).outputLimit;
      writeFileSync(join(dir, "L/t-1/result.json"), JSON.stringify(old));
      expect(loadResultSet(dir, "L")).toHaveLength(1);
      expect(compareSets(loadResultSet(dir, "L"), set([0]), force).tasks).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
