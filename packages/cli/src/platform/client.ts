import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError } from "../errors.js";

export const DEFAULT_HOST = "https://banger.page";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The banger.page origin to talk to: `BANGER_HOST` (for staging and tests) or banger.page. It must be an https URL, or
 * http on this machine, since the token goes with every request; anything else is `CliError(2)`.
 */
export function platformHost(env: NodeJS.ProcessEnv = process.env): string {
  const host = (env.BANGER_HOST?.trim() || DEFAULT_HOST).replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(host);
  } catch {
    throw new CliError(2, `BANGER_HOST is not a URL: ${host}`);
  }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!secure) throw new CliError(2, `BANGER_HOST must be an https URL (http only for this machine): ${host}`);
  return host;
}

export function credentialsPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  return join(base, "banger", "credentials.json");
}

export type TokenVia = "oauth" | "token";
export interface StoredAccount {
  token: string;
  username?: string;
  via?: TokenVia;
}
export type TokenSource = { kind: "env" } | { kind: "profile"; name: string };
export interface ResolvedToken {
  token: string;
  source: TokenSource;
  username?: string;
  via?: TokenVia;
}
export interface ProfileRow {
  host: string;
  name: string;
  username?: string;
}

export const DEFAULT_PROFILE = "default";
export const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

interface HostEntry {
  token?: unknown;
  username?: unknown;
  via?: unknown;
  profiles?: unknown;
  [key: string]: unknown;
}

interface Credentials {
  hosts: Record<string, HostEntry>;
  [key: string]: unknown;
}

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readCredentials(env: NodeJS.ProcessEnv): Credentials {
  const file = credentialsPath(env);
  if (!existsSync(file)) return { hosts: {} };
  try {
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isObject(data)) return { hosts: {} };
    return { ...data, hosts: isObject(data.hosts) ? (data.hosts as Record<string, HostEntry>) : {} };
  } catch {
    throw new CredentialsUnreadableError(file);
  }
}

function entryOf(credentials: Credentials, host: string): HostEntry {
  const entry = Object.hasOwn(credentials.hosts, host) ? credentials.hosts[host] : undefined;
  return isObject(entry) ? entry : {};
}

function profilesOf(entry: HostEntry): Record<string, unknown> {
  return isObject(entry.profiles) ? entry.profiles : {};
}

/** A stored login is valid when its token is a non-blank string; anything else counts as absent. */
function validAccount(raw: unknown): StoredAccount | null {
  if (!isObject(raw) || typeof raw.token !== "string" || raw.token.trim() === "") return null;
  return {
    token: raw.token,
    ...(typeof raw.username === "string" ? { username: raw.username } : {}),
    ...(raw.via === "oauth" || raw.via === "token" ? { via: raw.via } : {}),
  };
}

const isDefaultSlot = (profile: string | undefined): boolean => profile === undefined || profile === DEFAULT_PROFILE;

function slotOf(entry: HostEntry, profile: string | undefined): StoredAccount | null {
  if (isDefaultSlot(profile)) return validAccount(entry);
  const profiles = profilesOf(entry);
  return Object.hasOwn(profiles, profile as string) ? validAccount(profiles[profile as string]) : null;
}

function assertProfileName(name: string): void {
  if (name !== DEFAULT_PROFILE && !PROFILE_NAME.test(name)) throw new CliError(2, `invalid profile name: ${name}`);
}

/** The profile chosen by `--profile` (wins) or `BANGER_PROFILE`; `undefined` when neither is set. */
export function selectedProfile(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const name = flag ?? env.BANGER_PROFILE?.trim();
  if (name === undefined || (flag === undefined && name === "")) return undefined;
  if (!PROFILE_NAME.test(name)) {
    const label = flag !== undefined ? "--profile" : "BANGER_PROFILE";
    throw new CliError(2, `${label} must be 1-32 characters: lower case letters, digits, - and _, starting with a letter or digit: ${name}`);
  }
  return name;
}

export class CredentialsUnreadableError extends CliError {
  constructor(readonly file: string) {
    super(2, `${file} could not be read; run banger logout to remove it, then log in again`);
    this.name = "CredentialsUnreadableError";
  }
}

/** Deletes the credentials file, for `banger logout` when it cannot be read. */
export function removeCredentials(env: NodeJS.ProcessEnv = process.env): void {
  rmSync(credentialsPath(env), { force: true });
}

function writeCredentials(credentials: Credentials, env: NodeJS.ProcessEnv): void {
  const file = credentialsPath(env);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  // Written next to the file and renamed over it, so a crash mid-write cannot leave half a file.
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

export function saveToken(
  host: string,
  token: string,
  username: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  options: { profile?: string; via?: TokenVia } = {},
): void {
  const { profile, via } = options;
  if (profile !== undefined) assertProfileName(profile);
  const credentials = readCredentials(env);
  const entry = { ...entryOf(credentials, host) };
  const account = { token, ...(username ? { username } : {}), ...(via ? { via } : {}) };
  if (isDefaultSlot(profile)) {
    delete entry.username;
    delete entry.via;
    Object.assign(entry, account);
  } else {
    entry.profiles = { ...profilesOf(entry), [profile as string]: account };
  }
  credentials.hosts[host] = entry;
  writeCredentials(credentials, env);
}

/** Forgets the login of `profile` (the default one when omitted) for `host`. Returns whether one was stored. */
export function forgetToken(host: string, env: NodeJS.ProcessEnv = process.env, profile?: string): boolean {
  const credentials = readCredentials(env);
  const entry = { ...entryOf(credentials, host) };
  if (!slotOf(entry, profile)) return false;
  if (isDefaultSlot(profile)) {
    delete entry.token;
    delete entry.username;
    delete entry.via;
  } else {
    const profiles = { ...profilesOf(entry) };
    delete profiles[profile as string];
    if (Object.keys(profiles).length === 0) delete entry.profiles;
    else entry.profiles = profiles;
  }
  const remaining = validAccount(entry) !== null || Object.values(profilesOf(entry)).some((p) => validAccount(p) !== null);
  if (remaining) credentials.hosts[host] = entry;
  else delete credentials.hosts[host];
  if (Object.keys(credentials.hosts).length === 0) rmSync(credentialsPath(env), { force: true });
  else writeCredentials(credentials, env);
  return true;
}

/**
 * The token to use, and where it came from. `profile` is the validated result of `selectedProfile`; `undefined` means
 * none was chosen. Without a profile `BANGER_TOKEN` (for CI) wins over the default login; a chosen profile together with
 * `BANGER_TOKEN` is ambiguous and stops. `BANGER_PROFILE` is read by `selectedProfile` only.
 */
export function resolveToken(host: string, profile: string | undefined, env: NodeJS.ProcessEnv = process.env): ResolvedToken | null {
  if (profile !== undefined) assertProfileName(profile);
  const fromEnv = env.BANGER_TOKEN?.trim();
  if (profile === undefined) {
    if (fromEnv) return { token: fromEnv, source: { kind: "env" } };
    const account = slotOf(entryOf(readCredentials(env), host), undefined);
    return account ? { ...account, source: { kind: "profile", name: DEFAULT_PROFILE } } : null;
  }
  if (fromEnv) {
    throw new CliError(2, `profile ${profile} is chosen and BANGER_TOKEN is set too, so it is unclear which to use; unset one of them`);
  }
  const account = slotOf(entryOf(readCredentials(env), host), profile);
  if (!account) throw new CliError(2, `profile ${profile} is not logged in to ${host}; run banger login --profile ${profile} --token <token>`);
  return { ...account, source: { kind: "profile", name: profile } };
}

/** The token for `host` from the environment's choice of profile (`BANGER_PROFILE`, `BANGER_TOKEN`). */
export function tokenFor(host: string, env: NodeJS.ProcessEnv = process.env): string | null {
  return resolveToken(host, selectedProfile(undefined, env), env)?.token ?? null;
}

export const CLIENT_ID = "banger-cli";

/** Trades an authorization code from the browser for a token (OAuth with PKCE; banger-cli is a public client). */
export async function exchangeCode(
  host: string,
  params: { code: string; verifier: string; redirectUri: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    code_verifier: params.verifier,
    redirect_uri: params.redirectUri,
    client_id: CLIENT_ID,
  });
  const response = await reach(host, () => fetchImpl(`${host}/oauth/token`, { method: "POST", body, signal: AbortSignal.timeout(API_TIMEOUT_MS) }));
  const data = (await response.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
  if (!response.ok || !data.access_token) {
    throw new ApiError(response.status, data.error ?? `http_${response.status}`, data.error_description ?? data.error ?? "the token request failed");
  }
  return data.access_token;
}

/** Revokes a token on the site. The site answers 200 whether or not it knew the token. */
export async function revokeToken(host: string, token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await reach(host, () =>
    fetchImpl(`${host}/oauth/revoke`, {
      method: "POST",
      body: new URLSearchParams({ token, client_id: CLIENT_ID }),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    }),
  );
  if (!response.ok) throw new ApiError(response.status, `http_${response.status}`, `${response.status} ${response.statusText}`.trim());
}

/** The login stored for `host` and `profile` (the default one when omitted), ignoring `BANGER_TOKEN`. */
export function storedAccount(host: string, profile: string | undefined, env: NodeJS.ProcessEnv = process.env): StoredAccount | null {
  return slotOf(entryOf(readCredentials(env), host), profile);
}

/** The token stored for `host` by `banger login`, ignoring `BANGER_TOKEN`. */
export function storedToken(host: string, env: NodeJS.ProcessEnv = process.env, profile?: string): string | null {
  return storedAccount(host, profile, env)?.token ?? null;
}

/** Every stored token, for every host and profile (banger feedback looks for all of them in a draft). */
export function allStoredTokens(env: NodeJS.ProcessEnv = process.env): string[] {
  const tokens: string[] = [];
  for (const entry of Object.values(readCredentials(env).hosts)) {
    if (!isObject(entry)) continue;
    for (const raw of [entry, ...Object.values(profilesOf(entry))]) {
      const token = isObject(raw) && typeof raw.token === "string" ? raw.token.trim() : "";
      if (token !== "") tokens.push(token);
    }
  }
  return tokens;
}

/** The banger.page username stored for `host` by `banger login`, ignoring `BANGER_TOKEN`. */
export function storedUsername(host: string, env: NodeJS.ProcessEnv = process.env, profile?: string): string | null {
  return storedAccount(host, profile, env)?.username ?? null;
}

/** Every saved login: the default one as `default`, then the named ones by name. Never returns a token. */
export function listProfiles(env: NodeJS.ProcessEnv = process.env): ProfileRow[] {
  const rows: ProfileRow[] = [];
  for (const [host, entry] of Object.entries(readCredentials(env).hosts)) {
    if (!isObject(entry)) continue;
    const row = (name: string, account: StoredAccount): ProfileRow => ({ host, name, ...(account.username ? { username: account.username } : {}) });
    const base = validAccount(entry);
    if (base) rows.push(row(DEFAULT_PROFILE, base));
    const profiles = profilesOf(entry);
    for (const name of Object.keys(profiles).sort()) {
      if (name === DEFAULT_PROFILE || !PROFILE_NAME.test(name)) continue;
      const account = validAccount(profiles[name]);
      if (account) rows.push(row(name, account));
    }
  }
  return rows;
}

/** Whether another login on `host` holds the same token string as `profile`; revoking it would break that one too. */
export function tokenHeldElsewhere(host: string, profile: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const entry = entryOf(readCredentials(env), host);
  const own = slotOf(entry, profile)?.token.trim();
  if (!own) return false;
  const profiles = profilesOf(entry);
  const others: unknown[] = Object.entries(profiles)
    .filter(([name]) => isDefaultSlot(profile) || name !== profile)
    .map(([, raw]) => raw);
  if (!isDefaultSlot(profile)) others.push(entry);
  return others.some((raw) => validAccount(raw)?.token.trim() === own);
}

/** A dead network would otherwise leave publish, login and the presenter status waiting forever. */
const API_TIMEOUT_MS = 60_000;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface UploadFile {
  path: string;
  sha256: string;
  size: number;
}

export interface UploadPlan {
  upload_id: string;
  expires_at?: string;
  /** Only the files banger.page does not have yet; each is sent to its `url`. */
  uploads: { path: string; sha256: string; method?: string; url: string }[];
}

export interface DeckResult {
  url: string;
  slug: string;
  version?: number;
  runtime_version?: string;
  direct_url?: string;
}

export interface Me {
  username: string;
  display_name?: string;
  plan?: string;
  avatar_url?: string | null;
}

export interface DeckInfo {
  slug: string;
  url: string;
  visibility: string;
  status: string;
  version?: number;
  current_version?: number | null;
}

/** The banger.page HTTP API (`/api/v1`). Its shape is defined by the platform; this is only the caller. */
export class PlatformClient {
  constructor(
    readonly host: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  me(): Promise<Me> {
    return this.call<Me>("GET", "/api/v1/me");
  }

  deck(slug: string): Promise<DeckInfo> {
    return this.call<DeckInfo>("GET", `/api/v1/decks/${encodeURIComponent(slug)}`);
  }

  beginUpload(files: UploadFile[]): Promise<UploadPlan> {
    return this.call<UploadPlan>("POST", "/api/v1/uploads", { files });
  }

  async putBlob(url: string, body: Uint8Array, method = "PUT"): Promise<void> {
    // A large file gets longer than an API call: at least 50 KB/s on top of the usual limit.
    const timeoutMs = API_TIMEOUT_MS + Math.ceil(body.byteLength / 50_000) * 1000;
    const response = await reach(new URL(url).host, () =>
      this.fetchImpl(url, { method, body: body as BodyInit, signal: AbortSignal.timeout(timeoutMs) }),
    );
    if (!response.ok) throw await apiError(response);
  }

  publish(body: { upload_id: string; slug?: string; title?: string; visibility?: string; strict?: boolean; idempotency_key: string }): Promise<DeckResult> {
    return this.call<DeckResult>("POST", "/api/v1/decks", body);
  }

  update(slug: string, body: { upload_id: string; title?: string; visibility?: string; strict?: boolean; idempotency_key: string }): Promise<DeckResult> {
    return this.call<DeckResult>("PUT", `/api/v1/decks/${encodeURIComponent(slug)}`, body);
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.host}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
    } catch (error) {
      throw new ApiError(0, "network", `could not reach ${this.host}: ${(error as Error).message}`);
    }
    if (!response.ok) throw await apiError(response);
    try {
      return (await response.json()) as T;
    } catch (error) {
      throw new ApiError(response.status, "invalid_response", `${this.host} sent a response that is not JSON: ${(error as Error).message}`);
    }
  }
}

/** Runs a request, turning a network failure or a timeout into `ApiError(0, "network")`. */
async function reach(host: string, request: () => Promise<Response>): Promise<Response> {
  try {
    return await request();
  } catch (error) {
    throw new ApiError(0, "network", `could not reach ${host}: ${(error as Error).message}`);
  }
}

async function apiError(response: Response): Promise<ApiError> {
  let code = `http_${response.status}`;
  let message = `${response.status} ${response.statusText}`.trim();
  try {
    const data = (await response.json()) as { error?: { code?: string; message?: string } };
    if (data.error?.code) code = data.error.code;
    if (data.error?.message) message = data.error.message;
  } catch {
    // Not JSON: keep the status line.
  }
  return new ApiError(response.status, code, message);
}
