import { join } from "node:path";
import { checkLangOption, deckFile, parseArgsStrict } from "../args.js";
import { captureState, expandStates, forEachLanguage, formatReadyFailure, parseStopFile, stopFileName } from "../capture.js";
import { CliError } from "../errors.js";
import { commitStaged, stageFile, withOutputStage, writeFileAtomic, type OutputStage, type StagedSet } from "../output-set.js";
import { snapDiff } from "../diff.js";
import { snapSheet } from "../sheet.js";

const USAGE = "usage: banger snap [file] [--stop N] [--step M|last] [--steps last|all] [--out path] [--out-dir dir] [--scale 1|2] [--lang <language>|all] [--sheet] [--diff <baseline>] [--json]";

function parseCount(name: string, value: string): number {
  if (!/^\d+$/.test(value)) throw new CliError(2, `invalid --${name}: ${value}`);
  return Number(value);
}

/**
 * `--sheet` and `--diff` write only their own pages, so the options that pick one state or one file make no sense with
 * them, and neither do the two together (exit 2).
 */
export function checkSnapModes(values: {
  sheet?: boolean;
  diff?: string;
  json?: boolean;
  stop?: string;
  step?: string;
  out?: string;
  scale?: string;
}): void {
  if (values.diff !== undefined && values.diff === "") throw new CliError(2, "--diff needs a baseline");
  if (values.sheet && values.diff !== undefined) throw new CliError(2, "--sheet cannot be used with --diff");
  if (values.sheet && values.json) throw new CliError(2, "--sheet cannot be used with --json");
  if (values.json && values.diff === undefined) throw new CliError(2, "--json requires --diff");
  const mode = values.sheet ? "sheet" : values.diff !== undefined ? "diff" : undefined;
  if (mode === undefined) return;
  for (const name of ["stop", "step", "out", "scale"] as const) {
    if (values[name] !== undefined) throw new CliError(2, `--${mode} cannot be used with --${name}`);
  }
}

export async function runSnap(argv: string[]): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const { values, positionals } = parseArgsStrict(argv, {
    stop: { type: "string" },
    step: { type: "string" },
    steps: { type: "string" },
    out: { type: "string" },
    "out-dir": { type: "string" },
    scale: { type: "string" },
    lang: { type: "string" },
    sheet: { type: "boolean" },
    diff: { type: "string" },
    json: { type: "boolean" },
  });
  const file = deckFile(positionals, USAGE);
  if (values.scale !== undefined && values.scale !== "1" && values.scale !== "2") {
    throw new CliError(2, `invalid --scale: ${values.scale} (expected 1 or 2)`);
  }
  const scale = values.scale === "2" ? 2 : 1;
  if (values.stop === undefined && values.step !== undefined) throw new CliError(2, "--step requires --stop");
  if (values.steps !== undefined && values.steps !== "last" && values.steps !== "all") {
    throw new CliError(2, `invalid --steps: ${values.steps} (expected last or all)`);
  }
  if (values.steps !== undefined && values.stop !== undefined) throw new CliError(2, "--steps cannot be used with --stop");
  const selection = values.steps === "all" ? "all" : "last";
  if (values.stop === undefined && values.out !== undefined) throw new CliError(2, "--out requires --stop; use --out-dir");
  const stop = values.stop === undefined ? undefined : parseCount("stop", values.stop);
  const stepArg = values.step === undefined || values.step === "last" ? "last" : parseCount("step", values.step);
  const outDir = values["out-dir"] ?? "snap";
  checkLangOption(values.lang, values.out);
  checkSnapModes(values);
  if (values.sheet) return snapSheet(file, { lang: values.lang, selection, outDir });
  if (values.diff !== undefined) {
    return snapDiff(file, { baseline: values.diff, lang: values.lang, selection, outDir, json: values.json === true });
  }

  const failures = new Set<string>();
  const forEachRun = async (
    stage: OutputStage | undefined,
    sets: StagedSet[],
  ): Promise<void> => {
    await forEachLanguage(file, values.lang, { scale }, async (session, run) => {
      let only;
      if (stop !== undefined) {
        const info = session.path[stop];
        if (!info) throw new CliError(2, `--stop ${stop} is out of range (the deck has ${session.path.length} stops)`);
        const step = stepArg === "last" ? info.steps : stepArg;
        if (step > info.steps) throw new CliError(2, `--step ${step} is out of range (stop ${stop} has ${info.steps} steps)`);
        only = { stop, step };
      }
      const states = expandStates(session.path, selection, only);
      const sub = run.tag !== "" ? run.language : "";
      const set: StagedSet | undefined = stage && {
        from: sub ? join(stage.dir, sub) : stage.dir,
        to: sub ? join(outDir, sub) : outDir,
        owns: (name) => parseStopFile(name) !== null,
      };
      if (set) sets.push(set);
      for (const ref of states) {
        const report = await session.goto(ref);
        for (const failure of report.failed) failures.add(`${run.tag}${formatReadyFailure(failure)}`);
        const png = await captureState(session, ref);
        if (set) await stageFile(set, stopFileName(ref.stop, ref.step), png);
        else await writeFileAtomic((values.out as string | undefined) || join(sub ? join(outDir, sub) : outDir, stopFileName(ref.stop, ref.step)), png);
      }
      return undefined;
    });
  };
  if (stop !== undefined) {
    await forEachRun(undefined, []);
  } else {
    await withOutputStage(outDir, async (stage) => {
      const sets: StagedSet[] = [];
      await forEachRun(stage, sets);
      await commitStaged(sets);
    });
  }
  for (const line of failures) process.stderr.write(`${line}\n`);
  return failures.size > 0 ? 1 : 0;
}
