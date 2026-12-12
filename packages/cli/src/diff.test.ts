import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expandStates } from "./capture.js";
import {
  folderIds,
  formatDiffLines,
  loadSnapFolder,
  pairStates,
  parseBaseline,
  stateIds,
  summarize,
  withGitDeck,
  type DiffItem,
  type DiffReport,
} from "./diff.js";
import { CliError } from "./errors.js";

let work = "";
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "banger-diff-unit-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

const path = [
  { kind: "frame", frame: "intro", steps: 0 },
  { kind: "frame", frame: "points", steps: 2 },
  { kind: "frame", frame: "points", steps: 0 },
  { kind: "overview", steps: 0 },
] as const;

describe("parseBaseline (AC-DIFF-4)", () => {
  it("tells git:, a directory and a file apart", () => {
    const dir = mkdtempSync(join(work, "d-"));
    const file = join(dir, "a.html");
    writeFileSync(file, "x");
    expect(parseBaseline("git:HEAD~1")).toEqual({ kind: "git", rev: "HEAD~1" });
    expect(parseBaseline(dir)).toEqual({ kind: "folder", dir });
    expect(parseBaseline(file)).toEqual({ kind: "html", file });
  });

  it.each([["git:"], ["git:-x"], [""], [join("/nonexistent", "baseline")]])("rejects %j with exit 2", (spec) => {
    try {
      parseBaseline(spec);
      throw new Error("did not throw");
    } catch (error) {
      expect(error).toBeInstanceOf(CliError);
      expect((error as CliError).exitCode).toBe(2);
    }
  });

  it("points at the git:<rev> form when the baseline does not exist", () => {
    expect(() => parseBaseline("/nonexistent/x")).toThrow("git:<rev>");
  });
});

describe("stateIds and pairStates (AC-DIFF-9)", () => {
  it("numbers stops of one frame by occurrence and names the overview", () => {
    const ids = stateIds(path, expandStates(path, "last"), "last", "frame");
    expect(ids.map((id) => id.display)).toEqual(["intro#0", "points#0", "points#1", "overview#0"]);
    expect(ids.map((id) => id.step)).toEqual([0, 2, 0, 0]);
    expect(ids[3]!.frame).toBe("overview");
  });

  it("adds the step to the key only with --steps all", () => {
    const all = stateIds(path, expandStates(path, "all"), "all", "frame");
    expect(all.map((id) => id.display)).toContain("points#0@2");
    const last = stateIds(path, expandStates(path, "last"), "last", "frame");
    const fewer = [{ kind: "frame", frame: "points", steps: 5 }] as const;
    const other = stateIds(fewer, expandStates(fewer, "last"), "last", "frame");
    expect(pairStates(other, last).paired.map(([b, a]) => [b.step, a.step])).toEqual([[5, 2]]);
  });

  it("pairs by frame and occurrence across an insertion, reporting added and removed", () => {
    const before = stateIds(path, expandStates(path, "last"), "last", "frame");
    const next = [path[0], { kind: "frame", frame: "extra", steps: 0 }, path[1], path[2], path[3]] as const;
    const after = stateIds(next, expandStates(next, "last"), "last", "frame");
    const { paired, added, removed } = pairStates(before, after);
    expect(added.map((id) => id.display)).toEqual(["extra#0"]);
    expect(removed).toEqual([]);
    expect(paired.map(([b, a]) => [b.index, a.index])).toEqual([
      [0, 0],
      [1, 2],
      [2, 3],
      [3, 4],
    ]);
  });

  it("pairs a reordered stop and keeps both indexes; reports a removal in the before order", () => {
    const before = stateIds(path, expandStates(path, "last"), "last", "frame");
    const swapped = [path[1], path[0], path[3]] as const;
    const after = stateIds(swapped, expandStates(swapped, "last"), "last", "frame");
    const { paired, added, removed } = pairStates(before, after);
    expect(paired.map(([b, a]) => [b.index, a.index])).toEqual([
      [1, 0],
      [0, 1],
      [3, 2],
    ]);
    expect(added).toEqual([]);
    expect(removed.map((id) => id.display)).toEqual(["points#1"]);
  });

  it("an index key never equals a frame key", () => {
    const byFrame = stateIds(path, expandStates(path, "last"), "last", "frame");
    const byIndex = stateIds(path, expandStates(path, "last"), "last", "index");
    expect(pairStates(byFrame, byIndex).paired).toEqual([]);
    expect(byIndex[0]!.display).toBe("stop-000");
  });
});

describe("folderIds (AC-DIFF-9)", () => {
  const files = [
    { stop: 0, step: 0, path: "/a/stop-000-step-000.png" },
    { stop: 1, step: 0, path: "/a/stop-001-step-000.png" },
    { stop: 1, step: 2, path: "/a/stop-001-step-002.png" },
  ];
  it("keeps the largest step of each stop for last and every file for all, carrying the path", () => {
    const last = folderIds(files, "last");
    expect(last.map((f) => [f.index, f.step, f.path])).toEqual([
      [0, 0, "/a/stop-000-step-000.png"],
      [1, 2, "/a/stop-001-step-002.png"],
    ]);
    expect(folderIds(files, "all")).toHaveLength(3);
    expect(folderIds(files, "all")[2]!.display).toBe("stop-001@2");
  });
  it("matches states of the current deck by index only", () => {
    const current = stateIds(path, expandStates(path, "last"), "last", "index");
    const { paired, added, removed } = pairStates(folderIds(files, "last"), current);
    expect(paired.map(([b, a]) => [b.index, a.index])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(added.map((id) => id.index)).toEqual([2, 3]);
    expect(removed).toEqual([]);
  });
});

const item = (over: Partial<DiffItem>): DiffItem => ({ key: "k", status: "unchanged", ...over });
const report = (items: DiffItem[], matchedBy: "frame" | "index" = "frame"): DiffReport => ({
  items,
  summary: summarize(items),
  matchedBy,
  failed: [],
  images: [],
  baselineFailed: 0,
  baselineMissingLanguages: [],
});

describe("formatDiffLines (AC-DIFF-5, AC-DIFF-13)", () => {
  const changed = item({
    status: "changed",
    frame: "intro",
    before: { index: 2, step: 0 },
    after: { index: 3, step: 0 },
    diffPixels: 4000,
    diffRatio: 0.0420,
    bbox: { x: 120, y: 90, width: 741, height: 311 },
  });
  const opts = { tags: {}, selection: "last" as const, pages: [] };

  it("writes the changed, added and removed lines and the summary", () => {
    const lines = formatDiffLines(
      report([
        changed,
        item({ status: "added", frame: "extra", after: { index: 1, step: 0 } }),
        item({ status: "removed", frame: "gone", before: { index: 5, step: 0 } }),
        item({ status: "unchanged", frame: "same" }),
      ]),
      opts,
    );
    expect(lines).toEqual([
      'changed: stop 3 (was 2) "intro" step last  4.20% (x 120-860, y 90-400)',
      'added: stop 1 "extra" step last',
      'removed: stop 5 "gone" step last',
      "1 changed, 1 added, 1 removed, 1 unchanged",
    ]);
  });

  it("marks an identical run, cuts a long frame and escapes control characters", () => {
    expect(formatDiffLines(report([item({ frame: "a" })]), opts)).toEqual(["0 changed, 0 added, 0 removed, 1 unchanged (identical)"]);
    const long = item({ status: "added", frame: `x\u001b[31m${"y".repeat(100)}`, after: { index: 0, step: 1 } });
    const [line] = formatDiffLines(report([long]), { ...opts, selection: "all" });
    expect(line).toContain("\\u001b");
    expect(line).not.toContain("\u001b");
    expect(line).toMatch(/…"/);
    expect(line).toContain("step 1");
  });

  it("prefixes the language tag and lists written pages", () => {
    const ja = { ...changed, language: "ja" };
    const lines = formatDiffLines(report([ja]), { tags: { ja: "[ja] " }, selection: "last", pages: [{ path: "snap/diff-01.png", stops: [3, 7] }] });
    expect(lines[0]!.startsWith("[ja] changed:")).toBe(true);
    expect(lines[1]).toBe("wrote snap/diff-01.png (stops 3, 7)");
  });

  it("adds the note before the summary only when matched by index", () => {
    const byIndex = formatDiffLines(report([changed], "index"), { ...opts, pages: [{ path: "p.png", stops: [3] }] });
    expect(byIndex.slice(-3, -1)).toEqual([
      "wrote p.png (stops 3)",
      "note: matched by stop index; inserted or removed stops make later stops look changed",
    ]);
    expect(formatDiffLines(report([changed]), opts).join("\n")).not.toContain("note:");
  });
});

describe("loadSnapFolder (AC-DIFF-8)", () => {
  const png = (dir: string, name: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), "x");
  };
  const fresh = () => mkdtempSync(join(work, "snap-"));

  it("reads a language folder that has stop PNGs and notes a flat copy it did not read", () => {
    const dir = fresh();
    png(join(dir, "ja"), "stop-000-step-000.png");
    png(join(dir, "ja"), "stop-001-step-002.png");
    return loadSnapFolder(dir, "ja", true).then((folder) => {
      expect(folder).toMatchObject({ dir: join(dir, "ja"), shadowedFlat: false });
      expect(folder!.files.map((f) => [f.stop, f.step])).toEqual([
        [0, 0],
        [1, 2],
      ]);
      png(dir, "stop-000-step-000.png");
      return loadSnapFolder(dir, "ja", true).then((again) => expect(again!.shadowedFlat).toBe(true));
    });
  });

  it("skips a language folder holding only sheets and falls back to the flat folder", async () => {
    const dir = fresh();
    png(join(dir, "en"), "sheet-01.png");
    png(dir, "stop-000-step-000.png");
    expect((await loadSnapFolder(dir, "en", true))!.dir).toBe(dir);
    expect(await loadSnapFolder(dir, "en", false)).toBeNull();
  });

  it("reads the flat folder for a deck without languages and refuses an empty one", async () => {
    const dir = fresh();
    png(dir, "stop-000-step-000.png");
    expect((await loadSnapFolder(dir, "", false))!.files).toHaveLength(1);
    const empty = fresh();
    await expect(loadSnapFolder(empty, "", false)).rejects.toThrow("no stop-NNN-step-MMM.png files");
    await expect(loadSnapFolder(empty, "en", true)).rejects.toMatchObject({ exitCode: 2 });
  });

  it("AC-CAP-11 reads stops across 999 and 1000 in numeric order and shows stop-1000", async () => {
    const dir = fresh();
    for (const name of ["stop-1000-step-000.png", "stop-999-step-000.png", "stop-001-step-1000.png", "stop-999-step-001.png"]) {
      png(dir, name);
    }
    const folder = await loadSnapFolder(dir, "", false);
    expect(folder!.files.map((f) => [f.stop, f.step])).toEqual([
      [1, 1000],
      [999, 0],
      [999, 1],
      [1000, 0],
    ]);
    const ids = folderIds(folder!.files, "last");
    expect(ids.map((id) => [id.index, id.display])).toEqual([
      [1, "stop-001"],
      [999, "stop-999"],
      [1000, "stop-1000"],
    ]);
  });

  it("AC-CAP-10 ignores names stopFileName would not produce", async () => {
    const dir = fresh();
    png(dir, "stop-000-step-000.png");
    for (const name of ["stop-0001-step-001.png", "stop-1-step-1.png", "stop-001-step-001.png.bak"]) png(dir, name);
    mkdirSync(join(dir, "stop-002-step-000.png"));
    expect((await loadSnapFolder(dir, "", false))!.files.map((f) => f.stop)).toEqual([0]);
  });
});

describe("withGitDeck (AC-DIFF-4)", () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" }).toString();

  function repo(): string {
    const dir = mkdtempSync(join(work, "repo-"));
    git(dir, "init", "-q");
    return dir;
  }

  it("extracts the committed version, not the working tree, and removes the temp dir", async () => {
    const dir = repo();
    mkdirSync(join(dir, "talks", "a [1]"), { recursive: true });
    const deck = join(dir, "talks", "a [1]", "deck.html");
    writeFileSync(deck, "committed");
    writeFileSync(join(dir, "talks", "other.html"), "other");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    writeFileSync(deck, "edited");
    let seen = "";
    await withGitDeck("HEAD", deck, async (extracted) => {
      expect(readFileSync(extracted, "utf8")).toBe("committed");
      seen = extracted;
    });
    expect(existsSync(seen)).toBe(false);
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith("banger-diff-") && seen.includes(n))).toEqual([]);
  });

  it("works for a deck at the repository root and through a symlinked path", async () => {
    const dir = repo();
    writeFileSync(join(dir, "index.html"), "root");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    const link = join(work, "link-to-repo");
    symlinkSync(dir, link);
    await withGitDeck("HEAD", join(link, "index.html"), async (extracted) => {
      expect(readFileSync(extracted, "utf8")).toBe("root");
    });
  });

  it("removes the temp dir when fn throws", async () => {
    const dir = repo();
    writeFileSync(join(dir, "index.html"), "root");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    let seen = "";
    await expect(
      withGitDeck("HEAD", join(dir, "index.html"), async (extracted) => {
        seen = extracted;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(existsSync(seen)).toBe(false);
  });

  it("exits 2 for a deck missing at the revision, an unknown revision and a folder outside a repository", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.html"), "a");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    const fn = async () => undefined;
    await expect(withGitDeck("HEAD", join(dir, "b.html"), fn)).rejects.toThrow("b.html does not exist at HEAD");
    await expect(withGitDeck("nope", join(dir, "a.html"), fn)).rejects.toThrow("unknown git revision: nope");
    const outside = mkdtempSync(join(work, "plain-"));
    await expect(withGitDeck("HEAD", join(outside, "a.html"), fn)).rejects.toMatchObject({ exitCode: 2 });
  });
});
