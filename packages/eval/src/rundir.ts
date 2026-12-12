import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { LIMITS } from "./agent.js";
import { EvalError } from "./errors.js";
import type { OutputLimit } from "./proc.js";
import { scrubContextFrom, scrubText } from "./scrub.js";
import { claudeProjectSlug } from "./slug.js";
import type { LoadedTask } from "./task.js";

export { claudeProjectSlug };

export type Exec = (
  command: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal; input?: string },
) => Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
  aborted?: boolean;
  timedOut?: boolean;
  outputLimit?: OutputLimit | null;
  leftoverProcesses?: boolean;
}>;

export type HeadFn = (url: string, timeoutMs: number) => Promise<{ status: number | null }>;

export interface RunDir {
  dir: string;
  realDir: string;
  selfTest: { ok: boolean; detail: string };
  skillRuntime: { urls: { url: string; version: string; status: number | null }[]; mismatch: boolean } | null;
  bin: string;
  cliVersion: string;
  skillVersion: string;
  runtimeVersion: string;
  skillSource: string;
}

/** What may sit in a run dir when the agent starts; anything else means the repo or another run leaked in. */
export const RUN_DIR_ENTRIES: readonly string[] = [
  "package.json",
  "package-lock.json",
  "node_modules",
  ".claude",
  "source",
  ".tmp",
  ".config",
  ".claude-config",
  ".shim",
];

/** `0.3.1-rc.1` becomes `@bangerpage/cli@0.3.1-rc.1`; a tarball stays a path. The dist-tag is resolved to a version before this. */
export function cliInstallSpec(cli: string): string {
  if (cli.endsWith(".tgz")) return isAbsolute(cli) ? cli : resolve(cli);
  if (!/^[A-Za-z0-9._-]+$/.test(cli)) throw new EvalError(2, `not a CLI version or tarball: ${cli}`);
  return `@bangerpage/cli@${cli}`;
}

export function assertOutsideRepo(dir: string, repoRoot: string): void {
  const real = realpathSync(dir);
  const root = realpathSync(repoRoot);
  if (real === root || real.startsWith(root.endsWith(sep) ? root : root + sep)) {
    throw new EvalError(2, `the run dir is inside the repo: ${real}`);
  }
}

function filesUnder(root: string, rel = ""): string[] {
  const here = join(root, rel);
  return readdirSync(here, { withFileTypes: true }).flatMap((entry) => {
    const next = rel === "" ? entry.name : `${rel}/${entry.name}`;
    return entry.isDirectory() ? filesUnder(root, next) : entry.isFile() ? [next] : [];
  });
}

export function treeHash(dir: string): string {
  const hash = createHash("sha256");
  for (const rel of filesUnder(dir).sort()) {
    hash.update(`\0${rel}\0`);
    hash.update(readFileSync(join(dir, rel)));
  }
  return hash.digest("hex").slice(0, 12);
}

export function configDirFor(env: NodeJS.ProcessEnv, realDir: string): { dir: string; perRun: boolean } {
  if ((env.ANTHROPIC_API_KEY ?? "") !== "") return { dir: join(realDir, ".claude-config"), perRun: true };
  return { dir: env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), perRun: false };
}

/** An external command's failure as one line: the command, its exit code and the last lines of its (scrubbed) stderr. */
export function commandFailure(name: string, res: { code: number | null; stderr: string; timedOut?: boolean; outputLimit?: OutputLimit | null }, env: NodeJS.ProcessEnv, runDirs: string[]): EvalError {
  const tail = scrubText(res.stderr, scrubContextFrom(env, runDirs)).trim().split("\n").slice(-20).join(" | ");
  const how = res.outputLimit ? "exceeded the output limit" : res.timedOut ? "timed out" : `exited ${res.code ?? "without starting"}`;
  return new EvalError(2, `${name} ${how}${tail ? `: ${tail}` : ""}`);
}

const SHIM_TOOLS = ["gh", "open", "xdg-open"];

const RUNTIME_URL = /https:\/\/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com)\/@bangerpage\/core@([A-Za-z0-9.+-]+)\//g;

function textFiles(root: string): string[] {
  return filesUnder(root).filter((rel) => {
    const buf = readFileSync(join(root, rel));
    return !buf.subarray(0, 4096).includes(0);
  });
}

/** The `@bangerpage/cli` that `npm install` put under `dir`: its bin script and package.json. */
export function readInstalledCli(dir: string): { pkgDir: string; bin: string; manifest: Record<string, unknown>; version: string } {
  const pkgDir = join(dir, "node_modules/@bangerpage/cli");
  const manifest = readJson(join(pkgDir, "package.json"));
  const binField = manifest.bin;
  const binRel = typeof binField === "string" ? binField : (binField as Record<string, string> | undefined)?.banger;
  if (!binRel) throw new EvalError(2, "the installed @bangerpage/cli has no banger bin");
  return { pkgDir, bin: join(pkgDir, binRel), manifest, version: String(manifest.version ?? "") };
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

export async function prepareRunDir(opts: {
  task: LoadedTask;
  cli: string;
  skill: string | undefined;
  repoRoot: string;
  guardSource: string;
  exec: Exec;
  head: HeadFn;
  /** The parent environment: decides the auth mode and scrubs failure messages. Never handed to a child. */
  env: NodeJS.ProcessEnv;
  /** What the install, skill install and probe children get. */
  setupEnv: NodeJS.ProcessEnv;
}): Promise<RunDir> {
  const dir = mkdtempSync(join(tmpdir(), "banger-eval-"));
  try {
    return await populate(dir, opts);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

async function populate(dir: string, opts: Parameters<typeof prepareRunDir>[0]): Promise<RunDir> {
  const realDir = realpathSync(dir);
  assertOutsideRepo(dir, opts.repoRoot);
  const runDirs = [dir, realDir];
  const { env, exec, setupEnv } = opts;

  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "banger-eval-run", private: true })}\n`);
  mkdirSync(join(dir, ".tmp"));
  mkdirSync(join(dir, ".config"));
  if (configDirFor(env, realDir).perRun) mkdirSync(join(dir, ".claude-config"));
  for (const entry of opts.task.def.copy) cpSync(join(opts.task.dir, entry), join(dir, entry), { recursive: true });

  const install = await exec("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", cliInstallSpec(opts.cli)], {
    cwd: dir,
    env: setupEnv,
    timeoutMs: LIMITS.commandMs.npmInstall,
  });
  if (install.code !== 0) throw commandFailure("npm install", install, env, runDirs);

  const installed = readInstalledCli(dir);
  const { bin, pkgDir } = installed;
  const meta = readJson(join(pkgDir, "dist/skill/meta.json"));

  const skillDest = join(dir, ".claude/skills/banger");
  mkdirSync(join(dir, ".claude"), { recursive: true });
  let skillSource = "bundled";
  if (opts.skill === undefined) {
    const res = await exec("node", [bin, "skill", "install", "--dir", skillDest], { cwd: dir, env: setupEnv, timeoutMs: LIMITS.commandMs.skillInstall });
    if (res.code !== 0) throw commandFailure("banger skill install", res, env, runDirs);
  } else {
    if (!existsSync(join(opts.skill, "SKILL.md"))) throw new EvalError(2, `--skill has no SKILL.md: ${opts.skill}`);
    cpSync(opts.skill, skillDest, { recursive: true });
    skillSource = `sha256:${treeHash(opts.skill)}`;
  }

  writeFileSync(
    join(dir, ".claude/settings.json"),
    `${JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              // An absolute path keeps the hook working after the agent runs `cd`; `|| exit 2` stops the call when the script is missing.
              hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/.claude/guard.mjs" || exit 2' }],
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(dir, ".claude/guard.mjs"), opts.guardSource);
  mkdirSync(join(dir, ".shim"));
  for (const tool of SHIM_TOOLS) {
    const file = join(dir, ".shim", tool);
    writeFileSync(file, `#!/bin/sh\necho "eval harness: ${tool} is disabled in eval runs" >&2\nexit 1\n`);
    chmodSync(file, 0o755);
  }

  const stray = readdirSync(dir).filter((name) => !RUN_DIR_ENTRIES.includes(name));
  if (stray.length > 0) throw new EvalError(2, `the run dir has entries that are not allowed: ${stray.join(", ")}`);

  const guard = join(dir, ".claude/guard.mjs");
  const probe = (command: string) => exec("node", [guard], { cwd: dir, env: setupEnv, timeoutMs: LIMITS.commandMs.claudeVersion, input: JSON.stringify({ tool_input: { command } }) });
  const harmless = await probe("echo ok");
  const send = await probe("banger feedback send x");
  const selfTest =
    harmless.code === 0 && send.code === 2 && send.stderr.startsWith("blocked:")
      ? { ok: true, detail: "ok" }
      : { ok: false, detail: `harmless exited ${harmless.code}, feedback send exited ${send.code}: ${send.stderr.trim().split("\n")[0] ?? ""}` };

  const runtimeVersion = String(meta.runtimeVersion ?? "");
  let skillRuntime: RunDir["skillRuntime"] = null;
  if (opts.skill !== undefined) {
    const found = new Map<string, string>();
    for (const rel of textFiles(skillDest)) {
      for (const m of readFileSync(join(skillDest, rel), "utf8").matchAll(RUNTIME_URL)) found.set(m[0], m[1]!);
    }
    const urls: { url: string; version: string; status: number | null }[] = [];
    for (const [url, version] of found) urls.push({ url, version, status: (await opts.head(url, 15_000)).status });
    skillRuntime = { urls, mismatch: urls.some((u) => u.version !== runtimeVersion) };
  }

  return {
    dir,
    realDir,
    selfTest,
    skillRuntime,
    bin,
    cliVersion: installed.version,
    skillVersion: String(meta.skillVersion ?? ""),
    runtimeVersion,
    skillSource,
  };
}
