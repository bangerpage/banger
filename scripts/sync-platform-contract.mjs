import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Copies the platform's `/api/v1` contract examples into this repo and records where they came from.
// Node built-ins only. Everything is checked before anything is written.

export const COPY_DIR = "packages/cli/test/contract/api-v1";
export const RECORD_FILE = "packages/cli/test/contract/source.json";
export const ALLOWED_HOSTS = ["banger.page", "cdn.jsdelivr.net", "example.com"];
export const MAX_CASE_BYTES = 16 * 1024;

const USAGE = "usage: node scripts/sync-platform-contract.mjs --from <platform checkout> --sha <40 hex commit>";
const FIXED_FILES = new Set(["FORMAT.md", "actors.json", "compare.mjs", "compare.d.mts"]);
const CASE_PATH = /^cases\/([a-z0-9]+)\/([a-z0-9][a-z0-9-]*)\.json$/;

const stdoutLine = (line) => process.stdout.write(`${line}\n`);

export class UsageError extends Error {}

// A developer's global git config (signing, hooks) must not decide what archive or commit does.
export function isolatedGitEnv(base = process.env) {
  return { ...base, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
}

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg !== "--from" && arg !== "--sha") throw new UsageError(`unknown argument ${arg}`);
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} needs a value`);
    out[arg.slice(2)] = value;
  }
  if (!out.from) throw new UsageError("--from is required");
  if (!out.sha) throw new UsageError("--sha is required");
  if (!/^[0-9a-f]{40}$/.test(out.sha)) throw new UsageError("--sha must be 40 lower case hex digits");
  return { from: out.from, sha: out.sha };
}

export function fileSetProblems(paths) {
  const problems = [];
  for (const path of paths) {
    const hidden = path.split("/").some((part) => part.startsWith("."));
    if (hidden || !(FIXED_FILES.has(path) || CASE_PATH.test(path))) problems.push(`${path}: not part of the contract file set`);
  }
  return problems;
}

function hostAllowed(host) {
  const h = host.toLowerCase().replace(/\.+$/, "");
  return ALLOWED_HOSTS.includes(h) || h === "bangerusercontent.com" || h.endsWith(".bangerusercontent.com");
}

export function publicProblems(files) {
  const problems = [];
  for (const [path, buffer] of files) {
    if (buffer.some((byte) => byte > 0x7f)) problems.push(`${path}: contains a non-ASCII character`);
    const text = buffer.toString("latin1");
    const hosts = new Set();
    for (const m of text.replaceAll("\\", "").matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)) hosts.add(m[1]);
    for (const host of hosts) if (!hostAllowed(host)) problems.push(`${path}: host ${host} is not allowed`);
    if (/\/(?:Users|Volumes|home|private)\//.test(text)) problems.push(`${path}: contains an absolute path`);
    for (const m of text.matchAll(/(?<![A-Za-z0-9_])bgr_[A-Za-z0-9_]*/g)) {
      if (!m[0].startsWith("bgr_contract_")) {
        problems.push(`${path}: token does not start with bgr_contract_`);
        break;
      }
    }
    if (CASE_PATH.test(path) && buffer.length > MAX_CASE_BYTES) problems.push(`${path}: case is larger than ${MAX_CASE_BYTES} bytes`);
  }
  return problems;
}

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

/** Walks `dir` with lstat, hidden entries included. Anything but a regular file or a directory is a problem. */
function walk(dir) {
  const files = new Map();
  const problems = [];
  const visit = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const childAbs = join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(childAbs);
      if (stat.isDirectory()) visit(childAbs, childRel);
      else if (stat.isFile()) files.set(childRel, readFileSync(childAbs));
      else problems.push(`${childRel}: not a regular file`);
    }
  };
  visit(dir, "");
  return { files, problems };
}

export function verifyCopy(dir, record) {
  const problems = [];
  if (typeof record !== "object" || record === null || Array.isArray(record)) return ["record: not an object"];
  if (typeof record.platformCommit !== "string" || !/^[0-9a-f]{40}$/.test(record.platformCommit)) problems.push("record: platformCommit is not 40 hex digits");
  const table = record.files;
  if (typeof table !== "object" || table === null || Array.isArray(table) || Object.values(table).some((v) => typeof v !== "string")) {
    problems.push("record: files is not a table of strings");
    return problems;
  }
  let walked;
  try {
    walked = walk(dir);
  } catch {
    walked = { files: new Map(), problems: [] };
  }
  for (const problem of walked.problems) problems.push(`extra: ${problem.split(":")[0]}`);
  for (const [path, expected] of Object.entries(table)) {
    const buffer = walked.files.get(path);
    if (buffer === undefined) problems.push(`missing: ${path}`);
    else if (sha256(buffer) !== expected) problems.push(`changed: ${path}`);
  }
  for (const path of walked.files.keys()) if (!(path in table)) problems.push(`extra: ${path}`);
  return problems;
}

function archive(from, sha, into) {
  const git = spawnSync("git", ["-c", `safe.directory=${from}`, "-C", from, "archive", "--format=tar", sha, "contract/api-v1"], {
    env: isolatedGitEnv(),
    maxBuffer: 32 * 1024 * 1024,
  });
  if (git.error || git.status !== 0) throw new Error(`git archive failed: ${git.error ? git.error.message : String(git.stderr).trim()}`);
  const tar = spawnSync("tar", ["-x", "-C", into], { input: git.stdout, maxBuffer: 32 * 1024 * 1024 });
  if (tar.error || tar.status !== 0) throw new Error(`tar failed: ${tar.error ? tar.error.message : String(tar.stderr).trim()}`);
}

export class CheckFailed extends Error {
  constructor(problems) {
    super(problems.join("\n"));
    this.problems = problems;
  }
}

export function sync({ from, sha, root, log = stdoutLine }) {
  const temp = mkdtempSync(join(tmpdir(), "sync-platform-contract-"));
  try {
    archive(resolve(from), sha, temp);
    const { files, problems } = walk(join(temp, "contract", "api-v1"));
    problems.push(...fileSetProblems([...files.keys()]));
    problems.push(...publicProblems(files));
    let run = 0;
    let serverOnly = 0;
    let cases = 0;
    for (const [path, buffer] of files) {
      if (!CASE_PATH.test(path)) continue;
      cases++;
      let parsed;
      try {
        parsed = JSON.parse(buffer.toString("utf8"));
      } catch {
        problems.push(`${path}: not valid JSON`);
        continue;
      }
      if (typeof parsed?.client !== "string") problems.push(`${path}: client is not a string`);
      else if (parsed.client === "server") serverOnly++;
      else run++;
    }
    if (problems.length) throw new CheckFailed(problems);

    const record = { platformCommit: sha, files: Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, buffer]) => [path, sha256(buffer)])) };
    const copy = join(root, COPY_DIR);
    rmSync(copy, { recursive: true, force: true });
    for (const [path, buffer] of files) {
      const target = join(copy, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, buffer);
    }
    const recordPath = join(root, RECORD_FILE);
    mkdirSync(dirname(recordPath), { recursive: true });
    writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
    log(`synced ${files.size} files from ${sha}: ${cases} cases, ${run} to run, ${serverOnly} server-only`);
    return { platformCommit: sha, files: files.size, cases, run, serverOnly };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function main(argv, log = stdoutLine) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    return 2;
  }
  try {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    sync({ ...options, root, log });
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
