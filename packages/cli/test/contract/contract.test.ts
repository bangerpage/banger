// A request the CLI sends must keep matching the platform's frozen cases. To change the shape of a request, first ask the
// platform to add cases for the new era: this file fails until the copy holds a case of `ERA`, so an era cannot be raised alone.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildCreateBody, buildUpdateBody, listDeck, readDeck, uploadManifest } from "../../src/commands/publish.js";
import { ApiError, PlatformClient } from "../../src/platform/client.js";
import {
  capture,
  diffRequest,
  interpolate,
  manifestOf,
  requestMode,
  runsOn,
  validateCase,
  type ContractCase,
  type RequestStep,
} from "./api-v1/compare.mjs";

const ERA = "cli-0.6";
const HOST = "https://banger.page";
const dir = join(dirname(fileURLToPath(import.meta.url)), "api-v1");

type Vars = Record<string, unknown>;
type Created = Parameters<typeof buildCreateBody>[0];
type Updated = Parameters<typeof buildUpdateBody>[0];
interface Ops {
  create: (input: Created) => ReturnType<typeof buildCreateBody>;
  update: (input: Updated) => ReturnType<typeof buildUpdateBody>;
}
const realOps: Ops = { create: buildCreateBody, update: buildUpdateBody };

interface Recorded {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

const actors = JSON.parse(readFileSync(join(dir, "actors.json"), "utf8")) as Record<string, { token: string }>;

function loadCases(): { name: string; c: ContractCase }[] {
  const out: { name: string; c: ContractCase }[] = [];
  for (const area of readdirSync(join(dir, "cases")).sort()) {
    for (const file of readdirSync(join(dir, "cases", area)).sort()) {
      if (!file.endsWith(".json")) continue;
      out.push({ name: file.replace(/\.json$/, ""), c: JSON.parse(readFileSync(join(dir, "cases", area, file), "utf8")) as ContractCase });
    }
  }
  return out;
}

function recordingFetch(respond: (call: Recorded) => Response) {
  const calls: Recorded[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    let body: unknown;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = Buffer.from(init.body);
      }
    } else if (init?.body != null) {
      body = Buffer.from(init.body as Uint8Array);
    }
    const call = { method: init?.method ?? "GET", path: u.pathname + u.search, headers, body, url: u.href };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

type Operation = (client: PlatformClient, request: RequestStep["request"], ops: Ops) => Promise<unknown>;

function operationOf(request: RequestStep["request"]): Operation {
  const path = request.path;
  const body = (request.body ?? {}) as Record<string, unknown>;
  const intentOf = () => ({
    uploadId: body.upload_id as string,
    idempotencyKey: body.idempotency_key as string,
    strict: body.strict === true,
    slug: body.slug as string | undefined,
    title: body.title as string | undefined,
    visibility: body.visibility as string | undefined,
  });
  const deckPath = /^\/api\/v1\/decks\/([^/?]+)$/.exec(path);
  const deckSlug = deckPath && decodeURIComponent(deckPath[1]!);
  if (request.method === "GET" && path === "/api/v1/me") return (client) => client.me();
  if (request.method === "GET" && deckPath) return (client) => client.deck(deckSlug!);
  if (request.method === "POST" && path === "/api/v1/uploads") {
    return (client) => client.beginUpload(body.files as Parameters<PlatformClient["beginUpload"]>[0]);
  }
  if (request.method === "POST" && path === "/api/v1/decks") return (client, _r, ops) => client.publish(ops.create(intentOf()));
  if (request.method === "PUT" && deckPath) {
    return (client, _r, ops) => client.update(deckSlug!, ops.update(intentOf()));
  }
  throw new Error(`no CLI operation for ${request.method} ${path}`);
}

async function runRequest(c: ContractCase, step: RequestStep, vars: Vars, ops: Ops): Promise<void> {
  const request = interpolate(step.request, vars);
  const response = interpolate(step.response, vars);
  const token = actors[request.as ?? ""]?.token;
  expect(token, `actor ${request.as}`).toBeTruthy();
  const { calls, fetchImpl } = recordingFetch(() => {
    if (response.lost === true) throw new TypeError("fetch failed");
    return new Response(response.body === undefined ? null : JSON.stringify(response.body), { status: response.status });
  });
  const client = new PlatformClient(HOST, token!, fetchImpl);
  const call = operationOf(request)(client, request, ops);
  const expectedError = (response.body as { error?: { code?: string; message?: string; details?: unknown } } | undefined)?.error;
  if (response.lost === true) {
    await expect(call).rejects.toMatchObject({ name: "ApiError", status: 0, code: "network" });
  } else if ((response.status ?? 200) >= 400) {
    const error = await call.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    const api = error as ApiError;
    expect({ status: api.status, code: api.code, message: api.message, details: api.details }).toEqual({
      status: response.status,
      code: expectedError?.code,
      message: expectedError?.message,
      details: expectedError?.details,
    });
  } else {
    expect(await call).toMatchObject(response.body as object);
  }
  expect(calls).toHaveLength(1);
  const sent = calls[0]!;
  const diff = diffRequest(
    { method: request.method, path: request.path, headers: request.headers, body: request.body },
    { method: sent.method, path: sent.path, headers: sent.headers, body: sent.body },
    requestMode(c, ERA),
  );
  expect(diff).toEqual([]);
  expect(sent.headers.authorization).toBe(`Bearer ${token}`);
  capture(response.body, response.capture, vars);
}

async function runUpload(upload: { as: string; id: string; files: Record<string, string> }, vars: Vars, n: number): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "banger-contract-"));
  try {
    for (const [path, text] of Object.entries(upload.files)) {
      const abs = join(work, path);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text, "utf8");
    }
    const deck = readDeck(listDeck(work).files);
    const expected = await manifestOf(upload.files);
    const uploadId = String(n).padStart(26, "0");
    const { calls, fetchImpl } = recordingFetch((call) => {
      if (call.method === "POST" && call.path === "/api/v1/uploads") {
        const files = (call.body as { files: { path: string; sha256: string }[] }).files;
        return new Response(
          JSON.stringify({
            upload_id: uploadId,
            expires_at: "2026-01-01T00:00:00.000Z",
            uploads: files.map((f) => ({
              path: f.path,
              sha256: f.sha256,
              method: "PUT",
              url: `${HOST}/api/uploads/${uploadId}/${f.sha256}?t=${"EXAMPLE".repeat(7).slice(0, 43)}`,
            })),
            already_stored: 0,
          }),
          { status: 200 },
        );
      }
      if (call.method === "PUT") return new Response("{}", { status: 200 });
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const client = new PlatformClient(HOST, actors[upload.as]!.token, fetchImpl);
    const plan = await client.beginUpload(uploadManifest(deck));
    const byPath = (list: { path: string }[]) => [...list].sort((a, b) => (a.path < b.path ? -1 : 1));
    const post = calls[0]!;
    const sentFiles = byPath((post.body as { files: { path: string }[] }).files);
    expect(diffRequest({ method: "POST", path: "/api/v1/uploads", body: { files: byPath(expected) } }, { ...post, body: { files: sentFiles } }, "exact")).toEqual([]);
    expect(post.headers.authorization).toBe(`Bearer ${actors[upload.as]!.token}`);
    const byFile = new Map(deck.map((f) => [f.path, f]));
    for (const blob of plan.uploads) {
      const file = byFile.get(blob.path)!;
      await client.putBlob(blob.url, file.body, blob.method);
    }
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts).toHaveLength(plan.uploads.length);
    puts.forEach((put, i) => {
      const blob = plan.uploads[i]!;
      expect(put.headers.authorization).toBeUndefined();
      expect(put.body).toEqual(Buffer.from(upload.files[blob.path]!, "utf8"));
    });
    vars[upload.id] = plan.upload_id;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function replayCase(c: ContractCase, ops: Ops): Promise<void> {
  const vars: Vars = {};
  let uploads = 0;
  for (const step of c.steps) {
    if ("upload" in step) await runUpload(step.upload, vars, ++uploads);
    else if ("parallel" in step) {
      const before = { ...vars };
      const members = step.parallel.map((member) => ({ ...member, request: interpolate(member.request, before), response: interpolate(member.response, before) }));
      for (const member of members) await runRequest(c, member, vars, ops);
    } else if (step.observe === true) {
      const response = interpolate(step.response, vars);
      capture(response.body, response.capture, vars);
    } else await runRequest(c, step, vars, ops);
  }
}

const cases = loadCases();
const toRun = cases.filter(({ c }) => runsOn(c));
const serverOnly = cases.filter(({ c }) => !runsOn(c));

describe("api-v1 contract copy", () => {
  it("has cases to replay, server-only ones are the only ones left out, and the CLI's era has cases", () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(toRun.length).toBeGreaterThan(0);
    expect(serverOnly.every(({ c }) => c.client === "server")).toBe(true);
    expect(toRun.every(({ c }) => c.client !== "server")).toBe(true);
    expect(cases.filter(({ c }) => c.client === ERA).length).toBeGreaterThan(0);
    console.info(`api-v1 contract: ${toRun.length} cases replayed, ${serverOnly.length} server-only cases not run`);
  });

  for (const { name, c } of toRun) {
    it(c.id, async () => {
      expect(validateCase(c, name)).toEqual([]);
      await replayCase(c, realOps);
    });
  }

  it("fails a create body that carries a key the case does not have", async () => {
    const found = cases.find(({ c }) => c.id === "decks-publish-retry-same-key");
    expect(found, "decks-publish-retry-same-key is in the copy").toBeDefined();
    const c = found!.c;
    expect(requestMode(c, ERA), "an `any` case is compared key for key whatever ERA is").toBe("exact");
    const greedy: Ops = { ...realOps, create: (input) => ({ ...buildCreateBody(input), strict: false }) };
    await expect(replayCase(c, greedy)).rejects.toThrow(/\/body\/strict: unexpected/);
  });
});
