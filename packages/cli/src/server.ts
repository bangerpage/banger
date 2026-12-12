import { createReadStream, lstatSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, extname, join, normalize, relative, resolve, sep } from "node:path";
import { CORE_PACKAGE, coreDistDir } from "./core-package.js";
import { CliError, readInput } from "./errors.js";
import type { PresenterStatus } from "./platform/status.js";
import { injectBeforeBodyEnd, rewriteRuntimeScript } from "./html-transform.js";
import { isPrivateName, readIgnoreRules, selectFile } from "./publish-set.js";

export interface DeckServer {
  url: string;
  urlFor(query?: string): string;
  close(): Promise<void>;
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
};

export function contentType(file: string): string {
  return CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
}

/** Resolves a URL path under `root`; null when it escapes `root` or contains a NUL. */
export function resolveWithin(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const base = resolve(root);
  const full = normalize(join(base, decoded));
  return full === base || full.startsWith(base + sep) ? full : null;
}

/**
 * The real path of `target` when it is a regular file whose real path is still under the real `root`; null otherwise.
 * `resolveWithin` only checks the spelling of the path, and a symbolic link inside a deck could point anywhere on disk.
 */
export function servableFile(root: string, target: string): string | null {
  try {
    const real = realpathSync(target);
    const realRoot = realpathSync(root);
    if (!real.startsWith(realRoot + sep) || !statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

const LOOPBACK_NAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The lowercased name and the port (if any) of a Host header; null when it does not parse. */
function splitHost(host: string | undefined): [string, string | undefined] | null {
  const match = /^(\[[0-9a-f:.]+\]|[^:]+)(?::(\d+))?$/.exec((host ?? "").toLowerCase());
  return match ? [match[1] as string, match[2]] : null;
}

/**
 * Whether a request's Host header names this server. A page on another site can make its own name resolve to
 * 127.0.0.1 (DNS rebinding) and then read the preview as same-origin; its Host header still carries that name.
 * `allowHosts` adds names a proxy forwards under (a tailnet name, for example), with any port.
 */
export function hostAllowed(host: string | undefined, port: number, allowHosts: readonly string[] = []): boolean {
  const parts = splitHost(host);
  if (!parts) return false;
  const [name, hostPort] = parts;
  if (LOOPBACK_NAMES.has(name)) return hostPort === String(port);
  return allowHosts.some((allowed) => allowed.toLowerCase() === name);
}

/** The host name of a Host header, without its port; null when it is not a plain DNS name (nothing to suggest). */
export function hostName(host: string | undefined): string | null {
  const name = (host ?? "").toLowerCase().replace(/:\d+$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(name) && name.length <= 253 ? name : null;
}

/** A path under the deck's folder that `banger publish` would not send either: a dotfile or folder, or node_modules. */
export function privatePath(root: string, target: string): boolean {
  return relative(root, target)
    .split(sep)
    .some((part) => isPrivateName(part) || part.toLowerCase() === "node_modules");
}

/**
 * Whether a request that `hostAllowed` let through came under a name added with `allowHosts` (a shared view)
 * rather than a loopback name.
 */
export function sharedHost(host: string | undefined): boolean {
  const parts = splitHost(host);
  return parts !== null && !LOOPBACK_NAMES.has(parts[0]);
}

/** `target` as the disk spells it, relative to the real root; null when it cannot be resolved. */
function diskRelative(diskRoot: string, target: string): string | null {
  try {
    return relative(diskRoot, realpathSync.native(target)).split(sep).join("/");
  } catch {
    return null;
  }
}

const MISSING_LIMIT = 1000;

const RELOAD_SNIPPET = `<script>new EventSource("/__banger/events").addEventListener("reload",()=>location.reload())</script>`;
const EVENTS_PATH = "/__banger/events";
const STATUS_PATH = "/__banger/status";
const CORE_PREFIX = "/__banger/core/";

export async function startServer(opts: {
  file: string;
  watch: boolean;
  port?: number;
  status?: () => Promise<PresenterStatus>;
  /** Host names besides 127.0.0.1 and localhost that may reach the server, such as a tailnet name behind a proxy. */
  allowHosts?: readonly string[];
  /** Called once per host name the server refused, so the CLI can say how to allow it. */
  onRefusedHost?: (name: string) => void;
  /** Called once per path, when a shared view (a name from `allowHosts`) did not serve an existing file `banger publish` would not send. */
  onNotShared?: (path: string) => void;
  /** Called once per distinct message, when a shared request found `.bangerignore` unusable. */
  onIgnoreFileError?: (message: string) => void;
}): Promise<DeckServer> {
  readInput(opts.file);
  const file = resolve(opts.file);
  const root = dirname(file);
  const realRoot = realpathSync(root);
  const diskRoot = realpathSync.native(root);
  const served = new Set<string>();
  const missing = new Set<string>();
  const notShared = new Set<string>();
  const ignoreErrors = new Set<string>();
  let live = opts.watch;
  const clients = new Set<ServerResponse>();
  const refused = new Set<string>();
  let listenPort = 0;

  const send = (res: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8") => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    res.end(body);
  };

  const server = createServer((req, res) => {
    if (!hostAllowed(req.headers.host, listenPort, opts.allowHosts)) {
      const name = hostName(req.headers.host);
      if (name && opts.onRefusedHost && !refused.has(name)) {
        refused.add(name);
        opts.onRefusedHost(name);
      }
      return send(res, 403, "forbidden");
    }
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed");
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";

    if (urlPath === EVENTS_PATH && live) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": connected\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }

    if (urlPath === STATUS_PATH && opts.status) {
      // The account is for this machine only, not for the names `allowHosts` adds.
      if (!hostAllowed(req.headers.host, listenPort)) return send(res, 403, "forbidden");
      if (req.method === "HEAD") return send(res, 200, "", "application/json; charset=utf-8");
      opts.status().then(
        (status) => send(res, 200, JSON.stringify(status), "application/json; charset=utf-8"),
        () => send(res, 500, "status unavailable"),
      );
      return;
    }

    const isCore = urlPath.startsWith(CORE_PREFIX);
    const base = isCore ? coreDistDir() : root;
    const target = resolveWithin(base, isCore ? urlPath.slice(CORE_PREFIX.length) : urlPath === "/" ? basename(file) : urlPath);
    if (!target) return send(res, 404, "not found");
    let real: string;
    if (isCore) {
      const found = servableFile(base, target);
      if (!found) return send(res, 404, "not found");
      real = found;
    } else {
      if (privatePath(root, target)) return send(res, 404, "not found");
      const found = servableFile(root, target);
      if (!found) {
        if (live) {
          if (missing.size >= MISSING_LIMIT) missing.delete(missing.values().next().value as string);
          missing.add(target);
        }
        return send(res, 404, "not found");
      }
      if (privatePath(realRoot, found)) return send(res, 404, "not found");
      real = found;
      const rel = relative(root, target).split(sep).join("/");
      if (sharedHost(req.headers.host) && rel !== basename(file)) {
        let rules;
        try {
          rules = readIgnoreRules(root);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!ignoreErrors.has(message)) {
            ignoreErrors.add(message);
            opts.onIgnoreFileError?.(message);
          }
          return send(res, 404, "not found");
        }
        const diskRel = diskRelative(diskRoot, target);
        let shared = diskRel !== null && diskRel.normalize("NFC") === rel.normalize("NFC");
        if (shared) {
          let entry;
          try {
            entry = lstatSync(target);
          } catch {
            return send(res, 404, "not found");
          }
          shared = selectFile(diskRel as string, entry, rules).kind === "send";
        }
        if (!shared) {
          if (!notShared.has(rel)) {
            notShared.add(rel);
            opts.onNotShared?.(rel);
          }
          return send(res, 404, "not found");
        }
      }
      served.add(target);
      served.add(join(root, relative(realRoot, real)));
    }

    const type = contentType(target);
    if (!isCore && extname(target).toLowerCase() === ".html") {
      let source: string;
      try {
        source = readFileSync(real, "utf8");
      } catch {
        // Unreadable, or removed since the check above; a throw here would end the preview.
        return send(res, 404, "not found");
      }
      let html = rewriteRuntimeScript(source, CORE_PACKAGE, `${CORE_PREFIX}index.js`);
      if (live) html = injectBeforeBodyEnd(html, RELOAD_SNIPPET);
      return send(res, 200, req.method === "HEAD" ? "" : html, type);
    }
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    if (req.method === "HEAD") return res.end();
    // The file can disappear between the stat above and the open; an unhandled stream error would end the preview.
    createReadStream(real)
      .on("error", () => res.destroy())
      .pipe(res);
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      rejectListen(
        error.code === "EADDRINUSE"
          ? new CliError(2, `port ${opts.port} is already in use`)
          : new CliError(2, `cannot start the server: ${error.message}`),
      );
    });
    server.listen(opts.port ?? 0, "127.0.0.1", resolveListen);
  });

  listenPort = (server.address() as AddressInfo).port;

  let watcher: FSWatcher | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const shutdown = async () => {
    clearTimeout(timer);
    watcher?.close();
    for (const client of clients) client.end();
    server.closeAllConnections();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  };

  const stopLive = (reason: string) => {
    if (!live) return;
    live = false;
    clearTimeout(timer);
    watcher?.close();
    for (const client of clients) client.end();
    clients.clear();
    process.stderr.write(`banger: live reload is off: ${reason}; refresh the page to see changes\n`);
  };

  try {
    if (live) {
      try {
        watcher = watch(root, { recursive: true }, (_event, name) => {
          if (!name) return;
          const key = join(root, name.toString());
          if (!served.has(key) && !missing.has(key)) return;
          missing.delete(key);
          clearTimeout(timer);
          timer = setTimeout(() => {
            for (const client of clients) client.write("event: reload\ndata: {}\n\n");
          }, 100);
        });
      } catch (error) {
        stopLive(error instanceof Error ? error.message : String(error));
      }
      // An FSWatcher without an error listener throws (the folder was removed, too many open files) and ends the preview.
      watcher?.on("error", (error) => stopLive(error.message));
    }
  } catch (error) {
    await shutdown();
    throw error;
  }

  const origin = `http://127.0.0.1:${listenPort}`;
  const entry = `${origin}/${encodeURIComponent(basename(file))}`;
  return {
    url: entry,
    urlFor: (query) => (query ? `${entry}?${query}` : entry),
    close: shutdown,
  };
}
