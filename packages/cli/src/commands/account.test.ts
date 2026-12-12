import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentialsPath } from "../platform/client.js";
import { runLogin, runLogout, runProfiles, runWhoami } from "./account.js";

const HOST = "https://example.test";
let root: string;
let out = "";
let err = "";
const saved = { ...process.env };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "banger-account-"));
  process.env = { ...saved, XDG_CONFIG_HOME: join(root, "config"), BANGER_HOST: HOST };
  delete process.env.BANGER_TOKEN;
  delete process.env.BANGER_PROFILE;
  out = "";
  err = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    err += String(chunk);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

/** A site that answers `me` by token (`users`), records every call, and can be made to fail. */
function fakeSite(
  users: Record<string, string>,
  opts: { down?: boolean; displayName?: string; meStatus?: number; revokeStatus?: number; onCall?: (path: string) => void } = {},
) {
  const calls: { path: string; authorization: string | null; body: string }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ path, authorization, body: String(init?.body ?? "") });
    opts.onCall?.(path);
    if (opts.down) throw new TypeError("offline");
    if (path === "/oauth/revoke") return new Response(null, { status: opts.revokeStatus ?? 200 });
    if (path === "/api/v1/me" && opts.meStatus) return Response.json({ error: { code: "unavailable", message: "down" } }, { status: opts.meStatus });
    const username = users[authorization?.replace("Bearer ", "") ?? ""];
    if (!username) return Response.json({ error: { code: "unauthorized", message: "bad token" } }, { status: 401 });
    return Response.json({ username, ...(opts.displayName ? { display_name: opts.displayName } : {}) });
  }) as typeof fetch;
  return { calls, fetchImpl, revoked: () => calls.filter((c) => c.path === "/oauth/revoke").map((c) => new URLSearchParams(c.body).get("token")) };
}

/** Writes the credentials file directly, in the shape a version without profiles wrote. */
function withCredentials(data: unknown) {
  mkdirSync(dirname(credentialsPath()), { recursive: true });
  writeFileSync(credentialsPath(), JSON.stringify(data));
}
const stored = () => JSON.parse(readFileSync(credentialsPath(), "utf8"));

describe("login", () => {
  it("saves under a profile and leaves the default login alone (AC-10)", async () => {
    const site = fakeSite({ a: "sotarok", b: "banger" });
    await runLogin(["--token", "a"], { fetchImpl: site.fetchImpl });
    expect(await runLogin(["--token", "b", "--profile", "org"], { fetchImpl: site.fetchImpl })).toBe(0);
    expect(out).toContain(`logged in to ${HOST} as banger (profile org)`);
    expect(stored().hosts[HOST]).toEqual({ token: "a", username: "sotarok", via: "token", profiles: { org: { token: "b", username: "banger", via: "token" } } });
  });

  it("refuses another account on a saved profile and writes nothing (AC-10)", async () => {
    const site = fakeSite({ a: "sotarok", b: "banger" });
    await runLogin(["--token", "a", "--profile", "work"], { fetchImpl: site.fetchImpl });
    const before = readFileSync(credentialsPath(), "utf8");
    await expect(runLogin(["--token", "b", "--profile", "work"], { fetchImpl: site.fetchImpl })).rejects.toMatchObject({
      exitCode: 2,
      message: expect.stringContaining("run banger logout --profile work first to log in as @banger"),
    });
    expect(readFileSync(credentialsPath(), "utf8")).toBe(before);
    expect(await runLogin(["--token", "a", "--profile", "work"], { fetchImpl: site.fetchImpl })).toBe(0);
  });

  it("points an old default login at a profile, not at logout (AC-10)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "a", username: "sotarok" } } });
    const site = fakeSite({ b: "banger" });
    await expect(runLogin(["--token", "b"], { fetchImpl: site.fetchImpl })).rejects.toThrow(/run banger login --profile <name>; banger logout revokes/);
    expect(stored().hosts[HOST].token).toBe("a");
  });

  it("overwrites a login that has no saved username (AC-10)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "a" } } });
    expect(await runLogin(["--token", "b"], { fetchImpl: fakeSite({ b: "banger" }).fetchImpl })).toBe(0);
    expect(stored().hosts[HOST]).toEqual({ token: "b", username: "banger", via: "token" });
  });

  it("revokes the token the browser just made when it refuses the account (AC-10)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "a", username: "sotarok", via: "oauth" } } });
    const site = fakeSite({ bgr_oauth: "banger" });
    const open = (url: string) => {
      const authorize = new URL(url);
      const back = new URL(authorize.searchParams.get("redirect_uri")!);
      back.search = new URLSearchParams({ code: "c1", state: authorize.searchParams.get("state")! }).toString();
      void fetch(back);
    };
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) =>
      new URL(String(input)).pathname === "/oauth/token" ? Response.json({ access_token: "bgr_oauth" }) : site.fetchImpl(input, init)) as typeof fetch;
    await expect(runLogin([], { fetchImpl, open })).rejects.toMatchObject({ exitCode: 2 });
    expect(site.revoked()).toEqual(["bgr_oauth"]);
    expect(stored().hosts[HOST].token).toBe("a");
  });

  it("checks the profile name before touching the file or the network", async () => {
    const site = fakeSite({});
    await expect(runLogin(["--token", "x", "--profile", "Bad"], { fetchImpl: site.fetchImpl })).rejects.toMatchObject({ exitCode: 2 });
    expect(site.calls).toEqual([]);
    expect(existsSync(credentialsPath())).toBe(false);
  });
});

describe("logout", () => {
  it("removes one profile and keeps the others (AC-9)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "a", username: "s", profiles: { org: { token: "b", username: "o", via: "token" }, w: { token: "c", via: "oauth" } } } } });
    const site = fakeSite({});
    expect(await runLogout(["--profile", "org"], { fetchImpl: site.fetchImpl })).toBe(0);
    expect(out).toContain("(profile org)");
    expect(out).toContain("not revoked");
    expect(site.revoked()).toEqual([]);
    expect(Object.keys(stored().hosts[HOST].profiles)).toEqual(["w"]);
    expect(await runLogout(["--profile", "w"], { fetchImpl: site.fetchImpl })).toBe(0);
    expect(site.revoked()).toEqual(["c"]);
    expect(await runLogout([], { fetchImpl: site.fetchImpl })).toBe(0);
    expect(site.revoked()).toEqual(["c", "a"]);
    expect(existsSync(credentialsPath())).toBe(false);
  });

  it("logging out of the default login keeps the named ones (AC-9)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "a", username: "s", profiles: { org: { token: "b", via: "token" } } } } });
    await runLogout([], { fetchImpl: fakeSite({}).fetchImpl });
    expect(stored().hosts[HOST]).toEqual({ profiles: { org: { token: "b", via: "token" } } });
  });

  it("sends a revoke for a login without via, as before (AC-2)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "a", username: "s" } } });
    const site = fakeSite({});
    await runLogout([], { fetchImpl: site.fetchImpl });
    expect(site.revoked()).toEqual(["a"]);
  });

  it("does not revoke a token another login holds (AC-9)", async () => {
    for (const via of [undefined, "oauth"]) {
      withCredentials({ hosts: { [HOST]: { token: "a", ...(via ? { via } : {}), profiles: { org: { token: "a", via: "token" } } } } });
      const site = fakeSite({});
      await runLogout([], { fetchImpl: site.fetchImpl });
      expect(site.revoked()).toEqual([]);
      expect(out).toContain("saved under another login");
      out = "";
    }
    withCredentials({ hosts: { [HOST]: { token: "a", profiles: { org: { token: "b", via: "token" } } } } });
    const site = fakeSite({});
    await runLogout([], { fetchImpl: site.fetchImpl });
    expect(site.revoked()).toEqual(["a"]);

    for (const via of [undefined, "oauth"]) {
      withCredentials({ hosts: { [HOST]: { token: "a", ...(via ? { via } : {}), profiles: { org: { token: "a", via: "token" } } } } });
      out = "";
      const shared = fakeSite({});
      await runLogout(["--profile", "org"], { fetchImpl: shared.fetchImpl });
      expect(shared.revoked()).toEqual([]);
      expect(out).toContain("added with --token");
    }
  });

  it("says so when there is nothing to log out of, and moves an unreadable file aside", async () => {
    await runLogout(["--profile", "x"], { fetchImpl: fakeSite({}).fetchImpl });
    expect(out).toContain(`profile x is not logged in to ${HOST}`);
    mkdirSync(dirname(credentialsPath()), { recursive: true });
    writeFileSync(credentialsPath(), "{nope");
    out = "";
    await runLogout([], { fetchImpl: fakeSite({}).fetchImpl });
    expect(out).toContain("its tokens were not revoked");
    expect(existsSync(credentialsPath())).toBe(false);
  });
});

describe("whoami", () => {
  it("shows the site, the source and the account, and never the token (AC-6, AC-2)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "secret-a", username: "sotarok" } } });
    const site = fakeSite({ "secret-a": "sotarok" }, { displayName: "Sota" });
    expect(await runWhoami([], { fetchImpl: site.fetchImpl })).toBe(0);
    expect(out).toBe(`site: ${HOST}\ntoken: profile default\naccount: @sotarok (Sota)\n`);
    process.env.BANGER_TOKEN = "secret-env";
    out = "";
    expect(await runWhoami([], { fetchImpl: fakeSite({ "secret-env": "banger" }).fetchImpl })).toBe(0);
    expect(out).toContain("token: BANGER_TOKEN");
    expect(out + err).not.toContain("secret");
  });

  it("warns when the site says another account than the one saved (AC-6)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "a", username: "old" } } });
    expect(await runWhoami([], { fetchImpl: fakeSite({ a: "new" }).fetchImpl })).toBe(0);
    expect(err).toContain("warning: profile default was saved as @old; the site says @new");
  });

  it("exits 2 on a refused token, 1 with (unverified) when the site is down, 2 when logged out (AC-6)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "a", username: "sotarok", profiles: { org: { token: "b", username: "banger" } } } } });
    await expect(runWhoami(["--profile", "org"], { fetchImpl: fakeSite({}).fetchImpl })).rejects.toMatchObject({
      exitCode: 2,
      message: expect.stringContaining("did not accept the token of profile org; run banger login --profile org --token <token> again"),
    });
    expect(out).not.toContain("account:");
    await expect(runWhoami(["--profile", "org"], { fetchImpl: fakeSite({}, { down: true }).fetchImpl })).rejects.toMatchObject({ exitCode: 1 });
    expect(out).toContain("account: @banger (unverified)");
    rmSync(credentialsPath());
    await expect(runWhoami([], { fetchImpl: fakeSite({}).fetchImpl })).rejects.toMatchObject({ exitCode: 2 });
  });

  it("does not fall back to the default login for a profile that is not saved (AC-5)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "a", username: "sotarok" } } });
    const site = fakeSite({ a: "sotarok" });
    await expect(runWhoami(["--profile", "nope"], { fetchImpl: site.fetchImpl })).rejects.toMatchObject({ exitCode: 2 });
    expect(site.calls).toEqual([]);
  });
});

describe("profiles", () => {
  it("lists the saved logins without the network or the tokens (AC-7)", async () => {
    withCredentials({ hosts: { [HOST]: { token: "secret-a", username: "sotarok", profiles: { org: { token: "secret-b", username: "banger" }, a: { token: "secret-c" } } } } });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(await runProfiles([])).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(out).toBe(`${HOST}  default  @sotarok\n${HOST}  a        (account name not saved)\n${HOST}  org      @banger\n`);
  });

  it("explains an empty list (AC-7)", async () => {
    expect(await runProfiles([])).toBe(0);
    expect(out).toBe("no saved logins; run banger login\n");
  });
});

/** Logs in through the browser: the site gives `bgr_oauth` for the code. */
function browser(site: ReturnType<typeof fakeSite>) {
  const open = (url: string) => {
    const authorize = new URL(url);
    const back = new URL(authorize.searchParams.get("redirect_uri")!);
    back.search = new URLSearchParams({ code: "c1", state: authorize.searchParams.get("state")! }).toString();
    void fetch(back);
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) =>
    new URL(String(input)).pathname === "/oauth/token" ? Response.json({ access_token: "bgr_oauth" }) : site.fetchImpl(input, init)) as typeof fetch;
  return { fetchImpl, open };
}

describe("the token a browser login made (AC-RC-12)", () => {
  it("is revoked once when asking who it is fails, or the account is refused", async () => {
    for (const site of [fakeSite({}), fakeSite({ bgr_oauth: "x" }, { meStatus: 503 })]) {
      await expect(runLogin([], browser(site))).rejects.toMatchObject({ exitCode: 2 });
      expect(site.revoked()).toEqual(["bgr_oauth"]);
    }
    withCredentials({ hosts: { [HOST]: { token: "a", username: "sotarok", via: "token" } } });
    const other = fakeSite({ bgr_oauth: "banger" });
    await expect(runLogin([], browser(other))).rejects.toMatchObject({ exitCode: 2 });
    expect(other.revoked()).toEqual(["bgr_oauth"]);
  });

  it("is revoked when the credentials file cannot be read, or saving fails", async () => {
    withCredentials("not an object");
    const unreadable = fakeSite({ bgr_oauth: "sotarok" });
    await expect(runLogin([], browser(unreadable))).rejects.toMatchObject({ name: "CredentialsUnreadableError" });
    expect(unreadable.revoked()).toEqual(["bgr_oauth"]);

    rmSync(dirname(credentialsPath()), { recursive: true });
    writeFileSync(dirname(credentialsPath()), "a file where the folder should be");
    const full = fakeSite({ bgr_oauth: "sotarok" });
    await expect(runLogin([], browser(full))).rejects.toMatchObject({ exitCode: 2 });
    expect(full.revoked()).toEqual(["bgr_oauth"]);
  });

  it("is not revoked when it was given with --token", async () => {
    const site = fakeSite({});
    await expect(runLogin(["--token", "typed"], { fetchImpl: site.fetchImpl })).rejects.toMatchObject({ exitCode: 2 });
    withCredentials({ hosts: { [HOST]: { token: "a", username: "sotarok", via: "token" } } });
    const other = fakeSite({ typed: "banger" });
    await expect(runLogin(["--token", "typed"], { fetchImpl: other.fetchImpl })).rejects.toMatchObject({ exitCode: 2 });
    expect(site.revoked()).toEqual([]);
    expect(other.revoked()).toEqual([]);
  });

  it("keeps the first error and warns when the revoke fails too", async () => {
    const site = fakeSite({}, { revokeStatus: 500 });
    await expect(runLogin([], browser(site))).rejects.toThrow(/did not accept the token/);
    expect(err).toContain("warning: could not revoke the new token");
  });
});

describe("the previous token of the same account (AC-RC-13, AC-RC-23)", () => {
  const relogin = (stored: unknown, opts: { revokeStatus?: number } = {}) => {
    withCredentials({ hosts: { [HOST]: stored } });
    const site = fakeSite({ bgr_oauth: "sotarok", old: "sotarok", other: "banger" }, opts);
    return { site, done: runLogin([], browser(site)) };
  };

  it("is revoked after the new one is saved", async () => {
    const { site, done } = relogin({ token: "old", username: "sotarok", via: "oauth" });
    expect(await done).toBe(0);
    expect(site.revoked()).toEqual(["old"]);
    expect(stored().hosts[HOST].token).toBe("bgr_oauth");
  });

  it("is kept when it was typed in, has no name, is another account's, is the same string, or another login holds it", async () => {
    const cases: [string, unknown][] = [
      ["typed", { token: "old", username: "sotarok", via: "token" }],
      ["no name", { token: "old", via: "oauth" }],
      ["same string", { token: "bgr_oauth", username: "sotarok", via: "oauth" }],
      ["shared", { token: "old", username: "sotarok", via: "oauth", profiles: { ci: { token: "old", via: "token" } } }],
    ];
    for (const [name, entry] of cases) {
      const { site, done } = relogin(entry);
      expect(await done, name).toBe(0);
      expect(site.revoked(), name).toEqual([]);
    }
    const { site, done } = relogin({ token: "old", username: "banger", via: "oauth" });
    await expect(done).rejects.toMatchObject({ exitCode: 2 });
    expect(site.revoked()).toEqual(["bgr_oauth"]);
  });

  it("still succeeds, with a warning, when it cannot be revoked", async () => {
    const { done } = relogin({ token: "old", username: "sotarok", via: "oauth" }, { revokeStatus: 500 });
    expect(await done).toBe(0);
    expect(err).toContain("warning: could not revoke the previous token");
    expect(stored().hosts[HOST].token).toBe("bgr_oauth");
  });

  it("revokes what the login before it saved, when two browser logins follow each other", async () => {
    expect(await runLogin([], browser(fakeSite({ bgr_oauth: "sotarok" })))).toBe(0);
    const site = fakeSite({ bgr_second: "sotarok" });
    const { open } = browser(site);
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) =>
      new URL(String(input)).pathname === "/oauth/token" ? Response.json({ access_token: "bgr_second" }) : site.fetchImpl(input, init)) as typeof fetch;
    expect(await runLogin([], { fetchImpl, open })).toBe(0);
    expect(site.revoked()).toEqual(["bgr_oauth"]);
    expect(stored().hosts[HOST].token).toBe("bgr_second");
  });
});

describe("no lock while talking to the site (AC-RC-16)", () => {
  it("leaves credentials.json.lock out of the requests", async () => {
    const lock = `${credentialsPath()}.lock`;
    const seen: boolean[] = [];
    const site = fakeSite({ bgr_oauth: "sotarok", old: "sotarok" }, { onCall: (path) => path !== "/oauth/token" && seen.push(existsSync(lock)) });
    withCredentials({ hosts: { [HOST]: { token: "old", username: "sotarok", via: "oauth" } } });
    expect(await runLogin([], browser(site))).toBe(0);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every((held) => !held)).toBe(true);
    expect(existsSync(lock)).toBe(false);
  });
});

describe("logout of a file that cannot be read (AC-RC-18)", () => {
  it("moves it aside as it is, with the same mode, and never over an earlier one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-13T01:02:03Z"));
    try {
      for (const bad of ["{nope", "[]", "null", '"text"']) {
        mkdirSync(dirname(credentialsPath()), { recursive: true });
        writeFileSync(credentialsPath(), bad, { mode: 0o644 });
        out = "";
        expect(await runLogout([], { fetchImpl: fakeSite({}).fetchImpl })).toBe(0);
        expect(existsSync(credentialsPath())).toBe(false);
        expect(out).toContain("were not revoked");
        expect(out).toContain("credentials.json.corrupt-20261213T010203Z");
      }
      const moved = readdirSync(dirname(credentialsPath())).filter((n) => n.includes(".corrupt-")).sort();
      expect(moved).toEqual([
        "credentials.json.corrupt-20261213T010203Z",
        "credentials.json.corrupt-20261213T010203Z-2",
        "credentials.json.corrupt-20261213T010203Z-3",
        "credentials.json.corrupt-20261213T010203Z-4",
      ]);
      for (const name of moved) expect(statSync(join(dirname(credentialsPath()), name)).mode & 0o777).toBe(0o600);
      expect(readFileSync(join(dirname(credentialsPath()), moved[0]), "utf8")).toBe("{nope");
    } finally {
      vi.useRealTimers();
    }
  });
});
