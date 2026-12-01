import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  forgetToken,
  listProfiles,
  PlatformClient,
  platformHost,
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
});
