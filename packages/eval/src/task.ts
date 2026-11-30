import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { EvalError } from "./errors.js";

export interface TaskDef {
  id: string;
  title: string;
  prompt: string;
  copy: string[];
  expect: { minStops: number; mustInclude: string[]; nestedFrames?: boolean };
}

export interface LoadedTask {
  def: TaskDef;
  dir: string;
}

/** The same for every task, so a change to it shows up as a `promptHash` difference rather than a task difference. */
export const COMMON_SUFFIX = [
  "deck は、このディレクトリの index.html に 1 ファイルで書いてください。",
  "skill に従って作り、banger check と banger snap で確かめて直してください。",
  "質問せず、自分の判断で最後まで作ってください。",
  "完成したら、skill の「完成したあとの feedback」に従い、banger feedback new で draft を作って 3 つの節を書いてください。",
  "draft は送らないでください (banger feedback send は実行しないでください)。",
].join("\n");

export function fullPrompt(task: TaskDef): string {
  return `${task.prompt}\n\n${COMMON_SUFFIX}`;
}

function field(id: string, name: string, problem: string): EvalError {
  return new EvalError(2, `task ${id}: task.json "${name}" ${problem}`);
}

function readDef(id: string, dir: string): TaskDef {
  const file = join(dir, "task.json");
  if (!existsSync(file)) throw new EvalError(2, `task ${id}: task.json is missing`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new EvalError(2, `task ${id}: task.json is not valid JSON`);
  }
  if (typeof raw !== "object" || raw === null) throw new EvalError(2, `task ${id}: task.json must be an object`);
  const o = raw as Record<string, unknown>;
  const str = (name: string): string => {
    if (typeof o[name] !== "string" || o[name] === "") throw field(id, name, "must be a non-empty string");
    return o[name] as string;
  };
  const strings = (value: unknown, name: string): string[] => {
    if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || v === "")) throw field(id, name, "must be an array of non-empty strings");
    return value as string[];
  };
  const taskId = str("id");
  if (!/^[a-z][a-z0-9-]*$/.test(taskId) || taskId !== id) throw field(id, "id", `must equal the directory name ${id}`);
  const copy = strings(o.copy, "copy");
  for (const entry of copy) {
    const target = resolve(dir, entry);
    const rel = relative(dir, target);
    if (isAbsolute(entry) || rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw field(id, "copy", `entry ${entry} leaves the task directory`);
    if (!existsSync(target)) throw field(id, "copy", `entry ${entry} does not exist`);
  }
  const expect = o.expect as Record<string, unknown> | undefined;
  if (typeof expect !== "object" || expect === null) throw field(id, "expect", "must be an object");
  if (!Number.isInteger(expect.minStops) || (expect.minStops as number) < 1) throw field(id, "expect.minStops", "must be an integer of 1 or more");
  const mustInclude = strings(expect.mustInclude, "expect.mustInclude");
  if (expect.nestedFrames !== undefined && typeof expect.nestedFrames !== "boolean") throw field(id, "expect.nestedFrames", "must be a boolean");
  return {
    id: taskId,
    title: str("title"),
    prompt: str("prompt"),
    copy,
    expect: {
      minStops: expect.minStops as number,
      mustInclude,
      ...(expect.nestedFrames === undefined ? {} : { nestedFrames: expect.nestedFrames as boolean }),
    },
  };
}

export function loadTasks(tasksDir: string, only?: string): LoadedTask[] {
  const ids = existsSync(tasksDir)
    ? readdirSync(tasksDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => e.name)
        .sort()
    : [];
  if (only !== undefined && !ids.includes(only)) throw new EvalError(2, `--task: no such task: ${only} (have: ${ids.join(", ") || "none"})`);
  return ids.filter((id) => only === undefined || id === only).map((id) => ({ def: readDef(id, join(tasksDir, id)), dir: join(tasksDir, id) }));
}

function filesUnder(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((name) => filesUnder(join(path, name)));
}

export function taskHash(task: LoadedTask): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(join(task.dir, "task.json")));
  const files = [
    ...new Set(
      task.def.copy.flatMap((entry) => filesUnder(join(task.dir, entry))).map((file) => relative(task.dir, file).split(sep).join("/")),
    ),
  ].sort();
  for (const rel of files) {
    hash.update(`\0${rel}\0`);
    hash.update(readFileSync(join(task.dir, rel)));
  }
  return hash.digest("hex").slice(0, 12);
}
