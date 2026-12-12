import { extname } from "node:path";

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
