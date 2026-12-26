import { lstatSync, readFileSync } from "node:fs";
import { extname, join, posix } from "node:path";
import { CliError, errnoCode } from "./errors.js";
import { DIFF_FILE_PATTERN, parseStopFile, SHEET_FILE_PATTERN } from "./snap-names.js";

/** The kinds of file banger.page accepts besides index.html; it decides their type from the extension. */
export const ACCEPTED: ReadonlySet<string> = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg", ".woff2", ".mp4", ".webm", ".json", ".css", ".js", ".mjs", ".pdf",
]);

export type EntryVerdict = "publishable" | "private" | "not-a-file" | "not-accepted";

export type LeftOutReason = { kind: "generated" } | { kind: "rule"; line: number; pattern: string };

export function isAccepted(rel: string): boolean {
  return rel === "index.html" || ACCEPTED.has(extname(rel).toLowerCase());
}

/** Dotfiles and node_modules are never sent, whatever the rules say. */
export function isPrivateName(segment: string): boolean {
  return segment.startsWith(".") || segment === "node_modules";
}

/** `entry` is from `lstat`/`readdir`, so a symbolic link is not a file. */
export function judgeEntry(rel: string, entry: { isFile(): boolean }): EntryVerdict {
  if (rel.split("/").some(isPrivateName)) return "private";
  if (!entry.isFile()) return "not-a-file";
  if (!isAccepted(rel)) return "not-accepted";
  return "publishable";
}


/** An image `banger snap` wrote under the default `snap/` out-dir (also `snap/<language>/`). */
export function isSnapOutput(rel: string): boolean {
  const segments = rel.split("/");
  if (segments[0] !== "snap" || segments.length < 2) return false;
  const name = segments[segments.length - 1];
  return parseStopFile(name) !== null || SHEET_FILE_PATTERN.test(name) || DIFF_FILE_PATTERN.test(name);
}

/** `deck.pdf` and `deck.<tag>.pdf` at the root: made by `banger export`, never advised about. */
export function isDeckPdf(rel: string): boolean {
  return /^deck(\.[A-Za-z0-9-]+)?\.pdf$/.test(rel);
}

export interface IgnoreRule {
  line: number;
  pattern: string;
  negate: boolean;
  dirOnly: boolean;
  anchored: boolean;
  segments: string[];
}

/** The `.bangerignore` rules in `text`. A notation that is not supported is an error, so a rule never means less than it says. */
export function parseBangerignore(text: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  const lines = text.replace(/^\uFEFF/, "").split("\n");
  lines.forEach((raw, index) => {
    const line = index + 1;
    const pattern = raw.normalize("NFC").trim();
    if (pattern === "" || pattern.startsWith("#")) return;
    const fail = (reason: string): never => {
      throw new CliError(2, `.bangerignore line ${line}: ${reason}: ${pattern}`);
    };
    if (/[[\]?\\]/.test(pattern)) fail("[ ] ? and \\ are not supported");
    const negate = pattern.startsWith("!");
    let body = negate ? pattern.slice(1) : pattern;
    const dirOnly = body.endsWith("/");
    if (dirOnly) body = body.slice(0, -1);
    const anchored = body.includes("/") || body === "**";
    if (body.startsWith("/")) body = body.slice(1);
    if (body === "") fail("the rule names nothing");
    const segments = body.split("/");
    for (const segment of segments) {
      if (segment === "") fail("empty path segment");
      if (segment.includes("**") && segment !== "**") fail("** must be a whole path segment");
    }
    rules.push({ line, pattern, negate, dirOnly, anchored, segments });
  });
  return rules;
}

/** Whether one segment matches, `*` standing for any run of characters. No backtracking, so a rule with many `*` cannot stall. */
function glob(pattern: string, name: string): boolean {
  const parts = pattern.split("*");
  if (parts.length === 1) return name === pattern;
  const head = parts[0];
  const tail = parts[parts.length - 1];
  const end = name.length - tail.length;
  if (end < head.length || !name.startsWith(head) || !name.endsWith(tail)) return false;
  let from = head.length;
  for (const part of parts.slice(1, -1)) {
    const at = name.indexOf(part, from);
    if (at < 0 || at + part.length > end) return false;
    from = at + part.length;
  }
  return true;
}

function matchSegments(pattern: readonly string[], path: readonly string[]): boolean {
  // Several `**` would otherwise try the same positions again and again.
  const seen = new Map<number, boolean>();
  const from = (i: number, j: number): boolean => {
    const key = i * (path.length + 1) + j;
    let result = seen.get(key);
    if (result === undefined) {
      result = step(i, j);
      seen.set(key, result);
    }
    return result;
  };
  const step = (i: number, j: number): boolean => {
    if (i === pattern.length) return j === path.length;
    if (pattern[i] === "**") {
      if (i === pattern.length - 1) return j < path.length;
      for (let k = j; k <= path.length; k++) if (from(i + 1, k)) return true;
      return false;
    }
    return j < path.length && glob(pattern[i], path[j]) && from(i + 1, j + 1);
  };
  return from(0, 0);
}

/** Whether `rule` hits the first `k` segments of `segs` (the whole path when k is its length). */
function matchesAt(rule: IgnoreRule, segs: readonly string[], k: number): boolean {
  if (rule.dirOnly && k >= segs.length) return false;
  return rule.anchored ? matchSegments(rule.segments, segs.slice(0, k)) : glob(rule.segments[0], segs[k - 1]);
}

/** Why a publishable file is left out, or `null` to send it. Like `.gitignore`: a file inside an excluded folder is not brought back by a later `!`. */
export function leftOutReason(rel: string, rules: readonly IgnoreRule[]): LeftOutReason | null {
  // macOS can hand back a name decomposed (NFD) while the rule was typed composed.
  const segs = rel.normalize("NFC").split("/");
  const lastMatch = (k: number): IgnoreRule | undefined => {
    for (let i = rules.length - 1; i >= 0; i--) if (matchesAt(rules[i], segs, k)) return rules[i];
    return undefined;
  };
  for (let k = 1; k < segs.length; k++) {
    const rule = lastMatch(k);
    if (rule && !rule.negate) return { kind: "rule", line: rule.line, pattern: rule.pattern };
  }
  const own = lastMatch(segs.length);
  if (own) return own.negate ? null : { kind: "rule", line: own.line, pattern: own.pattern };
  return isSnapOutput(rel) ? { kind: "generated" } : null;
}

/** The rules of `<root>/.bangerignore`; none when it does not exist. */
export function readIgnoreRules(root: string): IgnoreRule[] {
  const file = join(root, ".bangerignore");
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return [];
    throw new CliError(2, `.bangerignore could not be read (${errnoCode(error)})`);
  }
  if (!stat.isFile()) throw new CliError(2, ".bangerignore is not a regular file");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new CliError(2, `.bangerignore could not be read (${errnoCode(error)})`);
  }
  return parseBangerignore(text);
}

export type Selection = { kind: "send" } | { kind: "skip" } | { kind: "leave-out"; reason: LeftOutReason };

/**
 * Whether `banger publish` sends one file; `listDeck` and the shared preview use it.
 * `rel` is the `/`-separated path from the deck's folder, `entry` is from `lstat` / `readdir` (a symbolic link is not a file).
 */
export function selectFile(rel: string, entry: { isFile(): boolean }, rules: readonly IgnoreRule[]): Selection {
  if (judgeEntry(rel, entry) !== "publishable") return { kind: "skip" };
  const reason = leftOutReason(rel, rules);
  return reason ? { kind: "leave-out", reason } : { kind: "send" };
}

export interface TextSource {
  path: string;
  text: string;
}

const TOKEN_DELIMITERS = /[\s"'`()<>=,;]+/;

/** The `candidates` that some source (other than the candidate itself) names. Each text is scanned once, whatever the number of candidates. */
export function mentionedPaths(sources: readonly TextSource[], candidates: readonly string[]): Set<string> {
  const named = new Set<string>();
  for (const source of sources) {
    const folder = posix.dirname(source.path);
    const seen = new Set<string>();
    for (const raw of source.text.split(TOKEN_DELIMITERS)) {
      if (raw.length < 3 || !raw.includes(".")) continue;
      const token = raw.replace(/\/+$/, "").split(/[?#]/, 1)[0];
      const ext = extname(token).toLowerCase();
      if (ext !== ".html" && !ACCEPTED.has(ext)) continue;
      const forms = [token.replace(/^\/+/, "")];
      try {
        forms.push(decodeURIComponent(forms[0]));
      } catch {
        // an invalid escape has no decoded form
      }
      for (const form of [...forms]) {
        const resolved = posix.normalize(posix.join(folder, form));
        if (resolved !== ".." && !resolved.startsWith("../")) forms.push(resolved);
      }
      for (const form of forms) seen.add(form.normalize("NFC"));
    }
    seen.delete(source.path.normalize("NFC"));
    for (const form of seen) named.add(form);
  }
  return new Set(candidates.filter((c) => named.has(c.normalize("NFC"))));
}
