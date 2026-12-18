import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CheckFailed,
  COPY_DIR,
  MAX_CASE_BYTES,
  RECORD_FILE,
  fileSetProblems,
  isolatedGitEnv,
  main,
  parseArgs,
  publicProblems,
  sync,
  verifyCopy,
} from "./sync-platform-contract.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

let tmp = "";
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "sync-contract-test-"));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

// One place that keeps the developer's global git config (commit signing) out of the temp repos.
function git(cwd, ...args) {
  const result = spawnSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args],
    { cwd, encoding: "utf8", env: isolatedGitEnv() },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

const caseJson = (client, extra = {}) =>
  JSON.stringify({ format: 1, id: "x", title: "t", spec_ref: "s", client, steps: [], ...extra });

const baseFiles = () => ({
  "FORMAT.md": "# format\n",
  "actors.json": "{}\n",
  "compare.mjs": "export {};\n",
  "compare.d.mts": "export {};\n",
  "cases/decks/one.json": caseJson("any"),
  "cases/decks/two.json": caseJson("cli-0.6"),
  "cases/me/three.json": caseJson("server"),
});

/** A platform repo with `files` under contract/api-v1 in one commit. Symlinks come as `{ link: target }`. */
function platform(files) {
  const dir = mkdtempSync(join(tmp, "platform-"));
  git(dir, "init", "-q");
  for (const [path, content] of Object.entries(files)) {
    const abs = join(dir, "contract", "api-v1", path);
    mkdirSync(dirname(abs), { recursive: true });
    if (typeof content === "object") symlinkSync(content.link, abs);
    else writeFileSync(abs, content);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "contract");
  return { dir, sha: git(dir, "rev-parse", "HEAD") };
}

const newRoot = () => mkdtempSync(join(tmp, "root-"));
const quiet = () => {};

function problemsOf(files) {
  const { dir, sha } = platform(files);
  const root = newRoot();
  try {
    sync({ from: dir, sha, root, log: quiet });
  } catch (error) {
    assert.ok(error instanceof CheckFailed, String(error));
    return { root, problems: error.problems };
  }
  assert.fail("sync accepted the copy");
}

describe("sync (AC-CF-1)", () => {
  it("copies the commit, removes old files and records the hashes", () => {
    const { dir, sha } = platform(baseFiles());
    const root = newRoot();
    mkdirSync(join(root, COPY_DIR), { recursive: true });
    writeFileSync(join(root, COPY_DIR, "old.json"), "{}");
    const lines = [];
    const result = sync({ from: dir, sha, root, log: (l) => lines.push(l) });
    assert.deepEqual(result, { platformCommit: sha, files: 7, cases: 3, run: 2, serverOnly: 1 });
    assert.match(lines[0], /synced 7 files from [0-9a-f]{40}: 3 cases, 2 to run, 1 server-only/);
    assert.equal(existsSync(join(root, COPY_DIR, "old.json")), false);
    assert.equal(readFileSync(join(root, COPY_DIR, "cases/decks/one.json"), "utf8"), baseFiles()["cases/decks/one.json"]);
    const text = readFileSync(join(root, RECORD_FILE), "utf8");
    assert.ok(text.endsWith("}\n"));
    const record = JSON.parse(text);
    assert.equal(record.platformCommit, sha);
    assert.deepEqual(Object.keys(record.files), Object.keys(record.files).sort());
    assert.deepEqual(verifyCopy(join(root, COPY_DIR), record), []);
  });
});

describe("rejections (AC-CF-2)", () => {
  it("parseArgs refuses missing or malformed arguments", () => {
    const sha = "a".repeat(40);
    assert.deepEqual(parseArgs(["--from", "x", "--sha", sha]), { from: "x", sha });
    assert.throws(() => parseArgs(["--sha", sha]));
    assert.throws(() => parseArgs(["--from", "x"]));
    assert.throws(() => parseArgs(["--from", "x", "--sha", "main"]));
    assert.throws(() => parseArgs(["--from", "x", "--sha", "A".repeat(40)]));
    assert.throws(() => parseArgs(["--from", "x", "--sha", "abc123"]));
  });

  it("main exits 2 on a usage error and writes nothing", () => {
    const quietErr = process.stderr.write;
    process.stderr.write = () => true;
    try {
      assert.equal(main([]), 2);
      assert.equal(main(["--from", "x", "--sha", "short"]), 2);
    } finally {
      process.stderr.write = quietErr;
    }
  });

  const rejected = {
    "an extra file": [{ "extra.txt": "x" }, "extra.txt: not part of the contract file set"],
    "a hidden file": [{ ".hidden": "x" }, ".hidden: not part of the contract file set"],
    "a hidden file inside cases": [{ "cases/decks/.draft.json": caseJson("any") }, "not part of the contract file set"],
    "a deep path": [{ "cases/decks/deeper/x.json": caseJson("any") }, "cases/decks/deeper/x.json: not part of the contract file set"],
    "a symlink": [{ "cases/decks/link.json": { link: "../../actors.json" } }, "cases/decks/link.json: not a regular file"],
    "a host that is not allowed": [{ "cases/decks/h.json": caseJson("any", { title: "see https://evil.example.org/x" }) }, "host evil.example.org is not allowed"],
    "an absolute path": [{ "cases/decks/p.json": caseJson("any", { title: "/Users/someone/deck" }) }, "contains an absolute path"],
    "a token that looks real": [{ "cases/decks/t.json": caseJson("any", { title: "bgr_realtoken123" }) }, "token does not start with bgr_contract_"],
    "a non-ASCII character": [{ "cases/decks/n.json": caseJson("any", { title: "\u3053" }).replace(/\\u3053/, "\u3053") }, "contains a non-ASCII character"],
    "a case over 16 KiB": [{ "cases/decks/big.json": caseJson("any", { title: "a".repeat(MAX_CASE_BYTES) }) }, "case is larger than"],
    "a case that is not JSON": [{ "cases/decks/bad.json": "{nope" }, "cases/decks/bad.json: not valid JSON"],
  };
  for (const [name, [extra, expected]] of Object.entries(rejected)) {
    it(`refuses ${name} and leaves the earlier copy alone`, () => {
      const { dir, sha } = platform({ ...baseFiles(), ...extra });
      const root = newRoot();
      mkdirSync(join(root, COPY_DIR), { recursive: true });
      writeFileSync(join(root, COPY_DIR, "keep.json"), "keep");
      writeFileSync(join(root, RECORD_FILE), "old record");
      assert.throws(
        () => sync({ from: dir, sha, root, log: quiet }),
        (error) => error instanceof CheckFailed && error.problems.some((p) => p.includes(expected)),
      );
      assert.equal(readFileSync(join(root, COPY_DIR, "keep.json"), "utf8"), "keep");
      assert.equal(readFileSync(join(root, RECORD_FILE), "utf8"), "old record");
    });
  }

  it("lists every problem, not just the first", () => {
    const { problems } = problemsOf({ ...baseFiles(), "a.txt": "x", ".b": "y" });
    assert.equal(problems.length, 2);
  });

  it("allows bangerusercontent.com and its subdomains, and reads hosts inside regexes", () => {
    const body = "https://x.bangerusercontent.com/a https://bangerusercontent.com https://banger\\.page https://cdn.jsdelivr.net/x";
    assert.deepEqual(publicProblems(new Map([["cases/a/b.json", Buffer.from(body)]])), []);
    assert.equal(publicProblems(new Map([["cases/a/b.json", Buffer.from("https://notbangerusercontent.com")]])).length, 1);
  });

  it("fileSetProblems accepts the contract file set", () => {
    assert.deepEqual(fileSetProblems(Object.keys(baseFiles())), []);
  });

  it("exits 1 and writes nothing when the commit does not exist", () => {
    const { dir } = platform(baseFiles());
    const root = newRoot();
    assert.throws(() => sync({ from: dir, sha: "0".repeat(40), root, log: quiet }), /git archive failed/);
    assert.equal(existsSync(join(root, COPY_DIR)), false);
    assert.equal(existsSync(join(root, RECORD_FILE)), false);
  });
});

describe("verifyCopy (AC-CF-3)", () => {
  function copy() {
    const { dir, sha } = platform(baseFiles());
    const root = newRoot();
    sync({ from: dir, sha, root, log: quiet });
    return { dir: join(root, COPY_DIR), record: JSON.parse(readFileSync(join(root, RECORD_FILE), "utf8")) };
  }

  it("is empty for a matching copy", () => {
    const { dir, record } = copy();
    assert.deepEqual(verifyCopy(dir, record), []);
  });

  it("lists changed, missing and extra files, hidden ones included", () => {
    const { dir, record } = copy();
    writeFileSync(join(dir, "FORMAT.md"), "edited");
    rmSync(join(dir, "actors.json"));
    writeFileSync(join(dir, "extra.json"), "{}");
    writeFileSync(join(dir, ".hidden"), "x");
    symlinkSync("FORMAT.md", join(dir, "link"));
    assert.deepEqual(verifyCopy(dir, record).sort(), ["changed: FORMAT.md", "extra: .hidden", "extra: extra.json", "extra: link", "missing: actors.json"]);
  });

  it("refuses a malformed record", () => {
    const { dir, record } = copy();
    assert.ok(verifyCopy(dir, { ...record, platformCommit: "main" }).length > 0);
    assert.ok(verifyCopy(dir, { ...record, files: { "FORMAT.md": 1 } }).length > 0);
    assert.ok(verifyCopy(dir, null).length > 0);
  });

  it("matches the copy in this repo, which passes the file set and public checks", () => {
    const dir = join(repoRoot, COPY_DIR);
    const record = JSON.parse(readFileSync(join(repoRoot, RECORD_FILE), "utf8"));
    assert.deepEqual(verifyCopy(dir, record), []);
    const files = new Map(Object.keys(record.files).map((path) => [path, readFileSync(join(dir, path))]));
    assert.deepEqual(fileSetProblems([...files.keys()]), []);
    assert.deepEqual(publicProblems(files), []);
  });

  it("marks the copy -text in .gitattributes", () => {
    const result = spawnSync("git", ["check-attr", "text", `${COPY_DIR}/compare.mjs`], { cwd: repoRoot, encoding: "utf8", env: isolatedGitEnv() });
    assert.match(result.stdout, /text: unset/);
  });
});
