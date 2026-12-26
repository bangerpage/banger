import { lstatSync, mkdirSync, readFileSync, statSync, writeFileSync, type Stats } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgsStrict } from "../args.js";
import { CliError, cannotWrite, errnoOf, printable } from "../errors.js";
import { extractDataUris } from "../data-uris.js";

const USAGE = "usage: banger unpack <source.html> <dir> [--min-bytes N] [--force]";
export const STRIPPED = "source.stripped.html";

function readSource(source: string): string {
  try {
    if (!statSync(source).isFile()) throw new CliError(2, `not a file: ${source}`);
    return readFileSync(source, "utf8");
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (errnoOf(error) === "ENOENT") throw new CliError(2, `no such file: ${source}`);
    throw new CliError(2, `cannot read ${source}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * What is at `dir/path` now, without following links; `undefined` when nothing is there. A link anywhere below `dir`
 * stops the run, since writing through it would land outside the folder. `dir` itself is the person's own choice.
 */
function occupant(dir: string, path: string, cwd: string): Stats | undefined {
  let current = dir;
  let entry: Stats | undefined;
  for (const part of path.split("/")) {
    current = join(current, part);
    try {
      entry = lstatSync(current);
    } catch (error) {
      if (errnoOf(error) === "ENOENT" || errnoOf(error) === "ENOTDIR") return undefined;
      throw cannotWrite(current, error);
    }
    if (entry.isSymbolicLink()) {
      throw new CliError(2, `${relative(cwd, current)} is a symbolic link; banger unpack does not write through links`);
    }
  }
  return entry;
}

/** Writes the stripped copy and the extracted files into `dir`; returns the lines to print. */
export function unpackHtml(opts: { source: string; dir: string; minBytes?: number; force?: boolean; cwd?: string }): string[] {
  const html = readSource(opts.source);
  const result = extractDataUris(html, { minBytes: opts.minBytes });
  const stripped = join(opts.dir, STRIPPED);
  const cwd = opts.cwd ?? process.cwd();
  const outputs: [string, string | Buffer][] = [
    ...result.files.map((file): [string, Buffer] => [file.path, file.bytes]),
    [STRIPPED, result.html],
  ];
  const taken = [STRIPPED, ...result.files.map((file) => file.path)]
    .filter((path) => occupant(opts.dir, path, cwd) !== undefined)
    .map((path) => relative(cwd, join(opts.dir, path)));
  if (taken.length > 0 && !opts.force) {
    throw new CliError(2, `${taken.join(", ")} already ${taken.length === 1 ? "exists" : "exist"}; pass --force to overwrite`);
  }
  for (const [path, content] of outputs) {
    const target = join(opts.dir, path);
    try {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, { flag: opts.force ? "w" : "wx" });
    } catch (error) {
      throw cannotWrite(target, error);
    }
  }
  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
  const lines = [`${basename(opts.source)}: ${kb(Buffer.byteLength(html))} -> ${kb(Buffer.byteLength(result.html))} (${relative(opts.cwd ?? process.cwd(), stripped)})`];
  for (const file of result.files) lines.push(`  ${file.path}  ${file.mime}  ${kb(file.bytes.length)}  used ${file.uses}x`);
  if (result.files.length === 0) lines.push("  no data: URI of at least the minimum size");
  lines.push(
    "",
    `This is not a Banger deck yet: ${STRIPPED} is the source to rebuild from.`,
    `Next, ask your agent to turn ${relative(opts.cwd ?? process.cwd(), stripped)} into a Banger deck (the skill's reference/bangerize.md has the steps).`,
  );
  return lines;
}

export async function runUnpack(argv: string[]): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const { values, positionals } = parseArgsStrict(argv, {
    "min-bytes": { type: "string" },
    force: { type: "boolean" },
  });
  if (positionals.length !== 2) throw new CliError(2, USAGE);
  const raw = values["min-bytes"];
  const minBytes = raw === undefined ? undefined : /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (minBytes !== undefined && Number.isNaN(minBytes)) throw new CliError(2, `invalid --min-bytes: ${raw} (expected a whole number of bytes)`);
  const [source, dir] = positionals.map((path) => resolve(path)) as [string, string];
  const lines = unpackHtml({ source, dir, minBytes, force: values.force });
  process.stdout.write(printable(`${lines.join("\n")}\n`));
  return 0;
}
