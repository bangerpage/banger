import { spawn, spawnSync } from "node:child_process";

export interface OutputLimit {
  limitBytes: number;
  droppedBytes: number;
}

export type GroupLister = (pgid: number) => readonly { stat: string }[];

export interface ProcOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  killGraceMs: number;
  /** Total stdout bytes accepted; the chunk that crosses it and everything after is dropped and the group is stopped. */
  stdoutLimitBytes: number;
  /** Only the last this-many UTF-16 characters of stderr are kept. */
  stderrTailChars: number;
  /** When given, stdout is handed over one line at a time and `ProcResult.stdout` stays empty. */
  lines?: { onLine: (line: string) => void; maxLineBytes: number };
  signal?: AbortSignal;
  input?: string;
  /** For tests: how the members of a process group are listed. */
  listGroup?: GroupLister;
}

export interface ProcResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  outputLimit: OutputLimit | null;
  leftoverProcesses: boolean;
}

function psGroupMembers(pgid: number): { stat: string }[] {
  const res = spawnSync("ps", ["-A", "-o", "pgid=,stat="], { encoding: "utf8" });
  // Without a process list, the answer falls back to what kill(2) said: still there.
  if (res.error || res.status !== 0) return [{ stat: "?" }];
  const members: { stat: string }[] = [];
  for (const line of res.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)/.exec(line);
    if (m && Number(m[1]) === pgid) members.push({ stat: m[2]! });
  }
  return members;
}

/** True while the group has a member that is not a zombie; a zombie has ended and only waits for whoever reaps it. */
export function groupAlive(pgid: number, list: GroupLister = psGroupMembers): boolean {
  try {
    process.kill(-pgid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
  }
  return list(pgid).some((member) => !member.stat.startsWith("Z"));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const REAP_FLOOR_MS = 1000;

/**
 * Runs a command without a shell. A timeout, an abort or too much output ends the whole process group (SIGTERM, then
 * SIGKILL after `killGraceMs`). The result is returned once the group is gone, or `leftoverProcesses` says it was not
 * after the grace; a descendant that started its own process group is out of reach. A command that cannot start
 * resolves with `code: null`.
 */
export function runProcess(command: string, args: string[], opts: ProcOptions): Promise<ProcResult> {
  return new Promise((resolve) => {
    if (opts.signal?.aborted) {
      resolve({ code: null, stdout: "", stderr: "", timedOut: false, aborted: true, outputLimit: null, leftoverProcesses: false });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let leftover = false;
    let outputLimit: OutputLimit | null = null;
    let received = 0;
    let killTimer: NodeJS.Timeout | undefined;
    let termAt: number | null = null;
    const settleMs = Math.min(opts.killGraceMs, 3000);
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      shell: false,
      detached: true,
      stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let onClosed: () => void = () => {};
    const closedPromise = new Promise<void>((r) => (onClosed = r));

    const signalGroup = (sig: NodeJS.Signals) => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, sig);
      } catch {
        try {
          child.kill(sig);
        } catch {
          // already gone
        }
      }
    };
    const terminate = () => {
      termAt ??= Date.now();
      signalGroup("SIGTERM");
      killTimer ??= setTimeout(() => signalGroup("SIGKILL"), opts.killGraceMs);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, opts.timeoutMs);
    const onAbort = () => {
      aborted = true;
      terminate();
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (code: number | null, extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({ code: outputLimit ? null : code, stdout, stderr: stderr.slice(-opts.stderrTailChars) + extra, timedOut, aborted, outputLimit, leftoverProcesses: leftover });
    };

    // Splits stdout into lines. A line is only held until its newline arrives, and a line past `maxLineBytes` is not held at all.
    let buf = "";
    let bufBytes = 0;
    let skipped = 0;
    const emit = (line: string) => {
      const bytes = skipped + Buffer.byteLength(line);
      skipped = 0;
      opts.lines?.onLine(bytes > opts.lines.maxLineBytes ? `<line omitted: ${bytes} bytes>` : line);
    };
    const feed = (chunk: string) => {
      const max = opts.lines?.maxLineBytes ?? 0;
      let start = 0;
      for (let i = chunk.indexOf("\n"); i >= 0; i = chunk.indexOf("\n", start)) {
        emit(buf + chunk.slice(start, i));
        buf = "";
        bufBytes = 0;
        start = i + 1;
      }
      if (start < chunk.length) {
        const rest = start === 0 ? chunk : chunk.slice(start);
        buf += rest;
        bufBytes += Buffer.byteLength(rest);
      }
      if (bufBytes > max) {
        skipped += bufBytes;
        buf = "";
        bufBytes = 0;
      }
    };
    const flush = () => {
      if (buf !== "" || skipped > 0) {
        const last = buf;
        buf = "";
        bufBytes = 0;
        emit(last);
      }
    };

    // setEncoding keeps a multi-byte character that arrives split across two chunks in one piece.
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const bytes = Buffer.byteLength(chunk);
      if (outputLimit) {
        outputLimit.droppedBytes += bytes;
        return;
      }
      if (received + bytes > opts.stdoutLimitBytes) {
        outputLimit = { limitBytes: opts.stdoutLimitBytes, droppedBytes: bytes };
        terminate();
        return;
      }
      received += bytes;
      if (opts.lines) feed(chunk);
      else stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
      // Trimming only past twice the tail keeps this from copying the whole tail on every chunk.
      if (stderr.length > opts.stderrTailChars * 2) stderr = stderr.slice(-opts.stderrTailChars);
    });
    child.on("error", (error) => finish(null, error.message));
    child.on("close", () => onClosed());
    child.on("exit", (code) => {
      clearTimeout(timer);
      void (async () => {
        const pgid = child.pid;
        if (pgid !== undefined && groupAlive(pgid, opts.listGroup)) {
          if (termAt === null) terminate();
          // A killed group still needs the kernel to reap it; on a loaded host that can take longer than a short
          // configured grace, so the wait after SIGKILL has a floor.
          const deadline = (termAt ?? Date.now()) + opts.killGraceMs + Math.max(settleMs, REAP_FLOOR_MS);
          // Each poll past a live kill(2) probe lists processes with ps, so the wait backs off.
          for (let wait = 25; groupAlive(pgid, opts.listGroup) && Date.now() < deadline; wait = Math.min(wait * 2, 100)) await sleep(wait);
          leftover = groupAlive(pgid, opts.listGroup);
        }
        let settleTimer: NodeJS.Timeout | undefined;
        const timeout = new Promise<void>((r) => (settleTimer = setTimeout(r, settleMs)));
        await Promise.race([closedPromise, timeout]);
        clearTimeout(settleTimer);
        child.stdout?.destroy();
        child.stderr?.destroy();
        if (opts.lines && !settled) flush();
        finish(code);
      })();
    });
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(opts.input);
    }
  });
}
