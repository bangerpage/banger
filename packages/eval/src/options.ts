import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { EvalError } from "./errors.js";

export interface RunOptions {
  task: string | undefined;
  n: number;
  cli: string;
  graderCli: string | undefined;
  skill: string | undefined;
  model: string;
  label: string;
}

export interface CompareOptions {
  a: string;
  b: string;
  force: boolean;
}

export const DEFAULTS = { n: 3, cli: "next", model: "sonnet" } as const;

function readArgs<const T extends NonNullable<Parameters<typeof parseArgs>[0]>["options"]>(argv: string[], options: T) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new EvalError(2, (error as Error).message);
  }
}

function fromRoot(repoRoot: string, path: string): string {
  return isAbsolute(path) ? path : resolve(repoRoot, path);
}

/** A version or dist-tag (kept as given), or the absolute path of a tarball that exists. */
function parseCli(flag: string, value: string, repoRoot: string): string {
  if (value.endsWith(".tgz")) {
    const file = fromRoot(repoRoot, value);
    if (!existsSync(file) || !statSync(file).isFile()) throw new EvalError(2, `${flag}: file not found: ${file}`);
    return file;
  }
  if (!/^[A-Za-z0-9._-]+$/.test(value)) throw new EvalError(2, `${flag} must be a version, a dist-tag or a .tgz path: ${value}`);
  return value;
}

function defaultLabel(now: Date): string {
  const iso = now.toISOString(); // 2026-11-30T06:19:56.648Z
  return `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}`;
}

export function parseRunOptions(argv: string[], now: Date, repoRoot: string): RunOptions {
  const { values, positionals } = readArgs(argv, {
    task: { type: "string" },
    n: { type: "string" },
    cli: { type: "string" },
    "grader-cli": { type: "string" },
    skill: { type: "string" },
    model: { type: "string" },
    label: { type: "string" },
  });
  if (positionals.length > 0) throw new EvalError(2, `unexpected argument: ${positionals[0]}`);

  let n: number = DEFAULTS.n;
  if (values.n !== undefined) {
    n = /^\d+$/.test(values.n) ? Number(values.n) : Number.NaN;
    if (!Number.isInteger(n) || n < 1 || n > 20) throw new EvalError(2, `--n must be an integer from 1 to 20: ${values.n}`);
  }

  let skill: string | undefined;
  if (values.skill !== undefined) {
    skill = fromRoot(repoRoot, values.skill);
    if (!existsSync(join(skill, "SKILL.md"))) throw new EvalError(2, `--skill needs a directory that holds SKILL.md: ${skill}`);
  }

  const model = values.model ?? DEFAULTS.model;
  if (!/^[A-Za-z0-9._[\]-]+$/.test(model)) throw new EvalError(2, `--model has characters that are not allowed: ${model}`);

  const label = values.label ?? defaultLabel(now);
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(label)) throw new EvalError(2, `--label must match [A-Za-z0-9._-]{1,64}: ${label}`);

  return {
    task: values.task,
    n,
    cli: parseCli("--cli", values.cli ?? DEFAULTS.cli, repoRoot),
    graderCli: values["grader-cli"] === undefined ? undefined : parseCli("--grader-cli", values["grader-cli"], repoRoot),
    skill,
    model,
    label,
  };
}

export function parseCompareOptions(argv: string[]): CompareOptions {
  const { values, positionals } = readArgs(argv, { force: { type: "boolean" } });
  if (positionals.length !== 2) throw new EvalError(2, "usage: eval:compare <label A> <label B> [--force]");
  return { a: positionals[0]!, b: positionals[1]!, force: values.force === true };
}
