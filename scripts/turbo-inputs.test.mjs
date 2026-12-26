import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const { tasks } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "turbo.json"), "utf8"));

// Without these, turbo replays the last pass of `test` after a change to a file the tests read outside their package.
const READ_OUTSIDE = {
  core: [".github/workflows/**", "CHANGELOG.md", "README.md", "README.ja.md", "examples/**", "packages/cli/test/fixtures/**", "skill/**"],
  cli: [".github/ISSUE_TEMPLATE/**", "CHANGELOG.md", "README.md", "README.ja.md", "examples/**", "skill/**"],
  eval: [".github/workflows/**", ".gitignore", "package.json"],
};

describe("turbo test inputs", () => {
  for (const [name, paths] of Object.entries(READ_OUTSIDE)) {
    it(`counts the files outside packages/${name} that its tests read`, () => {
      const task = tasks[`@bangerpage/${name}#test`];
      assert.deepEqual(task?.dependsOn, ["build"]);
      for (const path of ["$TURBO_DEFAULT$", ...paths.map((p) => `$TURBO_ROOT$/${p}`)]) assert.ok(task.inputs.includes(path), path);
    });
  }
});
