import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const release = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");

/** The text of the job `name`: from its two-space-indented key to the next job key (or the end). */
function jobBlock(yaml, name) {
  const lines = yaml.split("\n");
  const start = lines.findIndex((l) => l === `  ${name}:`);
  assert.notEqual(start, -1, `job ${name} not found`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}[A-Za-z0-9_-]+:/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function needs(block) {
  const match = block.match(/^ {4}needs:\s*(?:\[([^\]]*)\]|(\S+))\s*$/m);
  assert.ok(match, "needs not found");
  return (match[1] ?? match[2]).split(",").map((s) => s.trim()).filter(Boolean);
}

function permissions(block) {
  const match = block.match(/^ {4}permissions:\n((?: {6}\S.*\n?)+)/m);
  assert.ok(match, "permissions not found");
  return match[1].trim().split("\n").map((l) => l.trim()).sort();
}

describe("release workflow", () => {
  const build = jobBlock(release, "build");
  const verify = jobBlock(release, "verify");
  const publish = jobBlock(release, "publish");
  const githubRelease = jobBlock(release, "github-release");

  it("AC-4 chains build, verify, publish, github-release", () => {
    assert.deepEqual(needs(verify), ["build"]);
    assert.ok(needs(publish).includes("verify"));
    assert.deepEqual(needs(githubRelease), ["build", "publish"]);
  });

  it("AC-8 publish has only contents: read and id-token: write", () => {
    assert.deepEqual(permissions(publish), ["contents: read", "id-token: write"]);
  });

  it("AC-8 publish runs one script step and no dependency code", () => {
    const runs = [...publish.matchAll(/^ {8}run: (.*)$/gm)].map((m) => m[1]);
    assert.equal(runs.length, 1);
    assert.match(runs[0], /^node scripts\/release-publish\.mjs /);
    assert.equal(/^\s+run: [|>]/m.test(publish), false);
    assert.doesNotMatch(publish, /\b(pnpm|npx|yarn)\b|npm (install|ci)\b/);
  });

  it("AC-8 publish checks out one file, without credentials or history", () => {
    assert.match(publish, /sparse-checkout: scripts\/release-publish\.mjs\n/);
    assert.match(publish, /persist-credentials: false/);
    assert.doesNotMatch(publish, /fetch-depth/);
  });

  it("build hands the checksums of the packed files to the jobs as its output, before the upload", () => {
    assert.match(build, /^ {4}outputs:\n {6}sha256: \$\{\{ steps\.checksums\.outputs\.sha256 \}\}$/m);
    const at = (text) => build.indexOf(text);
    assert.ok(at("pack --pack-destination") < at("id: checksums"));
    assert.ok(at("id: checksums") < at("actions/upload-artifact@"));
    assert.match(build, /\(cd "\$RUNNER_TEMP\/release" && sha256sum -- \*\)/);
  });

  it("every job that acts on the artifact checks it against those checksums first", () => {
    const env = "RELEASE_SHA256: ${{ needs.build.outputs.sha256 }}";
    for (const block of [publish, githubRelease]) {
      assert.ok(needs(block).includes("build"));
      assert.ok(block.includes(env));
    }
    const check = githubRelease.indexOf('run: node scripts/release-publish.mjs --verify "$RUNNER_TEMP/release"');
    assert.ok(check > githubRelease.indexOf("actions/download-artifact@"));
    assert.ok(check < githubRelease.indexOf("gh release create"));
    assert.match(githubRelease, /sparse-checkout: scripts\/release-publish\.mjs\n/);
    assert.match(githubRelease, /persist-credentials: false/);
  });

  it("verify has no id-token and checks out only its script", () => {
    assert.deepEqual(permissions(verify), ["contents: read"]);
    assert.match(verify, /sparse-checkout: scripts\/verify-packed\.mjs\n/);
    assert.match(verify, /persist-credentials: false/);
  });

  it("ci runs for branches and pull requests, and leaves tags to the release", () => {
    assert.match(ci, /^on:\n {2}push:\n {4}branches:\n {6}- "\*\*"\n {2}pull_request:\n/m);
    assert.doesNotMatch(ci, /tags/);
  });

  it("AC-10 runs the e2e once per workflow, on Node 24", () => {
    const count = (yaml) => yaml.split("\n").filter((l) => /^\s+- run: pnpm test:e2e\s*$/.test(l)).length;
    assert.equal(count(release), 1);
    assert.equal(count(ci), 1);
    assert.match(build, /pnpm test:e2e/);
    assert.match(build, /node-version: 24/);
    assert.match(verify, /node-version: 22/);
    assert.match(publish, /node-version: 24/);
    assert.doesNotMatch(ci, /\b22\b/);
  });

  it("AC-10 pins every action to a 40-digit SHA", () => {
    for (const yaml of [release, ci]) {
      const uses = [...yaml.matchAll(/^\s+- uses: (\S+)/gm)].map((m) => m[1]);
      assert.ok(uses.length > 0);
      for (const u of uses) assert.match(u, /@[0-9a-f]{40}$/, u);
    }
    assert.match(release, /^permissions: \{\}$/m);
  });
});
