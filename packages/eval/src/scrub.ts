import { userInfo, homedir } from "node:os";
import { CREDENTIAL_NAMES } from "./env-names.js";

export interface ScrubContext {
  secrets: string[];
  home: string;
  osUser: string;
  runDirs: string[];
}

/** Account names that containers and CI images run as; as words they are too common to hide without breaking CSS (`:root`) and commands (`node`). */
const COMMON_USERS = new Set(["root", "node", "runner", "user", "admin", "ubuntu"]);

// A transcript line is JSON, where the newline before a token is the two characters `\n`, and `n` is a word character.
const TOKEN_START = String.raw`(?:\b|(?<=\\[nrt]))`;

const TOKEN_PATTERNS = [
  new RegExp(`${TOKEN_START}bgr_[A-Za-z0-9_]{8,}`, "g"),
  new RegExp(`${TOKEN_START}(?:AKIA|ASIA)[0-9A-Z]{16}\\b`, "g"),
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  new RegExp(`${TOKEN_START}sk-[A-Za-z0-9_-]{20,}`, "g"),
  new RegExp(`${TOKEN_START}gh[pousr]_[A-Za-z0-9]{20,}`, "g"),
  new RegExp(`${TOKEN_START}github_pat_[A-Za-z0-9_]{20,}`, "g"),
  new RegExp(`${TOKEN_START}eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}`, "g"),
];

// The lookbehind and lookahead keep `@bangerpage/core@0.3.1-rc.1` (preceded by `/`, or a version) from reading as an address.
const EMAIL = /(?<![\w@/.+-])[\w.+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w@/-])/g;

const URL_USERINFO = /^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+@/i;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceAllLiteral(text: string, from: string, to: string): string {
  return from === "" ? text : text.split(from).join(to);
}

export function scrubContextFrom(env: NodeJS.ProcessEnv, runDirs: string[]): ScrubContext {
  const secrets = Object.entries(env)
    .filter(
      ([name, value]) =>
        typeof value === "string" &&
        value.length >= 8 &&
        (/(KEY|TOKEN|SECRET|PASSWORD)/i.test(name) || (CREDENTIAL_NAMES as readonly string[]).includes(name) || URL_USERINFO.test(value)),
    )
    .map(([, value]) => value as string);
  let osUser = "";
  try {
    osUser = userInfo().username;
  } catch {
    osUser = env.USER ?? "";
  }
  return { secrets: [...new Set(secrets)], home: homedir(), osUser, runDirs: [...new Set(runDirs)] };
}

export function scrubText(text: string, ctx: ScrubContext): string {
  let out = text;
  for (const secret of [...ctx.secrets].sort((a, b) => b.length - a.length)) out = replaceAllLiteral(out, secret, "[redacted]");
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, "[redacted]");

  // Longest first, so `/private/var/.../run` is not left as `/private<run>` after the shorter `/var/.../run` matched.
  const paths: [string, string][] = [...ctx.runDirs.map((dir): [string, string] => [dir, "<run>"])];
  if (ctx.home.length > 1) paths.push([ctx.home, "~"]);
  for (const [from, to] of paths.sort((a, b) => b[0].length - a[0].length)) out = replaceAllLiteral(out, from, to);

  if (ctx.osUser !== "") {
    const user = escapeRegExp(ctx.osUser);
    out = out.replace(new RegExp(`(?<=/(?:Users|home)/)${user}(?![A-Za-z0-9_-])`, "g"), "<user>");
    if (!COMMON_USERS.has(ctx.osUser.toLowerCase())) {
      out = out.replace(new RegExp(`(?<![A-Za-z0-9_-])${user}(?![A-Za-z0-9_-])`, "g"), "<user>");
    }
  }
  return out.replace(EMAIL, "<email>");
}

function omitImages(value: unknown): boolean {
  if (Array.isArray(value)) return value.map(omitImages).some(Boolean);
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  let changed = false;
  if (o.type === "base64" && typeof o.data === "string") {
    o.data = `<omitted ${Buffer.byteLength(o.data)} bytes>`;
    changed = true;
  }
  for (const child of Object.values(o)) if (omitImages(child)) changed = true;
  return changed;
}

/** Replaces the base64 payload of an image a tool returned, so a transcript stays small. A line that is not JSON is returned as it is. */
export function compactTranscriptLine(line: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return line;
  }
  return omitImages(parsed) ? JSON.stringify(parsed) : line;
}
