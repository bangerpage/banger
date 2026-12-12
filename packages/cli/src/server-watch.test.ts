import { EventEmitter } from "node:events";
import { createServer } from "node:net";
import { watch, type FSWatcher } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { startServer, type DeckServer } from "./server.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, watch: vi.fn(actual.watch) };
});

let dir = "";
let server: DeckServer | undefined;
let stderr: MockInstance<typeof process.stderr.write>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "banger-watch-"));
  await writeFile(join(dir, "deck.html"), "<html><body><p>hi</p></body></html>");
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  stderr.mockRestore();
  vi.mocked(watch).mockReset();
  await rm(dir, { recursive: true, force: true });
});

const origin = (s: DeckServer) => new URL(s.url).origin;
const liveOffLines = () => stderr.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith("banger: live reload is off: "));

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

/** A watcher that can be told to fail, like an FSWatcher. */
class FakeWatcher extends EventEmitter {
  close = vi.fn();
}
const asWatcher = (fake: FakeWatcher) => fake as unknown as FSWatcher;

describe("server watch failures", () => {
  it("keeps serving without live reload when the watch cannot start", async () => {
    vi.mocked(watch).mockImplementationOnce(() => {
      throw Object.assign(new Error("ENOENT: no such file or directory, watch"), { code: "ENOENT" });
    });
    server = await startServer({ file: join(dir, "deck.html"), watch: true, port: 0 });
    const html = await (await fetch(server.url)).text();
    expect(html).toContain("hi");
    expect(html).not.toContain("EventSource");
    expect((await fetch(`${origin(server)}/__banger/events`)).status).toBe(404);
    expect(liveOffLines()).toHaveLength(1);
    await server.close();
    server = undefined;
  });

  it("closes the port and rethrows when something other than the watch fails after listening", async () => {
    const fake = new FakeWatcher();
    fake.on = () => {
      throw new Error("boom");
    };
    vi.mocked(watch).mockImplementationOnce(() => asWatcher(fake));
    const port = await freePort();
    await expect(startServer({ file: join(dir, "deck.html"), watch: true, port })).rejects.toThrow("boom");
    expect(fake.close).toHaveBeenCalled();
    server = await startServer({ file: join(dir, "deck.html"), watch: false, port });
    expect(new URL(server.url).port).toBe(String(port));
  });

  it("drops to manual refresh when the watcher fails while running", async () => {
    const fake = new FakeWatcher();
    vi.mocked(watch).mockImplementationOnce(() => asWatcher(fake));
    server = await startServer({ file: join(dir, "deck.html"), watch: true, port: 0 });
    expect(await (await fetch(server.url)).text()).toContain("EventSource");
    const res = await fetch(`${origin(server)}/__banger/events`);
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    await reader.read();
    fake.emit("error", new Error("EMFILE: too many open files"));
    fake.emit("error", new Error("EMFILE: too many open files"));
    expect((await reader.read()).done).toBe(true);
    expect((await fetch(`${origin(server)}/__banger/events`)).status).toBe(404);
    expect(await (await fetch(server.url)).text()).not.toContain("EventSource");
    expect(liveOffLines()).toHaveLength(1);
  });
});
