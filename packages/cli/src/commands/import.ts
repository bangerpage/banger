import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgsStrict } from "../args.js";
import { CliError } from "../errors.js";
import { extractDataUris } from "../import-html.js";

const USAGE = "usage: banger import <source.html> <dir> [--min-bytes N] [--force]";
export const STRIPPED = "source.stripped.html";

/** Writes the stripped copy and the extracted files into `dir`; returns the lines to print. */
export function importHtml(opts: { source: string; dir: string; minBytes?: number; force?: boolean; cwd?: string }): string[] {
  if (!existsSync(opts.source)) throw new CliError(2, `no such file: ${opts.source}`);
  const html = readFileSync(opts.source, "utf8");
  const result = extractDataUris(html, { minBytes: opts.minBytes });
  const stripped = join(opts.dir, STRIPPED);
  const targets = [stripped, ...result.files.map((file) => join(opts.dir, file.path))];
  const taken = targets.filter((target) => existsSync(target));
  if (taken.length > 0 && !opts.force) {
    throw new CliError(2, `${taken.map((target) => relative(opts.cwd ?? process.cwd(), target)).join(", ")} already ${taken.length === 1 ? "exists" : "exist"}; pass --force to overwrite`);
  }
  for (const file of result.files) {
    const target = join(opts.dir, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.bytes);
  }
  mkdirSync(opts.dir, { recursive: true });
  writeFileSync(stripped, result.html);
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

export async function runImport(argv: string[]): Promise<number> {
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
  const lines = importHtml({ source, dir, minBytes, force: values.force });
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}
