import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BrowserNotFoundError, installHint } from "./browser.js";
import { runLogin, runLogout, runProfiles, runWhoami } from "./commands/account.js";
import { runCheck } from "./commands/check.js";
import { runExport } from "./commands/export.js";
import { runFeedback } from "./commands/feedback.js";
import { runInit } from "./commands/init.js";
import { runPreview } from "./commands/preview.js";
import { runPublish } from "./commands/publish.js";
import { runSkill } from "./commands/skill.js";
import { runSnap } from "./commands/snap.js";
import { runUnpack } from "./commands/unpack.js";
import { runTheme } from "./commands/theme.js";
import { runTime } from "./commands/time.js";
import { CliError, printable } from "./errors.js";
import { checkSkill } from "./skill-check.js";
import { checkForUpdate } from "./update-check.js";

export const USAGE = `usage: banger <command> [options]

commands:
  init [dir] [--force]             start a deck: write index.html from the starter
  unpack <source.html> <dir> [--min-bytes N] [--force]
                                   pull the images, fonts and media embedded in an HTML file
                                   (data: URIs) out into dir/images, fonts and media, and write a
                                   readable copy, dir/source.stripped.html; it does not make a deck:
                                   an agent with the skill rebuilds the copy into one
  preview [file] [--port N] [--allow-host <name>]
                                   preview with live reload
  snap [file] [--stop N] [--step M|last] [--steps last|all] [--out path] [--out-dir dir] [--scale 1|2]
       [--lang <language>|all] [--sheet] [--diff <baseline>] [--json]
                                   render states as 1920x1080 PNGs; --sheet writes sheet-NN.png
                                   instead: every stop shrunk onto a few pages (20 per page) to
                                   see the flow at a glance (too small to read text or coordinates);
                                   --diff compares with a baseline (another HTML file, a snap
                                   folder, or git:<rev>) and lists the stops that changed
  time [file] [--slot <minutes>] [--json]
                                   estimate the talk's length from the speaker notes and the
                                   number of stops and steps (a rule of thumb, not a measurement),
                                   and compare it with a slot; covers every language
  check [file] [--json]            render every stop and list the problems the runtime finds;
                                   exits 1 when there is any
  export [file] --pdf [--out path] [--steps last|all] [--lang <language>|all]
                                   write a PDF, one page per stop
  theme init [file] [--from <preset>] [--force]
                                   write a theme.json from a bundled preset
  theme apply <theme.json> <deck.html>
                                   embed the theme in a deck, idempotently
  skill install [--project | --dir <path>] [--force]
                                   copy the agent skill to ~/.claude/skills/banger
                                   (--project: ./.claude/skills/banger)
  skill pack [--out <file>]        write the skill as a zip to upload in the Claude app
                                   (default: ./banger-skill.zip)
  login [--profile <name>] [--token <token>]
                                   log in to banger.page in the browser (or store a token made
                                   on the site's settings page); --profile saves it under a name
  logout [--profile <name>]        forget the stored token of that profile
  whoami [--profile <name>]        ask banger.page which account publish would use
  profiles                         list the saved logins (site, name, account), without the network
  publish [dir] [--slug <slug>] [--title <title>] [--visibility public|unlisted] [--strict]
          [--skip-check] [--dry-run] [--profile <name>] [--update]
          [--base-version <n>]
                                   check the deck in dir (default: here) and publish it to banger.page;
                                   the first line names the account; later runs update the same deck
                                   of that account. --update updates the deck with the same slug in
                                   the account's own decks, when this directory has no record of it.
                                   Files listed in the deck folder's .bangerignore and the output of
                                   banger snap are not sent; --dry-run lists what would be sent.
                                   An update of a deck with editors stops when someone published
                                   after you; to publish over it, pass --base-version <n>
  feedback new                     write a draft of your experience with banger in a temp directory
  feedback send <file> [--via gh|web|inbox] [--yes] [--dry-run]
                                   show the final text, then send it as a GitHub issue (gh or by hand)
                                   or to the banger.page feedback inbox

  banger feedback sends what you learned from a finished deck to Banger. It shows the exact text first,
  and stops when the draft holds a token, an absolute path or an email address.

  [file] defaults to index.html in the working directory.
  --lang picks one of the deck's languages (default: the first); all writes every language
  (snap/<language>/, deck.<language>.pdf). check and time always cover every language.

  In a terminal, banger checks npm for a newer release once a day and prints a notice.
  Set BANGER_NO_UPDATE_CHECK=1 to turn it off; it is also off when CI is set.
  BANGER_TOKEN gives publish a token without logging in (for CI); BANGER_HOST changes the site.
  BANGER_PROFILE picks a profile like --profile does; it cannot be used together with BANGER_TOKEN.

options:
  --help       show this help
  --version    show the version
`;

const COMMANDS = new Set(["init", "preview", "snap", "check", "export", "theme", "skill", "login", "logout", "whoami", "profiles", "publish", "feedback", "time", "unpack"]);

function version(): string {
  const manifest = fileURLToPath(new URL("../package.json", import.meta.url));
  return JSON.parse(readFileSync(manifest, "utf8")).version as string;
}

async function dispatch(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === undefined) throw new CliError(2, `missing command\n${USAGE}`);
  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (command === "--version" || command === "-v") {
    process.stdout.write(`${version()}\n`);
    return 0;
  }
  if (COMMANDS.has(command)) {
    void checkForUpdate({ current: version() });
    if (command !== "skill") await checkSkill({ current: version() }).catch(() => undefined);
  }
  switch (command) {
    case "init":
      return runInit(rest);
    case "unpack":
      return runUnpack(rest);
    case "preview":
      return runPreview(rest);
    case "snap":
      return runSnap(rest);
    case "time":
      return runTime(rest);
    case "check":
      return runCheck(rest);
    case "export":
      return runExport(rest);
    case "theme":
      return runTheme(rest);
    case "skill":
      return runSkill(rest);
    case "login":
      return runLogin(rest);
    case "logout":
      return runLogout(rest);
    case "whoami":
      return runWhoami(rest);
    case "profiles":
      return runProfiles(rest);
    case "publish":
      return runPublish(rest);
    case "feedback":
      return runFeedback(rest);
    default:
      throw new CliError(2, `unknown command: ${command}\n${USAGE}`);
  }
}

export async function main(argv: string[]): Promise<number> {
  try {
    return await dispatch(argv);
  } catch (error) {
    if (error instanceof BrowserNotFoundError) {
      process.stderr.write(printable(`banger: ${error.message}; ${installHint()}\n`));
      return 2;
    }
    if (error instanceof CliError) {
      process.stderr.write(printable(`banger: ${error.message}\n`));
      return error.exitCode;
    }
    process.stderr.write(printable(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`));
    return 1;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  process.exitCode = await main(process.argv.slice(2));
}
