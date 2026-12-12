import type { DeckResult, Me, UploadPlan } from "./client.js";

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const webUrl = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
};

export const nonEmpty = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

export const positiveInt = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined);

/**
 * The parsers below look only at the fields the CLI reads, and pass any other field through, so an additive change on
 * the site does not break an older CLI.
 */
export function parseMe(data: unknown): Me | undefined {
  if (!isObject(data) || nonEmpty(data.username) === undefined) return undefined;
  return data as unknown as Me;
}

export function parseUploadPlan(data: unknown): UploadPlan | undefined {
  if (!isObject(data) || nonEmpty(data.upload_id) === undefined || !Array.isArray(data.uploads)) return undefined;
  for (const raw of data.uploads as unknown[]) {
    if (!isObject(raw) || typeof raw.path !== "string" || typeof raw.sha256 !== "string" || webUrl(raw.url) === undefined) return undefined;
  }
  return data as unknown as UploadPlan;
}

export function parseDeckResult(data: unknown): DeckResult | undefined {
  if (!isObject(data) || typeof data.slug !== "string" || !SLUG.test(data.slug)) return undefined;
  const url = webUrl(data.url);
  const { url: _url, version: _version, runtime_version: _runtime, direct_url: _direct, url_null: _urlNull, ...rest } = data;
  const result: Record<string, unknown> = { ...rest, slug: data.slug };
  if (url !== undefined) result.url = url;
  else if (data.url === null) result.url_null = true;
  const version = positiveInt(data.version);
  if (version !== undefined) result.version = version;
  if (typeof data.runtime_version === "string") result.runtime_version = data.runtime_version;
  if (typeof data.direct_url === "string") result.direct_url = data.direct_url;
  return result as unknown as DeckResult;
}
