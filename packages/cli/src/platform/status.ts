import { basename, dirname, resolve } from "node:path";
import { knownDeck, readState, recordedEntry } from "../commands/publish.js";
import { ApiError, PlatformClient, platformHost, resolveToken, selectedProfile, type DeckInfo, type Me, type ResolvedToken } from "./client.js";
import { nonEmpty, SLUG, webUrl } from "./shapes.js";

export type AccountStatus =
  | { state: "logged_in"; username: string; displayName?: string; avatarUrl?: string }
  | { state: "logged_out" | "invalid" | "unavailable" };
export type DeckStatus =
  | { state: "none" }
  | { state: "published"; visibility: "public" | "unlisted"; version?: number; url?: string }
  | { state: "unpublished" | "missing" | "unverified"; url?: string };
export interface PresenterStatus {
  account: AccountStatus;
  deck: DeckStatus;
}

export interface StatusProviderOptions {
  file: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export const STATUS_TTL_MS = 30_000;
export const STATUS_TIMEOUT_MS = 3_000;

const positiveInt = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined);

function avatarOf(value: unknown, host: string): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === new URL(host).origin ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function accountOf(me: PromiseSettledResult<Me>, host: string): AccountStatus {
  if (me.status === "fulfilled") {
    const username = nonEmpty(me.value?.username);
    if (!username) return { state: "unavailable" };
    const displayName = nonEmpty(me.value.display_name);
    const avatarUrl = avatarOf(me.value.avatar_url, host);
    return { state: "logged_in", username, ...(displayName ? { displayName } : {}), ...(avatarUrl ? { avatarUrl } : {}) };
  }
  return me.reason instanceof ApiError && me.reason.status === 401 ? { state: "invalid" } : { state: "unavailable" };
}

const unverifiedDeck = (url?: string): DeckStatus => ({ state: "unverified", ...(url ? { url } : {}) });

function deckOf(info: PromiseSettledResult<DeckInfo | null>, record: { slug: string; url?: string } | null): DeckStatus {
  if (!record) return { state: "none" };
  const recordUrl = record.url;
  const unverified = unverifiedDeck(recordUrl);
  if (info.status === "rejected") {
    const error = info.reason;
    return error instanceof ApiError && error.status === 404 && error.code === "not_found"
      ? { state: "missing", ...(recordUrl ? { url: recordUrl } : {}) }
      : unverified;
  }
  const deck = info.value;
  if (!deck || typeof deck !== "object") return unverified;
  const url = webUrl(deck.url) ?? recordUrl;
  if (deck.status === "unpublished") return { state: "unpublished", ...(url ? { url } : {}) };
  if (deck.status === "published" && (deck.visibility === "public" || deck.visibility === "unlisted")) {
    const version = positiveInt(deck.current_version) ?? positiveInt(deck.version);
    return { state: "published", visibility: deck.visibility, ...(version ? { version } : {}), ...(url ? { url } : {}) };
  }
  return unverified;
}

/** Builds the account and publish status shown in the presenter window. The returned function never rejects. */
export function createStatusProvider(opts: StatusProviderOptions): () => Promise<PresenterStatus> {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? STATUS_TIMEOUT_MS;
  let cache: { at: number; value: Promise<PresenterStatus> } | undefined;

  const shape = (slug: unknown, urlValue: unknown): { slug: string; url?: string } | null => {
    if (typeof slug !== "string" || !SLUG.test(slug)) return null;
    const url = webUrl(urlValue);
    return { slug, ...(url ? { url } : {}) };
  };

  const stateOf = () => {
    if (basename(opts.file) !== "index.html") return null;
    try {
      return readState(dirname(resolve(opts.file)));
    } catch {
      return null;
    }
  };

  /** The saved deck record that `account` owns; another account's record is never looked up. */
  const recordOf = (host: string, account: string): { slug: string; url?: string } | null => {
    const state = stateOf();
    try {
      const known = state ? knownDeck(state, host, account, env) : undefined;
      return known ? shape(known.slug, known.url) : null;
    } catch {
      // Several saved spellings of the host that cannot be told apart: this display shows no record rather than the publish error.
      return null;
    }
  };

  /** The `decks[host]` record whoever owns it, only to show its link when the account is not known. */
  const shownRecord = (host: string): { slug: string; url?: string } | null => {
    const state = stateOf();
    try {
      const entry = state ? recordedEntry(state, host, env) : undefined;
      return entry ? shape(entry.slug, entry.url) : null;
    } catch {
      return null;
    }
  };

  const collect = async (): Promise<PresenterStatus> => {
    try {
      const host = platformHost(env);
      let resolved: ResolvedToken | null;
      try {
        resolved = resolveToken(host, selectedProfile(undefined, env), env);
      } catch {
        resolved = null;
      }
      const recordDeck = (): DeckStatus => {
        const record = shownRecord(host);
        return record ? unverifiedDeck(record.url) : { state: "none" };
      };
      if (resolved === null) return { account: { state: "logged_out" }, deck: recordDeck() };

      const timed: typeof fetch = (input, init) => fetchImpl(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const client = new PlatformClient(host, resolved.token, timed);
      const lookup = (record: { slug: string } | null) => (record ? client.deck(record.slug) : Promise.resolve(null));
      let me: PromiseSettledResult<Me>;
      let info: PromiseSettledResult<DeckInfo | null>;
      let record: { slug: string; url?: string } | null;
      if (resolved.username) {
        record = recordOf(host, resolved.username);
        [me, info] = await Promise.allSettled([client.me(), lookup(record)]);
      } else {
        [me] = await Promise.allSettled([client.me()]);
        const username = me.status === "fulfilled" ? nonEmpty(me.value?.username) : undefined;
        record = username ? recordOf(host, username) : null;
        [info] = await Promise.allSettled([lookup(record)]);
      }
      const account = accountOf(me, host);
      return { account, deck: account.state === "logged_in" ? deckOf(info, record) : recordDeck() };
    } catch {
      return { account: { state: "unavailable" }, deck: { state: "none" } };
    }
  };

  return () => {
    if (cache && now() - cache.at < STATUS_TTL_MS) return cache.value;
    const value = collect();
    cache = { at: now(), value };
    return value;
  };
}
