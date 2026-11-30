import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentOutput, AgentRunner } from "./agent.js";
import { EvalError } from "./errors.js";
import type { RunOptions } from "./options.js";
import type { RunResult } from "./result.js";
import type { Exec } from "./rundir.js";
import { loadResultSet } from "./compare.js";
import { runEval } from "./runner.js";
import { claudeProjectSlug } from "./slug.js";
import { BANGER_LINE, bashCall, bashResult, DRAFT, GOOD, INIT, lines, makeWorld, ok, RESULT, type Behavior, type World } from "./test-world.js";

let world: World;
const fresh = (env?: NodeJS.ProcessEnv): void => {
  rmSync(world.root, { recursive: true, force: true });
  world = makeWorld(env);
};

const options = (over: Partial<RunOptions> = {}): RunOptions => ({
  task: undefined,
  n: 1,
  cli: "0.3.1-rc.1",
  graderCli: undefined,
  skill: undefined,
  model: "sonnet",
  label: "L",
  ...over,
});

const readResult = (label = "L", id = "t-1"): RunResult => JSON.parse(readFileSync(join(world.pkg, "results", label, id, "result.json"), "utf8"));
const only = async (b: Behavior, agentStdout?: string) => {
  world.behavior = b;
  if (agentStdout !== undefined) {
    const inner = world.deps.agent;
    world.setAgent(async (i) => ({ ...(await inner(i)), stdout: agentStdout }));
  }
  const out = await runEval(options(), world.deps);
  return out.results[0]!;
};

beforeEach(() => {
  world = makeWorld();
});
afterEach(() => rmSync(world.root, { recursive: true, force: true }));

describe("a full run", () => {
  it("creates results/ from nothing and saves every artifact of a valid run", async () => {
    expect(existsSync(join(world.pkg, "results"))).toBe(false);
    const out = await runEval(options(), world.deps);
    expect(out.interrupted).toBe(false);
    const dir = join(world.pkg, "results/L/t-1");
    expect(readdirSync(dir).sort()).toEqual(["deck", "draft.md", "result.json", "snap", "transcript.jsonl"]);
    expect(readdirSync(join(world.pkg, "results/L"))).toEqual(["t-1"]);
    expect(readdirSync(join(dir, "snap"))).toHaveLength(2);
    expect(readFileSync(join(dir, "deck/index.html"), "utf8")).toContain("hello");
    const r = readResult();
    expect(r).toMatchObject({
      valid: true,
      deckOutcome: "ok",
      model: "claude-sonnet-5-5",
      modelRequested: "sonnet",
      cliVersion: "0.3.1-rc.1",
      graderCliVersion: "0.3.1-rc.1",
      auth: "none",
      check: { warnings: 2, warningsDeduped: 1, stops: 8 },
      snap: { exitCode: 0, files: 2 },
      expectations: { stopsAtLeast: true, missingText: [], nestedFrames: null },
      selfReport: { found: true, mismatch: [] },
      process: { turns: 4 },
      cost: { usd: 0.25 },
    });
    expect(r.taskHash).toMatch(/^[0-9a-f]{12}$/);
    expect(r.promptHash).toMatch(/^[0-9a-f]{12}$/);
  });

  it("refuses a second run into the same label", async () => {
    await runEval(options(), world.deps);
    await expect(runEval(options(), world.deps)).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining("label already exists") });
    expect(existsSync(join(world.pkg, "results/L/t-1/result.json"))).toBe(true);
  });

  it("starts the agent in a run dir outside the repo and removes it afterwards", async () => {
    await runEval(options(), world.deps);
    const dir = world.agentCalls[0]!.runDir;
    expect(dir.startsWith(world.repo)).toBe(false);
    expect(existsSync(dir)).toBe(false);
    const builderInstall = world.calls.find((c) => c.command === "npm" && c.args[0] === "install" && !c.cwd.includes("banger-eval-grader-"))!;
    // macOS lists a temp dir as /var/... while the agent is given the /private/var/... real path.
    expect(builderInstall.cwd.replace(/^\/private/, "")).toBe(dir.replace(/^\/private/, ""));
  });

  it("runs only skill install, check and snap, check and snap with the grader and the rest with the builder", async () => {
    await runEval(options({ n: 2, cli: "0.3.1-rc.1", graderCli: "0.3.1-rc.2" }), world.deps);
    const banger = world.calls.filter((c) => c.command === "node" && !c.args[0]!.endsWith("guard.mjs"));
    expect(banger.map((c) => c.args[1]).sort()).toEqual(["check", "check", "skill", "skill", "snap", "snap"]);
    expect(world.calls.some((c) => c.args.includes("feedback"))).toBe(false);
    const graderInstalls = world.calls.filter((c) => c.command === "npm" && c.args[0] === "install" && c.cwd.includes("banger-eval-grader-"));
    expect(graderInstalls).toHaveLength(1);
    expect(graderInstalls[0]!.args.at(-1)).toBe("@bangerpage/cli@0.3.1-rc.2");
    for (const c of banger) {
      const graded = c.args[1] === "check" || c.args[1] === "snap";
      expect(c.args[0]!.includes("banger-eval-grader-"), c.args.join(" ")).toBe(graded);
    }
    const r = readResult("L", "t-2");
    expect(r).toMatchObject({ cliVersion: "0.3.1-rc.1", graderCliVersion: "0.3.1-rc.2" });
    expect(existsSync(world.calls.find((c) => c.cwd.includes("banger-eval-grader-"))!.cwd)).toBe(false);
  });

  it("resolves a dist-tag once and installs that version in every run", async () => {
    const logged: string[] = [];
    world.deps.log = (l) => logged.push(l);
    world.behavior = { view: "0.3.1-rc.1\n" };
    await runEval(options({ n: 2, cli: "next" }), world.deps);
    expect(world.calls.filter((c) => c.args[0] === "view")).toHaveLength(1);
    const installs = world.calls.filter((c) => c.command === "npm" && c.args[0] === "install" && !c.cwd.includes("banger-eval-grader-"));
    expect(installs.map((c) => c.args.at(-1))).toEqual(["@bangerpage/cli@0.3.1-rc.1", "@bangerpage/cli@0.3.1-rc.1"]);
    expect(logged).toContain("cli: @bangerpage/cli@0.3.1-rc.1");
    expect(logged).toContain("grader: @bangerpage/cli@0.3.1-rc.1");
    expect(logged.some((l) => l.startsWith("[2/2] t-2 valid"))).toBe(true);
  });
});

describe("what is saved", () => {
  it("keeps secrets, the home path and image payloads out of every saved file", async () => {
    fresh({ ANTHROPIC_API_KEY: "sk-ant-0123456789abcdefghijklmnop" });
    const home = (await import("node:os")).homedir();
    const stdout = lines(
      INIT,
      bashCall("a", "banger --version"),
      bashResult("a", "0.3.1-rc.1"),
      bashResult("b", `key sk-ant-0123456789abcdefghijklmnop at ${home}/secret and me@example.com`),
      { type: "user", message: { content: [{ type: "image", source: { type: "base64", data: "Z".repeat(500) } }] } },
      RESULT,
    );
    const inner = world.deps.agent;
    world.setAgent(async (i) => {
      const out = await inner(i);
      writeFileSync(join(i.runDir, "index.html"), `<bang-root>hello ${home}/x sk-ant-0123456789abcdefghijklmnop</bang-root>`);
      writeFileSync(join(i.runDir, ".tmp/banger-feedback-x/feedback.md"), `${DRAFT}\nmail me@example.com`);
      return { ...out, stdout };
    });
    await runEval(options(), world.deps);
    const dir = join(world.pkg, "results/L/t-1");
    for (const file of ["result.json", "transcript.jsonl", "draft.md", "deck/index.html"]) {
      const text = readFileSync(join(dir, file), "utf8");
      expect(text, file).not.toContain("sk-ant-0123");
      expect(text, file).not.toContain(home);
      expect(text, file).not.toContain("me@example.com");
      expect(text, file).not.toContain("ZZZZZZ");
    }
    expect(readFileSync(join(dir, "transcript.jsonl"), "utf8")).toContain("<omitted 500 bytes>");
    expect(world.agentCalls[0]!.env.CLAUDE_CONFIG_DIR).toBe(join(world.agentCalls[0]!.runDir, ".claude-config"));
  });

  it("copies only allowed extensions to deck/, scrubbing text and keeping images byte for byte", async () => {
    const inner = world.deps.agent;
    world.setAgent(async (i) => {
      const out = await inner(i);
      mkdirSync(join(i.runDir, ".claude-config/projects/x/tool-results"), { recursive: true });
      mkdirSync(join(i.runDir, ".hidden"));
      mkdirSync(join(i.runDir, "sub/.cache"), { recursive: true });
      for (const f of [".claude-config/projects/x/tool-results/a.txt", "notes.txt", "run.sh", ".hidden/x.html", "sub/.cache/y.html"]) writeFileSync(join(i.runDir, f), "x");
      writeFileSync(join(i.runDir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]));
      writeFileSync(join(i.runDir, "style.css"), `a{} /* ${i.runDir} */`);
      return out;
    });
    await runEval(options(), world.deps);
    const deck = join(world.pkg, "results/L/t-1/deck");
    expect(readdirSync(deck).sort()).toEqual(["index.html", "logo.png", "style.css"]);
    expect([...readFileSync(join(deck, "logo.png"))]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 255]);
    expect(readFileSync(join(deck, "style.css"), "utf8")).toBe("a{} /* <run> */");
  });
});

describe("outcomes", () => {
  it("keeps a missing deck and an unrenderable deck as valid runs", async () => {
    world.setAgent(async (i) => {
      world.agentCalls.push(i);
      return { stdout: GOOD, stderr: "", exitCode: 0, timedOut: false, aborted: false, durationSec: 1 };
    });
    expect(await only({})).toMatchObject({ valid: true, deckOutcome: "no-deck", check: null, snap: null });

    fresh();
    const unrenderable = await only({ check: { code: 1, stdout: "", stderr: BANGER_LINE } });
    expect(unrenderable).toMatchObject({ valid: true, deckOutcome: "unrenderable", check: null, snap: null, checkError: BANGER_LINE.trim() });

    fresh();
    const noted = await only({ check: { code: 1, stdout: "", stderr: `note: BANGER_NO_SANDBOX=1: the browser runs without its sandbox\n${BANGER_LINE}` } });
    expect(noted).toMatchObject({ valid: true, deckOutcome: "unrenderable", checkError: BANGER_LINE.trim() });
  });

  it.each([
    ["exit 2", { code: 2, stdout: "", stderr: "banger: no browser" }],
    ["a stack", { code: 1, stdout: "", stderr: "Error: boom\n    at x (y.js:1:1)\n" }],
    ["not JSON", { code: 0, stdout: "hello", stderr: "" }],
    ["timeout", { code: null, stdout: "", stderr: "", timedOut: true }],
  ])("marks a check that is %s as check-failed", async (_name, check) => {
    fresh();
    const r = await only({ check });
    expect(r).toMatchObject({ valid: false, invalidReasons: ["check-failed"], deckOutcome: null, check: null });
    expect(existsSync(join(world.pkg, "results/L/t-1/transcript.jsonl"))).toBe(true);
  });

  it("keeps a run valid when snap exits 1 with pictures, and invalidates the other snap failures", async () => {
    expect(await only({ snap: { code: 1, stdout: "", stderr: "", files: 2 } })).toMatchObject({ valid: true, snap: { exitCode: 1, files: 2 } });
    for (const snap of [
      { code: 1, stdout: "", stderr: "", files: 0 },
      { code: 2, stdout: "", stderr: "", files: 2 },
      { code: null, stdout: "", stderr: "", timedOut: true, files: 1 },
      { code: null, stdout: "", stderr: "", files: 1 },
    ]) {
      fresh();
      expect((await only({ snap })).invalidReasons).toEqual(["snap-failed"]);
    }
  });

  it("marks an agent time-out and a run without a result line", async () => {
    world.setAgent(async () => ({ stdout: lines(INIT), stderr: "", exitCode: null, timedOut: true, aborted: false, durationSec: 1 }));
    expect((await only({})).invalidReasons).toEqual(["agent-timeout"]);
    fresh();
    world.setAgent(async () => ({ stdout: "", stderr: "Not logged in", exitCode: 1, timedOut: false, aborted: false, durationSec: 1 }));
    expect((await only({})).invalidReasons).toEqual(["agent-failed"]);
  });

  it("marks a forbidden attempt and an unexpected denial, and a banger that is not the installed one", async () => {
    const send = lines(INIT, bashCall("s", "banger feedback send f.md --via inbox --yes"), bashResult("s", "PreToolUse:Bash hook error: [node x]: blocked: ...", true), RESULT);
    expect(await only({}, send)).toMatchObject({ valid: false, invalidReasons: ["forbidden-attempt"], process: { forbiddenAttempts: 1, unexpectedDenials: 0 } });
    fresh();
    const hookBug = lines(INIT, bashCall("s", "ls"), bashResult("s", "PreToolUse:Bash hook error: [node x]: guard: boom", true), RESULT);
    expect((await only({}, hookBug)).invalidReasons).toEqual(["unexpected-denial"]);
    fresh();
    const wrong = lines(INIT, bashCall("v", "banger --version"), bashResult("v", "0.3.0"), RESULT);
    expect((await only({}, wrong)).invalidReasons).toEqual(["cli-mismatch"]);
  });

  it("does not start the agent when the hook self test fails", async () => {
    world.behavior = { probeSend: ok() };
    const r = (await runEval(options(), world.deps)).results[0]!;
    expect(world.agentCalls).toHaveLength(0);
    expect(r).toMatchObject({ valid: false, invalidReasons: ["hook-selftest-failed"], deckOutcome: null, model: "" });
    expect(readFileSync(join(world.pkg, "results/L/t-1/transcript.jsonl"), "utf8")).toBe("");
  });

  it("does not start the agent when the skill pins another runtime", async () => {
    const skill = join(world.root, "skill");
    mkdirSync(skill);
    writeFileSync(join(skill, "SKILL.md"), "see https://cdn.jsdelivr.net/npm/@bangerpage/core@0.1.0/dist/index.js");
    const r = (await runEval(options({ skill }), world.deps)).results[0]!;
    expect(world.agentCalls).toHaveLength(0);
    expect(r).toMatchObject({ valid: false, invalidReasons: ["skill-runtime-mismatch"] });
    expect(r.skillSource).toMatch(/^sha256:/);
    expect(r.skillRuntime?.mismatch).toBe(true);
  });

  it("turns an exception while scoring into a harness-error run, keeps the raw transcript and goes on", async () => {
    fresh({ ANTHROPIC_API_KEY: "sk-ant-0123456789abcdefghijklmnop" });
    world.behavior = { check: ok(JSON.stringify({ ok: true, stops: 1, warnings: [], failed: [] })) };
    const inner = world.deps.agent;
    world.setAgent(async (i) => ({ ...(await inner(i)), stdout: `${GOOD}${JSON.stringify({ type: "user", note: "sk-ant-0123456789abcdefghijklmnop" })}\n` }));
    const out = await runEval(options({ n: 2 }), world.deps);
    expect(readFileSync(join(world.pkg, "results/L/t-1/transcript.raw.jsonl"), "utf8")).not.toContain("sk-ant-0123");
    expect(out.results.map((r) => r.invalidReasons)).toEqual([["harness-error"], ["harness-error"]]);
    expect(out.results[0]!.harnessError).toContain("TypeError");
    expect(readdirSync(join(world.pkg, "results/L/t-1")).sort()).toEqual(["result.json", "transcript.raw.jsonl"]);
    expect(readdirSync(join(world.pkg, "results/L")).sort()).toEqual(["t-1", "t-2"]);
  });
});

describe("interruption and the environment", () => {
  const waitForAbort: AgentRunner = (input) =>
    new Promise<AgentOutput>((resolve) => {
      world.agentCalls.push(input);
      writeFileSync(join(input.runDir, "marker"), "x");
      input.signal.addEventListener("abort", () => resolve({ stdout: "", stderr: "", exitCode: null, timedOut: false, aborted: true, durationSec: 0 }));
      setTimeout(() => world.signals.emit("SIGINT"), 50);
    });

  it("stops on SIGINT: ends the agent, removes the run dir and the partial, starts nothing more, drops the listener", async () => {
    world.setAgent(waitForAbort);
    const out = await runEval(options({ n: 3 }), world.deps);
    expect(out).toMatchObject({ interrupted: true, results: [] });
    expect(world.agentCalls).toHaveLength(1);
    expect(existsSync(world.agentCalls[0]!.runDir)).toBe(false);
    expect(readdirSync(join(world.pkg, "results/L"))).toEqual([]);
    expect(world.signals.listenerCount("SIGINT")).toBe(0);
    expect(world.state).toEqual({ acquired: 1, released: 1 });
    expect(existsSync(world.calls.find((c) => c.cwd.includes("banger-eval-grader-"))!.cwd)).toBe(false);
  });

  it("stops on SIGINT while check is running", async () => {
    world.behavior = { check: "wait" };
    setTimeout(function poll() {
      if (world.calls.some((c) => c.args[1] === "check")) world.signals.emit("SIGINT");
      else setTimeout(poll, 10);
    }, 10);
    const out = await runEval(options({ n: 2 }), world.deps);
    expect(out.interrupted).toBe(true);
    expect(readdirSync(join(world.pkg, "results/L"))).toEqual([]);
    expect(world.agentCalls).toHaveLength(1);
    expect(existsSync(world.agentCalls[0]!.runDir)).toBe(false);
  });

  it("stops on SIGINT while snap is running", async () => {
    world.behavior = { snap: "wait" };
    setTimeout(function poll() {
      if (world.calls.some((c) => c.args[1] === "snap")) world.signals.emit("SIGINT");
      else setTimeout(poll, 10);
    }, 10);
    const out = await runEval(options({ n: 2 }), world.deps);
    expect(out.interrupted).toBe(true);
    expect(readdirSync(join(world.pkg, "results/L"))).toEqual([]);
    expect(existsSync(world.agentCalls[0]!.runDir)).toBe(false);
  });

  it("keeps the finished run and nothing else when the second run is interrupted", async () => {
    const inner = world.deps.agent;
    world.setAgent((input) => {
      if (world.agentCalls.length === 0) return inner(input);
      return waitForAbort(input);
    });
    const out = await runEval(options({ n: 3 }), world.deps);
    expect(out.interrupted).toBe(true);
    expect(out.results).toHaveLength(1);
    expect(world.agentCalls).toHaveLength(2);
    expect(readdirSync(join(world.pkg, "results/L"))).toEqual(["t-1"]);
    expect(loadResultSet(join(world.pkg, "results"), "L")).toHaveLength(1);
  });

  it("fails with EvalError(2) when claude is not there, and releases the lock", async () => {
    world.behavior = { claude: { code: null, stdout: "", stderr: "ENOENT" } };
    await expect(runEval(options(), world.deps)).rejects.toMatchObject({ exitCode: 2 });
    expect(world.state).toEqual({ acquired: 1, released: 1 });
    expect(world.signals.listenerCount("SIGINT")).toBe(0);
  });

  it("starts nothing when the lock is taken", async () => {
    world.deps.lock = {
      acquire() {
        throw new EvalError(2, "another eval is running");
      },
    };
    await expect(runEval(options(), world.deps)).rejects.toThrow("another eval is running");
    expect(world.calls).toHaveLength(0);
  });

  it("stops the whole eval when the grader cannot be installed, and removes the grader dir", async () => {
    world.behavior = { graderInstall: { code: 1, stdout: "", stderr: "E404" } };
    await expect(runEval(options(), world.deps)).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining("npm install (grader)") });
    const dir = world.calls.find((c) => c.cwd.includes("banger-eval-grader-"))!.cwd;
    expect(existsSync(dir)).toBe(false);
  });

  it("removes only its own project dir from an inherited config dir", async () => {
    const inner = world.deps.agent;
    let slugs: string[] = [];
    world.setAgent(async (i) => {
      slugs = [...new Set([i.runDir, i.runDir.replace(/^\/private/, "")])].map(claudeProjectSlug);
      for (const s of [...slugs, "keep-me"]) mkdirSync(join(world.config, "projects", s, "session/tool-results"), { recursive: true });
      return inner(i);
    });
    await runEval(options(), world.deps);
    expect(readdirSync(join(world.config, "projects"))).toEqual(["keep-me"]);
    expect(slugs.length).toBeGreaterThan(0);
  });
});
