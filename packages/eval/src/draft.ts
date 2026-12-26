import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Must equal the headings of `SECTIONS` in packages/cli/src/commands/feedback.ts; draft.contract.test.ts compares them
// against the built CLI, because the CLI does not export them and a drift would make every self report read as empty.
export const HEADINGS: Record<"worked" | "investigated" | "beyond", string> = {
  worked: "### What worked as expected",
  investigated: "### What needed investigation",
  beyond: "### What went beyond Banger's frame",
};

export interface Section {
  chars: number;
  text: string;
}

export interface SelfReport {
  found: boolean;
  worked: Section;
  investigated: Section;
  beyond: Section;
}

const empty = (): Section => ({ chars: 0, text: "" });

/** Reads the three sections of a draft. More forgiving than the CLI's own parser: a missing or duplicated heading is not an error here. */
export function parseSelfReport(text: string | null): SelfReport {
  const report: SelfReport = { found: text !== null, worked: empty(), investigated: empty(), beyond: empty() };
  if (text === null) return report;
  const stripped = text.replace(/<!--[\s\S]*?-->/g, "");
  const keyOf = new Map(Object.entries(HEADINGS).map(([key, heading]) => [heading, key as keyof typeof HEADINGS]));
  const bodies = new Map<keyof typeof HEADINGS, string[]>();
  let current: string[] | undefined;
  for (const line of stripped.split("\n")) {
    const key = keyOf.get(line.trim());
    if (key) {
      current = bodies.get(key) ?? [];
      bodies.set(key, current);
    } else if (line.trim().startsWith("### ")) {
      current = undefined;
    } else {
      current?.push(line);
    }
  }
  for (const [key, lines] of bodies) {
    const body = lines.join("\n").trim();
    report[key] = { chars: body.length, text: body };
  }
  return report;
}

/** Whether `path` is a directory itself. The agent writes the run dir, and a symlink it left there may point anywhere. */
export const isRealDir = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** The newest feedback.md under `<runDir>/.tmp/banger-feedback-<random>/`. Symlinks on the way are not followed. */
export function findDraft(runDir: string): { path: string; text: string } | null {
  const tmp = join(runDir, ".tmp");
  if (!isRealDir(tmp)) return null;
  let best: { path: string; mtime: number } | null = null;
  for (const name of readdirSync(tmp)) {
    if (!name.startsWith("banger-feedback-") || !isRealDir(join(tmp, name))) continue;
    const path = join(tmp, name, "feedback.md");
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    if (!best || stat.mtimeMs > best.mtime) best = { path, mtime: stat.mtimeMs };
  }
  return best ? { path: best.path, text: readFileSync(best.path, "utf8") } : null;
}
