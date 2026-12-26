import { existsSync, readFileSync, statSync } from "node:fs";

/**
 * Failure of a CLI operation.
 * `exitCode` 1 is a problem with the deck's content (failed components, unembeddable assets);
 * 2 is a problem with usage or the environment (bad option, missing file, no browser, port in use).
 */
export class CliError extends Error {
  constructor(
    readonly exitCode: 1 | 2,
    message: string,
  ) {
    super(message);
    this.name = "CliError";
  }
}

// C0 except tab and line feed, DEL, C1, and the bidi controls.
const UNPRINTABLE = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;

/** `text` for a terminal: what a deck, a file name or a server put in it cannot move the cursor, hide a line or set the clipboard. */
export function printable(text: string): string {
  return text.replace(UNPRINTABLE, (char) => {
    const code = char.charCodeAt(0);
    return code < 0x100 ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`;
  });
}

/** Reads a deck file as UTF-8; a missing file is `CliError(2)`. */
export function readInput(file: string): string {
  if (!existsSync(file) || !statSync(file).isFile()) throw new CliError(2, `file not found: ${file}`);
  return readFileSync(file, "utf8");
}

/** A write that failed (read-only folder, no space, no permission) is a problem with the environment: `CliError(2)`. */
export function cannotWrite(path: string, error: unknown): CliError {
  return new CliError(2, `cannot write ${path}: ${error instanceof Error ? error.message : String(error)}`);
}

/** The errno code (`ENOENT`, `EEXIST`, ...) of a failed fs call, if it has one. */
export function errnoOf(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

/** The errno code of a failed fs call, or "unknown error" when it has none. */
export function errnoCode(error: unknown): string {
  return errnoOf(error) ?? "unknown error";
}
