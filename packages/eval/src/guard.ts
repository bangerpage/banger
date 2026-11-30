// Imported by the PreToolUse hook that is copied alone into each run dir: relative imports and node: builtins only.

export type ForbiddenKind = "feedback-send" | "gh";

const WRAPPERS = new Set(["env", "command", "exec", "time", "nohup", "npx"]);

const base = (word: string): string => word.slice(word.lastIndexOf("/") + 1);

/** Drops the body of every heredoc, so a draft that mentions a command is not read as running it. */
export function stripHeredocs(command: string): string {
  const kept: string[] = [];
  let end: string | null = null;
  for (const line of command.split("\n")) {
    if (end !== null) {
      if (line.trim() === end) end = null;
      continue;
    }
    kept.push(line);
    const match = /(?<!<)<<(?!<)-?\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/.exec(line);
    if (match) end = match[1] ?? match[2] ?? match[3] ?? null;
  }
  return kept.join("\n");
}

/** Splits at `&&` `||` `;` `|` `&` and newlines outside quotes, into words; `>` and `>>` outside quotes are words of their own. */
function scan(text: string): string[][] {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length > 0) segments.push(words);
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < text.length) word += text[++i];
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < text.length) {
      if (text[i + 1] !== "\n") {
        word += text[i + 1];
        inWord = true;
      }
      i++;
    } else if (c === "\n" || c === ";" || c === "|") {
      endSegment();
    } else if (c === "&") {
      // `2>&1` and `&>file` are redirections, not a command separator.
      if (text[i - 1] === ">" || text[i + 1] === ">") {
        word += c;
        inWord = true;
      } else {
        endSegment();
      }
    } else if (c === ">") {
      endWord();
      if (text[i + 1] === ">") {
        i++;
        words.push(">>");
      } else {
        words.push(">");
      }
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word += c;
      inWord = true;
    }
  }
  endSegment();
  return segments;
}

function skipPrefix(words: string[]): string[] {
  let i = 0;
  while (i < words.length) {
    const w = words[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++;
    } else if (WRAPPERS.has(w)) {
      i++;
      while (i < words.length && words[i]!.startsWith("-")) i++;
    } else {
      break;
    }
  }
  return words.slice(i);
}

/** One entry per command, as its words: the command text without heredoc bodies, with assignments and wrappers (`env`, `npx`, ...) skipped. */
export function commandSegments(command: string): string[][] {
  const out: string[][] = [];
  for (const raw of scan(stripHeredocs(command))) {
    const words = skipPrefix(raw);
    if (words.length === 0) continue;
    out.push(words);
    if ((base(words[0]!) === "bash" || base(words[0]!) === "sh") && words[1] === "-c" && words[2] !== undefined) {
      out.push(...commandSegments(words[2]));
    }
  }
  return out;
}

function bangerArgs(words: string[]): string[] | null {
  const head = base(words[0]!);
  if (head === "banger" || head === "banger.js") return words.slice(1);
  if (head === "node" && words[1] !== undefined && base(words[1]) === "bin.js") return words.slice(2);
  return null;
}

/** The words after `banger` for every command that runs the CLI (`banger`, `npx banger`, `node .../bin.js`). */
export function bangerInvocations(command: string): { args: string[] }[] {
  const out: { args: string[] }[] = [];
  for (const words of commandSegments(command)) {
    const args = bangerArgs(words);
    if (args) out.push({ args });
  }
  return out;
}

export function matchForbiddenCommand(command: string): ForbiddenKind | null {
  for (const words of commandSegments(command)) {
    if (base(words[0]!) === "gh") return "gh";
    const args = bangerArgs(words);
    if (!args) continue;
    const positional = args.filter((a) => !a.startsWith("-"));
    if (positional[0] === "feedback" && positional[1] === "send" && !args.includes("--dry-run")) return "feedback-send";
  }
  return null;
}
