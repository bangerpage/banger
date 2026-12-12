import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { groupAlive, runProcess, type ProcOptions } from "./proc.js";

const node = (script: string): [string, string[]] => ["node", ["-e", script]];
const opts = (over: Partial<ProcOptions> = {}): ProcOptions => ({
  cwd: process.cwd(),
  env: process.env,
  timeoutMs: 10_000,
  killGraceMs: 200,
  stdoutLimitBytes: 1024 * 1024,
  stderrTailChars: 1024,
  ...over,
});

async function until(check: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return check();
}

describe("output limits without lines", () => {
  it("stops at the stdout limit, keeps no more than it, and reports what was dropped", async () => {
    const res = await runProcess(...node("process.stdout.write('x'.repeat(4000)); setTimeout(() => {}, 60000)"), opts({ stdoutLimitBytes: 1000 }));
    expect(res.stdout.length).toBeLessThanOrEqual(1000);
    expect(res.outputLimit).toEqual({ limitBytes: 1000, droppedBytes: expect.any(Number) });
    expect(res.outputLimit!.droppedBytes).toBeGreaterThan(0);
    expect(res.code).toBeNull();
    expect(res.timedOut).toBe(false);
  });

  it("keeps only the tail of stderr", async () => {
    const res = await runProcess(...node("process.stderr.write('a'.repeat(5000) + 'END')"), opts({ stderrTailChars: 100 }));
    expect(res.stderr.length).toBeLessThanOrEqual(100);
    expect(res.stderr.endsWith("END")).toBe(true);
    expect(res.outputLimit).toBeNull();
    expect(res.code).toBe(0);
  });
});

describe("output limits with lines", () => {
  const collect = (over: Partial<ProcOptions> = {}, maxLineBytes = 1000) => {
    const got: string[] = [];
    const options = opts({ ...over, lines: { onLine: (l) => got.push(l), maxLineBytes } });
    return { got, options };
  };

  it("hands over each line, including an empty one and a last one without a newline, and keeps no stdout", async () => {
    const { got, options } = collect();
    const res = await runProcess(...node("process.stdout.write('a\\n\\nb\\nc')"), options);
    expect(got).toEqual(["a", "", "b", "c"]);
    expect(res.stdout).toBe("");
    expect(res.outputLimit).toBeNull();
  });

  it("keeps a multi-byte character that arrives split", async () => {
    const { got, options } = collect();
    await runProcess(...node("const b = Buffer.from('あい\\n'); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 60)"), options);
    expect(got).toEqual(["あい"]);
  });

  it("replaces a line past maxLineBytes with a marker and delivers the next line intact", async () => {
    const { got, options } = collect();
    await runProcess(...node("process.stdout.write('y'.repeat(5000)); setTimeout(() => process.stdout.write('y'.repeat(5000) + '\\nnext\\n'), 60)"), options);
    expect(got).toEqual(["<line omitted: 10000 bytes>", "next"]);
  });

  it("stops the group at the total limit", async () => {
    const { got, options } = collect({ stdoutLimitBytes: 50 });
    const res = await runProcess(...node("process.stdout.write('0123456789\\n'.repeat(3)); setTimeout(() => process.stdout.write('0123456789\\n'.repeat(30)), 60); setTimeout(() => {}, 60000)"), options);
    expect(res.outputLimit?.limitBytes).toBe(50);
    expect(res.code).toBeNull();
    expect(got.length).toBeLessThanOrEqual(5);
  });
});

describe("process group end", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "eval-proc-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const pgid = () => Number.parseInt(readFileSync(join(dir, "pgid"), "utf8").trim(), 10);
  const writePgid = 'echo $$ > "$DIR/pgid"';
  const env = () => ({ ...process.env, DIR: dir });

  it("ends a lingering grandchild on abort", async () => {
    const controller = new AbortController();
    const pending = runProcess("sh", ["-c", `${writePgid}; sleep 600 & wait`], opts({ env: env(), signal: controller.signal }));
    expect(await until(() => { try { return pgid() > 0; } catch { return false; } })).toBe(true);
    controller.abort();
    const res = await pending;
    expect(res.aborted).toBe(true);
    expect(res.leftoverProcesses).toBe(false);
    expect(await until(() => !groupAlive(pgid()))).toBe(true);
  });

  it("ends a lingering grandchild on timeout, even one that ignores SIGTERM", async () => {
    const res = await runProcess("sh", ["-c", `${writePgid}; sh -c 'trap "" TERM; sleep 600' & wait`], opts({ env: env(), timeoutMs: 300 }));
    expect(res.timedOut).toBe(true);
    expect(res.leftoverProcesses).toBe(false);
    expect(await until(() => !groupAlive(pgid()))).toBe(true);
  });

  it("ends a grandchild that outlives the leader and still holds stdout", async () => {
    const started = Date.now();
    const res = await runProcess("sh", ["-c", `${writePgid}; sleep 600 & exit 0`], opts({ env: env() }));
    expect(res.code).toBe(0);
    expect(res.timedOut).toBe(false);
    expect(res.leftoverProcesses).toBe(false);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(await until(() => !groupAlive(pgid()))).toBe(true);
  });

  it("ends a SIGTERM-ignoring grandchild after the leader exits normally", async () => {
    const res = await runProcess("sh", ["-c", `${writePgid}; sh -c 'trap "" TERM; sleep 600' & exit 0`], opts({ env: env() }));
    expect(res.code).toBe(0);
    expect(res.leftoverProcesses).toBe(false);
    expect(await until(() => !groupAlive(pgid()))).toBe(true);
  });

  it("reports leftoverProcesses when the group does not empty by the deadline", async () => {
    const kill = process.kill.bind(process);
    const spy = vi.spyOn(process, "kill").mockImplementation(((pid: number, sig?: string | number) => (sig === 0 ? true : kill(pid, sig))) as typeof process.kill);
    try {
      const started = Date.now();
      const res = await runProcess(...node("0"), opts({ killGraceMs: 100, listGroup: () => [{ stat: "S" }] }));
      expect(res.leftoverProcesses).toBe(true);
      expect(Date.now() - started).toBeLessThan(3000);
    } finally {
      spy.mockRestore();
    }
  });

  it("does not count a zombie as a member of the group", () => {
    const spy = vi.spyOn(process, "kill").mockImplementation((() => true) as typeof process.kill);
    try {
      expect(groupAlive(4242, () => [{ stat: "Z" }, { stat: "Z+" }])).toBe(false);
      expect(groupAlive(4242, () => [{ stat: "Z" }, { stat: "S" }])).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
