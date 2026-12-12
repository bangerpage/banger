import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { parseArgsStrict } from "../args.js";
import { CliError } from "../errors.js";
import {
  ApiError,
  DEFAULT_PROFILE,
  isObject,
  PlatformClient,
  platformHost,
  resolveToken,
  selectedProfile,
  type DeckResult,
  type ResolvedToken,
  type UploadFile,
} from "../platform/client.js";
import { checkDeck } from "./check.js";

const USAGE =
  "usage: banger publish [dir] [--slug <slug>] [--title <title>] [--visibility public|unlisted] [--strict] [--skip-check] [--dry-run] [--profile <name>] [--update]";

/** The kinds of file banger.page accepts besides index.html; it decides their type from the extension. */
const ACCEPTED: Record<string, true> = Object.fromEntries(
  [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg", ".woff2", ".mp4", ".webm", ".json", ".css", ".js", ".pdf"].map((e) => [e, true]),
);

export const LIMITS = { html: 2 * 1024 * 1024, file: 10 * 1024 * 1024, total: 50 * 1024 * 1024, files: 200 };

export interface DeckFile extends UploadFile {
  abs: string;
}

function isAccepted(path: string): boolean {
  return path === "index.html" || extname(path).toLowerCase() in ACCEPTED;
}

/** The files `banger publish` sends from `dir`, and the ones it leaves out because banger.page does not take them. */
export function collectDeck(dir: string): { files: DeckFile[]; skipped: string[] } {
  const root = resolve(dir);
  if (!existsSync(join(root, "index.html"))) throw new CliError(2, `no index.html in ${root}`);
  const files: DeckFile[] = [];
  const skipped: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const abs = join(current, entry.name);
      const path = relative(root, abs).split(sep).join("/");
      if (entry.isDirectory()) {
        walk(abs);
        continue;
      }
      // A symbolic link is left out like a file type banger.page does not take, and listed so it is not lost silently.
      if (!entry.isFile() || !isAccepted(path)) {
        skipped.push(path);
        continue;
      }
      const size = statSync(abs).size;
      // limitProblems stops a file over the limit before anything is sent; it is not worth reading into memory.
      if (size > (path === "index.html" ? LIMITS.html : LIMITS.file)) {
        files.push({ abs, path, size, sha256: "" });
        continue;
      }
      const body = readFileSync(abs);
      files.push({ abs, path, size: body.length, sha256: createHash("sha256").update(body).digest("hex") });
    }
  };
  walk(root);
  return { files, skipped };
}

/** Problems with the limits banger.page enforces, so a publish fails here instead of after the upload. */
export function limitProblems(files: UploadFile[]): string[] {
  const problems: string[] = [];
  if (files.length > LIMITS.files) problems.push(`${files.length} files; at most ${LIMITS.files} can be published`);
  for (const f of files) {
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

export function readState(dir: string): DeckState {
  const file = statePath(dir);
  if (!existsSync(file)) return { decks: {} };
  try {
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isObject(data)) return { decks: {} };
    return { ...data, decks: isObject(data.decks) ? (data.decks as Record<string, DeckEntry>) : {} };
  } catch {
    throw new CliError(2, `${file} could not be read; fix or delete it`);
  }
}

function writeState(dir: string, state: DeckState): void {
  const file = statePath(dir);
  mkdirSync(join(resolve(dir), ".banger"), { recursive: true });
  // Renamed over the file so a publish running at the same time never reads half of it.
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temp, file);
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

const entryOf = (state: DeckState, host: string): DeckEntry | undefined => {
  const entry = Object.hasOwn(state.decks, host) ? state.decks[host] : undefined;
  return isObject(entry) ? entry : undefined;
};

/** The record of the deck `account` published from this directory, or `undefined`. A record of another account is never returned. */
export function knownDeck(state: DeckState, host: string, account: string): { slug: string; url?: string } | undefined {
  const entry = entryOf(state, host);
  if (!entry) return undefined;
  if (isObject(entry.accounts) && Object.hasOwn(entry.accounts, account)) {
    const record = entry.accounts[account];
    if (isObject(record) && typeof record.slug === "string") return { slug: record.slug, ...(typeof record.url === "string" ? { url: record.url } : {}) };
  }
  if (typeof entry.slug === "string" && typeof entry.url === "string" && deckOwner(entry.url) === account) return { slug: entry.slug, url: entry.url };
  return undefined;
}

/**
 * Records a published deck for `account`. The file is read again just before writing, so a record another publish wrote
 * during the upload is kept; only this account's record (and the older `decks[host]` fields when it owns them) changes.
 */
export function rememberDeck(dir: string, host: string, account: string, record: { slug: string; url?: unknown }): void {
  const state = readState(dir);
  const entry = entryOf(state, host);
  const accounts = isObject(entry?.accounts) ? entry.accounts : {};
  const previous = Object.hasOwn(accounts, account) ? accounts[account] : undefined;
  const url = typeof record.url === "string" ? record.url : isObject(previous) && typeof previous.url === "string" ? previous.url : undefined;
  const mine = { slug: record.slug, ...(url ? { url } : {}) };
  const next: DeckEntry = {
    ...entry,
    accounts: Object.fromEntries([...Object.entries(accounts).filter(([name]) => name !== account), [account, mine]]),
  };
  if (typeof record.url === "string" && (!entry || deckOwner(entry.url) === account)) {
    next.slug = record.slug;
    next.url = record.url;
  }
  state.decks[host] = next;
  writeState(dir, state);
}

/** Drops the record of `account` that points at `slug`, for a deck that no longer exists. Returns whether one was removed. */
function forgetDeck(dir: string, host: string, account: string, slug: string): boolean {
  const state = readState(dir);
  const entry = entryOf(state, host);
  if (!entry) return false;
  const next: DeckEntry = { ...entry };
  let removed = false;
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
  if (Object.keys(next).length === 0) delete state.decks[host];
  else state.decks[host] = next;
  writeState(dir, state);
  return true;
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

export async function runPublish(argv: string[], fetchImpl: typeof fetch = fetch): Promise<number> {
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
  });
  if (positionals.length > 1) throw new CliError(2, USAGE);
  const dir = positionals[0] ?? ".";
  if (values.visibility !== undefined && values.visibility !== "public" && values.visibility !== "unlisted") {
    throw new CliError(2, `--visibility must be public or unlisted\n${USAGE}`);
  }
  if (values.slug !== undefined && slugFrom(values.slug) !== values.slug) {
    throw new CliError(2, `--slug may use lower case letters, digits and single hyphens: ${values.slug}`);
  }

  const host = platformHost();
  const target = resolveToken(host, selectedProfile(values.profile));
  if (!target && !values["dry-run"]) throw new CliError(2, `not logged in to ${host}; run banger login --token <token>`);
  const { line, account: describe } = publishTarget(host, target);
  process.stdout.write(`${line}\n`);

  const { files, skipped } = collectDeck(dir);
  const total = files.reduce((sum, f) => sum + f.size, 0);
  for (const f of files) process.stdout.write(`  ${f.path}  ${formatSize(f.size)}\n`);
  process.stdout.write(`${files.length} files, ${formatSize(total)}\n`);
  if (skipped.length > 0) process.stderr.write(`not sent (symbolic links, and files banger.page does not take): ${skipped.join(", ")}\n`);
  const problems = limitProblems(files);
  if (problems.length > 0) throw new CliError(1, problems.join("\n"));

  if (!values["skip-check"]) {
    const result = await checkDeck(join(resolve(dir), "index.html"));
    for (const warning of result.warnings) process.stderr.write(`warning: ${warning}\n`);
    for (const failure of result.failed) process.stderr.write(`failed: ${failure}\n`);
    if (result.failed.length > 0 || (values.strict && result.warnings.length > 0)) {
      throw new CliError(1, "banger check found problems; fix them, or pass --skip-check to publish anyway");
    }
  }
  if (values["dry-run"] || !target) return 0;

  const client = new PlatformClient(host, target.token, fetchImpl);
  const createSlug = values.slug ?? (slugFrom(basename(resolve(dir))) || undefined);
  let account: string | undefined;
  let updating = false;
  let updateSlug = "";

  let result: DeckResult;
  try {
    // Which account this is decides update or create, so it is known before anything is sent.
    account = target.username || (await client.me()).username;
    const known = knownDeck(readState(dir), host, account);
    if (values.update) {
      updating = true;
      updateSlug = values.slug ?? known?.slug ?? slugFrom(basename(resolve(dir)));
      if (!updateSlug) throw new CliError(2, "--update needs --slug: the directory name gives no slug");
    } else if (known !== undefined && (values.slug === undefined || values.slug === known.slug)) {
      updating = true;
      updateSlug = known.slug;
    }

    const plan = await client.beginUpload(files.map(({ path, sha256, size }) => ({ path, sha256, size })));
    const bySha = new Map(files.map((f) => [f.sha256, f]));
    for (const blob of plan.uploads) {
      const file = bySha.get(blob.sha256);
      if (!file) throw new CliError(1, `${host} asked for a file that was not offered (${blob.path})`);
      await client.putBlob(blob.url, readFileSync(file.abs), blob.method);
    }
    const kept = files.length - plan.uploads.length;
    process.stdout.write(
      kept === 0 ? `sent ${files.length} files\n` : `sent ${plan.uploads.length} of ${files.length} files (${kept} already on ${host})\n`,
    );
    const idempotency_key = randomUUID();
    const strict = values.strict === true;
    if (updating) {
      result = await client.update(updateSlug, {
        upload_id: plan.upload_id,
        strict,
        idempotency_key,
        ...(values.title ? { title: values.title } : {}),
        ...(values.visibility ? { visibility: values.visibility } : {}),
      });
    } else {
      result = await client.publish({
        upload_id: plan.upload_id,
        idempotency_key,
        strict,
        ...(createSlug ? { slug: createSlug } : {}),
        ...(values.title ? { title: values.title } : {}),
        ...(values.visibility ? { visibility: values.visibility } : {}),
      });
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
      const removed = forgetDeck(dir, host, account, updateSlug);
      throw new CliError(
        1,
        `${error.message}\nthe deck "${updateSlug}" no longer exists under ${describe(account)}; run banger publish --slug ${updateSlug} to create it again under the same name${removed ? ` (the saved link for ${describe(account)} was removed)` : ""}`,
      );
    }
    throw new CliError(1, `${host}: ${error.message}`);
  }

  if (!account) throw new Error("the account is resolved before a deck is sent");
  rememberDeck(dir, host, account, { slug: result.slug, url: result.url });
  const version = result.version === undefined ? "" : ` (version ${result.version})`;
  process.stdout.write(`${updating ? "updated" : "published"}${version}: ${result.url}\n`);
  return 0;
}
