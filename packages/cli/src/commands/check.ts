import { parse, type DefaultTreeAdapterMap } from "parse5";
import { deckFile, parseArgsStrict } from "../args.js";
import { expandStates, forEachLanguage, formatReadyFailure } from "../capture.js";
import { CORE_PACKAGE, coreVersion, type Diagnostic, type StopInfo } from "../core-package.js";
import { readInput, printable } from "../errors.js";
import { SANDBOX_OFF_WARNING } from "../browser.js";
import { findRuntimeScript, runtimeVersionWarning } from "../html-transform.js";

const USAGE = "usage: banger check [file] [--json]";

/** A runtime diagnostic with where it was found: the language (only for a deck with languages) and the first stop that showed it. */
export interface CheckDiagnostic extends Diagnostic {
  lang?: string;
  stop: { index: number; kind: StopInfo["kind"]; frame?: string };
}

export interface CheckResult {
  ok: boolean;
  stops: number;
  warnings: string[];
  failed: string[];
  /** Web fonts that did not load. The layout was measured with fallback fonts; these do not make the check fail. */
  notes: string[];
  /** Info findings and fix candidates; present only when there is at least one. Warning diagnostics are also in `warnings`. */
  diagnostics?: CheckDiagnostic[];
}

function hasLanguages(html: string): boolean {
  const visit = (node: DefaultTreeAdapterMap["parentNode"]): boolean => {
    for (const child of node.childNodes) {
      if (!("tagName" in child)) continue;
      const element = child as DefaultTreeAdapterMap["element"];
      if (element.tagName === "bang-root") {
        return (element.attrs.find((a) => a.name === "languages")?.value ?? "").trim() !== "";
      }
      if (visit(element)) return true;
    }
    return false;
  };
  return visit(parse(html));
}

/** A runtime older than 0.2 ignores `lang`, so the published page would show every language at once. */
function oldRuntimeWarning(html: string): string | null {
  const version = findRuntimeScript(html, CORE_PACKAGE)?.version;
  const match = version ? /^(\d+)\.(\d+)\.(\d+)/.exec(version) : null;
  if (!match || Number(match[1]) !== 0 || Number(match[2]) >= 2) return null;
  return `the deck pins ${CORE_PACKAGE}@${version} but uses languages; that runtime shows every language at once, so pin ${CORE_PACKAGE}@0.2.0 or later`;
}

/**
 * Keeps one diagnostic per language, code, severity, frame and target: the one that read smallest, at the place it was
 * first seen. A structure diagnostic has no measurement, so the first stop that showed it stays.
 */
export function addDiagnostic(found: Map<string, CheckDiagnostic>, diagnostic: CheckDiagnostic): void {
  const key = [diagnostic.lang ?? "", diagnostic.code, diagnostic.severity, diagnostic.frame, diagnostic.target?.selector ?? ""].join("\0");
  const known = found.get(key);
  if (!known) found.set(key, diagnostic);
  else if (known.measured && diagnostic.measured && diagnostic.measured.seenPx < known.measured.seenPx) found.set(key, diagnostic);
}

/** Where a later language's stops differ from the first language's: in how many steps a stop has, or in having the stop at all. */
export function stopCountWarnings(opts: {
  firstLanguage: string;
  /** The first language's steps per stop. */
  firstSteps: readonly number[];
  /** `"[en] "`. */
  tag: string;
  /** The compared language's steps per stop. */
  steps: readonly number[];
}): string[] {
  const { firstLanguage, firstSteps, tag, steps } = opts;
  const found: string[] = [];
  for (let index = 0; index < Math.max(firstSteps.length, steps.length); index++) {
    const first = firstSteps[index];
    const n = steps[index];
    if (n === undefined) found.push(`${tag}has no stop ${index} (${firstLanguage}: has it)`);
    else if (first === undefined) found.push(`${tag}has stop ${index}, which ${firstLanguage} does not have`);
    else if (n !== first) found.push(`${tag}stop ${index} has ${n} steps (${firstLanguage}: ${first})`);
  }
  return found;
}

/** Renders every stop at its last step, in every language, without taking pictures and collects what the runtime reports. */
export async function checkDeck(file: string): Promise<CheckResult> {
  const warnings: string[] = [];
  const failed = new Set<string>();
  const notes = new Set<string>();
  const html = readInput(file);
  // A deck pinned to another runtime version is not a problem with the deck: say so, but do not count it.
  const pinned = runtimeVersionWarning(html, CORE_PACKAGE, coreVersion())?.message;
  const oldRuntime = pinned !== undefined && hasLanguages(html) ? oldRuntimeWarning(html) : null;
  let tag = "";
  const onWarning = (message: string) => {
    // Not a problem with the deck: the person turned the sandbox off on purpose.
    if (message === SANDBOX_OFF_WARNING) process.stderr.write(printable(`note: ${message}\n`));
    else if (message === pinned) {
      if (oldRuntime) warnings.push(oldRuntime);
      else process.stderr.write(printable(`note: ${message}\n`));
    } else warnings.push(`${tag}${message}`);
  };
  const found = new Map<string, CheckDiagnostic>();
  let language = "";
  const onDiagnostic = (diagnostic: Diagnostic, stop: StopInfo) => {
    addDiagnostic(found, {
      ...diagnostic,
      ...(language ? { lang: language } : {}),
      stop: { index: stop.index, kind: stop.kind, ...(stop.frame !== undefined ? { frame: stop.frame } : {}) },
    });
  };
  let firstSteps: number[] = [];
  let firstLanguage = "";
  const onNote = (message: string) => {
    notes.add(message);
  };
  const stops = await forEachLanguage(file, "all", { onWarning, onNote, onDiagnostic }, async (session, run) => {
    tag = run.tag;
    language = run.tag === "" ? "" : run.language;
    for (const ref of expandStates(session.path, "last")) {
      const report = await session.goto(ref);
      for (const failure of report.failed) failed.add(`${run.tag}${formatReadyFailure(failure)}`);
    }
    const steps = session.path.map((stop) => stop.steps);
    if (run.index === 0) {
      firstSteps = steps;
      firstLanguage = run.language;
    } else {
      warnings.push(...stopCountWarnings({ firstLanguage, firstSteps, tag: run.tag, steps }));
    }
    return session.path.length;
  });
  for (const d of found.values()) if (d.severity === "warning") warnings.push(`${d.lang ? `[${d.lang}] ` : ""}${d.message}`);
  const result: CheckResult = { ok: warnings.length === 0 && failed.size === 0, stops: stops[0], warnings, failed: [...failed], notes: [...notes] };
  if (found.size > 0) result.diagnostics = [...found.values()];
  return result;
}

export async function runCheck(argv: string[]): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const { values, positionals } = parseArgsStrict(argv, { json: { type: "boolean" } });
  const result = await checkDeck(deckFile(positionals, USAGE));
  if (values.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const line of result.failed) process.stdout.write(printable(`${line}\n`));
    for (const line of result.warnings) process.stdout.write(printable(`warning: ${line}\n`));
    for (const line of result.notes) process.stdout.write(printable(`note: ${line} (layout checked with fallback fonts)\n`));
    const problems = result.failed.length + result.warnings.length;
    process.stdout.write(
      problems === 0 ? `ok: ${result.stops} stops, no problems\n` : `${problems} problem${problems === 1 ? "" : "s"} in ${result.stops} stops\n`,
    );
  }
  return result.ok ? 0 : 1;
}
