import { parseArgsStrict } from "../args.js";
import { CliError } from "../errors.js";
import { authorizeInBrowser } from "../platform/browser-login.js";
import {
  ApiError,
  CredentialsUnreadableError,
  DEFAULT_PROFILE,
  exchangeCode,
  forgetToken,
  listProfiles,
  PlatformClient,
  platformHost,
  removeCredentials,
  resolveToken,
  revokeToken,
  saveToken,
  selectedProfile,
  storedAccount,
  tokenHeldElsewhere,
  type TokenVia,
} from "../platform/client.js";

const LOGIN_USAGE = "usage: banger login [--profile <name>] [--token <token>]";
const LOGOUT_USAGE = "usage: banger logout [--profile <name>]";
const WHOAMI_USAGE = "usage: banger whoami [--profile <name>]";
const PROFILES_USAGE = "usage: banger profiles";

export interface LoginDeps {
  fetchImpl?: typeof fetch;
  /** Opens the authorize URL; tests answer the callback from here instead of a browser. */
  open?: (url: string) => void;
}

/**
 * Logs in to banger.page and stores the token for later publishes. Without `--token` it opens the browser, where the
 * person logs in and allows the CLI; with it, it takes a token made on the site's settings page. `--profile` names
 * where the token is kept, so more than one account can be saved.
 */
export async function runLogin(argv: string[], deps: LoginDeps = {}): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(`${LOGIN_USAGE}\n`);
    return 0;
  }
  const { values, positionals } = parseArgsStrict(argv, { token: { type: "string" }, profile: { type: "string" } });
  if (positionals.length > 0) throw new CliError(2, LOGIN_USAGE);
  const profile = selectedProfile(values.profile);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const host = platformHost();

  let token = values.token?.trim();
  if (values.token !== undefined && !token) throw new CliError(2, LOGIN_USAGE);
  const via: TokenVia = token ? "token" : "oauth";
  if (!token) {
    const grant = await authorizeInBrowser(host, { open: deps.open });
    try {
      token = await exchangeCode(host, grant, fetchImpl);
    } catch (error) {
      if (error instanceof ApiError) throw new CliError(2, `could not log in to ${host}: ${error.message}`);
      throw error;
    }
  }

  let username: string;
  try {
    username = (await new PlatformClient(host, token, fetchImpl).me()).username;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new CliError(2, `${host} did not accept the token`);
    if (error instanceof ApiError) throw new CliError(2, `could not log in to ${host}: ${error.message}`);
    throw error;
  }

  const existing = storedAccount(host, profile);
  if (existing?.username && existing.username !== username) {
    if (via === "oauth") {
      await revokeToken(host, token, fetchImpl).catch((error: Error) => {
        process.stderr.write(`warning: could not revoke the new token on ${host} (${error.message}); remove it on the settings page\n`);
      });
    }
    const slot = profile === undefined ? "the default login" : `profile ${profile}`;
    const prefix = `${slot} on ${host} is logged in as @${existing.username}`;
    if (existing.via === undefined) {
      throw new CliError(
        2,
        `${prefix}; to log in as @${username} without losing it, run banger login --profile <name>; banger logout revokes the saved token on the site, which breaks it everywhere it is shared (CI, other machines)`,
      );
    }
    const flag = profile === undefined ? "" : ` --profile ${profile}`;
    throw new CliError(2, `${prefix}; run banger logout${flag} first to log in as @${username}`);
  }

  saveToken(host, token, username, process.env, { profile, via });
  process.stdout.write(`logged in to ${host} as ${username}${profile === undefined ? "" : ` (profile ${profile})`}\n`);
  return 0;
}

/**
 * Forgets the stored login of one profile, and revokes its token on the site unless that would break a login that
 * still needs it. A site that cannot be reached still logs out locally.
 */
export async function runLogout(argv: string[], deps: Pick<LoginDeps, "fetchImpl"> = {}): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(`${LOGOUT_USAGE}\n`);
    return 0;
  }
  const { values, positionals } = parseArgsStrict(argv, { profile: { type: "string" } });
  if (positionals.length > 0) throw new CliError(2, LOGOUT_USAGE);
  const profile = selectedProfile(values.profile);
  const host = platformHost();
  const suffix = profile === undefined ? "" : ` (profile ${profile})`;
  let account: ReturnType<typeof storedAccount>;
  try {
    account = storedAccount(host, profile);
  } catch (error) {
    if (!(error instanceof CredentialsUnreadableError)) throw error;
    // Its tokens cannot be read to revoke them; removing the file is the way back to banger login.
    removeCredentials();
    process.stdout.write(`removed ${error.file}, which could not be read; every profile in it is gone; revoke their tokens on the settings page\n`);
    return 0;
  }
  if (!account) {
    process.stdout.write(profile === undefined ? `not logged in to ${host}\n` : `profile ${profile} is not logged in to ${host}\n`);
    return 0;
  }
  let kept = "";
  if (account.via === "token") kept = "; the token was added with --token, so it was not revoked";
  else if (tokenHeldElsewhere(host, profile)) kept = "; the same token is saved under another login, so it was not revoked";
  else {
    try {
      await revokeToken(host, account.token, deps.fetchImpl ?? fetch);
    } catch (error) {
      process.stderr.write(`warning: could not revoke the token on ${host} (${(error as Error).message}); remove it on the settings page\n`);
    }
  }
  forgetToken(host, process.env, profile);
  process.stdout.write(`logged out of ${host}${suffix}${kept}\n`);
  return 0;
}

/** Asks the site which account the next publish would use, and prints it. */
export async function runWhoami(argv: string[], deps: Pick<LoginDeps, "fetchImpl"> = {}): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(`${WHOAMI_USAGE}\n`);
    return 0;
  }
  const { values, positionals } = parseArgsStrict(argv, { profile: { type: "string" } });
  if (positionals.length > 0) throw new CliError(2, WHOAMI_USAGE);
  const host = platformHost();
  const resolved = resolveToken(host, selectedProfile(values.profile));
  if (!resolved) throw new CliError(2, `not logged in to ${host}; run banger login`);
  const fromProfile = resolved.source.kind === "profile" ? resolved.source.name : undefined;
  process.stdout.write(`site: ${host}\n`);
  process.stdout.write(`token: ${fromProfile === undefined ? "BANGER_TOKEN" : `profile ${fromProfile}`}\n`);
  try {
    const me = await new PlatformClient(host, resolved.token, deps.fetchImpl ?? fetch).me();
    process.stdout.write(`account: @${me.username}${me.display_name ? ` (${me.display_name})` : ""}\n`);
    if (fromProfile !== undefined && resolved.username !== undefined && resolved.username !== me.username) {
      process.stderr.write(`warning: profile ${fromProfile} was saved as @${resolved.username}; the site says @${me.username}\n`);
    }
    return 0;
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 401) {
      if (fromProfile === undefined) throw new CliError(2, `${host} did not accept BANGER_TOKEN`);
      const flag = fromProfile === DEFAULT_PROFILE ? "" : ` --profile ${fromProfile}`;
      throw new CliError(2, `${host} did not accept the token of profile ${fromProfile}; run banger login${flag} --token <token> again`);
    }
    const saved = fromProfile !== undefined && resolved.username !== undefined ? `@${resolved.username}` : "unknown";
    process.stdout.write(`account: ${saved} (unverified)\n`);
    throw new CliError(1, `could not verify the token with ${host}: ${error.message}`);
  }
}

/** Lists the saved logins without asking the site. */
export async function runProfiles(argv: string[]): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(`${PROFILES_USAGE}\n`);
    return 0;
  }
  const { positionals } = parseArgsStrict(argv, {});
  if (positionals.length > 0) throw new CliError(2, PROFILES_USAGE);
  const rows = listProfiles();
  if (rows.length === 0) {
    process.stdout.write("no saved logins; run banger login\n");
    return 0;
  }
  const hostWidth = Math.max(...rows.map((r) => r.host.length));
  const nameWidth = Math.max(...rows.map((r) => r.name.length));
  for (const row of rows) {
    process.stdout.write(`${row.host.padEnd(hostWidth)}  ${row.name.padEnd(nameWidth)}  ${row.username ? `@${row.username}` : "(account name not saved)"}\n`);
  }
  return 0;
}
