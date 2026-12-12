import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentInput, AgentOutput, AgentRunner } from "./agent.js";
import type { Exec } from "./rundir.js";
import type { RunnerDeps } from "./runner.js";

// Shared fakes for the tests that drive `runEval`: no claude, no npm, no network.
export type R = Awaited<ReturnType<Exec>>;
export const ok = (stdout = ""): R => ({ code: 0, stdout, stderr: "" });
export const GOOD_CHECK = JSON.stringify({ ok: true, stops: 8, warnings: ["w", "w"], failed: [], notes: [] });
export const BANGER_LINE = "banger: the deck has no <bang-root> element; wrap the slides in <bang-root>.\n";

export interface Behavior {
  claude?: R;
  view?: string;
  graderInstall?: R;
  check?: R | "wait";
  snap?: (R & { files?: number }) | "wait";
  probeSend?: R;
}

export const lines = (...entries: unknown[]) => `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`;
export const INIT = { type: "system", subtype: "init", model: "claude-sonnet-5-5", claude_code_version: "2.1.332", apiKeySource: "none", skills: ["banger"], mcp_servers: [], tools: ["Bash", "Read"] };
export const bashCall = (id: string, command: string) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
export const bashResult = (id: string, text: string, isError = false) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: text }] } });
export const RESULT = { type: "result", subtype: "success", is_error: false, num_turns: 4, total_cost_usd: 0.25, usage: { input_tokens: 1, output_tokens: 2 }, permission_denials: [] };
export const GOOD = lines(INIT, bashCall("a", "banger --version"), bashResult("a", "0.3.1-rc.1\n"), RESULT);

export const DRAFT = "# t\n\n### What worked as expected\n\nit worked\n\n### What needed investigation\n\nnothing\n\n### What went beyond Banger's frame\n\nnothing\n";

/** Hands `text` to `input.onStdoutLine` one line at a time, as the real runner does; the empty piece after a last newline is not a line. */
export function emitLines(input: AgentInput, text: string): void {
  const pieces = text.split("\n");
  if (pieces.at(-1) === "") pieces.pop();
  for (const piece of pieces) input.onStdoutLine(piece);
}

export function agentOutput(over: Partial<AgentOutput> = {}): AgentOutput {
  return { stderr: "", exitCode: 0, timedOut: false, aborted: false, durationSec: 3, outputLimit: null, leftoverProcesses: false, ...over };
}

export interface World {
  root: string;
  repo: string;
  pkg: string;
  config: string;
  calls: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }[];
  agentStdout: string;
  agentCalls: AgentInput[];
  signals: EventEmitter;
  state: { acquired: number; released: number };
  behavior: Behavior;
  deps: RunnerDeps;
  setAgent(agent: AgentRunner): void;
}

export function makeWorld(env: NodeJS.ProcessEnv = {}): World {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "eval-runner-")));
  const repo = join(root, "repo");
  const pkg = join(root, "pkg");
  const config = join(root, "claude-config");
  mkdirSync(repo);
  mkdirSync(config);
  mkdirSync(join(pkg, "tasks/t/source/slides"), { recursive: true });
  writeFileSync(join(pkg, "tasks/t/source/slides/01.png"), "png");
  writeFileSync(
    join(pkg, "tasks/t/task.json"),
    JSON.stringify({ id: "t", title: "T", prompt: "make it", copy: ["source"], expect: { minStops: 3, mustInclude: ["hello"] } }),
  );
  const w: World = {
    root,
    repo,
    pkg,
    config,
    calls: [],
    agentStdout: GOOD,
    agentCalls: [],
    signals: new EventEmitter(),
    state: { acquired: 0, released: 0 },
    behavior: {},
    deps: undefined as unknown as RunnerDeps,
    setAgent(agent) {
      w.deps.agent = agent;
    },
  };
  const exec: Exec = async (command, args, opts) => {
    w.calls.push({ command, args, cwd: opts.cwd, env: opts.env });
    const b = w.behavior;
    if (command === "claude") return b.claude ?? ok("2.1.332");
    if (command === "npm" && args[0] === "view") return ok(b.view ?? "0.3.1-rc.2\n");
    if (command === "npm") {
      const grader = opts.cwd.includes("banger-eval-grader-");
      if (grader && b.graderInstall) return b.graderInstall;
      const version = args.at(-1)!.split("@").pop()!;
      const pkgDir = join(opts.cwd, "node_modules/@bangerpage/cli");
      mkdirSync(join(pkgDir, "dist/skill"), { recursive: true });
      writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ version, bin: { banger: "./dist/bin.js" } }));
      writeFileSync(join(pkgDir, "dist/skill/meta.json"), JSON.stringify({ skillVersion: version, runtimeVersion: version }));
      return ok();
    }
    if (args[0]?.endsWith("guard.mjs")) {
      const sent = JSON.parse(opts.input ?? "{}").tool_input.command !== "echo ok";
      return sent ? (b.probeSend ?? { code: 2, stdout: "", stderr: "blocked: x" }) : ok();
    }
    if (args[1] === "skill") {
      mkdirSync(args[4]!, { recursive: true });
      writeFileSync(join(args[4]!, "SKILL.md"), "skill");
      return ok();
    }
    if (args[1] === "check") {
      if (b.check === "wait") return new Promise((resolve) => opts.signal?.addEventListener("abort", () => resolve({ code: null, stdout: "", stderr: "", aborted: true })));
      return b.check ?? ok(GOOD_CHECK);
    }
    if (args[1] === "snap") {
      if (b.snap === "wait") return new Promise((resolve) => opts.signal?.addEventListener("abort", () => resolve({ code: null, stdout: "", stderr: "", aborted: true })));
      const out = args[args.indexOf("--out-dir") + 1]!;
      mkdirSync(out, { recursive: true });
      const n = b.snap?.files ?? 2;
      for (let i = 0; i < n; i++) writeFileSync(join(out, `s${i}.png`), "p");
      return b.snap ?? ok();
    }
    throw new Error(`unexpected command ${command} ${args.join(" ")}`);
  };
  const agent: AgentRunner = async (input) => {
    w.agentCalls.push(input);
    writeFileSync(join(input.runDir, "index.html"), "<bang-root>hello</bang-root>");
    mkdirSync(join(input.runDir, ".tmp/banger-feedback-x"), { recursive: true });
    writeFileSync(join(input.runDir, ".tmp/banger-feedback-x/feedback.md"), DRAFT);
    emitLines(input, w.agentStdout);
    return agentOutput();
  };
  w.deps = {
    exec,
    agent,
    head: async () => ({ status: 200 }),
    now: () => new Date("2026-11-30T00:00:00Z"),
    env: { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: config, ...env },
    repoRoot: repo,
    pkgRoot: pkg,
    guardSource: "// guard\n",
    log: () => {},
    signals: w.signals,
    lock: {
      acquire() {
        w.state.acquired++;
        return () => void w.state.released++;
      },
    },
  };
  return w;
}

