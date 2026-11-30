import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { HEADINGS, parseSelfReport } from "./draft.js";

describe("the draft template of the built CLI", () => {
  it("has the headings this package reads, in order, and each lands in its own section", () => {
    const bin = join(dirname(createRequire(import.meta.url).resolve("@bangerpage/cli/package.json")), "dist/bin.js");
    const tmp = mkdtempSync(join(tmpdir(), "eval-contract-"));
    try {
      const out = execFileSync(process.execPath, [bin, "feedback", "new"], {
        env: { ...process.env, TMPDIR: tmp, BANGER_NO_UPDATE_CHECK: "1" },
        encoding: "utf8",
      });
      const file = /^draft: (.+)$/m.exec(out)?.[1];
      expect(file).toBeTruthy();
      const template = readFileSync(file!, "utf8");
      expect(template.split("\n").filter((l) => l.startsWith("### "))).toEqual([HEADINGS.worked, HEADINGS.investigated, HEADINGS.beyond]);

      let marked = template;
      for (const [key, heading] of Object.entries(HEADINGS)) marked = marked.replace(heading, `${heading}\n\nMARK-${key}`);
      writeFileSync(file!, marked);
      const report = parseSelfReport(readFileSync(file!, "utf8"));
      expect(report.worked.text).toBe("MARK-worked");
      expect(report.investigated.text).toBe("MARK-investigated");
      expect(report.beyond.text).toBe("MARK-beyond");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
