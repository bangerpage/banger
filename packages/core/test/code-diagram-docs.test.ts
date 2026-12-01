import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const section = (md: string, heading: string) => md.split(/^## /m).find((s) => s.startsWith(`${heading}\n`)) ?? "";
const fencesOf = (text: string) => [...text.matchAll(/```html\n([\s\S]*?)\n```/g)].map((m) => m[1] ?? "");
const NO_COLOR_OR_STYLE = /#[0-9a-fA-F]{3,8}\b|rgba?\(|\sstyle=/;

describe("bang-code docs", () => {
  it("AC-CSTEP-9 components.md lists every attribute of bang-code", () => {
    const code = section(read("skill/reference/components.md"), "bang-code");
    expect(code).not.toBe("");
    for (const attr of ["syntax", "size", "numbers", "step", "focus", "pending", "add", "del"]) {
      expect(code, attr).toContain(`| \`${attr}\` |`);
    }
  });

  it("AC-CSTEP-9 SKILL.md and patterns.md teach bang-code without color codes or style", () => {
    const principles = section(read("skill/SKILL.md"), "原則");
    expect(principles).toContain("bang-code");
    expect(principles).toContain("<script type=\"text/plain\">");
    const patterns = section(read("skill/reference/patterns.md"), "コードを段ごとに見せる");
    expect(patterns).not.toBe("");
    const fences = fencesOf(patterns);
    expect(fences.length).toBeGreaterThan(0);
    for (const fence of fences) {
      expect(fence).toContain('<script type="text/plain">');
      expect(fence).not.toMatch(NO_COLOR_OR_STYLE);
    }
  });

  it("AC-CSTEP-9 both READMEs, the core README and the changelog mention bang-code", () => {
    for (const path of ["README.md", "README.ja.md"]) {
      expect(read(path).split("\n").some((l) => l.startsWith("| `bang-code` |")), path).toBe(true);
    }
    expect(read("packages/core/README.md")).toContain("Shiki");
    expect(read("CHANGELOG.md")).toContain("`bang-code`");
  });
});

describe("bang-diagram docs", () => {
  it("AC-DIAG-10 components.md lists every attribute of bang-diagram", () => {
    const diagram = section(read("skill/reference/components.md"), "bang-diagram");
    expect(diagram).not.toBe("");
    for (const attr of ["step", "focus", "pending"]) {
      expect(diagram, attr).toContain(`| \`${attr}\` |`);
    }
  });

  it("AC-DIAG-10 SKILL.md and patterns.md teach bang-diagram without color codes or style", () => {
    const principles = section(read("skill/SKILL.md"), "原則");
    expect(principles).toContain("bang-diagram");
    expect(principles).toContain('<script type="text/mermaid">');
    const patterns = section(read("skill/reference/patterns.md"), "文字で書いた図を段ごとに見せる");
    expect(patterns).not.toBe("");
    const fences = fencesOf(patterns);
    expect(fences.length).toBeGreaterThan(0);
    for (const fence of fences) {
      expect(fence).toContain('<script type="text/mermaid">');
      expect(fence).not.toMatch(NO_COLOR_OR_STYLE);
    }
  });

  it("AC-DIAG-10 both READMEs, the core README and the changelog mention bang-diagram", () => {
    for (const path of ["README.md", "README.ja.md"]) {
      expect(read(path).split("\n").some((l) => l.startsWith("| `bang-diagram` |")), path).toBe(true);
    }
    expect(read("packages/core/README.md")).toContain("Mermaid");
    expect(read("CHANGELOG.md")).toContain("`bang-diagram`");
  });
});
