import { deckFile, parseArgsStrict } from "../args.js";
import { CORE_PACKAGE, coreVersion } from "../core-package.js";
import { CliError, readInput, printable } from "../errors.js";
import { runtimeVersionWarning } from "../html-transform.js";
import { createStatusProvider } from "../platform/status.js";
import { startServer } from "../server.js";

const USAGE = "usage: banger preview [file] [--port N] [--allow-host <name>]...";
const HOST_NAME = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/;

export async function runPreview(argv: string[]): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const { values, positionals } = parseArgsStrict(argv, {
    port: { type: "string" },
    "allow-host": { type: "string", multiple: true },
  });
  const file = deckFile(positionals, USAGE);
  const port = values.port === undefined ? 4321 : /^\d+$/.test(values.port) ? Number(values.port) : Number.NaN;
  if (!Number.isInteger(port) || port > 65535) throw new CliError(2, `invalid --port: ${values.port}`);
  const allowHosts = values["allow-host"] ?? [];
  for (const name of allowHosts) {
    if (!HOST_NAME.test(name)) throw new CliError(2, `invalid --allow-host: ${name} (give a host name without a scheme or port)`);
  }

  const warning = runtimeVersionWarning(readInput(file), CORE_PACKAGE, coreVersion());
  if (warning) process.stderr.write(printable(`warning: ${warning.message}\n`));

  // Listen before printing the URL: a caller may send SIGINT as soon as it reads it.
  const stopped = new Promise<void>((resolveStop) => process.once("SIGINT", resolveStop));
  const server = await startServer({
    file,
    watch: true,
    port,
    allowHosts,
    status: createStatusProvider({ file }),
    onRefusedHost: (name) =>
      process.stderr.write(
        printable(`banger: refused a request for ${name}; if you opened the preview through it (a proxy such as tailscale serve), restart with --allow-host ${name}\n`),
      ),
    onNotShared: (path) => process.stderr.write(printable(`banger: not shared: ${path} (banger publish would not send it)\n`)),
    onIgnoreFileError: (message) =>
      process.stderr.write(printable(`banger: .bangerignore has an error, so the shared view serves only the entry file: ${message}\n`)),
  });
  process.stdout.write(`${server.url}\n`);
  await stopped;
  await server.close();
  return 0;
}
