import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";
import { CORE_PACKAGE } from "./core-package.js";
import { startServer, type DeckServer } from "./server.js";

const CDN = `https://cdn.jsdelivr.net/npm/${CORE_PACKAGE}@0.1.0/dist/index.js`;
const deck = `<html><body>\n<script type="module" src="${CDN}"></script>\n<p>hi</p>\n</body></html>\n`;

const origin = (s: DeckServer) => new URL(s.url).origin;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

/**
 * Runs `fn` against a watching server over a folder of its own, so the tests, which mostly wait, can run at the same
 * time. `prepare` changes the folder before the watch starts.
 */
async function watching(fn: (dir: string, server: DeckServer) => Promise<void>, prepare?: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "banger-reload-"));
  let server: DeckServer | undefined;
  try {
    await writeFile(join(dir, "deck.html"), deck);
    await writeFile(join(dir, "asset.txt"), "asset");
    await prepare?.(dir);
    server = await startServer({ file: join(dir, "deck.html"), watch: true, port: 0 });
    await fn(dir, server);
  } finally {
    await server?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

describe.concurrent("live reload", () => {
  it("sends reload when the deck changes", ({ expect }) =>
    watching(async (dir, server) => {
      await sleep(500);
      await fetch(server.url);
      const sub = await subscribe(origin(server));
      await sleep(200);
      await writeFile(join(dir, "deck.html"), `${deck}<!-- changed -->`);
      await sleep(800);
      sub.stop();
      expect(sub.events).toContain("reload");
    }));

  it("does not reload for files it never served", ({ expect }) =>
    watching(async (dir, server) => {
      // FSEvents can replay the writes made before the watcher started.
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
    }));

  it("reloads when a missing reference is created", ({ expect }) =>
    watching(async (dir, server) => {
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
    }));

  it("does not remember a private name that was missing", ({ expect }) =>
    watching(async (dir, server) => {
      await sleep(500);
      await fetch(server.url);
      expect((await fetch(`${origin(server)}/.env`)).status).toBe(404);
      const sub = await subscribe(origin(server));
      await sleep(200);
      await writeFile(join(dir, ".env"), "SECRET");
      await sleep(600);
      sub.stop();
      expect(sub.events).toEqual([]);
    }));

  it("reloads when the target of a served link changes", ({ expect }) =>
    watching(
      async (dir, server) => {
        await sleep(500);
        await fetch(server.url);
        expect((await fetch(`${origin(server)}/inside.txt`)).status).toBe(200);
        const sub = await subscribe(origin(server));
        await sleep(200);
        await writeFile(join(dir, "asset.txt"), "changed asset");
        await sleep(800);
        sub.stop();
        expect(sub.events.filter((e) => e === "reload")).toHaveLength(1);
      },
      (dir) => symlink(join(dir, "asset.txt"), join(dir, "inside.txt")),
    ));

  it("keeps the page reloading while the entry file is gone", ({ expect }) =>
    watching(async (dir, server) => {
      // FSEvents can replay the writes made before the watcher started.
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
    }));
});
