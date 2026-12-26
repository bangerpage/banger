import { createRequire } from "node:module";
import { chromium, type Browser } from "playwright-core";
import { CliError } from "./errors.js";

export class BrowserNotFoundError extends Error {
  constructor() {
    super("no browser found (tried Google Chrome and the bundled Chromium)");
    this.name = "BrowserNotFoundError";
  }
}

/** A browser is there but did not start, so installing one is not the fix. */
export class BrowserLaunchError extends CliError {
  constructor(reasons: string) {
    super(2, `the browser could not start (${reasons})`);
    this.name = "BrowserLaunchError";
  }
}

export class BrowserSandboxError extends Error {
  constructor() {
    super(
      "the browser could not start its sandbox (usual when running as root, e.g. in a container); " +
        "set BANGER_NO_SANDBOX=1 to run it without one, only for decks you trust",
    );
    this.name = "BrowserSandboxError";
  }
}

export interface BrowserLaunchers {
  chrome: (sandbox: boolean) => Promise<Browser>;
  chromium: (sandbox: boolean) => Promise<Browser>;
}

export function installHint(): string {
  const { version } = createRequire(import.meta.url)("playwright-core/package.json") as { version: string };
  return `install a browser with: npx playwright-core@${version} install chromium`;
}

/** `BANGER_NO_SANDBOX=1` turns the sandbox off; anything else keeps it on. */
export function sandboxEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BANGER_NO_SANDBOX !== "1";
}

const SANDBOX_FAILURE = /sandbox/i;
/** How Playwright words a browser that is not there at all. */
const NO_EXECUTABLE = /executable doesn't exist|distribution '[^']*' is (not found|not supported)/i;

/** The first line of a launch error that says something, plus the loader's line when a shared library is missing. */
function launchReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const lines = message
    .replace(/^browserType\.launch:/, "")
    .split("\n")
    .map((line) => line.replace(/[\u2500-\u257f]/g, "").trim())
    .filter((line) => line !== "");
  const library = lines.find((line) => line.includes("error while loading shared libraries"));
  return [...new Set([lines[0] ?? "unknown error", ...(library ? [library] : [])])].join(": ");
}
export const SANDBOX_OFF_WARNING = "BANGER_NO_SANDBOX=1: the browser runs without its sandbox";

/**
 * Tries Google Chrome first, then Chromium. Throws `BrowserSandboxError` when a browser was found but could not start its
 * sandbox, `BrowserLaunchError` when one failed for another reason, and `BrowserNotFoundError` when neither is there.
 */
export async function launchBrowser(
  opts: { headless?: boolean; launchers?: BrowserLaunchers; sandbox?: boolean; warn?: (message: string) => void } = {},
): Promise<Browser> {
  const headless = opts.headless ?? true;
  const sandbox = opts.sandbox ?? sandboxEnabled();
  // Playwright adds --no-sandbox unless chromiumSandbox is true, and the deck's scripts run in this browser.
  const launchers: BrowserLaunchers = opts.launchers ?? {
    chrome: (chromiumSandbox) => chromium.launch({ channel: "chrome", headless, chromiumSandbox }),
    chromium: (chromiumSandbox) => chromium.launch({ headless, chromiumSandbox }),
  };
  if (!sandbox) (opts.warn ?? ((m) => process.stderr.write(`banger: ${m}\n`)))(SANDBOX_OFF_WARNING);
  let sandboxFailed = false;
  const failures: string[] = [];
  for (const [name, launch] of [["Google Chrome", launchers.chrome], ["Chromium", launchers.chromium]] as const) {
    try {
      return await launch(sandbox);
    } catch (error) {
      if (sandbox && error instanceof Error && SANDBOX_FAILURE.test(error.message)) sandboxFailed = true;
      if (!(error instanceof Error && NO_EXECUTABLE.test(error.message))) failures.push(`${name}: ${launchReason(error)}`);
    }
  }
  if (sandboxFailed) throw new BrowserSandboxError();
  throw failures.length > 0 ? new BrowserLaunchError(failures.join("; ")) : new BrowserNotFoundError();
}
