import { basename, dirname, extname, resolve } from "node:path";
import { PDFDocument } from "@cantoo/pdf-lib";
import type { BrowserLaunchers } from "../browser.js";
import { expandStates, forEachLanguage, formatReadyFailure, withStateDeadline, type StepSelection } from "../capture.js";
import type { ReadyFailure } from "../core-package.js";
import { CliError } from "../errors.js";
import { writeFileAtomic } from "../output-set.js";

/**
 * Writes the deck as a PDF with one 1920x1080 CSS px page per state; text stays vector.
 *
 * @param file Path to the deck HTML.
 * @param opts.out Output path (default: next to the input, same name with `.pdf`).
 * @param opts.steps `"last"` (default) writes one page per stop; `"all"` one page per step.
 * @param opts.onWarning Receives warnings (font fallbacks, runtime version mismatch); defaults to stderr.
 * @returns The absolute path of the written PDF.
 * @throws CliError with `exitCode` 1 when a component fails to render (nothing is written),
 *   the runtime script did not load, or the deck has no `<bang-root>`; 2 when the file is missing or no browser is available.
 */
export async function exportPdf(
  file: string,
  opts: { out?: string; steps?: StepSelection; launchers?: BrowserLaunchers; onWarning?: (message: string) => void } = {},
): Promise<string> {
  const [outcome] = await exportPdfs(file, { ...opts, lang: undefined });
  if (outcome.failures.length > 0) {
    throw new CliError(1, `export failed; nothing was written\n${outcome.failures.join("\n")}`);
  }
  return outcome.path as string;
}

export interface PdfOutcome {
  language: string;
  path?: string;
  failures: string[];
}

/** `deck.pdf`, or `deck.<language>.pdf` when a language is given. */
export function defaultPdfPath(file: string, language?: string): string {
  const base = basename(file, extname(file));
  return resolve(dirname(file), language ? `${base}.${language}.pdf` : `${base}.pdf`);
}

/**
 * Writes one PDF per requested language (`lang` as in `forEachLanguage`). A language with a rendering failure is
 * reported in its outcome and not written; the others are still written.
 */
export async function exportPdfs(
  file: string,
  opts: {
    lang?: string;
    out?: string;
    steps?: StepSelection;
    launchers?: BrowserLaunchers;
    onWarning?: (message: string) => void;
    stateTimeoutMs?: number;
  } = {},
): Promise<PdfOutcome[]> {
  const outcomes: PdfOutcome[] = [];
  const captureOptions = { launchers: opts.launchers, onWarning: opts.onWarning, stateTimeoutMs: opts.stateTimeoutMs };
  try {
    await exportLanguages(file, opts, captureOptions, outcomes);
  } catch (error) {
    const written = outcomes.flatMap((outcome) => (outcome.path ? [outcome.path] : []));
    if (error instanceof CliError && written.length > 0) {
      throw new CliError(error.exitCode, `${error.message}\nalready written: ${written.join(", ")}`);
    }
    throw error;
  }
  return outcomes;
}

async function exportLanguages(
  file: string,
  opts: { lang?: string; out?: string; steps?: StepSelection },
  captureOptions: Parameters<typeof forEachLanguage>[2],
  outcomes: PdfOutcome[],
): Promise<void> {
  await forEachLanguage(file, opts.lang, captureOptions, async (session, run) => {
    const failures = new Map<string, ReadyFailure>();
    // Each page is merged as soon as it is rendered, so only one page's PDF is held at a time.
    const merged = await PDFDocument.create();
    for (const ref of expandStates(session.path, opts.steps ?? "last")) {
      const report = await session.goto(ref);
      for (const failure of report.failed) failures.set(formatReadyFailure(failure), failure);
      // Once this language has failed nothing is written, but every state is still visited to report all failures.
      if (failures.size > 0) continue;
      const buffer = await withStateDeadline(session, ref, () =>
        session.page.pdf({ width: "1920px", height: "1080px", printBackground: true, pageRanges: "1" }),
      );
      const doc = await PDFDocument.load(buffer);
      for (const copied of await merged.copyPages(doc, doc.getPageIndices())) merged.addPage(copied);
    }
    if (failures.size > 0) {
      outcomes.push({ language: run.language, failures: [...failures.keys()] });
      return;
    }
    merged.setTitle(session.title);
    if (run.language !== "") merged.setLanguage(run.language);
    const out = opts.out
      ? resolve(opts.out)
      : defaultPdfPath(file, opts.lang !== undefined && run.language !== "" ? run.language : undefined);
    const bytes = await merged.save();
    await writeFileAtomic(out, bytes);
    outcomes.push({ language: run.language, path: out, failures: [] });
  });
}
