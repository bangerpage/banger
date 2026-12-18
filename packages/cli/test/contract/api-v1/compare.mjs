// Matching rules for the /api/v1 contract cases (format 1). Plain ESM with no imports and no network,
// shared by the server's test runner and by any client that copies this directory.
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
const NAME = /^\{\{([A-Za-z0-9_-]+)\}\}$/;
const NAMES = /\{\{([A-Za-z0-9_-]+)\}\}/g;
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const show = (v) => JSON.stringify(v) ?? "undefined";
const esc = (s) => s.replaceAll("~", "~0").replaceAll("/", "~1");

export function typeMatches(type, value) {
  if (type === "string") return typeof value === "string";
  if (type === "int") return Number.isInteger(value);
  if (type === "iso8601") return typeof value === "string" && ISO.test(value);
  if (isObj(type) && typeof type.regex === "string") return typeof value === "string" && new RegExp(type.regex).test(value);
  throw new Error(`unknown vary type ${show(type)}`);
}

export function pointerGet(root, pointer) {
  if (pointer === "") return root;
  let at = root;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, key)) throw new Error(`no value at ${pointer}`);
    at = at[key];
  }
  return at;
}

const lookup = (vars, name) => {
  if (!Object.hasOwn(vars, name)) throw new Error(`variable ${name} is not captured`);
  return vars[name];
};

export function interpolate(value, vars) {
  if (typeof value === "string") {
    const whole = NAME.exec(value);
    return whole ? lookup(vars, whole[1]) : value.replace(NAMES, (_, name) => String(lookup(vars, name)));
  }
  if (Array.isArray(value)) return value.map((v) => interpolate(v, vars));
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, vars)]));
  return value;
}

export function capture(body, spec, vars) {
  for (const [pointer, name] of Object.entries(spec ?? {})) vars[name] = pointerGet(body, pointer);
}

export function diffBody(expected, actual, vary = {}, at = "") {
  if (Object.hasOwn(vary, at)) return typeMatches(vary[at], actual) ? [] : [`${at}: expected ${show(vary[at])}, got ${show(actual)}`];
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const out = expected.length === actual.length ? [] : [`${at}: expected length ${expected.length}, got ${actual.length}`];
    return out.concat(expected.slice(0, actual.length).flatMap((e, i) => diffBody(e, actual[i], vary, `${at}/${i}`)));
  }
  if (isObj(expected) && isObj(actual)) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    return [...keys].flatMap((k) => {
      const here = `${at}/${esc(k)}`;
      if (!Object.hasOwn(actual, k)) return [`${here}: missing`];
      return Object.hasOwn(expected, k) ? diffBody(expected[k], actual[k], vary, here) : [`${here}: unexpected`];
    });
  }
  return Object.is(expected, actual) ? [] : [`${at}: expected ${show(expected)}, got ${show(actual)}`];
}

const subset = (expected, actual, at = "") =>
  isObj(expected) && isObj(actual)
    ? Object.keys(expected).flatMap((k) => (Object.hasOwn(actual, k) ? subset(expected[k], actual[k], `${at}/${esc(k)}`) : [`${at}/${esc(k)}: missing`]))
    : diffBody(expected, actual, {}, at);

export function diffRequest(expected, actual, mode = "exact") {
  const a = new URL(actual.path, "https://example.com");
  const e = new URL(expected.path, "https://example.com");
  const query = (u) => [...u.searchParams].map(([k, v]) => `${k}=${v}`).sort().join("&");
  const out = [];
  if (expected.method !== actual.method) out.push(`method: expected ${expected.method}, got ${actual.method}`);
  if (e.pathname !== a.pathname) out.push(`path: expected ${e.pathname}, got ${a.pathname}`);
  if (query(e) !== query(a)) out.push(`query: expected ${query(e)}, got ${query(a)}`);
  const have = Object.fromEntries(Object.entries(actual.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  for (const [k, v] of Object.entries(expected.headers ?? {})) if (have[k.toLowerCase()] !== v) out.push(`header ${k.toLowerCase()}: expected ${show(v)}, got ${show(have[k.toLowerCase()])}`);
  return out.concat(mode === "subset" ? subset(expected.body, actual.body, "/body") : diffBody(expected.body, actual.body, {}, "/body"));
}

export const runsOn = (c) => c.client !== "server";
export const requestMode = (c, era) => (c.client === "any" || c.client === era ? "exact" : "subset");

export async function manifestOf(files) {
  const enc = new TextEncoder();
  return Promise.all(Object.entries(files).map(async ([path, text]) => {
    const bytes = enc.encode(text);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return { path, sha256: [...hash].map((b) => b.toString(16).padStart(2, "0")).join(""), size: bytes.length };
  }));
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PUBLISH_KEYS = ["upload_id", "slug", "title", "visibility", "strict", "idempotency_key"];
const clientOperation = (r) => {
  const path = r.path.split("?")[0];
  const keys = isObj(r.body) ? Object.keys(r.body) : [];
  if (!r.as || (isObj(r.body) && "html" in r.body)) return false;
  if (r.method === "GET") return path === "/api/v1/me" || /^\/api\/v1\/decks\/[^/]+$/.test(path);
  const publish = keys.includes("upload_id") && keys.includes("idempotency_key") && keys.every((k) => PUBLISH_KEYS.includes(k));
  if (r.method === "POST") return (path === "/api/v1/uploads" && keys.length === 1 && keys[0] === "files") || (path === "/api/v1/decks" && publish);
  return r.method === "PUT" && /^\/api\/v1\/decks\/[^/]+$/.test(path) && publish;
};

function checkRequest(step, where, c, observed, out) {
  const { request: r, response: p, observe } = step;
  if (!isObj(r) || !isObj(p)) return out.push(`${where}: request and response are required`);
  if (!METHODS.includes(r.method)) out.push(`${where}: unknown method`);
  if (typeof r.path !== "string" || !r.path.startsWith("/")) out.push(`${where}: path must start with /`);
  if (Object.keys(r.headers ?? {}).some((k) => !["accept", "content-type"].includes(k.toLowerCase()))) out.push(`${where}: request header not allowed`);
  if (Object.keys(p.headers ?? {}).some((k) => !["www-authenticate", "allow"].includes(k.toLowerCase()))) out.push(`${where}: response header not allowed`);
  if (!Number.isInteger(p.status) && p.lost !== true) out.push(`${where}: response needs an integer status or lost`);
  for (const [pointer, type] of Object.entries(p.vary ?? {})) {
    try { if (!typeMatches(type, pointerGet(p.body, pointer))) out.push(`${where}: example at ${pointer} does not match its vary type`); } catch (e) { out.push(`${where}: ${e.message}`); }
  }
  if (observe && observed) out.push(`${where}: observe is only for top-level request steps`);
  if (c.client !== "server" && !observe && !clientOperation(r)) out.push(`${where}: not a client operation; mark it observe or make the case server`);
}

export function validateCase(c, name) {
  const out = [];
  if (!isObj(c)) return ["case must be an object"];
  if (c.format !== 1) out.push("format must be 1");
  if (c.id !== name || !/^[a-z0-9][a-z0-9-]*$/.test(String(c.id))) out.push("id must match the file name and be lowercase words");
  for (const k of ["title", "spec_ref"]) if (typeof c[k] !== "string" || c[k] === "") out.push(`${k} must be a non-empty string`);
  if (!/^(any|server|cli-\d+\.\d+)$/.test(String(c.client))) out.push("client must be any, server or cli-<n>.<n>");
  if (!Array.isArray(c.steps) || c.steps.length === 0) return out.concat("steps must be a non-empty array");
  c.steps.forEach((s, i) => {
    const kinds = ["request", "upload", "parallel"].filter((k) => isObj(s) && k in s);
    const where = `steps/${i}`;
    if (kinds.length !== 1) return out.push(`${where}: exactly one of request, upload, parallel`);
    if (kinds[0] === "request") checkRequest(s, where, c, false, out);
    if (kinds[0] === "parallel") (Array.isArray(s.parallel) ? s.parallel : []).forEach((p, j) => checkRequest(p, `${where}/${j}`, c, true, out));
  });
  return out;
}
