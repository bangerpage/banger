import type { Page } from "playwright-core";
import { BrowserNotFoundError, BrowserSandboxError, installHint, launchBrowser, type BrowserLaunchers } from "./browser.js";
import { CORE_PACKAGE, coreVersion, type Diagnostic, type ReadyReport, type StopInfo } from "./core-package.js";
import { CliError, readInput } from "./errors.js";
import { runtimeVersionWarning } from "./html-transform.js";
import { startServer } from "./server.js";

/** Which states of each stop to capture: `"last"` is the fully revealed state only, `"all"` every step. */
export type StepSelection = "last" | "all";

export interface StopRef {
  stop: number;
  step: number;
}

export interface CaptureSession {
  page: Page;
  path: StopInfo[];
  title: string;
  /** The deck's `languages` (empty when it has none). */
  languages: string[];
  /** The language this page shows ("" when the deck has no languages). */
  language: string;
  /** The deadline for one operation on a state, in ms. */
  stateTimeoutMs: number;
  /** Moves to `ref` and waits until everything in that state has rendered. Call sequentially. */
  goto(ref: StopRef): Promise<ReadyReport>;
}

export interface CaptureOptions {
  /** Opens the deck with `?lang=<lang>`; omitted, the deck shows its first language. */
  lang?: string;
  scale?: 1 | 2;
  launchers?: BrowserLaunchers;
  runtimeVersionCheck?: boolean;
  runtimeTimeoutMs?: number;
  /** The longest one operation (`goto`, a screenshot, a PDF page) may take before the run stops; default `STATE_TIMEOUT_MS`. */
  stateTimeoutMs?: number;
  onWarning?: (message: string) => void;
  /**
   * Receives every diagnostic `ready()` reports, with the stop it was measured at. A warning diagnostic's message is
   * then not sent to `onWarning`: the caller owns it.
   */
  onDiagnostic?: (diagnostic: Diagnostic, stop: StopInfo) => void;
  /**
   * Receives the warnings the runtime classifies as notes (a web font that did not load for a reason outside the deck).
   * Without it they all go to `onWarning`.
   */
  onNote?: (message: string) => void;
}

export const RUNTIME_LOAD_TIMEOUT_MS = 15000;
/**
 * Longer than the runtime's own worst case for one state (fonts 10s + components 15s + fonts 10s = 35s), so a failure
 * the runtime can report as `ready failed` is not cut off first.
 */
export const STATE_TIMEOUT_MS = 60_000;
/** Stops plus steps (the sum of `steps + 1`) the CLI renders at most. */
export const MAX_STATES = 10_000;

/** Zero-pads to 3 digits; longer numbers keep all their digits. */
export const padIndex = (n: number) => String(n).padStart(3, "0");

export function stopFileName(stop: number, step: number): string {
  return `stop-${padIndex(stop)}-step-${padIndex(step)}.png`;
}

/** The stop and step of a file name `stopFileName` produced, or `null` for any other name (a user's own image). */
export function parseStopFile(name: string): StopRef | null {
  const match = /^stop-(\d{3,})-step-(\d{3,})\.png$/.exec(name);
  if (!match) return null;
  const ref = { stop: Number(match[1]), step: Number(match[2]) };
  return Number.isSafeInteger(ref.stop) && Number.isSafeInteger(ref.step) && stopFileName(ref.stop, ref.step) === name ? ref : null;
}

/**
 * Runtimes from before `ReadyReport.notes` have no classification, so their font messages are told apart by wording
 * (`fontsSettled` and `loadFonts` in core's base-style.ts). The CLI uses this only when a report has no `notes`; it
 * reaches a deck that loads a copy of the runtime from a URL the CLI does not replace with its bundled one.
 */
export const LEGACY_FONT_NOTE = /^(theme )?fonts? (stylesheet|timed out|load failed)/;

/** Same shape as the runtime's language tags; the CLI does not trust the page, whose scripts are the deck's. */
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const MAX_STOPS = 10_000;
const MAX_STEPS = 1_000;
const MAX_LANGUAGES = 64;

/**
 * Checks what the page reported before it reaches file names or loop bounds: a language becomes part of an output
 * path, and a stop's `steps` sizes an array. Throws `CliError(1)` for anything the runtime itself would never report.
 */
export function checkPageReport(report: { path: unknown; languages: unknown; language: unknown }): {
  path: StopInfo[];
  languages: string[];
  language: string;
} {
  const fail = (what: string): never => {
    throw new CliError(1, `the deck reported an invalid ${what}; is a script on the page replacing bang-root's methods?`);
  };
  const { path, languages, language } = report;
  if (!Array.isArray(path) || path.length > MAX_STOPS) fail("list of stops");
  let total = 0;
  for (const stop of path as { steps?: unknown }[]) {
    const steps = stop?.steps;
    if (typeof steps !== "number" || !Number.isInteger(steps) || steps < 0 || steps > MAX_STEPS) fail("step count");
    total += (steps as number) + 1;
  }
  if (total > MAX_STATES) {
    throw new CliError(1, `the deck has ${total} states (stops plus steps); banger renders at most ${MAX_STATES}`);
  }
  if (!Array.isArray(languages) || languages.length > MAX_LANGUAGES) fail("list of languages");
  for (const tag of languages as unknown[]) if (typeof tag !== "string" || !LANGUAGE_TAG.test(tag)) fail("language");
  if (typeof language !== "string" || (language !== "" && !LANGUAGE_TAG.test(language))) fail("language");
  return { path: path as StopInfo[], languages: languages as string[], language: language as string };
}

export function expandStates(
  path: ReadonlyArray<{ steps: number }>,
  sel: StepSelection,
  only?: StopRef,
): StopRef[] {
  if (only) return [only];
  return path.flatMap((stop, index) =>
    sel === "last"
      ? [{ stop: index, step: stop.steps }]
      : Array.from({ length: stop.steps + 1 }, (_, step) => ({ stop: index, step })),
  );
}

/** The query part of the deck URL in export mode, optionally pinning the language. */
export function pageQuery(lang?: string): string {
  return lang === undefined ? "mode=export" : `mode=export&lang=${encodeURIComponent(lang)}`;
}

export const defaultOnWarning = (message: string) => {
  process.stderr.write(`warning: ${message}\n`);
};

/** Screenshots the current state (call `session.goto` first). The 1920x1080 stage is the whole page, so the clip is the full viewport by default. */
export async function captureState(
  session: CaptureSession,
  ref: StopRef,
  clip = { x: 0, y: 0, width: 1920, height: 1080 },
): Promise<Buffer> {
  return withStateDeadline(session, ref, () => session.page.screenshot({ type: "png", clip }));
}

/** Names the state a deadline ran out in. */
export function stateDeadlineError(ctx: Pick<CaptureSession, "language" | "stateTimeoutMs">, ref: StopRef): CliError {
  const lang = ctx.language !== "" ? `[${ctx.language}] ` : "";
  return new CliError(
    1,
    `${lang}stop ${ref.stop} step ${ref.step} did not finish rendering within ${ctx.stateTimeoutMs}ms (the runtime may be hung)`,
  );
}

/** Rejects with `makeError()` if `work` takes longer than `ms`; the timer is always cleared. */
async function raceDeadline<T>(ms: number, makeError: () => Error, work: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(makeError()), ms);
  });
  try {
    return await Promise.race([work(), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Stops waiting for one operation on a state after `ctx.stateTimeoutMs`. A page that never answers keeps its promise
 * pending until the browser closes, which the caller's `finally` does once this throws; Playwright's own
 * `TimeoutError` becomes the same error.
 */
export async function withStateDeadline<T>(
  ctx: Pick<CaptureSession, "language" | "stateTimeoutMs">,
  ref: StopRef,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await raceDeadline(ctx.stateTimeoutMs, () => stateDeadlineError(ctx, ref), work);
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") throw stateDeadlineError(ctx, ref);
    throw error;
  }
}

/** Stops waiting for the page while the deck loads, where no state is involved yet. */
function withLoadDeadline<T>(ms: number, work: () => Promise<T>): Promise<T> {
  return raceDeadline(
    ms,
    () => new CliError(1, `the page did not respond within ${ms}ms while loading the deck (a script on the page may be looping)`),
    work,
  );
}

/**
 * Opens the deck in export mode and runs `fn` against it. Server, browser and page are always closed.
 * Warnings (runtime version mismatch, font fallbacks) go through `onWarning`, once per distinct message.
 */
export async function withCapture<T>(
  file: string,
  opts: CaptureOptions,
  fn: (session: CaptureSession) => Promise<T>,
): Promise<T> {
  const seen = new Set<string>();
  const sink = opts.onWarning ?? defaultOnWarning;
  const warn = (message: string) => {
    if (seen.has(message)) return;
    seen.add(message);
    sink(message);
  };

  const html = readInput(file);
  if (opts.runtimeVersionCheck !== false) {
    const versionWarning = runtimeVersionWarning(html, CORE_PACKAGE, coreVersion());
    if (versionWarning) warn(versionWarning.message);
  }

  const server = await startServer({ file, watch: false, port: 0 });
  try {
    const browser = await launchBrowser({ launchers: opts.launchers, warn }).catch((error) => {
      if (error instanceof BrowserNotFoundError) throw new CliError(2, `${error.message}; ${installHint()}`);
      if (error instanceof BrowserSandboxError) throw new CliError(2, error.message);
      throw error;
    });
    try {
      const scale = opts.scale ?? 1;
      const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: scale });
      const page = await context.newPage();
      const failedRequests: string[] = [];
      page.on("requestfailed", (request) => failedRequests.push(request.url()));
      page.on("response", (response) => {
        if (response.status() >= 400) failedRequests.push(`${response.url()} (${response.status()})`);
      });

      await page.goto(server.urlFor(`${pageQuery(opts.lang)}#stop=0&step=last`), { waitUntil: "commit" });
      const timeoutMs = opts.runtimeTimeoutMs ?? RUNTIME_LOAD_TIMEOUT_MS;
      const stateTimeoutMs = opts.stateTimeoutMs ?? STATE_TIMEOUT_MS;
      const loading = <R>(work: () => Promise<R>) => withLoadDeadline(stateTimeoutMs, work);
      const loaded = await loading(() => page.evaluate(
        (ms) =>
          Promise.race([
            customElements.whenDefined("bang-root").then(() => true),
            new Promise<boolean>((resolveTimeout) => setTimeout(() => resolveTimeout(false), ms)),
          ]),
        timeoutMs,
      ));
      if (!loaded) {
        const detail = failedRequests.length > 0 ? ` Failed requests: ${failedRequests.join(", ")}.` : "";
        throw new CliError(
          1,
          `the runtime script did not load (bang-root was not defined within ${timeoutMs}ms).${detail} Check the <script type="module" src> URL of the runtime.`,
        );
      }
      await page
        .waitForFunction(
          () => typeof (document.querySelector("bang-root") as { getPath?: unknown } | null)?.getPath === "function",
          undefined,
          { timeout: timeoutMs },
        )
        .catch(() => {
          throw new CliError(1, "the deck has no <bang-root> element; wrap the slides in <bang-root>.");
        });

      const reportedPath = await loading(() =>
        page.evaluate(() => (document.querySelector("bang-root") as unknown as { getPath(): StopInfo[] }).getPath()),
      );
      const reportedLanguages = await loading(() =>
        page.evaluate(() => {
          const root = document.querySelector("bang-root") as unknown as {
            getLanguages?(): string[];
            getLanguage?(): string;
          };
          return { languages: root.getLanguages?.() ?? [], language: root.getLanguage?.() ?? "" };
        }),
      );
      const { path, languages, language } = checkPageReport({ path: reportedPath, ...reportedLanguages });
      const title = await loading(() => page.title());
      // Playwright's default for screenshots and PDFs is 30s; one deadline for every operation.
      page.setDefaultTimeout(stateTimeoutMs);
      const session: CaptureSession = {
        page,
        path,
        title,
        languages,
        language,
        stateTimeoutMs,
        async goto(ref) {
          const report = await withStateDeadline(session, ref, () =>
            page.evaluate(async ({ stop, step }) => {
              const root = document.querySelector("bang-root") as unknown as {
                goto(stop: number, step: number): Promise<void>;
                ready(): Promise<ReadyReport>;
              };
              await root.goto(stop, step);
              return root.ready();
            }, ref),
          );
          const diagnostics = opts.onDiagnostic && Array.isArray(report.diagnostics) ? report.diagnostics : [];
          const owned = new Set<string>();
          for (const diagnostic of diagnostics) {
            opts.onDiagnostic?.(diagnostic, path[ref.stop]);
            if (diagnostic.severity === "warning") owned.add(diagnostic.message);
          }
          const notes = Array.isArray(report.notes) ? new Set(report.notes) : null;
          for (const message of report.warnings) {
            if (owned.has(message)) continue;
            const isNote = opts.onNote !== undefined && (notes ? notes.has(message) : LEGACY_FONT_NOTE.test(message));
            if (isNote) opts.onNote?.(message);
            else warn(message);
          }
          return report;
        },
      };
      return await fn(session);
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
  }
}

export function formatReadyFailure(failure: { tag: string; selector: string; reason: string }): string {
  return `ready failed: ${failure.tag} ${failure.selector}: ${failure.reason}`;
}

export interface LanguageRun {
  language: string;
  /** `"[ja] "` when several languages are being run, otherwise `""`. */
  tag: string;
  index: number;
}

/** Rejects a `--lang` that this deck cannot honour (exit 2). */
export function assertLanguage(session: CaptureSession, lang: string): void {
  if (session.languages.length === 0) throw new CliError(2, "this deck has no languages; remove --lang");
  if (session.language.toLowerCase() !== lang.toLowerCase()) {
    throw new CliError(2, `--lang ${lang} is not one of the deck's languages (${session.languages.join(", ")})`);
  }
}

/**
 * Runs `fn` once per requested language, one browser at a time. `lang` undefined is the first language,
 * `"all"` every language, anything else that one language. A deck without languages runs once.
 */
export async function forEachLanguage<T>(
  file: string,
  lang: string | undefined,
  opts: CaptureOptions,
  fn: (session: CaptureSession, run: LanguageRun) => Promise<T>,
): Promise<T[]> {
  const all = lang === "all";
  const results: T[] = [];
  const languages = await withCapture(file, { ...opts, lang: all ? undefined : lang }, async (session) => {
    if (lang !== undefined && !all) assertLanguage(session, lang);
    const run = { language: session.language, tag: all && session.languages.length > 0 ? `[${session.language}] ` : "", index: 0 };
    results.push(await fn(session, run));
    return session.languages;
  });
  if (all) {
    for (let index = 1; index < languages.length; index++) {
      await withCapture(file, { ...opts, lang: languages[index], runtimeVersionCheck: false }, async (session) => {
        results.push(await fn(session, { language: session.language, tag: `[${session.language}] `, index }));
      });
    }
  }
  return results;
}
