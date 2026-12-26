import { parseArgsStrict } from "../args.js";
import { CliError, printable } from "../errors.js";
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
  quarantineCredentials,
  resolveToken,
  revokeToken,
  saveToken,
  selectedProfile,
  storedAccount,
  tokenHeldElsewhere,
  type SavedSlot,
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

  // From here to the saved login, a failure must not leave behind the token the browser just made.
  const issued = via === "oauth" ? token : undefined;
  let username: string;
  let slot: SavedSlot;
  try {
    try {
      username = (await new PlatformClient(host, token, fetchImpl).me()).username;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) throw new CliError(2, `${host} did not accept the token`);
      if (error instanceof ApiError) throw new CliError(2, `could not log in to ${host}: ${error.message}`);
      throw error;
    }
    const name = username;
    slot = saveToken(host, token, name, process.env, {
      profile,
      via,
      // Judged on the login as it is under the lock, so two logins at once do not both pass on a stale read.
      guard: (existing) => {
        if (!existing?.username || existing.username === name) return;
        const where = profile === undefined ? "the default login" : `profile ${profile}`;
        const prefix = `${where} on ${host} is logged in as @${existing.username}`;
        if (existing.via === undefined) {
          throw new CliError(
            2,
            `${prefix}; to log in as @${name} without losing it, run banger login --profile <name>; banger logout revokes the saved token on the site, which breaks it everywhere it is shared (CI, other machines)`,
          );
        }
        const flag = profile === undefined ? "" : ` --profile ${profile}`;
        throw new CliError(2, `${prefix}; run banger logout${flag} first to log in as @${name}`);
      },
    });
  } catch (error) {
    if (issued !== undefined) {
      await revokeToken(host, issued, fetchImpl).catch((revokeError: Error) => {
        process.stderr.write(printable(`warning: could not revoke the new token on ${host} (${revokeError.message}); remove it on the settings page\n`));
      });
    }
    throw error;
  }

  process.stdout.write(printable(`logged in to ${host} as ${username}${profile === undefined ? "" : ` (profile ${profile})`}\n`));

  // The old token is revoked only after the new one is saved, and only when it was made by a browser login of this same account
  // and no other saved login holds the same string.
  const { replaced, replacedSharedElsewhere } = slot;
  const stale =
    replaced?.via === "oauth" && replaced.username !== undefined && replaced.username === username && replaced.token !== token && !replacedSharedElsewhere
      ? replaced.token
      : undefined;
  if (stale !== undefined) {
    await revokeToken(host, stale, fetchImpl).catch((error: Error) => {
      process.stderr.write(printable(`warning: could not revoke the previous token on ${host} (${error.message}); remove it on the settings page\n`));
    });
  }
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
  for (let attempt = 0; ; attempt++) {
    try {
      account = storedAccount(host, profile);
      break;
    } catch (error) {
      if (!(error instanceof CredentialsUnreadableError)) throw error;
      // Its tokens cannot be read to revoke them, so the file is kept aside, not deleted: the tokens are still in it.
      const moved = quarantineCredentials();
      if (moved !== undefined) {
        process.stdout.write(
          printable(`moved ${error.file}, which could not be read, to ${moved}; every login in it is logged out here, but its tokens were not revoked and are still in that file; revoke them on the settings page, or delete the file when you no longer need it\n`),
        );
        return 0;
      }
      // It reads fine by now (another login replaced it): go on with it, once more.
      if (attempt >= 2) throw error;
    }
  }
  if (!account) {
    process.stdout.write(printable(profile === undefined ? `not logged in to ${host}\n` : `profile ${profile} is not logged in to ${host}\n`));
    return 0;
  }
  let kept = "";
  if (account.via === "token") kept = "; the token was added with --token, so it was not revoked";
  else if (tokenHeldElsewhere(host, profile)) kept = "; the same token is saved under another login, so it was not revoked";
  else {
    try {
      await revokeToken(host, account.token, deps.fetchImpl ?? fetch);
    } catch (error) {
      process.stderr.write(printable(`warning: could not revoke the token on ${host} (${(error as Error).message}); remove it on the settings page\n`));
    }
  }
  forgetToken(host, process.env, profile);
  process.stdout.write(printable(`logged out of ${host}${suffix}${kept}\n`));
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
  process.stdout.write(printable(`site: ${host}\n`));
  process.stdout.write(printable(`token: ${fromProfile === undefined ? "BANGER_TOKEN" : `profile ${fromProfile}`}\n`));
  try {
    const me = await new PlatformClient(host, resolved.token, deps.fetchImpl ?? fetch).me();
    process.stdout.write(printable(`account: @${me.username}${me.display_name ? ` (${me.display_name})` : ""}\n`));
    if (fromProfile !== undefined && resolved.username !== undefined && resolved.username !== me.username) {
      process.stderr.write(printable(`warning: profile ${fromProfile} was saved as @${resolved.username}; the site says @${me.username}\n`));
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
    process.stdout.write(printable(`account: ${saved} (unverified)\n`));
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
    process.stdout.write(printable(`${row.host.padEnd(hostWidth)}  ${row.name.padEnd(nameWidth)}  ${row.username ? `@${row.username}` : "(account name not saved)"}\n`));
  }
  return 0;
}
