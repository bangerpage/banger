import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { gradeEnv, generateEnv, LIMITS, setupEnv, type AgentRunner } from "./agent.js";
import { findDraft, isRealDir, parseSelfReport } from "./draft.js";
import { EvalError } from "./errors.js";
import type { RunOptions } from "./options.js";
import {
  buildResult,
  expectationsFor,
  expectationsMet,
  judgeDeckOutcome,
  judgeValidity,
  summarizeCheck,
  usesOf,
  type CheckJson,
  type RunResult,
} from "./result.js";
import { cliInstallSpec, commandFailure, configDirFor, prepareRunDir, readInstalledCli, type Exec, type HeadFn, type RunDir } from "./rundir.js";
import { compactTranscriptLine, scrubContextFrom, scrubText, type ScrubContext } from "./scrub.js";
import { claudeProjectSlug } from "./slug.js";
import { fullPrompt, loadTasks, taskHash, type LoadedTask } from "./task.js";
import { createTranscriptParser, scoreProcess, type TranscriptFacts } from "./transcript.js";

/** The agent runs in its own process group, so it outlives the harness unless the harness stops it on each of these. */
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type StopSignal = (typeof STOP_SIGNALS)[number];

export interface SignalSource {
  on(event: StopSignal, fn: () => void): unknown;
  off(event: StopSignal, fn: () => void): unknown;
}

export interface RunnerDeps {
  exec: Exec;
  agent: AgentRunner;
  head: HeadFn;
  now: () => Date;
  env: NodeJS.ProcessEnv;
  repoRoot: string;
  pkgRoot: string;
  guardSource: string;
  log: (line: string) => void;
  signals: SignalSource;
  lock: { acquire(): () => void };
}

export interface Grader {
  dir: string;
  bin: string;
  version: string;
}

const sha12 = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 12);
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Thrown to unwind `runEval` when a stop signal arrives between steps. */
class Interrupted extends Error {}

async function resolveCli(value: string, exec: Exec, childEnv: NodeJS.ProcessEnv, scrubEnv: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  if (value.endsWith(".tgz") || EXACT_VERSION.test(value)) return value;
  const res = await exec("npm", ["view", `@bangerpage/cli@${value}`, "version"], { cwd, env: childEnv, timeoutMs: LIMITS.commandMs.npmView });
  if (res.aborted) throw new Interrupted();
  if (res.code !== 0) throw commandFailure("npm view", res, scrubEnv, []);
  const version = res.stdout.trim().split("\n").pop()?.trim() ?? "";
  if (!EXACT_VERSION.test(version)) throw new EvalError(2, `npm view @bangerpage/cli@${value} did not give one version: ${res.stdout.trim().slice(0, 80)}`);
  return version;
}

const describeCli = (resolved: string): string => (resolved.endsWith(".tgz") ? resolved : `@bangerpage/cli@${resolved}`);

export async function runEval(opts: RunOptions, deps: RunnerDeps): Promise<{ labelDir: string; results: RunResult[]; interrupted: boolean }> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const name of STOP_SIGNALS) deps.signals.on(name, abort);
  const labelDir = join(deps.pkgRoot, "results", opts.label);
  const results: RunResult[] = [];
  let release: (() => void) | undefined;
  let graderDir: string | undefined;
  try {
    release = deps.lock.acquire();
    const tasks = loadTasks(join(deps.pkgRoot, "tasks"), opts.task);
    const exec: Exec = (c, a, o) => deps.exec(c, a, { ...o, signal: controller.signal });
    const setup = setupEnv(deps.env);
    const here = { cwd: deps.pkgRoot, env: setup };

    const version = await exec("claude", ["--version"], { ...here, timeoutMs: LIMITS.commandMs.claudeVersion });
    if (controller.signal.aborted) throw new Interrupted();
    if (version.code !== 0) throw new EvalError(2, "claude is not available: `claude --version` failed");

    const cliResolved = await resolveCli(opts.cli, exec, setup, deps.env, deps.pkgRoot);
    deps.log(`cli: ${describeCli(cliResolved)}`);
    const graderResolved = opts.graderCli === undefined ? cliResolved : await resolveCli(opts.graderCli, exec, setup, deps.env, deps.pkgRoot);

    // A separate copy for the final check and snap, so a change of the builder's version does not change how decks are counted.
    graderDir = mkdtempSync(join(tmpdir(), "banger-eval-grader-"));
    writeFileSync(join(graderDir, "package.json"), `${JSON.stringify({ name: "banger-eval-grader", private: true })}\n`);
    const install = await exec("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", cliInstallSpec(graderResolved)], {
      cwd: graderDir,
      env: setup,
      timeoutMs: LIMITS.commandMs.npmInstall,
    });
    if (install.aborted) throw new Interrupted();
    if (install.code !== 0) throw commandFailure("npm install (grader)", install, deps.env, []);
    const installed = readInstalledCli(graderDir);
    const grader: Grader = { dir: graderDir, bin: installed.bin, version: installed.version };
    deps.log(`grader: @bangerpage/cli@${grader.version}`);

    mkdirSync(join(deps.pkgRoot, "results"), { recursive: true });
    try {
      mkdirSync(labelDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new EvalError(2, `label already exists: ${opts.label}`);
      throw new EvalError(2, `cannot create ${labelDir}: ${(error as Error).message}`);
    }

    const total = tasks.length * opts.n;
    let index = 0;
    for (let k = 1; k <= opts.n; k++) {
      for (const task of tasks) {
        if (controller.signal.aborted) throw new Interrupted();
        const result = await runOne(task, k, { ...opts, cliResolved }, grader, deps, labelDir, controller.signal);
        if (result === null) throw new Interrupted();
        results.push(result);
        deps.log(summaryLine(result, ++index, total));
      }
    }
    deps.log(`saved: ${labelDir}`);
    return { labelDir, results, interrupted: false };
  } catch (error) {
    if (error instanceof Interrupted || (controller.signal.aborted && !(error instanceof EvalError))) return { labelDir, results, interrupted: true };
    throw error;
  } finally {
    for (const name of STOP_SIGNALS) deps.signals.off(name, abort);
    if (graderDir) rmSync(graderDir, { recursive: true, force: true });
    release?.();
  }
}

function summaryLine(r: RunResult, index: number, total: number): string {
  const usd = r.cost.usd === null ? "?" : r.cost.usd.toFixed(2);
  const head = `[${index}/${total}] ${r.task}-${r.k} ${r.valid ? "valid" : "INVALID"} deck=${r.deckOutcome ?? "-"} expect=${expectationsMet(r.expectations) ? "met" : "unmet"}`;
  const check = `warnings=${r.check?.warningsDeduped ?? "-"}(raw ${r.check?.warnings ?? "-"}) failed=${r.check?.failed ?? "-"}`;
  const process = `internalReads=${r.process.internalReads} checkRuns=${r.process.checkRuns} turns=${r.process.turns}`;
  const tail = `cost=$${usd}(${r.auth || "-"}) time=${r.durationSec}s`;
  return `${[head, check, process, tail].join(" ")}${r.valid ? "" : ` reasons=${r.invalidReasons.join(",")}`}${r.agent.limitHit ? ` limit=${r.agent.limitHit}` : ""}`;
}

const TEXT_EXT = new Set([".html", ".svg", ".css", ".js", ".json", ".md"]);
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const TOP_SKIP = new Set(["node_modules", "source", "package.json", "package-lock.json"]);

/**
 * Copies what the AI made: an allowlist of extensions, nothing hidden, no symlinks. Text is scrubbed into `sharedTo`;
 * images cannot be scrubbed, so they go to `localTo` under the same relative path.
 */
function copyDeck(from: string, sharedTo: string, localTo: string, ctx: ScrubContext, top = true): void {
  for (const entry of readdirSync(from)) {
    if (entry.startsWith(".") || (top && TOP_SKIP.has(entry))) continue;
    const path = join(from, entry);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      copyDeck(path, join(sharedTo, entry), join(localTo, entry), ctx, false);
      continue;
    }
    const ext = extname(entry).toLowerCase();
    if (!stat.isFile() || (!TEXT_EXT.has(ext) && !IMAGE_EXT.has(ext))) continue;
    if (TEXT_EXT.has(ext)) {
      mkdirSync(sharedTo, { recursive: true });
      writeFileSync(join(sharedTo, entry), scrubText(readFileSync(path, "utf8"), ctx));
    } else {
      mkdirSync(localTo, { recursive: true });
      copyFileSync(path, join(localTo, entry));
    }
  }
}

function pngsUnder(dir: string): string[] {
  if (!isRealDir(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pngsUnder(join(dir, e.name)).map((f) => join(e.name, f)) : e.isFile() && e.name.endsWith(".png") ? [e.name] : []));
}

export async function runOne(
  task: LoadedTask,
  k: number,
  opts: RunOptions & { cliResolved: string },
  grader: Grader,
  deps: RunnerDeps,
  labelDir: string,
  signal: AbortSignal,
): Promise<RunResult | null> {
  const id = `${task.def.id}-${k}`;
  const partial = join(labelDir, `.${id}.partial`);
  const resultDir = join(labelDir, id);
  const exec: Exec = (c, a, o) => deps.exec(c, a, { ...o, signal });
  let runDir: RunDir | null = null;
  let configDir: { dir: string; perRun: boolean } | null = null;
  let keepPartial = false;
  try {
    mkdirSync(partial, { recursive: true });
    const prompt = fullPrompt(task.def);
    const base = {
      label: opts.label,
      task,
      k,
      opts,
      cliResolved: opts.cliResolved,
      graderVersion: grader.version,
      promptHash: sha12(prompt),
      taskHash: taskHash(task),
    };
    const commit = (result: RunResult, scrub: ScrubContext): RunResult => {
      try {
        writeFileSync(join(partial, "result.json"), scrubText(`${JSON.stringify(result, null, 2)}\n`, scrub));
        renameSync(partial, resultDir);
      } catch (error) {
        keepPartial = true;
        throw new EvalError(2, `cannot save ${id}: ${(error as Error).message}; the partial result is kept at ${partial}`);
      }
      return result;
    };

    // Preparing needs the registry, so one failure is retried; a second one costs this run only.
    let prepareError: unknown;
    for (let attempt = 1; attempt <= 2 && runDir === null; attempt++) {
      try {
        runDir = await prepareRunDir({ task, cli: opts.cliResolved, skill: opts.skill, repoRoot: deps.repoRoot, guardSource: deps.guardSource, exec, head: deps.head, env: deps.env, setupEnv: setupEnv(deps.env) });
      } catch (error) {
        if (signal.aborted) return null;
        prepareError = error;
      }
    }
    if (signal.aborted) return null;
    if (runDir === null) {
      const scrub = scrubContextFrom(deps.env, []);
      writeFileSync(join(partial, "transcript.jsonl"), "");
      const result = buildResult({
        ...base,
        runDir: null,
        startedAt: deps.now().toISOString(),
        agent: null,
        facts: null,
        metrics: null,
        deck: null,
        check: null,
        snap: null,
        selfReport: null,
        expectations: null,
        uses: null,
        validity: { valid: false, invalidReasons: ["harness-error"], limitHit: null },
        extraInvalid: ["harness-error"],
        leftoverProcesses: false,
      });
      result.harnessError = scrubText(prepareError instanceof Error ? `${prepareError.name}: ${prepareError.message}` : String(prepareError), scrub);
      return commit(result, scrub);
    }
    const run = runDir;
    const dirs = [run.dir, run.realDir];
    const scrub = scrubContextFrom(deps.env, dirs);
    configDir = configDirFor(deps.env, run.realDir);
    const generate = generateEnv(deps.env, run.realDir, configDir);
    const grade = gradeEnv(deps.env, run.realDir);
    const ran = { ...base, runDir: run, startedAt: deps.now().toISOString() };

    const earlyInvalid = [...(run.selfTest.ok ? [] : ["hook-selftest-failed"]), ...(run.skillRuntime?.mismatch ? ["skill-runtime-mismatch"] : [])];
    if (earlyInvalid.length > 0) {
      writeFileSync(join(partial, "transcript.jsonl"), "");
      return commit(
        buildResult({
          ...ran,
          agent: null,
          facts: null,
          metrics: null,
          deck: null,
          check: null,
          snap: null,
          selfReport: null,
          expectations: null,
          uses: null,
          validity: { valid: false, invalidReasons: earlyInvalid, limitHit: null },
          extraInvalid: earlyInvalid,
          leftoverProcesses: false,
        }),
        scrub,
      );
    }

    // Written while the agent runs, so a failure in the steps below still leaves the transcript.
    const rawPath = join(partial, "transcript.raw.jsonl");
    const rawFd = openSync(rawPath, "w");
    const parser = createTranscriptParser();
    let sinkError: { error: unknown } | undefined;
    const onStdoutLine = (line: string) => {
      if (sinkError) return;
      try {
        parser.push(line);
        writeSync(rawFd, `${line === "" ? "" : scrubText(compactTranscriptLine(line), scrub)}\n`);
      } catch (error) {
        sinkError = { error };
      }
    };
    let agent: Awaited<ReturnType<AgentRunner>>;
    try {
      agent = await deps.agent({ runDir: run.realDir, prompt, model: opts.model, env: generate, signal, onStdoutLine });
    } finally {
      closeSync(rawFd);
    }
    if (agent.aborted || signal.aborted) return null;

    let staged: RunResult | undefined;
    let failure: unknown;
    let facts: TranscriptFacts | null = null;
    let metrics: ReturnType<typeof scoreProcess> | null = null;
    try {
      if (sinkError) throw sinkError.error;
      const parsed = parser.finish();
      facts = parsed.facts;
      metrics = scoreProcess(parsed.events, facts, { runDirs: dirs, home: homedir(), configDirs: [configDir.dir] });

      const deckFile = join(run.dir, "index.html");
      const deckFound = existsSync(deckFile);
      let checkRun: Awaited<ReturnType<Exec>> | null = null;
      if (deckFound) {
        checkRun = await exec("node", [grader.bin, "check", "--json"], { cwd: run.dir, env: grade, timeoutMs: LIMITS.commandMs.check });
        if (signal.aborted || checkRun.aborted) return null;
      }
      const deck = judgeDeckOutcome({
        deckFound,
        check: checkRun && {
          exitCode: checkRun.code,
          timedOut: checkRun.timedOut === true,
          stdout: checkRun.stdout,
          stderr: checkRun.stderr,
          outputLimited: checkRun.outputLimit != null,
        },
      });
      const extraInvalid: string[] = deck.invalidReason ? [deck.invalidReason] : [];
      const check = deck.deckOutcome === "ok" && checkRun ? summarizeCheck(JSON.parse(checkRun.stdout) as CheckJson) : null;

      let snap: RunResult["snap"] = null;
      let snapRes: Awaited<ReturnType<Exec>> | null = null;
      const snapDir = join(run.realDir, ".snap");
      // `snap` writes into `.snap` and removes old pictures there, so it must not be a link to somewhere else.
      const snapDirUnsafe = lstatSync(snapDir, { throwIfNoEntry: false }) !== undefined && !isRealDir(snapDir);
      if (deck.deckOutcome === "ok" && snapDirUnsafe) {
        snap = { exitCode: null, files: 0 };
        extraInvalid.push("snap-failed");
      } else if (deck.deckOutcome === "ok") {
        const res = await exec("node", [grader.bin, "snap", "--steps", "all", "--out-dir", snapDir], { cwd: run.dir, env: grade, timeoutMs: LIMITS.commandMs.snap });
        snapRes = res;
        if (signal.aborted || res.aborted) return null;
        const files = pngsUnder(snapDir);
        snap = { exitCode: res.code, files: files.length };
        // Exit 1 with pictures means the deck's own ready failures, which `check` already reports.
        if (res.outputLimit != null || res.code === null || res.timedOut || (res.code !== 0 && res.code !== 1) || files.length === 0) extraInvalid.push("snap-failed");
      }

      const leftover = [agent, checkRun, snapRes].some((r) => r?.leftoverProcesses === true);
      if (leftover) extraInvalid.push("process-leftover");

      const draft = findDraft(run.dir);
      const selfReport = parseSelfReport(draft?.text ?? null);
      const html = deckFound ? readFileSync(deckFile, "utf8") : null;
      const expectations = expectationsFor(task.def, deck.deckOutcome === "ok" ? html : null, check?.stops ?? null);
      const validity = judgeValidity({ agent, facts, extraInvalid, cliVersion: run.cliVersion, metrics });
      staged = buildResult({ ...ran, agent, facts, metrics, deck, check, snap, selfReport, expectations, uses: html === null ? null : usesOf(html), validity, extraInvalid, leftoverProcesses: leftover });

      if (draft) writeFileSync(join(partial, "draft.md"), scrubText(draft.text, scrub));
      for (const rel of pngsUnder(snapDir)) {
        mkdirSync(join(partial, "local", "snap", ...rel.split("/").slice(0, -1)), { recursive: true });
        copyFileSync(join(snapDir, rel), join(partial, "local", "snap", rel));
      }
      copyDeck(run.dir, join(partial, "deck"), join(partial, "local", "deck"), scrub);
      renameSync(join(partial, "transcript.raw.jsonl"), join(partial, "transcript.jsonl"));
    } catch (error) {
      failure = error;
    }
    if (staged && failure === undefined) return commit(staged, scrub);

    const message = failure instanceof Error ? `${failure.name}: ${failure.message.split("\n")[0]}\n${(failure.stack ?? "").split("\n").slice(1, 6).join("\n")}` : String(failure);
    const result = buildResult({
      ...ran,
      agent,
      facts,
      metrics,
      deck: null,
      check: null,
      snap: null,
      selfReport: null,
      expectations: null,
      uses: null,
      validity: { valid: false, invalidReasons: ["harness-error"], limitHit: null },
      extraInvalid: ["harness-error"],
      leftoverProcesses: agent.leftoverProcesses,
    });
    result.harnessError = scrubText(message, scrub);
    return commit(result, scrub);
  } finally {
    if (runDir) {
      rmSync(runDir.dir, { recursive: true, force: true });
      rmSync(runDir.realDir, { recursive: true, force: true });
      if (configDir && !configDir.perRun) {
        for (const dir of new Set([runDir.dir, runDir.realDir])) {
          const slug = claudeProjectSlug(dir);
          if (slug.includes("banger-eval-")) rmSync(join(configDir.dir, "projects", slug), { recursive: true, force: true });
        }
      }
    }
    if (!keepPartial) rmSync(partial, { recursive: true, force: true });
  }
}
