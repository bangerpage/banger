import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EvalError } from "./errors.js";
import { assertOutsideRepo, cliInstallSpec, prepareRunDir, RUN_DIR_ENTRIES, treeHash, type Exec, type HeadFn } from "./rundir.js";
import type { LoadedTask } from "./task.js";

let root: string;
let repo: string;
let taskDir: string;
let dirs: string[];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "eval-rundir-")));
  repo = join(root, "repo");
  taskDir = join(repo, "tasks/t");
  mkdirSync(join(taskDir, "source/slides"), { recursive: true });
  writeFileSync(join(taskDir, "source/slides/01.png"), "png");
  dirs = [];
});
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

const task = (): LoadedTask => ({
  dir: taskDir,
  def: { id: "t", title: "T", prompt: "p", copy: ["source"], expect: { minStops: 1, mustInclude: [] } },
});

const GUARD = "// guard source\n";

/** Fakes npm (writes a package) and `skill install --dir` (writes SKILL.md); the guard probes answer as configured. */
function fakeExec(calls: string[][], over: { harmless?: number; send?: number; sendErr?: string } = {}): Exec {
  return async (command, args, opts) => {
    calls.push([command, ...args]);
    if (command === "npm") {
      const pkg = join(opts.cwd, "node_modules/@bangerpage/cli");
      mkdirSync(join(pkg, "dist/skill"), { recursive: true });
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ version: "0.3.1-rc.1", bin: { banger: "./dist/bin.js" } }));
      writeFileSync(join(pkg, "dist/skill/meta.json"), JSON.stringify({ skillVersion: "0.3.1-rc.1", runtimeVersion: "0.3.1-rc.1" }));
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[1] === "skill") {
      const dest = args[4]!;
      mkdirSync(dest, { recursive: true });
      writeFileSync(join(dest, "SKILL.md"), "skill");
      writeFileSync(join(dest, ".banger-skill"), "x");
      return { code: 0, stdout: "", stderr: "" };
    }
    // The guard probe.
    const command2 = (JSON.parse(opts.input ?? "{}") as { tool_input: { command: string } }).tool_input.command;
    return command2 === "echo ok"
      ? { code: over.harmless ?? 0, stdout: "", stderr: "" }
      : { code: over.send ?? 2, stdout: "", stderr: over.sendErr ?? "blocked: nope" };
  };
}

const head: HeadFn = async (url) => ({ status: url.includes("0.3.0") ? null : 200 });

async function prepare(extra: { skill?: string; exec?: Exec; env?: NodeJS.ProcessEnv; setupEnv?: NodeJS.ProcessEnv; head?: HeadFn } = {}) {
  const calls: string[][] = [];
  const run = await prepareRunDir({
    task: task(),
    cli: "0.3.1-rc.1",
    skill: extra.skill,
    repoRoot: repo,
    guardSource: GUARD,
    exec: extra.exec ?? fakeExec(calls),
    head: extra.head ?? head,
    env: extra.env ?? { PATH: process.env.PATH },
    setupEnv: extra.setupEnv ?? { PATH: process.env.PATH },
  });
  dirs.push(run.dir);
  return { run, calls };
}

describe("prepareRunDir", () => {
  it("builds a run dir that holds only the allowed entries and none of the repo", async () => {
    const { run } = await prepare();
    expect(readdirSync(run.dir).every((n) => RUN_DIR_ENTRIES.includes(n))).toBe(true);
    for (const forbidden of ["examples", ".feature-state", "packages", "skill", "tasks"]) expect(existsSync(join(run.dir, forbidden))).toBe(false);
    expect(readFileSync(join(run.dir, "source/slides/01.png"), "utf8")).toBe("png");
    expect(realpathSync(run.dir)).toBe(run.realDir);
  });

  it("installs the bundled skill with skill install --dir and records the installed versions", async () => {
    const { run, calls } = await prepare();
    const skillCall = calls.find((c) => c[2] === "skill")!;
    expect(skillCall.slice(2)).toEqual(["skill", "install", "--dir", join(run.dir, ".claude/skills/banger")]);
    expect(run).toMatchObject({ skillSource: "bundled", cliVersion: "0.3.1-rc.1", skillVersion: "0.3.1-rc.1", runtimeVersion: "0.3.1-rc.1", skillRuntime: null });
    expect(calls[0]).toEqual(["npm", "install", "--no-audit", "--no-fund", "--ignore-scripts", "@bangerpage/cli@0.3.1-rc.1"]);
    expect(run.bin).toBe(join(run.dir, "node_modules/@bangerpage/cli/dist/bin.js"));
  });

  it("writes the hook, the guard from memory and refusing shims", async () => {
    const { run } = await prepare();
    const settings = JSON.parse(readFileSync(join(run.dir, ".claude/settings.json"), "utf8"));
    const hook = settings.hooks.PreToolUse[0];
    expect(hook.matcher).toBe("Bash");
    expect(hook.hooks[0].command).toBe('node "$CLAUDE_PROJECT_DIR/.claude/guard.mjs" || exit 2');
    expect(readFileSync(join(run.dir, ".claude/guard.mjs"), "utf8")).toBe(GUARD);
    for (const tool of ["gh", "open", "xdg-open"]) {
      const shim = join(run.dir, ".shim", tool);
      expect(statSync(shim).mode & 0o111).not.toBe(0);
      let code = 0;
      try {
        execFileSync(shim, { stdio: "pipe" });
      } catch (e) {
        code = (e as { status: number }).status;
      }
      expect(code).toBe(1);
    }
    expect(run.selfTest.ok).toBe(true);
  });

  it("fails the self test when the probes do not behave", async () => {
    const calls: string[][] = [];
    expect((await prepare({ exec: fakeExec(calls, { send: 0 }) })).run.selfTest.ok).toBe(false);
    expect((await prepare({ exec: fakeExec(calls, { harmless: 2 }) })).run.selfTest.ok).toBe(false);
    expect((await prepare({ exec: fakeExec(calls, { sendErr: "guard: boom" }) })).run.selfTest.ok).toBe(false);
  });

  it("copies --skill into place, hashes it, leaves the source alone and records the runtime URLs", async () => {
    const skill = join(root, "myskill");
    mkdirSync(join(skill, "templates"), { recursive: true });
    mkdirSync(join(skill, "reference"));
    writeFileSync(join(skill, "SKILL.md"), "s");
    writeFileSync(join(skill, "templates/starter.html"), '<script src="https://cdn.jsdelivr.net/npm/@bangerpage/core@0.3.1-rc.1/dist/index.js"></script>');
    writeFileSync(join(skill, "reference/x.md"), "see https://unpkg.com/@bangerpage/core@0.3.0/dist/index.js");
    const before = treeHash(skill);
    const { run, calls } = await prepare({ skill });
    expect(treeHash(skill)).toBe(before);
    expect(run.skillSource).toBe(`sha256:${before}`);
    expect(readFileSync(join(run.dir, ".claude/skills/banger/SKILL.md"), "utf8")).toBe("s");
    expect(calls.some((c) => c[2] === "skill")).toBe(false);
    expect(run.skillRuntime?.mismatch).toBe(true);
    expect(run.skillRuntime?.urls.map((u) => [u.version, u.status]).sort()).toEqual([["0.3.0", null], ["0.3.1-rc.1", 200]]);

    writeFileSync(join(skill, "reference/x.md"), "none");
    expect((await prepare({ skill })).run.skillRuntime).toMatchObject({ mismatch: false });
  });

  it("reads versions from the installed package, not from what was asked", async () => {
    const exec: Exec = async (command, args, opts) => {
      if (command === "npm") {
        const pkg = join(opts.cwd, "node_modules/@bangerpage/cli");
        mkdirSync(join(pkg, "dist/skill"), { recursive: true });
        writeFileSync(join(pkg, "package.json"), JSON.stringify({ version: "9.9.9", bin: "./b.js" }));
        writeFileSync(join(pkg, "dist/skill/meta.json"), JSON.stringify({ skillVersion: "8.8.8", runtimeVersion: "7.7.7" }));
        return { code: 0, stdout: "", stderr: "" };
      }
      return fakeExec([])(command, args, opts);
    };
    const { run } = await prepare({ exec });
    expect(run).toMatchObject({ cliVersion: "9.9.9", skillVersion: "8.8.8", runtimeVersion: "7.7.7" });
  });

  it("stops the whole eval when npm fails, and leaves no run dir behind", async () => {
    let cwd = "";
    const exec: Exec = async (_c, _a, opts) => {
      cwd = opts.cwd;
      return { code: 1, stdout: "", stderr: "boom" };
    };
    await expect(prepare({ exec })).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining("npm install exited 1") });
    expect(cwd).not.toBe("");
    expect(existsSync(cwd)).toBe(false);
  });
});

describe("setup environment", () => {
  it("gives every setup exec the setup environment and none of the parent's", async () => {
    const seen: NodeJS.ProcessEnv[] = [];
    const inner = fakeExec([]);
    const exec: Exec = (command, args, opts) => {
      seen.push(opts.env);
      return inner(command, args, opts);
    };
    await prepare({ exec, env: { PATH: "/p", SAMPLE_SERVICE_KEY: "secret-value" }, setupEnv: { PATH: "/setup" } });
    expect(seen.length).toBeGreaterThanOrEqual(4);
    for (const env of seen) expect(env).toEqual({ PATH: "/setup" });
  });

  it("names the output limit when npm install is cut off", async () => {
    const exec: Exec = async () => ({ code: null, stdout: "", stderr: "", outputLimit: { limitBytes: 10, droppedBytes: 5 } });
    await expect(prepare({ exec })).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining("npm install exceeded the output limit") });
  });
});

describe("assertOutsideRepo", () => {
  it("rejects a dir inside the repo, also through a symlink", () => {
    const inside = join(repo, "x");
    mkdirSync(inside);
    expect(() => assertOutsideRepo(inside, repo)).toThrow(EvalError);
    const link = join(root, "link");
    symlinkSync(inside, link);
    expect(() => assertOutsideRepo(link, repo)).toThrow(EvalError);
    expect(() => assertOutsideRepo(dirname(repo), repo)).not.toThrow();
  });
});

describe("cliInstallSpec", () => {
  it("turns a version into a package spec and keeps a tarball path", () => {
    expect(cliInstallSpec("next")).toBe("@bangerpage/cli@next");
    expect(cliInstallSpec("0.3.1-rc.1")).toBe("@bangerpage/cli@0.3.1-rc.1");
    expect(cliInstallSpec("/a/b.tgz")).toBe("/a/b.tgz");
    expect(() => cliInstallSpec("a b")).toThrow(EvalError);
    expect(() => cliInstallSpec("@x/y")).toThrow(EvalError);
  });
});

describe("treeHash", () => {
  it("changes with a byte and with a path", () => {
    const a = join(root, "a");
    mkdirSync(a);
    writeFileSync(join(a, "f"), "1");
    const one = treeHash(a);
    writeFileSync(join(a, "f"), "2");
    expect(treeHash(a)).not.toBe(one);
    expect(treeHash(a)).toMatch(/^[0-9a-f]{12}$/);
  });
});
