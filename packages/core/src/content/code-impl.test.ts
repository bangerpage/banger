import { describe, expect, it } from "vitest";
import { SYNTAXES } from "./code-lines.js";
import { LANG_LOADERS, tokenize } from "./code-impl.js";

const SAMPLES: Record<string, string> = {
  typescript: "// note\nconst a: number = 1;\n\nexport function f(x: string) { return `${x}`; }",
  javascript: "const a = 1;\nconsole.log(a);",
  json: '{ "a": [1, true, null] }',
  bash: "echo \"hi\" | grep h # c",
  html: "<div class=\"a\">x</div>",
  css: "a { color: red; }",
  python: "def f(x):\n    return x + 1",
  go: "package main\nfunc main() {}",
  rust: "fn main() { let x = 1; }",
  sql: "select a from b where c = 1;",
  yaml: "a:\n  - b\n  - c: d",
  markdown: "# Title\n\n- item `code`",
  diff: "--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new",
};

describe("LANG_LOADERS", () => {
  it("AC-CSTEP-1 has a loader for every syntax except text", () => {
    expect(Object.keys(LANG_LOADERS).sort()).toEqual(SYNTAXES.filter((s) => s !== "text").sort());
  });
});

describe("tokenize", () => {
  for (const [syntax, code] of Object.entries(SAMPLES)) {
    it(`AC-CSTEP-1 tokenizes ${syntax}`, async () => {
      const lines = await tokenize(code, syntax as Exclude<(typeof SYNTAXES)[number], "text">);
      expect(lines.length).toBe(code.split("\n").length);
      expect(lines[0]?.length).toBeGreaterThan(0);
    });
  }

  it("AC-CSTEP-1 gives typescript keywords and comments a kind and foreground null", async () => {
    const lines = await tokenize(SAMPLES.typescript ?? "", "typescript");
    const kinds = lines.flat().map((t) => t.kind);
    expect(kinds).toContain("keyword");
    expect(kinds).toContain("comment");
    expect(kinds).toContain(null);
    expect(lines[2]).toEqual([]);
  });

  it("AC-CSTEP-1 gives diff added and removed lines their kinds", async () => {
    const kinds = (await tokenize(SAMPLES.diff ?? "", "diff")).flat().map((t) => t.kind);
    expect(kinds).toContain("inserted");
    expect(kinds).toContain("deleted");
  });
});
