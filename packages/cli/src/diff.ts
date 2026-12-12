import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  captureState,
  expandStates,
  forEachLanguage,
  formatReadyFailure,
  padIndex,
  parseStopFile,
  withCapture,
  type LanguageRun,
  type StepSelection,
  type StopRef,
} from "./capture.js";
import type { StopInfo } from "./core-package.js";
import { CliError } from "./errors.js";
import { commitStaged, stageFile, withOutputStage, type StagedSet } from "./output-set.js";
import { chunk, renderShots, truncateLabel, LABEL_FRAME_MAX } from "./sheet.js";
import {
  compareImages,
  composeGrid,
  DIFF_FILE_PATTERN,
  DIFF_MIN_CLUSTER,
  DIFF_TOLERANCE_FOLDER,
  DIFF_TOLERANCE_SAME_CHROME,
  FRAME_SIZE,
  pageFileName,
  readPngSize,
  withWorkbench,
  type GridCell,
  type Workbench,
} from "./workbench.js";

/** `--diff` keeps every state of the current deck in memory (a few hundred KB each). */
export const DIFF_MAX_STATES = 1000;
const DIFF_ROWS_PER_PAGE = 4;
const DIFF_FRAME_TEXT_MAX = 40;
const INDEX_NOTE = "note: matched by stop index; inserted or removed stops make later stops look changed";

export type Baseline = { kind: "git"; rev: string } | { kind: "folder"; dir: string } | { kind: "html"; file: string };

export function parseBaseline(spec: string): Baseline {
  if (spec === "") throw new CliError(2, "--diff needs a baseline");
  if (spec.startsWith("git:")) {
    const rev = spec.slice(4);
    if (rev === "" || rev.startsWith("-")) throw new CliError(2, `invalid git revision: ${JSON.stringify(rev)}`);
    return { kind: "git", rev };
  }
  if (existsSync(spec)) {
    const stats = statSync(spec);
    if (stats.isDirectory()) return { kind: "folder", dir: spec };
    if (stats.isFile()) return { kind: "html", file: spec };
  }
  throw new CliError(2, `baseline not found: ${spec} (write a git revision as git:<rev>, for example git:HEAD)`);
}

export interface StateId {
  /** The key states are matched by (internal). */
  key: string;
  /** For display: `intro#0`, `intro#0@2`, `overview#0`, `stop-001`, `stop-001@2`. */
  display: string;
  /** The frame id, `"overview"`, or undefined for a baseline read from a folder. */
  frame: string | undefined;
  /** The stop's position in the path. */
  index: number;
  step: number;
}

const OVERVIEW_KEY = "\0overview";

/**
 * Identifies each state. By `"frame"` a stop is its frame id plus how many stops of that frame came before it (a
 * frame can have several stops, and an overview has no frame); by `"index"` it is the stop's position. The step is
 * part of the key only for `--steps all`.
 */
export function stateIds(
  path: ReadonlyArray<Pick<StopInfo, "kind" | "frame">>,
  states: StopRef[],
  selection: StepSelection,
  by: "frame" | "index",
): StateId[] {
  const seen = new Map<string, number>();
  const frameKeys: string[] = [];
  const occurrence: number[] = [];
  path.forEach((stop, i) => {
    const frameKey = stop.kind === "overview" || typeof stop.frame !== "string" ? OVERVIEW_KEY : stop.frame;
    frameKeys.push(frameKey);
    const count = seen.get(frameKey) ?? 0;
    occurrence.push(count);
    seen.set(frameKey, count + 1);
  });
  return states.map((ref) => {
    const stepPart = selection === "all" ? ref.step : null;
    const frameKey = frameKeys[ref.stop] ?? OVERVIEW_KEY;
    const frame = frameKey === OVERVIEW_KEY ? "overview" : frameKey;
    const suffix = stepPart === null ? "" : `@${stepPart}`;
    if (by === "frame") {
      return {
        key: JSON.stringify([frameKey, occurrence[ref.stop], stepPart]),
        display: `${frame}#${occurrence[ref.stop]}${suffix}`,
        frame,
        index: ref.stop,
        step: ref.step,
      };
    }
    return { key: JSON.stringify(["#", ref.stop, stepPart]), display: `stop-${padIndex(ref.stop)}${suffix}`, frame, index: ref.stop, step: ref.step };
  });
}

/** The states of a snap folder's PNGs, keyed by stop number only (the file names carry no frame id). */
export function folderIds(
  files: ReadonlyArray<{ stop: number; step: number; path: string }>,
  selection: StepSelection,
): Array<StateId & { path: string }> {
  let chosen = files;
  if (selection === "last") {
    const last = new Map<number, { stop: number; step: number; path: string }>();
    for (const file of files) {
      const best = last.get(file.stop);
      if (!best || file.step > best.step) last.set(file.stop, file);
    }
    chosen = [...last.values()].sort((a, b) => a.stop - b.stop);
  }
  return chosen.map((file) => {
    const stepPart = selection === "all" ? file.step : null;
    return {
      key: JSON.stringify(["#", file.stop, stepPart]),
      display: `stop-${padIndex(file.stop)}${stepPart === null ? "" : `@${stepPart}`}`,
      frame: undefined,
      index: file.stop,
      step: file.step,
      path: file.path,
    };
  });
}

export function pairStates<B extends StateId>(
  before: B[],
  after: StateId[],
): { paired: Array<[B, StateId]>; added: StateId[]; removed: B[] } {
  const byKey = new Map(before.map((b) => [b.key, b]));
  const paired: Array<[B, StateId]> = [];
  const added: StateId[] = [];
  const used = new Set<string>();
  for (const a of after) {
    const b = byKey.get(a.key);
    if (b && !used.has(a.key)) {
      used.add(a.key);
      paired.push([b, a]);
    } else {
      added.push(a);
    }
  }
  return { paired, added, removed: before.filter((b) => !used.has(b.key)) };
}

export interface DiffItem {
  language?: string;
  key: string;
  status: "changed" | "added" | "removed" | "unchanged";
  frame?: string;
  before?: { index: number; step: number };
  after?: { index: number; step: number };
  diffPixels?: number;
  diffRatio?: number;
  bbox?: { x: number; y: number; width: number; height: number };
}

export interface DiffReport {
  items: DiffItem[];
  summary: { changed: number; added: number; removed: number; unchanged: number };
  matchedBy: "frame" | "index";
  failed: string[];
  images: string[];
  baselineFailed: number;
  baselineMissingLanguages: string[];
}

export function summarize(items: readonly DiffItem[]): DiffReport["summary"] {
  const summary = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const item of items) summary[item.status]++;
  return summary;
}

/** The text output: one line per changed, added or removed state, the pages written, then the summary. */
export function formatDiffLines(
  report: DiffReport,
  opts: { tags: Readonly<Record<string, string>>; selection: StepSelection; pages: ReadonlyArray<{ path: string; stops: number[] }> },
): string[] {
  const lines: string[] = [];
  const stepText = (step: number) => (opts.selection === "last" ? "last" : String(step));
  const frameText = (frame: string) => JSON.stringify(truncateLabel(frame, DIFF_FRAME_TEXT_MAX));
  for (const item of report.items) {
    if (item.status === "unchanged") continue;
    const tag = opts.tags[item.language ?? ""] ?? "";
    const frame = item.frame === undefined ? "" : ` ${frameText(item.frame)}`;
    if (item.status === "changed") {
      const was = item.before!.index !== item.after!.index ? ` (was ${item.before!.index})` : "";
      const ratio = ((item.diffRatio ?? 0) * 100).toFixed(2);
      const box = item.bbox;
      const where = box ? ` (x ${box.x}-${box.x + box.width - 1}, y ${box.y}-${box.y + box.height - 1})` : "";
      lines.push(`${tag}changed: stop ${item.after!.index}${was}${frame} step ${stepText(item.after!.step)}  ${ratio}%${where}`);
    } else if (item.status === "added") {
      lines.push(`${tag}added: stop ${item.after!.index}${frame} step ${stepText(item.after!.step)}`);
    } else {
      lines.push(`${tag}removed: stop ${item.before!.index}${frame} step ${stepText(item.before!.step)}`);
    }
  }
  for (const page of opts.pages) lines.push(`wrote ${page.path} (stops ${page.stops.join(", ")})`);
  if (report.matchedBy === "index") lines.push(INDEX_NOTE);
  const { changed, added, removed, unchanged } = report.summary;
  const identical = changed === 0 && added === 0 && removed === 0 ? " (identical)" : "";
  lines.push(`${changed} changed, ${added} added, ${removed} removed, ${unchanged} unchanged${identical}`);
  return lines;
}

function run(command: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    execFile(command, args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr }));
      else resolvePromise({ stdout, stderr });
    });
  });
}

const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";

/**
 * Extracts the tracked files of `file`'s folder at `rev` into a temporary directory and runs `fn` with the deck's
 * path there. Only the resolved commit's SHA reaches git after the first lookup; the directory is always removed.
 */
export async function withGitDeck<T>(rev: string, file: string, fn: (deck: string) => Promise<T>): Promise<T> {
  const dir = dirname(resolve(file));
  const git = async (cwd: string, args: string[]) => {
    try {
      return (await run("git", ["-C", cwd, ...args])).stdout;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new CliError(2, "git is required for --diff git:<rev>");
      throw error;
    }
  };
  let top: string;
  let prefix: string;
  try {
    top = (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
    prefix = (await git(dir, ["rev-parse", "--show-prefix"])).replace(/\n$/, "");
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(2, `${dir} is not in a git repository; give --diff an HTML file or a snap folder instead`);
  }
  let sha: string;
  try {
    sha = (await git(top, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`])).trim();
  } catch {
    throw new CliError(2, `unknown git revision: ${rev}`);
  }
  if (sha === "") throw new CliError(2, `unknown git revision: ${rev}`);
  const name = `${prefix}${basename(file)}`;
  try {
    await git(top, ["cat-file", "-e", `${sha}:${name}`]);
  } catch {
    throw new CliError(2, `${name} does not exist at ${rev}`);
  }
  const tmp = await mkdtemp(join(tmpdir(), "banger-diff-"));
  try {
    const tree = join(tmp, "tree");
    await mkdir(tree);
    const pathspec = prefix === "" ? "." : `:(literal)${prefix}`;
    try {
      await git(top, ["archive", "--format=tar", "-o", join(tmp, "deck.tar"), sha, "--", pathspec]);
    } catch (error) {
      if (error instanceof CliError) throw error;
      throw new CliError(2, `git archive failed: ${firstLine((error as { stderr?: string }).stderr ?? "")}`);
    }
    try {
      await run("tar", ["-xf", join(tmp, "deck.tar"), "-C", tree]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new CliError(2, "tar is required for --diff git:<rev>; give --diff an HTML file or a snap folder instead");
      }
      throw new CliError(2, `tar failed: ${firstLine((error as { stderr?: string }).stderr ?? "")}`);
    }
    return await fn(join(tree, prefix, basename(file)));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export interface SnapFolder {
  /** The folder actually read. */
  dir: string;
  /** The language folder was chosen although the flat folder also holds stop PNGs (they were not read). */
  shadowedFlat: boolean;
  files: Array<{ stop: number; step: number; path: string }>;
}

async function listStopFiles(dir: string): Promise<SnapFolder["files"]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return [];
    throw error;
  }
  const files: SnapFolder["files"] = [];
  for (const entry of entries) {
    const ref = entry.isFile() ? parseStopFile(entry.name) : null;
    if (ref) files.push({ ...ref, path: join(dir, entry.name) });
  }
  return files.sort((a, b) => a.stop - b.stop || a.step - b.step);
}

/**
 * Finds the stop PNGs a `snap` run left for `language`: in `<dir>/<language>/` when that holds any, otherwise in `<dir>`
 * itself when the deck has no languages or `flatAllowed` (a single-language snap writes flat). `null` means the
 * baseline has nothing for this language.
 */
export async function loadSnapFolder(dir: string, language: string, flatAllowed: boolean): Promise<SnapFolder | null> {
  if (language !== "") {
    const languageDir = join(dir, language);
    const files = await listStopFiles(languageDir);
    if (files.length > 0) return { dir: languageDir, shadowedFlat: (await listStopFiles(dir)).length > 0, files };
  }
  if (language === "" || flatAllowed) {
    const files = await listStopFiles(dir);
    if (files.length === 0) throw new CliError(2, `no stop-NNN-step-MMM.png files in ${dir}`);
    return { dir, shadowedFlat: false, files };
  }
  return null;
}

export interface DiffOptions {
  baseline: string;
  lang: string | undefined;
  selection: StepSelection;
  outDir: string;
  json: boolean;
}

export async function snapDiff(file: string, opts: DiffOptions): Promise<number> {
  const baseline = parseBaseline(opts.baseline);
  if (baseline.kind === "git") {
    return withGitDeck(baseline.rev, file, (deck) => compareDecks(file, { kind: "html", file: deck }, opts));
  }
  return compareDecks(file, baseline, opts);
}

interface CurrentLanguage {
  run: LanguageRun;
  languages: string[];
  ids: StateId[];
  pngs: Map<string, Buffer>;
}

interface ChangedPair {
  item: DiffItem;
  before: Buffer;
  after: Buffer;
  beforeId: StateId;
  afterId: StateId;
  frame: string;
  ratio: number;
  bbox: NonNullable<DiffItem["bbox"]>;
}

async function compareDecks(file: string, baseline: Exclude<Baseline, { kind: "git" }>, opts: DiffOptions): Promise<number> {
  const matchedBy = baseline.kind === "folder" ? "index" : "frame";
  const tolerance = baseline.kind === "folder" ? DIFF_TOLERANCE_FOLDER : DIFF_TOLERANCE_SAME_CHROME;
  const failures = new Set<string>();
  const items: DiffItem[] = [];
  const images: string[] = [];
  const pages: Array<{ path: string; stops: number[] }> = [];
  const tags: Record<string, string> = {};
  const missing: string[] = [];
  let baselineFailed = 0;

  // The workbench browser starts only once there is something to compare.
  const current: CurrentLanguage[] = [];
  await forEachLanguage(file, opts.lang, { scale: 1 }, async (session, language) => {
    const states = expandStates(session.path, opts.selection);
    if (states.length > DIFF_MAX_STATES) {
      throw new CliError(2, `--diff compares at most ${DIFF_MAX_STATES} states per language; use --steps last`);
    }
    const ids = stateIds(session.path, states, opts.selection, matchedBy);
    const pngs = new Map<string, Buffer>();
    let n = 0;
    for await (const shot of renderShots(session, language, opts.selection, failures)) pngs.set(ids[n++]!.key, shot.png);
    current.push({ run: language, languages: session.languages, ids, pngs });
  });

  await withOutputStage(opts.outDir, async (stage) => {
    const sets: StagedSet[] = [];
    await withWorkbench(async (wb) => {
      for (const entry of current) {
        const { run: language, ids } = entry;
        tags[language.language] = language.tag;
        const languageField = language.language !== "" ? { language: language.language } : {};
        const addedItem = (id: StateId): DiffItem => ({
          ...languageField,
          key: id.display,
          status: "added",
          frame: id.frame,
          after: { index: id.index, step: id.step },
        });
        const noBaseline = () => {
          missing.push(language.language);
          process.stderr.write(
            `error: ${language.tag}the baseline has no language ${language.language}; every stop is reported as added, so nothing was compared\n`,
          );
          for (const id of ids) items.push(addedItem(id));
        };
        const changedPairs: ChangedPair[] = [];
        const finish = (paired: Array<[StateId, StateId, DiffItem]>, added: StateId[], removed: StateId[]) => {
          const byAfter = new Map(paired.map(([, a, item]) => [a.key, item]));
          const addedKeys = new Set(added.map((a) => a.key));
          for (const id of ids) {
            const item = byAfter.get(id.key);
            if (item) items.push(item);
            else if (addedKeys.has(id.key)) items.push(addedItem(id));
          }
          for (const id of removed) {
            items.push({
              ...languageField,
              key: id.display,
              status: "removed",
              ...(id.frame === undefined ? {} : { frame: id.frame }),
              before: { index: id.index, step: id.step },
            });
          }
        };
        const compare = async (beforeId: StateId, afterId: StateId, before: Buffer): Promise<DiffItem> => {
          const after = entry.pngs.get(afterId.key)!;
          const diff = await compareImages(wb, before, after, { tolerance, minCluster: DIFF_MIN_CLUSTER });
          const changed = diff.differing > 0 && diff.bbox !== null;
          const item: DiffItem = {
            ...languageField,
            key: afterId.display,
            status: changed ? "changed" : "unchanged",
            frame: afterId.frame,
            before: { index: beforeId.index, step: beforeId.step },
            after: { index: afterId.index, step: afterId.step },
            diffPixels: changed ? diff.differing : 0,
            diffRatio: changed ? diff.differing / diff.total : 0,
            ...(changed ? { bbox: diff.bbox! } : {}),
          };
          if (changed) {
            changedPairs.push({
              item,
              before,
              after,
              beforeId,
              afterId,
              frame: afterId.frame ?? "overview",
              ratio: diff.differing / diff.total,
              bbox: diff.bbox!,
            });
          }
          return item;
        };

        if (baseline.kind === "html") {
          await withCapture(
            baseline.file,
            { lang: language.language || undefined, runtimeVersionCheck: false, onWarning: () => {} },
            async (session) => {
              if (language.language !== "" && session.language.toLowerCase() !== language.language.toLowerCase()) {
                noBaseline();
                return;
              }
              const beforeIds = stateIds(session.path, expandStates(session.path, opts.selection), opts.selection, "frame");
              const { paired, added, removed } = pairStates(beforeIds, ids);
              const results: Array<[StateId, StateId, DiffItem]> = [];
              const baselineFailures = new Set<string>();
              for (const [b, a] of paired) {
                const report = await session.goto({ stop: b.index, step: b.step });
                for (const failure of report.failed) baselineFailures.add(formatReadyFailure(failure));
                const png = await captureState(session, { stop: b.index, step: b.step });
                results.push([b, a, await compare(b, a, png)]);
              }
              baselineFailed += baselineFailures.size;
              if (baselineFailures.size > 0) {
                process.stderr.write(
                  `warning: ${language.tag}the baseline had ${baselineFailures.size} ready failure(s); changed may be overstated\n`,
                );
              }
              finish(results, added, removed);
            },
          );
        } else {
          const flatAllowed = language.tag === "" || language.language === entry.languages[0];
          const folder = await loadSnapFolder(baseline.dir, language.language, flatAllowed);
          if (folder === null) {
            noBaseline();
          } else {
            if (folder.shadowedFlat) {
              process.stderr.write(
                `warning: ${language.tag}${baseline.dir} has stop PNGs both in ${language.language}/ and directly; comparing against ${language.language}/\n`,
              );
            }
            const { paired, added, removed } = pairStates(folderIds(folder.files, opts.selection), ids);
            const results: Array<[StateId, StateId, DiffItem]> = [];
            for (const [b, a] of paired) {
              const before = await readFile(b.path);
              const size = readPngSize(before);
              if (size === null) throw new CliError(2, `${b.path} is not a PNG`);
              if (size.width !== FRAME_SIZE.width || size.height !== FRAME_SIZE.height) {
                throw new CliError(
                  1,
                  `${b.path} is ${size.width}x${size.height}; --diff compares ${FRAME_SIZE.width}x${FRAME_SIZE.height} images (was it taken with --scale 2?)`,
                );
              }
              results.push([b, a, await compare(b, a, before)]);
            }
            finish(results, added, removed);
          }
        }

        await confirmChanges(wb, changedPairs, file, baseline, language.language, tolerance);
        const dir = language.tag !== "" ? join(opts.outDir, language.language) : opts.outDir;
        const set: StagedSet = {
          from: language.tag !== "" ? join(stage.dir, language.language) : stage.dir,
          to: dir,
          owns: (name) => DIFF_FILE_PATTERN.test(name),
        };
        sets.push(set);
        let page = 0;
        for (const group of chunk(changedPairs, DIFF_ROWS_PER_PAGE)) {
          const png = await composeGrid(wb, diffCells(group), 3);
          const name = pageFileName("diff", ++page);
          await stageFile(set, name, png);
          const target = join(dir, name);
          images.push(target);
          pages.push({ path: target, stops: group.map((pair) => pair.afterId.index) });
        }
      }
    });
    await commitStaged(sets);
  });

  const report: DiffReport = {
    items,
    summary: summarize(items),
    matchedBy,
    failed: [...failures],
    images,
    baselineFailed,
    baselineMissingLanguages: missing,
  };
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatDiffLines(report, { tags, selection: opts.selection, pages }).join("\n")}\n`);
  }
  for (const line of failures) process.stderr.write(`${line}\n`);
  return failures.size > 0 || missing.length > 0 ? 1 : 0;
}

/**
 * A deck's web fonts occasionally settle differently in one browser session (a few glyph pixels across every text
 * stop), which looks like a change in a deck that has none. So each changed pair is rendered once more in fresh
 * sessions and is unchanged if any before/after combination of the renders agrees; a real edit never does.
 */
async function confirmChanges(
  wb: Workbench,
  pairs: ChangedPair[],
  file: string,
  baseline: Exclude<Baseline, { kind: "git" }>,
  language: string,
  tolerance: number,
): Promise<void> {
  if (pairs.length === 0) return;
  const grab = (deck: string, ids: StateId[]) =>
    withCapture(deck, { lang: language || undefined, scale: 1, runtimeVersionCheck: false, onWarning: () => {} }, async (session) => {
      const out = new Map<string, Buffer>();
      for (const id of ids) {
        await session.goto({ stop: id.index, step: id.step });
        out.set(id.key, await captureState(session, { stop: id.index, step: id.step }));
      }
      return out;
    });
  const afters = await grab(file, pairs.map((pair) => pair.afterId));
  const befores = baseline.kind === "html" ? await grab(baseline.file, pairs.map((pair) => pair.beforeId)) : null;
  for (const pair of [...pairs]) {
    const afterNow = afters.get(pair.afterId.key)!;
    const beforeNow = befores?.get(pair.beforeId.key);
    const candidates: Array<[Buffer, Buffer]> = [[pair.before, afterNow]];
    if (beforeNow) candidates.push([beforeNow, pair.after], [beforeNow, afterNow]);
    for (const [before, after] of candidates) {
      const diff = await compareImages(wb, before, after, { tolerance, minCluster: DIFF_MIN_CLUSTER });
      if (diff.differing > 0) continue;
      pair.item.status = "unchanged";
      pair.item.diffPixels = 0;
      pair.item.diffRatio = 0;
      delete pair.item.bbox;
      pairs.splice(pairs.indexOf(pair), 1);
      break;
    }
  }
}

function diffCells(group: readonly ChangedPair[]): GridCell[] {
  return group.flatMap((pair): GridCell[] => [
    { png: pair.before, label: `before #${pair.beforeId.index}` },
    { png: pair.after, label: `after #${pair.afterId.index} ${truncateLabel(pair.frame, LABEL_FRAME_MAX)}` },
    { png: pair.after, label: `changed ${(pair.ratio * 100).toFixed(2)}%`, box: pair.bbox },
  ]);
}
