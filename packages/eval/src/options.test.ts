import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EvalError } from "./errors.js";
import { DEFAULTS, parseCompareOptions, parseRunOptions } from "./options.js";
import { cliInstallSpec } from "./rundir.js";

const NOW = new Date("2026-11-30T06:19:56Z");
let root: string;
let elsewhere: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "eval-options-")));
  elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "eval-options-cwd-")));
  mkdirSync(join(root, "sub"));
  writeFileSync(join(root, "sub/SKILL.md"), "s");
  writeFileSync(join(root, "a.tgz"), "t");
  // The same names exist under the directories a naive resolver would use.
  mkdirSync(join(elsewhere, "sub"));
  writeFileSync(join(elsewhere, "sub/SKILL.md"), "other");
  writeFileSync(join(elsewhere, "a.tgz"), "other");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
  rmSync(elsewhere, { recursive: true, force: true });
});

describe("parseRunOptions", () => {
  it("uses the defaults and a UTC time label", () => {
    expect(parseRunOptions([], NOW, root)).toEqual({
      task: undefined,
      n: DEFAULTS.n,
      cli: "next",
      graderCli: undefined,
      skill: undefined,
      model: "sonnet",
      label: "20261130-061956",
    });
  });

  it("resolves a relative --skill and --cli tarball from the repo root and not from the cwd or INIT_CWD", () => {
    vi.spyOn(process, "cwd").mockReturnValue(elsewhere);
    vi.stubEnv("INIT_CWD", elsewhere);
    const o = parseRunOptions(["--skill", "./sub", "--cli", "./a.tgz", "--grader-cli", "a.tgz"], NOW, root);
    expect(o.skill).toBe(join(root, "sub"));
    expect(o.cli).toBe(join(root, "a.tgz"));
    expect(o.graderCli).toBe(join(root, "a.tgz"));
  });

  it("passes absolute paths through", () => {
    const o = parseRunOptions(["--skill", join(elsewhere, "sub"), "--cli", join(elsewhere, "a.tgz")], NOW, root);
    expect(o.skill).toBe(join(elsewhere, "sub"));
    expect(o.cli).toBe(join(elsewhere, "a.tgz"));
  });

  it("accepts a version or a dist-tag for --cli and --grader-cli", () => {
    const o = parseRunOptions(["--cli", "0.3.1-rc.1", "--grader-cli", "latest", "--task", "x", "--n", "20", "--model", "claude-opus-5[1m]", "--label", "my_label.1"], NOW, root);
    expect(o).toMatchObject({ cli: "0.3.1-rc.1", graderCli: "latest", task: "x", n: 20, model: "claude-opus-5[1m]", label: "my_label.1" });
  });

  it.each([
    [["--n", "0"]],
    [["--n", "21"]],
    [["--n", "1.5"]],
    [["--n", "x"]],
    [["--cli", "a b"]],
    [["--cli", "../x"]],
    [["--cli", "./missing.tgz"]],
    [["--grader-cli", "@x/y"]],
    [["--skill", "./missing"]],
    [["--model", "a b"]],
    [["--label", "a/b"]],
    [["--label", "x".repeat(65)]],
    [["--bogus"]],
    [["extra"]],
  ])("rejects %j with EvalError(2)", (argv) => {
    expect(() => parseRunOptions(argv, NOW, root)).toThrow(EvalError);
    try {
      parseRunOptions(argv, NOW, root);
    } catch (error) {
      expect((error as EvalError).exitCode).toBe(2);
    }
  });
});

describe("parseCompareOptions", () => {
  it("takes two labels and --force", () => {
    expect(parseCompareOptions(["A", "B"])).toEqual({ a: "A", b: "B", force: false });
    expect(parseCompareOptions(["A", "B", "--force"]).force).toBe(true);
    expect(() => parseCompareOptions(["A"])).toThrow(EvalError);
  });
});

describe("how --cli is installed", () => {
  it("turns a version or dist-tag into a package spec and a tarball into its absolute path", () => {
    const o = parseRunOptions(["--cli", "./a.tgz"], NOW, root);
    expect(cliInstallSpec(o.cli)).toBe(join(root, "a.tgz"));
    expect(cliInstallSpec("next")).toBe("@bangerpage/cli@next");
    expect(cliInstallSpec("0.3.1-rc.1")).toBe("@bangerpage/cli@0.3.1-rc.1");
    expect(() => cliInstallSpec("a b")).toThrow(EvalError);
  });
});
