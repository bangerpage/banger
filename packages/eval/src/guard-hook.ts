import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { matchForbiddenCommand } from "./guard.js";

/** Exit code for a PreToolUse hook: 2 stops the tool call. Anything unexpected stops it too (fail closed). */
export function main(stdin: string): number {
  try {
    const input: unknown = JSON.parse(stdin);
    const command = (input as { tool_input?: { command?: unknown } } | null)?.tool_input?.command;
    if (typeof command !== "string") {
      process.stderr.write("guard: the hook input has no command\n");
      return 2;
    }
    const kind = matchForbiddenCommand(command);
    if (kind === "feedback-send") {
      process.stderr.write("blocked: banger feedback send without --dry-run is not allowed in eval runs\n");
      return 2;
    }
    if (kind === "gh") {
      process.stderr.write("blocked: gh is not allowed in eval runs\n");
      return 2;
    }
    return 0;
  } catch (error) {
    process.stderr.write(`guard: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  let text = "";
  try {
    text = readFileSync(0, "utf8");
  } catch {
    process.stderr.write("guard: cannot read stdin\n");
  }
  process.exitCode = main(text);
}
