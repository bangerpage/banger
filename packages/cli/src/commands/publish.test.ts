import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CliError } from "../errors.js";
import { credentialsPath, saveToken } from "../platform/client.js";
import { runLogin, runLogout } from "./account.js";
import { formatSize, limitProblems, LIMITS, listDeck, readDeck, runPublish, slugFrom } from "./publish.js";

let root: string;
let deck: string;
const saved = { ...process.env };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "banger-publish-"));
  deck = join(root, "My Talk");
  mkdirSync(join(deck, "assets"), { recursive: true });
  writeFileSync(join(deck, "index.html"), "<bang-root></bang-root>");
  writeFileSync(join(deck, "assets", "a.png"), "png");
  writeFileSync(join(deck, "notes.md"), "not sent");
  mkdirSync(join(deck, "node_modules", "x"), { recursive: true });
  writeFileSync(join(deck, "node_modules", "x", "i.js"), "skip");
  writeFileSync(join(deck, ".env"), "SECRET=1");
  process.env = { ...saved, XDG_CONFIG_HOME: join(root, "config"), BANGER_HOST: "https://example.test" };
  delete process.env.BANGER_TOKEN;
  delete process.env.BANGER_PROFILE;
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

interface Call {
  method: string;
  url: string;
  body: unknown;
  authorization: string | null;
}

interface SiteOptions {
  /** The username a token belongs to; a token not listed here is sotarok's. */
  accounts?: Record<string, string>;
  /** Decks that already exist, as `<username>/<slug>`. */
  decks?: string[];
  meStatus?: number;
  /** Fails `PUT /api/v1/decks/<slug>`; 0 is a network failure. */
  updateStatus?: number;
  /** The error code of a failed `PUT`, instead of the one the status implies. */
  updateCode?: string;
  /** Fails `POST /api/v1/decks` with this status as `not_found`. */
  createStatus?: number;
  /** Called while the files are being uploaded. */
  onUpload?: () => void;
  /** Called first thing when a `POST` / `PUT` of a deck arrives. */
  onDeckRequest?: () => void;
  /** The n-th (from 1) `POST` / `PUT` of a deck is done and kept by the site, and its answer is lost. */
  loseResponse?: number;
  /** A `POST` / `PUT` that worked answers 200 with this body instead. */
  badResult?: unknown;
  /** `GET /api/v1/me` answers 200 with this body instead of the username. */
  meBody?: unknown;
  /** `POST /api/v1/uploads` fails with this status, or answers 200 with this body. */
  uploadsStatus?: number;
  uploadsBody?: unknown;
  /** The blobs `POST /api/v1/uploads` asks for, instead of one per file offered. */
  planUploads?: (files: PlanBlob[]) => PlanBlob[];
}

interface PlanBlob {
  path: string;
  sha256: string;
  size?: number;
}

/** A fake banger.page that keeps decks per account, like the real one: a slug is looked up inside the token's account. */
function fakeSite(opts: SiteOptions = {}) {
  const calls: Call[] = [];
  const decks = new Set(opts.decks ?? []);
  let version = 0;
  let writes = 0;
  /** What the site answered to each `<user>/<slug>` and `idempotency_key`, which it answers again without making a version. */
  const answered = new Map<string, { status: number; data: unknown }>();
  const json = (status: number, data: unknown) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ method, url, body, authorization });
    const path = new URL(url).pathname;
    const user = opts.accounts?.[authorization?.replace("Bearer ", "") ?? ""] ?? "sotarok";
    if (path === "/oauth/token") {
      const form = new URLSearchParams(String(init?.body));
      if (form.get("code") !== "c1" || !form.get("code_verifier") || form.get("client_id") !== "banger-cli") {
        return json(400, { error: "invalid_grant", error_description: "bad code" });
      }
      return json(200, { access_token: "bgr_oauth", token_type: "bearer", scope: "publish read" });
    }
    if (path === "/oauth/revoke") return new Response(null, { status: 200 });
    if (path === "/api/v1/me") return opts.meStatus ? json(opts.meStatus, { error: { code: "unauthorized", message: "bad token" } }) : json(200, opts.meBody !== undefined ? opts.meBody : { username: user });
    if (path === "/api/v1/uploads") {
      if (opts.uploadsStatus) return json(opts.uploadsStatus, { error: { code: "unavailable", message: "uploads down" } });
      if (opts.uploadsBody !== undefined) return json(200, opts.uploadsBody);
      const files = (body as { files: PlanBlob[] }).files;
      opts.onUpload?.();
      return json(200, { upload_id: "u1", uploads: (opts.planUploads?.(files) ?? files).map((f) => ({ path: f.path, sha256: f.sha256, method: "PUT", url: `https://example.test/api/uploads/u1/${f.sha256}?t=x` })), already_stored: 0 });
    }
    if (path.startsWith("/api/uploads/")) return new Response(null, { status: 204 });
    const isPost = path === "/api/v1/decks" && method === "POST";
    const isPut = path.startsWith("/api/v1/decks/") && method === "PUT";
    if (isPost || isPut) {
      opts.onDeckRequest?.();
      writes += 1;
      const slug = isPost ? (body as { slug?: string }).slug : decodeURIComponent(path.split("/").pop()!);
      const key = (body as { idempotency_key?: string }).idempotency_key;
      const remembered = slug !== undefined && key !== undefined ? `${user}/${slug}|${key}` : undefined;
      const keep = (status: number, data: unknown) => {
        if (remembered) answered.set(remembered, { status, data });
        return json(status, data);
      };
      const response = ((): Response => {
        const again = remembered ? answered.get(remembered) : undefined;
        if (again) return json(again.status, again.data);
        if (isPost) {
          const created = slug ?? "auto-slug";
          if (opts.createStatus) return json(opts.createStatus, { error: { code: "not_found", message: "create failed" } });
          if (decks.has(`${user}/${created}`)) return json(409, { error: { code: "slug_taken", message: `${created} is taken` } });
          decks.add(`${user}/${created}`);
          version = 1;
          return keep(201, { url: `https://example.test/${user}/${created}`, slug: created, version });
        }
        if (opts.updateStatus === 0) throw new TypeError("fetch failed");
        if (opts.updateStatus) {
          const code = opts.updateCode ?? (opts.updateStatus === 403 ? "forbidden" : opts.updateStatus === 404 ? "not_found" : "unavailable");
          return json(opts.updateStatus, { error: { code, message: "update failed" } });
        }
        if (!decks.has(`${user}/${slug}`)) return json(404, { error: { code: "not_found", message: "no such deck" } });
        version += 1;
        return keep(200, { url: `https://example.test/${user}/${slug}`, slug, version });
      })();
      if (opts.loseResponse === writes) throw new TypeError("fetch failed");
      if (opts.badResult !== undefined && response.ok) return json(200, opts.badResult);
      return response;
    }
    return json(404, { error: { code: "not_found", message: "no route" } });
  }) as typeof fetch;
  return { calls, fetchImpl, decks };
}

describe("listDeck and readDeck", () => {
  it("lists index.html and accepted files, and leaves out dotfiles, node_modules and other kinds", () => {
    const { files, skipped, leftOut } = listDeck(deck);
    expect(files.map((f) => f.path)).toEqual(["assets/a.png", "index.html"]);
    expect(files[0].size).toBe(3);
    expect(skipped).toEqual(["notes.md"]);
    expect(leftOut).toEqual([]);
  });

  it("fixes the bytes, size and sha256 of each file in one read", () => {
    const read = vi.fn((abs: string) => readFileSync(abs));
    const files = readDeck(listDeck(deck).files, read);
    expect(read).toHaveBeenCalledTimes(2);
    expect(files[0].body.toString()).toBe("png");
    expect(files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(files[0].size).toBe(files[0].body.length);
  });

  it("needs an index.html", () => {
    rmSync(join(deck, "index.html"));
    expect(() => listDeck(deck)).toThrow(CliError);
  });

  it("lists a symbolic link as not sent", () => {
    symlinkSync(join(deck, "assets", "a.png"), join(deck, "link.png"));
    const { files, skipped } = listDeck(deck);
    expect(files.map((f) => f.path)).not.toContain("link.png");
    expect(skipped).toContain("link.png");
  });

  it("stops with exit 2 when index.html is a symbolic link (AC-PUB-14)", () => {
    rmSync(join(deck, "index.html"));
    writeFileSync(join(root, "real.html"), "<bang-root></bang-root>");
    symlinkSync(join(root, "real.html"), join(deck, "index.html"));
    expect(() => listDeck(deck)).toThrow(expect.objectContaining({ exitCode: 2 }));
  });

  it("lists the same files as before for a plain deck (AC-PUB-4)", () => {
    mkdirSync(join(deck, "fonts"));
    mkdirSync(join(deck, "data"));
    mkdirSync(join(deck, "sub"));
    for (const f of ["assets/b.SVG", "fonts/x.woff2", "data/c.json", "deck.pdf", "deck.ja.pdf", "sub/page.html"]) writeFileSync(join(deck, f), "x");
    const { files, skipped, leftOut } = listDeck(deck);
    expect(files.map((f) => f.path)).toEqual(["assets/a.png", "assets/b.SVG", "data/c.json", "deck.ja.pdf", "deck.pdf", "fonts/x.woff2", "index.html"]);
    expect(skipped).toEqual(["notes.md", "sub/page.html"]);
    expect(leftOut).toEqual([]);
  });

  it("lists the repository examples as before (AC-PUB-4)", () => {
    const examples = join(dirname(fileURLToPath(import.meta.url)), "../../../../examples");
    const expected: Record<string, string[]> = {
      minimal: ["assets/banger-mark.svg", "index.html"],
      "whats-new-0.4.0": ["images/diff.png", "images/sheet.png", "index.html"],
      nested: ["index.html"],
      showcase: ["index.html"],
      "whats-new-0.5.0": ["index.html"],
    };
    for (const [name, paths] of Object.entries(expected)) {
      const { files, leftOut } = listDeck(join(examples, name));
      expect(files.map((f) => f.path), name).toEqual(paths);
      expect(leftOut, name).toEqual([]);
    }
  });
});

describe("what is selected (AC-PUB-1, 2, 3, 13)", () => {
  const stderrText = () => vi.mocked(process.stderr.write).mock.calls.map((c) => String(c[0])).join("");
  const dry = async (...args: string[]) => {
    process.env.BANGER_TOKEN = "bgr_env";
    return runPublish([deck, "--skip-check", "--dry-run", ...args], fakeSite().fetchImpl);
  };
  const put = (rel: string, text = "x") => {
    mkdirSync(dirname(join(deck, rel)), { recursive: true });
    writeFileSync(join(deck, rel), text);
  };
  const listed = () => stdoutText().split("\n").filter((l) => l.startsWith("  ")).map((l) => l.trim().split(/\s+/)[0]);

  it("leaves out what banger snap wrote, and says why (AC-PUB-1)", async () => {
    for (const rel of ["snap/stop-000-step-000.png", "snap/ja/stop-0012-step-003.png", "snap/sheet-01.png", "snap/diff-100.png", "deck.pdf", "deck.ja.pdf", "images/diff.png"]) put(rel);
    expect(await dry()).toBe(0);
    expect(listed()).toEqual(["assets/a.png", "deck.ja.pdf", "deck.pdf", "images/diff.png", "index.html"]);
    expect(stderrText()).toContain("not sent (generated by banger snap): snap/diff-100.png, snap/ja/stop-0012-step-003.png, snap/sheet-01.png, snap/stop-000-step-000.png");
  });

  it("applies .bangerignore, with the line and rule in the reason, and ! brings snap output back (AC-PUB-2)", async () => {
    put("notes.pdf");
    put("unused.json");
    put("snap/stop-000-step-000.png");
    put(".bangerignore", "# c\nnotes.pdf\nunused.json\n!snap/**\n");
    expect(await dry()).toBe(0);
    expect(listed()).toEqual(["assets/a.png", "index.html", "snap/stop-000-step-000.png"]);
    const err = stderrText();
    expect(err).toContain("not sent (.bangerignore line 2: notes.pdf): notes.pdf");
    expect(err).toContain("not sent (.bangerignore line 3: unused.json): unused.json");
    expect(err).not.toContain("generated by banger snap");
  });

  it("refuses a rule that leaves out index.html, a bad rule, and cannot send notes.md (AC-PUB-2)", async () => {
    put(".bangerignore", "a.png\nindex.html\n");
    const error = await failure(dry());
    expect(error).toMatchObject({ exitCode: 2 });
    expect(error.message).toContain("line 2");
    put(".bangerignore", "a[1].png\n");
    expect(await failure(dry())).toMatchObject({ exitCode: 2 });
    put(".bangerignore", "!notes.md\n");
    expect(await dry()).toBe(0);
    expect(listed()).not.toContain("notes.md");
    expect(stderrText()).toContain("notes.md");
  });

  it("advises about files nothing mentions, without changing the result (AC-PUB-3)", async () => {
    put("index.html", '<img src="assets/a.png"><script src="app.js"></script>');
    put("app.js", 'fetch("data/c.json")');
    put("data/c.json", "{}");
    put("fonts/x.woff2");
    put("theme.json", '{"fontFiles": [{"src": "fonts/x.woff2"}]}');
    put("deck.pdf");
    put("notes.pdf");
    put("unused.json");
    process.env.BANGER_TOKEN = "bgr_env";
    const check = async () => ({ ok: true, stops: 1, warnings: [], failed: [], notes: [] });
    expect(await runPublish([deck, "--dry-run", "--strict"], fakeSite().fetchImpl, { check })).toBe(0);
    expect(listed()).toContain("notes.pdf");
    const advice = stderrText().split("\n").find((l) => l.startsWith("sent, but nothing in the deck mentions"))!;
    expect(advice).toContain("notes.pdf, theme.json, unused.json");
    expect(advice).not.toMatch(/woff2|c\.json|deck\.pdf|a\.png|app\.js/);
  });

  it("warns when a file that is not sent is named by the deck (AC-PUB-13)", async () => {
    put("index.html", '<img src="snap/stop-000-step-000.png"><img src=assets/old.png/>');
    put("assets/old.png");
    put("snap/stop-000-step-000.png");
    put(".bangerignore", "assets/old.png\n");
    expect(await dry()).toBe(0);
    expect(stderrText()).toContain("warning: not sent, but the deck mentions: assets/old.png, snap/stop-000-step-000.png");
  });

  it("warns also with a thousand generated images, and not when nothing names them (AC-PUB-13)", async () => {
    for (let i = 0; i < 1000; i++) put(`snap/stop-${String(i).padStart(3, "0")}-step-000.png`);
    expect(await dry()).toBe(0);
    expect(stderrText()).not.toContain("warning: not sent");
    expect(stderrText()).toContain("and 980 more");
    put("index.html", '<img src="snap/stop-500-step-000.png">');
    vi.mocked(process.stderr.write).mockClear();
    expect(await dry()).toBe(0);
    expect(stderrText()).toContain("warning: not sent, but the deck mentions: snap/stop-500-step-000.png");
  });

  it("does not see a name built from strings (AC-PUB-13, known limit)", async () => {
    put("index.html", "const dir = 'snap'; img.src = `${dir}/sheet-01.png`;");
    put("snap/sheet-01.png");
    expect(await dry()).toBe(0);
    expect(stderrText()).not.toContain("warning: not sent");
  });
});

describe("limits and slugs", () => {
  it("names each limit that is exceeded", () => {
    const big = { path: "index.html", sha256: "a", size: LIMITS.html + 1 };
    expect(limitProblems([big])).toEqual(["index.html is 2.0 MB; the limit is 2.0 MB"]);
    expect(limitProblems([{ ...big, size: 10 }])).toEqual([]);
  });

  it("makes a slug from a directory name", () => {
    expect(slugFrom("My Talk")).toBe("my-talk");
    expect(slugFrom("YAPC::Tokyo 2026!")).toBe("yapc-tokyo-2026");
    expect(slugFrom("日本語")).toBe("");
  });

  it("keeps a slug a fixed point, even when the cut lands on a hyphen (AC-PUB-9)", async () => {
    const cut = `${"a".repeat(59)} b`;
    expect(slugFrom(cut)).toBe("a".repeat(59));
    let seed = 12345;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
    const alphabet = ["a", "B", "-", " ", "日", "_", "9", "."];
    const samples = [cut, ...Array.from({ length: 2000 }, () => Array.from({ length: next() % 131 }, () => alphabet[next() % alphabet.length]).join(""))];
    for (const x of samples) {
      const slug = slugFrom(x);
      expect(slugFrom(slug)).toBe(slug);
      expect(slug.length).toBeLessThanOrEqual(60);
      expect(slug).toMatch(/^([a-z0-9]+(-[a-z0-9]+)*)?$/);
    }
    expect(await runPublish([deck, "--slug", slugFrom(cut), "--dry-run", "--skip-check"], fakeSite().fetchImpl)).toBe(0);
  });
});

describe("login and logout", () => {
  it("checks the token, stores it readable only by the user, and forgets it on logout", async () => {
    const site = fakeSite();
    expect(await runLogin(["--token", "bgr_x"], { fetchImpl: site.fetchImpl })).toBe(0);
    const file = credentialsPath();
    expect(JSON.parse(readFileSync(file, "utf8")).hosts["https://example.test"]).toEqual({ token: "bgr_x", username: "sotarok", via: "token" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await runLogout([], { fetchImpl: site.fetchImpl })).toBe(0);
    expect(() => statSync(file)).toThrow();
    expect(site.calls.some((c) => c.url.endsWith("/oauth/revoke"))).toBe(false);
  });

  it("logout moves a credentials file that cannot be read aside (AC-RC-18)", async () => {
    const file = credentialsPath();
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "{not json");
    expect(await runLogout([], { fetchImpl: fakeSite().fetchImpl })).toBe(0);
    expect(existsSync(file)).toBe(false);
    const moved = readdirSync(dirname(file)).filter((name) => name.startsWith("credentials.json.corrupt-"));
    expect(moved).toHaveLength(1);
    expect(readFileSync(join(dirname(file), moved[0]), "utf8")).toBe("{not json");
    expect(stdoutText()).toContain(moved[0]);
  });

  it("logs in through the browser with PKCE and stores the token the site returns", async () => {
    const site = fakeSite();
    let authorize: URL | undefined;
    const open = (url: string) => {
      authorize = new URL(url);
      const back = new URL(authorize.searchParams.get("redirect_uri")!);
      back.search = new URLSearchParams({ code: "c1", state: authorize.searchParams.get("state")! }).toString();
      void fetch(back);
    };
    expect(await runLogin([], { fetchImpl: site.fetchImpl, open })).toBe(0);
    expect(authorize!.pathname).toBe("/authorize");
    expect(authorize!.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize!.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(JSON.parse(readFileSync(credentialsPath(), "utf8")).hosts["https://example.test"]).toMatchObject({ token: "bgr_oauth", via: "oauth" });
  });

  it("stops when the person does not allow the login in the browser", async () => {
    const open = (url: string) => {
      const authorize = new URL(url);
      const back = new URL(authorize.searchParams.get("redirect_uri")!);
      back.search = new URLSearchParams({ error: "access_denied", state: authorize.searchParams.get("state")! }).toString();
      void fetch(back);
    };
    await expect(runLogin([], { fetchImpl: fakeSite().fetchImpl, open })).rejects.toThrow(/not allowed/);
  });

  it("refuses a token the site does not accept, and stores nothing", async () => {
    await expect(runLogin(["--token", "bad"], { fetchImpl: fakeSite({ meStatus: 401 }).fetchImpl })).rejects.toMatchObject({ exitCode: 2 });
    expect(() => statSync(credentialsPath())).toThrow();
  });
});

describe("runPublish", () => {
  it("is a usage error without a token", async () => {
    await expect(runPublish([deck, "--skip-check"], fakeSite().fetchImpl)).rejects.toMatchObject({ exitCode: 2 });
  });

  it("publishes with a slug from the directory, then updates the same deck", async () => {
    process.env.BANGER_TOKEN = "bgr_env";
    const site = fakeSite();
    expect(await runPublish([deck, "--skip-check"], site.fetchImpl)).toBe(0);
    const upload = site.calls.find((c) => c.url.endsWith("/api/v1/uploads"))!;
    expect((upload.body as { files: unknown[] }).files).toHaveLength(2);
    expect(site.calls.filter((c) => c.url.includes("/api/uploads/u1/"))).toHaveLength(2);
    const created = site.calls.find((c) => c.method === "POST" && c.url.endsWith("/api/v1/decks"))!;
    expect(created.body).toMatchObject({ upload_id: "u1", slug: "my-talk", strict: false });
    const state = JSON.parse(readFileSync(join(deck, ".banger", "deck.json"), "utf8"));
    const record = { slug: "my-talk", url: "https://example.test/sotarok/my-talk" };
    expect(state.decks["https://example.test"]).toEqual({ ...record, accounts: { sotarok: record } });

    expect(await runPublish([deck, "--skip-check"], site.fetchImpl)).toBe(0);
    expect(site.calls.at(-1)).toMatchObject({ method: "PUT", url: "https://example.test/api/v1/decks/my-talk" });
    expect(site.calls.some((c) => c.url.includes(".banger"))).toBe(false);
  });

  it("lists the same files in a dry run as a publish offers, and calls nothing (AC-PUB-5)", async () => {
    process.env.BANGER_TOKEN = "bgr_env";
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const dry = fakeSite();
    expect(await runPublish([deck, "--skip-check", "--dry-run"], dry.fetchImpl)).toBe(0);
    expect(dry.calls).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    const lines = stdoutText().split("\n").filter((l) => l.startsWith("  "));
    const site = fakeSite();
    vi.mocked(process.stdout.write).mockClear();
    expect(await runPublish([deck, "--skip-check"], site.fetchImpl)).toBe(0);
    const offered = (site.calls.find((c) => c.url.endsWith("/api/v1/uploads"))!.body as { files: { path: string; size: number }[] }).files;
    expect(lines.map((l) => l.trim().split(/\s+/).join(" "))).toEqual(offered.map((f) => `${f.path} ${formatSize(f.size)}`));
  });

  it("fails on a limit before reading any file (AC-PUB-6)", async () => {
    process.env.BANGER_TOKEN = "bgr_env";
    const readFile = vi.fn((abs: string) => readFileSync(abs));
    for (let i = 0; i < 201; i++) writeFileSync(join(deck, `f${i}.json`), "{}");
    await expect(runPublish([deck, "--skip-check"], fakeSite().fetchImpl, { readFile })).rejects.toMatchObject({ exitCode: 1 });
    expect(readFile).not.toHaveBeenCalled();
    expect(stdoutText()).toContain("files, ");

    const big = join(root, "Big");
    mkdirSync(big);
    writeFileSync(join(big, "index.html"), "<bang-root></bang-root>");
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(big, `v${i}.mp4`), "");
      truncateSync(join(big, `v${i}.mp4`), 9 * 1024 * 1024);
    }
    const error = await failure(runPublish([big, "--skip-check"], fakeSite().fetchImpl, { readFile }));
    expect(error).toMatchObject({ exitCode: 1 });
    expect(error.message).toContain("the limit is 50.0 MB");
    expect(readFile).not.toHaveBeenCalled();
  });

  it("sends the bytes that were fixed, even when a file changes later (AC-PUB-7a)", async () => {
    process.env.BANGER_TOKEN = "bgr_env";
    const puts: { url: string; body: string }[] = [];
    const site = fakeSite({ onUpload: () => writeFileSync(join(deck, "assets", "a.png"), "changed") });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes("/api/uploads/u1/") && init?.body) puts.push({ url: String(input), body: Buffer.from(init.body as Uint8Array).toString() });
      return site.fetchImpl(input, init);
    }) as typeof fetch;
    expect(await runPublish([deck, "--skip-check"], fetchImpl)).toBe(0);
    expect(puts.map((p) => p.body).sort()).toEqual(["<bang-root></bang-root>", "png"]);
    for (const put of puts) expect(new URL(put.url).pathname.split("/").pop()).toBe(createHash("sha256").update(put.body).digest("hex"));
  });

  it("stops before uploading when the disk differs after the check (AC-PUB-7b)", async () => {
    process.env.BANGER_TOKEN = "bgr_env";
    const cases: [string, () => void][] = [
      ["changed", () => writeFileSync(join(deck, "assets", "a.png"), "pnG")],
      ["added", () => writeFileSync(join(deck, "assets", "new.png"), "n")],
      ["removed", () => rmSync(join(deck, "assets", "a.png"))],
      ["index removed", () => rmSync(join(deck, "index.html"))],
    ];
    for (const [name, change] of cases) {
      const check = async () => {
        change();
        return { ok: true, stops: 1, warnings: [], failed: [], notes: [] };
      };
      for (const dry of [false, true]) {
        writeFileSync(join(deck, "index.html"), "<bang-root></bang-root>");
        writeFileSync(join(deck, "assets", "a.png"), "png");
        rmSync(join(deck, "assets", "new.png"), { force: true });
        const site = fakeSite();
        const argv = dry ? [deck, "--dry-run"] : [deck];
        const error = await failure(runPublish(argv, site.fetchImpl, { check }));
        expect(error, name).toMatchObject({ exitCode: 1 });
        expect(error.message).toContain("changed while the deck was being checked; nothing was sent");
        expect(site.calls.some((c) => c.url.endsWith("/api/v1/uploads"))).toBe(false);
      }
    }
  });

  it("stops when a file is not the size that was listed (AC-PUB-7c)", async () => {
    process.env.BANGER_TOKEN = "bgr_env";
    const site = fakeSite();
    const readFile = () => Buffer.from("longer than listed");
    const error = await failure(runPublish([deck, "--skip-check"], site.fetchImpl, { readFile }));
    expect(error).toMatchObject({ exitCode: 1 });
    expect(error.message).toContain("changed while it was being read");
    expect(site.calls.some((c) => c.url.endsWith("/api/v1/uploads"))).toBe(false);
  });

  it("gives each blob the bytes of its own path, also for files with the same content (AC-PUB-8)", async () => {
    process.env.BANGER_TOKEN = "bgr_env";
    writeFileSync(join(deck, "assets", "b.png"), "png");
    const bodies = new Map<string, string>();
    const site = fakeSite({ planUploads: (files) => [...new Map(files.map((f) => [f.sha256, f])).values()] });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes("/api/uploads/u1/") && init?.body) bodies.set(String(input), Buffer.from(init.body as Uint8Array).toString());
      return site.fetchImpl(input, init);
    }) as typeof fetch;
    expect(await runPublish([deck, "--skip-check"], fetchImpl)).toBe(0);
    expect([...bodies.values()].sort()).toEqual(["<bang-root></bang-root>", "png"]);
    expect(stdoutText()).toContain("sent 2 of 3 files");
  });

  it("sends nothing when the plan asks for a file that was not offered or a different hash (AC-PUB-8)", async () => {
    process.env.BANGER_TOKEN = "bgr_env";
    const planners: ((files: PlanBlob[]) => PlanBlob[])[] = [
      (files) => [...files, { path: "other.png", sha256: files[0].sha256 }],
      (files) => files.map((f, i) => (i === files.length - 1 ? { ...f, sha256: "0".repeat(64) } : f)),
    ];
    for (const planUploads of planners) {
      const site = fakeSite({ planUploads });
      await expect(runPublish([deck, "--skip-check"], site.fetchImpl)).rejects.toMatchObject({ exitCode: 1 });
      expect(site.calls.filter((c) => c.url.includes("/api/uploads/u1/"))).toEqual([]);
    }
  });

  it("explains a taken slug", async () => {
    process.env.BANGER_TOKEN = "bgr_env";
    await expect(runPublish([deck, "--skip-check"], fakeSite({ decks: ["sotarok/my-talk"] }).fetchImpl)).rejects.toThrow(/--slug/);
  });

  it("rejects a slug it would change and an unknown visibility", async () => {
    await expect(runPublish([deck, "--slug", "My Talk"], fakeSite().fetchImpl)).rejects.toMatchObject({ exitCode: 2 });
    await expect(runPublish([deck, "--visibility", "secret"], fakeSite().fetchImpl)).rejects.toMatchObject({ exitCode: 2 });
  });
});

const HOST = "https://example.test";
const stdoutText = () => vi.mocked(process.stdout.write).mock.calls.map((c) => String(c[0])).join("");
const login = (token: string, username: string | undefined, profile?: string) =>
  saveToken(HOST, token, username, process.env, { profile, via: "token" });
const readDeckState = () => JSON.parse(readFileSync(join(deck, ".banger", "deck.json"), "utf8"));
const writeDeckState = (decks: unknown) => {
  mkdirSync(join(deck, ".banger"), { recursive: true });
  writeFileSync(join(deck, ".banger", "deck.json"), JSON.stringify({ decks }));
};
const failure = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a failure");
};
const run = (site: ReturnType<typeof fakeSite>, ...args: string[]) => runPublish([deck, "--skip-check", ...args], site.fetchImpl);
const sent = (site: ReturnType<typeof fakeSite>) => site.calls.filter((c) => c.method === "POST" || c.method === "PUT").filter((c) => c.url.includes("/api/v1/decks"));
const ACCOUNTS = { bgr_a: "sotarok", bgr_b: "banger" };
const CURRENT = (owner: string) => ({ slug: "talk", url: `${HOST}/${owner}/talk` });

describe("publish with profiles", () => {
  it("makes a separate deck per account, then updates each one (AC-1)", async () => {
    login("bgr_a", "sotarok");
    login("bgr_b", "banger", "banger");
    const site = fakeSite({ accounts: ACCOUNTS });
    expect(await run(site, "--slug", "talk")).toBe(0);
    expect(await run(site, "--slug", "talk", "--profile", "banger")).toBe(0);
    expect(sent(site).map((c) => [c.method, c.authorization])).toEqual([
      ["POST", "Bearer bgr_a"],
      ["POST", "Bearer bgr_b"],
    ]);
    expect(Object.keys(readDeckState().decks[HOST].accounts).sort()).toEqual(["banger", "sotarok"]);
    expect(await run(site)).toBe(0);
    expect(await run(site, "--profile", "banger")).toBe(0);
    expect(sent(site).slice(2).map((c) => [c.method, c.url, c.authorization])).toEqual([
      ["PUT", `${HOST}/api/v1/decks/talk`, "Bearer bgr_a"],
      ["PUT", `${HOST}/api/v1/decks/talk`, "Bearer bgr_b"],
    ]);
    expect(stdoutText()).toContain("publishing to https://example.test as @banger (profile banger)");
  });

  it("names the account in the first line, also for a dry run (AC-8)", async () => {
    const site = fakeSite();
    expect(await run(site, "--dry-run")).toBe(0);
    expect(stdoutText().split("\n")[0]).toBe(`not logged in to ${HOST}`);
    expect(site.calls).toEqual([]);

    const first = async () => {
      vi.mocked(process.stdout.write).mockClear();
      expect(await run(site, "--dry-run")).toBe(0);
      return stdoutText().split("\n")[0];
    };
    login("bgr_a", undefined);
    expect(await first()).toBe(`publishing to ${HOST} (profile default; account name was not saved, run banger whoami)`);
    login("bgr_a", "sotarok");
    expect(await first()).toBe(`publishing to ${HOST} as @sotarok (profile default)`);
    process.env.BANGER_TOKEN = "bgr_env";
    expect(await first()).toBe(`publishing to ${HOST} with BANGER_TOKEN (account not checked; run banger whoami)`);
    expect(site.calls).toEqual([]);
  });

  it("a dry run stops on a bad host, a missing profile and a conflict (AC-8)", async () => {
    const site = fakeSite();
    process.env.BANGER_HOST = "http://staging.example.test";
    await expect(run(site, "--dry-run")).rejects.toMatchObject({ exitCode: 2 });
    process.env.BANGER_HOST = HOST;
    await expect(run(site, "--dry-run", "--profile", "nope")).rejects.toMatchObject({ exitCode: 2 });
    login("bgr_b", "banger", "banger");
    process.env.BANGER_TOKEN = "bgr_env";
    await expect(run(site, "--dry-run", "--profile", "banger")).rejects.toThrow(/BANGER_TOKEN/);
    expect(site.calls).toEqual([]);
  });

  it("does not update another account's deck (AC-16)", async () => {
    login("bgr_a", "sotarok");
    login("bgr_b", "banger", "banger");
    const site = fakeSite({ accounts: ACCOUNTS, decks: ["banger/talk"] });
    await run(site, "--slug", "talk");
    site.calls.length = 0;
    const error = await failure(run(site, "--profile", "banger", "--slug", "talk"));
    expect(error.message).toContain('@banger already has a deck "talk"; to update it from this directory run: banger publish --update [--slug talk]');
    expect(error.message).toContain("--slug <new-slug>");
    expect(sent(site).map((c) => c.method)).toEqual(["POST"]);
    expect(readDeckState().decks[HOST].accounts.sotarok).toEqual(CURRENT("sotarok"));
    expect(site.decks.has("sotarok/talk")).toBe(true);
  });

  it("creates a deck under a second account that has none (AC-16)", async () => {
    login("bgr_a", "sotarok");
    login("bgr_b", "banger", "banger");
    const site = fakeSite({ accounts: ACCOUNTS });
    await run(site, "--slug", "talk");
    await run(site, "--profile", "banger", "--slug", "talk");
    expect(readDeckState().decks[HOST].accounts.banger).toEqual(CURRENT("banger"));
  });

  it("uses a record of the old shape only for the account that owns its url (AC-18)", async () => {
    writeDeckState({ [HOST]: CURRENT("banger") });
    login("bgr_a", "sotarok");
    login("bgr_b", "banger", "banger");
    const site = fakeSite({ accounts: ACCOUNTS, decks: ["banger/talk"] });
    expect(await run(site, "--slug", "talk")).toBe(0);
    expect(sent(site).map((c) => c.method)).toEqual(["POST"]);

    const envSite = fakeSite({ accounts: { bgr_env: "banger" }, decks: ["banger/talk"] });
    writeDeckState({ [HOST]: CURRENT("banger") });
    rmSync(credentialsPath());
    process.env.BANGER_TOKEN = "bgr_env";
    expect(await run(envSite)).toBe(0);
    expect(sent(envSite).map((c) => c.method)).toEqual(["PUT"]);
    const entry = readDeckState().decks[HOST];
    expect(entry).toMatchObject({ ...CURRENT("banger"), accounts: { banger: CURRENT("banger") } });
  });

  it("treats a record whose url has no owner as nobody's (AC-18)", async () => {
    login("bgr_a", "sotarok");
    for (const url of ["not a url", `${HOST}`]) {
      writeDeckState({ [HOST]: { slug: "talk", url } });
      const site = fakeSite();
      await run(site, "--slug", "talk");
      expect(sent(site).map((c) => c.method)).toEqual(["POST"]);
    }
  });

  it("uses a record under accounts without a url, and keeps the url when the result has none (AC-18)", async () => {
    login("bgr_a", "sotarok");
    writeDeckState({ [HOST]: { accounts: { sotarok: { slug: "talk" } } } });
    const site = fakeSite({ decks: ["sotarok/talk"] });
    expect(await run(site)).toBe(0);
    expect(sent(site).map((c) => c.method)).toEqual(["PUT"]);

    writeDeckState({ [HOST]: { accounts: { sotarok: CURRENT("sotarok") } } });
    const nullUrl = (async (input: string | URL | Request, init?: RequestInit) => {
      const response = await site.fetchImpl(input, init);
      return init?.method === "PUT" ? Response.json({ url: null, slug: "talk", version: 2 }) : response;
    }) as typeof fetch;
    await runPublish([deck, "--skip-check"], nullUrl);
    expect(readDeckState().decks[HOST].accounts.sotarok).toEqual(CURRENT("sotarok"));
  });

  it("asks who the token belongs to before sending anything when the account is not saved (AC-17)", async () => {
    process.env.BANGER_TOKEN = "bgr_env";
    const site = fakeSite({ accounts: { bgr_env: "banger" } });
    await run(site);
    const order = site.calls.map((c) => new URL(c.url).pathname);
    expect(order.indexOf("/api/v1/me")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("/api/v1/me")).toBeLessThan(order.indexOf("/api/v1/uploads"));
    expect(readDeckState().decks[HOST].accounts.banger).toMatchObject({ slug: "my-talk" });
  });

  it("asks who it is before uploading even when the profile saved a username, and stops when asking fails (AC-17, AC-RC-10)", async () => {
    login("bgr_a", "sotarok");
    const saved = fakeSite();
    await run(saved);
    const order = saved.calls.map((c) => new URL(c.url).pathname);
    expect(order.filter((p) => p === "/api/v1/me")).toHaveLength(1);
    expect(order.indexOf("/api/v1/me")).toBeLessThan(order.indexOf("/api/v1/uploads"));

    rmSync(credentialsPath());
    login("bgr_a", undefined);
    const bad = fakeSite({ meStatus: 401 });
    await expect(run(bad)).rejects.toThrow(/did not accept the token/);
    const down = fakeSite({ meStatus: 503 });
    await expect(run(down)).rejects.toThrow(`${HOST}: bad token`);
    for (const site of [bad, down]) expect(site.calls.map((c) => new URL(c.url).pathname)).toEqual(["/api/v1/me"]);
    await expect(run(down)).rejects.toMatchObject({ exitCode: 1 });
  });

  it("asks who it is for a profile saved without a username, and lets that account's record decide (AC-17)", async () => {
    login("bgr_b", undefined, "banger");
    writeDeckState({ [HOST]: { accounts: { sotarok: CURRENT("sotarok") } } });
    const create = fakeSite({ accounts: ACCOUNTS, decks: ["sotarok/talk"] });
    expect(await run(create, "--profile", "banger", "--slug", "talk")).toBe(0);
    const order = create.calls.map((c) => new URL(c.url).pathname);
    expect(order.indexOf("/api/v1/me")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("/api/v1/me")).toBeLessThan(order.indexOf("/api/v1/uploads"));
    expect(sent(create).map((c) => c.method)).toEqual(["POST"]);

    const update = fakeSite({ accounts: ACCOUNTS, decks: ["banger/talk"] });
    expect(await run(update, "--profile", "banger")).toBe(0);
    const updateOrder = update.calls.map((c) => new URL(c.url).pathname);
    expect(updateOrder.indexOf("/api/v1/me")).toBeLessThan(updateOrder.indexOf("/api/v1/uploads"));
    expect(sent(update).map((c) => c.method)).toEqual(["PUT"]);
  });

  it("names the account that was refused (AC-13)", async () => {
    login("bgr_b", undefined, "banger");
    await expect(run(fakeSite({ meStatus: 401 }), "--profile", "banger")).rejects.toThrow(
      `${HOST} did not accept the token of profile banger; run banger login --profile banger --token <token> again`,
    );
    process.env.BANGER_TOKEN = "bgr_env";
    await expect(run(fakeSite({ meStatus: 401 }))).rejects.toThrow(`${HOST} did not accept BANGER_TOKEN`);
    delete process.env.BANGER_TOKEN;
    login("bgr_a", undefined);
    await expect(run(fakeSite({ meStatus: 401 }))).rejects.toThrow(`${HOST} did not accept the token; run banger login --token <token> again`);
  });

  it("says the deck is gone when an update finds none, and drops only this account's record (AC-13)", async () => {
    login("bgr_a", "sotarok");
    login("bgr_b", "banger", "banger");
    writeDeckState({ [HOST]: { ...CURRENT("sotarok"), accounts: { sotarok: CURRENT("sotarok"), banger: CURRENT("banger") } } });
    const site = fakeSite({ accounts: ACCOUNTS });
    const error = await failure(run(site, "--profile", "banger"));
    expect(error.message).toContain('the deck "talk" no longer exists under @banger (profile banger); run banger publish --slug talk');
    expect(error.message).toContain("(the saved link for @banger (profile banger) was removed)");
    expect(error.message).not.toContain("deck.json");
    expect(error.message).not.toMatch(/another directory/);
    const state = readDeckState().decks[HOST];
    expect(state.accounts.banger).toBeUndefined();
    expect(state.accounts.sotarok).toEqual(CURRENT("sotarok"));
    expect(await run(site, "--profile", "banger", "--slug", "talk")).toBe(0);
    expect(site.decks.has("banger/talk")).toBe(true);
  });

  it("leaves other failures of an update with the plain site message (AC-13)", async () => {
    login("bgr_a", "sotarok");
    for (const updateStatus of [0, 403, 429, 503]) {
      writeDeckState({ [HOST]: { accounts: { sotarok: CURRENT("sotarok") } } });
      const error = await failure(run(fakeSite({ decks: ["sotarok/talk"], updateStatus })));
      expect(error.message, String(updateStatus)).toMatch(new RegExp(`^${HOST}: `));
      expect(error.message).not.toContain("no longer exists");
    }
    expect(await run(fakeSite({ updateStatus: 404 }), "--slug", "other")).toBe(0);
  });

  it("keeps the site message for a create that fails with 404 (AC-13)", async () => {
    login("bgr_a", "sotarok");
    writeDeckState({ [HOST]: { accounts: { sotarok: CURRENT("sotarok") } } });
    const before = readDeckState().decks;
    const error = await failure(run(fakeSite({ createStatus: 404 }), "--slug", "other"));
    expect(error.message).toMatch(new RegExp(`^${HOST}: `));
    expect(error.message).not.toContain("no longer exists");
    expect(readDeckState().decks).toEqual(before);
  });

  it("checks pro_required before the deck-is-gone wording and keeps not_allowed plain (AC-13)", async () => {
    login("bgr_a", "sotarok");
    writeDeckState({ [HOST]: { accounts: { sotarok: CURRENT("sotarok") } } });
    const pro = await failure(run(fakeSite({ decks: ["sotarok/talk"], updateStatus: 403, updateCode: "pro_required" })));
    expect(pro.message).toContain("(--visibility unlisted needs a paid plan)");
    expect(pro.message).not.toContain("no longer exists");
    const notAllowed = await failure(run(fakeSite({ decks: ["sotarok/talk"], updateStatus: 403, updateCode: "not_allowed" })));
    expect(notAllowed.message).toMatch(new RegExp(`^${HOST}: `));
    expect(notAllowed.message).not.toContain("no longer exists");
  });

  it("--update drops only the resolved account's record when the deck is gone (AC-20)", async () => {
    login("bgr_a", "sotarok");
    login("bgr_b", "banger", "banger");
    writeDeckState({ [HOST]: { accounts: { sotarok: CURRENT("sotarok"), banger: CURRENT("banger") } } });
    const site = fakeSite({ accounts: ACCOUNTS });
    const error = await failure(run(site, "--profile", "banger", "--update"));
    expect(error.message).toContain("no longer exists under @banger (profile banger)");
    expect(error.message).toContain("(the saved link for @banger (profile banger) was removed)");
    const state = readDeckState().decks[HOST];
    expect(state.accounts.banger).toBeUndefined();
    expect(state.accounts.sotarok).toEqual(CURRENT("sotarok"));
    expect(await run(site, "--profile", "banger", "--slug", "talk")).toBe(0);
    expect(site.decks.has("banger/talk")).toBe(true);
  });

  it("a named profile that does not own an old-shape record creates (AC-18)", async () => {
    writeDeckState({ [HOST]: CURRENT("banger") });
    login("bgr_a", "sotarok", "work");
    const site = fakeSite({ decks: ["banger/talk"] });
    expect(await run(site, "--profile", "work", "--slug", "talk")).toBe(0);
    expect(sent(site).map((c) => c.method)).toEqual(["POST"]);
  });

  it("--update updates the deck inside the account without a record (AC-20)", async () => {
    login("bgr_a", "sotarok");
    login("bgr_b", "banger", "banger");
    writeDeckState({ [HOST]: { accounts: { sotarok: CURRENT("sotarok") } } });
    const site = fakeSite({ accounts: ACCOUNTS, decks: ["banger/talk", "banger/my-talk"] });
    expect(await run(site, "--profile", "banger", "--update", "--slug", "talk")).toBe(0);
    expect(site.calls.at(-1)).toMatchObject({ method: "PUT", url: `${HOST}/api/v1/decks/talk`, authorization: "Bearer bgr_b" });
    expect(stdoutText()).toContain("updated (version");
    const state = readDeckState().decks[HOST];
    expect(state.accounts.banger).toEqual(CURRENT("banger"));
    expect(state.accounts.sotarok).toEqual(CURRENT("sotarok"));

    rmSync(join(deck, ".banger"), { recursive: true });
    expect(await run(site, "--profile", "banger", "--update")).toBe(0);
    expect(site.calls.at(-1)).toMatchObject({ method: "PUT", url: `${HOST}/api/v1/decks/my-talk` });
  });

  it("--update does not create, and tells how to (AC-20)", async () => {
    login("bgr_b", "banger", "banger");
    const site = fakeSite({ accounts: ACCOUNTS });
    const error = await failure(run(site, "--profile", "banger", "--update", "--slug", "talk"));
    expect(error.message).toContain("no longer exists under @banger (profile banger); run banger publish --slug talk");
    expect(error.message).not.toContain("was removed");
    expect(sent(site).map((c) => c.method)).toEqual(["PUT"]);
    expect(readDeckState().decks).toEqual({});
    expect(await run(site, "--profile", "banger", "--slug", "talk")).toBe(0);
    expect(site.decks.has("banger/talk")).toBe(true);
  });

  it("--update needs a slug when the directory name gives none (AC-20)", async () => {
    login("bgr_a", "sotarok");
    const odd = join(root, "日本語");
    mkdirSync(odd);
    writeFileSync(join(odd, "index.html"), "<bang-root></bang-root>");
    const site = fakeSite();
    await expect(runPublish([odd, "--skip-check", "--update"], site.fetchImpl)).rejects.toMatchObject({ exitCode: 2 });
    expect(sent(site)).toEqual([]);
  });

  it("sends no slug for a new deck when the directory name gives none (AC-PUB-10)", async () => {
    login("bgr_a", "sotarok");
    const odd = join(root, "日本語");
    mkdirSync(odd);
    writeFileSync(join(odd, "index.html"), "<bang-root></bang-root>");
    const site = fakeSite();
    expect(await runPublish([odd, "--skip-check"], site.fetchImpl)).toBe(0);
    const created = site.calls.find((c) => c.method === "POST" && c.url.endsWith("/api/v1/decks"))!;
    expect(created.body).not.toHaveProperty("slug");
    rmSync(join(odd, ".banger"), { recursive: true, force: true });
    const again = fakeSite();
    const error = await failure(runPublish([odd, "--skip-check", "--update"], again.fetchImpl));
    expect(error).toMatchObject({ exitCode: 2 });
    expect(error.message).toContain("the directory name gives no slug");
    expect(again.calls.some((c) => c.url.endsWith("/api/v1/uploads"))).toBe(false);
  });

  it("keeps a record another publish wrote during the upload (AC-19)", async () => {
    login("bgr_a", "sotarok");
    login("bgr_b", "banger", "banger");
    const site = fakeSite({
      accounts: ACCOUNTS,
      onUpload: () => {
        const state = existsSync(join(deck, ".banger", "deck.json")) ? readDeckState() : { decks: {} };
        state.decks[HOST] = { ...state.decks[HOST], accounts: { ...state.decks[HOST]?.accounts, banger: CURRENT("banger") } };
        writeDeckState(state.decks);
      },
    });
    site.decks.add("banger/talk");
    await run(site, "--slug", "talk");
    const accounts = readDeckState().decks[HOST].accounts;
    expect(Object.keys(accounts).sort()).toEqual(["banger", "sotarok"]);
    const again = fakeSite({ accounts: ACCOUNTS, decks: ["sotarok/talk", "banger/talk"] });
    await run(again);
    await run(again, "--profile", "banger");
    expect(sent(again).map((c) => [c.method, c.authorization])).toEqual([
      ["PUT", "Bearer bgr_a"],
      ["PUT", "Bearer bgr_b"],
    ]);
  });
});

const stderrText = () => vi.mocked(process.stderr.write).mock.calls.map((c) => String(c[0])).join("");
const stateFile = () => join(deck, ".banger", "deck.json");
const keysOf = (site: ReturnType<typeof fakeSite>) => sent(site).map((c) => (c.body as { idempotency_key: string }).idempotency_key);
const pendingOf = () => (existsSync(stateFile()) ? readDeckState().pending : undefined);
/** Replaces deck.json by a folder, so the next read or write of the record fails. */
const breakState = () => {
  rmSync(stateFile(), { recursive: true, force: true });
  mkdirSync(stateFile(), { recursive: true });
};

describe("a publish that loses its answer (AC-RC-1 to AC-RC-9)", () => {
  beforeEach(() => login("bgr_a", "sotarok"));

  it("is picked up again by the same command: one version, the same link, no pending left (AC-RC-1)", async () => {
    const site = fakeSite({ loseResponse: 1 });
    const error = await failure(run(site));
    expect(error).toMatchObject({ exitCode: 1 });
    expect(error.message).toContain("the result is unknown");
    expect(error.message).toContain("Run the same command again");
    expect(Object.keys(pendingOf())).toHaveLength(1);
    expect(await run(site)).toBe(0);
    expect(stdoutText()).toContain(`published (version 1): ${HOST}/sotarok/my-talk\n`);
    const keys = keysOf(site);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(pendingOf()).toBeUndefined();
    expect(readDeckState().decks[HOST].accounts.sotarok).toMatchObject({ slug: "my-talk" });
  });

  it("is picked up again for an update, and for --update after a lost create (AC-RC-1)", async () => {
    writeDeckState({ [HOST]: { accounts: { sotarok: { slug: "my-talk", url: `${HOST}/sotarok/my-talk` } } } });
    const site = fakeSite({ loseResponse: 1, decks: ["sotarok/my-talk"] });
    await expect(run(site)).rejects.toMatchObject({ exitCode: 1 });
    expect(await run(site)).toBe(0);
    expect(stdoutText()).toContain(`updated (version 1): ${HOST}/sotarok/my-talk\n`);
    expect(new Set(keysOf(site)).size).toBe(1);

    rmSync(join(deck, ".banger"), { recursive: true });
    const created = fakeSite({ loseResponse: 1 });
    await expect(run(created)).rejects.toMatchObject({ exitCode: 1 });
    expect(await run(created, "--update", "--slug", "my-talk")).toBe(0);
    expect(sent(created).map((c) => c.method)).toEqual(["POST", "PUT"]);
    expect(new Set(keysOf(created)).size).toBe(1);
    expect(stdoutText()).toContain("updated (version 1)");
  });

  it("prints the link first, and exits 0, when the record cannot be saved (AC-RC-2)", async () => {
    const site = fakeSite({ onDeckRequest: breakState });
    expect(await run(site)).toBe(0);
    expect(stdoutText()).toContain(`published (version 1): ${HOST}/sotarok/my-talk`);
    expect(stderrText()).toContain("banger publish --update --slug my-talk");
    expect(stderrText()).not.toContain("--profile");
    expect(stderrText()).not.toContain("bgr_a");

    rmSync(join(deck, ".banger"), { recursive: true });
    login("bgr_b", "banger", "work");
    const named = fakeSite({ accounts: ACCOUNTS, onDeckRequest: breakState });
    expect(await run(named, "--profile", "work")).toBe(0);
    expect(stderrText()).toContain("banger publish --update --slug my-talk --profile work");
  });

  it("drops the key on success, so the same content published again is a new version; a changed key is left (AC-RC-3)", async () => {
    const site = fakeSite();
    expect(await run(site)).toBe(0);
    expect(pendingOf()).toBeUndefined();
    expect(await run(site)).toBe(0);
    const keys = keysOf(site);
    expect(keys[0]).not.toBe(keys[1]);
    expect(stdoutText()).toContain("updated (version 2)");

    const other = fakeSite({
      decks: ["sotarok/my-talk"],
      onDeckRequest: () => {
        const state = readDeckState();
        const id = Object.keys(state.pending)[0];
        state.pending[id].key = "someone-elses";
        writeFileSync(stateFile(), JSON.stringify(state));
      },
    });
    expect(await run(other)).toBe(0);
    expect(Object.values(pendingOf()).map((p) => (p as { key: string }).key)).toEqual(["someone-elses"]);
  });

  it("sends another key when the files, title, visibility or --strict differ (AC-RC-4)", async () => {
    const changes: [string, () => void, string[]][] = [
      ["a file", () => writeFileSync(join(deck, "assets", "a.png"), "other png"), []],
      ["the title", () => undefined, ["--title", "New"]],
      ["the visibility", () => undefined, ["--visibility", "unlisted"]],
      ["--strict", () => undefined, ["--strict"]],
    ];
    for (const [name, change, args] of changes) {
      rmSync(join(deck, ".banger"), { recursive: true, force: true });
      writeFileSync(join(deck, "assets", "a.png"), "png");
      const lost = fakeSite({ loseResponse: 1 });
      await expect(run(lost)).rejects.toMatchObject({ exitCode: 1 });
      change();
      const next = fakeSite();
      expect(await run(next, ...args), name).toBe(0);
      expect(keysOf(next)[0], name).not.toBe(keysOf(lost)[0]);
    }
  });

  it("does not use a key older than a day or from the future, and drops expired entries (AC-RC-4)", async () => {
    for (const at of [Date.now() - 25 * 3600_000, Date.now() + 3600_000]) {
      rmSync(join(deck, ".banger"), { recursive: true, force: true });
      const lost = fakeSite({ loseResponse: 1 });
      await expect(run(lost)).rejects.toMatchObject({ exitCode: 1 });
      const state = readDeckState();
      const id = Object.keys(state.pending)[0];
      state.pending[id].at = at;
      state.pending.stale = { key: "old", digest: "x", at: Date.now() - 48 * 3600_000 };
      writeFileSync(stateFile(), JSON.stringify(state));
      const next = fakeSite({ loseResponse: 1 });
      await expect(run(next)).rejects.toMatchObject({ exitCode: 1 });
      expect(keysOf(next)[0]).not.toBe(keysOf(lost)[0]);
      expect(Object.keys(pendingOf())).toEqual([id]);
    }
  });

  it("keeps no key for a new deck whose directory name gives no slug (AC-RC-5)", async () => {
    const odd = join(root, "日本語");
    mkdirSync(odd);
    writeFileSync(join(odd, "index.html"), "<bang-root></bang-root>");
    const error = await failure(runPublish([odd, "--skip-check"], fakeSite({ loseResponse: 1 }).fetchImpl));
    expect(error).toMatchObject({ exitCode: 1 });
    expect(error.message).toContain("second deck");
    expect(existsSync(join(odd, ".banger", "deck.json"))).toBe(false);
  });

  it("treats a 2xx without a usable result as unknown, and a result without a url as a success (AC-RC-6)", async () => {
    for (const badResult of [[], "text", {}, { version: 1 }, { slug: "-bad" }, { slug: 7 }]) {
      rmSync(join(deck, ".banger"), { recursive: true, force: true });
      const error = await failure(run(fakeSite({ badResult })));
      expect(error, JSON.stringify(badResult)).toMatchObject({ exitCode: 1 });
      expect(error.message).toContain("the result is unknown");
      expect(readDeckState().decks).toEqual({});
      expect(Object.keys(readDeckState().pending)).toHaveLength(1);
    }
    for (const url of [null, "", "javascript:x", 5]) {
      rmSync(join(deck, ".banger"), { recursive: true, force: true });
      vi.mocked(process.stdout.write).mockClear();
      expect(await run(fakeSite({ badResult: { slug: "my-talk", version: 1, url } })), String(url)).toBe(0);
      expect(stdoutText()).toContain("published (version 1)\n");
      expect(stdoutText()).not.toContain("published (version 1):");
      expect(pendingOf()).toBeUndefined();
      expect(readDeckState().decks[HOST].accounts.sotarok).toEqual({ slug: "my-talk" });
    }
  });

  it("goes on without a saved key, and says running again may add a version (AC-RC-7)", async () => {
    writeFileSync(join(deck, ".banger"), "not a folder");
    const error = await failure(run(fakeSite({ loseResponse: 1 })));
    expect(error.message).toContain("the retry key could not be saved");
    expect(stderrText()).toContain("could not save the retry key");
    expect(await run(fakeSite())).toBe(0);
    expect(stdoutText()).toContain("published (version 1)");
  });

  it("explains a lost answer only for the last request and only when it may have been kept (AC-RC-8)", async () => {
    const record = () => writeDeckState({ [HOST]: { accounts: { sotarok: { slug: "my-talk", url: `${HOST}/sotarok/my-talk` } } } });
    const unknown: [string, () => Promise<unknown>][] = [
      ["no answer", async () => (record(), run(fakeSite({ updateStatus: 0, decks: ["sotarok/my-talk"] })))],
      ["503", async () => (record(), run(fakeSite({ updateStatus: 503, decks: ["sotarok/my-talk"] })))],
      ["a body that is not a result", async () => run(fakeSite({ badResult: {} }))],
    ];
    for (const [name, attempt] of unknown) {
      rmSync(join(deck, ".banger"), { recursive: true, force: true });
      const error = await failure(attempt());
      expect(error.message, name).toContain("the result is unknown");
      expect(Object.keys(pendingOf()), name).toHaveLength(1);
    }
    const refused: [string, () => Promise<unknown>][] = [
      ["403", async () => (record(), run(fakeSite({ updateStatus: 403, decks: ["sotarok/my-talk"] })))],
      ["publication_conflict", async () => (record(), run(fakeSite({ updateStatus: 409, updateCode: "publication_conflict", decks: ["sotarok/my-talk"] })))],
      ["slug_taken", async () => run(fakeSite({ decks: ["sotarok/my-talk"] }))],
      ["not_found", async () => (record(), run(fakeSite({ updateStatus: 404 })))],
    ];
    for (const [name, attempt] of refused) {
      rmSync(join(deck, ".banger"), { recursive: true, force: true });
      const error = await failure(attempt());
      expect(error.message, name).not.toContain("the result is unknown");
      expect(Object.keys(pendingOf()), name).toHaveLength(1);
    }
    rmSync(join(deck, ".banger"), { recursive: true, force: true });
    const early = await failure(run(fakeSite({ uploadsStatus: 503 })));
    expect(early.message).toBe(`${HOST}: uploads down`);
    expect(existsSync(stateFile())).toBe(false);
  });

  it("keeps the deck-is-gone message when the record cannot be dropped (AC-RC-9)", async () => {
    writeDeckState({ [HOST]: { accounts: { sotarok: { slug: "my-talk", url: `${HOST}/sotarok/my-talk` } } } });
    const error = await failure(run(fakeSite({ onDeckRequest: breakState })));
    expect(error.message).toContain('the deck "my-talk" no longer exists');
    expect(error.message).not.toContain("was removed");
    expect(stderrText()).toContain("warning: could not update");
  });
});

describe("who the token belongs to (AC-RC-10, AC-RC-11, AC-RC-23)", () => {
  const credentialsText = () => readFileSync(credentialsPath(), "utf8");

  it("asks before uploading, warns about a new name, and records under it without touching the saved login (AC-RC-10)", async () => {
    login("bgr_a", "sotarok");
    const before = credentialsText();
    const site = fakeSite({ accounts: { bgr_a: "renamed" } });
    expect(await run(site, "--slug", "talk")).toBe(0);
    const order = site.calls.map((c) => new URL(c.url).pathname);
    expect(order.indexOf("/api/v1/me")).toBeLessThan(order.indexOf("/api/v1/uploads"));
    expect(stderrText()).toContain("was saved as @sotarok; https://example.test says @renamed now");
    expect(stderrText()).toContain("--update --slug <slug>");
    expect(Object.keys(readDeckState().decks[HOST].accounts)).toEqual(["renamed"]);
    expect(credentialsText()).toBe(before);
  });

  it("keeps updating the deck recorded under the old name, and records it under the new one (AC-RC-10)", async () => {
    login("bgr_a", "sotarok");
    writeDeckState({ [HOST]: { accounts: { sotarok: { slug: "q3-review" } } } });
    const site = fakeSite({ accounts: { bgr_a: "renamed" }, decks: ["renamed/q3-review"] });
    expect(await run(site)).toBe(0);
    expect(sent(site).map((c) => [c.method, c.url])).toEqual([["PUT", `${HOST}/api/v1/decks/q3-review`]]);
    expect(stderrText()).toContain("q3-review");
    const accounts = readDeckState().decks[HOST].accounts;
    expect(accounts.renamed).toMatchObject({ slug: "q3-review" });
    expect(accounts.sotarok).toEqual({ slug: "q3-review" });
  });

  it("says nothing about names without a saved username or with BANGER_TOKEN, and a dry run does not ask (AC-RC-10)", async () => {
    login("bgr_a", undefined);
    expect(await run(fakeSite({ accounts: { bgr_a: "other" } }))).toBe(0);
    rmSync(join(deck, ".banger"), { recursive: true });
    rmSync(credentialsPath());
    process.env.BANGER_TOKEN = "bgr_a";
    expect(await run(fakeSite({ accounts: { bgr_a: "other" } }))).toBe(0);
    expect(stderrText()).not.toContain("says @");
    const dry = fakeSite();
    expect(await run(dry, "--dry-run")).toBe(0);
    expect(dry.calls).toEqual([]);
  });

  it("stops before sending when me or the upload plan has the wrong shape (AC-RC-11)", async () => {
    login("bgr_a", "sotarok");
    const bad = [
      fakeSite({ meBody: {} }),
      fakeSite({ uploadsBody: { upload_id: "u", uploads: "none" } }),
      fakeSite({ uploadsBody: { upload_id: "u", uploads: [{ path: "index.html", sha256: "x", url: "nothing" }] } }),
    ];
    for (const site of bad) {
      const error = await failure(run(site));
      expect(error).toMatchObject({ exitCode: 1 });
      expect(error.message).toMatch(new RegExp(`^${HOST}: `));
      expect(sent(site)).toEqual([]);
      expect(existsSync(stateFile())).toBe(false);
    }
  });

  it("drops the record that chose a deck that is gone, so the next run creates (AC-RC-23)", async () => {
    login("bgr_a", "old");
    writeDeckState({ [HOST]: { accounts: { old: { slug: "talk" } } } });
    const site = fakeSite({ accounts: { bgr_a: "new" } });
    const error = await failure(run(site));
    expect(error.message).toContain("no longer exists");
    expect(readDeckState().decks[HOST]?.accounts?.old).toBeUndefined();
    expect(await run(site)).toBe(0);
    expect(sent(site).map((c) => c.method)).toEqual(["PUT", "POST"]);
  });
});

describe("the record file (AC-RC-16, AC-RC-18, AC-RC-20, AC-RC-21)", () => {
  beforeEach(() => login("bgr_a", "sotarok"));

  it("holds no lock while it talks to the site (AC-RC-16)", async () => {
    const seen: boolean[] = [];
    const look = () => seen.push(existsSync(`${stateFile()}.lock`));
    expect(await run(fakeSite({ onUpload: look, onDeckRequest: look }))).toBe(0);
    expect(seen).toEqual([false, false]);
    expect(existsSync(`${stateFile()}.lock`)).toBe(false);
  });

  it("does not take a record file whose top level is not an object (AC-RC-18)", async () => {
    mkdirSync(join(deck, ".banger"), { recursive: true });
    writeFileSync(stateFile(), "[]");
    const site = fakeSite();
    const error = await failure(run(site));
    expect(error).toMatchObject({ exitCode: 2 });
    expect(error.message).toContain("could not be read");
    expect(sent(site)).toEqual([]);
  });

  it("writes under the one saved spelling of the host, and asks which when several fit (AC-RC-20)", async () => {
    writeDeckState({ "https://Example.test:443": { accounts: { sotarok: { slug: "talk" } } } });
    const site = fakeSite({ decks: ["sotarok/talk"] });
    expect(await run(site)).toBe(0);
    expect(sent(site).map((c) => c.method)).toEqual(["PUT"]);
    expect(Object.keys(readDeckState().decks)).toEqual(["https://Example.test:443"]);

    writeDeckState({ "https://Example.test": { accounts: { sotarok: { slug: "talk" } } }, "https://example.test:443": { accounts: { sotarok: { slug: "talk" } } } });
    const error = await failure(run(fakeSite({ decks: ["sotarok/talk"] })));
    expect(error).toMatchObject({ exitCode: 2 });
    expect(error.message).toContain("https://Example.test, https://example.test:443");
    process.env.BANGER_HOST = "https://example.test:443";
    expect(await run(fakeSite({ decks: ["sotarok/talk"] }))).toBe(0);
  });

  it("reads and writes files without pending or of the old shape, and keeps unknown keys (AC-RC-21)", async () => {
    mkdirSync(join(deck, ".banger"), { recursive: true });
    writeFileSync(
      stateFile(),
      JSON.stringify({ decks: { [HOST]: { slug: "talk", url: `${HOST}/sotarok/talk` } }, extra: { a: 1 }, pending: { elsewhere: { key: "k", digest: "d", at: Date.now() } } }),
    );
    const site = fakeSite({ decks: ["sotarok/talk"] });
    expect(await run(site)).toBe(0);
    const state = readDeckState();
    expect(state.extra).toEqual({ a: 1 });
    expect(Object.keys(state.pending)).toEqual(["elsewhere"]);
    expect(state.decks[HOST].slug).toBe("talk");
    expect(state.decks[HOST].accounts.sotarok).toMatchObject({ slug: "talk" });
  });
});
