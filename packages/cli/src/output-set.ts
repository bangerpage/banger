import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { CliError, cannotWrite, errnoOf, printable } from "./errors.js";

/** One folder's worth of output: the new files, written under `from`, and the folder they replace files in. */
export interface StagedSet {
  /** The temporary folder (under the stage) the new files are written to. */
  from: string;
  /** The destination folder. */
  to: string;
  /** The names in `to` this set owns: the ones replaced or deleted when it is committed. */
  owns: (name: string) => boolean;
}

export interface OutputStage {
  dir: string;
}

/** A commit that failed and could not put everything back; the files that were set aside are still in the stage. */
export class OutputRollbackError extends CliError {
  constructor(message: string) {
    super(2, message);
    this.name = "OutputRollbackError";
  }
}

export const STAGE_DIR_PATTERN = /^\.banger-stage-(\d+)$/;
/** A stage moved out of the way because it still holds files set aside; cleanup never removes it. */
const KEPT_DIR_PATTERN = /^\.banger-stage-\d+-kept-\d+$/;
const OLD_DIR = ".old";

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errnoOf(error) !== "ESRCH";
  }
}

async function readEntries(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return [];
    throw error;
  }
}

/** The non-empty `.old` folders in a stage: its own, and those of its language folders. */
async function asideFolders(stage: string): Promise<string[]> {
  const found: string[] = [];
  const candidates = [join(stage, OLD_DIR)];
  for (const entry of await readEntries(stage)) {
    if (entry.isDirectory() && entry.name !== OLD_DIR) candidates.push(join(stage, entry.name, OLD_DIR));
  }
  for (const candidate of candidates) {
    if ((await readEntries(candidate)).length > 0) found.push(candidate);
  }
  return found;
}

function reportAside(asides: readonly string[]): void {
  process.stderr.write(printable(`banger: files an earlier run set aside and could not put back are still in ${asides.join(", ")}\n`));
}

/**
 * Runs `fn` with a stage folder, `<outDir>/.banger-stage-<pid>`, in which the new output is completed before it replaces
 * the earlier one. The stage is on the output's file system, so committing is a rename. It is removed afterwards, success
 * or not, except after an OutputRollbackError, when it holds the earlier files that could not be put back.
 *
 * Stages left by runs that are gone, and an earlier one of this process, are removed first; one whose process is alive is
 * not touched. A stage that still holds files set aside is never removed: it is named on stderr, and when it is this
 * process's own it is first renamed to `.banger-stage-<pid>-kept-<time>` so this run can use the stage name.
 */
export async function withOutputStage<T>(outDir: string, fn: (stage: OutputStage) => Promise<T>): Promise<T> {
  const dir = join(outDir, `.banger-stage-${process.pid}`);
  try {
    for (const entry of await readEntries(outDir)) {
      if (!entry.isDirectory()) continue;
      const path = join(outDir, entry.name);
      if (KEPT_DIR_PATTERN.test(entry.name)) {
        const asides = await asideFolders(path);
        if (asides.length > 0) reportAside(asides);
        continue;
      }
      const match = STAGE_DIR_PATTERN.exec(entry.name);
      if (!match) continue;
      const pid = Number(match[1]);
      if (pid !== process.pid && isAlive(pid)) continue;
      const asides = await asideFolders(path);
      if (asides.length === 0) {
        await rm(path, { recursive: true, force: true });
      } else if (pid === process.pid) {
        const kept = `${path}-kept-${Date.now()}`;
        await rename(path, kept);
        reportAside(asides.map((aside) => kept + aside.slice(path.length)));
      } else {
        reportAside(asides);
      }
    }
  } catch (error) {
    throw cannotWrite(outDir, error);
  }
  let keep = false;
  try {
    return await fn({ dir });
  } catch (error) {
    keep = error instanceof OutputRollbackError;
    throw error;
  } finally {
    if (!keep) await rm(dir, { recursive: true, force: true });
  }
}

/** The set for one language's folder (`sub` is "" for a deck without languages, which writes straight into `outDir`). */
export function stagedSet(stage: OutputStage, outDir: string, sub: string, owns: (name: string) => boolean): StagedSet {
  return { from: sub ? join(stage.dir, sub) : stage.dir, to: sub ? join(outDir, sub) : outDir, owns };
}

/** Writes `name` into the set's stage folder. A failure names the final path, not the stage's. */
export async function stageFile(set: StagedSet, name: string, data: Uint8Array | string): Promise<void> {
  try {
    await mkdir(set.from, { recursive: true });
    await writeFile(join(set.from, name), data);
  } catch (error) {
    throw cannotWrite(join(set.to, name), error);
  }
}

interface Move {
  from: string;
  to: string;
  /** The path in the destination folder this move concerns. */
  final: string;
}

/**
 * Replaces each set's earlier files (the names it owns) with its new ones, all sets as one unit: the earlier files are
 * moved aside, the new ones moved in, and if any step fails everything is moved back. A set with no new files only
 * removes its earlier ones.
 */
export async function commitStaged(sets: readonly StagedSet[]): Promise<void> {
  const moved: Move[] = [];
  let failedPath = sets[0]?.to ?? "";
  try {
    const fresh = new Map<StagedSet, string[]>();
    for (const set of sets) {
      fresh.set(
        set,
        (await readEntries(set.from)).filter((entry) => entry.isFile()).map((entry) => entry.name),
      );
    }
    for (const set of sets) {
      const aside = join(set.from, OLD_DIR);
      for (const entry of await readEntries(set.to)) {
        if (!entry.isFile() || !set.owns(entry.name)) continue;
        failedPath = join(set.to, entry.name);
        await mkdir(aside, { recursive: true });
        await rename(join(set.to, entry.name), join(aside, entry.name));
        moved.push({ from: join(set.to, entry.name), to: join(aside, entry.name), final: join(set.to, entry.name) });
      }
    }
    for (const set of sets) {
      const names = fresh.get(set)!;
      if (names.length === 0) continue;
      await mkdir(set.to, { recursive: true });
      for (const name of names) {
        failedPath = join(set.to, name);
        await rename(join(set.from, name), join(set.to, name));
        moved.push({ from: join(set.from, name), to: join(set.to, name), final: join(set.to, name) });
      }
    }
  } catch (error) {
    const stuck: string[] = [];
    for (const move of moved.reverse()) {
      try {
        await rename(move.to, move.from);
      } catch {
        stuck.push(move.final);
      }
    }
    if (stuck.length > 0) {
      const asides = [...new Set(sets.map((set) => join(set.from, OLD_DIR)))];
      throw new OutputRollbackError(
        `cannot write ${failedPath}: ${error instanceof Error ? error.message : String(error)}\n` +
          `and could not put back: ${stuck.join(", ")}; the earlier files are in ${asides.join(", ")}`,
      );
    }
    throw cannotWrite(failedPath, error);
  }
}

/** Writes `target` through a temporary file in the same folder, so a failure leaves the earlier file as it was. */
export async function writeFileAtomic(target: string, data: Uint8Array | string): Promise<void> {
  const tmp = join(dirname(target), `.${basename(target)}.banger-${process.pid}.tmp`);
  try {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(tmp, data);
    await rename(tmp, target);
  } catch (error) {
    await rm(tmp, { force: true });
    throw cannotWrite(target, error);
  }
}
