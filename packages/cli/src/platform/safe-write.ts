import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { CliError, cannotWrite, errnoOf } from "../errors.js";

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

/**
 * Removes `lock` if it is still the stale lock that held `seen`, and says whether the caller should try to take the lock
 * now. Every process that judged that lock stale claims it under one name derived from `seen` by hard-linking whatever is
 * at `lock` there, so only one of them goes on; the claim is then checked before anything is removed, and a lock taken in
 * the meantime is only linked and unlinked again, never removed.
 */
function removeStaleLock(lock: string, seen: string, staleMs: number): boolean {
  const claim = `${lock}.stale-${createHash("sha256").update(seen).digest("hex").slice(0, 16)}`;
  try {
    linkSync(lock, claim);
  } catch (error) {
    return errnoOf(error) === "ENOENT";
  }
  try {
    const age = lockAge(claim);
    if (readLock(claim) !== seen || age === undefined || age <= staleMs) return false;
    if (statSync(lock).ino !== statSync(claim).ino) return false;
    unlinkSync(lock);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(claim, { force: true });
  }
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
      const stale = seen !== undefined && age !== undefined && age > limits.staleMs && readLock(lock) === seen;
      if (stale && removeStaleLock(lock, seen, limits.staleMs)) continue;
      if (Date.now() >= deadline) {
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
      // Unlike writeSync, this keeps writing until every byte is out.
      writeFileSync(fd, text);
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
