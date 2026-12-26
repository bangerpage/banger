import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runClaude, type AgentOutput, type AgentRunner } from "./agent.js";
import { groupAlive } from "./proc.js";
import { EvalError } from "./errors.js";
import type { RunOptions } from "./options.js";
import type { RunResult } from "./result.js";
import type { Exec } from "./rundir.js";
import { loadResultSet } from "./compare.js";
import { runEval } from "./runner.js";
import { claudeProjectSlug } from "./slug.js";
import { agentOutput, BANGER_LINE, bashCall, bashResult, DRAFT, emitLines, GOOD, GOOD_CHECK, INIT, lines, makeWorld, ok, RESULT, type Behavior, type World } from "./test-world.js";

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
  if (agentStdout !== undefined) world.agentStdout = agentStdout;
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
    expect(readdirSync(dir).sort()).toEqual(["deck", "draft.md", "local", "result.json", "transcript.jsonl"]);
    expect(readdirSync(join(world.pkg, "results/L"))).toEqual(["t-1"]);
    expect(readdirSync(join(dir, "local/snap"))).toHaveLength(2);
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
    world.agentStdout = stdout;
    const inner = world.deps.agent;
    world.setAgent(async (i) => {
      const out = await inner(i);
      writeFileSync(join(i.runDir, "index.html"), `<bang-root>hello ${home}/x sk-ant-0123456789abcdefghijklmnop</bang-root>`);
      writeFileSync(join(i.runDir, ".tmp/banger-feedback-x/feedback.md"), `${DRAFT}\nmail me@example.com`);
      return out;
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
    expect(readdirSync(deck).sort()).toEqual(["index.html", "style.css"]);
    expect([...readFileSync(join(world.pkg, "results/L/t-1/local/deck/logo.png"))]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 255]);
    expect(readFileSync(join(deck, "style.css"), "utf8")).toBe("a{} /* <run> */");
  });
});

describe("outcomes", () => {
  it("keeps a missing deck and an unrenderable deck as valid runs", async () => {
    world.setAgent(async (i) => {
      world.agentCalls.push(i);
      emitLines(i, GOOD);
      return agentOutput({ durationSec: 1 });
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
    world.setAgent(async (i) => {
      emitLines(i, lines(INIT));
      return agentOutput({ exitCode: null, timedOut: true, durationSec: 1 });
    });
    expect((await only({})).invalidReasons).toEqual(["agent-timeout"]);
    fresh();
    world.setAgent(async () => agentOutput({ stderr: "Not logged in", exitCode: 1, durationSec: 1 }));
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
    world.agentStdout = `${GOOD}${JSON.stringify({ type: "user", note: "sk-ant-0123456789abcdefghijklmnop" })}\n`;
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
      input.signal.addEventListener("abort", () => resolve(agentOutput({ exitCode: null, aborted: true, durationSec: 0 })));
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

  it.each(["SIGTERM", "SIGHUP"] as const)("stops the agent on %s too, and drops the listener", async (name) => {
    world.setAgent(
      (input) =>
        new Promise<AgentOutput>((resolve) => {
          world.agentCalls.push(input);
          input.signal.addEventListener("abort", () => resolve(agentOutput({ exitCode: null, aborted: true, durationSec: 0 })));
          setTimeout(() => world.signals.emit(name), 50);
        }),
    );
    const out = await runEval(options({ n: 2 }), world.deps);
    expect(out).toMatchObject({ interrupted: true, results: [] });
    expect(world.agentCalls).toHaveLength(1);
    expect(existsSync(world.agentCalls[0]!.runDir)).toBe(false);
    expect(world.signals.listenerCount(name)).toBe(0);
  });

  /** Fails the builder's `npm install` of the calls numbered in `failing`, counting from 1. */
  const failBuilderInstall = (failing: number[]) => {
    const inner = world.deps.exec;
    let installs = 0;
    world.deps.exec = async (command, args, opts) => {
      if (command === "npm" && args[0] === "install" && !opts.cwd.includes("banger-eval-grader-") && failing.includes(++installs)) {
        return { code: 1, stdout: "", stderr: "ECONNRESET" };
      }
      return inner(command, args, opts);
    };
  };

  it("retries a failed preparation once", async () => {
    failBuilderInstall([1]);
    const out = await runEval(options(), world.deps);
    expect(out.results).toMatchObject([{ valid: true }]);
  });

  it("saves a run whose preparation fails twice as invalid and goes on", async () => {
    failBuilderInstall([1, 2]);
    const out = await runEval(options({ n: 2 }), world.deps);
    expect(out.interrupted).toBe(false);
    expect(out.results).toMatchObject([{ valid: false, invalidReasons: ["harness-error"], model: "" }, { valid: true }]);
    expect(out.results[0]!.harnessError).toContain("npm install exited 1: ECONNRESET");
    expect(world.agentCalls).toHaveLength(1);
    expect(readResult("L", "t-1").invalidReasons).toEqual(["harness-error"]);
    expect(readdirSync(join(world.pkg, "results/L")).sort()).toEqual(["t-1", "t-2"]);
    expect(loadResultSet(join(world.pkg, "results"), "L")).toHaveLength(2);
  });

  it.each([true, false])("fails snap, writes nothing through and copies nothing from a .snap that is a symlink (deck renders: %s)", async (renders) => {
    const outside = join(world.root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "stop-000-step-000.png"), "private");
    const inner = world.deps.agent;
    world.setAgent((input) => {
      symlinkSync(outside, join(input.runDir, ".snap"));
      return inner(input);
    });
    if (!renders) world.behavior = { check: { code: 2, stdout: "", stderr: "boom" } };
    const r = await only(world.behavior);
    expect(world.calls.some((c) => c.args[1] === "snap")).toBe(false);
    if (renders) expect(r).toMatchObject({ valid: false, invalidReasons: ["snap-failed"], snap: { exitCode: null, files: 0 } });
    expect(existsSync(join(world.pkg, "results/L/t-1/local/snap"))).toBe(false);
  });

  it("does not copy a picture in .snap that is a symlink", async () => {
    const secret = join(world.root, "secret");
    writeFileSync(secret, "private");
    const inner = world.deps.agent;
    world.setAgent((input) => {
      mkdirSync(join(input.runDir, ".snap"));
      symlinkSync(secret, join(input.runDir, ".snap/x.png"));
      return inner(input);
    });
    await runEval(options(), world.deps);
    expect(readdirSync(join(world.pkg, "results/L/t-1/local/snap")).sort()).toEqual(["s0.png", "s1.png"]);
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

describe("stage environments in a run", () => {
  it("gives each child only its stage's environment, and keeps unlisted secrets out of all of them", async () => {
    fresh({ ANTHROPIC_API_KEY: "sk-ant-0123456789abcdefghijklmnop", SAMPLE_SERVICE_KEY: "svc-key-value-1", SAMPLE_SERVICE_CRED: "svc-cred-value-1", NODE_OPTIONS: "--no-warnings", HOME: "/home/x" });
    await runEval(options(), world.deps);
    expect(world.calls.length).toBeGreaterThan(6);
    for (const c of world.calls) {
      const label = `${c.command} ${c.args.join(" ")}`;
      for (const name of ["SAMPLE_SERVICE_KEY", "SAMPLE_SERVICE_CRED", "NODE_OPTIONS", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR"]) expect(c.env[name], `${label} ${name}`).toBeUndefined();
      const graded = c.args[1] === "check" || c.args[1] === "snap";
      expect(c.env.BANGER_HOST !== undefined, label).toBe(graded);
      expect(c.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, label).toBeUndefined();
    }
    expect(world.calls.some((c) => c.args[1] === "check")).toBe(true);
    expect(world.calls.some((c) => c.args[1] === "snap")).toBe(true);
    const agentEnv = world.agentCalls[0]!.env;
    expect(agentEnv).toMatchObject({ ANTHROPIC_API_KEY: "sk-ant-0123456789abcdefghijklmnop", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
    for (const name of ["SAMPLE_SERVICE_KEY", "SAMPLE_SERVICE_CRED", "NODE_OPTIONS"]) expect(agentEnv[name], name).toBeUndefined();
  });
});

describe("a real runClaude with a fake claude", () => {
  const SECRET = "sk-ant-0123456789abcdefghijklmnop";
  const fakeClaude = (body: string): void => {
    const bin = join(world.root, "bin");
    mkdirSync(bin, { recursive: true });
    const file = join(bin, "claude");
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    world.deps.env.PATH = `${bin}:${process.env.PATH ?? ""}`;
    world.deps.env.HOME = world.root;
    world.deps.agent = runClaude;
  };
  const AUTH = `[ -n "$HOME" ] && [ -n "$CLAUDE_CONFIG_DIR" ] || { echo "not logged in" >&2; exit 1; }
src=none; [ -n "$ANTHROPIC_API_KEY" ] && src=ANTHROPIC_API_KEY
printf '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","claude_code_version":"2.1.332","apiKeySource":"%s","skills":["banger"],"mcp_servers":[],"tools":["Bash"]}\\n' "$src"`;
  const RESULT_LINE = `printf '%s\\n' '${JSON.stringify(RESULT)}'`;

  it("authenticates in the subscription mode with the real HOME and the parent config dir", async () => {
    fakeClaude(`${AUTH}\n${RESULT_LINE}`);
    const r = (await runEval(options(), world.deps)).results[0]!;
    expect(r).toMatchObject({ valid: true, auth: "none" });
  });

  it("authenticates in the API key mode with a per-run config dir", async () => {
    fresh({ ANTHROPIC_API_KEY: SECRET });
    fakeClaude(`${AUTH}\n${RESULT_LINE}`);
    const r = (await runEval(options(), world.deps)).results[0]!;
    expect(r).toMatchObject({ valid: true, auth: "ANTHROPIC_API_KEY" });
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  it("fails the run when HOME is missing from what claude is given", async () => {
    fakeClaude(`${AUTH}\n${RESULT_LINE}`);
    delete world.deps.env.HOME;
    const r = (await runEval(options(), world.deps)).results[0]!;
    expect(r.invalidReasons).toEqual(["agent-failed"]);
  });

  it("hides a secret that arrives split across two writes", async () => {
    fresh({ ANTHROPIC_API_KEY: SECRET });
    fakeClaude(`${AUTH}
printf '{"type":"user","note":"sk-ant-0123456789'
sleep 0.3
printf 'abcdefghijklmnop"}\\n'
${RESULT_LINE}`);
    await runEval(options(), world.deps);
    const saved = readFileSync(join(world.pkg, "results/L/t-1/transcript.jsonl"), "utf8");
    expect(saved).toContain("[redacted]");
    expect(saved).not.toContain("sk-ant-0123");
    expect(saved).not.toContain("abcdefghijklmnop");
  });

  it("leaves no child behind after SIGINT, and removes the run dir and the partial", async () => {
    const pidFile = join(world.root, "leader.pid");
    fakeClaude(`echo $$ > "${pidFile}"\nsleep 600 &\nwait`);
    setTimeout(function poll() {
      if (existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "") world.signals.emit("SIGINT");
      else setTimeout(poll, 20);
    }, 20);
    const out = await runEval(options(), world.deps);
    expect(out.interrupted).toBe(true);
    const pgid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
    const end = Date.now() + 5000;
    while (groupAlive(pgid) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    expect(groupAlive(pgid)).toBe(false);
    expect(readdirSync(join(world.pkg, "results/L"))).toEqual([]);
  });
});

describe("limits and leftovers in a run", () => {
  it("makes a run that hit the output limit invalid for that reason only, and keeps the transcript", async () => {
    const inner = world.deps.agent;
    const limit = { limitBytes: 100, droppedBytes: 7 };
    world.setAgent(async (i) => ({ ...(await inner(i)), outputLimit: limit }));
    const r = (await runEval(options(), world.deps)).results[0]!;
    expect(r.invalidReasons).toEqual(["output-limit"]);
    expect(readResult().agent.outputLimit).toEqual(limit);
    expect(existsSync(join(world.pkg, "results/L/t-1/transcript.jsonl"))).toBe(true);
  });

  it("records a process group left by the agent, and one left by check or snap", async () => {
    const inner = world.deps.agent;
    world.setAgent(async (i) => ({ ...(await inner(i)), leftoverProcesses: true }));
    expect(await only({})).toMatchObject({ valid: false, invalidReasons: ["process-leftover"], leftoverProcesses: true });
    expect(readResult().leftoverProcesses).toBe(true);

    fresh();
    expect(await only({ check: { ...ok(GOOD_CHECK), leftoverProcesses: true } })).toMatchObject({ invalidReasons: ["process-leftover"], leftoverProcesses: true });
    fresh();
    expect(await only({ snap: { ...ok(), leftoverProcesses: true } })).toMatchObject({ invalidReasons: ["process-leftover"], leftoverProcesses: true });
  });

  it("does not parse a check output that hit the limit, and does not crash the run", async () => {
    const r = await only({ check: { code: null, stdout: '{"ok":tr', stderr: "", outputLimit: { limitBytes: 8, droppedBytes: 3 } } });
    expect(r).toMatchObject({ valid: false, invalidReasons: ["check-failed"], deckOutcome: null, checkError: "check output exceeded the limit" });
  });

  it("writes schema 1 with no limit and no leftover for a normal run", async () => {
    await runEval(options(), world.deps);
    expect(readResult()).toMatchObject({ schema: 1, leftoverProcesses: false, agent: { outputLimit: null } });
  });
});

describe("shared and local layers", () => {
  it("keeps images only under local/ and never writes the unlisted environment anywhere", async () => {
    fresh({ SAMPLE_SERVICE_KEY: "svc-key-value-1", SAMPLE_SERVICE_CRED: "svc-cred-value-1", NODE_OPTIONS: "--no-warnings" });
    const inner = world.deps.agent;
    world.setAgent(async (i) => {
      const out = await inner(i);
      const dump = JSON.stringify(i.env);
      writeFileSync(join(i.runDir, "index.html"), `<bang-root>hello ${dump.replaceAll("\"", "'")}</bang-root>`);
      writeFileSync(join(i.runDir, "logo.png"), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]), Buffer.from(dump)]));
      i.onStdoutLine(JSON.stringify({ type: "user", note: dump }));
      return out;
    });
    await runEval(options(), world.deps);
    const dir = join(world.pkg, "results/L/t-1");
    const all = (root: string, rel = ""): string[] =>
      readdirSync(join(root, rel)).flatMap((n) => (statSync(join(root, rel, n)).isDirectory() ? all(root, `${rel}${n}/`) : [`${rel}${n}`]));
    const files = all(dir);
    const shared = files.filter((f) => !f.startsWith("local/"));
    expect(shared.filter((f) => /\.(png|jpe?g|webp|gif)$/.test(f))).toEqual([]);
    expect(files).toContain("local/deck/logo.png");
    expect(files.filter((f) => f.startsWith("local/snap/")).length).toBe(2);
    expect([...readFileSync(join(dir, "local/deck/logo.png")).subarray(0, 6)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 255]);
    for (const secret of ["svc-key-value-1", "svc-cred-value-1", "--no-warnings"]) {
      const forms = [secret, Buffer.from(secret).toString("base64"), encodeURIComponent(secret)];
      for (const f of files) {
        const bytes = readFileSync(join(dir, f)).toString("latin1");
        for (const form of forms) expect(bytes.includes(form), `${f} ${form}`).toBe(false);
      }
    }
  });
});
