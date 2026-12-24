import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runBin } from "./helpers.js";

let work = "";
let server: Server;
let host = "";

/** A loopback site that never leaves this machine: `me` names the account after the token (`bgr_<name>`). */
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "banger-recovery-e2e-"));
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const name = (req.headers.authorization ?? "").replace("Bearer bgr_", "");
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const send = (status: number, data?: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(data === undefined ? undefined : JSON.stringify(data));
      };
      if (path === "/api/v1/me") return send(200, { username: name });
      if (path === "/api/v1/uploads") {
        const files = (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { files: { path: string; sha256: string }[] }).files;
        return send(200, { upload_id: "u1", uploads: files.map((f) => ({ path: f.path, sha256: f.sha256, method: "PUT", url: `${host}/blob/${f.sha256}` })) });
      }
      if (path.startsWith("/blob/")) return send(204);
      if (path === "/api/v1/decks") return send(201, { url: `${host}/${name}/deck`, slug: "deck", version: 1 });
      return send(404, { error: { code: "not_found", message: "no route" } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(work, { recursive: true, force: true });
});

/**
 * On a loaded machine (the core e2e taking screenshots at the same time) several fsyncs in a row can outlast the CLI's 5 s
 * lock wait. That timeout is the CLI's designed answer, not a lost record, so only that exit is retried.
 */
async function retryLockWait(run: () => ReturnType<typeof runBin>): ReturnType<typeof runBin> {
  for (let attempt = 1; ; attempt++) {
    const result = await run();
    if (result.code === 0 || attempt === 3 || !result.stderr.includes("another banger process is changing")) return result;
  }
}

describe("recovery e2e", () => {
  it("keeps every profile when several logins run at once (AC-RC-15)", async () => {
    const config = join(work, "config-login");
    const names = Array.from({ length: 8 }, (_, i) => `p${i}`);
    const results = await Promise.all(
      names.map((name) => retryLockWait(() => runBin(["login", "--profile", name, "--token", `bgr_${name}`], { env: { BANGER_HOST: host, XDG_CONFIG_HOME: config } }))),
    );
    for (const result of results) expect(result.code, result.stderr).toBe(0);
    const saved = JSON.parse(await readFile(join(config, "banger", "credentials.json"), "utf8")) as { hosts: Record<string, { profiles: Record<string, unknown> }> };
    expect(Object.keys(saved.hosts[host].profiles).sort()).toEqual([...names].sort());
  });

  it("keeps every account's record when several publishes run at once (AC-RC-15)", async () => {
    const dir = join(work, "deck");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "index.html"), "<bang-root></bang-root>");
    const config = join(work, "config-publish");
    const names = Array.from({ length: 6 }, (_, i) => `acct${i}`);
    const results = await Promise.all(
      names.map((name) =>
        retryLockWait(() => runBin(["publish", dir, "--skip-check"], { env: { BANGER_HOST: host, XDG_CONFIG_HOME: config, BANGER_TOKEN: `bgr_${name}` } })),
      ),
    );
    for (const result of results) expect(result.code, result.stderr).toBe(0);
    const state = JSON.parse(await readFile(join(dir, ".banger", "deck.json"), "utf8")) as { decks: Record<string, { accounts: Record<string, unknown> }>; pending?: unknown };
    expect(Object.keys(state.decks[host].accounts).sort()).toEqual([...names].sort());
    expect(state.pending).toBeUndefined();
  });
});
