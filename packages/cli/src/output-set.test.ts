import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseStopFile } from "./capture.js";
import { CliError } from "./errors.js";
import { commitStaged, OutputRollbackError, stageFile, withOutputStage, writeFileAtomic, type StagedSet } from "./output-set.js";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});
const fsp = await import("node:fs/promises");
const rename = vi.mocked(fsp.rename);
const realRename = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).rename;

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "banger-outset-"));
  rename.mockImplementation(realRename);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const owns = (name: string) => parseStopFile(name) !== null;
const names = async (path: string) => (await readdir(path)).sort();
const setOf = (stageDir: string, to = dir): StagedSet => ({ from: stageDir, to, owns });

describe("withOutputStage", () => {
  it("AC-CAP-12 a failure inside the stage leaves the earlier set and the user's files, and removes the stage", async () => {
    await writeFile(join(dir, "stop-000-step-000.png"), "old");
    await writeFile(join(dir, "notes.txt"), "mine");
    await expect(
      withOutputStage(dir, async (stage) => {
        await stageFile(setOf(stage.dir), "stop-000-step-000.png", "new");
        throw new Error("render failed");
      }),
    ).rejects.toThrow("render failed");
    expect(await names(dir)).toEqual(["notes.txt", "stop-000-step-000.png"]);
    expect(await readFile(join(dir, "stop-000-step-000.png"), "utf8")).toBe("old");
  });

  it("AC-CAP-15 removes stages of finished processes and of this one, and keeps look-alikes and live stages", async () => {
    // pid 2^22 + 1 is above any pid the kernel hands out by default; this process's parent is alive.
    const gone = 4_194_305;
    for (const name of [`.banger-stage-${gone}`, `.banger-stage-${process.pid}`, `.banger-stage-${process.ppid}`, ".banger-stage-x", ".banger-stage-12-old", "banger-stage-9"]) {
      await mkdir(join(dir, name));
      await writeFile(join(dir, name, "f"), "x");
    }
    await withOutputStage(dir, async () => {});
    expect(await names(dir)).toEqual([".banger-stage-12-old", ".banger-stage-x", `.banger-stage-${process.ppid}`, "banger-stage-9"].sort());
  });

  it("AC-CAP-14 keeps a finished run's stage that still holds files set aside, and says where they are", async () => {
    const gone = 4_194_305;
    const flat = join(dir, `.banger-stage-${gone}`);
    const nested = join(dir, `.banger-stage-${gone + 1}`);
    const emptyAside = join(dir, `.banger-stage-${gone + 2}`);
    await mkdir(join(flat, ".old"), { recursive: true });
    await writeFile(join(flat, ".old", "stop-000-step-000.png"), "old");
    await mkdir(join(nested, "ja", ".old"), { recursive: true });
    await writeFile(join(nested, "ja", ".old", "stop-000-step-000.png"), "old-ja");
    await mkdir(join(emptyAside, ".old"), { recursive: true });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await withOutputStage(dir, async () => {});
      await withOutputStage(dir, async () => {});
      const lines = stderr.mock.calls.map((call) => String(call[0]));
      expect(lines.filter((line) => line.includes(join(flat, ".old")))).toHaveLength(2);
      expect(lines.filter((line) => line.includes(join(nested, "ja", ".old")))).toHaveLength(2);
      expect(lines.join("")).not.toContain(emptyAside);
    } finally {
      stderr.mockRestore();
    }
    expect(await names(dir)).toEqual([`.banger-stage-${gone}`, `.banger-stage-${gone + 1}`]);
    expect(await readFile(join(flat, ".old", "stop-000-step-000.png"), "utf8")).toBe("old");
    expect(await readFile(join(nested, "ja", ".old", "stop-000-step-000.png"), "utf8")).toBe("old-ja");
  });

  it("does not create the output folder when nothing was staged", async () => {
    const out = join(dir, "missing");
    await withOutputStage(out, async () => {});
    await expect(readdir(out)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("commitStaged", () => {
  it("AC-CAP-10 AC-CAP-15 replaces the set's files, drops the ones no longer produced and leaves everything else", async () => {
    for (const name of ["stop-000-step-000.png", "stop-001-step-000.png", "notes.txt", "stop-0001-step-001.png", "stop-001-step-001.png.bak"]) {
      await writeFile(join(dir, name), "old");
    }
    await mkdir(join(dir, "sub"));
    await writeFile(join(dir, "sub", "stop-000-step-000.png"), "keep");
    await withOutputStage(dir, async (stage) => {
      const set = setOf(stage.dir);
      await stageFile(set, "stop-000-step-000.png", "new");
      await commitStaged([set]);
    });
    expect(await names(dir)).toEqual(["notes.txt", "stop-000-step-000.png", "stop-0001-step-001.png", "stop-001-step-001.png.bak", "sub"]);
    expect(await readFile(join(dir, "stop-000-step-000.png"), "utf8")).toBe("new");
    expect(await readFile(join(dir, "sub", "stop-000-step-000.png"), "utf8")).toBe("keep");
  });

  it("AC-CAP-16 a set without new files still removes its earlier files", async () => {
    await mkdir(join(dir, "ja"));
    await writeFile(join(dir, "ja", "stop-000-step-000.png"), "old");
    await withOutputStage(dir, async (stage) => {
      await commitStaged([{ from: join(stage.dir, "ja"), to: join(dir, "ja"), owns }]);
    });
    expect(await names(join(dir, "ja"))).toEqual([]);
  });

  it("AC-CAP-14 a failure while placing restores every set and reports the final path with exit 2", async () => {
    await mkdir(join(dir, "ja"));
    await mkdir(join(dir, "en"));
    await writeFile(join(dir, "ja", "stop-000-step-000.png"), "old-ja");
    await writeFile(join(dir, "en", "stop-000-step-000.png"), "old-en");
    // A folder where the new file must go.
    await mkdir(join(dir, "en", "stop-001-step-000.png"));
    const error = await withOutputStage(dir, async (stage) => {
      const ja: StagedSet = { from: join(stage.dir, "ja"), to: join(dir, "ja"), owns };
      const en: StagedSet = { from: join(stage.dir, "en"), to: join(dir, "en"), owns };
      await stageFile(ja, "stop-000-step-000.png", "new-ja");
      await stageFile(en, "stop-001-step-000.png", "new-en");
      await commitStaged([ja, en]);
    }).catch((e) => e);
    expect(error).toBeInstanceOf(CliError);
    expect(error).not.toBeInstanceOf(OutputRollbackError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toContain(join(dir, "en", "stop-001-step-000.png"));
    expect(await readFile(join(dir, "ja", "stop-000-step-000.png"), "utf8")).toBe("old-ja");
    expect(await readFile(join(dir, "en", "stop-000-step-000.png"), "utf8")).toBe("old-en");
    expect(await names(dir)).toEqual(["en", "ja"]);
  });

  it("AC-CAP-14 a restore that also fails raises OutputRollbackError and keeps the stage with the files set aside", async () => {
    await writeFile(join(dir, "stop-000-step-000.png"), "old");
    const error = await withOutputStage(dir, async (stage) => {
      const set = setOf(stage.dir);
      await stageFile(set, "stop-000-step-000.png", "new");
      await stageFile(set, "stop-001-step-000.png", "new");
      let calls = 0;
      rename.mockImplementation(async (from, to) => {
        calls++;
        // 1: set the old file aside, 2: place the first new file, 3: place the second (fails),
        // 4: take the first back out, 5: put the old file back (fails).
        if (calls === 3 || calls === 5) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
        return realRename(from, to);
      });
      await commitStaged([set]);
    }).catch((e) => e);
    expect(error).toBeInstanceOf(OutputRollbackError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toContain("could not put back");
    expect(error.message).toContain(join(dir, "stop-000-step-000.png"));
    expect(error.message).toContain(join(dir, ".banger-stage-" + process.pid, ".old"));
    const stage = join(dir, `.banger-stage-${process.pid}`);
    expect(await names(join(stage, ".old"))).toEqual(["stop-000-step-000.png"]);
  });

  it("AC-CAP-14 a later run in the same process moves the kept stage aside instead of reusing it", async () => {
    await writeFile(join(dir, "stop-000-step-000.png"), "old");
    const stage = join(dir, `.banger-stage-${process.pid}`);
    await mkdir(join(stage, ".old"), { recursive: true });
    await rename(join(dir, "stop-000-step-000.png"), join(stage, ".old", "stop-000-step-000.png"));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    let message = "";
    try {
      await withOutputStage(dir, async (next) => {
        const set = setOf(next.dir);
        await stageFile(set, "stop-000-step-000.png", "new");
        await commitStaged([set]);
      });
      message = stderr.mock.calls.map((call) => String(call[0])).join("");
    } finally {
      stderr.mockRestore();
    }
    const kept = (await names(dir)).filter((name) => name.startsWith(".banger-"));
    expect(kept).toHaveLength(1);
    expect(kept[0]).not.toBe(`.banger-stage-${process.pid}`);
    expect(await readFile(join(dir, kept[0]!, ".old", "stop-000-step-000.png"), "utf8")).toBe("old");
    expect(message).toContain(join(dir, kept[0]!, ".old"));
    expect(await readFile(join(dir, "stop-000-step-000.png"), "utf8")).toBe("new");
  });
});

describe("writeFileAtomic", () => {
  it("AC-CAP-17 writes through a temporary file that is gone afterwards", async () => {
    const target = join(dir, "out", "a.png");
    await writeFileAtomic(target, "one");
    await writeFileAtomic(target, "two");
    expect(await readFile(target, "utf8")).toBe("two");
    expect(await names(join(dir, "out"))).toEqual(["a.png"]);
  });

  it("AC-CAP-17 a failed write keeps the earlier file and leaves no temporary file", async () => {
    const target = join(dir, "a.png");
    await writeFile(target, "earlier");
    rename.mockRejectedValueOnce(Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }));
    const error = await writeFileAtomic(target, "later").catch((e) => e);
    expect(error).toBeInstanceOf(CliError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toContain(target);
    expect(await readFile(target, "utf8")).toBe("earlier");
    expect(await names(dir)).toEqual(["a.png"]);
  });
});
