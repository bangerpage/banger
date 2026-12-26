import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CliError } from "../errors.js";

const calls: string[] = [];
/** Runs once, right after the given read of a path ending in `.lock` returns: the moment a rival can act. */
let afterLockRead: { nth: number; run: () => void } | undefined;
let lockReads = 0;
/** Makes `writeSync` write at most this many characters and report success, as a nearly full disk can. */
let shortWrite: number | undefined;
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: ((path: string, options?: unknown) => {
      const result = actual.readFileSync(path, options as never);
      if (String(path).endsWith(".lock") && ++lockReads === afterLockRead?.nth) {
        const hook = afterLockRead;
        afterLockRead = undefined;
        hook.run();
      }
      return result;
    }) as typeof actual.readFileSync,
    writeSync: ((fd: number, data: string) => actual.writeSync(fd, data.slice(0, shortWrite))) as typeof actual.writeSync,
    fsyncSync: (fd: number) => {
      calls.push("fsync");
      return actual.fsyncSync(fd);
    },
    renameSync: (from: string, to: string) => {
      calls.push("rename");
      return actual.renameSync(from, to);
    },
  };
});

const { withFileLock, writeFileAtomic } = await import("./safe-write.js");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "banger-safe-write-"));
  calls.length = 0;
  lockReads = 0;
  afterLockRead = undefined;
  shortWrite = undefined;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("withFileLock (AC-RC-14)", () => {
  it("holds <file>.lock while it runs and leaves nothing behind", () => {
    const file = join(dir, "data.json");
    const seen = withFileLock(file, () => existsSync(`${file}.lock`));
    expect(seen).toBe(true);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  it("releases the lock when the function throws", () => {
    const file = join(dir, "data.json");
    expect(() =>
      withFileLock(file, () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("gives up with CliError(2) when another process keeps the lock", () => {
    const file = join(dir, "data.json");
    writeFileSync(`${file}.lock`, "someone-else");
    const error = (() => {
      try {
        withFileLock(file, () => 1, { waitMs: 60, staleMs: 60_000 });
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).exitCode).toBe(2);
    expect((error as CliError).message).toContain(`${file}.lock`);
    expect(readFileSync(`${file}.lock`, "utf8")).toBe("someone-else");
  });

  it("takes over a lock older than staleMs", () => {
    const file = join(dir, "data.json");
    writeFileSync(`${file}.lock`, "dead-process");
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${file}.lock`, old, old);
    expect(withFileLock(file, () => "ok", { waitMs: 500, staleMs: 10_000 })).toBe("ok");
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  const stale = (lock: string, token: string) => {
    writeFileSync(lock, token);
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
  };
  const outcome = (run: () => unknown) => {
    try {
      return run();
    } catch (e) {
      return e;
    }
  };

  it("two takers of one stale lock: the one that lost the race leaves the winner's lock alone", () => {
    const file = join(dir, "data.json");
    const lock = `${file}.lock`;
    stale(lock, "dead-process");
    // Both saw the stale lock; the rival removes it and takes the lock between our check and our takeover.
    afterLockRead = {
      nth: 2,
      run: () => {
        rmSync(lock);
        writeFileSync(lock, "rival");
      },
    };
    let ran = false;
    const error = outcome(() =>
      withFileLock(
        file,
        () => {
          ran = true;
        },
        { waitMs: 100, staleMs: 10_000 },
      ),
    );
    expect(ran).toBe(false);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).exitCode).toBe(2);
    expect(readFileSync(lock, "utf8")).toBe("rival");
    expect(readdirSync(dir)).toEqual(["data.json.lock"]);
  });

  it("a fresh lock created after the stale check is not removed, even with the same (empty) contents", () => {
    const file = join(dir, "data.json");
    const lock = `${file}.lock`;
    // A process that died between creating the lock and writing its token leaves an empty lock.
    stale(lock, "");
    // Another process takes over and has created its lock but not written its token yet.
    afterLockRead = {
      nth: 2,
      run: () => {
        rmSync(lock);
        writeFileSync(lock, "");
      },
    };
    let ran = false;
    const error = outcome(() =>
      withFileLock(
        file,
        () => {
          ran = true;
        },
        { waitMs: 100, staleMs: 10_000 },
      ),
    );
    expect(ran).toBe(false);
    expect(error).toBeInstanceOf(CliError);
    expect(existsSync(lock)).toBe(true);
    expect(readdirSync(dir)).toEqual(["data.json.lock"]);
  });

  it("does not remove a lock whose token is not its own", () => {
    const file = join(dir, "data.json");
    withFileLock(file, () => {
      writeFileSync(`${file}.lock`, "taken-over");
    });
    expect(readFileSync(`${file}.lock`, "utf8")).toBe("taken-over");
  });
});

describe("writeFileAtomic (AC-RC-17)", () => {
  it("fsyncs before it renames, and applies the mode to the file", () => {
    const file = join(dir, "out.json");
    writeFileAtomic(file, "{}\n", 0o600);
    expect(calls).toEqual(["fsync", "rename"]);
    expect(readFileSync(file, "utf8")).toBe("{}\n");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["out.json"]);
  });

  it("writes the whole text even when one write call stops short", () => {
    const file = join(dir, "out.json");
    shortWrite = 3;
    writeFileAtomic(file, '{"token":"abcdef"}\n');
    expect(readFileSync(file, "utf8")).toBe('{"token":"abcdef"}\n');
  });

  it("leaves no temporary file and throws CliError(2) when it cannot write", () => {
    const file = join(dir, "missing", "out.json");
    const error = (() => {
      try {
        writeFileAtomic(file, "x");
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).exitCode).toBe(2);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("leaves no temporary file when the rename fails", () => {
    const file = join(dir, "target");
    mkdirSync(file);
    writeFileSync(join(file, "keep"), "x");
    expect(() => writeFileAtomic(file, "x")).toThrow(CliError);
    expect(readdirSync(dir)).toEqual(["target"]);
  });
});
