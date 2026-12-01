import { canonicalLanguage } from "../language.js";
import { mix, parseHex, toHex } from "../theme/color.js";
import { parseStages, type Pending } from "./stage.js";

export const SYNTAXES = [
  "text",
  "typescript",
  "javascript",
  "json",
  "bash",
  "html",
  "css",
  "python",
  "go",
  "rust",
  "sql",
  "yaml",
  "markdown",
  "diff",
] as const;
export type CodeSyntax = (typeof SYNTAXES)[number];

export const SYNTAX_ALIASES = { ts: "typescript", js: "javascript", sh: "bash", py: "python", md: "markdown", yml: "yaml" } as const;

export const SYNTAX_NAMES: string[] = [...SYNTAXES, ...Object.keys(SYNTAX_ALIASES)];

/** The canonical syntax for `name` (an alias is resolved); `text` for an unknown name. */
export function canonicalSyntax(name: string): CodeSyntax {
  if ((SYNTAXES as readonly string[]).includes(name)) return name as CodeSyntax;
  const alias = (SYNTAX_ALIASES as Record<string, CodeSyntax>)[name];
  return alias ?? "text";
}

/**
 * The lines of a `<script type="text/plain">` body. `<\/script` is how an author writes `</script`, because HTML ends
 * the script at the first `</script`.
 */
export function normalizeCode(raw: string): string[] {
  const lines = raw
    .replace(/<\\\/(script)/gi, "</$1")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""));
  while (lines.length > 0 && lines[0] === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  let indent = Infinity;
  for (const line of lines) {
    if (line === "") continue;
    indent = Math.min(indent, /^[ \t]*/.exec(line)?.[0].length ?? 0);
  }
  if (indent === Infinity || indent === 0) return lines;
  return lines.map((line) => line.slice(Math.min(indent, line.length)));
}

export interface CodeSpec {
  lineCount: number;
  focus: string | null;
  add: string | null;
  del: string | null;
  step: number | undefined;
  pending: Pending;
}

export interface ResolvedCode {
  /** One set of 1-based line numbers per stage. */
  stages: Set<number>[];
  add: Set<number>;
  del: Set<number>;
  problems: string[];
}

function lineSet(attr: string, tokens: readonly string[], lineCount: number, problems: string[]): Set<number> {
  const lines = new Set<number>();
  for (const token of tokens) {
    const match = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(token);
    const from = match ? Number(match[1]) : 0;
    const to = match ? Number(match[2] ?? match[1]) : 0;
    if (!match || from < 1 || to < from) {
      problems.push(`${attr} "${token}" is not a line number or a range such as 3 or 2-5; it is ignored`);
      continue;
    }
    if (from > lineCount) {
      problems.push(`${attr} "${token}" is past the last line (${lineCount}); it is ignored`);
      continue;
    }
    if (to > lineCount) problems.push(`${attr} "${token}" goes past the last line (${lineCount}); lines up to ${lineCount} are used`);
    for (let n = from; n <= Math.min(to, lineCount); n++) lines.add(n);
  }
  return lines;
}

export function resolveCode(spec: CodeSpec): ResolvedCode {
  const problems: string[] = [];
  const parsed = parseStages(spec.focus);
  const stages = (parsed ?? []).map((tokens) => lineSet("focus", tokens, spec.lineCount, problems));
  const flat = (value: string | null) => (parseStages(value) ?? []).flat();
  const add = lineSet("add", flat(spec.add), spec.lineCount, problems);
  const del = lineSet("del", flat(spec.del), spec.lineCount, problems);
  for (const n of [...add].filter((line) => del.has(line))) {
    problems.push(`line ${n} is in both add and del; it is marked add`);
  }
  if (parsed === null && spec.step !== undefined) problems.push("step has no effect without focus; it is ignored");
  if (parsed !== null && parsed.length > 1 && spec.step === undefined) {
    problems.push(`focus has ${parsed.length} steps but there is no step attribute; only the last one is shown`);
  }
  return { stages, add, del, problems };
}

/** True when `lang` (the page language attribute) holds a syntax name that is not one of the deck's languages. */
export function langLooksLikeSyntax(lang: string | null, languages: readonly string[]): boolean {
  if (lang === null) return false;
  return SYNTAX_NAMES.includes(lang.toLowerCase()) && canonicalLanguage(lang, languages) === undefined;
}

/** The text drawn before a line by `::before`, or null when the block has neither line numbers nor marks. */
export function gutterOf(line: number, digits: number, numbers: boolean, mark: "add" | "del" | null, marks: boolean): string | null {
  let text = "";
  if (numbers) text += `${String(line).padStart(digits)} `;
  if (marks) text += `${mark === "add" ? "+" : mark === "del" ? "-" : " "} `;
  return text === "" ? null : text;
}

export type SyntaxKind =
  | "keyword"
  | "string"
  | "string-expression"
  | "comment"
  | "constant"
  | "function"
  | "parameter"
  | "punctuation"
  | "link"
  | "inserted"
  | "deleted"
  | "changed";

export type ColorToken = "ink" | "ink-muted" | "signal-text";

/** `percent` is the share of `base` in the mix; the rest is `toward`. */
export interface SyntaxColor {
  base: ColorToken;
  toward?: ColorToken;
  percent?: number;
}

export const SYNTAX_COLORS: Record<SyntaxKind, SyntaxColor> = {
  keyword: { base: "signal-text" },
  string: { base: "ink-muted", toward: "signal-text", percent: 50 },
  "string-expression": { base: "ink-muted", toward: "signal-text", percent: 25 },
  comment: { base: "ink-muted" },
  constant: { base: "ink", toward: "signal-text", percent: 25 },
  function: { base: "ink", toward: "signal-text", percent: 60 },
  parameter: { base: "ink", toward: "ink-muted", percent: 50 },
  punctuation: { base: "ink", toward: "ink-muted", percent: 25 },
  link: { base: "ink", toward: "signal-text", percent: 40 },
  inserted: { base: "ink-muted", toward: "signal-text", percent: 75 },
  deleted: { base: "ink-muted", toward: "signal-text", percent: 35 },
  changed: { base: "ink-muted", toward: "signal-text", percent: 65 },
};

export function syntaxColorCss(c: SyntaxColor): string {
  if (c.toward === undefined || c.percent === undefined) return `var(--bang-color-${c.base})`;
  return `color-mix(in srgb, var(--bang-color-${c.base}) ${c.percent}%, var(--bang-color-${c.toward}))`;
}

/** The same color as `syntaxColorCss`, computed as `#RRGGBB` from theme colors (for tests). */
export function syntaxColorHex(c: SyntaxColor, colors: Record<ColorToken, string>): string {
  const base = parseHex(colors[c.base]);
  if (!base) throw new Error(`not a color: ${colors[c.base]}`);
  if (c.toward === undefined || c.percent === undefined) return toHex(base);
  const toward = parseHex(colors[c.toward]);
  if (!toward) throw new Error(`not a color: ${colors[c.toward]}`);
  return toHex(mix(toward, base, c.percent / 100));
}
