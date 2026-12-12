import { join } from "node:path";
import {
  captureState,
  expandStates,
  forEachLanguage,
  formatReadyFailure,
  type CaptureSession,
  type LanguageRun,
  type StepSelection,
  type StopRef,
  withStateDeadline,
} from "./capture.js";
import type { StopInfo } from "./core-package.js";
import { commitStaged, stageFile, withOutputStage, type StagedSet } from "./output-set.js";
import { composeGrid, pageFileName, SHEET_FILE_PATTERN, withWorkbench, type GridCell } from "./workbench.js";

export const SHEET_CELLS_PER_PAGE = 20;
export const SHEET_COLUMNS = 4;
export const LABEL_FRAME_MAX = 24;

export interface Shot {
  ref: StopRef;
  info: StopInfo;
  png: Buffer;
  /** `ready()` reported a failed component in this state. */
  failed: boolean;
}

/**
 * Renders each state in turn. `session.goto` must run one at a time, so the consumer takes one shot before the next
 * is rendered. Ready failures are added to `failures`.
 */
export async function* renderShots(
  session: CaptureSession,
  run: LanguageRun,
  selection: StepSelection,
  failures: Set<string>,
): AsyncGenerator<Shot> {
  for (const ref of expandStates(session.path, selection)) {
    const report = await session.goto(ref);
    for (const failure of report.failed) failures.add(`${run.tag}${formatReadyFailure(failure)}`);
    const png = await captureState(session, ref);
    const failed = report.failed.length > 0 && (await anyShown(session, ref, report.failed.map((f) => f.selector)));
    yield { ref, info: session.path[ref.stop]!, png, failed };
  }
}

/**
 * `ready()` checks the whole deck, so one broken component fails every state. A state is marked only when a failed
 * component is on screen in it; one that cannot be found is treated as shown.
 */
export async function anyShown(session: CaptureSession, ref: StopRef, selectors: string[]): Promise<boolean> {
  return withStateDeadline(session, ref, () =>
    session.page.evaluate((list) => {
      return list.some((selector) => {
        let el: Element | null = null;
        try {
          el = document.querySelector(selector);
        } catch {
          return true;
        }
        if (!el) return true;
        const r = el.getBoundingClientRect();
        return r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight;
      });
    }, selectors),
  );
}

/** Cuts to `max` code points; an overlong value keeps `max - 1` and ends with an ellipsis. */
export function truncateLabel(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max - 1).join("")}…`;
}

/**
 * `#7 intro step 2/3 ja`. The number is the stop's position in the path (what `snap --stop` takes), not the page's
 * report of its own index; the frame id is the page's, so it is cut short.
 */
export function sheetLabel(ref: StopRef, info: Pick<StopInfo, "kind" | "frame" | "steps">, language: string): string {
  const frame = info.kind !== "overview" && typeof info.frame === "string" ? info.frame : "overview";
  const parts = [`#${ref.stop}`, truncateLabel(frame, LABEL_FRAME_MAX)];
  if (info.steps > 0) parts.push(`step ${ref.step}/${info.steps}`);
  if (language !== "") parts.push(language);
  return parts.join(" ");
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += size) pages.push(items.slice(i, i + size));
  return pages;
}

/** `0-19`, or `3` for a single stop. */
export function stopRange(stops: readonly number[]): string {
  const low = Math.min(...stops);
  const high = Math.max(...stops);
  return low === high ? String(low) : `${low}-${high}`;
}

export interface SheetOptions {
  lang: string | undefined;
  selection: StepSelection;
  outDir: string;
}

export async function snapSheet(file: string, opts: SheetOptions): Promise<number> {
  const failures = new Set<string>();
  const wrote: string[] = [];
  await withOutputStage(opts.outDir, async (stage) => {
    const sets: StagedSet[] = [];
    await withWorkbench(async (wb) => {
      await forEachLanguage(file, opts.lang, { scale: 1 }, async (session, run) => {
        const sub = run.tag !== "" ? run.language : "";
        const dir = sub ? join(opts.outDir, sub) : opts.outDir;
        const set: StagedSet = {
          from: sub ? join(stage.dir, sub) : stage.dir,
          to: dir,
          owns: (name) => SHEET_FILE_PATTERN.test(name),
        };
        sets.push(set);
        let page = 0;
        const writePage = async (cells: GridCell[], stops: number[]) => {
          const png = await composeGrid(wb, cells, SHEET_COLUMNS);
          const name = pageFileName("sheet", ++page);
          await stageFile(set, name, png);
          const range = stopRange(stops);
          const label = range.includes("-") ? `stops ${range}` : `stop ${range}`;
          wrote.push(`wrote ${join(dir, name)} (${label}, ${cells.length} cells)\n`);
        };
        let cells: GridCell[] = [];
        let stops: number[] = [];
        for await (const shot of renderShots(session, run, opts.selection, failures)) {
          cells.push({ png: shot.png, label: sheetLabel(shot.ref, shot.info, run.language), tone: shot.failed ? "failed" : undefined });
          stops.push(shot.ref.stop);
          if (cells.length === SHEET_CELLS_PER_PAGE) {
            await writePage(cells, stops);
            cells = [];
            stops = [];
          }
        }
        if (cells.length > 0) await writePage(cells, stops);
      });
    });
    await commitStaged(sets);
  });
  for (const line of wrote) process.stdout.write(line);
  for (const line of failures) process.stderr.write(`${line}\n`);
  return failures.size > 0 ? 1 : 0;
}
