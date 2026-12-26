import { version } from "./version.js";
import { css, html, nothing, svg, unsafeCSS, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { MOTIONS, pick, warnOnce, type Motion } from "./attrs.js";
import { bubbleWarnings } from "./bubble-check.js";
import { effectWarnings } from "./effect.js";
import { isLit, litNeeded, litWarnings, parseLit } from "./lit.js";
import { penWarnings } from "./pen-check.js";
import { bubbleOnPath, findInFrame, frameBox, penOnPath } from "./pen-target.js";
import { frameOverflowWarnings, nestedFrameWarnings, overlapWarnings, translationWarnings, unknownTagWarnings } from "./deck-check.js";
import {
  boundsOf,
  clipFor,
  FRAME_HEIGHT,
  FRAME_WIDTH,
  layoutFrames,
  poseFor,
  nearness,
  regionRect,
  retarget,
  contains,
  frameRect,
  inflate,
  stageToCanvas,
  viewInside,
  resolveMotion,
  sample,
  stageSize,
  toTransform,
  type CameraPose,
  type CameraTween,
  type Rect,
  type Size,
  type TweenOptions,
} from "./camera.js";
import { ensureBaseStyle, ensureLanguageStyle, ensureThemeFontFiles, ensureThemeFonts } from "./base-style.js";
import { BangElement, defineOnce, selectorOf, type StepAware } from "./element.js";
import { canonicalLanguage, inLanguage, nextLanguage, parseLanguages, resolveLanguage } from "./language.js";
import { newSyncId, openPresenter, PresenterSync, renderPresenter, syncIdOf } from "./presenter.js";
import { parsePresenterStatus, type PresenterStatus } from "./presenter-status.js";
import { collectReady, type ReadyReport } from "./ready.js";
import type { BangCode } from "./content/code.js";
import { readRoadmap, roadmapWarnings, type BangRoadmap } from "./content/roadmap.js";
import { inRoadmapSkip, isRoadmapPart, isRoadmapStructure } from "./content/roadmap-parts.js";
import {
  clamp,
  dataStepOf,
  frameStep,
  frameWindowSource,
  isDataStep,
  next,
  parseAt,
  parseHash,
  parseSpan,
  prev,
  serializeHash,
  type BangState,
  type PathModel,
  type StopModel,
} from "./state.js";
import { seenSizeDiagnostics, structureDiagnostics, type Diagnostic } from "./seen-check.js";
import { readStop } from "./stop.js";
import { readThemeJson } from "./theme-element.js";
import { FRAME_TONES, frameToneColors, parseThemeJson, resolveTheme, type ThemeColorToken } from "./theme/custom.js";
import { themeColorTokens, themeCss } from "./theme/theme.generated.js";

export type RootMode = "live" | "export" | "presenter";

export interface StopInfo {
  index: number;
  kind: "frame" | "region" | "focus" | "overview";
  frame?: string;
  steps: number;
  notes: string;
  zoom: number;
  rect: Rect;
}

export interface OverflowItem {
  frame: string;
  selector: string;
  overflowX: number;
  overflowY: number;
}

export interface TextSample {
  selector: string;
  frame: string;
  fontPx: number;
  color: string;
  background: string | null;
}

type Source = "local" | "hash" | "address" | "remote";

interface FrameEntry {
  el: HTMLElement & { currentStep?: number };
  id: string;
  rect: Rect;
  /** The frame this one is written directly inside, or null for a top-level frame. */
  parent: FrameEntry | null;
}

const FRAME_GAP = 240;
const MAP_GAP = 720;
/** How far the map ground reaches past the outermost frames. */
const MAP_MARGIN = 960;
/** Ground shown around the frames in the overview of a map, so the outermost places do not touch the screen edge. */
const MAP_OVERVIEW_MARGIN = 320;
/** Space kept around a focused element, as a fraction of its larger side measured in 16:9. */
const FOCUS_MARGIN = 0.08;
const SPOT_FADE_MS = 400;
function helpKeys(multilingual: boolean): [string, string][] {
  const languageKey: [string, string][] = multilingual ? [["l", "Next language"]] : [];
  return [
    ["→  Space  Enter  PageDown", "Next step or stop"],
    ["←  Backspace  PageUp", "Previous step or stop"],
    ["Home / End", "First / last stop"],
    ["o  Esc", "Overview; click a frame to go there"],
    ["p", "Presenter window with notes"],
    ...languageKey,
    ["f", "Full screen"],
    ["m", "Camera motion: smooth, swift, none"],
    ["?", "This help"],
  ];
}
const STATUS_MS = 4000;
/** How long the "press ? for shortcuts" hint stays at the start of a live talk, then the time it takes to fade out. */
const HINT_MS = 8000;
const HINT_FADE_MS = 800;
const FULL_STAGE: Size = { w: FRAME_WIDTH, h: FRAME_HEIGHT };

function modeOf(): RootMode {
  const mode = new URLSearchParams(location.search).get("mode");
  return mode === "export" || mode === "presenter" ? mode : "live";
}

const SWIPE_MIN_PX = 50;
const SWIPE_MAX_MS = 800;
/** Page-turner remotes for phones press the mouse, drag it most of the screen up, down or sideways in about 200ms and let go. A person's drag is rarely both this long and this quick. */
const FLICK_MIN_PX = 300;
const FLICK_MAX_MS = 400;
/** Same values and exemptions as the banger.page bridge's tap, which only runs inside an iframe; this one only runs at the top level, so exactly one of them acts. */
const TAP_MAX_PX = 10;
const TAP_MAX_MS = 500;
const TAP_ZONE = 0.25;
const TAP_EXEMPT =
  "a[href], area[href], button, input, select, textarea, label, summary, video, audio, iframe, bang-chart, [contenteditable], [tabindex], [role='button'], [role='link']";
const CURSOR_WAKE_PX = 60;
const CURSOR_WAKE_MOVES = 3;
const CURSOR_WAKE_MS = 500;

/** The focused element acts on this Enter or Space itself, so the press must not also advance the slide. Space does not activate a link. */
function isActivatable(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("video[controls], audio[controls], button, summary, [role='button']")) return true;
  return key === "Enter" && target.closest("a[href], [role='link']") !== null;
}

/** The host is skipped: a shadow DOM collapses the event target to it, and it must not exempt every tap. */
function isTapExempt(path: EventTarget[], host: Element): boolean {
  return path.some((n) => n instanceof Element && n !== host && n.matches(TAP_EXEMPT));
}

/** The focused element, looking through open shadow roots; null when focus sits on the page itself. */
function deepActiveElement(): HTMLElement | null {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body || active === document.documentElement) return null;
  return active;
}

/** Safari throws after about a hundred calls in a short time; the move itself must still be announced and synced. */
function replaceAddress(url: string): void {
  try {
    history.replaceState(null, "", url);
  } catch {
    // The address catches up on a later move.
  }
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * The presentation root: lays frames out on a canvas and moves the camera between stops.
 *
 * ```html
 * <bang-root>
 *   <bang-frame id="intro"><bang-title>Hello</bang-title></bang-frame>
 *   <bang-path><bang-stop frame="intro"></bang-stop></bang-path>
 * </bang-root>
 * ```
 *
 * @element bang-root
 * @slot - `bang-frame` elements and one `bang-path`.
 */
export class BangRoot extends BangElement {
  /** The runtime version, so a deck can tell which build it is running on. */
  static readonly version = version;

  static styles = [
    unsafeCSS(themeCss),
    css`
      :host {
        display: block;
        position: fixed;
        inset: 0;
        /* A hidden box still scrolls for a fragment link or a moved focus and nothing scrolls it back; a clip box never scrolls. */
        overflow: hidden;
        overflow: clip;
        background: var(--bang-color-line);
        color: var(--bang-color-ink);
        font-family: var(--bang-font-sans);
        /* A top-level stage has nothing that scrolls vertically, so the browser must not take a one-finger gesture (it would cancel the swipe); only pinch zoom stays. */
        touch-action: pinch-zoom;
      }
      /* Presenter notes scroll vertically, and in an iframe touch-action of the child document applies to the whole gesture, so the embedding page keeps its vertical scroll over the deck. */
      :host([data-mode="presenter"]),
      :host([data-embedded]) {
        touch-action: pan-y pinch-zoom;
      }
      :host([data-mode="export"]) {
        position: relative;
        width: 1920px;
        height: 1080px;
      }
      .viewport {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--bang-color-line);
      }
      .stage {
        position: relative;
        flex: none;
        overflow: hidden;
        overflow: clip;
      }
      :host([data-bang-nocursor]),
      :host([data-bang-nocursor]) * {
        cursor: none !important;
      }
      :host([data-bang-overview]) .stage {
        cursor: pointer;
      }
      .clip {
        position: absolute;
        inset: 0;
        overflow: hidden;
        overflow: clip;
      }
      .canvas {
        position: absolute;
        left: 0;
        top: 0;
        width: 0;
        height: 0;
        transform-origin: 0 0;
      }
      .ground {
        position: absolute;
        background-color: var(--bang-map-ground);
        background-image:
          radial-gradient(ellipse 34% 30% at 22% 30%, transparent 0 60%, color-mix(in srgb, var(--bang-color-line) 55%, transparent) 60% 60.6%, transparent 60.6% 75%, color-mix(in srgb, var(--bang-color-line) 55%, transparent) 75% 75.6%, transparent 75.6% 90%, color-mix(in srgb, var(--bang-color-line) 55%, transparent) 90% 90.6%, transparent 90.6%),
          radial-gradient(ellipse 30% 36% at 78% 72%, transparent 0 60%, color-mix(in srgb, var(--bang-color-line) 55%, transparent) 60% 60.6%, transparent 60.6% 75%, color-mix(in srgb, var(--bang-color-line) 55%, transparent) 75% 75.6%, transparent 75.6% 90%, color-mix(in srgb, var(--bang-color-line) 55%, transparent) 90% 90.6%, transparent 90.6%),
          radial-gradient(ellipse 22% 20% at 70% 18%, transparent 0 55%, color-mix(in srgb, var(--bang-color-line) 55%, transparent) 55% 56%, transparent 56% 78%, color-mix(in srgb, var(--bang-color-line) 55%, transparent) 78% 79%, transparent 79%),
          linear-gradient(color-mix(in srgb, var(--bang-color-ink) 6%, transparent) 4px, transparent 4px),
          linear-gradient(90deg, color-mix(in srgb, var(--bang-color-ink) 6%, transparent) 4px, transparent 4px);
        background-size: auto, auto, auto, 480px 480px, 480px 480px;
      }
      .roads {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        overflow: visible;
      }
      .road {
        stroke: color-mix(in srgb, var(--bang-color-ink) 22%, var(--bang-color-paper));
        stroke-width: 96;
        stroke-linecap: round;
      }
      .road-center {
        stroke: var(--bang-color-paper);
        stroke-width: 10;
        stroke-dasharray: 60 50;
        stroke-linecap: round;
      }
      :host([format="map"]) .viewport,
      :host([format="map"]) {
        background: var(--bang-map-ground);
      }
      :host {
        --bang-map-ground: color-mix(in srgb, var(--bang-color-paper) 70%, var(--bang-color-line));
      }
      .status {
        position: absolute;
        left: 50%;
        bottom: 24px;
        transform: translateX(-50%);
        padding: 8px 16px;
        border-radius: var(--bang-radius-m);
        background: var(--bang-color-ink);
        color: var(--bang-color-paper);
        font-size: 16px;
      }
      .help {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        background: color-mix(in srgb, var(--bang-color-ink) 40%, transparent);
      }
      .help-panel:focus-visible {
        outline: none;
      }
      .help-panel {
        padding: 32px 40px;
        border-radius: var(--bang-radius-l);
        background: var(--bang-color-surface);
        color: var(--bang-color-ink);
        font-family: var(--bang-font-sans);
        font-size: 18px;
        line-height: 1.6;
      }
      .help-panel h2 {
        margin: 0 0 16px;
        font-size: 22px;
      }
      .help-panel dl {
        display: grid;
        grid-template-columns: auto auto;
        gap: 8px 32px;
        margin: 0;
      }
      .help-panel dt {
        font-family: var(--bang-font-mono);
        color: var(--bang-color-ink-muted);
      }
      .help-panel dd {
        margin: 0;
      }
      .hint {
        position: absolute;
        right: 24px;
        bottom: 24px;
        padding: 8px 16px;
        border: 0;
        border-radius: var(--bang-radius-m);
        background: color-mix(in srgb, var(--bang-color-ink) 80%, transparent);
        color: var(--bang-color-paper);
        font-family: var(--bang-font-sans);
        font-size: 16px;
        cursor: pointer;
        animation: bang-hint ${unsafeCSS(HINT_MS + HINT_FADE_MS)}ms linear forwards;
      }
      .hint kbd {
        font-family: var(--bang-font-mono);
        font-weight: 700;
      }
      @keyframes bang-hint {
        0%,
        ${unsafeCSS((HINT_MS / (HINT_MS + HINT_FADE_MS)) * 100)}% {
          opacity: 1;
        }
        100% {
          opacity: 0;
          visibility: hidden;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .hint {
          animation-timing-function: steps(1, end);
        }
      }
      .status:empty {
        display: none;
      }
      .presenter {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        gap: 24px;
        padding: 32px;
        box-sizing: border-box;
        background: var(--bang-color-paper);
      }
      .presenter-head {
        display: flex;
        gap: 32px;
        font-family: var(--bang-font-mono);
        font-size: 24px;
      }
      .presenter-timer {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .presenter-reset {
        padding: 2px 10px;
        font: inherit;
        font-size: 16px;
        cursor: pointer;
      }
      .presenter-account {
        display: flex;
        align-items: center;
        gap: 12px;
        font-size: 16px;
        color: var(--bang-color-ink-muted);
      }
      .presenter-avatar {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        overflow: hidden;
        background: var(--bang-color-ink-muted);
        color: var(--bang-color-paper);
        font-size: 14px;
      }
      .presenter-avatar-img {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      .presenter-avatar-img[hidden] {
        display: none;
      }
      .presenter-visibility {
        padding: 0 8px;
        border: 1px solid currentColor;
        border-radius: 4px;
      }
      .presenter-visibility[data-visibility="unlisted"] {
        border-style: dashed;
      }
      .presenter-notes {
        flex: 1;
        overflow: auto;
        white-space: pre-wrap;
        font-size: 32px;
        line-height: 1.5;
      }
      .presenter-buttons {
        display: flex;
        gap: 16px;
      }
      .presenter-buttons button {
        flex: 1;
        padding: 16px;
        font: inherit;
        font-size: 24px;
        cursor: pointer;
      }
    `,
  ];

  /** Color theme. "custom" reads the colors and fonts from a bang-theme child. */
  @property() theme: "light" | "dark" | "custom" = "light";

  /**
   * How the canvas is presented. `slides` (the default) is frames side by side. `map` draws the canvas as a map: a
   * ground with contour lines under the frames, roads for each frame's `link`, wider gaps, and fog over every frame the
   * talk has not reached yet. Export pages show what is around the stop instead of masking it.
   * `map` is experimental: its look and behaviour may change in any release. Use `slides` unless the author asks for a map.
   */
  @property({ reflect: true }) format: "slides" | "map" = "slides";

  /**
   * How the camera moves between stops. `smooth` (the default) eases in and out over 0.4 to 0.8 seconds and pulls back on a long move. `swift` is a quick move of 0.18 to 0.28 seconds that starts fast and settles, and never pulls back. `none` jumps straight to the next stop and also stops the fade of revealed steps and of the focus spotlight. A `bang-stop` can set its own `motion` for the camera's arrival at that stop; the fade of revealed steps and of the focus spotlight always follows this attribute. Write it only when the author asks for a faster or a motionless deck. The viewer can switch it for the current viewing with the `m` key (smooth, swift, none in turn); this does not change the attribute. The `m` key wins over a stop's `motion`. A viewer whose system asks for reduced motion always gets `none`, and export, snap, check, PDF and the presenter window never animate, whatever the value.
   */
  @property({ reflect: true }) motion: "smooth" | "swift" | "none" = "smooth";

  /**
   * The languages of the deck as BCP 47 tags separated by spaces, for example `ja en`; the first is the author's language.
   * An element inside a frame (and a `bang-notes`) with a `lang` of one of them shows only while that language is selected;
   * elements without `lang` show in every language. The language comes from `?lang=`, then the browser's languages, then the first.
   * The root writes the selected language to its own `lang` attribute. Read once when the root connects; changing it later has no effect.
   */
  @property() languages?: string;

  @state() private ground: Ground | null = null;
  /** The first stop of each frame, for the fog and for clicks in the overview. */
  private firstStop = new Map<string, number>();
  /** Per frame, the earliest stop of the frame or anything inside it; a map frame stays fogged until then. */
  private revealStop = new Map<string, number>();
  private spotted: Element[] = [];

  @state() private stage: Size = FULL_STAGE;
  @state() private statusText = "";
  @state() private helpOpen = false;
  @state() private hintShown = false;
  /** The motion the viewer picked with the m key for this viewing; null follows the `motion` attribute. */
  @state() private viewerMotion: Motion | null = null;
  @state() private elapsedMs = 0;
  @state() private presenterStatus: PresenterStatus | undefined;

  private mode: RootMode = "live";
  private path: PathModel = { stops: [] };
  private notes: string[] = [];
  private frames: FrameEntry[] = [];
  private frameMap: Record<string, Rect> = {};
  private current: BangState = { stop: 0, step: 0 };
  private inOverview = false;
  private pose: CameraPose = { cx: FRAME_WIDTH / 2, cy: FRAME_HEIGHT / 2, zoom: 1 };
  private tween: CameraTween | null = null;
  private tweenTimer: ReturnType<typeof setTimeout> | undefined;
  private tweenFrame: number | undefined;
  private resolvePending: (() => void) | null = null;
  private reducedMotion = false;
  private initialized = false;
  private sync: PresenterSync | null = null;
  /** The sync group this window belongs to (`?sync=` in the address); null joins the shared group of every window on this page. */
  private syncId: string | null = null;
  /** The presenter window this page opened, so a second `p` brings it forward instead of loading it again. */
  private presenterWindow: Window | null = null;
  /** Whether the author wrote `inert` on a frame, read once: later reads would see the value this runtime wrote. */
  private authorInert = new WeakMap<Element, boolean>();
  private helpOpener: HTMLElement | null = null;
  private languageList: string[] = [];
  private currentLanguage = "";
  private get multilingual(): boolean {
    return this.languageList.length > 1;
  }
  private readonly onFontsLoaded = () => this.refreshPose();
  private resizeObserver: ResizeObserver | null = null;
  private statusTimer: ReturnType<typeof setTimeout> | undefined;
  private clockTimer: ReturnType<typeof setInterval> | undefined;
  private startedAt = 0;
  private motionQuery: MediaQueryList | null = null;
  /** Duration tokens this element set to 0s, with the inline value the author had before ("" for none). */
  private zeroedDurations = new Map<string, string>();
  private themeKey: string | null = null;
  private themeVars: string[] = [];
  private themeWarnings: string[] = [];
  /** The `bang-stop` element of each stop in `path`, in the same order. */
  private stopEls: Element[] = [];
  /** Stops whose `window` cannot apply (an overview, an unknown frame, a frame without a roadmap); rebuilt with the path. */
  private pathWarnings: string[] = [];
  /** Frames whose stops provide fewer steps than the content needs; rebuilt with the path from the current roadmap models. */
  private shortSteps: string[] = [];
  /** How the windows shown now resolved; replaced on every step change. */
  private windowWarnings: string[] = [];
  /** Roadmap diagnostics already printed by this root, so the console shows each once. */
  private printed = new Set<string>();

  private readonly onKeydown = (event: KeyboardEvent) => this.handleKey(event);
  private swipeStart: { id: number; mouse: boolean; x: number; y: number; at: number } | null = null;
  private swiped = false;
  private readonly onPointerDown = (event: PointerEvent) => {
    if (this.helpOpen || !event.isPrimary) {
      this.swipeStart = null;
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (isEditable(event.composedPath()[0] ?? event.target)) return;
    this.swipeStart = { id: event.pointerId, mouse: event.pointerType === "mouse", x: event.clientX, y: event.clientY, at: event.timeStamp };
  };
  /** A touch swipe to the left or right, or a quick long mouse flick in any direction (up or left is next, as on a phone). */
  private readonly onPointerUp = (event: PointerEvent) => {
    if (this.helpOpen) {
      this.swipeStart = null;
      return;
    }
    const start = this.swipeStart;
    if (!start || start.id !== event.pointerId) return;
    this.swipeStart = null;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const ms = event.timeStamp - start.at;
    const vertical = start.mouse && Math.abs(dy) > Math.abs(dx);
    const along = vertical ? dy : dx;
    const across = vertical ? dx : dy;
    const [maxMs, minPx] = start.mouse ? [FLICK_MAX_MS, FLICK_MIN_PX] : [SWIPE_MAX_MS, SWIPE_MIN_PX];
    if (ms > maxMs || Math.abs(along) < minPx || Math.abs(along) < Math.abs(across) * 1.5) {
      if (!start.mouse) this.tapNavigate(event, Math.hypot(dx, dy), ms);
      return;
    }
    if (start.mouse) {
      window.getSelection()?.removeAllRanges();
      document.documentElement.setAttribute("data-bang-remote", "");
      this.setAttribute("data-bang-nocursor", "");
    }
    this.swiped = true;
    setTimeout(() => (this.swiped = false));
    void (along < 0 ? this.next() : this.prev());
  };
  /** A short tap in the left or right quarter goes back or forward, for touch screens with no keyboard. */
  private tapNavigate(event: PointerEvent, movedPx: number, ms: number): void {
    if (this.mode !== "live" || this.inOverview || window.top !== window) return;
    if (ms > TAP_MAX_MS || movedPx > TAP_MAX_PX) return;
    const w = window.innerWidth;
    const back = event.clientX < w * TAP_ZONE;
    if (!back && event.clientX <= w * (1 - TAP_ZONE)) return;
    if (isTapExempt(event.composedPath(), this)) return;
    void (back ? this.prev() : this.next());
  }
  private handMoves: number[] = [];
  /**
   * Shows the cursor again once a person moves the mouse. A remote sends moves of 0 and one jump of hundreds of pixels
   * with no button down; a hand sends a run of small non-zero moves.
   */
  private readonly onPointerMove = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || event.buttons !== 0 || !this.hasAttribute("data-bang-nocursor")) return;
    const step = Math.hypot(event.movementX, event.movementY);
    if (step === 0 || step >= CURSOR_WAKE_PX) return;
    this.handMoves = [...this.handMoves.filter((t) => event.timeStamp - t < CURSOR_WAKE_MS), event.timeStamp];
    if (this.handMoves.length < CURSOR_WAKE_MOVES) return;
    this.handMoves = [];
    this.removeAttribute("data-bang-nocursor");
    document.documentElement.removeAttribute("data-bang-remote");
  };
  /** In the overview, a click on a frame goes to it: the current stop when the talk is already there, else the frame's first stop. */
  private readonly onStageClick = (event: MouseEvent) => {
    if (!this.inOverview || this.tween || this.swiped) return;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const point = stageToCanvas({ x: event.clientX - box.left, y: event.clientY - box.top }, this.pose, this.stageNow);
    let hit = this.frames
      .filter((f) => contains(f.rect, point))
      .reduce<FrameEntry | undefined>((best, f) => (!best || depthOf(f) > depthOf(best) ? f : best), undefined);
    while (hit && this.firstStop.get(hit.id) === undefined) hit = hit.parent ?? undefined;
    if (!hit) return;
    const here = this.path.stops[this.current.stop];
    if (here && here.kind !== "overview" && here.frame === hit.id) {
      void this.overview(false);
      return;
    }
    const first = this.firstStop.get(hit.id);
    if (first !== undefined) void this.goto(first, 0);
  };
  /** A remote's first flick may start on an image; a native drag would cancel the pointer and swallow the flick. */
  private readonly onDragStart = (event: DragEvent) => {
    if (event.target instanceof HTMLImageElement) event.preventDefault();
  };
  private readonly onPointerCancel = () => {
    this.swipeStart = null;
  };
  private readonly onHashChange = () => {
    // An in-frame <a href="#section"> also fires hashchange; only a stop/step hash is navigation.
    const params = new URLSearchParams(location.hash.replace(/^#/, ""));
    if (!params.has("stop") && !params.has("step")) return;
    const state = this.hashState();
    void this.commit(state, { animate: true, source: "address", overview: false });
  };
  private readonly onMotionChange = () => this.applyMotionPreference();

  connectedCallback(): void {
    super.connectedCallback();
    if (this.initialized && this.mode !== "export") this.resizeObserver?.observe(this);
    this.mode = modeOf();
    this.setAttribute("data-mode", this.mode);
    if (window.top !== window) this.setAttribute("data-embedded", "");
    this.initLanguage();
    ensureBaseStyle(this.mode);
    this.applyTheme();
    this.motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.motionQuery.addEventListener("change", this.onMotionChange);
    this.applyMotionPreference();
    if (this.mode !== "export") {
      window.addEventListener("keydown", this.onKeydown);
      window.addEventListener("hashchange", this.onHashChange);
      window.addEventListener("pointerdown", this.onPointerDown);
      window.addEventListener("pointerup", this.onPointerUp);
      window.addEventListener("pointercancel", this.onPointerCancel);
      window.addEventListener("pointermove", this.onPointerMove);
      this.addEventListener("dragstart", this.onDragStart);
      if (typeof BroadcastChannel !== "undefined") {
        this.openSync(syncIdOf(location.search));
        void this.followGroup();
      }
      document.fonts?.addEventListener("loadingdone", this.onFontsLoaded);
    }
    if (this.mode === "presenter") {
      this.startedAt = Date.now();
      this.clockTimer = setInterval(() => {
        this.elapsedMs = Date.now() - this.startedAt;
      }, 1000);
      void this.loadPresenterStatus();
    }
  }

  /** Asks the preview server who is logged in to banger.page. Anywhere else (a published deck, a static host) the request fails and nothing is shown. */
  private async loadPresenterStatus(): Promise<void> {
    try {
      const res = await fetch("/__banger/status", { cache: "no-store" });
      if (!res.ok) return;
      const status = parsePresenterStatus(await res.json());
      if (status) this.presenterStatus = status;
    } catch {
      // No status is the same screen as before.
    }
  }

  private resetTimer(): void {
    this.startedAt = Date.now();
    this.elapsedMs = 0;
  }

  private initLanguage(): void {
    const { languages, invalid } = parseLanguages(this.getAttribute("languages"));
    for (const tag of invalid) {
      warnOnce(`languages|${tag}`, `[banger] <bang-root languages> "${tag}" is not a language tag such as "ja" or "en-US"; ignored`);
    }
    this.languageList = languages;
    if (languages.length === 0) return;
    const query = new URLSearchParams(location.search).get("lang");
    const { language, queryIgnored } = resolveLanguage({
      languages,
      query,
      navigatorLanguages: navigator.languages ?? [navigator.language],
      useNavigator: this.mode !== "export",
    });
    if (queryIgnored) {
      warnOnce(`lang|${query}`, `[banger] ?lang="${query}" is not one of the languages (${languages.join(", ")}); ignored`);
    }
    this.currentLanguage = language;
    ensureLanguageStyle(languages);
    this.setAttribute("lang", language);
    document.documentElement.lang = language;
  }

  /** The deck's languages from the `languages` attribute; empty for a deck without them. */
  getLanguages(): string[] {
    return [...this.languageList];
  }

  /** The selected language; "" for a deck without languages. */
  getLanguage(): string {
    return this.currentLanguage;
  }

  private setLanguage(wanted: string, broadcast: boolean): boolean {
    const lang = canonicalLanguage(wanted, this.languageList);
    if (!this.initialized || lang === undefined || lang === this.currentLanguage) return false;
    this.currentLanguage = lang;
    this.setAttribute("lang", lang);
    document.documentElement.lang = lang;
    for (const el of this.querySelectorAll("[step], bang-chart")) (el as Partial<StepAware>).requestUpdate?.();
    for (const f of this.frames) (f.el as Partial<BangElement>).requestUpdate?.();
    this.buildPath();
    void this.commit(this.current, { animate: false, source: "hash", overview: this.inOverview });
    const url = new URL(location.href);
    url.searchParams.set("lang", lang);
    replaceAddress(url.href);
    if (broadcast) this.sync?.sendLanguage(lang);
    return true;
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKeydown);
    window.removeEventListener("hashchange", this.onHashChange);
    window.removeEventListener("pointerdown", this.onPointerDown);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerCancel);
    window.removeEventListener("pointermove", this.onPointerMove);
    this.motionQuery?.removeEventListener("change", this.onMotionChange);
    this.resizeObserver?.disconnect();
    this.settlePending();
    this.sync?.close();
    this.sync = null;
    document.fonts?.removeEventListener("loadingdone", this.onFontsLoaded);
    clearInterval(this.clockTimer);
    clearTimeout(this.statusTimer);
    this.stopTween();
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("theme")) this.applyTheme();
    if (changed.has("motion")) this.applyMotionPreference();
    if (changed.has("format") && this.initialized) {
      this.buildPath();
      this.current = clamp(this.current, this.path);
      void this.commit(this.current, { animate: false, source: "hash", overview: this.inOverview });
    }
  }

  protected firstUpdated(_changed: PropertyValues): void {
    this.buildPath();
    if (this.mode !== "export") {
      this.resizeObserver = new ResizeObserver(() => this.onResize());
      this.resizeObserver.observe(this);
      this.onResize();
    }
    this.current = this.hashState();
    this.initialized = true;
    // Keyboard shortcuts mean nothing on a touch-only screen.
    this.hintShown = this.mode === "live" && window.matchMedia("(pointer: fine)").matches;
    // A focus stop aims at an element's box, which moves when web fonts arrive after the first paint.
    void document.fonts?.ready.then(() => this.refreshPose());
    // The deck's content shows before the runtime loads, so the first hiding of steps would otherwise fade and slide on screen.
    this.setAttribute("data-bang-settling", "");
    void this.commit(this.current, { animate: false, source: "hash", overview: false }).finally(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => this.removeAttribute("data-bang-settling"))),
    );
  }

  render() {
    pick(this, "theme", ["light", "dark", "custom"] as const, "light");
    pick(this, "format", ["slides", "map"] as const, "slides");
    pick(this, "motion", MOTIONS, "smooth");
    if (this.mode === "presenter") {
      const info = this.path.stops[this.current.stop];
      return html`${renderPresenter({
          stop: this.current.stop,
          stopCount: this.path.stops.length,
          step: this.current.step,
          steps: info?.steps ?? 0,
          notes: this.notes[this.current.stop] ?? "",
          language: this.multilingual ? this.currentLanguage : undefined,
          elapsedMs: this.elapsedMs,
          status: this.presenterStatus,
          onPrev: () => void this.prev(),
          onNext: () => void this.next(),
          onResetTimer: () => this.resetTimer(),
        })}${this.renderHelp()}<div class="status" role="status">${this.statusText}</div>
        <div hidden><slot @slotchange=${this.onSlotChange}></slot></div>`;
    }
    return html`<div class="viewport">
        <div class="stage" style="width:${this.stage.w}px;height:${this.stage.h}px" @click=${this.onStageClick}>
          <div class="clip">
            <div class="canvas">${this.renderGround()}<slot @slotchange=${this.onSlotChange}></slot></div>
          </div>
        </div>
      </div>
      ${this.renderHint()}${this.renderHelp()}
      <div class="status" role="status">${this.statusText}</div>`;
  }

  private renderHint() {
    if (!this.hintShown || this.helpOpen) return nothing;
    return html`<button
      class="hint"
      type="button"
      @click=${this.openHelp}
      @animationend=${() => (this.hintShown = false)}
    >
      Press <kbd>?</kbd> for keyboard shortcuts
    </button>`;
  }

  private openSync(syncId: string | null): void {
    this.syncId = syncId;
    this.sync?.close();
    const sync = new PresenterSync(syncId);
    sync.onRemote((remote) => {
      void this.commit(clamp(remote, this.path), { animate: true, source: "remote", overview: false });
    });
    sync.onRemoteLanguage((lang) => this.setLanguage(lang, false));
    sync.onHello(() => void this.answerHello(sync));
    this.sync = sync;
  }

  /**
   * A window that joins a named group takes the position and language of the windows already in it, which may have moved
   * while this one was loading. Windows without a sync id are not asked: they can be unrelated tabs at different places,
   * and the answers would move every one of them.
   */
  private async followGroup(): Promise<void> {
    const sync = this.sync;
    if (!sync || this.syncId === null) return;
    // A position that arrives before the first update has no path to land on.
    await this.whenInitialized();
    if (this.sync === sync) sync.sendHello();
  }

  private async answerHello(sync: PresenterSync): Promise<void> {
    await this.whenInitialized();
    if (this.sync !== sync || this.syncId === null) return;
    // The language first: a language can change how many steps a stop has.
    if (this.multilingual) sync.sendLanguage(this.currentLanguage);
    sync.send(this.current);
  }

  private joinSync(id: string): void {
    this.openSync(id);
    try {
      const url = new URL(location.href);
      url.searchParams.set("sync", id);
      history.replaceState(null, "", url.href);
    } catch {
      // Without the address the window just cannot rejoin after a reload.
    }
  }

  /** Embedded (banger.page's frame) the window name and address stay as they were: the host page keys its presenter request on them and picks the presenter page's address itself. */
  private openPresenterWindow(): void {
    const topLevel = window.top === window;
    if (topLevel && this.presenterWindow && !this.presenterWindow.closed) {
      this.presenterWindow.focus();
      return;
    }
    const id = topLevel ? (this.syncId ?? newSyncId()) : null;
    const opened = openPresenter(id);
    if (!opened) {
      this.showStatus("Presenter view could not be opened (popup blocked or unsupported).");
      return;
    }
    if (topLevel) this.presenterWindow = opened;
    if (id !== null && id !== this.syncId) this.joinSync(id);
  }

  private readonly openHelp = () => {
    if (this.helpOpen) return;
    this.hintShown = false;
    this.helpOpener = deepActiveElement();
    this.helpOpen = true;
    void this.updateComplete.then(() => this.focusHelpPanel());
  };

  private focusHelpPanel(): void {
    this.renderRoot.querySelector<HTMLElement>(".help-panel")?.focus({ preventScroll: true });
  }

  private closeHelp(): void {
    this.helpOpen = false;
    const opener = this.helpOpener;
    this.helpOpener = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  }

  private handleHelpKey(event: KeyboardEvent): void {
    if (event.key === "Escape" || event.key === "?") {
      event.preventDefault();
      if (!event.repeat) this.closeHelp();
    } else if (event.key === "Tab") {
      event.preventDefault();
      this.focusHelpPanel();
    }
  }

  private renderHelp() {
    if (!this.helpOpen) return nothing;
    return html`<div class="help" @click=${() => this.closeHelp()}>
      <div class="help-panel" role="dialog" aria-modal="true" aria-labelledby="bang-help-title" tabindex="-1">
        <h2 id="bang-help-title">Keyboard shortcuts</h2>
        <dl>
          ${helpKeys(this.multilingual).map(([keys, action]) => html`<dt>${keys}</dt><dd>${action}</dd>`)}
        </dl>
      </div>
    </div>`;
  }

  private renderGround() {
    const ground = this.ground;
    if (!ground) return nothing;
    const { rect } = ground;
    return html`<div class="ground" style="left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;height:${rect.h}px">
      <svg class="roads" viewBox="${rect.x} ${rect.y} ${rect.w} ${rect.h}" aria-hidden="true">
        ${ground.roads.map(
          (r) => svg`<line class="road" x1=${r.x1} y1=${r.y1} x2=${r.x2} y2=${r.y2}></line><line class="road-center" x1=${r.x1} y1=${r.y1} x2=${r.x2} y2=${r.y2}></line>`,
        )}
      </svg>
    </div>`;
  }

  private onSlotChange = () => {
    this.applyTheme();
    for (const text of this.deckWarnings()) warnOnce(`deck|${text}`, `[banger] ${text}`);
    if (!this.initialized) return;
    this.buildPath();
    this.current = clamp(this.current, this.path);
    void this.commit(this.current, { animate: false, source: "hash", overview: this.inOverview });
  };

  /** Overlays the colors and fonts of the bang-theme child as inline variables when theme="custom". */
  private applyTheme(): void {
    const text = readThemeJson(this);
    const clear = () => {
      for (const name of this.themeVars) this.style.removeProperty(name);
      this.themeVars = [];
    };
    const report = (warnings: string[]) => {
      this.themeWarnings = warnings;
      for (const w of warnings) warnOnce(`theme|${w}`, `[banger] ${w}`);
    };
    const theme = this.getAttribute("theme");
    if (theme !== "custom") {
      clear();
      const key = `\0ignored|${theme}|${text === null ? "none" : "present"}`;
      if (key === this.themeKey) return;
      this.themeKey = key;
      this.applyFrameTones(themeColorTokens[theme === "dark" ? "dark" : "light"]);
      this.redrawCharts();
      report(text === null ? [] : ['theme: <bang-theme> is ignored unless theme="custom"']);
      return;
    }
    const key = text ?? "\0none";
    if (key === this.themeKey) return;
    this.themeKey = key;
    const warnings: string[] = [];
    let definition = {};
    if (text === null) {
      warnings.push('theme: theme="custom" needs a <bang-theme> child with a JSON script; the light theme is used');
    } else {
      const parsed = parseThemeJson(text);
      warnings.push(...parsed.warnings);
      definition = parsed.definition ?? {};
    }
    const resolved = resolveTheme(definition);
    warnings.push(...resolved.warnings);
    clear();
    const vars: Record<string, string> = {};
    for (const [token, value] of Object.entries(resolved.colors)) vars[`--bang-color-${token}`] = value;
    for (const [role, value] of Object.entries(resolved.fonts)) vars[`--bang-font-${role}`] = value;
    if (resolved.ground) vars["--bang-ground"] = resolved.ground;
    Object.assign(vars, resolved.vars);
    for (const [name, value] of Object.entries(vars)) this.style.setProperty(name, value);
    this.themeVars = Object.keys(vars);
    this.applyFrameTones(resolved.colors);
    this.redrawCharts();
    if (resolved.fontsRequest) ensureThemeFonts(resolved.fontsRequest);
    if (resolved.fontFiles.length > 0) ensureThemeFontFiles(resolved.fontFiles);
    report(warnings);
  }

  /** Charts write the theme's colors into their SVG, so they do not follow a CSS variable by themselves. */
  private redrawCharts(): void {
    for (const el of this.querySelectorAll("bang-chart")) (el as Partial<BangElement>).requestUpdate?.();
  }

  /** Translation mistakes are the same in every language, so only the first language's pass reports them. */
  private languageWarnings(): string[] {
    if (this.languageList.length === 0 || this.currentLanguage !== this.languageList[0]) return [];
    return translationWarnings(this, this.languageList);
  }

  /** Warnings that depend on the elements in the deck; rebuilt on every call so frames added later are covered. */
  private deckWarnings(): string[] {
    const out: string[] = [];
    const toneOf = (el: Element | null) => {
      const tone = el?.getAttribute("tone");
      return tone === "accent" || tone === "inverse" ? tone : null;
    };
    for (const f of this.querySelectorAll("bang-frame[ground=cover]")) {
      const sel = selectorOf(f);
      const tone = toneOf(f);
      if (tone) out.push(`${sel}: ground="cover" is ignored because tone="${tone}" is set; the tone ground is used`);
      else if (this.style.getPropertyValue("--bang-cover-ground") === "") {
        out.push(`${sel}: ground="cover" needs theme="custom" with a coverGradient; the normal ground is used`);
      }
    }
    for (const c of this.querySelectorAll("bang-card[kind=band]")) {
      const sel = selectorOf(c);
      const tone = toneOf(c.closest("bang-frame"));
      if (this.style.getPropertyValue("--bang-band-ground") === "") {
        out.push(`${sel}: kind="band" needs theme="custom" with a bandGradient; the surface color is used`);
      } else if (tone) out.push(`${sel}: kind="band" inside a frame with tone="${tone}" uses the surface color`);
    }
    const stops = this.path.stops;
    for (let i = 1; i < stops.length; i++) {
      const [a, b] = [stops[i - 1], stops[i]];
      if (a.kind !== b.kind || a.frame !== b.frame || a.focus !== b.focus || a.steps !== b.steps || a.window !== b.window) continue;
      if (a.region && b.region && JSON.stringify(a.region) !== JSON.stringify(b.region)) continue;
      const where = a.frame ? ` on frame "${a.frame}"` : "";
      out.push(
        `stops ${i} and ${i + 1}${where} show the same picture; a stop without steps reveals every step, so give the earlier one a smaller steps or remove one`,
      );
    }
    return out;
  }

  /** Publishes each frame tone's colours as --bang-frame-<tone>-<token>; bang-frame[tone] maps them onto its own --bang-color-*. */
  private applyFrameTones(colors: Record<ThemeColorToken, string>): void {
    for (const tone of FRAME_TONES) {
      for (const [token, value] of Object.entries(frameToneColors(colors, tone))) {
        this.style.setProperty(`--bang-frame-${tone}-${token}`, value);
      }
    }
  }

  private applyMotionPreference(): void {
    this.reducedMotion = this.motionQuery?.matches ?? false;
    const authorNone = this.mode === "live" && this.chosenMotion() === "none";
    this.zeroDuration("--bang-duration-fast", this.mode === "export" || this.reducedMotion || authorNone);
    // Export and presenter capture must not catch the focus-spotlight fade (it uses the slow token) mid-way.
    this.zeroDuration("--bang-duration-slow", authorNone || this.mode !== "live");
    // Turning the roadmap transitions off also cancels a move that is running, which a 0s duration would not. bang-chart reads the same value.
    if (authorNone || this.mode !== "live" || this.reducedMotion) this.style.setProperty("--bang-roadmap-transition", "none");
    else this.style.removeProperty("--bang-roadmap-transition");
  }

  /**
   * Sets a duration token to 0s on the host, and later removes only the 0s this set, so a value the author wrote
   * inline on bang-root survives (it is overridden only while the motion is off).
   */
  private zeroDuration(name: string, zero: boolean): void {
    if (zero) {
      if (!this.zeroedDurations.has(name)) {
        this.zeroedDurations.set(name, this.style.getPropertyValue(name));
        this.style.setProperty(name, "0s");
      }
      return;
    }
    const before = this.zeroedDurations.get(name);
    if (before === undefined) return;
    this.zeroedDurations.delete(name);
    if (before) this.style.setProperty(name, before);
    else this.style.removeProperty(name);
  }

  /** The `motion` attribute as written; an unknown value counts as `smooth` (render() warns about it). */
  private authoredMotion(): Motion {
    return (MOTIONS as readonly string[]).includes(this.motion) ? this.motion : "smooth";
  }

  private chosenMotion(): Motion {
    return this.viewerMotion ?? this.authoredMotion();
  }

  private effectiveMotion(stopMotion?: Motion): Motion {
    return resolveMotion({
      live: this.mode === "live",
      reduced: this.reducedMotion,
      viewer: this.viewerMotion,
      stop: stopMotion,
      deck: this.authoredMotion(),
    });
  }

  private cycleMotion(): void {
    const next = MOTIONS[(MOTIONS.indexOf(this.chosenMotion()) + 1) % MOTIONS.length]!;
    this.viewerMotion = next;
    this.applyMotionPreference();
    this.showStatus(
      this.reducedMotion
        ? `Motion: ${next} (the camera stays still: your system asks for reduced motion)`
        : `Motion: ${next}`,
    );
  }

  private onResize(): void {
    if (this.mode === "export") return;
    const stage = stageSize({ w: this.clientWidth || FRAME_WIDTH, h: this.clientHeight || FRAME_HEIGHT });
    if (stage.w === this.stage.w && stage.h === this.stage.h) return;
    this.stage = stage;
    if (this.initialized) {
      this.stopTween();
      // The move was cut short, so the goto()/next() waiting on it would otherwise wait until the next move.
      this.settlePending();
      this.pose = this.targetPose(this.current, this.inOverview);
      this.applyPose(this.pose);
      this.applyClip();
    }
  }

  private get stageNow(): Size {
    return this.mode === "export" ? FULL_STAGE : this.stage;
  }

  private get isMap(): boolean {
    return this.format === "map";
  }

  private buildPath(): void {
    for (const el of this.spotted) {
      el.removeAttribute("data-bang-dim");
      el.removeAttribute("data-bang-spot");
    }
    this.spotted = [];
    const frameEls = [...this.querySelectorAll<HTMLElement & { currentStep?: number }>("bang-frame")].filter((el) => !inRoadmapSkip(el));
    const seen = new Set<string>();
    const entries: {
      id: string;
      at: [number, number];
      span: [number, number];
      parent: string | null;
      el: (typeof frameEls)[number];
    }[] = [];
    const keyOf = new Map<Element, string>();
    frameEls.forEach((el, i) => {
      if (!this.authorInert.has(el)) this.authorInert.set(el, el.hasAttribute("inert"));
      let id = el.id;
      if (id && seen.has(id)) {
        warnOnce(`dupframe|${id}`, `[banger] duplicate bang-frame id "${id}"; the first one is used`);
        id = "";
      }
      if (id) seen.add(id);
      const key = id || `\0${i}`;
      keyOf.set(el, key);
      const parentEl = el.parentElement?.closest("bang-frame");
      entries.push({
        id: key,
        at: parseAt(el.getAttribute("at")),
        span: parseSpan(el.getAttribute("span")),
        parent: parentEl ? (keyOf.get(parentEl) ?? null) : null,
        el,
      });
    });
    const isMap = this.isMap;
    const rects = layoutFrames(entries, isMap ? MAP_GAP : FRAME_GAP);
    this.frameMap = rects;
    const byId = new Map<string, FrameEntry>();
    this.frames = entries.map((e) => {
      const entry: FrameEntry = { el: e.el, id: e.id, rect: rects[e.id], parent: e.parent ? (byId.get(e.parent) ?? null) : null };
      byId.set(e.id, entry);
      return entry;
    });
    for (const f of this.frames) {
      if (isMap) f.el.setAttribute("data-bang-format", "map");
      else f.el.removeAttribute("data-bang-format");
      f.el.style.setProperty("--bang-frame-x", `${f.rect.x - (f.parent?.rect.x ?? 0)}px`);
      f.el.style.setProperty("--bang-frame-y", `${f.rect.y - (f.parent?.rect.y ?? 0)}px`);
      f.el.style.setProperty("--bang-frame-w", `${f.rect.w}px`);
      f.el.style.setProperty("--bang-frame-h", `${f.rect.h}px`);
    }

    this.ground = isMap ? groundFor(this.frames) : null;

    const stops: StopModel[] = [];
    const notes: string[] = [];
    const stepped = new Set<string>();
    const stopEls = [...this.querySelectorAll("bang-path > bang-stop")].filter((el) => !inRoadmapSkip(el));
    const pathWarnings: string[] = [];
    stopEls.forEach((el, index) => {
      const read = readStop(el, this.currentLanguage);
      let stop = read.stop;
      const where = `${selectorOf(el)} (stop ${index + 1})`;
      if (read.auto && stop.kind !== "overview") {
        const frame = this.frames.find((f) => f.id === stop.frame);
        if (frame && !stepped.has(frame.id)) stop = { ...stop, steps: stepsNeeded(frame.el, this.currentLanguage) };
      }
      if (stop.kind !== "overview" && stop.frame) stepped.add(stop.frame);
      if (stop.kind !== "overview" && !(stop.frame && seen.has(stop.frame))) {
        warnOnce(
          `stopframe|${stop.frame}`,
          `[banger] <bang-stop frame="${stop.frame}"> does not match any bang-frame; treated as overview`,
        );
        if (stop.window !== undefined) pathWarnings.push(`${where}: window has no effect because the stop is treated as overview; it is ignored`);
        stop = { kind: "overview", steps: stop.steps, ...(stop.motion ? { motion: stop.motion } : {}) };
      } else if (stop.kind === "overview" && stop.window !== undefined) {
        pathWarnings.push(`${where}: window has no effect on an overview stop; it is ignored`);
        const { window: _ignored, ...rest } = stop;
        stop = rest;
      } else if (stop.kind !== "overview" && stop.window !== undefined) {
        const frame = this.frames.find((f) => f.id === stop.frame);
        if (frame && this.roadmapsOf(frame).length === 0) {
          pathWarnings.push(`${where}: window has no effect because frame "${frame.id}" has no bang-roadmap; it is ignored`);
        }
      }
      stops.push(stop);
      notes.push(read.notes);
    });
    this.path = { stops };
    this.notes = notes;
    this.stopEls = stopEls;
    this.pathWarnings = pathWarnings;
    this.firstStop = new Map();
    stops.forEach((stop, i) => {
      if (stop.kind !== "overview" && stop.frame && !this.firstStop.has(stop.frame)) this.firstStop.set(stop.frame, i);
    });
    this.revealStop = new Map(this.firstStop);
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const f = this.frames[i];
      const own = this.revealStop.get(f.id);
      if (!f.parent || own === undefined) continue;
      const up = this.revealStop.get(f.parent.id);
      if (up === undefined || up > own) this.revealStop.set(f.parent.id, own);
    }
    this.warnShortSteps();
  }

  /** Kept per root and rebuilt with the path: whether a step is short depends on the roadmap lanes and plans drawn now. */
  private warnShortSteps(): void {
    const out: string[] = [];
    for (const f of this.frames) {
      if (f.id.startsWith("\0")) continue;
      const provided = this.path.stops.filter((s) => s.kind !== "overview" && s.frame === f.id).map((s) => s.steps);
      if (provided.length === 0) continue;
      const max = Math.max(...provided);
      const needed = stepsNeeded(f.el, this.currentLanguage);
      if (needed > max) out.push(`frame "${f.id}" needs ${needed} steps but its stops provide at most ${max}`);
    }
    this.shortSteps = out;
    for (const text of out) this.printOnce(`steps|${text}`, text);
    for (const text of this.pathWarnings) this.printOnce(`path|${text}`, text);
    for (const text of roadmapWarnings(this)) this.printOnce(`roadmap|${this.currentLanguage}|${text}`, text);
  }

  /** Prints a roadmap diagnostic of this root once; `ready()` collects the current ones itself. */
  private printOnce(key: string, text: string): void {
    if (this.printed.has(key)) return;
    this.printed.add(key);
    console.warn(`[banger] ${text}`);
  }

  /** The roadmaps a frame draws itself (not those of child frames or of other languages). */
  private roadmapsOf(frame: FrameEntry): BangRoadmap[] {
    return [...frame.el.querySelectorAll<BangRoadmap>("bang-roadmap")].filter(
      (r) => r.closest("bang-frame") === frame.el && inLanguage(r) && !inRoadmapSkip(r) && typeof r.applyWindow === "function",
    );
  }

  private hashState(): BangState {
    const state = parseHash(location.hash, this.path);
    const params = new URLSearchParams(location.hash.replace(/^#/, ""));
    const rawStop = params.get("stop");
    const rawStep = params.get("step");
    if ((rawStop !== null && rawStop !== String(state.stop)) || (rawStep !== null && rawStep !== "last" && rawStep !== String(state.step))) {
      warnOnce(
        `hash|${location.hash}`,
        `[banger] hash "${location.hash}" is out of range; using "${serializeHash(state)}"`,
      );
    }
    return state;
  }

  private allRects(): Rect[] {
    return this.frames.map((f) => f.rect);
  }

  private rectFor(state: BangState, overview: boolean): Rect | null {
    const all = this.allRects();
    let bounds = all.length > 0 ? boundsOf(all) : { x: 0, y: 0, w: FRAME_WIDTH, h: FRAME_HEIGHT };
    if (this.isMap && all.length > 0) bounds = inflate(bounds, MAP_OVERVIEW_MARGIN);
    const stop = this.path.stops[state.stop];
    if (overview || !stop || stop.kind === "overview" || stop.frame === undefined) return bounds;
    const frame = this.frameMap[stop.frame];
    if (!frame) return null;
    if (stop.kind === "focus" && stop.focus) {
      const focus = this.focusRect(stop.frame, stop.focus);
      return focus ? viewInside(focus, frame, this.stageNow) : frame;
    }
    return stop.kind === "region" && stop.region ? regionRect(frame, stop.region) : frame;
  }

  /** The frame of a focus stop and the element it names, or null (with a warning) when the element is missing. */
  private focusTarget(frameId: string, id: string): { entry: FrameEntry; target: HTMLElement } | null {
    const entry = this.frames.find((f) => f.id === frameId);
    if (!entry) return null;
    const found = findInFrame(entry.el, id, { intoChildren: true });
    // roadmapWarnings explains a focus on a lane, a plan or a period; the camera shows the whole frame.
    if (found.kind === "ok" && isRoadmapPart(found.el)) return null;
    const target = found.kind === "ok" ? found.el : null;
    if (!target) {
      warnOnce(`focus|${frameId}|${id}`, `[banger] <bang-stop focus="${id}"> does not match an element inside frame "${frameId}"; showing the whole frame`);
      return null;
    }
    return { entry, target };
  }

  /** The canvas rect of an element inside a frame, with a margin, or null when it is missing or not laid out. */
  private focusRect(frameId: string, id: string): Rect | null {
    const found = this.focusTarget(frameId, id);
    if (!found) return null;
    const { entry, target } = found;
    const outer = entry.el.getBoundingClientRect();
    const inner = target.getBoundingClientRect();
    if (outer.width === 0 || inner.width === 0 || inner.height === 0) return null;
    const local = frameBox(outer, inner, entry.rect.w);
    const box = { x: entry.rect.x + local.x, y: entry.rect.y + local.y, w: local.w, h: local.h };
    return inflate(box, Math.max(box.w, box.h * (FRAME_WIDTH / FRAME_HEIGHT)) * FOCUS_MARGIN);
  }

  /** Re-aims a camera at rest, for when the layout under a focus stop settled after the camera moved (fonts, images). */
  private refreshPose(): void {
    if (!this.initialized || this.tween) return;
    const target = this.targetPose(this.current, this.inOverview);
    const p = this.pose;
    if (Math.abs(target.cx - p.cx) < 0.5 && Math.abs(target.cy - p.cy) < 0.5 && Math.abs(target.zoom / p.zoom - 1) < 1e-4) return;
    this.pose = target;
    this.applyPose(target);
    this.applyClip();
  }

  private targetPose(state: BangState, overview: boolean): CameraPose {
    const rect = this.rectFor(state, overview) ?? { x: 0, y: 0, w: FRAME_WIDTH, h: FRAME_HEIGHT };
    return poseFor(rect, this.stageNow);
  }

  private canvasEl(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(".canvas");
  }

  private applyPose(pose: CameraPose): void {
    const canvas = this.canvasEl();
    if (canvas) canvas.style.transform = toTransform(pose, this.stageNow, this.mode !== "export").css;
    this.applyNearness(pose);
  }

  /** Sets --bang-near on every frame from how much of the screen it fills, for `show="near|far"` and frame labels. */
  private applyNearness(pose: CameraPose): void {
    const stage = this.stageNow;
    for (const f of this.frames) {
      const near = nearness(f.rect, pose, stage);
      const value = near.toFixed(3);
      if (f.el.style.getPropertyValue("--bang-near") !== value) f.el.style.setProperty("--bang-near", value);
    }
  }

  private applyClip(): void {
    const clip = this.renderRoot.querySelector<HTMLElement>(".clip");
    if (!clip) return;
    const rect = this.mode === "export" && !this.isMap ? this.rectFor(this.current, this.inOverview) : null;
    if (!rect) {
      clip.style.clipPath = "none";
      return;
    }
    const target = poseFor(rect, FULL_STAGE);
    const c = clipFor(rect, target, FULL_STAGE);
    clip.style.clipPath = `inset(${c.top}px ${c.right}px ${c.bottom}px ${c.left}px)`;
  }

  private currentPose(): CameraPose {
    return this.tween ? sample(this.tween, performance.now()) : this.pose;
  }

  private stopTween(): void {
    clearTimeout(this.tweenTimer);
    if (this.tweenFrame !== undefined) cancelAnimationFrame(this.tweenFrame);
    this.tweenTimer = undefined;
    this.tweenFrame = undefined;
    this.tween = null;
    const canvas = this.canvasEl();
    if (canvas) canvas.style.willChange = "";
  }

  private settlePending(): void {
    const resolve = this.resolvePending;
    this.resolvePending = null;
    resolve?.();
  }

  private moveCamera(
    target: CameraPose,
    animate: boolean,
    opts?: Omit<TweenOptions, "motion">,
    stopMotion?: Motion,
  ): Promise<void> {
    const motion = this.effectiveMotion(stopMotion);
    const from = this.currentPose();
    this.stopTween();
    this.settlePending();
    if (!animate || motion === "none" || !this.canvasEl()) {
      this.pose = target;
      this.applyPose(target);
      return Promise.resolve();
    }
    const tween = retarget(from, target, performance.now(), this.stageNow, {
      ...opts,
      motion,
    });
    this.tween = tween;
    this.canvasEl()!.style.willChange = "transform";
    return new Promise<void>((resolve) => {
      this.resolvePending = resolve;
      const finish = () => {
        if (this.tween !== tween) return;
        this.stopTween();
        this.pose = tween.to;
        this.applyPose(tween.to);
        this.settlePending();
        this.refreshPose();
      };
      this.tweenTimer = setTimeout(finish, tween.duration + 100);
      const step = () => {
        if (this.tween !== tween) return;
        const now = performance.now();
        if (now - tween.start >= tween.duration) {
          finish();
          return;
        }
        this.applyPose(sample(tween, now));
        this.tweenFrame = requestAnimationFrame(step);
      };
      this.tweenFrame = requestAnimationFrame(step);
    });
  }

  private applySteps(): void {
    const fog = this.isMap;
    for (const f of this.frames) {
      f.el.toggleAttribute("data-bang-fog", fog && (this.revealStop.get(f.id) ?? -1) > this.current.stop);
      const step = frameStep(f.id, this.current, this.path);
      f.el.currentStep = step;
      // A lane or plan whose data-step or data-lit was removed or made invalid loses the mark the earlier steps left.
      for (const el of f.el.querySelectorAll("bang-lane, bang-plan, bang-period")) {
        if (el.closest("bang-frame") !== f.el) continue;
        if (el.localName === "bang-period" || !Number.isFinite(Number(el.getAttribute("data-step") ?? "x"))) el.removeAttribute("data-bang-hidden");
        if (el.localName === "bang-period" || parseLit(el.getAttribute("data-lit")) === null) el.removeAttribute("data-bang-faded");
      }
      const skipped = (el: Element) => el.closest("bang-frame") !== f.el || el.localName === "bang-period" || inRoadmapSkip(el);
      for (const el of f.el.querySelectorAll("[data-step]")) {
        if (skipped(el)) continue;
        const raw = el.getAttribute("data-step")!;
        if (!isDataStep(raw)) {
          warnOnce(`${el.localName}|data-step|${raw}`, `[banger] <${el.localName} data-step="${raw}"> is not an integer from 0 to 999`);
        }
        const n = Number(raw);
        if (Number.isFinite(n)) el.toggleAttribute("data-bang-hidden", step < n);
      }
      for (const el of f.el.querySelectorAll("[data-lit]")) {
        if (skipped(el)) continue;
        const range = parseLit(el.getAttribute("data-lit"));
        el.toggleAttribute("data-bang-faded", range !== null && !isLit(range, step));
      }
      for (const el of f.el.querySelectorAll("[step]")) {
        if (skipped(el)) continue;
        if ("frameStep" in el) (el as StepAware).frameStep = step;
      }
    }
    this.applyWindows();
    this.applySpotlight();
  }

  /** Gives each frame's roadmaps the window of the stop that supplies it, and keeps how those windows resolved for `ready()`. */
  private applyWindows(): void {
    const out: string[] = [];
    const language = this.currentLanguage;
    for (const f of this.frames) {
      const roadmaps = this.roadmapsOf(f);
      if (roadmaps.length === 0) continue;
      const source = frameWindowSource(f.id, this.current, this.path);
      const raw = source?.window;
      const results = roadmaps.map((r) => ({ r, w: r.applyWindow(raw, language) }));
      if (!source || raw === undefined) continue;
      const stopEl = this.stopEls[source.stopIndex];
      const where = `${stopEl ? selectorOf(stopEl) : "bang-stop"} (stop ${source.stopIndex + 1})`;
      const report = (key: string, text: string) => {
        out.push(text);
        this.printOnce(`window|${source.stopIndex}|${language}|${key}`, text);
      };
      const valid = results.filter((x) => x.w !== null);
      if (valid.length > 0 && valid.every((x) => x.w?.issue === "unknown-period")) {
        report("unknown", `${where}: window does not name a bang-period of a roadmap in frame "${f.id}" and is not a unit; the whole range is shown`);
      }
      for (const { r, w } of valid) {
        const sel = selectorOf(r);
        if (w?.issue === "invalid") report(`invalid|${sel}`, `${where}: window is not a unit, two units joined by /, or a bang-period id of ${sel}, or its end is before its start; the whole range is shown`);
        else if (w?.issue === "outside") report(`outside|${sel}`, `${where}: window lies outside the from and to of ${sel}; the whole range is shown`);
        else if (w?.issue === "clipped") report(`clipped|${sel}`, `${where}: window reaches outside the from and to of ${sel}; only the part inside is shown`);
      }
    }
    this.windowWarnings = out;
  }

  /** On a focus stop, fades every top-level frame but the one holding the stop and, inside it, everything off the path from it to the focused element (the frames on that path stay). */
  private applySpotlight(): void {
    const before = this.spotted;
    this.spotted = [];
    const stop = this.path.stops[this.current.stop];
    const found =
      !this.inOverview && stop?.kind === "focus" && stop.frame && stop.focus ? this.focusTarget(stop.frame, stop.focus) : null;
    if (found) {
      const top = topOf(found.entry);
      const { target } = found;
      for (const f of this.frames) if (f.parent === null && f !== top) this.spotted.push(f.el);
      for (let node: Element = target; node !== top.el && node.parentElement; node = node.parentElement) {
        for (const sibling of node.parentElement.children) {
          if (sibling === node) continue;
          if (sibling.localName === "bang-pen" && penOnPath(sibling, target)) continue;
          if (sibling.localName === "bang-bubble" && bubbleOnPath(sibling, target)) continue;
          this.spotted.push(sibling);
        }
      }
    }
    const dimmed = new Set(this.spotted);
    // data-bang-spot carries the fade; it stays on what was dimmed until the fade back has run, then goes.
    for (const el of before) {
      if (dimmed.has(el)) continue;
      el.removeAttribute("data-bang-dim");
      setTimeout(() => {
        if (!el.hasAttribute("data-bang-dim")) el.removeAttribute("data-bang-spot");
      }, SPOT_FADE_MS);
    }
    for (const el of this.spotted) {
      el.setAttribute("data-bang-spot", "");
      el.setAttribute("data-bang-dim", "");
    }
  }

  /** Keeps keyboard focus and assistive technology on the frame the camera shows; the overview is for looking only. */
  private applyInert(): void {
    if (this.mode === "export") return;
    const stop = this.path.stops[this.current.stop];
    const shown = this.inOverview || !stop || stop.kind === "overview" ? null : stop.frame;
    const shownEntry = shown ? this.frames.find((f) => f.id === shown) : undefined;
    for (const f of this.frames) {
      f.el.inert = this.authorInert.get(f.el) === true || !(shownEntry && (f.el.contains(shownEntry.el) || shownEntry.el.contains(f.el)));
    }
  }

  /** A move between two frames inside the same parent slides at the same size instead of pulling back. */
  private slidesBetweenSiblings(from: BangState, to: BangState): boolean {
    const a = this.path.stops[from.stop];
    const b = this.path.stops[to.stop];
    if (!a || !b || a.kind === "overview" || b.kind === "overview" || !a.frame || !b.frame || a.frame === b.frame) return false;
    const parent = this.frames.find((f) => f.id === a.frame)?.parent;
    return !!parent && parent === this.frames.find((f) => f.id === b.frame)?.parent;
  }

  private commit(
    wanted: BangState,
    opts: { animate: boolean; source: Source; overview: boolean },
  ): Promise<void> {
    const state = clamp(wanted, this.path);
    const rect = this.rectFor(state, opts.overview);
    if (!rect) {
      console.warn("[banger] no target rectangle for the requested state; ignoring it");
      return Promise.resolve();
    }
    const slides = !this.inOverview && !opts.overview && this.slidesBetweenSiblings(this.current, state);
    this.current = state;
    this.inOverview = opts.overview;
    this.toggleAttribute("data-bang-overview", opts.overview);
    this.applySteps();
    this.measurePensNow();
    this.applyInert();
    const arrival = opts.overview ? undefined : this.path.stops[state.stop]?.motion;
    const moved = this.moveCamera(poseFor(rect, this.stageNow), opts.animate, slides ? { pullBack: false } : undefined, arrival);
    this.applyClip();
    if (opts.source !== "hash" && opts.source !== "address" && location.hash !== serializeHash(state)) {
      replaceAddress(serializeHash(state));
    }
    this.dispatchEvent(
      new CustomEvent("bang:statechange", {
        detail: { stop: state.stop, step: state.step, overview: opts.overview },
        bubbles: true,
        composed: true,
      }),
    );
    if (opts.source === "local" || opts.source === "address") this.sync?.send(state);
    this.requestUpdate();
    return moved;
  }

  private async whenInitialized(): Promise<void> {
    if (!this.initialized) await this.updateComplete;
  }

  /** Moves to a stop and step; resolves when the camera arrives. */
  async goto(stop: number, step: number | "last" = 0): Promise<void> {
    await this.whenInitialized();
    const last = this.path.stops[Math.min(Math.max(stop, 0), this.path.stops.length - 1)]?.steps ?? 0;
    return this.commit(
      { stop, step: step === "last" ? last : step },
      { animate: true, source: "local", overview: false },
    );
  }

  async next(): Promise<void> {
    await this.whenInitialized();
    return this.commit(next(this.current, this.path), { animate: true, source: "local", overview: false });
  }

  async prev(): Promise<void> {
    await this.whenInitialized();
    return this.commit(prev(this.current, this.path), { animate: true, source: "local", overview: false });
  }

  /** Shows every frame (or returns to the current stop). Without an argument it toggles. */
  async overview(on?: boolean): Promise<boolean> {
    await this.whenInitialized();
    const target = on ?? !this.inOverview;
    await this.commit(this.current, { animate: true, source: "local", overview: target });
    return this.inOverview;
  }

  getState(): BangState {
    return { ...this.current };
  }

  getPath(): StopInfo[] {
    return this.path.stops.map((stop, index) => {
      const rect = this.rectFor({ stop: index, step: 0 }, false) ?? { x: 0, y: 0, w: FRAME_WIDTH, h: FRAME_HEIGHT };
      return {
        index,
        kind: stop.kind,
        frame: stop.kind === "overview" ? undefined : stop.frame,
        steps: stop.steps,
        notes: this.notes[index] ?? "",
        zoom: poseFor(rect, this.stageNow).zoom,
        rect,
      };
    });
  }

  /**
   * Waits for every component's latest render and for fonts. Call after `goto` resolves. `warnings` lists every problem
   * found in the deck: the runtime's console warnings, unknown `bang-*` tags, frames that overlap and frame content
   * larger than the frame.
   */
  async ready(opts?: { timeoutMs?: number; fontsTimeoutMs?: number }): Promise<ReadyReport> {
    const report = await collectReady(this, {
      ...opts,
      extraWarnings: [...this.themeWarnings, ...this.deckWarnings(), ...unknownTagWarnings(this), ...overlapWarnings(this.frames), ...nestedFrameWarnings(this.frames), ...this.languageWarnings(), ...litWarnings(this), ...penWarnings(this), ...effectWarnings(this)],
    });
    // A label fit queued by a resize or a font load may not have run yet, so fit every set of labels on the final layout.
    const groups = new Map(this.frames.map((f) => [f.el.parentElement, f.el] as const));
    for (const el of groups.values()) (el as { fitLabel?: () => void }).fitLabel?.();
    const roadmaps = this.frames.flatMap((f) => this.roadmapsOf(f));
    // A step or a window changed while waiting draws again; measure the latest drawing.
    await Promise.all(roadmaps.map((r) => r.updateComplete));
    for (const r of roadmaps) r.fitLabels();
    await Promise.all(roadmaps.map((r) => r.updateComplete));
    await this.measurePens();
    this.refreshPose();
    const diagnostics = this.seenDiagnostics();
    const warnings = new Set([
      ...report.warnings,
      ...frameOverflowWarnings(this.frames),
      ...bubbleWarnings(this),
      ...roadmapWarnings(this),
      ...this.pathWarnings,
      ...this.shortSteps,
      ...this.windowWarnings,
      ...roadmaps.flatMap((r) => r.layoutWarnings()),
      ...[...this.querySelectorAll<BangCode>("bang-code")].flatMap((c) => c.layoutWarnings()),
    ]);
    for (const d of diagnostics) if (d.severity === "warning") warnings.add(d.message);
    return { ...report, warnings: [...warnings], diagnostics };
  }

  private pens(): (HTMLElement & { measure?: unknown; updateComplete?: Promise<unknown> })[] {
    // Balloons first: one in the layout moves what a mark points at when it grows.
    return [...this.querySelectorAll<HTMLElement>("bang-bubble"), ...this.querySelectorAll<HTMLElement>("bang-pen")];
  }

  /** Re-reads every mark's target position; the layout under a mark can move with a step, a camera stop or a language without the target resizing. */
  private measurePensNow(): void {
    for (const pen of this.pens()) if (typeof pen.measure === "function") (pen as unknown as { measure(): void }).measure();
  }

  /** Measures after fonts have loaded, so the marks of a snapshot or a check sit on the final layout, and waits for them to render. */
  private async measurePens(): Promise<void> {
    this.measurePensNow();
    await Promise.all(this.pens().map((pen) => pen.updateComplete));
  }

  /** How small the current stop's own text reads, and how its frame holds child frames. Measures the DOM as it is now. */
  private seenDiagnostics(): Diagnostic[] {
    const stop = this.path.stops[this.current.stop];
    if (this.inOverview || !stop || stop.kind === "overview" || stop.frame === undefined) return [];
    const entry = this.frames.find((f) => f.id === stop.frame);
    const stageEl = this.renderRoot.querySelector<HTMLElement>(".stage");
    const view = this.rectFor(this.current, false);
    if (!entry || !stageEl || !view) return [];
    const origin = stageEl.getBoundingClientRect();
    const pose = this.pose;
    const stage = this.stageNow;
    const left = origin.left + stage.w / 2 + (view.x - pose.cx) * pose.zoom;
    const top = origin.top + stage.h / 2 + (view.y - pose.cy) * pose.zoom;
    const gap = this.isMap ? MAP_GAP : FRAME_GAP;
    return [
      ...seenSizeDiagnostics({
        kind: stop.kind,
        root: this,
        frame: entry.el,
        visible: { left, top, right: left + view.w * pose.zoom, bottom: top + view.h * pose.zoom },
        stageHeight: stage.h,
        spanZoom: (span) => poseFor(frameRect([0, 0], span, gap), stage).zoom,
      }),
      ...structureDiagnostics(entry.el),
    ];
  }


  private showStatus(text: string): void {
    this.statusText = text;
    clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => {
      this.statusText = "";
    }, STATUS_MS);
  }

  private handleKey(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    if (this.helpOpen) {
      this.handleHelpKey(event);
      return;
    }
    const origin = event.composedPath()[0] ?? event.target;
    if (isEditable(origin)) return;
    if ((event.key === "Enter" || event.key === " ") && isActivatable(origin, event.key)) return;
    const last = this.path.stops.length - 1;
    let action: (() => unknown) | null = null;
    // A held key must not flip a setting back and forth; only moving repeats.
    let toggle = true;
    // Caps Lock must not disable the letter shortcuts.
    switch (event.key.length === 1 ? event.key.toLowerCase() : event.key) {
      case "?":
        action = this.openHelp;
        break;
      case "m":
        if (this.mode !== "live") break;
        action = () => this.cycleMotion();
        break;
      case "ArrowRight":
      case " ":
      case "PageDown":
      case "Enter":
        toggle = false;
        action = () => this.next();
        break;
      case "ArrowLeft":
      case "Backspace":
      case "PageUp":
        toggle = false;
        action = () => this.prev();
        break;
      case "Home":
        toggle = false;
        action = () => this.goto(0, 0);
        break;
      case "End":
        toggle = false;
        action = () => this.goto(Math.max(last, 0), "last");
        break;
      case "Escape":
      case "o":
        action = () => this.overview();
        break;
      case "p":
        if (this.mode === "presenter") break;
        action = () => this.openPresenterWindow();
        break;
      case "l":
        if (!this.multilingual) break;
        action = () => this.setLanguage(nextLanguage(this.languageList, this.currentLanguage), true);
        break;
      case "f":
        action = () => {
          // Some browsers, such as Safari on iPhone, have no fullscreen API for a page.
          const request = document.fullscreenElement
            ? document.exitFullscreen?.()
            : document.documentElement.requestFullscreen?.();
          request?.catch(() => undefined);
        };
        break;
    }
    if (!action) return;
    event.preventDefault();
    if (toggle && event.repeat) return;
    void action();
  }
}

interface Road {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface Ground {
  rect: Rect;
  roads: Road[];
}

function groundFor(frames: FrameEntry[]): Ground | null {
  if (frames.length === 0) return null;
  const rect = inflate(boundsOf(frames.map((f) => f.rect)), MAP_MARGIN);
  const byId = new Map(frames.map((f) => [f.id, f]));
  const seen = new Set<string>();
  const roads: Road[] = [];
  for (const f of frames) {
    for (const other of (f.el.getAttribute("link") ?? "").split(/\s+/).filter(Boolean)) {
      const to = byId.get(other);
      if (!to) {
        warnOnce(`link|${f.id}|${other}`, `[banger] bang-frame "${f.id}" links to "${other}", which is not a bang-frame id; no road is drawn`);
        continue;
      }
      if (to === f) {
        warnOnce(`link|${f.id}|${other}`, `[banger] bang-frame "${f.id}" links to itself; no road is drawn`);
        continue;
      }
      const key = [f.id, other].sort().join("\0");
      if (seen.has(key)) continue;
      seen.add(key);
      roads.push({
        x1: f.rect.x + f.rect.w / 2,
        y1: f.rect.y + f.rect.h / 2,
        x2: to.rect.x + to.rect.w / 2,
        y2: to.rect.y + to.rect.h / 2,
      });
    }
  }
  return { rect, roads };
}

const topOf = (entry: FrameEntry): FrameEntry => (entry.parent ? topOf(entry.parent) : entry);

const depthOf = (entry: FrameEntry): number => (entry.parent ? depthOf(entry.parent) + 1 : 0);

/** Counts only the lanes and plans the current roadmap models draw, and nothing in a branch a roadmap leaves undrawn. */
function stepsNeeded(frame: Element, language: string): number {
  const adopted = new Set<Element>();
  for (const roadmap of frame.querySelectorAll("bang-roadmap")) {
    if (roadmap.closest("bang-frame") !== frame || !inLanguage(roadmap) || inRoadmapSkip(roadmap)) continue;
    for (const el of readRoadmap(roadmap, language).adopted) adopted.add(el);
  }
  let needed = 0;
  for (const el of frame.querySelectorAll("*")) {
    if (!inLanguage(el) || el.closest("bang-frame") !== frame) continue;
    if (isRoadmapStructure(el) ? !adopted.has(el) : inRoadmapSkip(el)) continue;
    const data = dataStepOf(el);
    if (data !== null) needed = Math.max(needed, data);
    const lit = parseLit(el.getAttribute("data-lit"));
    if (lit) needed = Math.max(needed, litNeeded(lit));
    const count = (el as { stepCount?: unknown }).stepCount;
    if (typeof count === "number") needed = Math.max(needed, count);
  }
  return needed;
}

defineOnce("bang-root", BangRoot);
