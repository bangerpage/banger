import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Runs in the `publish` and `github-release` jobs, which can publish or write and check out only this file: use Node
// built-ins only.

export const PACKAGES = ["core", "cli"];

const USAGE = "usage: node scripts/release-publish.mjs (<version> | --verify) <directory with the release files>";

export function distTag(version) {
  return version.includes("-") ? "next" : "latest";
}

export function integrityOf(file) {
  return `sha512-${createHash("sha512").update(readFileSync(file)).digest("base64")}`;
}

/**
 * The problems that keep `dir` from being the files `build` made. `checksums` is the `sha256sum` output of that job,
 * handed over as a job output: any job of the run can replace the artifact, but no job can change another's outputs.
 */
export function checksumProblems(dir, checksums) {
  const expected = new Map();
  for (const line of (checksums ?? "").split("\n")) {
    if (line.trim() === "") continue;
    const match = /^([0-9a-f]{64}) [ *]([^/]+)$/.exec(line.trimEnd());
    if (!match) return [`not a sha256sum line: ${line}`];
    expected.set(match[2], match[1]);
  }
  if (expected.size === 0) return ["RELEASE_SHA256 is empty: there is nothing to check the files against"];
  const problems = [];
  const present = new Set();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    present.add(entry.name);
    if (!expected.has(entry.name) || !entry.isFile()) problems.push(`not a file the build made: ${entry.name}`);
    else if (createHash("sha256").update(readFileSync(join(dir, entry.name))).digest("hex") !== expected.get(entry.name)) {
      problems.push(`${entry.name} differs from the file the build made`);
    }
  }
  for (const name of expected.keys()) if (!present.has(name)) problems.push(`missing: ${name}`);
  return problems;
}

export function classifyView({ status, stdout }) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parsed = undefined;
  }
  if (status === 0) {
    if (typeof parsed === "string" && parsed.startsWith("sha512-")) return { kind: "present", integrity: parsed };
    return { kind: "unknown", reason: "npm view exited 0 but returned no sha512 integrity" };
  }
  const error = parsed && typeof parsed === "object" ? parsed.error : undefined;
  if (error?.code === "E404") return { kind: "absent" };
  const code = error?.code ?? "no error code";
  const summary = String(error?.summary ?? "").slice(0, 200);
  return { kind: "unknown", reason: `npm view failed (${code}): ${summary}` };
}

export function planRelease({ version, dir, runNpm }) {
  const steps = [];
  const problems = [];
  for (const name of PACKAGES) {
    const spec = `@bangerpage/${name}@${version}`;
    const file = join(dir, `bangerpage-${name}-${version}.tgz`);
    if (!existsSync(file)) {
      problems.push(`tarball missing: ${file}`);
      continue;
    }
    const integrity = integrityOf(file);
    const view = classifyView(runNpm(["view", spec, "dist.integrity", "--json", "--prefer-online"]));
    if (view.kind === "absent") {
      steps.push({ name, spec, file, integrity, action: "publish" });
    } else if (view.kind === "present") {
      if (view.integrity === integrity) steps.push({ name, spec, file, integrity, action: "skip" });
      else problems.push(`${spec} is on npm with a different tarball: expected ${integrity}, npm has ${view.integrity}`);
    } else {
      problems.push(`cannot tell whether ${spec} is on npm: ${view.reason}`);
    }
  }
  return { steps, problems };
}

export function publishRelease({ version, dir, checksums, runNpm, log }) {
  const { steps, problems } = planRelease({ version, dir, runNpm });
  if (problems.length === 0) problems.push(...checksumProblems(dir, checksums));
  if (problems.length > 0) {
    for (const problem of problems) log.err(problem);
    log.err("nothing was published");
    return 1;
  }
  for (const step of steps) {
    if (step.action === "skip") {
      log.out(`${step.spec} is already on npm with the same integrity; skipped`);
      continue;
    }
    const result = runNpm(["publish", step.file, "--access", "public", "--tag", distTag(version)]);
    if (result.stdout) log.out(result.stdout);
    if (result.stderr) log.err(result.stderr);
    if (result.status !== 0) {
      log.err(`npm publish failed for ${step.spec}`);
      return 1;
    }
    log.out(`published ${step.spec}`);
  }
  return 0;
}

function defaultRunNpm(args) {
  const result = spawnSync("npm", args, { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const defaultLog = {
  out: (text) => process.stdout.write(text.endsWith("\n") ? text : `${text}\n`),
  err: (text) => process.stderr.write(text.endsWith("\n") ? text : `${text}\n`),
};

export function main(argv, deps = {}) {
  const runNpm = deps.runNpm ?? defaultRunNpm;
  const log = deps.log ?? defaultLog;
  const checksums = (deps.env ?? process.env).RELEASE_SHA256;
  const [version, dir] = argv;
  if (argv.length !== 2 || !(version === "--verify" || /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version))) {
    log.err(USAGE);
    return 2;
  }
  if (version === "--verify") {
    const problems = checksumProblems(dir, checksums);
    for (const problem of problems) log.err(problem);
    return problems.length > 0 ? 1 : 0;
  }
  return publishRelease({ version, dir, checksums, runNpm, log });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
