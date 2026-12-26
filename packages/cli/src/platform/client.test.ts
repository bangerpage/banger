import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { CliError } from "../errors.js";
import {
  ApiError,
  CredentialsUnreadableError,
  credentialsPath,
  allStoredTokens,
  exchangeCode,
  findHostKey,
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
  storedToken,
  storedUsername,
  tokenHeldElsewhere,
} from "./client.js";

describe("PlatformClient", () => {
  it("turns a response that is not JSON into an ApiError", async () => {
    const fetchImpl = (async () => new Response("<html>captive portal</html>", { status: 200 })) as typeof fetch;
    const error = await new PlatformClient("https://example.test", "t", fetchImpl).me().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("invalid_response");
  });

  it("gives every API call a time limit", async () => {
    let signal: AbortSignal | undefined;
    const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return Response.json({ username: "u" });
    }) as typeof fetch;
    await new PlatformClient("https://example.test", "t", fetchImpl).me();
    expect(signal).toBeInstanceOf(AbortSignal);
  });
});

describe("platformHost", () => {
  it("takes https anywhere and http only on this machine", () => {
    expect(platformHost({})).toBe("https://banger.page");
    expect(platformHost({ BANGER_HOST: "https://staging.example.test/" })).toBe("https://staging.example.test");
    expect(platformHost({ BANGER_HOST: "http://127.0.0.1:8787" })).toBe("http://127.0.0.1:8787");
    expect(platformHost({ BANGER_HOST: "http://localhost:8787" })).toBe("http://localhost:8787");
    for (const bad of ["banger.page", "http://staging.example.test", "ftp://x.test"]) {
      expect(() => platformHost({ BANGER_HOST: bad }), bad).toThrow(CliError);
    }
  });

  it("never echoes the BANGER_HOST value in its errors", () => {
    for (const bad of ["https://me:secret@exa mple.org", "http://me:secret@staging.example.test", "ftp://me:secret@x.test"]) {
      let message = "";
      try {
        platformHost({ BANGER_HOST: bad });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, bad).not.toBe("");
      expect(message, bad).not.toContain("secret");
    }
  });

  it("spells one origin one way, and keeps a path (AC-RC-19)", () => {
    for (const spelling of ["https://EXAMPLE.org:443", "https://example.org", "https://example.org/", "  https://Example.ORG//  "]) {
      expect(platformHost({ BANGER_HOST: spelling }), spelling).toBe("https://example.org");
    }
    expect(platformHost({ BANGER_HOST: "https://example.org/staging/" })).toBe("https://example.org/staging");
    expect(platformHost({ BANGER_HOST: "https://example.org:8443" })).toBe("https://example.org:8443");
    expect(platformHost({ BANGER_HOST: "https://bücher.example" })).toBe("https://xn--bcher-kva.example");
    expect(platformHost({ BANGER_HOST: "http://LOCALHOST:80" })).toBe("http://localhost");
    expect(platformHost({ BANGER_HOST: "http://127.0.0.1:8787/" })).toBe("http://127.0.0.1:8787");
  });

  it("refuses user information, a query and a fragment without printing them (AC-RC-19)", () => {
    for (const bad of ["https://user:secret@example.org", "https://token@example.org", "https://example.org?x=secret", "https://example.org/#secret"]) {
      const error = (() => {
        try {
          platformHost({ BANGER_HOST: bad });
        } catch (e) {
          return e;
        }
      })();
      expect(error, bad).toBeInstanceOf(CliError);
      expect((error as CliError).exitCode).toBe(2);
      expect((error as CliError).message).not.toContain("secret");
      expect((error as CliError).message).not.toContain("token@");
    }
  });
});

describe("findHostKey (AC-RC-20)", () => {
  const host = "https://example.org";
  it("takes the exact key, else the one spelling of it, else the one BANGER_HOST was written as", () => {
    expect(findHostKey([host, "https://Example.org:443"], host, {})).toBe(host);
    expect(findHostKey(["https://other.test", "https://EXAMPLE.org:443"], host, {})).toBe("https://EXAMPLE.org:443");
    expect(findHostKey(["https://other.test"], host, {})).toBeUndefined();
    const keys = ["https://EXAMPLE.org:443", "https://Example.org"];
    expect(findHostKey(keys, host, { BANGER_HOST: "https://Example.org/" })).toBe("https://Example.org");
    expect(() => findHostKey(keys, host, { BANGER_HOST: "https://example.org" })).toThrow(/more than one saved record is for https:\/\/example.org: https:\/\/EXAMPLE.org:443, https:\/\/Example.org;/);
    expect(findHostKey(["not a url", "ftp://example.org"], host, {})).toBeUndefined();
  });
});

describe("requests outside the API client", () => {
  const capture = () => {
    const signals: (AbortSignal | undefined)[] = [];
    const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      return Response.json({ access_token: "t" });
    }) as typeof fetch;
    return { signals, fetchImpl };
  };

  it("exchangeCode, revokeToken and putBlob have time limits", async () => {
    const { signals, fetchImpl } = capture();
    await exchangeCode("https://example.test", { code: "c", verifier: "v", redirectUri: "r" }, fetchImpl);
    await revokeToken("https://example.test", "t", fetchImpl);
    await new PlatformClient("https://example.test", "t", fetchImpl).putBlob("https://blob.example.test/x", new Uint8Array(4));
    expect(signals).toHaveLength(3);
    for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("reports a network failure as ApiError", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const error = await new PlatformClient("https://example.test", "t", fetchImpl)
      .putBlob("https://blob.example.test/x", new Uint8Array(1))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("network");
  });
});

describe("where an upload may go", () => {
  const recording = () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response("{}");
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };
  const put = (host: string, url: string, method?: string) => {
    const { calls, fetchImpl } = recording();
    return { calls, result: new PlatformClient(host, "t", fetchImpl).putBlob(url, new Uint8Array(1), method) };
  };

  it.each([
    ["https://banger.page", "http://blob.example.test/x"],
    ["https://banger.page", "http://127.0.0.1:8787/x"],
    ["http://127.0.0.1:8787", "http://blob.example.test/x"],
    ["https://banger.page", "data:text/plain,x"],
  ])("refuses, for %s, the URL %s", async (host, url) => {
    const { calls, result } = put(host, url);
    await expect(result).rejects.toMatchObject({ exitCode: 1 });
    expect(calls).toEqual([]);
  });

  it.each(["DELETE", "POST", "PATCH"])("refuses the method %s", async (method) => {
    const { calls, result } = put("https://banger.page", "https://blob.example.test/x", method);
    await expect(result).rejects.toThrow(`https://banger.page asked to upload to blob.example.test with ${method}`);
    expect(calls).toEqual([]);
  });

  it.each([
    ["http://127.0.0.1:8787", "http://localhost:8787/x"],
    ["http://localhost:8787", "http://[::1]:8787/x"],
    ["https://banger.page", "https://blob.example.test/x"],
  ])("sends, for %s, to %s without following redirects", async (host, url) => {
    const { calls, result } = put(host, url);
    await result;
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init).toMatchObject({ method: "PUT", redirect: "error" });
  });
});

describe("credentials file", () => {
  it("writes atomically and names an unreadable file", () => {
    const base = mkdtempSync(join(tmpdir(), "banger-cred-"));
    const env = { XDG_CONFIG_HOME: base };
    try {
      saveToken("https://example.test", "tok", "u", env);
      expect(storedToken("https://example.test", env)).toBe("tok");
      expect(readdirSync(dirname(credentialsPath(env)))).toEqual(["credentials.json"]);
      mkdirSync(dirname(credentialsPath(env)), { recursive: true });
      writeFileSync(credentialsPath(env), "{not json");
      expect(() => storedToken("https://example.test", env)).toThrow(CredentialsUnreadableError);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("PlatformClient answers that are not what was asked for (AC-RC-11)", () => {
  const answering = (data: unknown) => new PlatformClient("https://example.test", "t", (async () => Response.json(data)) as typeof fetch);
  it("throws bad_response, with the status and without the body", async () => {
    const error = await answering({ nobody: "secret" }).me().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 200, code: "bad_response" });
    expect((error as ApiError).message).not.toContain("secret");
    await expect(answering({ upload_id: "u", uploads: "x" }).beginUpload([])).rejects.toMatchObject({ code: "bad_response" });
    await expect(answering([]).publish({ upload_id: "u", idempotency_key: "k" })).rejects.toMatchObject({ code: "bad_response" });
    await expect(answering({ slug: "a b" }).update("a", { upload_id: "u", idempotency_key: "k" })).rejects.toMatchObject({ code: "bad_response" });
  });
  it("lets unknown fields through", async () => {
    expect(await answering({ username: "u", id: "x" }).me()).toEqual({ username: "u", id: "x" });
  });
});

describe("ApiError details (AC-PC-5)", () => {
  const failing = (error: unknown) =>
    new PlatformClient("https://example.test", "t", (async () => Response.json({ error }, { status: 409 })) as typeof fetch);
  const update = (client: PlatformClient) => client.update("a", { upload_id: "u", idempotency_key: "k" }).then(
      () => {
        throw new Error("expected a failure");
      },
      (e: unknown) => e as ApiError,
    );
  it("carries the details of the answer", async () => {
    const error = await update(failing({ code: "publication_conflict", message: "m", details: { current_version: 7 } }));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: "publication_conflict", message: "m", details: { current_version: 7 } });
  });
  it("has no details when the answer has none", async () => {
    expect((await update(failing({ code: "publication_conflict", message: "m" }))).details).toBeUndefined();
  });
  it("keeps details of any shape without failing", async () => {
    const error = await update(failing({ code: "publication_conflict", message: "m", details: "oops" }));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.details).toBe("oops");
  });
});

describe("profiles in the credentials file", () => {
  const HOST = "https://example.test";
  let base: string;
  let env: NodeJS.ProcessEnv;
  const write = (data: unknown) => {
    mkdirSync(dirname(credentialsPath(env)), { recursive: true });
    writeFileSync(credentialsPath(env), typeof data === "string" ? data : JSON.stringify(data));
  };
  const read = () => JSON.parse(readFileSync(credentialsPath(env), "utf8"));
  const setup = () => {
    base = mkdtempSync(join(tmpdir(), "banger-profiles-"));
    env = { XDG_CONFIG_HOME: base };
  };
  const cleanup = () => rmSync(base, { recursive: true, force: true });

  it("reads the old shape as the default profile without rewriting the file (AC-2)", () => {
    setup();
    try {
      write({ hosts: { [HOST]: { token: "t1", username: "u1" } } });
      const before = readFileSync(credentialsPath(env));
      expect(resolveToken(HOST, undefined, env)).toEqual({ token: "t1", username: "u1", source: { kind: "profile", name: "default" } });
      expect(storedAccount(HOST, "default", env)).toEqual({ token: "t1", username: "u1" });
      expect(storedUsername(HOST, env)).toBe("u1");
      expect(listProfiles(env)).toEqual([{ host: HOST, name: "default", username: "u1" }]);
      expect(readFileSync(credentialsPath(env)).equals(before)).toBe(true);
      expect(forgetToken(HOST, env)).toBe(true);
      expect(() => statSync(credentialsPath(env))).toThrow();
    } finally {
      cleanup();
    }
  });

  it("keeps everything else when it saves and forgets (AC-3)", () => {
    setup();
    try {
      write({ extra: 1, hosts: { [HOST]: { token: "t1", username: "u1", note: "x", profiles: { a: { token: "ta", note: "y" } } } } });
      saveToken(HOST, "tb", "ub", env, { profile: "b", via: "token" });
      saveToken(HOST, "t2", "u2", env, { via: "oauth" });
      expect(read()).toEqual({
        extra: 1,
        hosts: { [HOST]: { token: "t2", username: "u2", via: "oauth", note: "x", profiles: { a: { token: "ta", note: "y" }, b: { token: "tb", username: "ub", via: "token" } } } },
      });
      expect(statSync(credentialsPath(env)).mode & 0o777).toBe(0o600);
      expect(readdirSync(dirname(credentialsPath(env)))).toEqual(["credentials.json"]);
      expect(forgetToken(HOST, env, "a")).toBe(true);
      expect(forgetToken(HOST, env, "b")).toBe(true);
      expect(read().hosts[HOST]).toEqual({ token: "t2", username: "u2", via: "oauth", note: "x" });
      expect(forgetToken(HOST, env, "b")).toBe(false);
      saveToken(HOST, "tb", undefined, env, { profile: "b" });
      expect(forgetToken(HOST, env)).toBe(true);
      expect(read().hosts[HOST].profiles).toEqual({ b: { token: "tb" } });
      expect(forgetToken(HOST, env, "b")).toBe(true);
      expect(() => statSync(credentialsPath(env))).toThrow();
    } finally {
      cleanup();
    }
  });

  it("creates the directory readable only by the user (AC-3)", () => {
    setup();
    try {
      saveToken(HOST, "t", "u", env, { profile: "a" });
      expect(statSync(dirname(credentialsPath(env))).mode & 0o777).toBe(0o700);
    } finally {
      cleanup();
    }
  });

  it("resolves a token by the table (AC-4)", () => {
    setup();
    try {
      expect(resolveToken(HOST, undefined, env)).toBeNull();
      write({ hosts: { [HOST]: { profiles: { org: { token: "to", username: "o" } } } } });
      expect(resolveToken(HOST, undefined, env)).toBeNull();
      expect(resolveToken(HOST, "org", env)).toMatchObject({ token: "to", source: { kind: "profile", name: "org" } });
      expect(() => resolveToken(HOST, "nope", env)).toThrow(/profile nope is not logged in/);
      expect(() => resolveToken(HOST, "default", env)).toThrow(CliError);
      expect(resolveToken(HOST, undefined, { ...env, BANGER_TOKEN: " tenv " })).toEqual({ token: "tenv", source: { kind: "env" } });
      expect(() => resolveToken(HOST, "org", { ...env, BANGER_TOKEN: "tenv" })).toThrow(/BANGER_TOKEN/);
      expect(selectedProfile("a", { BANGER_PROFILE: "b" })).toBe("a");
      expect(selectedProfile(undefined, { BANGER_PROFILE: "b" })).toBe("b");
      expect(selectedProfile(undefined, { BANGER_PROFILE: "  " })).toBeUndefined();
      expect(selectedProfile(undefined, {})).toBeUndefined();
      write("{not json");
      expect(resolveToken(HOST, undefined, { ...env, BANGER_TOKEN: "tenv" })?.token).toBe("tenv");
    } finally {
      cleanup();
    }
  });

  it("rejects bad profile names and keeps default in the default slot (AC-5)", () => {
    setup();
    try {
      for (const bad of ["__proto__", "", "Bad", "a".repeat(33), "_x", "-x"]) {
        expect(() => selectedProfile(bad, {}), bad).toThrow(CliError);
        expect(() => saveToken(HOST, "t", "u", env, { profile: bad }), bad).toThrow(CliError);
      }
      expect(selectedProfile("a".repeat(32), {})).toBe("a".repeat(32));
      expect(() => selectedProfile(undefined, { BANGER_PROFILE: "Bad" })).toThrow(/BANGER_PROFILE/);
      saveToken(HOST, "t", "u", env, { profile: "default" });
      expect(read().hosts[HOST]).toEqual({ token: "t", username: "u" });
    } finally {
      cleanup();
    }
  });

  it("lists logins, finds every token, and notices a token shared by two logins", () => {
    setup();
    try {
      write({ hosts: { [HOST]: { token: "t1", username: "u1", profiles: { b: { token: "t2" }, a: { token: " t1 " }, default: { token: "tx" }, Bad: { token: "ty" } } }, "https://other.test": "junk" } });
      expect(listProfiles(env)).toEqual([
        { host: HOST, name: "default", username: "u1" },
        { host: HOST, name: "a" },
        { host: HOST, name: "b" },
      ]);
      expect(allStoredTokens(env).sort()).toEqual(["t1", "t1", "t2", "tx", "ty"]);
      expect(tokenHeldElsewhere(HOST, undefined, env)).toBe(true);
      expect(tokenHeldElsewhere(HOST, "a", env)).toBe(true);
      expect(tokenHeldElsewhere(HOST, "b", env)).toBe(false);
      expect(tokenHeldElsewhere(HOST, "nope", env)).toBe(false);
    } finally {
      cleanup();
    }
  });
  it("treats a root that is not an object as unreadable, and never reads it as empty (AC-RC-18)", () => {
    setup();
    try {
      for (const bad of ["[]", '"text"', "null", "3"]) {
        write(bad);
        expect(() => storedToken(HOST, env), bad).toThrow(CredentialsUnreadableError);
        expect(() => saveToken(HOST, "t", "u", env), bad).toThrow(CredentialsUnreadableError);
        expect(readFileSync(credentialsPath(env), "utf8")).toBe(bad);
      }
    } finally {
      cleanup();
    }
  });

  it("moves an unreadable file aside only while it is still unreadable (AC-RC-18)", () => {
    setup();
    try {
      expect(quarantineCredentials(env)).toBeUndefined();
      write({ hosts: { [HOST]: { token: "t", username: "u" } } });
      expect(quarantineCredentials(env)).toBeUndefined();
      expect(read().hosts[HOST].token).toBe("t");
      write("[1]");
      const moved = quarantineCredentials(env);
      expect(moved).toMatch(/credentials\.json\.corrupt-\d{8}T\d{6}Z$/);
      expect(existsSync(credentialsPath(env))).toBe(false);
      expect(readFileSync(moved as string, "utf8")).toBe("[1]");
      expect(readdirSync(dirname(credentialsPath(env))).filter((n) => n.endsWith(".lock"))).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it("keeps working on a saved key that is spelled differently, and creates the plain one when none is saved (AC-RC-20)", () => {
    setup();
    try {
      const old = "https://EXAMPLE.test:443";
      write({ hosts: { [old]: { token: "t1", username: "u1", profiles: { ci: { token: "t2" } } } } });
      const env2 = { ...env, BANGER_HOST: HOST };
      expect(resolveToken(HOST, undefined, env2)?.token).toBe("t1");
      expect(tokenHeldElsewhere(HOST, "ci", env2)).toBe(false);
      saveToken(HOST, "t3", "u3", env2, { profile: "work" });
      expect(Object.keys(read().hosts)).toEqual([old]);
      expect(Object.keys(read().hosts[old].profiles).sort()).toEqual(["ci", "work"]);
      expect(forgetToken(HOST, env2, "work")).toBe(true);
      expect(listProfiles(env2).map((r) => r.host)).toEqual([old, old]);
      rmSync(credentialsPath(env));
      saveToken(HOST, "t4", "u4", env2);
      expect(Object.keys(read().hosts)).toEqual([HOST]);
    } finally {
      cleanup();
    }
  });

  it("refuses to pick between spellings it cannot tell apart, and picks the one BANGER_HOST was written as (AC-RC-20)", () => {
    setup();
    try {
      write({ hosts: { "https://Example.test": { token: "a" }, "https://example.test:443": { token: "b" } } });
      expect(() => resolveToken(HOST, undefined, { ...env, BANGER_HOST: HOST })).toThrow(CliError);
      expect(resolveToken(HOST, undefined, { ...env, BANGER_HOST: "https://example.test:443" })?.token).toBe("b");
    } finally {
      cleanup();
    }
  });

  it("lets guard refuse under the lock, and says what it replaced (AC-RC-13, AC-RC-23)", () => {
    setup();
    try {
      saveToken(HOST, "first", "u", env, { via: "oauth", profile: "p" });
      const seen: unknown[] = [];
      const second = saveToken(HOST, "second", "u", env, { via: "oauth", profile: "p", guard: (existing) => seen.push(existing) });
      expect(second).toEqual({ replaced: { token: "first", username: "u", via: "oauth" }, replacedSharedElsewhere: false });
      expect(seen).toEqual([{ token: "first", username: "u", via: "oauth" }]);
      expect(() =>
        saveToken(HOST, "third", "other", env, {
          via: "oauth",
          profile: "p",
          guard: (existing) => {
            if (existing?.username !== "other") throw new CliError(2, "refused");
          },
        }),
      ).toThrow("refused");
      expect(read().hosts[HOST].profiles.p.token).toBe("second");
      expect(existsSync(`${credentialsPath(env)}.lock`)).toBe(false);
      saveToken(HOST, "shared", "u", env, { via: "token", profile: "q" });
      saveToken(HOST, "shared", "u", env, { via: "oauth", profile: "p" });
      expect(saveToken(HOST, "next", "u", env, { via: "oauth", profile: "p" }).replacedSharedElsewhere).toBe(true);
    } finally {
      cleanup();
    }
  });
});
