import { extname, posix } from "node:path";
import { CliError } from "./errors.js";

/** The kinds of file banger.page accepts besides index.html; it decides their type from the extension. */
export const ACCEPTED: Readonly<Record<string, true>> = Object.fromEntries(
  [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg", ".woff2", ".mp4", ".webm", ".json", ".css", ".js", ".pdf"].map((e) => [e, true]),
);

export type EntryVerdict = "publishable" | "private" | "not-a-file" | "not-accepted";

export type LeftOutReason = { kind: "generated" } | { kind: "rule"; line: number; pattern: string };

export function isAccepted(rel: string): boolean {
  return rel === "index.html" || Object.hasOwn(ACCEPTED, extname(rel).toLowerCase());
}

/** Dotfiles and node_modules are never sent, whatever the rules say. */
export function isPrivateName(segment: string): boolean {
  return segment.startsWith(".") || segment === "node_modules";
}

/** Whether a deck-relative path could be sent, judged by its name alone. */
export function isPublishPath(rel: string): boolean {
  return !rel.split("/").some(isPrivateName) && isAccepted(rel);
}

/** `entry` is from `lstat`/`readdir`, so a symbolic link is not a file. */
export function judgeEntry(rel: string, entry: { isFile(): boolean }): EntryVerdict {
  if (rel.split("/").some(isPrivateName)) return "private";
  if (!entry.isFile()) return "not-a-file";
  if (!isAccepted(rel)) return "not-accepted";
  return "publishable";
}

const SNAP_FILE_PATTERNS = [/^stop-\d{3,}-step-\d{3,}\.png$/, /^sheet-\d{2,}\.png$/, /^diff-\d{2,}\.png$/];

/** An image `banger snap` wrote under the default `snap/` out-dir (also `snap/<language>/`). */
export function isSnapOutput(rel: string): boolean {
  const segments = rel.split("/");
  if (segments[0] !== "snap" || segments.length < 2) return false;
  const name = segments[segments.length - 1];
  return SNAP_FILE_PATTERNS.some((pattern) => pattern.test(name));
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
    const pattern = raw.trim();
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

const globCache = new Map<string, RegExp>();
function glob(pattern: string, name: string): boolean {
  let re = globCache.get(pattern);
  if (!re) {
    re = new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+^${}()|\\]/g, "\\$&")).join("[^/]*")}$`);
    globCache.set(pattern, re);
  }
  return re.test(name);
}

function matchSegments(pattern: readonly string[], path: readonly string[]): boolean {
  if (pattern.length === 0) return path.length === 0;
  const [head, ...rest] = pattern;
  if (head === "**") {
    if (rest.length === 0) return path.length >= 1;
    for (let k = 0; k <= path.length; k++) if (matchSegments(rest, path.slice(k))) return true;
    return false;
  }
  return path.length >= 1 && glob(head, path[0]) && matchSegments(rest, path.slice(1));
}

/** Whether `rule` hits the first `k` segments of `segs` (the whole path when k is its length). */
function matchesAt(rule: IgnoreRule, segs: readonly string[], k: number): boolean {
  if (rule.dirOnly && k >= segs.length) return false;
  return rule.anchored ? matchSegments(rule.segments, segs.slice(0, k)) : glob(rule.segments[0], segs[k - 1]);
}

/** Why a publishable file is left out, or `null` to send it. Like `.gitignore`: a file inside an excluded folder is not brought back by a later `!`. */
export function leftOutReason(rel: string, rules: readonly IgnoreRule[]): LeftOutReason | null {
  const segs = rel.split("/");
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
      if (ext !== ".html" && !Object.hasOwn(ACCEPTED, ext)) continue;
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
      for (const form of forms) seen.add(form);
    }
    seen.delete(source.path);
    for (const form of seen) named.add(form);
  }
  return new Set(candidates.filter((c) => named.has(c)));
}
