import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runClaude } from "./agent.js";
import { compareSets, loadResultSet, renderComparison } from "./compare.js";
import { EvalError } from "./errors.js";
import { parseCompareOptions, parseRunOptions } from "./options.js";
import { runEval, type RunnerDeps } from "./runner.js";
import { acquireLock, readGuard, realExec, realHead } from "./system.js";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(pkgRoot, "..", "..");

const USAGE = `usage: pnpm eval [--task <id>] [--n <1-20>] [--cli <version|dist-tag|x.tgz>] [--grader-cli <version|dist-tag|x.tgz>]
                [--skill <dir>] [--model <name>] [--label <name>]
       pnpm eval:compare <label A> <label B> [--force]

--skill <dir> and a --cli <x.tgz> given as relative paths resolve against the repo root, whatever the current directory is.
`;

export interface MainDeps {
  readGuard: () => string;
  runnerDeps: (guardSource: string) => RunnerDeps;
  resultsDir: string;
  out: (text: string) => void;
  err: (text: string) => void;
}

function defaultDeps(): MainDeps {
  const out = (text: string) => void process.stdout.write(text);
  return {
    readGuard: () => readGuard(pkgRoot),
    runnerDeps: (guardSource) => ({
      exec: realExec,
      agent: runClaude,
      head: realHead,
      now: () => new Date(),
      env: process.env,
      repoRoot,
      pkgRoot,
      guardSource,
      log: (line) => out(`${line}\n`),
      signals: process,
      lock: { acquire: () => acquireLock() },
    }),
    resultsDir: join(pkgRoot, "results"),
    out,
    err: (text) => void process.stderr.write(text),
  };
}

export async function main(argv: string[], overrides: Partial<MainDeps> = {}): Promise<number> {
  const deps: MainDeps = { ...defaultDeps(), ...overrides };
  try {
    const [command, ...rest] = argv;
    if (command === undefined || command === "--help" || command === "help") {
      deps.out(USAGE);
      return command === undefined ? 2 : 0;
    }
    if (command === "run") {
      const opts = parseRunOptions(rest, new Date(), repoRoot);
      const { results, interrupted } = await runEval(opts, deps.runnerDeps(deps.readGuard()));
      if (interrupted) return 130;
      return results.some((r) => !r.valid) ? 1 : 0;
    }
    if (command === "compare") {
      const opts = parseCompareOptions(rest);
      const a = loadResultSet(deps.resultsDir, opts.a);
      const b = loadResultSet(deps.resultsDir, opts.b);
      for (const [label, set] of [[opts.a, a], [opts.b, b]] as const) {
        if (set.length === 0) throw new EvalError(2, `no results under label ${label}`);
      }
      const comparison = compareSets(a, b, { force: opts.force });
      if (comparison.refusals.length > 0) {
        deps.err(`${comparison.refusals.map((r) => `eval: cannot compare: ${r}`).join("\n")}\neval: pass --force to compare anyway\n`);
        return 2;
      }
      deps.out(renderComparison(comparison, { a: opts.a, b: opts.b }));
      return 0;
    }
    throw new EvalError(2, `unknown command: ${command}\n${USAGE}`);
  } catch (error) {
    if (error instanceof EvalError) {
      deps.err(`eval: ${error.message}\n`);
      return error.exitCode;
    }
    deps.err(`eval: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    return 2;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  process.exitCode = await main(process.argv.slice(2));
}
