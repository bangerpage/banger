import { fontsHref } from "./theme/theme.generated.js";
import { warnOnce } from "./attrs.js";
import { withTimeout } from "./ready.js";
import { languageCss } from "./language.js";
import { OVERLAY_EXCLUDED, OVERLAY_SELECTOR } from "./free-check.js";
import type { FontFile, FontsRequest } from "./theme/custom.js";

const FONT_FACES: { family: string; weights: number[] }[] = [
  { family: "Bricolage Grotesque", weights: [800] },
  { family: "Noto Sans JP", weights: [400, 700] },
  { family: "JetBrains Mono", weights: [400] },
];

let stylesheetStatus: Promise<"load" | "error"> | null = null;
let settledWarnings: string[] | null = null;
let themeSheet: { request: FontsRequest; status: Promise<"load" | "error"> } | null = null;
let lastLoad: { key: string; result: Promise<string[]> } | null = null;
const fileFaces = new Map<string, { src: string; face: FontFace }>();

/** Opacity of a faded element; must stay at or above the seen-size check's MIN_SEEN_OPACITY so faded text still counts. */
export const FADED_OPACITY = 0.5;

export const baseCss = `
html, body { margin: 0; overflow: hidden; background: var(--bang-color-paper, #F6F5F1); }
[data-step], [data-lit], bang-list > li, bang-list > bang-list { transition: opacity var(--bang-duration-fast, 200ms), visibility var(--bang-duration-fast, 200ms); }
/* data-effect gives a hidden step a pose that eases back as it shows. The pose is set only in the live view: export, snap and check measure hidden elements too, and the element is invisible there anyway. One duration token times opacity and pose, so motion="none", reduced motion and export stop both. */
[data-effect]:not(bang-pen)[data-step] { transition: opacity var(--bang-duration-fast, 200ms), translate var(--bang-duration-fast, 200ms), scale var(--bang-duration-fast, 200ms), visibility var(--bang-duration-fast, 200ms); }
bang-root[data-mode="live"] [data-effect="rise"][data-bang-hidden]:not(bang-pen) { translate: 0 40px; }
bang-root[data-mode="live"] [data-effect="slide-left"][data-bang-hidden]:not(bang-pen) { translate: -96px 0; }
bang-root[data-mode="live"] [data-effect="slide-right"][data-bang-hidden]:not(bang-pen) { translate: 96px 0; }
bang-root[data-mode="live"] [data-effect="pop"][data-bang-hidden]:not(bang-pen) { scale: 0.85; }
bang-root[data-bang-settling] :is([data-step], [data-lit], bang-list > li, bang-list > bang-list) { transition: none !important; }
/* A roadmap slides its time axis inside its shadow DOM; this inherited value turns those transitions off (and cancels a running one) while the deck settles. bang-root sets the same value on itself when the motion is off. */
bang-root[data-bang-settling] bang-roadmap { --bang-roadmap-transition: none; }
[data-bang-faded], [data-bang-ahead] { opacity: ${FADED_OPACITY}; }
/* A label frame's direct children already fade with the camera through ::slotted, which a document rule outranks; multiply the two. */
:where(bang-frame[label]) > [data-bang-faded], :where(bang-frame[label]) > [data-bang-ahead] { opacity: calc((0.12 + 0.88 * var(--bang-near, 1)) * ${FADED_OPACITY}); }
[data-bang-hidden], [data-bang-later] { opacity: 0 !important; pointer-events: none; }
/* Not-yet-shown elements also leave the tab order, the accessibility tree and selection. visibility follows the opacity transition, so a hiding element stays operable until it has faded. Export keeps them visible: snap, check and PDF measure them. */
bang-root:not([data-mode="export"]) :is([data-bang-hidden], [data-bang-later]) { visibility: hidden; }
/* The same for the lines bang-code has not shown yet, which sit in its shadow DOM. */
bang-root:not([data-mode="export"]) { --bang-later-visibility: hidden; }
/* Set after the first mouse flick: a page-turner remote is driving the deck, and its drags would otherwise select text or drag images on every press. */
html[data-bang-remote] { -webkit-user-select: none; user-select: none; }
html[data-bang-remote] img { -webkit-user-drag: none; }
/* The remote also moves the cursor up and down on every press; bang-root hides it until a person moves the mouse. */
bang-root[data-bang-nocursor] * { cursor: none !important; }
/* --bang-near is 1 when the frame fills the screen and 0 when the camera is far from it; bang-root sets it on every move. */
bang-frame [show="near"] { opacity: var(--bang-near, 1); }
bang-frame [show="far"] { opacity: calc(1 - var(--bang-near, 1)); }
/* A focus stop keeps its element at full strength and fades the rest, so the edges of neighbours that fall inside the screen read as background rather than as part of the slide. */
bang-frame[data-bang-spot], bang-frame [data-bang-spot] { transition: opacity var(--bang-duration-slow, 400ms), visibility var(--bang-duration-slow, 400ms); }
bang-frame[data-bang-dim], bang-frame [data-bang-dim]:not([data-bang-hidden], [data-bang-later], [show="far"]) { opacity: 0.16; }
@media (prefers-reduced-motion: reduce) { bang-frame[data-bang-spot], bang-frame [data-bang-spot] { transition: none; } }
/* Layouts keep their natural height so the frame can centre them; only those holding a chart or image grow. Set here because document rules outrank :host. */
/* A band spans its stack even when the stack centres or end-aligns its children. */
bang-stack > bang-card[kind="band"] { align-self: stretch; }
bang-stack:has(bang-chart, bang-image, bang-free:not([overlay]), bang-roadmap), bang-columns:has(bang-chart, bang-image, bang-free:not([overlay]), bang-roadmap), bang-card:has(bang-chart, bang-image, bang-free:not([overlay]), bang-roadmap) { flex: 1 1 0; }
/* A column that holds a free box takes the full row height even when the columns centre or end-align their cells; otherwise the box fills a content-high cell and collapses to 0. */
bang-columns > :has(bang-free:not([overlay]), bang-roadmap), bang-columns > bang-roadmap { align-self: stretch; }
/* An arrow or mark between cards sits on the row's centre line, even when the columns stretch their cells. */
bang-columns > bang-shape { align-self: center; justify-self: center; }
/* The frame centres its children; when it opens with a title, free space is split between these two auto margins so the title stays on top and the rest is centred below it. Overlays (bang-free[overlay], bang-pen) are not counted by position; :where() keeps each :nth-child(of) at the specificity of :first-child / :last-child. */
/* Of the four margin-bottom rules, the parent-frame one (last, (0,3,3)) beats the title reset ((0,2,3)) on specificity alone, so a title-only parent keeps margin-bottom: auto. Do not raise the others' specificity. */
bang-frame:not([valign="spread"]) > bang-title:nth-child(1 of ${OVERLAY_EXCLUDED}), bang-frame:not([valign="spread"]):has(> bang-title:nth-child(1 of ${OVERLAY_EXCLUDED})) > :nth-last-child(1 of ${OVERLAY_EXCLUDED}) { margin-bottom: auto; }
/* A parent frame packs its own content at the top, above the cells its child frames use; child frames sit outside the flow, so the last piece of its own content takes the free space. */
bang-frame:not([valign="spread"]):has(> bang-frame) > bang-title:nth-child(1 of ${OVERLAY_EXCLUDED}) { margin-bottom: 0; }
bang-frame:not([valign="spread"]):has(> bang-frame) > :nth-last-child(1 of :not(bang-frame, ${OVERLAY_SELECTOR})) { margin-bottom: auto; }
/* Inline emphasis lives in the document: ::slotted() cannot reach a <mark> inside a list's li. The text colour is pinned to ink so the highlight contrast check holds whatever the surrounding tone. */
bang-frame a { color: inherit; text-decoration-thickness: 0.06em; text-underline-offset: 0.15em; }
bang-text mark, bang-title mark, bang-list mark { color: var(--bang-color-ink); background: linear-gradient(transparent 60%, var(--bang-highlight, color-mix(in srgb, var(--bang-color-signal) 40%, transparent)) 60%); -webkit-box-decoration-break: clone; box-decoration-break: clone; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
/* Tone frames flip the text colour and put signal or ink behind it, so a light band would swallow the text; underline in the text colour instead. */
bang-frame[tone="accent"] :is(bang-text, bang-title, bang-list) mark, bang-frame[tone="inverse"] :is(bang-text, bang-title, bang-list) mark { color: inherit; background: linear-gradient(transparent 88%, currentColor 88%); }
`;

const exportCss = `
@page { size: 1920px 1080px; margin: 0 }
html, body { height: 1080px; }
`;

/** Adds or refreshes `<style id="bang-lang">`, which hides every element whose `lang` is not the root's current language. */
export function ensureLanguageStyle(languages: readonly string[]): void {
  const text = languageCss(languages);
  if (text === "") return;
  let style = document.getElementById("bang-lang");
  if (!style) {
    style = document.createElement("style");
    style.id = "bang-lang";
    document.head.append(style);
  }
  style.textContent = text;
}

export function ensureBaseStyle(mode: "live" | "export" | "presenter"): void {
  if (document.getElementById("bang-base")) return;
  const head = document.head;
  const preconnect = (href: string, crossorigin: boolean) => {
    const link = document.createElement("link");
    link.rel = "preconnect";
    link.href = href;
    if (crossorigin) link.crossOrigin = "";
    head.append(link);
  };
  preconnect("https://fonts.googleapis.com", false);
  preconnect("https://fonts.gstatic.com", true);

  const link = document.createElement("link");
  link.id = "bang-fonts";
  link.rel = "stylesheet";
  link.href = fontsHref;
  stylesheetStatus = new Promise((resolve) => {
    link.addEventListener("load", () => resolve("load"));
    link.addEventListener("error", () => resolve("error"));
  });
  head.append(link);

  const style = document.createElement("style");
  style.id = "bang-base";
  style.textContent = baseCss + (mode === "export" ? exportCss : "");
  head.append(style);
}

/** Adds the theme's Google Fonts stylesheet; only the first `fontsHref` of a page is used. */
export function ensureThemeFonts(request: FontsRequest): void {
  if (themeSheet) {
    if (themeSheet.request.href !== request.href) {
      warnOnce(
        `themefonts|${request.href}`,
        "[banger] the theme fonts stylesheet is set once per page; a different fontsHref is ignored",
      );
    }
    return;
  }
  const link = document.createElement("link");
  link.id = "bang-theme-fonts";
  link.rel = "stylesheet";
  link.href = request.href;
  const status = new Promise<"load" | "error">((resolve) => {
    link.addEventListener("load", () => resolve("load"));
    link.addEventListener("error", () => resolve("error"));
  });
  document.head.append(link);
  themeSheet = { request, status };
  settledWarnings = null;
}

/**
 * Adds the theme's woff2 files to the page's fonts. The browser fetches a face when text first uses it; `ready()` loads
 * every face so a snapshot never draws with a fallback. Faces stay for the page's lifetime, like the theme stylesheet.
 */
export function ensureThemeFontFiles(files: readonly FontFile[]): void {
  if (typeof FontFace === "undefined" || !document.fonts) return;
  for (const file of files) {
    const weight = typeof file.weight === "number" ? String(file.weight) : `${file.weight[0]} ${file.weight[1]}`;
    const key = `${file.family}\0${file.src}\0${weight}\0${file.style}`;
    if (fileFaces.has(key)) continue;
    const url = new URL(file.src, document.baseURI).href;
    let face: FontFace;
    try {
      face = new FontFace(file.family, `url("${url}") format("woff2")`, { weight, style: file.style, display: "swap" });
    } catch {
      warnOnce(`fontfile|${key}`, `[banger] theme: the font file "${file.src}" for "${file.family}" could not be added; the font stack falls back`);
      continue;
    }
    document.fonts.add(face);
    fileFaces.set(key, { src: file.src, face });
  }
}

/** Font warnings caused by the environment (network, slow fonts), not by a mistake in the deck. Reported as `ReadyReport.notes`. */
const fontNotes = new Set<string>();

function fontNote(message: string): string {
  fontNotes.add(message);
  return message;
}

export function isFontNote(message: string): boolean {
  return fontNotes.has(message);
}

async function settleSheet(
  status: Promise<"load" | "error"> | null | undefined,
  timeoutMs: number,
  messages: { failed: string; timedOut: string },
): Promise<{ warnings: string[]; settled: boolean }> {
  if (!status) return { warnings: [], settled: true };
  try {
    const result = await withTimeout(status, timeoutMs);
    return { warnings: result === "error" ? [fontNote(messages.failed)] : [], settled: true };
  } catch {
    return { warnings: [fontNote(messages.timedOut)], settled: false };
  }
}

/** Resolves with warnings once the Google Fonts stylesheets (base and theme) have loaded, failed or timed out. */
export async function fontsSettled(timeoutMs: number): Promise<string[]> {
  if (settledWarnings) return settledWarnings;
  const sheet = themeSheet;
  const [base, theme] = await Promise.all([
    settleSheet(stylesheetStatus, timeoutMs, {
      failed: "fonts stylesheet failed to load; system fonts are used",
      timedOut: "fonts stylesheet timed out; system fonts are used",
    }),
    settleSheet(sheet?.status, timeoutMs, {
      failed: "theme fonts stylesheet failed to load; the font stack falls back",
      timedOut: "theme fonts stylesheet timed out; the font stack falls back",
    }),
  ]);
  const result = [...base.warnings, ...theme.warnings];
  if (base.settled && theme.settled && themeSheet === sheet) settledWarnings = result;
  return result;
}

/** `timeoutMs` bounds the whole run, so a chart waiting on fonts gives up before the ready() timeout and draws with fallbacks. */
async function runLoadFonts(text: string, timeoutMs: number): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(0, deadline - Date.now());
  const warnings = new Set(await fontsSettled(timeoutMs));
  await Promise.all(
    [...FONT_FACES, ...(themeSheet?.request.families ?? [])].flatMap(({ family, weights }) =>
      weights.map(async (weight) => {
        try {
          await withTimeout(document.fonts.load(`${weight} 1em "${family}"`, text), left());
        } catch (error) {
          warnings.add(
            error instanceof Error && error.message === "timed out" ? fontNote("fonts timed out") : fontNote(`font load failed: ${family}`),
          );
        }
      }),
    ),
  );
  await Promise.all(
    [...fileFaces.values()].map(async ({ src, face }) => {
      try {
        await withTimeout(face.load(), left());
      } catch (error) {
        warnings.add(
          error instanceof Error && error.message === "timed out"
            ? fontNote("fonts timed out")
            : `theme: the font file "${src}" could not be loaded; the font stack falls back`,
        );
      }
    }),
  );
  try {
    await withTimeout(document.fonts.ready, left());
  } catch {
    warnings.add(fontNote("fonts timed out"));
  }
  return [...warnings];
}

/** Loads the faces needed for `text`; repeated calls with the same text reuse one run. */
export function loadFonts(text: string, timeoutMs: number): Promise<string[]> {
  const key = `${text}\0${themeSheet?.request.href ?? ""}\0${[...fileFaces.keys()].join("\0")}`;
  if (lastLoad?.key === key) return lastLoad.result;
  const result = runLoadFonts(text, timeoutMs);
  lastLoad = { key, result };
  return result;
}
