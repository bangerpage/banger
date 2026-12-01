import { createCssVariablesTheme, createHighlighterCore, type HighlighterCore, type LanguageInput } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { SYNTAX_COLORS, type CodeSyntax, type SyntaxKind } from "./code-lines.js";

// Each import is a literal so esbuild bundles the grammar into a chunk; a computed specifier would not be bundled.
export const LANG_LOADERS: Record<Exclude<CodeSyntax, "text">, () => Promise<{ default: LanguageInput }>> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
};

export interface CodeToken {
  text: string;
  kind: SyntaxKind | null;
}

const theme = createCssVariablesTheme({ name: "banger", variablePrefix: "--bs-", fontStyle: false });

let highlighter: Promise<HighlighterCore> | null = null;

function sharedHighlighter(): Promise<HighlighterCore> {
  highlighter ??= createHighlighterCore({ themes: [theme], langs: [], engine: createJavaScriptRegexEngine() });
  return highlighter;
}

const TOKEN_COLOR = /^var\(--bs-token-([a-z-]+)\)$/;

/** The tokens of each line of `code`; `kind` is null for plain foreground text. */
export async function tokenize(code: string, syntax: Exclude<CodeSyntax, "text">): Promise<CodeToken[][]> {
  try {
    const shiki = await sharedHighlighter();
    await shiki.loadLanguage((await LANG_LOADERS[syntax]()).default);
    const { tokens } = shiki.codeToTokens(code, { lang: syntax, theme: "banger" });
    return tokens.map((line) =>
      line
        .filter((token) => token.content !== "")
        .map((token) => ({ text: token.content, kind: kindOf(token.color) })),
    );
  } catch (error) {
    highlighter = null;
    throw error;
  }
}

function kindOf(color: string | undefined): SyntaxKind | null {
  const name = color === undefined ? undefined : TOKEN_COLOR.exec(color)?.[1];
  return name !== undefined && name in SYNTAX_COLORS ? (name as SyntaxKind) : null;
}
