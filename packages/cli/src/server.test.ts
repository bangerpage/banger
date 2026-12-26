import { request, type IncomingHttpHeaders } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stopFileName } from "./capture.js";
import { listDeck } from "./commands/publish.js";
import { CORE_PACKAGE } from "./core-package.js";
import { CliError } from "./errors.js";
import type { PresenterStatus } from "./platform/status.js";
import { contentType, hostAllowed, privatePath, resolveWithin, sharedHost, startServer, type DeckServer } from "./server.js";
import { pageFileName } from "./workbench.js";

const CDN = `https://cdn.jsdelivr.net/npm/${CORE_PACKAGE}@0.1.0/dist/index.js`;
const deck = `<html><body>\n<script type="module" src="${CDN}"></script>\n<p>hi</p>\n</body></html>\n`;

let dir = "";
let server: DeckServer | undefined;
let server2: DeckServer | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "banger-server-"));
  await writeFile(join(dir, "deck.html"), deck);
  await writeFile(join(dir, "asset.txt"), "asset");
});
afterEach(async () => {
  await server?.close();
  await server2?.close();
  server = server2 = undefined;
  await rm(dir, { recursive: true, force: true });
});

/** Subscribes to the SSE stream and resolves a promise per received event name. */
async function subscribe(url: string) {
  const controller = new AbortController();
  const res = await fetch(`${url}/__banger/events`, { signal: controller.signal });
  const events: string[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        for (const match of decoder.decode(chunk).matchAll(/^event: (\w+)/gm)) events.push(match[1] as string);
      }
    } catch {
      // aborted
    }
  })();
  return { events, stop: () => controller.abort() };
}

const SHARED = "mac.tail1234.ts.net";

/** A raw request: `fetch` cannot set Host and normalizes `..` in the path. */
const rawGet = (port: number, path: string, host: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });

const portOf = (s: DeckServer) => Number(new URL(s.url).port);

const origin = (s: DeckServer) => new URL(s.url).origin;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("server", () => {
  it("serves the deck with the runtime URL replaced and a reload script", async () => {
    server = await startServer({ file: join(dir, "deck.html"), watch: true, port: 0 });
    const html = await (await fetch(server.url)).text();
    expect(html).toContain('src="/__banger/core/index.js"');
    expect(html).not.toContain(CDN);
    expect(html).toContain("EventSource");
    expect(await (await fetch(`${origin(server)}/asset.txt`)).text()).toBe("asset");
  });

  it("serves the local core under /__banger/core/", async () => {
    server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
    const res = await fetch(`${origin(server)}/__banger/core/index.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
  });

  it("sends reload when the deck changes", async () => {
    server = await startServer({ file: join(dir, "deck.html"), watch: true, port: 0 });
    await sleep(500);
    await fetch(server.url);
    const sub = await subscribe(origin(server));
    await sleep(200);
    await writeFile(join(dir, "deck.html"), `${deck}<!-- changed -->`);
    await sleep(800);
    sub.stop();
    expect(sub.events).toContain("reload");
  });

  it("does not reload for files it never served", async () => {
    server = await startServer({ file: join(dir, "deck.html"), watch: true, port: 0 });
    // FSEvents can replay the writes from beforeEach right after the watcher starts.
    await sleep(500);
    await fetch(server.url);
    await fetch(`${origin(server)}/asset.txt`);
    const sub = await subscribe(origin(server));
    await sleep(200);
    await mkdir(join(dir, "snap"));
    await writeFile(join(dir, "snap", "stop-000-step-000.png"), "png");
    await writeFile(join(dir, "deck.pdf"), "pdf");
    await writeFile(join(dir, ".DS_Store"), "x");
    await sleep(600);
    expect(sub.events).toEqual([]);
    await writeFile(join(dir, "asset.txt"), "changed asset");
    await sleep(600);
    sub.stop();
    expect(sub.events).toContain("reload");
  });

  it("watch false has no events endpoint and injects no EventSource", async () => {
    server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
    expect((await fetch(`${origin(server)}/__banger/events`)).status).toBe(404);
    expect(await (await fetch(server.url)).text()).not.toContain("EventSource");
  });

  it("returns 404 outside the root and 405 for POST", async () => {
    server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
    const base = origin(server);
    for (const path of ["/..%2f..%2fetc/passwd", "/../x", "/%00", "/missing.html", "/__banger/core/..%2fpackage.json"]) {
      expect((await fetch(base + path)).status, path).toBe(404);
    }
    expect((await fetch(base, { method: "POST" })).status).toBe(405);
  });

  it("does not follow a symbolic link out of the deck's folder", async () => {
    const outside = await mkdtemp(join(tmpdir(), "banger-outside-"));
    try {
      await writeFile(join(outside, "secret.txt"), "secret");
      await symlink(join(outside, "secret.txt"), join(dir, "leak.txt"));
      await symlink(outside, join(dir, "out"));
      await symlink(join(dir, "asset.txt"), join(dir, "inside.txt"));
      server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
      const base = origin(server);
      expect((await fetch(`${base}/leak.txt`)).status).toBe(404);
      expect((await fetch(`${base}/out/secret.txt`)).status).toBe(404);
      const inside = await fetch(`${base}/inside.txt`);
      expect(inside.status).toBe(200);
      expect(await inside.text()).toBe("asset");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("reports a port in use as CliError(2)", async () => {
    server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
    const port = Number(new URL(server.url).port);
    const error = await startServer({ file: join(dir, "deck.html"), watch: false, port }).catch((e) => e);
    expect(error).toBeInstanceOf(CliError);
    expect(error.exitCode).toBe(2);
  });

  it("resolveWithin rejects escapes and NUL", () => {
    expect(resolveWithin("/root", "/a/b.png")).toBe("/root/a/b.png");
    expect(resolveWithin("/root", "/../x")).toBeNull();
    expect(resolveWithin("/root", "/..%2fx")).toBeNull();
    expect(resolveWithin("/root", "/a%00b")).toBeNull();
    expect(resolveWithin("/root", "/%E0%A4%A")).toBeNull();
  });

  describe("host names", () => {
    const get = (port: number, path: string, host: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.end();
      });

    it("answers only to its own names and the ones allowed, on every path", async () => {
      const refused: string[] = [];
      await writeFile(join(dir, "asset.png"), "png");
      server = await startServer({
        file: join(dir, "deck.html"),
        watch: false,
        port: 0,
        allowHosts: ["mac.tail1234.ts.net"],
        onRefusedHost: (name) => refused.push(name),
      });
      const port = Number(new URL(server.url).port);
      for (const path of ["/", "/asset.png", "/__banger/core/index.js"]) {
        expect(await get(port, path, `127.0.0.1:${port}`), path).toBe(200);
        expect(await get(port, path, `localhost:${port}`), path).toBe(200);
        expect(await get(port, path, "mac.tail1234.ts.net"), path).toBe(200);
        expect(await get(port, path, "Mac.Tail1234.ts.net:4443"), path).toBe(200);
        expect(await get(port, path, `evil.test:${port}`), path).toBe(403);
        expect(await get(port, path, `127.0.0.1:${port + 1}`), path).toBe(403);
      }
      expect(await get(port, "/", "bad_host!name")).toBe(403);
      expect(refused).toEqual(["evil.test", "127.0.0.1"]);
    });

    it("hostAllowed", () => {
      expect(hostAllowed("127.0.0.1:80", 80)).toBe(true);
      expect(hostAllowed("[::1]:80", 80)).toBe(true);
      expect(hostAllowed("localhost", 80)).toBe(true);
      expect(hostAllowed(undefined, 80)).toBe(false);
      expect(hostAllowed("a.ts.net", 80, ["a.ts.net"])).toBe(true);
      expect(hostAllowed("b.a.ts.net", 80, ["a.ts.net"])).toBe(false);
    });
  });

  it("does not serve dotfiles or node_modules from the deck's folder", async () => {
    await mkdir(join(dir, ".banger"));
    await writeFile(join(dir, ".banger", "deck.json"), "{}");
    await writeFile(join(dir, ".env"), "SECRET=1");
    await mkdir(join(dir, "node_modules"));
    await writeFile(join(dir, "node_modules", "x.js"), "");
    server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
    const base = origin(server);
    for (const path of ["/.banger/deck.json", "/.env", "/node_modules/x.js", "/%2eenv"]) {
      expect((await fetch(base + path)).status, path).toBe(404);
    }
  });

  describe("/__banger/status", () => {
    const status: PresenterStatus = { account: { state: "logged_in", username: "alice" }, deck: { state: "none" } };
    const get = (port: number, host: string | undefined, method = "GET") =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path: "/__banger/status", method, headers: host === undefined ? {} : { host } }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        });
        req.on("error", reject);
        req.end();
      });

    it("answers on the server's own host names only, without CORS headers", async () => {
      let calls = 0;
      server = await startServer({
        file: join(dir, "deck.html"),
        watch: false,
        port: 0,
        status: async () => {
          calls += 1;
          return status;
        },
      });
      const port = Number(new URL(server.url).port);
      for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
        const res = await get(port, host);
        expect(res.status).toBe(200);
        expect(JSON.parse(res.body)).toEqual(status);
        expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
      }
      expect((await get(port, "evil.test")).status).toBe(403);
      server2 = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0, allowHosts: ["mac.ts.net"], status: async () => status });
      const port2 = Number(new URL(server2.url).port);
      expect((await get(port2, "mac.ts.net")).status).toBe(403);
      expect((await get(port, `127.0.0.1:${port + 1}`)).status).toBe(403);
      expect(calls).toBe(2);
      expect((await get(port, `127.0.0.1:${port}`, "POST")).status).toBe(405);
      const head = await get(port, `127.0.0.1:${port}`, "HEAD");
      expect(head.status).toBe(200);
      expect(calls).toBe(2);
    });

    it("answers 500 with a fixed message when the provider throws", async () => {
      server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0, status: () => Promise.reject(new Error("secret")) });
      const port = Number(new URL(server.url).port);
      const res = await get(port, `127.0.0.1:${port}`);
      expect(res.status).toBe(500);
      expect(res.body).toBe("status unavailable");
    });

    it("is a 404 without a status option", async () => {
      server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
      expect((await fetch(`${origin(server)}/__banger/status`)).status).toBe(404);
    });
  });

  it("contentType covers the kinds publish accepts", () => {
    expect(contentType("a.mp4")).toBe("video/mp4");
    expect(contentType("a.webm")).toBe("video/webm");
    expect(contentType("a.pdf")).toBe("application/pdf");
    expect(contentType("A.PDF")).toBe("application/pdf");
    expect(contentType("a.png")).toBe("image/png");
    expect(contentType("a.xyz")).toBe("application/octet-stream");
  });

  it("privatePath ignores case for node_modules", () => {
    const root = "/r";
    expect(privatePath(root, "/r/NODE_MODULES/x")).toBe(true);
    expect(privatePath(root, "/r/a/Node_Modules/x")).toBe(true);
    expect(privatePath(root, "/r/.env")).toBe(true);
    expect(privatePath(root, "/r/nodemodules/x")).toBe(false);
    expect(privatePath(root, "/r/my.node_modules/x")).toBe(false);
  });

  it("sharedHost tells allowed names from loopback names", () => {
    expect(sharedHost(SHARED)).toBe(true);
    expect(sharedHost("Mac.Tail1234.ts.net:443")).toBe(true);
    expect(sharedHost("127.0.0.1:80")).toBe(false);
    expect(sharedHost("localhost:80")).toBe(false);
    expect(sharedHost("[::1]:80")).toBe(false);
    expect(sharedHost(undefined)).toBe(false);
  });

  it("does not serve a link whose target is private", async () => {
    await writeFile(join(dir, ".env"), "SECRET=1");
    await mkdir(join(dir, "node_modules"));
    await writeFile(join(dir, "node_modules", "x.js"), "secret js");
    await symlink(join(dir, ".env"), join(dir, "pub.txt"));
    await symlink(join(dir, "node_modules", "x.js"), join(dir, "pub.js"));
    await symlink(join(dir, "asset.txt"), join(dir, ".link"));
    server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
    const base = origin(server);
    for (const path of ["/pub.txt", "/pub.js", "/.link", "/NODE_MODULES/x.js"]) {
      const res = await fetch(base + path);
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).not.toContain("secret");
    }
  });

  it("does not read a dotfile through an encoded path", async () => {
    await writeFile(join(dir, ".env"), "SECRET=1");
    await mkdir(join(dir, "img"));
    server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
    const port = portOf(server);
    for (const path of ["/%2e%2eenv", "/.%2fenv", "/img/..%2f.env", "/.env%2f.", "/."]) {
      const res = await rawGet(port, path, `127.0.0.1:${port}`);
      expect(res.status, path).toBe(404);
      expect(res.body, path).not.toContain("SECRET");
    }
  });

  it("serves assets under an allowed host name but never the account", async () => {
    await writeFile(join(dir, "asset.png"), "png");
    server = await startServer({
      file: join(dir, "deck.html"),
      watch: false,
      port: 0,
      allowHosts: [SHARED],
      status: async () => ({ account: { state: "logged_in", username: "secret-sentinel" }, deck: { state: "none" } }),
    });
    const port = portOf(server);
    expect((await rawGet(port, "/asset.png", SHARED)).status).toBe(200);
    expect((await rawGet(port, "/__banger/status", SHARED)).status).toBe(403);
    const local = await rawGet(port, "/__banger/status", `127.0.0.1:${port}`);
    expect(local.status).toBe(200);
    expect(local.body).toContain("secret-sentinel");
    expect((await rawGet(port, "/__banger/status", SHARED)).body).not.toContain("secret-sentinel");
  });

  describe("shared view", () => {
    const nfd = "が.png".normalize("NFD");
    const write = async (path: string, text = "x") => {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), text);
    };
    const populate = async () => {
      await write("asset.png", "png");
      await write("css/a.css", "a{}");
      await write("deck.pdf");
      await write("notes.pdf");
      await write("docs/a.pdf");
      await write("drafts/x.png");
      await write("drafts/keep.png");
      await write(`snap/${stopFileName(0, 0)}`);
      await write(`snap/ja/${pageFileName("sheet", 1)}`);
      await write(`images/${pageFileName("sheet", 1)}`);
      await write("notes.md");
      await write("font.woff");
      await write("sub/page.html");
      await write(".env", "SECRET");
      await write("node_modules/x.js");
      await write(nfd, "ga");
      await writeFile(join(dir, ".bangerignore"), "notes.pdf\ndocs/\ndrafts/*\n!drafts/keep.png\n");
      await symlink(join(dir, "asset.png"), join(dir, "inside.png"));
      await symlink(join(dir, "css"), join(dir, "linkdir"));
    };
    const paths = [
      "/", "/deck.html", "/asset.txt", "/asset.png", "/css/a.css", "/deck.pdf", "/notes.pdf", "/docs/a.pdf", "/drafts/x.png",
      "/drafts/keep.png", `/snap/${stopFileName(0, 0)}`, `/snap/ja/${pageFileName("sheet", 1)}`, `/images/${pageFileName("sheet", 1)}`,
      "/notes.md", "/font.woff", "/sub/page.html", "/.env", "/node_modules/x.js", "/inside.png", "/linkdir/a.css",
      `/${encodeURIComponent(nfd)}`, "/__banger/core/index.js",
    ];

    it("shares exactly what banger publish would send", async () => {
      await populate();
      await write("index.html", deck);
      server = await startServer({ file: join(dir, "index.html"), watch: false, port: 0, allowHosts: [SHARED] });
      const port = portOf(server);
      const ok: string[] = [];
      for (const path of paths.filter((p) => !["/", "/deck.html", "/__banger/core/index.js"].includes(p))) {
        if ((await rawGet(port, path, SHARED)).status === 200) ok.push(decodeURIComponent(path.slice(1)));
      }
      ok.push("index.html");
      const expected = listDeck(dir).files.map((f) => f.path);
      expect(ok.sort()).toEqual([...expected].sort());
      expect(ok.sort()).toEqual(
        ["asset.png", "css/a.css", "deck.pdf", "drafts/keep.png", `images/${pageFileName("sheet", 1)}`, "index.html", nfd].sort(),
      );
    });

    it("serves only the entry file and what publish would send under an allowed host name", async () => {
      await populate();
      const notShared: string[] = [];
      server = await startServer({
        file: join(dir, "deck.html"),
        watch: false,
        port: 0,
        allowHosts: [SHARED],
        onNotShared: (path) => notShared.push(path),
      });
      const port = portOf(server);
      const status = async (path: string) => (await rawGet(port, path, SHARED)).status;
      for (const path of ["/", "/deck.html", "/asset.png", "/css/a.css", "/__banger/core/index.js", "/deck.pdf", "/drafts/keep.png"]) {
        expect(await status(path), path).toBe(200);
      }
      for (const path of [
        "/asset.txt", "/notes.md", "/font.woff", "/sub/page.html", "/.env", "/notes.pdf", `/snap/${stopFileName(0, 0)}`,
        "/inside.png", "/linkdir/a.css", "/CSS/a.css", "/Asset.png",
      ]) {
        expect(await status(path), path).toBe(404);
      }
      const nfcPath = `/${encodeURIComponent("が.png".normalize("NFC"))}`;
      const res = await rawGet(port, nfcPath, SHARED);
      if (existsSync(join(dir, "が.png".normalize("NFC")))) {
        expect(res.status).toBe(200);
        expect(res.body).toBe("ga");
        expect(notShared).not.toContain("が.png".normalize("NFC"));
      } else {
        expect(res.status).toBe(404);
      }
    });

    it("keeps the wider scope on loopback names", async () => {
      await populate();
      server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0, allowHosts: [SHARED] });
      const port = portOf(server);
      const local = `127.0.0.1:${port}`;
      for (const path of [
        "/", "/asset.txt", "/asset.png", "/notes.md", "/font.woff", "/sub/page.html", "/notes.pdf", `/snap/${stopFileName(0, 0)}`,
        "/inside.png", "/linkdir/a.css", `/${encodeURIComponent(nfd)}`,
      ]) {
        expect((await rawGet(port, path, local)).status, path).toBe(200);
      }
      expect((await rawGet(port, "/.env", local)).status).toBe(404);
    });

    it("names a file it does not share once, and only when it exists", async () => {
      await populate();
      const notShared: string[] = [];
      server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0, allowHosts: [SHARED], onNotShared: (p) => notShared.push(p) });
      const port = portOf(server);
      for (const path of ["/notes.md", "/notes.md", "/nope.woff", "/.env", "/inside.png"]) await rawGet(port, path, SHARED);
      expect(notShared).toEqual(["notes.md", "inside.png"]);
    });

    it("shares only the entry file while .bangerignore has an error", async () => {
      await write("asset.png", "png");
      await symlink(join(dir, "asset.png"), join(dir, "inside.png"));
      await writeFile(join(dir, ".bangerignore"), "[ab].png\n");
      const errors: string[] = [];
      const notShared: string[] = [];
      server = await startServer({
        file: join(dir, "deck.html"),
        watch: false,
        port: 0,
        allowHosts: [SHARED],
        onIgnoreFileError: (m) => errors.push(m),
        onNotShared: (p) => notShared.push(p),
      });
      const port = portOf(server);
      for (const path of ["/", "/__banger/core/index.js"]) expect((await rawGet(port, path, SHARED)).status, path).toBe(200);
      for (const path of ["/asset.png", "/asset.png", "/inside.png"]) expect((await rawGet(port, path, SHARED)).status, path).toBe(404);
      expect(errors).toHaveLength(1);
      expect(errors[0]?.startsWith(".bangerignore line 1:")).toBe(true);
      expect(notShared).toEqual([]);
      expect((await rawGet(port, "/asset.png", `127.0.0.1:${port}`)).status).toBe(200);
      await writeFile(join(dir, ".bangerignore"), "other.png\n");
      expect((await rawGet(port, "/asset.png", SHARED)).status).toBe(200);
    });
  });

  it("reloads when a missing reference is created", async () => {
    server = await startServer({ file: join(dir, "deck.html"), watch: true, port: 0 });
    await sleep(500);
    await fetch(server.url);
    expect((await fetch(`${origin(server)}/img/new.png`)).status).toBe(404);
    const sub = await subscribe(origin(server));
    await sleep(200);
    await mkdir(join(dir, "img"));
    await writeFile(join(dir, "img", "new.png"), "png");
    await sleep(800);
    sub.stop();
    expect(sub.events.filter((e) => e === "reload")).toHaveLength(1);
  });

  it("does not remember a private name that was missing", async () => {
    server = await startServer({ file: join(dir, "deck.html"), watch: true, port: 0 });
    await sleep(500);
    await fetch(server.url);
    expect((await fetch(`${origin(server)}/.env`)).status).toBe(404);
    const sub = await subscribe(origin(server));
    await sleep(200);
    await writeFile(join(dir, ".env"), "SECRET");
    await sleep(600);
    sub.stop();
    expect(sub.events).toEqual([]);
  });

  it("reloads when the target of a served link changes", async () => {
    await symlink(join(dir, "asset.txt"), join(dir, "inside.txt"));
    server = await startServer({ file: join(dir, "deck.html"), watch: true, port: 0 });
    await sleep(500);
    await fetch(server.url);
    expect((await fetch(`${origin(server)}/inside.txt`)).status).toBe(200);
    const sub = await subscribe(origin(server));
    await sleep(200);
    await writeFile(join(dir, "asset.txt"), "changed asset");
    await sleep(800);
    sub.stop();
    expect(sub.events.filter((e) => e === "reload")).toHaveLength(1);
  });
});

/** A raw request with any headers, keeping the response headers. */
const rawRequest = (port: number, path: string, headers: Record<string, string>, method = "GET") =>
  new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers, method }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });

describe("Service Worker registration", () => {
  it("answers a worker script request with one that unregisters itself", async () => {
    await writeFile(join(dir, "sw.js"), "self.onfetch = () => {};");
    server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
    const worker = await fetch(`${origin(server)}/sw.js`, { headers: { "service-worker": "script" } });
    expect(worker.headers.get("content-type")).toContain("text/javascript");
    expect(await worker.text()).toContain("self.registration.unregister()");
    expect(await (await fetch(`${origin(server)}/sw.js`)).text()).toBe("self.onfetch = () => {};");
  });
});

describe("a request passed on by a proxy", () => {
  it.each(["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "forwarded", "tailscale-user-login"])(
    "is treated as shared when it carries %s, whatever its Host says",
    async (name) => {
      await writeFile(join(dir, "notes.md"), "private notes");
      server = await startServer({
        file: join(dir, "deck.html"),
        watch: false,
        port: 0,
        status: async () => ({ account: { state: "logged_out" }, deck: { state: "none" } }),
      });
      const port = portOf(server);
      const headers = { host: `127.0.0.1:${port}`, [name]: "100.64.0.2" };
      expect((await rawRequest(port, "/__banger/status", headers)).status).toBe(403);
      expect((await rawRequest(port, "/notes.md", headers)).status).toBe(404);
      expect((await rawRequest(port, "/deck.html", headers)).status).toBe(200);
      expect((await rawRequest(port, "/notes.md", { host: headers.host })).status).toBe(200);
    },
  );
});

describe("Range requests", () => {
  const start = async () => {
    await writeFile(join(dir, "clip.mp4"), "0123456789");
    await writeFile(join(dir, "empty.mp4"), "");
    server = await startServer({ file: join(dir, "deck.html"), watch: false, port: 0 });
    const port = portOf(server);
    return (range?: string, method?: string, path = "/clip.mp4") =>
      rawRequest(port, path, { host: `127.0.0.1:${port}`, ...(range ? { range } : {}) }, method);
  };

  it.each([
    ["bytes=2-4", "234", "bytes 2-4/10"],
    ["bytes=7-", "789", "bytes 7-9/10"],
    ["bytes=-3", "789", "bytes 7-9/10"],
    ["bytes=8-99", "89", "bytes 8-9/10"],
    ["bytes=-99", "0123456789", "bytes 0-9/10"],
  ])("answers %s with 206", async (range, body, contentRange) => {
    const get = await start();
    const res = await get(range);
    expect(res.status).toBe(206);
    expect(res.body).toBe(body);
    expect(res.headers["content-range"]).toBe(contentRange);
    expect(res.headers["content-length"]).toBe(String(body.length));
    const head = await get(range, "HEAD");
    expect(head.status).toBe(206);
    expect(head.headers["content-range"]).toBe(contentRange);
    expect(head.headers["content-length"]).toBe(String(body.length));
    expect(head.body).toBe("");
  });

  it("answers 416 for a range outside the file", async () => {
    const get = await start();
    for (const range of ["bytes=10-", "bytes=-0"]) {
      const res = await get(range);
      expect(res.status).toBe(416);
      expect(res.headers["content-range"]).toBe("bytes */10");
    }
  });

  it("sends the whole file with its length without a single byte range", async () => {
    const get = await start();
    for (const range of [undefined, "bytes=0-1,5-6", "bytes=4-2", "items=0-1"]) {
      const res = await get(range);
      expect(res.status).toBe(200);
      expect(res.body).toBe("0123456789");
      expect(res.headers["accept-ranges"]).toBe("bytes");
      expect(res.headers["content-length"]).toBe("10");
    }
    const empty = await get(undefined, "GET", "/empty.mp4");
    expect([empty.status, empty.body, empty.headers["content-length"]]).toEqual([200, "", "0"]);
  });
});

describe("edge paths", () => {
  it("takes a Host without a port as port 80", () => {
    expect(hostAllowed("127.0.0.1", 80)).toBe(true);
    expect(hostAllowed("localhost", 80)).toBe(true);
    expect(hostAllowed("127.0.0.1", 4321)).toBe(false);
  });

  it("serves from a deck folder that is the root of the file system", () => {
    expect(resolveWithin("/", "/index.html")).toBe(resolve("/index.html"));
  });

  it("keeps the page reloading while the entry file is gone", async () => {
    server = await startServer({ file: join(dir, "deck.html"), watch: true, port: 0 });
    // FSEvents can replay the writes from beforeEach right after the watcher starts.
    await sleep(500);
    await rm(join(dir, "deck.html"));
    const res = await fetch(server.url);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("EventSource");
    const sub = await subscribe(origin(server));
    await sleep(200);
    await writeFile(join(dir, "deck.html"), deck);
    await sleep(800);
    sub.stop();
    expect(sub.events).toContain("reload");
  });
});
