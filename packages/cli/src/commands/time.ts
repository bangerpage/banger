import { deckFile, parseArgsStrict } from "../args.js";
import { forEachLanguage } from "../capture.js";
import { CliError, printable } from "../errors.js";
import { estimateLanguage, formatEstimate, type LanguageEstimate } from "../time-estimate.js";

const USAGE = "usage: banger time [file] [--slot <minutes>] [--json]";

/** The `--slot` minutes; anything but a positive decimal number is a usage error (exit 2). */
export function parseSlot(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const slot = /^\d+(\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
  if (!(slot > 0)) throw new CliError(2, `invalid --slot: ${value} (expected a positive number of minutes)`);
  return slot;
}

export async function runTime(argv: string[]): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const { values, positionals } = parseArgsStrict(argv, {
    slot: { type: "string" },
    json: { type: "boolean" },
  });
  const file = deckFile(positionals, USAGE);
  const slot = parseSlot(values.slot);

  const estimates: LanguageEstimate[] = await forEachLanguage(file, "all", {}, async (session, run) => {
    const speedLanguage = run.language || (await session.page.evaluate(() => document.documentElement.lang));
    return estimateLanguage(run.language, speedLanguage, session.path, slot);
  });
  if (values.json) {
    const report = slot === undefined ? { languages: estimates } : { slotMinutes: slot, languages: estimates };
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const estimate of estimates) process.stdout.write(printable(`${formatEstimate(estimate, slot).join("\n")}\n`));
  }
  return 0;
}
