import { randomUUID } from "node:crypto";
import { closeSync, fchmodSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeSync } from "node:fs";
import { CliError, cannotWrite } from "../errors.js";

export interface LockLimits {
  waitMs: number;
  staleMs: number;
}

export const LOCK_LIMITS: LockLimits = { waitMs: 5_000, staleMs: 10_000 };

const POLL_MS = 25;

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function readLock(lock: string): string | undefined {
  try {
    return readFileSync(lock, "utf8");
  } catch {
    return undefined;
  }
}

function lockAge(lock: string): number | undefined {
  try {
    return Date.now() - statSync(lock).mtimeMs;
  } catch {
    return undefined;
  }
}

function errnoOf(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

/**
 * Runs `fn` while holding `<file>.lock`, so two banger processes do not read-modify-write the same file at once.
 * The lock is recognised by a random token written into it, so one process never deletes the lock another now holds.
 * A lock older than `staleMs` is the leftover of a process that died.
 */
export function withFileLock<T>(file: string, fn: () => T, limits: LockLimits = LOCK_LIMITS): T {
  const lock = `${file}.lock`;
  const token = randomUUID();
  const deadline = Date.now() + limits.waitMs;
  for (;;) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      try {
        writeSync(fd, token);
      } finally {
        closeSync(fd);
      }
      break;
    } catch (error) {
      if (errnoOf(error) !== "EEXIST") throw cannotWrite(lock, error);
      const seen = readLock(lock);
      const age = lockAge(lock);
      if (seen !== undefined && age !== undefined && age > limits.staleMs && readLock(lock) === seen) {
        // Only the file judged old is removed; a lock taken again in between has another token and stays.
        try {
          unlinkSync(lock);
        } catch {
          // Someone else removed it first.
        }
      } else if (Date.now() >= deadline) {
        throw new CliError(
          2,
          `another banger process is changing ${file} (lock: ${lock}); if none is running, delete the lock file and try again`,
        );
      } else {
        sleep(POLL_MS);
      }
    }
  }
  try {
    return fn();
  } finally {
    if (readLock(lock) === token) {
      try {
        unlinkSync(lock);
      } catch {
        // Already gone.
      }
    }
  }
}

/** Writes `text` to a temporary file next to `file`, fsyncs it, and renames it over `file`; a crash never leaves half a file. */
export function writeFileAtomic(file: string, text: string, mode?: number): void {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    const fd = openSync(temp, "w", mode ?? 0o666);
    try {
      writeSync(fd, text);
      if (mode !== undefined) fchmodSync(fd, mode);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw cannotWrite(file, error);
  }
}
