import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "./verify-packed.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "verify-packed.mjs");

let tmp = "";
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "verify-packed-test-"));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

function node(...args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

/** A tarball holding only `package/package.json`. */
function fakeTarball(dir, name, version) {
  const src = join(dir, `${name}-src`, "package");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "package.json"), JSON.stringify({ name: `@bangerpage/${name}`, version }));
  execFileSync("tar", ["-czf", join(dir, `bangerpage-${name}-${version}.tgz`), "-C", join(dir, `${name}-src`), "package"]);
}

describe("verify-packed", () => {
  it("AC-14 exits 2 without an argument", () => {
    assert.equal(node().status, 2);
  });

  it("AC-14 exits 1 when the directory has no tarballs", () => {
    const dir = mkdtempSync(join(tmp, "empty-"));
    const result = node(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /expected exactly one/);
  });

  it("AC-14 exits 1 when core and cli versions differ", () => {
    const dir = mkdtempSync(join(tmp, "mismatch-"));
    fakeTarball(dir, "core", "0.6.0");
    fakeTarball(dir, "cli", "0.6.1");
    const result = node(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /core is 0\.6\.0 but cli is 0\.6\.1/);
  });

  it("isolatedEnv drops every npm_config_ variable in either case", () => {
    const env = isolatedEnv({ PATH: "/bin", NPM_CONFIG_USERCONFIG: "/x", npm_config_registry: "y" }, "/h");
    assert.equal(env.PATH, "/bin");
    assert.equal(env.NPM_CONFIG_USERCONFIG, undefined);
    assert.equal(env.npm_config_registry, undefined);
    assert.equal(env.npm_config_userconfig, "/h/.npmrc");
    assert.equal(env.HOME, "/h");
  });
});
