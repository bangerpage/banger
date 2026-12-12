import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LIMITS } from "./agent.js";
import { EvalError } from "./errors.js";
import { runProcess } from "./proc.js";
import type { Exec, HeadFn } from "./rundir.js";

// Under the home directory rather than os.tmpdir(): TMPDIR differs between terminals, agent sessions and sandboxes,
// and two evals taking different locks would run at once.
export const LOCK_DIR = ".cache/banger-eval";
export const LOCK_NAME = "lock";

export const realExec: Exec = (command, args, opts) =>
  runProcess(command, args, {
    cwd: opts.cwd,
    env: opts.env,
    timeoutMs: opts.timeoutMs,
    killGraceMs: LIMITS.killGraceMs,
    stdoutLimitBytes: LIMITS.output.execStdoutBytes,
    stderrTailChars: LIMITS.output.stderrTailChars,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.input !== undefined ? { input: opts.input } : {}),
  });

export const realHead: HeadFn = async (url, timeoutMs) => {
  try {
    const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
    return { status: res.status };
  } catch {
    return { status: null };
  }
};

function pidIn(file: string): number | null {
  try {
    const pid = Number.parseInt(readFileSync(file, "utf8").trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Takes the machine-wide lock atomically and returns the function that releases it; a second taker gets `EvalError(2)`. */
export function acquireLock(home: string = homedir()): () => void {
  const dir = join(home, LOCK_DIR);
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, LOCK_NAME);
  const mine = join(dir, `lock.${process.pid}.${randomBytes(4).toString("hex")}`);
  writeFileSync(mine, `${process.pid}\n`);
  const drop = () => {
    try {
      unlinkSync(mine);
    } catch {
      // already renamed into place
    }
  };
  const release = () => {
    if (pidIn(lock) !== process.pid) return;
    try {
      unlinkSync(lock);
    } catch {
      // already gone
    }
  };
  try {
    linkSync(mine, lock);
    drop();
    return release;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      drop();
      throw error;
    }
  }
  const holder = pidIn(lock);
  if (holder !== null && alive(holder)) {
    drop();
    throw new EvalError(2, `another eval is running (pid ${holder}); lock: ${lock}`);
  }
  // The holder is gone. Take over only if nobody else has since, and check that the lock really ended up ours.
  if (pidIn(lock) !== holder) {
    drop();
    throw new EvalError(2, `another eval took the lock: ${lock}`);
  }
  renameSync(mine, lock);
  if (pidIn(lock) !== process.pid) throw new EvalError(2, `another eval took the lock: ${lock}`);
  return release;
}

export function readGuard(pkgRoot: string): string {
  try {
    return readFileSync(join(pkgRoot, "dist/guard.mjs"), "utf8");
  } catch {
    throw new EvalError(2, `dist/guard.mjs is missing; build the package first (${join(pkgRoot, "dist/guard.mjs")})`);
  }
}
