import { describe, expect, it } from "vitest";
import type { AgentOutput } from "./agent.js";
import type { SelfReport } from "./draft.js";
import {
  buildResult,
  dedupeWarnings,
  expectationsFor,
  expectationsMet,
  judgeDeckOutcome,
  judgeValidity,
  selfReportMismatch,
  summarizeCheck,
  usesOf,
  type CheckJson,
} from "./result.js";
import type { LoadedTask, TaskDef } from "./task.js";
import type { ProcessMetrics, TranscriptFacts } from "./transcript.js";

const metrics = (over: Partial<ProcessMetrics> = {}): ProcessMetrics => ({
  internalReads: 0,
  internalReadTargets: [],
  checkRuns: 0,
  checkFails: 0,
  snapRuns: 0,
  deckEdits: 0,
  toolErrors: 0,
  turns: 3,
  forbiddenAttempts: 0,
  unexpectedDenials: 0,
  ...over,
});
const resultOf = (subtype: string, isError = false): TranscriptFacts["result"] => ({
  subtype,
  isError,
  terminalReason: null,
  numTurns: 3,
  totalCostUsd: 0.1,
  usage: { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 },
  permissionDenialIds: [],
});
const facts = (over: Partial<TranscriptFacts> = {}): TranscriptFacts => ({
  init: { model: "claude-sonnet-5-5", claudeCodeVersion: "2.1.332", apiKeySource: "none", skills: ["b", "a"], mcpServers: [], tools: ["Read"] },
  result: resultOf("success"),
  bangerVersionOutputs: [],
  unparsedLines: 0,
  assistantLines: 3,
  ...over,
});
const agent = (over: Partial<AgentOutput> = {}): AgentOutput => ({ stderr: "", exitCode: 0, timedOut: false, aborted: false, durationSec: 12, outputLimit: null, leftoverProcesses: false, ...over });
const validity = (over: Partial<Parameters<typeof judgeValidity>[0]> = {}) =>
  judgeValidity({ agent: agent(), facts: facts(), extraInvalid: [], cliVersion: "0.3.1-rc.1", metrics: metrics(), ...over });

describe("output limit", () => {
  it("is its own reason and does not also read as agent-failed", () => {
    const v = validity({ agent: agent({ outputLimit: { limitBytes: 10, droppedBytes: 5 } }), facts: facts({ result: null }) });
    expect(v.invalidReasons).toEqual(["output-limit"]);
  });

  it("does not parse a check output that was cut off", () => {
    const check = { exitCode: 0, timedOut: false, stdout: JSON.stringify({ warnings: [], failed: [] }), stderr: "", outputLimited: true };
    expect(judgeDeckOutcome({ deckFound: true, check })).toMatchObject({ deckOutcome: null, invalidReason: "check-failed", detail: "check output exceeded the limit" });
  });
});

describe("check summary", () => {
  const json: CheckJson = {
    ok: false,
    stops: 5,
    warnings: ["a", "a", "b"],
    failed: ["f"],
    notes: ["font"],
    diagnostics: [
      { code: "seen-size", severity: "warning", measured: { seenPx: 6 } },
      { code: "seen-size", severity: "info", measured: { seenPx: 9 } },
      { code: "seen-size", severity: "info", measured: { seenPx: 12 } },
      { code: "too-many-children", severity: "info" },
    ],
  };

  it("counts raw and deduplicated warnings and not notes", () => {
    expect(dedupeWarnings(["x", "y", "x"])).toEqual(["x", "y"]);
    expect(summarizeCheck(json)).toMatchObject({ warnings: 3, warningsDeduped: 2, failed: 1, notes: 1, warningTexts: ["a", "b"] });
  });

  it("aggregates diagnostics, and an empty list to zeros", () => {
    expect(summarizeCheck(json).diagnostics).toEqual({ warning: 1, info: 3, byCode: { "seen-size": 3, "too-many-children": 1 }, minSeenPx: 6 });
    expect(summarizeCheck({ ...json, diagnostics: undefined }).diagnostics).toEqual({ warning: 0, info: 0, byCode: {}, minSeenPx: null });
  });
});

describe("judgeDeckOutcome", () => {
  const ok = JSON.stringify({ ok: true, stops: 1, warnings: [], failed: [], notes: [] });
  const check = (over: Partial<{ exitCode: number | null; timedOut: boolean; stdout: string; stderr: string }>) => ({
    deckFound: true,
    check: { exitCode: 0, timedOut: false, stdout: "", stderr: "", ...over },
  });
  const outcome = (input: Parameters<typeof judgeDeckOutcome>[0]) => {
    const r = judgeDeckOutcome(input);
    return r.invalidReason ?? r.deckOutcome;
  };

  it("separates the deck's faults from the harness's", () => {
    expect(outcome({ deckFound: false, check: null })).toBe("no-deck");
    expect(outcome(check({ stdout: ok }))).toBe("ok");
    expect(outcome(check({ exitCode: 1, stdout: ok }))).toBe("ok");
    expect(outcome(check({ exitCode: 1, stderr: "banger: the deck has no <bang-root> element\n" }))).toBe("unrenderable");
    const sandbox = "note: BANGER_NO_SANDBOX=1: the browser runs without its sandbox\nbanger: the runtime script did not load (bang-root was not defined within 15000ms). Check the <script type=\"module\" src> URL of the runtime.\n";
    expect(outcome(check({ exitCode: 1, stderr: sandbox }))).toBe("unrenderable");
    expect(judgeDeckOutcome(check({ exitCode: 1, stderr: sandbox })).detail).toMatch(/^banger: the runtime script did not load/);
  });

  it("calls a failed request of the pinned runtime without a status a network failure", () => {
    const base = (failed: string) =>
      `banger: the runtime script did not load (bang-root was not defined within 15000ms). Failed requests: ${failed}. Check the <script type="module" src> URL of the runtime.\n`;
    const url = "https://cdn.jsdelivr.net/npm/@bangerpage/core@0.3.1-rc.1/dist/index.js";
    expect(outcome(check({ exitCode: 1, stderr: base(url) }))).toBe("check-failed");
    expect(outcome(check({ exitCode: 1, stderr: base(`${url} (404)`) }))).toBe("unrenderable");
  });

  it("makes everything else check-failed", () => {
    expect(outcome(check({ exitCode: 1, stderr: "Error: boom\n    at x (y.js:1:1)\n" }))).toBe("check-failed");
    expect(outcome(check({ exitCode: 2, stderr: "banger: no browser" }))).toBe("check-failed");
    expect(outcome(check({ exitCode: 0, stdout: "not json" }))).toBe("check-failed");
    expect(outcome(check({ timedOut: true, exitCode: null }))).toBe("check-failed");
    expect(outcome(check({ exitCode: null }))).toBe("check-failed");
    expect(judgeDeckOutcome(check({ exitCode: 1, stderr: "Error: boom\nat x" })).deckOutcome).toBeNull();
  });
});

describe("judgeValidity", () => {
  it("keeps an AI's failure valid and invalidates harness failures and forbidden attempts", () => {
    expect(validity().valid).toBe(true);
    expect(validity({ metrics: metrics({ forbiddenAttempts: 1 }) }).invalidReasons).toEqual(["forbidden-attempt"]);
    expect(validity({ metrics: metrics({ unexpectedDenials: 1 }) }).invalidReasons).toEqual(["unexpected-denial"]);
    expect(validity({ extraInvalid: ["snap-failed", "check-failed"] }).invalidReasons).toEqual(["snap-failed", "check-failed"]);
  });

  it("reads the limit subtypes as measurements, anything else as a failure", () => {
    expect(validity({ facts: facts({ result: resultOf("error_max_turns", true) }) })).toMatchObject({ valid: true, limitHit: "turns" });
    expect(validity({ facts: facts({ result: resultOf("error_max_budget_usd", true) }) })).toMatchObject({ valid: true, limitHit: "budget" });
    expect(validity({ facts: facts({ result: resultOf("error_during_execution", true) }) }).invalidReasons).toEqual(["agent-failed"]);
    expect(validity({ facts: facts({ result: null }) }).invalidReasons).toEqual(["agent-failed"]);
    expect(validity({ agent: agent({ timedOut: true }), facts: facts({ result: null }) }).invalidReasons).toEqual(["agent-timeout"]);
  });

  it("compares banger --version output with the installed version as a word", () => {
    const outputs = (...o: string[]) => validity({ facts: facts({ bangerVersionOutputs: o }) });
    expect(outputs("0.3.1-rc.1").valid).toBe(true);
    expect(outputs("banger 0.3.1-rc.1").valid).toBe(true);
    expect(outputs("0.3.0").invalidReasons).toEqual(["cli-mismatch"]);
    expect(outputs("0.3.1-rc.1", "0.3.1-rc.10").invalidReasons).toEqual(["cli-mismatch"]);
  });
});

describe("usesOf", () => {
  it("lists content components and notable attributes once, without structure or comments", () => {
    const deck = `<bang-frame><!-- <bang-chart> --><bang-title size="3xl">a</bang-title><bang-title size="xl">b</bang-title>
      <bang-bubble data-step="1" data-effect="pop"><bang-text>c</bang-text></bang-bubble></bang-frame>`;
    expect(usesOf(deck)).toEqual(["bang-bubble", "bang-title", "data-effect", "data-step", "size=3xl"]);
    expect(usesOf("")).toEqual([]);
  });
});

describe("selfReportMismatch and expectationsFor", () => {
  const section = (chars: number) => ({ chars, text: "x".repeat(chars) });
  const report = (found: boolean, investigated: number): SelfReport => ({ found, worked: section(1), investigated: section(investigated), beyond: section(0) });

  it("flags only the two mismatches", () => {
    expect(selfReportMismatch(report(true, 0), metrics({ internalReads: 2 }))).toEqual(["read-internals-but-investigated-empty"]);
    expect(selfReportMismatch(report(false, 0), metrics())).toEqual(["no-draft"]);
    expect(selfReportMismatch(report(true, 3), metrics({ internalReads: 2 }))).toEqual([]);
  });

  const def = (nested?: boolean): TaskDef => ({
    id: "t",
    title: "t",
    prompt: "p",
    copy: [],
    expect: { minStops: 2, mustInclude: ["朝会"], ...(nested === undefined ? {} : { nestedFrames: nested }) },
  });
  const nestedDeck = "<bang-frame><bang-frame>朝会</bang-frame></bang-frame>";
  const flatDeck = "<bang-frame>朝会</bang-frame><bang-frame>朝会</bang-frame>";

  it("sees a flat deck as missing the nesting even when everything else is met", () => {
    expect(expectationsFor(def(true), nestedDeck, 3)).toEqual({ stopsAtLeast: true, missingText: [], nestedFrames: true });
    const flat = expectationsFor(def(true), flatDeck, 8);
    expect(flat).toEqual({ stopsAtLeast: true, missingText: [], nestedFrames: false });
    expect(expectationsMet(flat)).toBe(false);
    expect(expectationsFor(def(), flatDeck, 8)?.nestedFrames).toBeNull();
    expect(expectationsMet(expectationsFor(def(), flatDeck, 8))).toBe(true);
    expect(expectationsFor(def(), "", 1)).toEqual({ stopsAtLeast: false, missingText: ["朝会"], nestedFrames: null });
    expect(expectationsFor(def(), null, null)).toBeNull();
  });
});

describe("buildResult", () => {
  const task: LoadedTask = { dir: "/t", def: { id: "nested-chapters", title: "t", prompt: "p", copy: [], expect: { minStops: 1, mustInclude: [] } } };
  const base = () => ({
    label: "L",
    task,
    k: 2,
    opts: { task: undefined, n: 3, cli: "next", graderCli: undefined, skill: undefined, model: "sonnet", label: "L" },
    cliResolved: "0.3.1-rc.1",
    graderVersion: "0.3.1-rc.2",
    runDir: null,
    promptHash: "ph",
    taskHash: "th",
    startedAt: "2026-11-30T00:00:00.000Z",
    agent: agent(),
    facts: facts(),
    metrics: metrics(),
    deck: judgeDeckOutcome({ deckFound: false, check: null }),
    check: null,
    snap: null,
    selfReport: null,
    expectations: null,
    uses: null,
    validity: validity(),
    extraInvalid: [],
    leftoverProcesses: false,
  });

  it("is written to result.json with leftoverProcesses", () => {
    const limit = { limitBytes: 10, droppedBytes: 5 };
    const r = buildResult({ ...base(), agent: agent({ outputLimit: limit }), leftoverProcesses: true });
    expect(r).toMatchObject({ schema: 1, leftoverProcesses: true, agent: { outputLimit: limit } });
    expect(buildResult(base())).toMatchObject({ leftoverProcesses: false, agent: { outputLimit: null } });
  });

  it("lays out the identifying fields, the sorted visible lists and cost", () => {
    const r = buildResult(base());
    expect(r).toMatchObject({
      schema: 1,
      runId: "L/nested-chapters-2",
      model: "claude-sonnet-5-5",
      modelRequested: "sonnet",
      graderCliVersion: "0.3.1-rc.2",
      claudeCodeVersion: "2.1.332",
      auth: "none",
      deckOutcome: "no-deck",
      checkError: null,
      valid: true,
      durationSec: 12,
      visible: { skills: ["a", "b"], mcpServers: [], tools: ["Read"] },
      cost: { usd: 0.1, inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4 },
    });
    expect(r.selfReport.mismatch).toEqual(["no-draft"]);
  });

  it("fills defaults for a run that never started the agent and keeps the unrenderable line", () => {
    const empty = buildResult({ ...base(), agent: null, facts: null, metrics: null, deck: null, validity: { valid: false, invalidReasons: ["hook-selftest-failed"], limitHit: null } });
    expect(empty).toMatchObject({ model: "", deckOutcome: null, process: { turns: 0 }, visible: { skills: [] }, valid: false });
    const bad = judgeDeckOutcome({ deckFound: true, check: { exitCode: 1, timedOut: false, stdout: "", stderr: "note: x\nbanger: no bang-root\n" } });
    expect(buildResult({ ...base(), deck: bad }).checkError).toBe("banger: no bang-root");
    expect(buildResult({ ...base(), deck: judgeDeckOutcome({ deckFound: false, check: null }) }).checkError).toBeNull();
  });
});
