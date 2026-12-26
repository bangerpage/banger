import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, type Stats } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parseArgsStrict } from "../args.js";
import { CliError, cannotWrite, errnoCode, printable } from "../errors.js";
import {
  ApiError,
  DEFAULT_PROFILE,
  findHostKey,
  PlatformClient,
  platformHost,
  resolveToken,
  selectedProfile,
  type DeckResult,
  type ResolvedToken,
  type UploadFile,
} from "../platform/client.js";
import { withFileLock, writeFileAtomic } from "../platform/safe-write.js";
import { isObject, nonEmpty, positiveInt } from "../platform/shapes.js";
import {
  isDeckPdf,
  isPrivateName,
  mentionedPaths,
  readIgnoreRules,
  selectFile,
  type LeftOutReason,
  type TextSource,
} from "../publish-set.js";
import { checkDeck, type CheckResult } from "./check.js";

const USAGE =
  "usage: banger publish [dir] [--slug <slug>] [--title <title>] [--visibility public|unlisted] [--strict] [--skip-check] [--dry-run] [--profile <name>] [--update] [--base-version <n>]";

export const LIMITS = { html: 2 * 1024 * 1024, file: 10 * 1024 * 1024, total: 50 * 1024 * 1024, files: 200, path: 512 };

/** What banger.page accepts as a slug: 1 to 64 lower case letters, digits and hyphens, starting and ending with a letter or digit. */
export const PUBLISH_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** Slugs banger.page keeps for its own routes. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set(["embed", "og", "v", "versions", "comments", "edit", "settings"]);

/** Why banger.page would not take `slug`, or `undefined` when it would. */
export function slugProblem(slug: string): string | undefined {
  if (!PUBLISH_SLUG.test(slug)) return "must be 1 to 64 lower case letters, digits and hyphens, starting and ending with a letter or digit";
  if (RESERVED_SLUGS.has(slug)) return "is reserved by banger.page";
  return undefined;
}

export interface ListedFile {
  path: string;
  abs: string;
  size: number;
}

export interface LeftOutFile {
  path: string;
  reason: LeftOutReason;
}

export interface DeckListing {
  files: ListedFile[];
  skipped: string[];
  leftOut: LeftOutFile[];
}

/** A file read once; `sha256`, `size` and what is sent all come from `body`. */
export interface DeckFile extends UploadFile {
  abs: string;
  body: Buffer;
}

export interface PublishBodyInput {
  uploadId: string;
  idempotencyKey: string;
  strict: boolean;
  title?: string;
  visibility?: string;
}

export type CreateBody = Parameters<PlatformClient["publish"]>[0];
export type UpdateBody = Parameters<PlatformClient["update"]>[1];

// banger.page reads a missing `strict` as false, and the platform's frozen request examples carry `strict` only when it is true.
function commonBody(input: PublishBodyInput) {
  return {
    upload_id: input.uploadId,
    idempotency_key: input.idempotencyKey,
    ...(input.strict ? { strict: true } : {}),
    ...(input.title ? { title: input.title } : {}),
    ...(input.visibility ? { visibility: input.visibility } : {}),
  };
}

export function buildCreateBody(input: PublishBodyInput & { slug?: string }): CreateBody {
  return { ...commonBody(input), ...(input.slug ? { slug: input.slug } : {}) };
}

export function buildUpdateBody(input: PublishBodyInput & { baseVersion?: number }): UpdateBody {
  return { ...commonBody(input), ...(input.baseVersion !== undefined ? { base_version: input.baseVersion } : {}) };
}

export function uploadManifest(files: readonly DeckFile[]): UploadFile[] {
  return files.map(({ path, sha256, size }) => ({ path, sha256, size }));
}

export interface PublishDeps {
  check?: (file: string) => Promise<CheckResult>;
  readFile?: (abs: string) => Buffer;
}

/** The files `banger publish` would send from `dir`, and the ones it leaves out. Only stats files; reads none of their content. */
export function listDeck(dir: string): DeckListing {
  const root = resolve(dir);
  const indexPath = join(root, "index.html");
  if (!existsSync(indexPath)) throw new CliError(2, `no index.html in ${root}`);
  const rules = readIgnoreRules(root);
  const files: ListedFile[] = [];
  const skipped: string[] = [];
  const leftOut: LeftOutFile[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (isPrivateName(entry.name)) continue;
      const abs = join(current, entry.name);
      const path = relative(root, abs).split(sep).join("/");
      if (entry.isDirectory()) {
        walk(abs);
        continue;
      }
      // A symbolic link is left out like a file type banger.page does not take, and listed so it is not lost silently.
      const selection = selectFile(path, entry, rules);
      if (selection.kind === "skip") skipped.push(path);
      else if (selection.kind === "leave-out") leftOut.push({ path, reason: selection.reason });
      else files.push({ abs, path, size: lstatSync(abs).size });
    }
  };
  walk(root);
  if (!files.some((f) => f.path === "index.html")) {
    const reason = leftOut.find((f) => f.path === "index.html")?.reason;
    if (reason?.kind === "rule") throw new CliError(2, `.bangerignore line ${reason.line} leaves out index.html: ${reason.pattern}`);
    throw new CliError(2, `index.html in ${root} is not a regular file`);
  }
  return { files, skipped, leftOut };
}

/** Reads each listed file once and fixes its bytes; everything sent afterwards comes from these buffers. */
export function readDeck(files: readonly ListedFile[], readFile: (abs: string) => Buffer = readFileSync): DeckFile[] {
  return files.map((f) => {
    let body: Buffer;
    try {
      body = readFile(f.abs);
    } catch (error) {
      throw new CliError(1, `${f.path} could not be read (${errnoCode(error)})`);
    }
    if (body.length !== f.size) throw new CliError(1, `${f.path} changed while it was being read; run banger publish again`);
    return { path: f.path, abs: f.abs, size: body.length, sha256: createHash("sha256").update(body).digest("hex"), body };
  });
}

/** Stops when the deck on disk is no longer the set that was read and fixed, byte for byte. */
export function verifyUnchanged(dir: string, files: readonly DeckFile[], readFile: (abs: string) => Buffer = readFileSync): void {
  const changed: string[] = [];
  let current: DeckListing | undefined;
  try {
    current = listDeck(dir);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    changed.push(error.message.startsWith(".bangerignore") ? ".bangerignore" : "index.html");
  }
  if (current) {
    const fixed = new Set(files.map((f) => f.path));
    const now = new Set(current.files.map((f) => f.path));
    for (const f of current.files) if (!fixed.has(f.path)) changed.push(f.path);
    for (const f of files) {
      if (!now.has(f.path)) {
        changed.push(f.path);
        continue;
      }
      try {
        if (!readFile(f.abs).equals(f.body)) changed.push(f.path);
      } catch {
        changed.push(f.path);
      }
    }
  }
  if (changed.length === 0) return;
  const shown = changed.slice(0, 5).join(", ");
  const more = changed.length > 5 ? ` and ${changed.length - 5} more` : "";
  throw new CliError(1, `${shown}${more} changed while the deck was being checked; nothing was sent. Run banger publish again.`);
}

/** Problems with the limits banger.page enforces, so a publish fails here instead of after the upload. */
export function limitProblems(files: readonly { path: string; size: number }[]): string[] {
  const problems: string[] = [];
  if (files.length > LIMITS.files) problems.push(`${files.length} files; at most ${LIMITS.files} can be published`);
  for (const f of files) {
    const shown = f.path.length > 80 ? `${f.path.slice(0, 77)}...` : f.path;
    if (f.path.length > LIMITS.path) problems.push(`${shown} has a path of ${f.path.length} characters; at most ${LIMITS.path} are allowed`);
    if (f.path.includes("\\")) problems.push(`${shown} has a backslash in its path; banger.page does not take it`);
    const limit = f.path === "index.html" ? LIMITS.html : LIMITS.file;
    if (f.size > limit) problems.push(`${f.path} is ${formatSize(f.size)}; the limit is ${formatSize(limit)}`);
  }
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (total > LIMITS.total) problems.push(`the files add up to ${formatSize(total)}; the limit is ${formatSize(LIMITS.total)}`);
  return problems;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** A slug from a directory name: lower case letters, digits and single hyphens. Idempotent, so a generated slug can be given back to `--slug`. */
export function slugFrom(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
}

interface DeckEntry {
  slug?: unknown;
  url?: unknown;
  accounts?: unknown;
  [key: string]: unknown;
}

interface DeckState {
  decks: Record<string, DeckEntry>;
  [key: string]: unknown;
}

export function statePath(dir: string): string {
  return join(resolve(dir), ".banger", "deck.json");
}

/** What is at `path`, without following a link; `undefined` when there is nothing. */
function ownEntry(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (errnoCode(error) === "ENOENT" || errnoCode(error) === "ENOTDIR") return undefined;
    throw new CliError(2, `${path} could not be read (${errnoCode(error)})`);
  }
}

/**
 * Stops on a `.banger` that is a link. The deck's folder may come from someone else, and a link there or at `deck.json`
 * could copy a file such as the saved login into it. A plain file in its place only makes saving the record fail.
 */
function checkStateFolder(folder: string): void {
  if (ownEntry(folder)?.isSymbolicLink()) throw new CliError(2, `${folder} is a symbolic link; delete it`);
}

export function readState(dir: string): DeckState {
  const file = statePath(dir);
  checkStateFolder(dirname(file));
  const entry = ownEntry(file);
  if (!entry) return { decks: {} };
  if (!entry.isFile()) throw new CliError(2, `${file} is not a regular file; delete it`);
  try {
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isObject(data)) throw new Error("the top level is not an object");
    return { ...data, decks: isObject(data.decks) ? (data.decks as Record<string, DeckEntry>) : {} };
  } catch {
    throw new CliError(2, `${file} could not be read; fix or delete it`);
  }
}

function writeState(dir: string, state: DeckState): void {
  writeFileAtomic(statePath(dir), `${JSON.stringify(state, null, 2)}\n`, 0o600);
}

/** Reads, changes and writes the record file while `deck.json.lock` is held; `change` returns whether the file is to be written. */
function updateState(dir: string, change: (state: DeckState) => boolean): void {
  const folder = join(resolve(dir), ".banger");
  checkStateFolder(folder);
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw cannotWrite(folder, error);
  }
  withFileLock(statePath(dir), () => {
    const state = readState(dir);
    if (change(state)) writeState(dir, state);
  });
}

/** The account that owns a deck record: the first path element of its url (`https://<host>/<owner>/<slug>`). */
export function deckOwner(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    return new URL(url).pathname.split("/").find((part) => part !== "") || undefined;
  } catch {
    return undefined;
  }
}

/** The `decks` entry of `host`, found under whichever spelling of the host this directory's record was saved with. */
export function recordedEntry(state: DeckState, host: string, env: NodeJS.ProcessEnv = process.env): DeckEntry | undefined {
  const key = findHostKey(Object.keys(state.decks), host, env);
  const entry = key !== undefined && Object.hasOwn(state.decks, key) ? state.decks[key] : undefined;
  return isObject(entry) ? entry : undefined;
}

/** The record of the deck `account` published from this directory, or `undefined`. A record of another account is never returned. */
export function knownDeck(
  state: DeckState,
  host: string,
  account: string,
  env: NodeJS.ProcessEnv = process.env,
): { slug: string; url?: string; id?: string; version?: number } | undefined {
  const entry = recordedEntry(state, host, env);
  if (!entry) return undefined;
  if (isObject(entry.accounts) && Object.hasOwn(entry.accounts, account)) {
    const record = entry.accounts[account];
    if (isObject(record) && typeof record.slug === "string") {
      const id = nonEmpty(record.id);
      const version = positiveInt(record.version);
      return {
        slug: record.slug,
        ...(typeof record.url === "string" ? { url: record.url } : {}),
        ...(id !== undefined ? { id } : {}),
        ...(version !== undefined ? { version } : {}),
      };
    }
  }
  if (typeof entry.slug === "string" && typeof entry.url === "string" && deckOwner(entry.url) === account) return { slug: entry.slug, url: entry.url };
  return undefined;
}

/**
 * Records a published deck for `account`. The file is read again under the lock, so a record another publish wrote
 * during the upload is kept; only this account's record (and the older `decks[host]` fields when it owns them) changes.
 * `options.pending` drops the retry key of that publish in the same write, when the stored key is still the one that was sent.
 */
export function rememberDeck(
  dir: string,
  host: string,
  account: string,
  record: { slug: string; url?: unknown; clearUrl?: boolean; id?: string; version?: number },
  options: { pending?: { id: string; key: string }; env?: NodeJS.ProcessEnv } = {},
): void {
  const env = options.env ?? process.env;
  updateState(dir, (state) => {
    const hostKey = findHostKey(Object.keys(state.decks), host, env) ?? host;
    const entry = recordedEntry(state, host, env);
    const accounts = isObject(entry?.accounts) ? entry.accounts : {};
    const previous = Object.hasOwn(accounts, account) ? accounts[account] : undefined;
    // A record of another slug is another deck's: its link and id are not carried over to this one.
    const sameDeck = isObject(previous) && previous.slug === record.slug;
    const url =
      typeof record.url === "string"
        ? record.url
        : record.clearUrl === true
          ? undefined
          : sameDeck && typeof previous.url === "string"
            ? previous.url
            : undefined;
    const id = nonEmpty(record.id) ?? (sameDeck ? nonEmpty(previous.id) : undefined);
    const version = positiveInt(record.version);
    const mine = { slug: record.slug, ...(url ? { url } : {}), ...(id !== undefined ? { id } : {}), ...(version !== undefined ? { version } : {}) };
    const next: DeckEntry = {
      ...entry,
      accounts: Object.fromEntries([...Object.entries(accounts).filter(([name]) => name !== account), [account, mine]]),
    };
    if (typeof record.url === "string" && (!entry || deckOwner(entry.url) === account)) {
      next.slug = record.slug;
      next.url = record.url;
    } else if (record.clearUrl === true && entry && typeof entry.url === "string" && deckOwner(entry.url) === account) {
      delete next.url;
    }
    state.decks[hostKey] = next;
    const { pending } = options;
    if (pending && isObject(state.pending) && isObject(state.pending[pending.id]) && (state.pending[pending.id] as Record<string, unknown>).key === pending.key) {
      const rest = Object.fromEntries(Object.entries(state.pending).filter(([id]) => id !== pending.id));
      if (Object.keys(rest).length === 0) delete state.pending;
      else state.pending = rest;
    }
    return true;
  });
}

/** Drops the record of `account` that points at `slug`, for a deck that no longer exists. Returns whether one was removed. */
function forgetDeck(dir: string, host: string, account: string, slug: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!existsSync(statePath(dir))) return false;
  let removed = false;
  updateState(dir, (state) => {
    const entry = recordedEntry(state, host, env);
    if (!entry) return false;
    const hostKey = findHostKey(Object.keys(state.decks), host, env) as string;
    const next: DeckEntry = { ...entry };
    if (isObject(entry.accounts) && Object.hasOwn(entry.accounts, account)) {
      const record = entry.accounts[account];
      if (isObject(record) && record.slug === slug) {
        const rest = Object.fromEntries(Object.entries(entry.accounts).filter(([name]) => name !== account));
        if (Object.keys(rest).length === 0) delete next.accounts;
        else next.accounts = rest;
        removed = true;
      }
    }
    if (entry.slug === slug && deckOwner(entry.url) === account) {
      delete next.slug;
      delete next.url;
      removed = true;
    }
    if (!removed) return false;
    if (Object.keys(next).length === 0) delete state.decks[hostKey];
    else state.decks[hostKey] = next;
    return true;
  });
  return removed;
}

/** How long a retry key stays usable. The site never expires keys, so an old one could bring back a result behind someone else's newer version. */
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

/** What one publish intends, apart from its content: the account's deck on the host. Create or update does not matter; the site's key is per deck. */
export const pendingId = (host: string, account: string, slug: string): string => JSON.stringify([host, account, slug]);

/**
 * Identifies what is sent: the files (path and hash, by path), the title, the visibility, --strict and the version the
 * update builds on. `base_version` is left out when there is none, so a key saved before it existed still matches.
 */
export function intentDigest(
  files: readonly { path: string; sha256: string }[],
  options: { title?: string; visibility?: string; strict: boolean; base_version?: number },
): string {
  const sorted = files.map((f): [string, string] => [f.path, f.sha256]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const text = JSON.stringify({
    files: sorted,
    title: options.title ?? null,
    visibility: options.visibility ?? null,
    strict: options.strict,
    ...(options.base_version !== undefined ? { base_version: options.base_version } : {}),
  });
  return createHash("sha256").update(text).digest("hex");
}

/** Whether a saved retry key is well formed and still within its day. */
function livePending(item: unknown, now: number): boolean {
  return isObject(item) && typeof item.key === "string" && item.key !== "" && typeof item.at === "number" && item.at <= now && now - item.at <= PENDING_TTL_MS;
}

/** Whether a live retry key is saved for `id` with this `digest`: the same content was sent before and its answer may have been lost. Reads only. */
function holdsPending(state: DeckState, id: string, digest: string, now: number): boolean {
  if (!isObject(state.pending) || !Object.hasOwn(state.pending, id)) return false;
  const item = state.pending[id];
  return livePending(item, now) && (item as Record<string, unknown>).digest === digest;
}

/** Drops the retry key of `id` when the saved one is still `key`. */
export function dropPending(dir: string, id: string, key: string): void {
  updateState(dir, (state) => {
    if (!isObject(state.pending) || !Object.hasOwn(state.pending, id)) return false;
    const item = state.pending[id];
    if (!isObject(item) || item.key !== key) return false;
    const rest = Object.fromEntries(Object.entries(state.pending).filter(([name]) => name !== id));
    if (Object.keys(rest).length === 0) delete state.pending;
    else state.pending = rest;
    return true;
  });
}

/**
 * The version an update to a deck with editors builds on: the one this directory last published, when nobody has
 * published since (it is the deck's current version), or when the same update was already sent and its answer lost.
 */
export function pickBaseVersion(current: number | undefined, recorded: number | undefined, resumes: () => boolean): number | undefined {
  if (current === undefined || recorded === undefined) return undefined;
  if (recorded === current) return recorded;
  return resumes() ? recorded : undefined;
}

/** What `GET /api/v1/decks/<slug>` says, or `undefined` when it cannot be read; the answer only guides, the site's 409 is what protects. */
async function peekDeck(client: PlatformClient, slug: string): Promise<unknown> {
  try {
    return await client.deck(slug);
  } catch (error) {
    if (error instanceof ApiError) return undefined;
    throw error;
  }
}

/**
 * The idempotency key to send for the intent `id`: the one saved by an earlier run of the same content within a day (so a
 * lost answer is picked up again), else a new one, saved before anything is sent. Entries past their day are dropped here.
 */
function reservePendingKey(dir: string, id: string, digest: string, now: number): string {
  let key = "";
  updateState(dir, (state) => {
    const table = isObject(state.pending) ? state.pending : {};
    const live = Object.fromEntries(Object.entries(table).filter(([, item]) => livePending(item, now)));
    const held = Object.hasOwn(live, id) ? (live[id] as Record<string, unknown>) : undefined;
    if (held && held.digest === digest) {
      key = held.key as string;
      return false;
    }
    key = randomUUID();
    state.pending = { ...live, [id]: { key, digest, at: now } };
    return true;
  });
  return key;
}

/** What the first output line says, and how a failure names the account that was used. */
function publishTarget(host: string, target: ResolvedToken | null): { line: string; account: (name: string) => string } {
  const named = (name: string) => (target?.source.kind === "profile" ? `@${name} (profile ${target.source.name})` : `@${name} (BANGER_TOKEN)`);
  if (!target) return { line: `not logged in to ${host}`, account: named };
  if (target.source.kind === "env") {
    return { line: `publishing to ${host} with BANGER_TOKEN (account not checked; run banger whoami)`, account: named };
  }
  const profile = target.source.name;
  return {
    line: target.username
      ? `publishing to ${host} as @${target.username} (profile ${profile})`
      : `publishing to ${host} (profile ${profile}; account name was not saved, run banger whoami)`,
    account: named,
  };
}

const PATHS_SHOWN = 20;
const pathList = (paths: readonly string[]) =>
  paths.length > PATHS_SHOWN ? `${paths.slice(0, PATHS_SHOWN).join(", ")} and ${paths.length - PATHS_SHOWN} more` : paths.join(", ");

/** Why files are not sent, grouped by reason. */
function writeLeftOut(listing: DeckListing): void {
  const generated = listing.leftOut.filter((f) => f.reason.kind === "generated").map((f) => f.path);
  if (generated.length > 0) process.stderr.write(printable(`not sent (generated by banger snap): ${pathList(generated)}\n`));
  const byRule = new Map<number, { pattern: string; paths: string[] }>();
  for (const { path, reason } of listing.leftOut) {
    if (reason.kind !== "rule") continue;
    const group = byRule.get(reason.line) ?? { pattern: reason.pattern, paths: [] };
    group.paths.push(path);
    byRule.set(reason.line, group);
  }
  for (const [line, { pattern, paths }] of [...byRule].sort((a, b) => a[0] - b[0])) {
    process.stderr.write(printable(`not sent (.bangerignore line ${line}: ${pattern}): ${pathList(paths)}\n`));
  }
  if (listing.skipped.length > 0) process.stderr.write(printable(`not sent (symbolic links, and files banger.page does not take): ${pathList(listing.skipped)}\n`));
}

/** Advice from names only: it never changes what is sent. */
function writeMentions(files: readonly DeckFile[], leftOut: readonly LeftOutFile[]): void {
  const sources: TextSource[] = files
    .filter((f) => /\.(html|css|m?js|json)$/i.test(f.path))
    .map((f) => ({ path: f.path, text: f.body.toString("utf8") }));
  const sendable = files.map((f) => f.path).filter((path) => path !== "index.html" && !isDeckPdf(path));
  const named = mentionedPaths(sources, [...sendable, ...leftOut.map((f) => f.path)]);
  const unnamed = sendable.filter((path) => !named.has(path));
  if (unnamed.length > 0) process.stderr.write(printable(`sent, but nothing in the deck mentions: ${pathList(unnamed)} (add them to .bangerignore to leave them out)\n`));
  const used = leftOut.map((f) => f.path).filter((path) => named.has(path));
  if (used.length > 0) process.stderr.write(printable(`warning: not sent, but the deck mentions: ${pathList(used)} (a "!" rule in .bangerignore sends them)\n`));
}

export async function runPublish(argv: string[], fetchImpl: typeof fetch = fetch, deps: PublishDeps = {}): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const { values, positionals } = parseArgsStrict(argv, {
    slug: { type: "string" },
    title: { type: "string" },
    visibility: { type: "string" },
    strict: { type: "boolean" },
    "skip-check": { type: "boolean" },
    "dry-run": { type: "boolean" },
    profile: { type: "string" },
    update: { type: "boolean" },
    "base-version": { type: "string" },
  });
  if (positionals.length > 1) throw new CliError(2, USAGE);
  const dir = positionals[0] ?? ".";
  if (values.visibility !== undefined && values.visibility !== "public" && values.visibility !== "unlisted") {
    throw new CliError(2, `--visibility must be public or unlisted\n${USAGE}`);
  }
  if (values.slug !== undefined) {
    const problem = slugProblem(values.slug);
    if (problem) throw new CliError(2, `--slug ${problem}: ${values.slug}`);
  }
  let explicitBase: number | undefined;
  if (values["base-version"] !== undefined) {
    const text = values["base-version"];
    explicitBase = /^[1-9][0-9]*$/.test(text) ? Number(text) : undefined;
    if (explicitBase === undefined || !Number.isSafeInteger(explicitBase)) {
      throw new CliError(2, `--base-version must be a positive integer: ${text}\n${USAGE}`);
    }
  }

  const host = platformHost();
  const target = resolveToken(host, selectedProfile(values.profile));
  if (!target && !values["dry-run"]) throw new CliError(2, `not logged in to ${host}; run banger login --token <token>`);
  const { line, account: describe } = publishTarget(host, target);
  process.stdout.write(printable(`${line}\n`));

  const listing = listDeck(dir);
  const total = listing.files.reduce((sum, f) => sum + f.size, 0);
  for (const f of listing.files) process.stdout.write(printable(`  ${f.path}  ${formatSize(f.size)}\n`));
  process.stdout.write(`${listing.files.length} files, ${formatSize(total)}\n`);
  writeLeftOut(listing);
  // Sizes are from stat, so a deck over a limit fails before any file is read.
  const problems = limitProblems(listing.files);
  if (problems.length > 0) throw new CliError(1, problems.join("\n"));

  const files = readDeck(listing.files, deps.readFile);
  writeMentions(files, listing.leftOut);

  if (!values["skip-check"]) {
    const result = await (deps.check ?? checkDeck)(join(resolve(dir), "index.html"));
    for (const warning of result.warnings) process.stderr.write(printable(`warning: ${warning}\n`));
    for (const failure of result.failed) process.stderr.write(printable(`failed: ${failure}\n`));
    if (result.failed.length > 0 || (values.strict && result.warnings.length > 0)) {
      throw new CliError(1, "banger check found problems; fix them, or pass --skip-check to publish anyway");
    }
    // checkDeck serves the files on disk, so what it checked is only what was read if the disk still matches.
    verifyUnchanged(dir, files, deps.readFile);
  }
  if (values["dry-run"] || !target) return 0;

  const client = new PlatformClient(host, target.token, fetchImpl);
  const derived = slugFrom(basename(resolve(dir)));
  const derivedReserved = RESERVED_SLUGS.has(derived);
  const dirSlug = derived === "" || derivedReserved ? undefined : derived;
  const createSlug = values.slug ?? dirSlug;
  const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const profileFlag = target.source.kind === "profile" && target.source.name !== DEFAULT_PROFILE ? ` --profile ${target.source.name}` : "";
  let account: string | undefined;
  let meId: string | undefined;
  let baseVersion = explicitBase;
  let knownFrom = "";
  let updating = false;
  let updateSlug = "";
  let sending = false;
  let keySaved = false;
  let slug: string | undefined;

  let result: DeckResult;
  let sentKey = "";
  let sentId: string | undefined;
  try {
    // Which account this is decides update or create, so it is asked every time, before anything is sent: it also finds a bad token early.
    const me = await client.me();
    const username = me.username;
    account = username;
    meId = nonEmpty(me.id);
    knownFrom = account;
    const state = readState(dir);
    let known = knownDeck(state, host, account);
    const saved = target.username;
    const renamed = saved !== undefined && saved !== account;
    if (renamed && !known) {
      // The record made under the old name still points at this directory's deck; reading it does not write under the old name.
      const old = knownDeck(state, host, saved);
      if (old) {
        known = old;
        knownFrom = saved;
      }
    }
    if (known?.id !== undefined && meId !== undefined && known.id !== meId) {
      process.stderr.write(
        printable(`warning: the record of "${known.slug}" in ${statePath(dir)} was made by another account that had the name @${account} (its id differs); it is not used\n`),
      );
      known = undefined;
      knownFrom = account;
    }
    if (values.update) {
      updating = true;
      const found = values.slug ?? known?.slug ?? dirSlug;
      if (!found) {
        throw new CliError(
          2,
          derivedReserved
            ? `--update needs --slug: the directory name gives "${derived}", which is reserved by banger.page`
            : "--update needs --slug: the directory name gives no slug",
        );
      }
      updateSlug = found;
    } else if (known !== undefined && (values.slug === undefined || values.slug === known.slug)) {
      updating = true;
      updateSlug = known.slug;
    }
    if (renamed) {
      const profileName = target.source.kind === "profile" ? target.source.name : DEFAULT_PROFILE;
      const head = `warning: ${profileName} was saved as @${saved}; ${host} says @${account} now;`;
      if (knownFrom !== account && updating && known && updateSlug === known.slug) {
        process.stderr.write(
          printable(`${head} continuing the deck "${known.slug}" recorded under @${saved}; this publish is recorded under @${account}; to save the new name, run banger logout and banger login\n`),
        );
      } else {
        knownFrom = account;
        process.stderr.write(
          printable(`${head} this publish is recorded under @${account}; to update a deck made under @${saved}, run banger publish --update --slug <slug>; to save the new name, run banger logout and banger login\n`),
        );
      }
    }

    if (!updating && explicitBase !== undefined) throw new CliError(2, "--base-version is for updating a deck; this run would create one");
    const strict = values.strict === true;
    const digestFor = (base?: number) => intentDigest(files, { title: values.title || undefined, visibility: values.visibility, strict, base_version: base });
    if (updating && baseVersion === undefined) {
      const info = await peekDeck(client, updateSlug);
      if (isObject(info) && info.base_version_required === true) {
        const current = positiveInt(info.current_version);
        const recorded = known?.slug === updateSlug ? known.version : undefined;
        baseVersion = pickBaseVersion(current, recorded, () => holdsPending(state, pendingId(host, username, updateSlug), digestFor(recorded), Date.now()));
        if (baseVersion === undefined) {
          const head = `${host}: the deck "${updateSlug}" has editors,`;
          if (current === undefined) {
            throw new CliError(1, `${head} and ${host} did not say which version is current. Look at it on ${host}, then run again with --base-version <n>`);
          }
          const tail = `Look at it on ${host}; to publish over it, run again with --base-version ${current}`;
          if (recorded === undefined) {
            throw new CliError(
              1,
              `${head} so an update must say which version it builds on. This directory has no record of the version you last published, and the deck is at version ${current} now. ${tail}`,
            );
          }
          throw new CliError(
            1,
            `${host}: someone published the deck "${updateSlug}" after you: this directory last published version ${recorded}, and the deck is at version ${current} now. ${tail}`,
          );
        }
      }
    }

    const plan = await client.beginUpload(uploadManifest(files));
    const byPath = new Map(files.map((f) => [f.path, f]));
    // The whole plan is checked before the first PUT, so a plan that does not match what was offered sends nothing.
    const blobs = plan.uploads.map((blob) => {
      const file = byPath.get(blob.path);
      if (!file) throw new CliError(1, `${host} asked for a file that was not offered (${blob.path})`);
      if (blob.sha256 !== file.sha256) throw new CliError(1, `${host} asked for ${blob.path} with a different hash than the one offered`);
      return { blob, file };
    });
    for (const { blob, file } of blobs) await client.putBlob(blob.url, file.body, typeof blob.method === "string" ? blob.method : undefined);
    const kept = files.length - plan.uploads.length;
    process.stdout.write(
      printable(kept === 0 ? `sent ${files.length} files\n` : `sent ${plan.uploads.length} of ${files.length} files (${kept} already on ${host})\n`),
    );
    slug = updating ? updateSlug : createSlug;
    let idempotency_key: string;
    if (slug === undefined) {
      // Without a slug the site cannot match a resent key to a deck, so a key kept here would not help.
      idempotency_key = randomUUID();
    } else {
      sentId = pendingId(host, account, slug);
      try {
        idempotency_key = reservePendingKey(dir, sentId, digestFor(baseVersion), Date.now());
        keySaved = true;
      } catch (error) {
        idempotency_key = randomUUID();
        process.stderr.write(
          printable(`warning: could not save the retry key in ${statePath(dir)} (${errorText(error)}); if the connection drops, check ${host} before running this again\n`),
        );
      }
    }
    sentKey = idempotency_key;
    sending = true;
    if (updating) {
      result = await client.update(
        updateSlug,
        buildUpdateBody({ uploadId: plan.upload_id, idempotencyKey: idempotency_key, strict, title: values.title, visibility: values.visibility, baseVersion }),
      );
    } else {
      result = await client.publish(
        buildCreateBody({ uploadId: plan.upload_id, idempotencyKey: idempotency_key, strict, slug: createSlug, title: values.title, visibility: values.visibility }),
      );
    }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 401) {
      if (target.source.kind === "env") throw new CliError(2, `${host} did not accept BANGER_TOKEN`);
      const name = target.source.name;
      if (name === DEFAULT_PROFILE) throw new CliError(2, `${host} did not accept the token; run banger login --token <token> again`);
      throw new CliError(2, `${host} did not accept the token of profile ${name}; run banger login --profile ${name} --token <token> again`);
    }
    if (error.code === "slug_taken") {
      if (!createSlug || !account) throw new CliError(1, `${error.message}\npick another slug with --slug`);
      throw new CliError(
        1,
        `${error.message}\n@${account} already has a deck "${createSlug}"; to update it from this directory run: banger publish --update [--slug ${createSlug}]; to make a new deck instead, pick another slug with --slug <new-slug>`,
      );
    }
    if (error.code === "pro_required") throw new CliError(1, `${error.message}\n(--visibility unlisted needs a paid plan)`);
    if (updating && error.code === "not_found" && account) {
      let removed = false;
      try {
        // The record that was used to pick this deck is the one to drop, or the next run would pick it again.
        removed = forgetDeck(dir, host, knownFrom, updateSlug);
      } catch (forgetError) {
        process.stderr.write(printable(`warning: could not update ${statePath(dir)} (${errorText(forgetError)})\n`));
      }
      throw new CliError(
        1,
        `${error.message}\nthe deck "${updateSlug}" no longer exists under ${describe(knownFrom)}; run banger publish --slug ${updateSlug} to create it again under the same name${removed ? ` (the saved link for ${describe(knownFrom)} was removed)` : ""}`,
      );
    }
    const currentOf = isObject(error.details) ? positiveInt(error.details.current_version) : undefined;
    if (error.code === "idempotency_conflict") {
      if (keySaved && sentId) {
        try {
          dropPending(dir, sentId, sentKey);
        } catch (dropError) {
          process.stderr.write(printable(`warning: could not update ${statePath(dir)} (${errorText(dropError)})\n`));
        }
      }
      throw new CliError(
        1,
        `${host}: ${error.message}\nthe retry key saved in ${statePath(dir)} was used for a different publish, so it was dropped; nothing changed on ${host}. Run the same command again.`,
      );
    }
    if (error.code === "base_version_required") {
      const now = currentOf === undefined ? "" : `; it is at version ${currentOf} now`;
      const how = currentOf === undefined ? "then run again with --base-version <n>" : `to publish over it, run again with --base-version ${currentOf}`;
      throw new CliError(
        1,
        `${host}: ${error.message}\nthe deck has editors, so an update must say which version it builds on${now}. Look at it on ${host}; ${how}`,
      );
    }
    if (error.code === "publication_conflict") {
      if (currentOf === undefined) throw new CliError(1, `${host}: ${error.message}`);
      const built = baseVersion === undefined ? "" : ` (this run built on version ${baseVersion})`;
      throw new CliError(
        1,
        `${host}: ${error.message}\nthe deck is at version ${currentOf} now${built}. Look at it on ${host}; to publish over it, run again with --base-version ${currentOf}`,
      );
    }
    const unknown = sending && (error.status === 0 || error.status >= 500 || error.code === "bad_response" || error.code === "invalid_response");
    if (unknown) {
      const lead = "the result is unknown: ";
      const advice = keySaved
        ? `${lead}${host} may have saved this publish. Run the same command again; if it was saved, you get the same version and no new one is made.`
        : slug === undefined
          ? `${lead}${host} may have saved this publish, and the directory name gives no slug, so running it again may make a second deck. Look at your decks on ${host}, or run it again with --slug <slug>.`
          : `${lead}${host} may have saved this publish, and the retry key could not be saved, so running it again may add a second version. Look at your deck on ${host} before running it again.`;
      throw new CliError(1, `${host}: ${error.message}\n${advice}`);
    }
    throw new CliError(1, `${host}: ${error.message}`);
  }

  if (!account) throw new Error("the account is resolved before a deck is sent");
  const version = result.version === undefined ? "" : ` (version ${result.version})`;
  // The link comes first: it is what the person needs, and the record is only a convenience for the next run.
  const link = result.url
    ? `: ${result.url}`
    : result.url_null === true
      ? `: no share link yet; create one for this unlisted deck in its settings on ${host}`
      : "";
  process.stdout.write(printable(`${updating ? "updated" : "published"}${version}${link}\n`));
  try {
    rememberDeck(
      dir,
      host,
      account,
      { slug: result.slug, url: result.url, clearUrl: result.url_null === true, id: meId, version: result.version },
      { pending: sentId ? { id: sentId, key: sentKey } : undefined },
    );
  } catch (error) {
    process.stderr.write(
      printable(`warning: ${host} published the deck, but the link could not be saved in ${statePath(dir)} (${errorText(error)}); next time run: banger publish --update --slug ${result.slug}${profileFlag}\n`),
    );
  }
  return 0;
}
