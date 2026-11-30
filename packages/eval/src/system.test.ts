import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EvalError } from "./errors.js";
import { acquireLock, LOCK_DIR, realExec, realHead } from "./system.js";

const node = (script: string): [string, string[]] => ["node", ["-e", script]];
const opts = (over: Partial<Parameters<typeof realExec>[2]> = {}) => ({ cwd: process.cwd(), env: process.env, timeoutMs: 10_000, ...over });

describe("realExec", () => {
  it("returns output and exit code, and passes stdin", async () => {
    expect(await realExec(...node("process.stdout.write('hi'); process.stderr.write('e')"), opts())).toMatchObject({ code: 0, stdout: "hi", stderr: "e" });
    expect((await realExec(...node("process.exit(3)"), opts())).code).toBe(3);
    const echoed = await realExec("node", ["-e", "process.stdin.pipe(process.stdout)"], opts({ input: "from stdin" }));
    expect(echoed.stdout).toBe("from stdin");
  });

  it("keeps a multi-byte character that arrives in two writes", async () => {
    const script = "const b = Buffer.from('あ'); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 50)";
    expect((await realExec(...node(script), opts())).stdout).toBe("あ");
  });

  it("times out and aborts a child that does not finish", async () => {
    const timed = await realExec(...node("setTimeout(() => {}, 60000)"), opts({ timeoutMs: 200 }));
    expect(timed).toMatchObject({ timedOut: true });
    const controller = new AbortController();
    const pending = realExec(...node("setTimeout(() => {}, 60000)"), opts({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 100);
    expect(await pending).toMatchObject({ aborted: true });
    expect(await realExec(...node("0"), opts({ signal: controller.signal }))).toMatchObject({ aborted: true });
  });

  it("resolves with code null for a command that cannot start", async () => {
    expect((await realExec("definitely-not-a-command-xyz", [], opts())).code).toBeNull();
  });
});

describe("acquireLock", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "eval-lock-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const lockFile = () => join(home, LOCK_DIR, "lock");

  it("lives under the home dir whatever TMPDIR is, and refuses a second taker until released", () => {
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = join(home, "elsewhere");
    try {
      const release = acquireLock(home);
      expect(readFileSync(lockFile(), "utf8").trim()).toBe(String(process.pid));
      expect(() => acquireLock(home)).toThrow(EvalError);
      release();
      release();
      acquireLock(home)();
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
  });

  it("refuses two takers that start at once", async () => {
    const results = await Promise.allSettled([Promise.resolve().then(() => acquireLock(home)), Promise.resolve().then(() => acquireLock(home))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("only removes a lock that holds its own pid", () => {
    const release = acquireLock(home);
    writeFileSync(lockFile(), "999999\n");
    release();
    expect(readFileSync(lockFile(), "utf8")).toBe("999999\n");
  });

  it("takes over a lock whose pid is dead or unreadable", () => {
    mkdirSync(join(home, LOCK_DIR), { recursive: true });
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
    for (const content of [`${dead}\n`, "", "garbage"]) {
      writeFileSync(lockFile(), content);
      const release = acquireLock(home);
      expect(readFileSync(lockFile(), "utf8").trim()).toBe(String(process.pid));
      release();
    }
  });
});

describe("realHead", () => {
  let server: Server;
  let base: string;
  beforeEach(async () => {
    server = createServer((req, res) => {
      res.statusCode = req.url === "/ok" ? 200 : 404;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("returns the status, and null for a refused connection", async () => {
    expect(await realHead(`${base}/ok`, 5000)).toEqual({ status: 200 });
    expect(await realHead(`${base}/missing`, 5000)).toEqual({ status: 404 });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await realHead(`${base}/ok`, 5000)).toEqual({ status: null });
    server = createServer();
  });
});
