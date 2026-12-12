import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Installs the release tarballs into an empty directory and runs them. Node built-ins only: the `verify` job checks out just this file.

const USAGE = "usage: node scripts/verify-packed.mjs <directory with the core and cli tarballs>";

export function findTarballs(dir) {
  const found = {};
  for (const name of ["core", "cli"]) {
    const matches = readdirSync(dir).filter((f) => new RegExp(`^bangerpage-${name}-.+\\.tgz$`).test(f));
    if (matches.length !== 1) throw new Error(`expected exactly one bangerpage-${name}-*.tgz in ${dir}, found ${matches.length}`);
    found[name] = join(dir, matches[0]);
  }
  return found;
}

export function tarballVersion(file) {
  const json = execFileSync("tar", ["-xOzf", file, "package/package.json"], { encoding: "utf8" });
  return JSON.parse(json).version;
}

export function isolatedEnv(base, home) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (!/^npm_config_/i.test(key)) env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    XDG_CACHE_HOME: join(home, ".cache"),
    npm_config_cache: join(home, "npm-cache"),
    npm_config_userconfig: join(home, ".npmrc"),
    BANGER_NO_UPDATE_CHECK: "1",
  };
}

function runChecked(command, args, options) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0) {
    const tail = (result.stderr ?? "").slice(-4000);
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status ?? result.signal}\n${tail}`);
  }
  return result.stdout ?? "";
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function verifyPacked(dir, log) {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 22) throw new Error(`Node 22 or later is required, this is ${process.versions.node}`);
  log(`node ${process.versions.node}`);
  const tarballs = findTarballs(dir);
  const version = tarballVersion(tarballs.core);
  const cliVersion = tarballVersion(tarballs.cli);
  if (version !== cliVersion) throw new Error(`core is ${version} but cli is ${cliVersion}`);

  const tmp = mkdtempSync(join(tmpdir(), "banger-verify-"));
  try {
    const home = join(tmp, "home");
    const proj = join(tmp, "proj");
    mkdirSync(home);
    mkdirSync(proj);
    writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "banger-verify", private: true }));
    const env = isolatedEnv(process.env, home);
    const opts = { cwd: proj, env };
    log(`npm ${runChecked("npm", ["--version"], opts).trim()}`);

    runChecked("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error", tarballs.core, tarballs.cli], opts);
    log("ok: npm install");

    const banger = join(proj, "node_modules/.bin/banger");
    const reported = runChecked(banger, ["--version"], opts).trim();
    if (reported !== version) throw new Error(`banger --version printed ${reported}, expected ${version}`);
    log("ok: banger --version");

    const cliRequire = createRequire(join(proj, "node_modules/@bangerpage/cli/package.json"));
    const corePath = realpathSync(cliRequire.resolve("@bangerpage/core/package.json"));
    const modules = realpathSync(join(proj, "node_modules"));
    if (!corePath.startsWith(modules + sep)) throw new Error(`core resolved to ${corePath}, outside ${modules}`);
    log("ok: core resolves inside the installation");

    const deck = join(proj, "deck");
    runChecked(banger, ["init", deck], opts);
    if (!existsSync(join(deck, "index.html"))) throw new Error("banger init did not write deck/index.html");
    log("ok: banger init");

    runChecked(banger, ["check", join(deck, "index.html")], opts);
    log("ok: banger check");

    const snap = join(deck, "snap");
    runChecked(banger, ["snap", join(deck, "index.html"), "--out-dir", snap], opts);
    const pngs = existsSync(snap) ? readdirSync(snap).filter((f) => f.endsWith(".png")) : [];
    const valid = pngs.filter((f) => readFileSync(join(snap, f)).subarray(0, 8).equals(PNG_SIGNATURE));
    if (valid.length === 0) throw new Error("banger snap wrote no PNG");
    log("ok: banger snap");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function main(argv, log = (line) => process.stdout.write(`${line}\n`)) {
  if (argv.length !== 1) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    verifyPacked(argv[0], log);
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
