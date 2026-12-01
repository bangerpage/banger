import { describe, expect, it } from "vitest";
import { contrastRatio, parseHex } from "../theme/color.js";
import { resolveTheme } from "../theme/custom.js";
import { PRESET_NAMES, presetTheme } from "../theme/presets.js";
import {
  canonicalSyntax,
  gutterOf,
  langLooksLikeSyntax,
  normalizeCode,
  resolveCode,
  SYNTAX_COLORS,
  syntaxColorCss,
  syntaxColorHex,
  type CodeSpec,
  type ColorToken,
} from "./code-lines.js";

const spec = (over: Partial<CodeSpec> = {}): CodeSpec => ({
  lineCount: 10,
  focus: null,
  add: null,
  del: null,
  step: undefined,
  pending: "hide",
  ...over,
});

describe("canonicalSyntax", () => {
  it("resolves aliases and falls back to text", () => {
    expect(canonicalSyntax("ts")).toBe("typescript");
    expect(canonicalSyntax("yml")).toBe("yaml");
    expect(canonicalSyntax("json")).toBe("json");
    expect(canonicalSyntax("cobol")).toBe("text");
  });
});

describe("normalizeCode", () => {
  it("AC-CSTEP-4 drops leading and trailing blank lines and the common indent", () => {
    expect(normalizeCode("\n\n    a\n      b\n    c\n\n")).toEqual(["a", "  b", "c"]);
  });
  it("AC-CSTEP-4 keeps blank lines inside, strips trailing blanks of each line and counts tabs", () => {
    expect(normalizeCode("\ta  \n\n\tb")).toEqual(["a", "", "b"]);
  });
  it("AC-CSTEP-4 turns <\\/script into </script in any case", () => {
    expect(normalizeCode("<script>x<\\/script>")).toEqual(["<script>x</script>"]);
    expect(normalizeCode("<\\/SCRIPT>")).toEqual(["</SCRIPT>"]);
  });
  it("normalizes CRLF and returns nothing for blank input", () => {
    expect(normalizeCode("a\r\nb\rc")).toEqual(["a", "b", "c"]);
    expect(normalizeCode("  \n\n")).toEqual([]);
  });
});

describe("resolveCode", () => {
  it("AC-CSTEP-4 resolves stages, add and del to 1-based sets", () => {
    const r = resolveCode(spec({ focus: "1-2|4|6-8", add: "3,5", del: "9", step: 1 }));
    expect(r.stages).toEqual([new Set([1, 2]), new Set([4]), new Set([6, 7, 8])]);
    expect(r.add).toEqual(new Set([3, 5]));
    expect(r.del).toEqual(new Set([9]));
    expect(r.problems).toEqual([]);
  });
  it("AC-CSTEP-4 treats | in add as another separator", () => {
    expect(resolveCode(spec({ add: "1|3" })).add).toEqual(new Set([1, 3]));
  });
  it("AC-CSTEP-4 reports invalid tokens", () => {
    for (const token of ["x", "0", "3-2", "1-", "12345"]) {
      expect(resolveCode(spec({ focus: token, step: 1 })).problems).toEqual([
        `focus "${token}" is not a line number or a range such as 3 or 2-5; it is ignored`,
      ]);
    }
  });
  it("AC-CSTEP-4 reports lines past the end", () => {
    expect(resolveCode(spec({ add: "11" })).problems).toEqual(['add "11" is past the last line (10); it is ignored']);
    const r = resolveCode(spec({ del: "8-12" }));
    expect(r.problems).toEqual(['del "8-12" goes past the last line (10); lines up to 10 are used']);
    expect(r.del).toEqual(new Set([8, 9, 10]));
  });
  it("AC-CSTEP-4 reports add and del that overlap", () => {
    const r = resolveCode(spec({ add: "2", del: "2" }));
    expect(r.problems).toEqual(["line 2 is in both add and del; it is marked add"]);
  });
  it("AC-CSTEP-4 reports several stages without step and step without focus", () => {
    expect(resolveCode(spec({ focus: "1|2" })).problems).toEqual([
      "focus has 2 steps but there is no step attribute; only the last one is shown",
    ]);
    expect(resolveCode(spec({ focus: "1" })).problems).toEqual([]);
    expect(resolveCode(spec({ step: 2 })).problems).toEqual(["step has no effect without focus; it is ignored"]);
  });
});

describe("langLooksLikeSyntax", () => {
  it("AC-CSTEP-4 is true only for a syntax name that is not a deck language", () => {
    expect(langLooksLikeSyntax("ts", ["ja", "en"])).toBe(true);
    expect(langLooksLikeSyntax("JSON", ["ja", "en"])).toBe(true);
    expect(langLooksLikeSyntax("ja", ["ja", "en"])).toBe(false);
    expect(langLooksLikeSyntax("ts", ["ts", "en"])).toBe(false);
    expect(langLooksLikeSyntax(null, ["ja"])).toBe(false);
  });
});

describe("gutterOf", () => {
  it("AC-CSTEP-3 pads line numbers and aligns marks", () => {
    expect(gutterOf(3, 2, true, null, false)).toBe(" 3 ");
    expect(gutterOf(12, 2, true, null, false)).toBe("12 ");
    expect(gutterOf(1, 1, false, "add", true)).toBe("+ ");
    expect(gutterOf(1, 1, false, "del", true)).toBe("- ");
    expect(gutterOf(1, 1, false, null, true)).toBe("  ");
    expect(gutterOf(5, 2, true, "add", true)).toBe(" 5 + ");
    expect(gutterOf(1, 1, false, null, false)).toBeNull();
  });
});

describe("SYNTAX_COLORS", () => {
  const kinds = [
    "keyword",
    "string",
    "string-expression",
    "comment",
    "constant",
    "function",
    "parameter",
    "punctuation",
    "link",
    "inserted",
    "deleted",
    "changed",
  ];
  it("AC-CSTEP-1 covers the 12 token kinds", () => {
    expect(Object.keys(SYNTAX_COLORS).sort()).toEqual([...kinds].sort());
  });
  it("AC-CSTEP-1 reads at 4.5:1 on surface and paper in all four presets, with keyword and comment apart", () => {
    for (const name of PRESET_NAMES) {
      const colors = resolveTheme(presetTheme(name)).colors;
      const tokens: Record<ColorToken, string> = {
        ink: colors.ink,
        "ink-muted": colors["ink-muted"],
        "signal-text": colors["signal-text"],
      };
      const surface = parseHex(colors.surface);
      const paper = parseHex(colors.paper);
      if (!surface || !paper) throw new Error("preset colors must be hex");
      for (const [kind, c] of Object.entries(SYNTAX_COLORS)) {
        const rgb = parseHex(syntaxColorHex(c, tokens));
        if (!rgb) throw new Error("not hex");
        expect(contrastRatio(rgb, surface), `${name} ${kind} on surface`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(rgb, paper), `${name} ${kind} on paper`).toBeGreaterThanOrEqual(4.5);
      }
      expect(syntaxColorHex(SYNTAX_COLORS.keyword, tokens)).not.toBe(syntaxColorHex(SYNTAX_COLORS.comment, tokens));
    }
  });
  it("AC-CSTEP-1 writes CSS without color codes", () => {
    for (const c of Object.values(SYNTAX_COLORS)) {
      const css = syntaxColorCss(c);
      expect(css).not.toContain("#");
      expect(css).not.toContain("rgb(");
      expect(css).toContain("var(--bang-color-");
    }
  });
});
