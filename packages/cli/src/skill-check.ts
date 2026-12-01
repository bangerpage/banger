import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { MARKER, bundledSkill, installSkill } from "./commands/skill.js";

export interface SkillPlace {
  dest: string;
  /** The command that updates this copy, shown when banger does not ask. */
  command: string;
}

export interface SkillCheckOptions {
  current: string;
  env?: NodeJS.ProcessEnv;
  /** True when a person can answer: stdin and stderr are both terminals. */
  interactive?: boolean;
  places?: SkillPlace[];
  cacheFile?: string;
  ask?: (question: string) => Promise<string>;
  write?: (text: string) => void;
  install?: (dest: string) => void;
}

interface Cache {
  /** dest → the CLI version for which the person said no, so banger asks again only after the next update. */
  declined: Record<string, string>;
}

type Version = { core: number[]; pre: string[] };

function parseVersion(text: string): Version | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(text.trim());
  if (!match) return undefined;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].split(".") : [] };
}

/** Semver order, prereleases included (`0.4.0-rc.1` < `0.4.0-rc.2` < `0.4.0`). Undefined when either is not a version. */
export function compareVersions(a: string, b: string): number | undefined {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return undefined;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export function defaultSkillPlaces(): SkillPlace[] {
  const user = join(homedir(), ".claude", "skills", "banger");
  const project = resolve(".claude", "skills", "banger");
  const places = [{ dest: user, command: "banger skill install" }];
  if (project !== user) places.push({ dest: project, command: "banger skill install --project" });
  return places;
}

export function skillCacheFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "banger", "skill-check.json");
}

function installedVersion(dest: string): string | undefined {
  try {
    return readFileSync(join(dest, MARKER), "utf8").trim();
  } catch {
    return undefined;
  }
}

function readCache(file: string): Cache {
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as Partial<Cache>;
    return { declined: data.declined && typeof data.declined === "object" ? data.declined : {} };
  } catch {
    return { declined: {} };
  }
}

function writeCache(file: string, cache: Cache): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(cache)}\n`);
  } catch {
    // Not remembering a "no" only means the question comes back next time.
  }
}

function askOnStderr(question: string): Promise<string> {
  process.stderr.write(question);
  return new Promise((resolvePromise) => {
    const rl = createInterface({ input: process.stdin });
    let answered = false;
    rl.once("line", (line) => {
      answered = true;
      rl.close();
      resolvePromise(line);
    });
    rl.once("close", () => {
      if (!answered) resolvePromise("n");
    });
  });
}

/**
 * Offers to update a skill that `banger skill install` wrote for an older CLI. A person at a terminal is asked
 * (and a "no" is remembered until the next CLI version); anywhere else, such as an AI agent's shell, banger prints one
 * line with the command to run. Folders banger did not write, and skills as new as the CLI, are left alone.
 */
export async function checkSkill(opts: SkillCheckOptions): Promise<void> {
  const env = opts.env ?? process.env;
  if (env.CI || env.BANGER_NO_UPDATE_CHECK || env.NO_UPDATE_NOTIFIER) return;
  const interactive = opts.interactive ?? (process.stdin.isTTY === true && process.stderr.isTTY === true);
  const write = opts.write ?? ((text: string) => process.stderr.write(text));
  const file = opts.cacheFile ?? skillCacheFile(env);
  let cache: Cache | undefined;
  for (const place of opts.places ?? defaultSkillPlaces()) {
    const installed = installedVersion(place.dest);
    if (installed === undefined) continue;
    const order = compareVersions(installed, opts.current);
    if (order === undefined || order >= 0) continue;
    if (!interactive) {
      write(`banger: the skill in ${place.dest} is ${installed}, older than this banger (${opts.current}); update it with: ${place.command}\n`);
      continue;
    }
    cache ??= readCache(file);
    if (cache.declined[place.dest] === opts.current) continue;
    const answer = (await (opts.ask ?? askOnStderr)(
      `banger: the skill in ${place.dest} is ${installed}, older than this banger (${opts.current}). Update it now? [Y/n] `,
    )).trim().toLowerCase();
    if (answer === "" || answer === "y" || answer === "yes") {
      try {
        (opts.install ?? ((dest) => installSkill({ source: bundledSkill(), dest, version: opts.current })))(place.dest);
        write(`banger: updated the skill in ${place.dest} to ${opts.current}. A new agent session loads it.\n`);
      } catch (error) {
        write(`banger: could not update the skill in ${place.dest}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    } else {
      cache.declined[place.dest] = opts.current;
      writeCache(file, cache);
      write(`banger: kept it. To update later: ${place.command}\n`);
    }
  }
}
