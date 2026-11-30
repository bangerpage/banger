import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const readJson = (path: string) => JSON.parse(read(path));

describe("repo wiring", () => {
  it("ignores the results and keeps the eval out of CI and the release", () => {
    expect(read(".gitignore").split("\n")).toContain("packages/eval/results/");
    for (const file of [".github/workflows/ci.yml", ".github/workflows/release.yml"]) {
      const text = read(file);
      for (const word of ["eval", "ANTHROPIC", "secrets."]) expect(text, `${file} ${word}`).not.toContain(word);
    }
    const release = read(".github/workflows/release.yml");
    expect(release).toContain("packages/core packages/cli");
    expect(release).not.toContain("packages/eval");
  });

  it("is a private package with root scripts, and adds nothing to the public export of the CLI", () => {
    expect(readJson("packages/eval/package.json").private).toBe(true);
    expect(readJson("packages/eval/package.json").publishConfig).toBeUndefined();
    const scripts = readJson("package.json").scripts;
    expect(scripts.eval).toBe("pnpm -C packages/eval run eval");
    expect(scripts["eval:compare"]).toBe("pnpm -C packages/eval run eval:compare");
    expect(read("packages/cli/src/index.ts")).not.toMatch(/feedback/i);
  });
});
